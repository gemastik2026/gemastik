import json
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock

import pytest

from app.contracts import QueryRequest, RetrieveRequest
from app.errors import DependencyFailure
from app.query import (
    DEFAULT_RESPONSE_INSTRUCTIONS,
    RETRY_RESPONSE_INSTRUCTIONS,
    QueryService,
    RetrieveService,
    normalize_references,
)


async def tokens() -> AsyncIterator[str]:
    for token in ["Jawaban ", "aman."]:
        yield token


@pytest.mark.asyncio
async def test_query_is_fixed_mix_reranked_and_references_precede_tokens() -> None:
    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {
            "references": [
                {"reference_id": "1", "file_path": f"{'a' * 64}.pdf"},
            ],
        },
        "llm_response": {"is_streaming": True, "response_iterator": tokens()},
    }
    lines = [
        json.loads(line)
        async for line in QueryService(20).stream(
            rag,
            QueryRequest(
                query="Apa?",
                responseInstructions="Jawab sesuai skill layanan yang aktif.",
            ),
        )
    ]
    assert lines[0] == {
        "version": 1,
        "type": "references",
        "references": [{"referenceId": "1", "documentKey": "a" * 64}],
    }
    assert lines[1]["type"] == "token"
    assert lines[-1] == {"version": 1, "type": "done", "finishReason": "stop"}
    params = rag.aquery_llm.await_args.args[1]
    assert params.mode == "mix"
    assert params.stream is True
    assert params.enable_rerank is True
    assert params.include_references is True
    assert params.user_prompt == "Jawab sesuai skill layanan yang aktif."


@pytest.mark.asyncio
async def test_query_uses_default_response_instructions_when_request_omits_them() -> None:
    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {"references": [{"file_path": f"{'a' * 64}.pdf"}]},
        "llm_response": {"is_streaming": True, "response_iterator": tokens()},
    }
    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]
    assert lines[-1] == {"version": 1, "type": "done", "finishReason": "stop"}
    params = rag.aquery_llm.await_args.args[1]
    assert params.user_prompt == DEFAULT_RESPONSE_INSTRUCTIONS


@pytest.mark.parametrize(
    "suffix", ["pdf", "txt", "md", "html", "png", "jpg", "jpeg", "webp", "docx", "pptx", "xlsx"]
)
def test_reference_projection_accepts_all_supported_media_extensions(suffix: str) -> None:
    key = "b" * 64
    references = normalize_references([{"file_path": f"/data/{key}.{suffix}"}])
    assert [(item.referenceId, item.documentKey) for item in references] == [("1", key)]


@pytest.mark.asyncio
async def test_empty_or_malformed_references_emit_no_answer_and_no_tokens() -> None:
    for references in [[], [{"reference_id": "1", "file_path": "raw-source-name.pdf"}]]:
        rag = AsyncMock()
        rag.aquery_llm.return_value = {
            "data": {"references": references},
            "llm_response": {"is_streaming": True, "response_iterator": tokens()},
        }
        lines = [
            json.loads(line)
            async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
        ]
        assert lines == [
            {"version": 1, "type": "references", "references": []},
            {"version": 1, "type": "done", "finishReason": "no_evidence"},
        ]


@pytest.mark.asyncio
async def test_refusal_answer_suppresses_references_and_emits_no_evidence() -> None:
    async def refusal() -> AsyncIterator[str]:
        for token in ["Saya ", "tidak ", "memiliki ", "informasi ", "mengenai itu."]:
            yield token

    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {"references": [{"file_path": f"{'a' * 64}.pdf"}]},
        "llm_response": {"is_streaming": True, "response_iterator": refusal()},
    }
    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]
    assert lines == [
        {"version": 1, "type": "references", "references": []},
        {"version": 1, "type": "done", "finishReason": "no_evidence"},
    ]


@pytest.mark.asyncio
async def test_refusal_with_appended_references_section_is_still_no_evidence() -> None:
    async def refusal() -> AsyncIterator[str]:
        for token in [
            "Saya tidak memiliki informasi yang cukup dalam konteks. ",
            "\n\n### References\n\n- [1] a.pdf",
        ]:
            yield token

    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {"references": [{"file_path": f"{'a' * 64}.pdf"}]},
        "llm_response": {"is_streaming": True, "response_iterator": refusal()},
    }
    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]
    assert lines == [
        {"version": 1, "type": "references", "references": []},
        {"version": 1, "type": "done", "finishReason": "no_evidence"},
    ]


