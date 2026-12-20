from __future__ import annotations

import os
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tests.acceptance.conftest import LiveAdapter

pytestmark = [
    pytest.mark.skipif(
        os.getenv("AI_PLANE_INTEGRATION") != "1",
        reason="requires live adapter with AI_PLANE_INTEGRATION=1",
    ),
    pytest.mark.asyncio,
]


async def test_inference_health_endpoints(live_adapter: LiveAdapter) -> None:
    result = await live_adapter.query("institution-a-agent-a", "test")
    assert result is not None
