import asyncio
import re
from collections.abc import AsyncIterator
from pathlib import Path

from app.contracts import (
    DoneEvent,
    QueryRequest,
    Reference,
    ReferenceEvent,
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
                    yield ndjson(
                        StreamErrorEvent(code="DEPENDENCY_UNAVAILABLE", retryable=True)
                    )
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
