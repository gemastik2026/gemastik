from __future__ import annotations

import asyncio
import json
import os
import secrets
import tempfile
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from app.creator_sandbox.contracts import (
    CreatorSandboxRequest,
    CreatorSandboxResponse,
)
from app.creator_sandbox.runner import (
    BwrapSandboxRunner,
    SandboxError,
    SandboxLimits,
    SandboxRunnerPort,
    materialize_files,
)

# The decoded package ceiling is 20 MiB (MAX_PACKAGE_BYTES). Base64 expands by
# 4/3: base64(20 MiB) = ceil(20 * 1024 * 1024 / 3) * 4 = 27_962_028 bytes
# (~26.7 MiB). 32 MiB leaves room for the JSON framing (paths, argv, request_id)
# so a legitimate 20 MiB package is never rejected at the transport layer.
MAX_BODY_BYTES = 32 * 1024 * 1024


def _load_token() -> str:
    return os.environ.get("CREATOR_SANDBOX_TOKEN", "")


def _sanitize_output(value: str, limit: int) -> str:
    text = value.encode("utf-8", errors="replace").decode("utf-8", errors="replace")
    return text[:limit]


async def _bounded_body(request: Request, maximum: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > maximum:
                raise HTTPException(status_code=413, detail="PAYLOAD_TOO_LARGE")
        except ValueError as error:
            raise HTTPException(status_code=400, detail="INVALID_REQUEST") from error
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > maximum:
            raise HTTPException(status_code=413, detail="PAYLOAD_TOO_LARGE")
    return bytes(body)


def _error_body(code: str) -> JSONResponse:
    return JSONResponse({"error": code}, status_code=422)


def _parse_request(raw: bytes) -> CreatorSandboxRequest | None:
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(value, dict):
        return None
    try:
        return CreatorSandboxRequest.model_validate(value)
    except Exception:
        return None


class CreatorSandboxApi:
    def __init__(
        self,
        *,
        token: str,
        runner: SandboxRunnerPort,
        limits: SandboxLimits,
        semaphore: asyncio.Semaphore,
    ) -> None:
        self._token = token
        self._runner = runner
        self._limits = limits
        self._semaphore = semaphore

    def _require_auth(self, request: Request) -> None:
        header = request.headers.get("authorization", "")
        if not header.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="UNAUTHORIZED")
        provided = header[len("Bearer "):]
        if not secrets.compare_digest(provided, self._token):
            raise HTTPException(status_code=401, detail="UNAUTHORIZED")

    async def run_check(self, request: Request) -> JSONResponse:
        self._require_auth(request)
        raw = await _bounded_body(request, MAX_BODY_BYTES)
        payload = _parse_request(raw)
        if payload is None:
            return _error_body("INVALID_REQUEST")

        async with self._semaphore:
            workdir = tempfile.TemporaryDirectory(prefix="creator-sandbox-")
            try:
                root = Path(workdir.name)
                package_dir = root / "package"
                input_dir = root / "inputs"
                output_dir = root / "output"
                package_dir.mkdir()
                input_dir.mkdir()
                output_dir.mkdir()
                materialize_files(package_dir, payload.package_files)
                materialize_files(input_dir, payload.input_files)
                result = await self._runner.run(
                    argv=payload.argv,
                    package_dir=package_dir,
                    input_dir=input_dir,
                    output_dir=output_dir,
                    limits=self._limits,
                )
            except SandboxError as error:
                if error.code == "SANDBOX_UNAVAILABLE":
                    return self._respond(
                        CreatorSandboxResponse(
                            request_id=payload.request_id,
                            status="unavailable",
                            exit_code=None,
                            stdout="",
                            stderr="",
                            error_code=error.code,
                        )
                    )
                return self._respond(
                    CreatorSandboxResponse(
                        request_id=payload.request_id,
                        status="failed",
                        exit_code=None,
                        stdout="",
                        stderr="",
                        error_code=error.code,
                    )
                )
            finally:
                workdir.cleanup()

        return self._respond(
            CreatorSandboxResponse(
                request_id=payload.request_id,
                status="passed" if result.exit_code == 0 else "failed",
                exit_code=result.exit_code,
                stdout=_sanitize_output(result.stdout, self._limits.stdout_bytes),
                stderr=_sanitize_output(result.stderr, self._limits.stderr_bytes),
                error_code=None,
            )
        )

    @staticmethod
    def _respond(response: CreatorSandboxResponse) -> JSONResponse:
        return JSONResponse(response.model_dump(mode="json"))


def create_app(
    *,
    token: str | None = None,
    runner: SandboxRunnerPort | None = None,
    limits: SandboxLimits | None = None,
    max_concurrency: int = 2,
) -> FastAPI:
    bearer = token if token is not None else _load_token()
    sandbox = runner if runner is not None else BwrapSandboxRunner()
    hard_limits = limits or SandboxLimits()
    semaphore = asyncio.Semaphore(max_concurrency)
    api = CreatorSandboxApi(
        token=bearer,
        runner=sandbox,
        limits=hard_limits,
        semaphore=semaphore,
    )

    app = FastAPI(title="creator-sandbox", version="1", docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/v1/checks")
    async def run_check(request: Request) -> JSONResponse:
        return await api.run_check(request)

    return app
