import base64
import hashlib
import hmac
import json
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol

import asyncpg


class SecurityError(RuntimeError):
    def __init__(self, code: str, status_code: int = 401) -> None:
        super().__init__(code)
        self.code = code
        self.status_code = status_code


class NonceLedger(Protocol):
    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool:
        pass


@dataclass(frozen=True)
class VerifiedRequest:
    workspace_key: str
    correlation_id: str
    nonce: str
    request_hash: str
    idempotency_key: str | None


class PostgresSecurityLedger:
    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool:
        async with self.pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute(
                    "delete from gemastik_request_nonces where expires_at < now()"
                )
                result = await connection.execute(
                    """
                    insert into gemastik_request_nonces (fingerprint, expires_at)
                    values ($1, to_timestamp($2))
                    on conflict do nothing
                    """,
                    fingerprint,
                    expires_at,
                )
                return isinstance(result, str) and result == "INSERT 0 1"

    async def begin_mutation(
        self, idempotency_key: str, request_hash: str
    ) -> tuple[str, int | None, dict[str, object] | None]:
        async with self.pool.acquire() as connection:
            async with connection.transaction():
                row = await connection.fetchrow(
                    """
                    select request_hash, state, status_code, response, lease_expires_at
                    from gemastik_mutation_results
                    where idempotency_key = $1
                    for update
                    """,
                    uuid.UUID(idempotency_key),
                )
                if row:
                    if not hmac.compare_digest(row["request_hash"], request_hash):
                        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)
                    if row["state"] == "running" and row["lease_expires_at"] < datetime.now(UTC):
                        await connection.execute(
                            """
                            update gemastik_mutation_results
                            set lease_expires_at = now() + interval '2 minutes',
                                updated_at = now()
                            where idempotency_key = $1
                            """,
                            uuid.UUID(idempotency_key),
                        )
                        return "new", None, None
                    state = row["state"]
                    if not isinstance(state, str):
                        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)
                    status_code = row["status_code"]
                    if status_code is not None and type(status_code) is not int:
                        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)
                    raw_response: object = row["response"]
                    if isinstance(raw_response, str):
                        raw_response = json.loads(raw_response)
                    if raw_response is None:
                        response: dict[str, object] | None = None
                    elif isinstance(raw_response, dict):
                        response = {}
                        for key, value in raw_response.items():
                            if not isinstance(key, str):
                                raise SecurityError("IDEMPOTENCY_CONFLICT", 409)
                            response[key] = value
                    else:
                        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)
                    return state, status_code, response
                await connection.execute(
                    """
                    insert into gemastik_mutation_results
                      (idempotency_key, request_hash, state)
                    values ($1, $2, 'running')
                    """,
                    uuid.UUID(idempotency_key),
                    request_hash,
                )
                return "new", None, None

    async def finish_mutation(
        self,
        idempotency_key: str,
        request_hash: str,
        status_code: int,
        response: dict[str, object],
    ) -> None:
        async with self.pool.acquire() as connection:
            result = await connection.execute(
                """
                update gemastik_mutation_results
                set state = 'completed', status_code = $3, response = $4, updated_at = now()
                where idempotency_key = $1 and request_hash = $2
                """,
                uuid.UUID(idempotency_key),
                request_hash,
                status_code,
                json.dumps(response, separators=(",", ":")),
            )
        if result != "UPDATE 1":
            raise SecurityError("IDEMPOTENCY_CONFLICT", 409)


@dataclass(frozen=True)
class ActiveContentResult:
    has_active_content: bool
    reason: str | None = None


_ACTIVE_CONTENT_PATTERNS = [
    b"VBA",
    b"macro",
    b"Macro",
    b"OLE",
    b"oleObject",
    b"ActiveX",
    b"externalReference",
    b"hyperlink",
    b"http://",
    b"https://",
    b"EncryptedPackage",
    b"EncryptionInfo",
]


