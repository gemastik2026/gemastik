import pytest

from app.instances import WorkspaceCache


class FakeRag:
    def __init__(self, workspace: str) -> None:
        self.workspace = workspace
        self.initialized = False
        self.finalized = False

    async def initialize_storages(self) -> None:
        self.initialized = True

    async def finalize_storages(self) -> None:
        self.finalized = True


@pytest.mark.asyncio
async def test_cache_reuses_and_evicts_only_unleased_instances() -> None:
    created: list[FakeRag] = []

    def factory(workspace: str) -> FakeRag:
        rag = FakeRag(workspace)
        created.append(rag)
        return rag

    cache = WorkspaceCache(limit=2, factory=factory)
    async with cache.acquire("a" * 64) as first:
        async with cache.acquire("a" * 64) as again:
            assert first is again
        async with cache.acquire("b" * 64):
            async with cache.acquire("c" * 64):
                assert cache.snapshot()["size"] == 3
        assert not first.finalized
    await cache.trim()
    assert cache.snapshot()["size"] == 2
    assert sum(item.finalized for item in created) == 1
