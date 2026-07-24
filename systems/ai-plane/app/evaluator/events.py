from __future__ import annotations

import asyncio
from collections import deque
from typing import Any


class EventCursorExpired(Exception):
    pass


class EventRing:
    def __init__(self, capacity: int = 512) -> None:
        self._events: deque[dict[str, Any]] = deque(maxlen=capacity)
        self._next_id = 1
        self._condition = asyncio.Condition()

    async def publish(self, event: dict[str, Any]) -> dict[str, Any]:
        async with self._condition:
            assigned = dict(event, eventId=self._next_id)
            self._next_id += 1
            self._events.append(assigned)
            self._condition.notify_all()
            return assigned

    def publish_nowait(self, event: dict[str, Any]) -> dict[str, Any]:
        assigned = dict(event, eventId=self._next_id)
        self._next_id += 1
        self._events.append(assigned)
        return assigned

    def after(self, cursor: int) -> list[dict[str, Any]]:
        if not self._events:
            if cursor > 0:
                raise EventCursorExpired("cursor beyond available events")
            return []

        first_id = self._events[0].get("eventId", 0)
        if cursor < first_id - 1:
            raise EventCursorExpired(f"cursor {cursor} older than oldest {first_id}")

        return [e for e in self._events if e.get("eventId", 0) > cursor]

    async def stream(self, cursor: int | None = None, signal: asyncio.Event | None = None):
        current = cursor or 0
        while True:
            if signal and signal.is_set():
                break
            new_events = self.after(current)
            for event in new_events:
                current = event.get("eventId", current)
                yield event
            if not new_events:
                async with self._condition:
                    try:
                        await asyncio.wait_for(
                            self._condition.wait(),
                            timeout=1.0,
                        )
                    except asyncio.TimeoutError:
                        if signal and signal.is_set():
                            break
                        continue
