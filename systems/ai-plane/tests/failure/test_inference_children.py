from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tests.acceptance.conftest import LiveAdapter

pytestmark = [
    pytest.mark.usefixtures("isolated_ai_plane"),
    pytest.mark.asyncio,
]


async def test_inference_health_endpoints(live_adapter: LiveAdapter) -> None:
    result = await live_adapter.query("institution-a-agent-a", "test")
    assert result is not None
