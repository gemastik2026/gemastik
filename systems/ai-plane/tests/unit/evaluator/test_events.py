from datetime import datetime, timezone
from uuid import UUID

import pytest

from app.evaluator.events import EventRing, EventCursorExpired

NOW = datetime(2026, 7, 25, tzinfo=timezone.utc)


def make_event(event_id: int = 0, type: str = "session_state"):
    return {
        "eventId": event_id,
        "sessionId": str(UUID(int=1)),
        "occurredAt": NOW.isoformat(),
        "type": type,
        "state": "created",
    }


@pytest.mark.asyncio
async def test_ring_assigns_monotonic_ids_and_replays_after_cursor():
    ring = EventRing(capacity=16)
    one = await ring.publish(make_event(type="session_state"))
    two = await ring.publish(make_event(type="eval_set_proposed"))
    assert one["eventId"] == 1
    assert two["eventId"] == 2
    after = ring.after(1)
    assert len(after) == 1
    assert after[0]["eventId"] == 2


def test_cursor_older_than_ring_fails_safely():
    ring = EventRing(capacity=2)
    for state in ("created", "preparing", "running"):
        ring.publish_nowait(make_event(type="session_state"))
    with pytest.raises(EventCursorExpired):
        ring.after(0)


@pytest.mark.asyncio
async def test_stream_blocks_until_new_event():
    ring = EventRing(capacity=16)
    event = make_event(type="session_state")
    results = []

    async def producer():
        await ring.publish(event)

    async def consumer():
        async for evt in ring.stream(0):
            results.append(evt)
            break

    import asyncio
    await asyncio.gather(producer(), consumer())
    assert len(results) == 1
