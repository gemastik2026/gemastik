from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from lightrag import LightRAG


def _default_factory(workspace: str) -> LightRAG:
    from app.models import create_lightrag

    return create_lightrag(workspace)


@dataclass
class Entry:
    rag: LightRAG
    leases: int = 0


class WorkspaceCache:
    def __init__(self, limit: int, factory: Callable[[str], LightRAG] = _default_factory) -> None:
        self.limit = limit
        self.factory = factory
        self.entries: OrderedDict[str, Entry] = OrderedDict()
        self.lock = asyncio.Lock()
        self.workspace_locks: dict[str, asyncio.Lock] = {}
        self.workspace_users: dict[str, int] = {}
        self.evictions = 0
        self._closed = False

    @asynccontextmanager
    async def acquire(self, workspace: str) -> AsyncIterator[LightRAG]:
        async with self.lock:
            if self._closed:
                raise RuntimeError("WORKSPACE_CACHE_CLOSED")
            workspace_lock = self.workspace_locks.setdefault(workspace, asyncio.Lock())
            self.workspace_users[workspace] = self.workspace_users.get(workspace, 0) + 1
        try:
            async with workspace_lock:
                async with self.lock:
                    entry = self.entries.get(workspace)
                if entry is None:
                    rag = self.factory(workspace)
                    await rag.initialize_storages()
                    entry = Entry(rag=rag)
                async with self.lock:
                    if workspace not in self.entries:
                        self.entries[workspace] = entry
                    entry.leases += 1
                    self.entries.move_to_end(workspace)
            try:
                yield entry.rag
            finally:
                async with self.lock:
                    entry.leases -= 1
                await self.trim()
        finally:
            async with self.lock:
                self.workspace_users[workspace] -= 1
                if self.workspace_users[workspace] == 0:
                    self.workspace_users.pop(workspace)
                    if workspace not in self.entries:
                        self.workspace_locks.pop(workspace, None)

    async def trim(self) -> None:
        victims: list[Entry] = []
        async with self.lock:
            for workspace, entry in list(self.entries.items()):
                if len(self.entries) <= self.limit:
                    break
                if entry.leases == 0:
                    victims.append(self.entries.pop(workspace))
                    self.evictions += 1
        for victim in victims:
            await victim.rag.finalize_storages()

    async def close(self) -> None:
        async with self.lock:
            if self.workspace_users or any(entry.leases for entry in self.entries.values()):
                raise RuntimeError("WORKSPACE_CACHE_BUSY")
            self._closed = True
            entries = list(self.entries.values())
            self.entries.clear()
            self.workspace_locks.clear()
            self.workspace_users.clear()
        for entry in entries:
            await entry.rag.finalize_storages()

    def snapshot(self) -> dict[str, int]:
        return {
            "limit": self.limit,
            "size": len(self.entries),
            "leased": sum(entry.leases for entry in self.entries.values()),
            "users": sum(self.workspace_users.values()),
            "evictions": self.evictions,
        }
