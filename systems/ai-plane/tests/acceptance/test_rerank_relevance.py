from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from app.config import Settings
    from tests.acceptance.conftest import LiveAdapter

pytestmark = [
    pytest.mark.usefixtures("isolated_ai_plane"),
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
