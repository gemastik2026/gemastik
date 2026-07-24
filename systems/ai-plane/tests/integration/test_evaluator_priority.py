import asyncio
import os
from uuid import UUID

import pytest

from app.model_leases import PostgresModelLeaseCoordinator
from tests.unit.test_model_leases import FakePool

pytestmark = pytest.mark.skipif(
    os.getenv("AI_PLANE_INTEGRATION") != "1",
    reason="requires the isolated AI-plane Compose profile",
)


@pytest.fixture
def fake_pool():
    return FakePool()


@pytest.fixture
def leases(fake_pool):
    return PostgresModelLeaseCoordinator(fake_pool, poll_seconds=0)


@pytest.mark.asyncio
async def test_query_wins_lease_after_evaluation_completes(leases):
    evaluation_id = UUID(int=1)
    query_id = UUID(int=2)
    next_evaluation_id = UUID(int=3)

    claimed = await leases.try_claim("evaluation", evaluation_id)
    assert claimed is True

    await leases.register_waiter("query", query_id)

    assert await leases.try_claim("evaluation", next_evaluation_id) is False

    await leases.release(evaluation_id)

    query_claimed = await leases.try_claim("query", query_id)
    assert query_claimed is True

    assert await leases.try_claim("evaluation", next_evaluation_id) is False

    await leases.release(query_id)

    assert await leases.try_claim("evaluation", next_evaluation_id) is True


@pytest.mark.asyncio
async def test_concurrent_query_waiters_respect_limit(leases):
    query_ids = [UUID(int=i) for i in range(7)]

    for qid in query_ids[:5]:
        await leases.register_waiter("query", qid)
        assert await leases.try_claim("query", qid) is True

    sixth = query_ids[5]
    await leases.register_waiter("query", sixth)
    assert await leases.try_claim("query", sixth) is False

    await leases.release(query_ids[0])
    assert await leases.try_claim("query", sixth) is True
