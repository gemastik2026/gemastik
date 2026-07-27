import os

import pytest

pytestmark = [
    pytest.mark.skipif(
        os.getenv("AI_PLANE_INTEGRATION") != "1",
        reason="requires live adapter with AI_PLANE_INTEGRATION=1",
    ),
    pytest.mark.asyncio,
]


async def test_inference_health_endpoints(live_adapter):
    result = await live_adapter.query("institution-a-agent-a", "test")
    assert result is not None
