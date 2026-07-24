import sys
from unittest.mock import MagicMock

# tests/unit/conftest.py patches lightrag modules with MagicMock.
# We need the real QueryParam dataclass, so remove the mocks.
if "lightrag" in sys.modules and isinstance(sys.modules["lightrag"], MagicMock):
    for key in list(sys.modules):
        if key.startswith("lightrag"):
            del sys.modules[key]

import json
from unittest.mock import AsyncMock

import pytest

from app.contracts import QueryRequest
from app.query import QueryService


async def tokens():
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
    lines = [json.loads(line) async for line in QueryService(20).stream(rag, QueryRequest(query="Apa?"))]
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
