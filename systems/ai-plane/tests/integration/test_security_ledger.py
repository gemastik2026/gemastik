import hashlib
import os
import uuid

import asyncpg
import pytest

from app.security import PostgresSecurityLedger, SecurityError

pytestmark = pytest.mark.skipif(
    "AI_PLANE_TEST_DATABASE_URL" not in os.environ,
    reason="requires the Task 12 isolated PostgreSQL profile",
)


@pytest.mark.asyncio
async def test_nonce_and_idempotency_survive_new_ledger_instances() -> None:
    pool = await asyncpg.create_pool(os.environ["AI_PLANE_TEST_DATABASE_URL"])
    try:
        first = PostgresSecurityLedger(pool)
        second = PostgresSecurityLedger(pool)
        fingerprint = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
        assert await first.claim_nonce(fingerprint, 4_102_444_800)
        assert not await second.claim_nonce(fingerprint, 4_102_444_800)

        key = str(uuid.uuid4())
        request_hash = hashlib.sha256(b"same request").hexdigest()
        assert await first.begin_mutation(key, request_hash) == ("new", None, None)
        await first.finish_mutation(key, request_hash, 202, {"status": "pending"})
        assert await second.begin_mutation(key, request_hash) == (
            "completed",
            202,
            {"status": "pending"},
        )
        with pytest.raises(SecurityError, match="IDEMPOTENCY_CONFLICT"):
            await second.begin_mutation(key, hashlib.sha256(b"different").hexdigest())
    finally:
        await pool.close()
