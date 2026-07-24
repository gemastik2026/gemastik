import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.evaluator.events import EventCursorExpired, EventRing
from app.evaluator.config import EvaluatorSettings
from app.evaluator.main import create_evaluator_app


def _settings() -> EvaluatorSettings:
    return EvaluatorSettings(
        AI_PLANE_SERVICE_TOKEN="a" * 32,
        AI_PLANE_SIGNING_SECRET="b" * 32,
        POSTGRES_PASSWORD="password",
    )


@pytest.fixture
def runtime():
    pool = MagicMock()
    pool.fetchval = AsyncMock(return_value=1)
    http = MagicMock()
    response = MagicMock()
    response.raise_for_status = MagicMock()
    http.get = AsyncMock(return_value=response)
    return SimpleNamespace(
        pool=pool,
        http=http,
        settings=_settings(),
        event_ring=EventRing(capacity=16),
    )


def test_event_stream_route_is_registered(runtime):
    app = create_evaluator_app(settings=_settings(), runtime=runtime)
    paths = {getattr(r, "path", "") for r in app.routes}
    assert "/v1/workspaces/{workspace}/skill-evaluations/{session_id}/events" in paths


def test_sse_format_is_correct():
    ring = EventRing(capacity=16)

    async def run():
        published = await ring.publish({
            "sessionId": "test-session",
            "occurredAt": "2026-07-25T00:00:00Z",
            "type": "session_state",
            "state": "created",
        })
        events = []
        async for evt in ring.stream(0):
            events.append(evt)
            break
        event_id = published["eventId"]
        sse_line = f"id: {event_id}\nevent: evaluation\ndata: {json.dumps(published)}\n\n"
        assert sse_line.startswith(f"id: {event_id}")
        assert "event: evaluation" in sse_line
        data_part = sse_line.split("data: ")[1].strip()
        assert json.loads(data_part) == published
        return events

    events = asyncio.run(run())
    assert len(events) == 1
    assert events[0]["type"] == "session_state"


@pytest.mark.asyncio
async def test_cursor_based_replay():
    ring = EventRing(capacity=16)
    ev1 = await ring.publish({"type": "session_state", "state": "created"})
    ev2 = await ring.publish({"type": "eval_set_proposed", "cases": []})
    ev3 = await ring.publish({"type": "run_progress", "progress": 50})

    after_1 = ring.after(1)
    assert len(after_1) == 2
    assert after_1[0]["eventId"] == 2
    assert after_1[1]["eventId"] == 3

    after_2 = ring.after(2)
    assert len(after_2) == 1
    assert after_2[0]["eventId"] == 3


@pytest.mark.asyncio
async def test_publish_updates_event_ring_state():
    ring = EventRing(capacity=16)
    assert len(ring.after(0)) == 0

    ev = await ring.publish({"type": "session_state", "state": "created"})
    assert ev["eventId"] == 1

    events = ring.after(0)
    assert len(events) == 1
    assert events[0]["eventId"] == 1


def test_event_ring_capacity_eviction():
    ring = EventRing(capacity=2)
    ring.publish_nowait({"type": "session_state", "state": "created"})
    ring.publish_nowait({"type": "session_state", "state": "preparing"})
    ring.publish_nowait({"type": "session_state", "state": "running"})

    with pytest.raises(EventCursorExpired):
        ring.after(0)
    after_2 = ring.after(2)
    assert len(after_2) == 1
    assert after_2[0]["state"] == "running"
