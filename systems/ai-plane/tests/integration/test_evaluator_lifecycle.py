import os

import pytest

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires the isolated AI-plane Compose profile",
)


@pytest.mark.parametrize("terminal", [
    "completed",
    "cancelled",
    "failed",
    "idle_expired",
    "absolute_expired",
    "confirmation_timeout",
    "evaluator_restart",
])
@pytest.mark.asyncio
async def test_no_workspace_survives_terminal_state(real_stack, terminal):
    session = await real_stack.start_session()
    await real_stack.drive_to(session, terminal)
    assert await real_stack.workspace_paths(session.session_id) == []
    assert await real_stack.evaluation_payload_rows(session.session_id) == []
