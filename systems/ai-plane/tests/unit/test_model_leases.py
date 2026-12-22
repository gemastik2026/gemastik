from datetime import UTC, datetime, timedelta
from typing import TypedDict
from uuid import UUID

import pytest

from app.model_leases import PostgresModelLeaseCoordinator


class Lease(TypedDict):
    workload: str
    expires_at: datetime


class FakeConn:
    def __init__(self, pool: "FakePool") -> None:
        self._pool = pool

    async def fetchval(self, query: str, *args: object) -> bool:
        if "gemastik_try_claim_model_lease" in query:
            owner_id, workload, ttl = args
            assert isinstance(owner_id, UUID)
            assert isinstance(workload, str)
            assert isinstance(ttl, int)
            return self._pool._try_claim(owner_id, workload, ttl)
        if "gemastik_renew_model_lease" in query:
            owner_id, ttl = args
            assert isinstance(owner_id, UUID)
            assert isinstance(ttl, int)
            return self._pool._renew(owner_id, ttl)
        return False

    async def execute(self, query: str, *args: object) -> str:
        if "insert into gemastik_model_waiters" in query.lower():
            owner_id, workload, ttl_seconds = args
            assert isinstance(owner_id, UUID)
            assert isinstance(workload, str)
            assert isinstance(ttl_seconds, str)
            self._pool.waiter_ttl_argument = ttl_seconds
            self._pool.waiters[owner_id] = {
                "workload": workload,
                "expires_at": datetime.now(UTC) + timedelta(seconds=int(ttl_seconds)),
            }
        elif "delete from gemastik_model_leases" in query.lower():
            owner_id = args[0]
            assert isinstance(owner_id, UUID)
            self._pool.leases.pop(owner_id, None)
            self._pool.released.add(owner_id)
        elif "delete from gemastik_model_waiters" in query.lower():
            owner_id = args[0]
            assert isinstance(owner_id, UUID)
            self._pool.waiters.pop(owner_id, None)
            self._pool.released.add(owner_id)
        elif "update gemastik_model_leases" in query.lower():
            owner_id, ttl_seconds = args
            assert isinstance(owner_id, UUID)
            assert isinstance(ttl_seconds, (int, str))
            if owner_id not in self._pool.leases:
                return "UPDATE 0"
            self._pool.leases[owner_id]["expires_at"] = datetime.now(UTC) + timedelta(
                seconds=int(ttl_seconds)
            )
            return "UPDATE 1"
        return "INSERT 0 1"


class FakePool:
    def __init__(self) -> None:
        self.leases: dict[UUID, Lease] = {}
        self.waiters: dict[UUID, Lease] = {}
        self.released: set[UUID] = set()
        self.waiter_ttl_argument: object | None = None

    def _clean_expired(self) -> None:
        now = datetime.now(UTC)
        self.leases = {k: v for k, v in self.leases.items() if v["expires_at"] > now}
        self.waiters = {k: v for k, v in self.waiters.items() if v["expires_at"] > now}

    def _try_claim(self, owner_id: UUID, workload: str, ttl: int) -> bool:
        self._clean_expired()

        if workload in ("evaluation", "ingestion"):
            if any(w["workload"] == "query" for w in self.waiters.values()):
                return False
            if any(lease["workload"] in ("query", "evaluation") for lease in self.leases.values()):
                return False
        elif workload == "query":
            if any(lease["workload"] == "evaluation" for lease in self.leases.values()) and not (
                owner_id in self.leases and self.leases[owner_id]["workload"] == "query"
            ):
                return False
            if sum(1 for lease in self.leases.values() if lease["workload"] == "query") >= 5:
                return False

        self.leases[owner_id] = {
            "workload": workload,
            "expires_at": datetime.now(UTC) + timedelta(seconds=ttl),
        }
        self.waiters.pop(owner_id, None)
        return True

    def _renew(self, owner_id: UUID, ttl: int) -> bool:
        if owner_id not in self.leases:
            return False
        self.leases[owner_id]["expires_at"] = datetime.now(UTC) + timedelta(seconds=ttl)
        return True

    def acquire(self) -> "_FakeAcquire":
        return _FakeAcquire(self)


class _FakeAcquire:
    def __init__(self, pool: FakePool) -> None:
        self._pool = pool

    async def __aenter__(self) -> FakeConn:
        return FakeConn(self._pool)

    async def __aexit__(self, *args: object) -> None:
        pass


@pytest.fixture
def fake_pool() -> FakePool:
    return FakePool()


@pytest.mark.asyncio
async def test_waiting_query_blocks_next_evaluation_but_not_inflight_evaluation(
    fake_pool: FakePool,
) -> None:
    leases = PostgresModelLeaseCoordinator(fake_pool, poll_seconds=0)
    first = await leases.try_claim("evaluation", UUID(int=1))
    assert first is True
    await leases.register_waiter("query", UUID(int=2))
    assert fake_pool.waiter_ttl_argument == "5"
    assert await leases.try_claim("evaluation", UUID(int=3)) is False
    assert await leases.try_claim("query", UUID(int=2)) is False
    await leases.release(UUID(int=1))
    assert await leases.try_claim("query", UUID(int=2)) is True


@pytest.mark.asyncio
async def test_context_manager_releases_after_model_failure(
    fake_pool: FakePool,
) -> None:
    leases = PostgresModelLeaseCoordinator(fake_pool, poll_seconds=0)
    failure: RuntimeError | None = None
    try:
        async with leases.acquire("evaluation", UUID(int=4)):
            raise RuntimeError("model failed")
    except RuntimeError as error:
        failure = error
    assert failure is not None
    assert str(failure) == "model failed"
    assert UUID(int=4) in fake_pool.released
