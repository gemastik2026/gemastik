import asyncio
import hashlib
import re
from collections.abc import AsyncIterator
from pathlib import Path

from app.contracts import (
    DoneEvent,
    QueryRequest,
    Reference,
    ReferenceEvent,
    RetrieveRequest,
    RetrieveResponse,
    RetrievedChunk,
    StreamErrorEvent,
    TokenEvent,
)
from app.errors import DependencyFailure
from lightrag import QueryParam

OPAQUE_FILE = re.compile(r"^(?P<key>[a-f0-9]{64})\.(pdf|txt|md|html)$")


def ndjson(event) -> str:
    return event.model_dump_json(by_alias=True) + "\n"


def normalize_references(raw: object) -> list[Reference]:
    if not isinstance(raw, list):
        return []
    result: list[Reference] = []
    seen: set[str] = set()
    for position, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            return []
        match = OPAQUE_FILE.fullmatch(Path(str(item.get("file_path", ""))).name)
        if not match:
            return []
        key = match.group("key")
        if key in seen:
            continue
        seen.add(key)
        result.append(Reference(referenceId=str(position), documentKey=key))
    return result[:100]


DOCUMENT_KEY_FILE = re.compile(r"^(?P<key>[a-f0-9]{64})(?:$|[.\[])")


def document_key_from_path(raw: object) -> str | None:
    """Return only the opaque document key an ingested chunk points to.

    LightRAG chunk metadata stores the original upload path. Graph summaries are
    deliberately ignored here: a citizen answer may only use raw chunks whose
    origin can be matched to a document key in the caller's manifest.
    """
    name = Path(str(raw or "")).name
    match = DOCUMENT_KEY_FILE.fullmatch(name) or DOCUMENT_KEY_FILE.match(name)
    return match.group("key") if match else None


class RetrieveService:
    """Return raw, traceable document chunks without generating an answer."""

    def __init__(self, timeout_seconds: int) -> None:
        self.timeout_seconds = timeout_seconds

    async def retrieve(self, rag, request: RetrieveRequest) -> RetrieveResponse:
        async with asyncio.timeout(self.timeout_seconds):
            result = await rag.aquery_data(
                request.query,
                QueryParam(
                    mode="mix",
                    stream=False,
                    enable_rerank=True,
                    include_references=True,
                    chunk_top_k=request.limit,
                    top_k=max(20, request.limit * 3),
                ),
            )
        if not isinstance(result, dict):
            raise DependencyFailure("DEPENDENCY_UNAVAILABLE")
        if result.get("status") == "failure":
            metadata = result.get("metadata")
            if isinstance(metadata, dict) and metadata.get("failure_reason") == "no_results":
                return RetrieveResponse(chunks=[])
            raise DependencyFailure("DEPENDENCY_UNAVAILABLE")

        data = result.get("data")
        raw_chunks = data.get("chunks") if isinstance(data, dict) else None
        if raw_chunks is None:
            raw_chunks = []
        if not isinstance(raw_chunks, list):
            raise DependencyFailure("DEPENDENCY_UNAVAILABLE")
        if len(raw_chunks) < 2:
            # Mixed mode uses an LLM keyword pass and can intermittently
            # return no chunks for a title-shaped query. A deterministic
            # vector-only pass keeps exact document titles reachable.
            try:
                naive = await rag.aquery_data(
                    request.query,
                    QueryParam(
                        mode="naive",
                        stream=False,
                        enable_rerank=False,
                        include_references=False,
                        chunk_top_k=request.limit,
                        top_k=max(10, request.limit),
                    ),
                )
                naive_data = naive.get("data") if isinstance(naive, dict) else None
                naive_chunks = (
                    naive_data.get("chunks") if isinstance(naive_data, dict) else None
                )
                if isinstance(naive_chunks, list):
                    raw_chunks = list(raw_chunks) + naive_chunks
            except Exception:
                pass

        chunks: list[RetrievedChunk] = []
        seen: set[tuple[str, str]] = set()
        dropped = 0
        for item in raw_chunks:
            if len(chunks) >= request.limit:
                break
            if not isinstance(item, dict):
                dropped += 1
                continue
            document_key = document_key_from_path(item.get("file_path"))
            text = item.get("content")
            if document_key is None or not isinstance(text, str) or not text.strip():
                # Unverifiable graph summaries and metadata-only rows never
                # reach the platform.
                dropped += 1
                continue
            chunk_id = str(item.get("chunk_id") or "")
            if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,160}", chunk_id):
                chunk_id = hashlib.sha256(
                    f"{document_key}:{text}".encode("utf-8")
                ).hexdigest()[:40]
            key = (document_key, chunk_id)
            if key in seen:
                dropped += 1
                continue
            seen.add(key)
            chunks.append(
                RetrievedChunk(
                    chunkId=chunk_id,
                    documentKey=document_key,
                    text=text.strip()[:2400],
                    rank=len(chunks),
                )
            )
        return RetrieveResponse(chunks=chunks, dropped=dropped)


class QueryService:
    def __init__(self, timeout_seconds: int) -> None:
        self.timeout_seconds = timeout_seconds

    async def stream(self, rag, request: QueryRequest) -> AsyncIterator[str]:
        references_sent = False
        try:
            async with asyncio.timeout(self.timeout_seconds):
                result = await rag.aquery_llm(
                    request.query,
                    QueryParam(
                        mode="mix",
                        stream=True,
                        enable_rerank=True,
                        include_references=True,
                        user_prompt=request.responseInstructions,
                    ),
                )
                if result.get("status") == "failure":
                    yield ndjson(ReferenceEvent(references=[]))
                    metadata = result.get("metadata")
                    if (
                        isinstance(metadata, dict)
                        and metadata.get("failure_reason") == "no_results"
                    ):
                        yield ndjson(DoneEvent(finishReason="no_evidence"))
                        return
                    yield ndjson(StreamErrorEvent(code="DEPENDENCY_UNAVAILABLE", retryable=True))
                    return
                raw_data = result.get("data")
                raw_refs = raw_data.get("references", []) if isinstance(raw_data, dict) else []
                references = normalize_references(raw_refs)
                yield ndjson(ReferenceEvent(references=references))
                references_sent = True
                if not references:
                    yield ndjson(DoneEvent(finishReason="no_evidence"))
                    return

                response = result.get("llm_response", {})
                iterator = response.get("response_iterator")
                if response.get("is_streaming") is not True or iterator is None:
                    content = response.get("content")
                    if isinstance(content, str) and content:
                        yield ndjson(TokenEvent(delta=content[:4096]))
                else:
                    async for delta in iterator:
                        if delta:
                            for offset in range(0, len(delta), 4096):
                                yield ndjson(TokenEvent(delta=delta[offset : offset + 4096]))
                yield ndjson(DoneEvent(finishReason="stop"))
        except TimeoutError:
            if not references_sent:
                yield ndjson(ReferenceEvent(references=[]))
            yield ndjson(StreamErrorEvent(code="QUERY_TIMEOUT", retryable=True))
        except DependencyFailure as error:
            if not references_sent:
                yield ndjson(ReferenceEvent(references=[]))
            yield ndjson(StreamErrorEvent(code=error.code, retryable=error.retryable))
        except Exception:
            if not references_sent:
                yield ndjson(ReferenceEvent(references=[]))
            yield ndjson(StreamErrorEvent(code="INTERNAL_ERROR", retryable=True))
