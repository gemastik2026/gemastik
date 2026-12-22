import base64
import hashlib
import hmac
import time
import uuid
from typing import TypedDict

import pytest

from app.security import SecurityError, SecurityVerifier


class MemoryLedger:
    def __init__(self) -> None:
        self.nonces: set[str] = set()

    async def claim_nonce(self, fingerprint: str, expires_at: int) -> bool:
        if fingerprint in self.nonces:
            return False
        self.nonces.add(fingerprint)
        return True


class RequestArgs(TypedDict):
    method: str
    path: str
    workspace: str
    body: bytes


def signed_request(
    *,
    body: bytes = b'{"query":"aturan"}',
    idempotency: str = "",
) -> tuple[dict[str, str], RequestArgs, SecurityVerifier]:
    secret = bytes([9]) * 32
    institution = "00000000-0000-4000-8000-000000000001"
    agent = "00000000-0000-4000-8000-000000000002"
    workspace = hmac.new(bytes([7]) * 32, f"{institution}:{agent}".encode(), "sha256").hexdigest()
    timestamp = str(int(time.time()))
    nonce = str(uuid.uuid4())
    correlation = str(uuid.uuid4())
    path = f"/v1/workspaces/{workspace}/query/stream"
    canonical = "\n".join(
        [
            "POST",
            path,
            hashlib.sha256(body).hexdigest(),
            timestamp,
            nonce,
            correlation,
            workspace,
            idempotency,
            "1",
        ]
    )
    signature = hmac.new(secret, canonical.encode(), "sha256").hexdigest()
    headers = {
        "authorization": f"Bearer {'s' * 40}",
        "x-gemastik-timestamp": timestamp,
        "x-gemastik-nonce": nonce,
        "x-gemastik-correlation-id": correlation,
        "x-gemastik-workspace-key": workspace,
        "x-gemastik-signature": f"v1={signature}",
        **({"idempotency-key": idempotency} if idempotency else {}),
    }
    verifier = SecurityVerifier(
        MemoryLedger(), service_token="s" * 40, signing_secret=base64.b64encode(secret).decode()
    )
    return (
        headers,
        {
            "method": "POST",
            "path": path,
            "workspace": workspace,
            "body": body,
        },
        verifier,
    )


@pytest.mark.asyncio
async def test_valid_request_claims_nonce_and_replay_fails() -> None:
    headers, request, verifier = signed_request()
    verified = await verifier.verify(headers=headers, **request)
    assert verified.workspace_key == request["workspace"]
    with pytest.raises(SecurityError, match="NONCE_REPLAY"):
        await verifier.verify(headers=headers, **request)


@pytest.mark.asyncio
async def test_tampered_body_and_workspace_fail_closed() -> None:
    headers, request, verifier = signed_request()
    tampered = request.copy()
    tampered["body"] = b'{"query":"lain"}'
    with pytest.raises(SecurityError, match="SIGNATURE_INVALID"):
        await verifier.verify(headers=headers, **tampered)
    request["workspace"] = "f" * 64
    with pytest.raises(SecurityError, match="WORKSPACE_MISMATCH"):
        await verifier.verify(headers=headers, **request)


@pytest.mark.asyncio
async def test_fresh_nonce_retry_keeps_stable_mutation_hash() -> None:
    idempotency = "00000000-0000-4000-8000-000000000007"
    first_headers, first, verifier = signed_request(body=b"same mutation", idempotency=idempotency)
    second_headers, second, _ = signed_request(body=b"same mutation", idempotency=idempotency)
    first_result = await verifier.verify(headers=first_headers, mutation=True, **first)
    second_result = await verifier.verify(headers=second_headers, mutation=True, **second)
    assert first_result.nonce != second_result.nonce
    assert first_result.request_hash == second_result.request_hash
