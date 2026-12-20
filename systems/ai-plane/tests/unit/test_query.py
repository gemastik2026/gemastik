import json
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock

import pytest

from app.contracts import QueryRequest, RetrieveRequest
from app.errors import DependencyFailure
from app.query import QueryService, RetrieveService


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
