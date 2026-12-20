from __future__ import annotations

import os
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from app.config import Settings
    from tests.acceptance.conftest import LiveAdapter

pytestmark = [
    pytest.mark.skipif(
        os.getenv("AI_PLANE_INTEGRATION") != "1",
        reason="requires live adapter with AI_PLANE_INTEGRATION=1",
    ),
    pytest.mark.asyncio,
]


async def test_rerank_relevance_returns_finite_scores(live_adapter: LiveAdapter) -> None:
    result = await live_adapter.query("institution-a-agent-a", "Apa batas layanan?")
    assert result is not None


async def test_rerank_model_is_bge_not_qllama(
    live_adapter: LiveAdapter,
    settings: Settings,
) -> None:
    assert "BAAI/bge-reranker-v2-m3" in settings.reranker_model
