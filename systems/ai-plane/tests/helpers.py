import base64
import hashlib
import hmac
import time
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.admission import AdmissionController
from app.config import Settings
from app.query import QueryService
from app.security import SecurityVerifier


class MemoryLedger:
    def __init__(self) -> None:
        self.nonces: set[str] = set()

    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool:
        if fingerprint in self.nonces:
            return False
        self.nonces.add(fingerprint)
        return True


@pytest.fixture
def test_settings(monkeypatch: pytest.MonkeyPatch) -> Settings:
    monkeypatch.setenv("AI_PLANE_SERVICE_TOKEN", "s" * 40)
    monkeypatch.setenv(
        "AI_PLANE_SIGNING_SECRET",
        base64.b64encode(bytes([9]) * 32).decode(),
    )
    monkeypatch.setenv("POSTGRES_PASSWORD", "p" * 32)
    return Settings()


def signed_headers(
    *,
    method: str,
    path: str,
    body: bytes,
    workspace: str,
    settings: Settings,
) -> dict[str, str]:
    timestamp = str(int(time.time()))
    nonce, correlation = str(uuid.uuid4()), str(uuid.uuid4())
    canonical = "\n".join(
        [
            method,
            path,
            hashlib.sha256(body).hexdigest(),
            timestamp,
            nonce,
            correlation,
            workspace,
            "",
            "1",
        ]
    )
    signature = hmac.new(
        base64.b64decode(
            settings.signing_secret.get_secret_value(),
            validate=True,
        ),
        canonical.encode(),
        hashlib.sha256,
    ).hexdigest()
    return {
        "authorization": f"Bearer {settings.service_token.get_secret_value()}",
        "x-gemastik-timestamp": timestamp,
        "x-gemastik-nonce": nonce,
        "x-gemastik-correlation-id": correlation,
        "x-gemastik-workspace-key": workspace,
        "x-gemastik-signature": f"v1={signature}",
    }


@pytest.fixture
def fake_runtime(test_settings: Settings) -> SimpleNamespace:
    async def token_stream() -> AsyncIterator[str]:
        yield "Jawaban aman."

    rag = AsyncMock()
    rag.aquery_llm.return_value = {
        "data": {
            "references": [
                {
                    "reference_id": "1",
                    "file_path": f"{'b' * 64}.txt",
                }
            ],
        },
        "llm_response": {
            "is_streaming": True,
            "response_iterator": token_stream(),
        },
    }

    class AcquireTracker:
        def __init__(self, impl: Callable[[str], AbstractAsyncContextManager[AsyncMock]]) -> None:
            self.impl = impl
            self.calls = 0

        @asynccontextmanager
        async def __call__(self, workspace: str) -> AsyncGenerator[AsyncMock]:
            self.calls += 1
            async with self.impl(workspace) as result:
                yield result

    class Cache:
        def __init__(self) -> None:
            self._acquire_impl = self._make_acquire()
            self.acquire = AcquireTracker(self._acquire_impl)

        def _make_acquire(self) -> Callable[[str], AbstractAsyncContextManager[AsyncMock]]:
            @asynccontextmanager
            async def _impl(_workspace: str) -> AsyncGenerator[AsyncMock]:
                yield rag

            return _impl

        def snapshot(self) -> dict[str, int]:
            return {"size": 1}

        async def close(self) -> None:
            return None

    return SimpleNamespace(
        security=SecurityVerifier(
            MemoryLedger(),
            service_token=test_settings.service_token.get_secret_value(),
            signing_secret=test_settings.signing_secret.get_secret_value(),
        ),
        ledger=AsyncMock(),
        admission=AdmissionController(),
        cache=Cache(),
        documents=AsyncMock(),
        query=QueryService(20),
        metrics=AsyncMock(),
        pool=AsyncMock(),
        http=AsyncMock(),
        background_tasks=set(),
        model_digests={"bge-m3": "test-digest"},
    )