def detect_active_content(data: bytes) -> ActiveContentResult:
    for pattern in _ACTIVE_CONTENT_PATTERNS:
        if pattern in data:
            return ActiveContentResult(
                has_active_content=True,
                reason=f"Pattern matched: {pattern[:20].decode('ascii', errors='replace')}",
            )
    return ActiveContentResult(has_active_content=False)


OPERATION_CONTEXTS = ("knowledge-plan", "knowledge-rerank", "knowledge-synthesize")


def derive_operation_context_key(signing_secret: bytes, operation: str) -> str:
    if operation not in OPERATION_CONTEXTS:
        raise SecurityError("INVALID_REQUEST", 400)
    return hmac.new(
        signing_secret,
        f"gemastik-operation-context:v1:{operation}".encode(),
        hashlib.sha256,
    ).hexdigest()


class SecurityVerifier:
    def __init__(
        self,
        ledger: NonceLedger,
        *,
        service_token: str,
        signing_secret: str,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.ledger = ledger
        self.service_token = service_token
        self.signing_secret = base64.b64decode(signing_secret, validate=True)
        self.clock = clock

    def context_key(self, operation: str) -> str:
        return derive_operation_context_key(self.signing_secret, operation)

    async def verify(
        self,
        *,
        method: str,
        path: str,
        workspace: str,
        body: bytes,
        headers: dict[str, str],
        mutation: bool = False,
    ) -> VerifiedRequest:
        authorization = headers.get("authorization", "")
        if not hmac.compare_digest(authorization, f"Bearer {self.service_token}"):
            raise SecurityError("UNAUTHORIZED")

        timestamp = headers.get("x-gemastik-timestamp", "")
        nonce = headers.get("x-gemastik-nonce", "")
        correlation = headers.get("x-gemastik-correlation-id", "")
        signed_workspace = headers.get("x-gemastik-workspace-key", "")
        signature = headers.get("x-gemastik-signature", "")
        idempotency = headers.get("idempotency-key", "")
        try:
            parsed_time = int(timestamp)
            uuid.UUID(nonce)
            uuid.UUID(correlation)
            if mutation:
                uuid.UUID(idempotency)
        except (ValueError, TypeError) as error:
            raise SecurityError("INVALID_REQUEST", 400) from error
        if abs(int(self.clock()) - parsed_time) > 60:
            raise SecurityError("SIGNATURE_EXPIRED")

        if len(signed_workspace) != 64 or any(
            character not in "0123456789abcdef" for character in signed_workspace
        ):
            raise SecurityError("INVALID_REQUEST", 400)
        if workspace and not hmac.compare_digest(signed_workspace, workspace):
            raise SecurityError("WORKSPACE_MISMATCH")

        body_hash = hashlib.sha256(body).hexdigest()
        canonical = "\n".join(
            [
                method.upper(),
                path,
                body_hash,
                timestamp,
                nonce,
                correlation,
                signed_workspace,
                idempotency,
                "1",
            ]
        )
        expected_signature = (
            "v1=" + hmac.new(self.signing_secret, canonical.encode(), hashlib.sha256).hexdigest()
        )
        if not hmac.compare_digest(signature, expected_signature):
            raise SecurityError("SIGNATURE_INVALID")

        nonce_fingerprint = hashlib.sha256(f"{authorization}:{nonce}".encode()).hexdigest()
        if not await self.ledger.claim_nonce(nonce_fingerprint, int(self.clock()) + 300):
            raise SecurityError("NONCE_REPLAY")

        stable_request = "\n".join(
            [
                method.upper(),
                path,
                body_hash,
                signed_workspace,
                idempotency,
                "1",
            ]
        )
        return VerifiedRequest(
            workspace_key=signed_workspace,
            correlation_id=correlation,
            nonce=nonce,
            request_hash=hashlib.sha256(stable_request.encode()).hexdigest(),
            idempotency_key=idempotency or None,
        )
