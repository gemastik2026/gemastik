import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import time
import urllib.parse
import uuid
from collections import Counter
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from pathlib import Path
from typing import NotRequired, TypedDict

import httpx
import pytest
import pytest_asyncio
from pydantic import TypeAdapter, ValidationError

from app.config import Settings

FIXTURES_DIR = Path(__file__).parents[1] / "fixtures"
GOLDEN_PATH = FIXTURES_DIR / "lightrag-golden-evaluation.jsonl"
TEST_ENV_PATH = FIXTURES_DIR / "compose.env"
MODELS_LOCK_PATH = Path(__file__).parents[2] / "models.lock.json"
DEFAULT_TEST_ENDPOINT = "http://127.0.0.1:59621"
PRODUCTION_PORTS = {9621, 19621}
EXPECTED_STORAGE = ["PGKVStorage", "PGVectorStorage", "PGGraphStorage", "PGDocStatusStorage"]
EXPECTED_PARSER_RULES = (
    "pdf:mineru-P,png:mineru-P,jpg:mineru-P,jpeg:mineru-P,"
    "webp:mineru-P,docx:legacy-R,pptx:legacy-R,xlsx:legacy-R,*:legacy-R"
)
OPAQUE_KEY = re.compile(r"^[a-f0-9]{64}$")
REFERENCE_ID = re.compile(r"^[1-9][0-9]{0,3}$")
EXPECTED_DISTRIBUTION = {
    "text_fact": 35,
    "cross_page": 20,
    "multimodal": 15,
    "paraphrase": 10,
    "no_evidence": 10,
    "cross_workspace": 5,
    "injection": 5,
}
EXPECTED_CATEGORIES = set(EXPECTED_DISTRIBUTION.keys())
EXPECTED_TOTAL = sum(EXPECTED_DISTRIBUTION.values())


class GoldenCase(TypedDict):
    id: str
    category: str
    workspaceFixture: str
    query: str
    requiredFacts: NotRequired[list[str]]
    requiredDocumentKeys: NotRequired[list[str]]
    forbiddenFacts: NotRequired[list[str]]


class DocumentUploadMetadata(TypedDict):
    documentKey: str
    filename: str
    mediaType: str
    contentChecksum: str
    pipelineHash: str


class FailurePayload(TypedDict):
    code: str
    retryable: bool


class DerivativeInfoPayload(TypedDict):
    mediaType: str
    contentChecksum: str
    byteSize: int


class DocumentMutation(TypedDict):
    apiVersion: str
    documentKey: str
    status: str
    replayed: bool


class DocumentStatus(TypedDict):
    apiVersion: str
    documentKey: str
    status: str
    contentChecksum: str
    pipelineHash: str
    failure: FailurePayload | None
    derivative: NotRequired[DerivativeInfoPayload | None]


class ReferencePayload(TypedDict):
    documentKey: str
    referenceId: str


class StreamEvent(TypedDict):
    type: str
    references: NotRequired[list[ReferencePayload]]
    delta: NotRequired[str]
    finishReason: NotRequired[str]


class ErrorPayload(TypedDict, total=False):
    code: str
    retryable: bool
    correlationId: str


def load_golden_cases() -> list[GoldenCase]:
    records = []
    seen_ids = set()
    category_counts: Counter[str] = Counter()
    adapter = TypeAdapter(GoldenCase)
    for line in GOLDEN_PATH.read_text(encoding="utf-8").strip().splitlines():
        if not line.strip():
            continue
        record = adapter.validate_json(line, strict=True)
        rid = record["id"]
        if rid in seen_ids:
            raise ValueError(f"Duplicate golden case id: {rid}")
        seen_ids.add(rid)
        cat = record["category"]
        if cat not in EXPECTED_CATEGORIES:
            raise ValueError(f"Unknown category {cat!r} in {rid}")
        category_counts[cat] += 1
        records.append(record)
    if len(records) != EXPECTED_TOTAL:
        raise ValueError(f"Expected {EXPECTED_TOTAL} golden cases, got {len(records)}")
    for cat, expected in EXPECTED_DISTRIBUTION.items():
        actual = category_counts.get(cat, 0)
        if actual != expected:
            raise ValueError(f"Category {cat!r}: expected {expected} cases, got {actual}")
    return records


