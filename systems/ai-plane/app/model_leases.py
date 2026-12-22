import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Protocol
from uuid import UUID

import asyncpg

Workload = str
logger = logging.getLogger("uvicorn.error")


class LeaseConnection(Protocol):
    async def fetchval(self, query: str, *args: object) -> bool:
        pass

    async def execute(self, query: str, *args: object) -> str:
        pass


class LeasePool(Protocol):
    def acquire(self) -> AbstractAsyncContextManager[LeaseConnection]:
        pass


class PostgresModelLeaseCoordinator:
    def __init__(
        self,
        pool: LeasePool,
        ttl_seconds: int = 30,
        poll_seconds: float = 0.1,
        waiter_ttl_seconds: int = 5,
        renewal_interval: float = 10.0,
    ) -> None:
        self._pool = pool
        self._ttl = ttl_seconds
        self._poll = poll_seconds
        self._waiter_ttl = waiter_ttl_seconds
        self._renewal_interval = renewal_interval
        self._renewal_tasks: dict[UUID, asyncio.Task[None]] = {}

    async def try_claim(self, workload: Workload, owner_id: UUID) -> bool:
        async with self._pool.acquire() as conn:
            return await conn.fetchval(
                "select gemastik_try_claim_model_lease($1, $2, $3)",
                owner_id,
                workload,
                self._ttl,
            )

    async def register_waiter(self, workload: Workload, owner_id: UUID) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                """
                insert into gemastik_model_waiters (owner_id, workload, expires_at)
                values ($1, $2, now() + ($3 || ' seconds')::interval)
                on conflict (owner_id) do update set
                  workload = excluded.workload,
                  expires_at = excluded.expires_at
                """,
                owner_id,
                workload,
                str(self._waiter_ttl),
            )

    async def release(self, owner_id: UUID) -> None:
        async with self._pool.acquire() as conn:
            await conn.execute(
                "delete from gemastik_model_leases where owner_id = $1",
                owner_id,
            )
            await conn.execute(
                "delete from gemastik_model_waiters where owner_id = $1",
                owner_id,
            )

    async def _renew_loop(self, owner_id: UUID) -> None:
        try:
            while True:
                await asyncio.sleep(self._renewal_interval)
                async with self._pool.acquire() as conn:
                    ok = await conn.fetchval(
                        "select gemastik_renew_model_lease($1, $2)",
                        owner_id,
                        self._ttl,
                    )
                    if not ok:
                        raise RuntimeError("LEASE_RENEWAL_FAILED")
        except asyncio.CancelledError:
            return
        except (asyncpg.PostgresError, asyncpg.InterfaceError, OSError, RuntimeError) as error:
            logger.debug("model_lease_renewal_stopped: %s", type(error).__name__)

    @asynccontextmanager
    async def acquire(self, workload: Workload, owner_id: UUID) -> AsyncGenerator[None]:
        try:
            await self.register_waiter(workload, owner_id)
            while not await self.try_claim(workload, owner_id):
                await asyncio.sleep(self._poll)
                await self.register_waiter(workload, owner_id)
            task = asyncio.create_task(self._renew_loop(owner_id))
            self._renewal_tasks[owner_id] = task
            try:
                yield
            finally:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    logger.debug("model_lease_renewal_cancelled")
                except (
                    asyncpg.PostgresError,
                    asyncpg.InterfaceError,
                    OSError,
                    RuntimeError,
                ) as error:
                    logger.debug("model_lease_renewal_cleanup_failed: %s", type(error).__name__)
                self._renewal_tasks.pop(owner_id, None)
        finally:
            await self.release(owner_id)