@pytest.mark.asyncio
async def test_refusal_is_retried_once_with_synthesis_instructions() -> None:
    async def refusal() -> AsyncIterator[str]:
        yield "Saya tidak memiliki informasi yang cukup dalam konteks."

    async def retried() -> AsyncIterator[str]:
        yield "Batas layanan adalah 30 hari."

    rag = AsyncMock()
    rag.aquery_llm.side_effect = [
        {
            "data": {"references": [{"file_path": f"{'a' * 64}.pdf"}]},
            "llm_response": {"is_streaming": True, "response_iterator": refusal()},
        },
        {
            "data": {"references": [{"file_path": f"{'a' * 64}.pdf"}]},
            "llm_response": {"is_streaming": True, "response_iterator": retried()},
        },
    ]
    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]
    assert lines[0] == {
        "version": 1,
        "type": "references",
        "references": [{"referenceId": "1", "documentKey": "a" * 64}],
    }
    assert lines[1] == {"version": 1, "type": "token", "delta": "Batas layanan adalah 30 hari."}
    assert lines[2] == {"version": 1, "type": "done", "finishReason": "stop"}
    retry_params = rag.aquery_llm.await_args_list[1].args[1]
    assert retry_params.user_prompt == RETRY_RESPONSE_INSTRUCTIONS


@pytest.mark.asyncio
async def test_partial_refusal_prefix_keeps_substantive_answer_and_references() -> None:
    async def mixed() -> AsyncIterator[str]:
        for token in [
            "Tidak ada informasi langsung tentang hubungan tersebut. ",
            "Tabel Service Limit memuat batas 30 hari dan diagram menunjukkan alur.",
        ]:
            yield token

    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {"references": [{"file_path": f"{'a' * 64}.pdf"}]},
        "llm_response": {"is_streaming": True, "response_iterator": mixed()},
    }
    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]
    assert lines[0] == {
        "version": 1,
        "type": "references",
        "references": [{"referenceId": "1", "documentKey": "a" * 64}],
    }
    assert lines[-1] == {"version": 1, "type": "done", "finishReason": "stop"}
    text = "".join(line["delta"] for line in lines if line["type"] == "token")
    assert "Tabel Service Limit" in text


@pytest.mark.asyncio
async def test_lightrag_no_results_failure_is_public_no_evidence() -> None:
    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "status": "failure",
        "message": "Query returned no results",
        "data": {},
        "metadata": {"failure_reason": "no_results"},
    }

    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]

    assert lines == [
        {"version": 1, "type": "references", "references": []},
        {"version": 1, "type": "done", "finishReason": "no_evidence"},
    ]


@pytest.mark.asyncio
async def test_retrieve_returns_only_traceable_raw_chunks() -> None:
    rag = AsyncMock()
    rag.aquery_data.return_value = {
        "status": "success",
        "data": {
            "chunks": [
                {
                    "content": "Berkas izin reklame reguler: desain dan foto lokasi.",
                    "file_path": f"{'a' * 64}.txt",
                    "chunk_id": "chunk-1",
                },
                {
                    "content": "Ringkasan graf tanpa asal dokumen.",
                    "file_path": "rhetorical-summary",
                    "chunk_id": "chunk-2",
                },
                {
                    "content": "Berkas izin reklame reguler: desain dan foto lokasi.",
                    "file_path": f"{'a' * 64}.txt",
                    "chunk_id": "chunk-1",
                },
            ]
        },
        "metadata": {},
    }

    response = await RetrieveService(20).retrieve(
        rag, RetrieveRequest(query="izin reklame", limit=5)
    )

    assert [chunk.documentKey for chunk in response.chunks] == ["a" * 64]
    assert response.chunks[0].chunkId == "chunk-1"
    assert response.chunks[0].rank == 0
    assert response.dropped == 2
    params = rag.aquery_data.await_args.args[1]
    assert params.chunk_top_k == 5
    assert params.enable_rerank is True


@pytest.mark.asyncio
async def test_retrieve_no_results_is_an_empty_success_but_failure_is_dependency_error() -> None:
    rag = AsyncMock()
    rag.aquery_data.return_value = {
        "status": "failure",
        "data": {},
        "metadata": {"failure_reason": "no_results"},
    }
    response = await RetrieveService(20).retrieve(rag, RetrieveRequest(query="tidak ada"))
    assert response.chunks == []

    rag.aquery_data.return_value = {"status": "failure", "data": {}, "metadata": {}}
    with pytest.raises(DependencyFailure):
        await RetrieveService(20).retrieve(rag, RetrieveRequest(query="gagal"))


@pytest.mark.asyncio
async def test_typed_dependency_failure_preserves_public_code_after_empty_references() -> None:
    rag = AsyncMock()
    rag.aquery_llm.side_effect = DependencyFailure("RERANKER_UNAVAILABLE")

    lines = [
        json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))
    ]

    assert lines == [
        {"version": 1, "type": "references", "references": []},
        {
            "version": 1,
            "type": "error",
            "code": "RERANKER_UNAVAILABLE",
            "retryable": True,
        },
    ]