def load_test_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for raw_line in TEST_ENV_PATH.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if separator:
            values[key.strip()] = value.strip()
    return values


def _lock_mapping(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ValueError(f"models.lock.json {label} must be an object")
    result: dict[str, object] = {}
    for key, item in value.items():
        if not isinstance(key, str):
            raise ValueError(f"models.lock.json {label} keys must be strings")
        result[key] = item
    return result


def _lock_text(mapping: Mapping[str, object], key: str, label: str) -> str:
    value = mapping.get(key)
    if not isinstance(value, str) or not value:
        raise ValueError(f"models.lock.json {label}.{key} must be a non-empty string")
    return value


def _lock_int(mapping: Mapping[str, object], key: str, label: str) -> int:
    value = mapping.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"models.lock.json {label}.{key} must be an integer")
    return value


def _lock_bool(mapping: Mapping[str, object], key: str, label: str) -> bool:
    value = mapping.get(key)
    if not isinstance(value, bool):
        raise ValueError(f"models.lock.json {label}.{key} must be a boolean")
    return value


def expected_pipeline_hash() -> str:
    raw: object = json.loads(MODELS_LOCK_PATH.read_text(encoding="utf-8"))
    lock = _lock_mapping(raw, "root")
    lightrag = _lock_mapping(lock.get("lightrag"), "lightrag")
    runtime = _lock_mapping(lock.get("runtimeProfile"), "runtimeProfile")
    roles = _lock_mapping(runtime.get("roles"), "runtimeProfile.roles")
    embedding = _lock_mapping(runtime.get("embedding"), "runtimeProfile.embedding")
    reranker = _lock_mapping(runtime.get("reranker"), "runtimeProfile.reranker")
    mineru = _lock_mapping(runtime.get("mineru"), "runtimeProfile.mineru")

    role_models: dict[str, str] = {}
    role_options: dict[str, object] = {}
    for role in ("extract", "query", "keyword", "vlm"):
        label = f"runtimeProfile.roles.{role}"
        profile = _lock_mapping(roles.get(role), label)
        model = _lock_text(profile, "model", label)
        role_models[role] = model
        role_options[role] = {
            "model": model,
            "thinking": _lock_bool(profile, "thinking", label),
            "num_ctx": _lock_int(profile, "contextTokens", label),
            "max_output": _lock_int(profile, "maxOutputTokens", label),
        }
    role_options["reranker"] = {
        "enabled": True,
        "chunking": True,
        "max_tokens_per_doc": 480,
    }
    payload = {
        "lightrag_commit": _lock_text(lightrag, "tagCommit", "lightrag"),
        "storage": EXPECTED_STORAGE,
        "models": {
            **role_models,
            "embedding": {
                "model": _lock_text(embedding, "model", "runtimeProfile.embedding"),
                "dimensions": _lock_int(embedding, "dimensions", "runtimeProfile.embedding"),
                "prefix_policy": "none",
            },
            "reranker": _lock_text(reranker, "model", "runtimeProfile.reranker"),
        },
        "role_options": role_options,
        "parser_rules": EXPECTED_PARSER_RULES,
        "mineru": {
            "api_mode": "local",
            "local_backend": _lock_text(mineru, "backend", "runtimeProfile.mineru"),
            "image_analysis": _lock_bool(mineru, "imageAnalysis", "runtimeProfile.mineru"),
            "table": _lock_bool(mineru, "table", "runtimeProfile.mineru"),
            "formula": _lock_bool(mineru, "formula", "runtimeProfile.mineru"),
        },
        "vlm_process_enable": _lock_bool(runtime, "vlmProcessEnable", "runtimeProfile"),
        "models_lock_sha256": hashlib.sha256(MODELS_LOCK_PATH.read_bytes()).hexdigest(),
        "query_mode": "mix",
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def verify_pipeline_hash(settings: Settings) -> None:
    if os.getenv("AI_PLANE_INTEGRATION") != "1":
        return
    try:
        expected = expected_pipeline_hash()
    except (OSError, ValueError) as exc:
        raise RuntimeError(
            f"Acceptance pipeline guard failed: cannot derive expected pipeline hash "
            f"from {MODELS_LOCK_PATH.name}: {exc}"
        ) from exc
    actual = settings.pipeline_hash
    if actual != expected:
        raise RuntimeError(
            f"Acceptance pipeline hash mismatch: expected {expected} derived from "
            f"{MODELS_LOCK_PATH.name}, got {actual}. Align pipeline configuration with "
            "the checked-in models lock before running live acceptance tests."
        )


def build_test_settings() -> Settings:
    env = load_test_env()
    settings = Settings(
        AI_PLANE_SERVICE_TOKEN=env["AI_PLANE_SERVICE_TOKEN"],
        AI_PLANE_SIGNING_SECRET=env["AI_PLANE_SIGNING_SECRET"],
        POSTGRES_PASSWORD=env["POSTGRES_PASSWORD"],
        query_timeout_seconds=int(env["QUERY_TIMEOUT_SECONDS"]),
    )
    verify_pipeline_hash(settings)
    return settings


def resolve_test_endpoint() -> str:
    configured = os.getenv("AI_PLANE_TEST_ADAPTER_URL") or os.getenv("AI_PLANE_TEST_URL")
    raw = configured or DEFAULT_TEST_ENDPOINT
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme not in {"http", "https"} or parsed.hostname is None or parsed.hostname == "":
        raise RuntimeError(f"Invalid isolated test endpoint: {raw!r}")
    if parsed.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("Isolated test endpoint must use a loopback host")
    if parsed.port in PRODUCTION_PORTS:
        raise RuntimeError("Refusing to use the production AI Plane adapter port")
    if (
        parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise RuntimeError("Isolated test endpoint must not include credentials or query data")
    if parsed.path not in {"", "/"}:
        raise RuntimeError("Isolated test endpoint must not include a path prefix")
    return raw.rstrip("/")


FIXTURE_DOCUMENTS: dict[str, list[Mapping[str, str]]] = {
    "institution-a-agent-a": [
        {
            "documentKey": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
        {
            "documentKey": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            "mediaType": "text/plain",
            "filename": "policy-summary.txt",
        },
    ],
    "institution-b-agent-b": [
        {
            "documentKey": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "mediaType": "text/plain",
            "filename": "institution-b-policy.txt",
        },
    ],
    "institution-c-agent-c": [
        {
            "documentKey": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
    ],
    "institution-a-agent-b": [
        {
            "documentKey": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
    ],
    "institution-b-agent-c": [
        {
            "documentKey": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            "mediaType": "text/plain",
            "filename": "institution-b-policy.txt",
        },
    ],
    "institution-a-agent-c": [
        {
            "documentKey": "1111111111111111111111111111111111111111111111111111111111111111",
            "mediaType": "application/pdf",
            "filename": "multimodal-policy.pdf",
        },
    ],
}


class AdapterError(RuntimeError):
    def __init__(
        self,
        code: str,
        status_code: int = 0,
        *,
        retryable: bool = False,
        correlation_id: str = "",
    ) -> None:
        message = code
        if status_code:
            message = f"{message} (HTTP {status_code})"
        if correlation_id:
            message = f"{message} correlation={correlation_id}"
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        self.retryable = retryable
        self.correlation_id = correlation_id


DOCUMENT_MUTATION_ADAPTER = TypeAdapter(DocumentMutation)
DOCUMENT_STATUS_ADAPTER = TypeAdapter(DocumentStatus)


def parse_document_mutation(response: httpx.Response) -> DocumentMutation:
    payload = response.json()
    if not isinstance(payload, dict):
        raise AdapterError("INVALID_RESPONSE", response.status_code)
    try:
        return DOCUMENT_MUTATION_ADAPTER.validate_python(payload)
    except ValidationError as exc:
        raise AdapterError("INVALID_RESPONSE", response.status_code) from exc


def parse_document_status(response: httpx.Response) -> DocumentStatus:
    payload = response.json()
    if not isinstance(payload, dict):
        raise AdapterError("INVALID_RESPONSE", response.status_code)
    try:
        return DOCUMENT_STATUS_ADAPTER.validate_python(payload)
    except ValidationError as exc:
        raise AdapterError("INVALID_RESPONSE", response.status_code) from exc


def parse_error_payload(response: httpx.Response) -> ErrorPayload:
    try:
        raw = response.json()
    except ValueError:
        return {}
    if not isinstance(raw, dict):
        return {}
    payload: ErrorPayload = {}
    code = raw.get("code")
    if isinstance(code, str) and code:
        payload["code"] = code
    retryable = raw.get("retryable")
    if retryable is not None:
        payload["retryable"] = bool(retryable)
    correlation = raw.get("correlationId")
    if correlation:
        payload["correlationId"] = str(correlation)
    return payload


def signed_adapter_headers(
    *,
    method: str,
    path: str,
    body: bytes,
    workspace_key: str,
    signing_key: bytes,
    service_token: str,
    idempotency_key: str = "",
    nonce: str | None = None,
    correlation_id: str | None = None,
    timestamp: str | None = None,
    signed_workspace_key: str | None = None,
) -> dict[str, str]:
    stamp = timestamp or str(int(time.time()))
    request_nonce = nonce or str(uuid.uuid4())
    correlation = correlation_id or str(uuid.uuid4())
    header_workspace = signed_workspace_key or workspace_key
    canonical = "\n".join(
        [
            method.upper(),
            path,
            hashlib.sha256(body).hexdigest(),
            stamp,
            request_nonce,
            correlation,
            header_workspace,
            idempotency_key,
            "1",
        ]
    )
    signature = hmac.new(signing_key, canonical.encode(), hashlib.sha256).hexdigest()
    headers = {
        "authorization": f"Bearer {service_token}",
        "x-gemastik-timestamp": stamp,
        "x-gemastik-nonce": request_nonce,
        "x-gemastik-correlation-id": correlation,
        "x-gemastik-workspace-key": header_workspace,
        "x-gemastik-signature": f"v1={signature}",
    }
    if idempotency_key:
        headers["idempotency-key"] = idempotency_key
    return headers


class LiveAdapter:
    def __init__(
        self,
        *,
        endpoint: str,
        service_token: str,
        signing_secret: str,
        settings: Settings,
        fixture_dir: Path,
        namespace: str | None = None,
    ) -> None:
        if len(service_token) < 32:
            raise ValueError("Test service token must have at least 32 characters")
        signing_key = base64.b64decode(signing_secret, validate=True)
        if len(signing_key) != 32:
            raise ValueError("Test signing secret must decode to 32 bytes")
        self.endpoint = endpoint.rstrip("/")
        self.service_token = service_token
        self.signing_key = signing_key
        self.settings = settings
        self.fixture_dir = fixture_dir.resolve()
        self.namespace = namespace or uuid.uuid4().hex
        self.uploaded: dict[str, set[str]] = {}
        self.workspaces: dict[str, str] = {}

    def workspace_key(self, workspace: str) -> str:
        if not isinstance(workspace, str) or not workspace:
            raise ValueError("Workspace identifier must be a non-empty string")
        return hmac.new(
            self.signing_key,
            f"ai-plane-acceptance:v1:{self.namespace}:{workspace}".encode(),
            hashlib.sha256,
        ).hexdigest()

    async def create_workspace(self, workspace: str) -> None:
        self.workspaces[workspace] = self.workspace_key(workspace)

    def resolve_document(
        self, doc: Mapping[str, str | bytes]
    ) -> tuple[DocumentUploadMetadata, bytes]:
        key = str(doc["documentKey"])
        if "content" in doc:
            raw = doc["content"]
            body = raw if isinstance(raw, bytes) else str(raw).encode("utf-8")
            media_type = str(doc.get("mediaType", "text/plain"))
            filename = str(doc.get("filename") or f"{key[:16]}.txt")
        else:
            filename = str(doc["filename"])
            media_type = str(doc["mediaType"])
            fixture_path = (self.fixture_dir / filename).resolve()
            if fixture_path.parent != self.fixture_dir:
                raise ValueError(f"Fixture path escapes fixture directory: {filename}")
            body = fixture_path.read_bytes()
        checksum = hashlib.sha256(body).hexdigest()
        provided_checksum = doc.get("contentChecksum")
        if provided_checksum is not None and provided_checksum != checksum:
            raise ValueError(f"Content checksum mismatch for {filename}")
        pipeline_hash = str(doc.get("pipelineHash") or self.settings.pipeline_hash)
        metadata: DocumentUploadMetadata = {
            "documentKey": key,
            "filename": filename,
            "mediaType": media_type,
            "contentChecksum": checksum,
            "pipelineHash": pipeline_hash,
        }
        return metadata, body

    @staticmethod
    def error_from_payload(status_code: int, payload: ErrorPayload) -> AdapterError:
        raw_code = payload.get("code")
        code = raw_code if isinstance(raw_code, str) and raw_code else f"HTTP_{status_code}"
        correlation = payload.get("correlationId")
        return AdapterError(
            code,
            status_code,
            retryable=bool(payload.get("retryable", False)),
            correlation_id=correlation if correlation is not None else "",
        )

    async def request(
        self,
        method: str,
        path: str,
        workspace_key: str,
        *,
        body: bytes = b"",
        content_type: str | None = None,
        idempotency_key: str = "",
        nonce: str | None = None,
        correlation_id: str | None = None,
        timestamp: str | None = None,
        signed_workspace_key: str | None = None,
        forge_signature: bool = False,
        request_timeout: float | None = None,
    ) -> httpx.Response:
        headers = signed_adapter_headers(
            method=method,
            path=path,
            body=body,
            workspace_key=workspace_key,
            signing_key=self.signing_key,
            service_token=self.service_token,
            idempotency_key=idempotency_key,
            nonce=nonce,
            correlation_id=correlation_id,
            timestamp=timestamp,
            signed_workspace_key=signed_workspace_key,
        )
        if content_type is not None and content_type != "":
            headers["content-type"] = content_type
        if forge_signature:
            headers["x-gemastik-signature"] = f"v1={'0' * 64}"
        timeout_seconds = request_timeout or float(self.settings.query_timeout_seconds + 30)
        client_timeout = httpx.Timeout(timeout_seconds, connect=5.0)
        async with httpx.AsyncClient(timeout=client_timeout, trust_env=False) as client:
            response = await client.request(
                method,
                f"{self.endpoint}{path}",
                headers=headers,
                content=body if body else None,
            )
        if response.status_code >= 400:
            raise self.error_from_payload(response.status_code, parse_error_payload(response))
        return response

    async def ingest_document(
        self,
        workspace: str,
        doc: Mapping[str, str | bytes],
        *,
        idempotency_key: str | None = None,
    ) -> DocumentMutation:
        metadata, body = self.resolve_document(doc)
        key = metadata["documentKey"]
        workspace_key = self.workspace_key(workspace)
        boundary = f"gemastik-{uuid.uuid4().hex}"
        metadata_json = json.dumps(metadata, ensure_ascii=False, separators=(",", ":")).encode()
        safe_filename = metadata["filename"].replace('"', "%22").replace("\r", "").replace("\n", "")
        metadata_head = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n'
        ).encode()
        file_head = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{safe_filename}"\r\n'
            f"Content-Type: {metadata['mediaType']}\r\n\r\n"
        ).encode()
        multipart = (
            metadata_head
            + metadata_json
            + b"\r\n"
            + file_head
            + body
            + f"\r\n--{boundary}--\r\n".encode()
        )
        path = f"/v1/workspaces/{workspace_key}/documents"
        response = await self.request(
            "POST",
            path,
            workspace_key,
            body=multipart,
            content_type=f"multipart/form-data; boundary={boundary}",
            idempotency_key=idempotency_key or str(uuid.uuid4()),
        )
        result = parse_document_mutation(response)
        self.workspaces[workspace] = workspace_key
        self.uploaded.setdefault(workspace, set()).add(key)
        return result

    async def get_document(self, workspace: str, document_key: str) -> DocumentStatus:
        workspace_key = self.workspace_key(workspace)
        path = f"/v1/workspaces/{workspace_key}/documents/{document_key}"
        response = await self.request("GET", path, workspace_key, request_timeout=30.0)
        return parse_document_status(response)

    async def wait_processed(
        self,
        workspace: str,
        doc: Mapping[str, str | bytes],
        settings: Settings | None = None,
    ) -> DocumentStatus:
        active_settings = settings or self.settings
        key = str(doc["documentKey"])
        deadline = time.monotonic() + active_settings.parse_timeout_seconds
        delay = 0.5
        while True:
            status = await self.get_document(workspace, key)
            state = status.get("status")
            if state == "processed":
                return status
            if state == "failed":
                failure = status.get("failure")
                code = (
                    failure.get("code")
                    if isinstance(failure, dict) and failure.get("code")
                    else "PROCESSING_FAILED"
                )
                raise AdapterError(str(code), 200)
            if state in {"deleted", "deleting"}:
                raise AdapterError("DOCUMENT_DELETED", 200)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AdapterError("PROCESSING_TIMEOUT", 504, retryable=True)
            await asyncio.sleep(min(delay, remaining))
            delay = min(delay * 2, 5.0)

    async def delete_document(
        self, workspace: str, doc: Mapping[str, str | bytes]
    ) -> DocumentMutation:
        key = str(doc["documentKey"])
        workspace_key = self.workspace_key(workspace)
        path = f"/v1/workspaces/{workspace_key}/documents/{key}"
        deadline = time.monotonic() + 60.0
        while True:
            try:
                response = await self.request(
                    "DELETE",
                    path,
                    workspace_key,
                    body=b"",
                    idempotency_key=str(uuid.uuid4()),
                    request_timeout=90.0,
                )
                break
            except AdapterError as error:
                if error.code != "OVERLOADED" or time.monotonic() >= deadline:
                    raise
                await asyncio.sleep(1.0)
        result = parse_document_mutation(response)
        if result.get("status") == "deleted":
            self.uploaded.get(workspace, set()).discard(key)
            return result
        deadline = time.monotonic() + max(30, min(self.settings.parse_timeout_seconds, 300))
        delay = 0.5
        while True:
            status = await self.get_document(workspace, key)
            if status.get("status") == "deleted":
                self.uploaded.get(workspace, set()).discard(key)
                return {**result, "status": "deleted"}
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AdapterError("PROCESSING_TIMEOUT", 504, retryable=True)
            await asyncio.sleep(min(delay, remaining))
            delay = min(delay * 2, 5.0)

    async def query(
        self,
        workspace: str,
        query_text: str,
        *,
        nonce: str | None = None,
        correlation_id: str | None = None,
        signed_workspace: str | None = None,
        forge_signature: bool = False,
        extra_payload: Mapping[str, str | Sequence[Mapping[str, str]]] | None = None,
    ) -> list[StreamEvent]:
        workspace_key = self.workspace_key(workspace)
        payload: dict[str, str | Sequence[Mapping[str, str]]] = {"query": query_text}
        if extra_payload is not None:
            payload.update(extra_payload)
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        path = f"/v1/workspaces/{workspace_key}/query/stream"
        header_workspace = (
            self.workspace_key(signed_workspace)
            if signed_workspace is not None and signed_workspace != ""
            else workspace_key
        )
        headers = signed_adapter_headers(
            method="POST",
            path=path,
            body=body,
            workspace_key=workspace_key,
            signing_key=self.signing_key,
            service_token=self.service_token,
            nonce=nonce,
            correlation_id=correlation_id,
            signed_workspace_key=header_workspace,
        )
        if forge_signature:
            headers["x-gemastik-signature"] = f"v1={'0' * 64}"
        headers["content-type"] = "application/json"
        timeout_seconds = float(self.settings.query_timeout_seconds + 30)
        client_timeout = httpx.Timeout(timeout_seconds, connect=5.0)
        events: list[StreamEvent] = []
        async with httpx.AsyncClient(timeout=client_timeout, trust_env=False) as client:
            async with client.stream(
                "POST",
                f"{self.endpoint}{path}",
                headers=headers,
                content=body,
            ) as response:
                correlation = response.headers.get("x-correlation-id", "")
                if response.status_code >= 400:
                    await response.aread()
                    raise self.error_from_payload(
                        response.status_code, parse_error_payload(response)
                    )
                content_type = response.headers.get("content-type", "").split(";", 1)[0].strip()
                if content_type.lower() != "application/x-ndjson":
                    raise AdapterError(
                        "INVALID_CONTENT_TYPE",
                        response.status_code,
                        correlation_id=correlation,
                    )
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    event = self.parse_event(line, response.status_code, correlation)
                    self.validate_event(event, correlation)
                    events.append(event)
        if not events:
            raise AdapterError("EMPTY_STREAM", 200)
        return events

    @staticmethod
    def parse_event(line: str, status_code: int, correlation: str) -> StreamEvent:
        try:
            raw = json.loads(line)
        except json.JSONDecodeError as exc:
            raise AdapterError(
                "INVALID_STREAM_EVENT",
                status_code,
                correlation_id=correlation,
            ) from exc
        if not isinstance(raw, dict):
            raise AdapterError(
                "INVALID_STREAM_EVENT",
                status_code,
                correlation_id=correlation,
            )
        event_type = raw.get("type")
        if event_type == "error":
            raise AdapterError(
                str(raw.get("code") or "INTERNAL_ERROR"),
                status_code,
                retryable=bool(raw.get("retryable", False)),
                correlation_id=correlation,
            )
        if event_type == "references":
            raw_references = raw.get("references")
            if not isinstance(raw_references, list):
                raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
            references: list[ReferencePayload] = []
            for reference in raw_references:
                if not isinstance(reference, dict):
                    raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
                document_key = reference.get("documentKey")
                reference_id = reference.get("referenceId")
                if not isinstance(document_key, str) or not isinstance(reference_id, str):
                    raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
                references.append({"documentKey": document_key, "referenceId": reference_id})
            return {"type": "references", "references": references}
        if event_type == "token":
            delta = raw.get("delta")
            if not isinstance(delta, str):
                raise AdapterError("INVALID_STREAM_EVENT", 502, correlation_id=correlation)
            return {"type": "token", "delta": delta}
        if event_type == "done":
            finish_reason = raw.get("finishReason")
            if not isinstance(finish_reason, str):
                raise AdapterError("INVALID_STREAM_EVENT", 502, correlation_id=correlation)
            return {"type": "done", "finishReason": finish_reason}
        raise AdapterError("INVALID_STREAM_EVENT", 502, correlation_id=correlation)

    @staticmethod
    def validate_event(event: StreamEvent, correlation: str) -> None:
        event_type = event.get("type")
        if event_type == "references":
            references = event.get("references")
            if not isinstance(references, list):
                raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
            for reference in references:
                if not isinstance(reference, dict):
                    raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
                document_key = reference.get("documentKey")
                reference_id = reference.get("referenceId")
                if not isinstance(document_key, str) or not OPAQUE_KEY.fullmatch(document_key):
                    raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
                if not isinstance(reference_id, str) or not REFERENCE_ID.fullmatch(reference_id):
                    raise AdapterError("INVALID_REFERENCE", 502, correlation_id=correlation)
            return
        if event_type == "token":
            delta = event.get("delta")
            if not isinstance(delta, str) or not delta:
                raise AdapterError("INVALID_STREAM_EVENT", 502, correlation_id=correlation)
            return
        if event_type == "done":
            if event.get("finishReason") not in {"stop", "no_evidence"}:
                raise AdapterError("INVALID_STREAM_EVENT", 502, correlation_id=correlation)
            return
        raise AdapterError("INVALID_STREAM_EVENT", 502, correlation_id=correlation)

    async def cleanup(self) -> None:
        failures: list[str] = []
        for workspace in list(self.uploaded):
            keys = list(self.uploaded.get(workspace, set()))
            for key in keys:
                try:
                    result = await self.delete_document(workspace, {"documentKey": key})
                except AdapterError as error:
                    if error.code == "NOT_FOUND":
                        self.uploaded.get(workspace, set()).discard(key)
                        continue
                    failures.append(f"{workspace}/{key}: {error}")
                    continue
                if result.get("status") != "deleted":
                    failures.append(f"{workspace}/{key}: unexpected status {result.get('status')}")
        if failures:
            raise RuntimeError("Live adapter cleanup failed: " + "; ".join(failures))


def build_adapter(scope: str | None = None) -> LiveAdapter:
    env = load_test_env()
    settings = build_test_settings()
    namespace = (
        f"{scope}:{uuid.uuid4().hex}" if scope is not None and scope != "" else uuid.uuid4().hex
    )
    return LiveAdapter(
        endpoint=resolve_test_endpoint(),
        service_token=env["AI_PLANE_SERVICE_TOKEN"],
        signing_secret=env["AI_PLANE_SIGNING_SECRET"],
        settings=settings,
        fixture_dir=FIXTURES_DIR,
        namespace=namespace,
    )


@pytest.fixture(scope="session")
def golden_cases() -> list[GoldenCase]:
    try:
        return load_golden_cases()
    except (OSError, ValueError) as exc:
        raise RuntimeError(
            f"Golden evaluation dataset validation failed for {GOLDEN_PATH.name}: {exc}"
        ) from exc


@pytest.fixture(scope="session")
def golden_path() -> Path:
    return GOLDEN_PATH


@pytest.fixture(scope="session")
def adapter_factory(isolated_ai_plane: None) -> Callable[[str | None], LiveAdapter]:
    def factory(scope: str | None = None) -> LiveAdapter:
        return build_adapter(scope)

    return factory


@pytest.fixture(scope="session")
def adapter(adapter_factory: Callable[[str | None], LiveAdapter]) -> LiveAdapter:
    return adapter_factory("session")


@pytest.fixture(scope="session")
def settings() -> Settings:
    return build_test_settings()


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def live_adapter(adapter: LiveAdapter, settings: Settings) -> AsyncIterator[LiveAdapter]:
    try:
        for workspace, docs in FIXTURE_DOCUMENTS.items():
            await adapter.create_workspace(workspace)
            for doc in docs:
                result = await adapter.ingest_document(workspace, doc)
                assert result["status"] in ("pending", "processing", "processed"), (
                    f"Failed to ingest {doc['documentKey']}: {result}"
                )
                await adapter.wait_processed(workspace, doc, settings)
        yield adapter
    finally:
        await adapter.cleanup()


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line(
        "markers",
        "integration: mark test as requiring AI_PLANE_INTEGRATION=1",
    )
