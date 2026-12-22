import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager


class AdmissionRejected(RuntimeError):
    def __init__(self, code: str = "OVERLOADED", retry_after: int = 2) -> None:
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after


class AdmissionController:
    def __init__(self, query_limit: int = 5, ingestion_limit: int = 1) -> None:
        self.query_limit = query_limit
        self.ingestion_limit = ingestion_limit
        self.active_queries = 0
        self.waiting_queries = 0
        self.active_ingestions = 0
        self.lock = asyncio.Lock()

    @asynccontextmanager
    async def query(self) -> AsyncGenerator[None]:
        async with self.lock:
            self.waiting_queries += 1
            if self.active_queries >= self.query_limit:
                self.waiting_queries -= 1
                raise AdmissionRejected(retry_after=2)
            self.waiting_queries -= 1
            self.active_queries += 1
        try:
            yield
        finally:
            async with self.lock:
                self.active_queries -= 1

    @asynccontextmanager
    async def ingestion(self) -> AsyncGenerator[None]:
        async with self.lock:
            if (
                self.active_ingestions >= self.ingestion_limit
                or self.active_queries > 0
                or self.waiting_queries > 0
            ):
                raise AdmissionRejected(retry_after=10)
            self.active_ingestions += 1
        try:
            yield
        finally:
            async with self.lock:
                self.active_ingestions -= 1

    def snapshot(self) -> dict[str, int]:
        return {
            "activeQueries": self.active_queries,
            "waitingQueries": self.waiting_queries,
            "activeIngestions": self.active_ingestions,
        }
