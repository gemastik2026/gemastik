from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app import models
from app.errors import DependencyFailure
from app.models import validated_vllm_rerank


@pytest.fixture(autouse=True)
def _fixed_rerank_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        models,
        "get_settings",
        lambda: SimpleNamespace(rerank_url="http://ai-inference:8001/v1/rerank"),
    )


@pytest.mark.parametrize(
    "results",
    [
        [{"index": 0}],
        [{"index": 0}, {"index": 1}],
        [{"index": 0, "relevance_score": float("nan")}],
        [{"index": 2, "relevance_score": 0.9}],
        [
            {"index": 0, "relevance_score": 0.8},
            {"index": 0, "relevance_score": 0.7},
        ],
        [
            {"index": 0, "relevance_score": 0.2},
            {"index": 1, "relevance_score": 0.9},
        ],
    ],
)
@pytest.mark.asyncio
async def test_reranker_rejects_invalid_identity_score_or_order(
    monkeypatch: pytest.MonkeyPatch,
    results: list[dict[str, object]],
) -> None:
    monkeypatch.setattr(models, "cohere_rerank", AsyncMock(return_value=results))

    with pytest.raises(DependencyFailure, match="RERANKER_UNAVAILABLE"):
        await validated_vllm_rerank("query", ["a", "b"])


@pytest.mark.asyncio
async def test_reranker_uses_locked_vllm_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    upstream = AsyncMock(
        return_value=[
            {"index": 1, "relevance_score": 0.9},
            {"index": 0, "relevance_score": 0.1},
        ]
    )
    monkeypatch.setattr(models, "cohere_rerank", upstream)

    result = await validated_vllm_rerank("izin usaha", ["olahraga", "syarat izin"])

    assert result[0]["index"] == 1
    assert upstream.await_args is not None
    assert upstream.await_args.kwargs == {
        "query": "izin usaha",
        "documents": ["olahraga", "syarat izin"],
        "top_n": None,
        "model": "BAAI/bge-reranker-v2-m3",
        "api_key": "local-only",
        "base_url": "http://ai-inference:8001/v1/rerank",
        "enable_chunking": True,
        "max_tokens_per_doc": 480,
    }
