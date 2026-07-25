import asyncio
import hashlib
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import UUID

import asyncpg
import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from app.evaluator.config import EvaluatorSettings
from app.evaluator.coordinator import EvaluationCoordinator
from app.evaluator.events import EventRing
from app.security import PostgresSecurityLedger, SecurityVerifier, SecurityError


def create_evaluator_app(
    settings: EvaluatorSettings | None = None,
    runtime: object | None = None,
) -> FastAPI:
    settings = settings or EvaluatorSettings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if runtime is not None:
            for name, value in vars(runtime).items():
                setattr(app.state, name, value)
            yield
            return
        app.state.pool = await asyncpg.create_pool(
            host=settings.postgres_host,
            port=settings.postgres_port,
            user=settings.postgres_user,
            password=settings.postgres_password,
            database=settings.postgres_database,
            min_size=1,
            max_size=4,
        )
        app.state.http = httpx.AsyncClient(timeout=5.0)
        app.state.settings = settings
        app.state.session_semaphore = asyncio.Semaphore(1)
        app.state.event_ring = EventRing()

        app.state.security_verifier = SecurityVerifier(
            ledger=PostgresSecurityLedger(app.state.pool),
            service_token=settings.service_token,
            signing_secret=settings.signing_secret,
        )

        coordinator = EvaluationCoordinator(
            working_dir=settings.evaluator_working_dir,
            active_session_limit=settings.active_session_limit,
            idle_timeout=settings.idle_timeout_seconds,
            absolute_timeout=settings.absolute_timeout_seconds,
        )
        await coordinator.startup_cleanup()
        app.state.coordinator = coordinator

        yield
        await app.state.http.aclose()
        await app.state.pool.close()

    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)

    if runtime is not None:
        coordinator = EvaluationCoordinator(
            working_dir=Path("/tmp/skill-evaluator"),
            active_session_limit=1,
        )
        app.state.coordinator = coordinator

    @app.middleware("http")
    async def hmac_middleware(request: Request, call_next):
        if request.url.path in ("/health", "/ready"):
            return await call_next(request)
        verifier: SecurityVerifier | None = getattr(app.state, "security_verifier", None)
        if verifier is None:
            return JSONResponse({"error": "SECURITY_NOT_AVAILABLE"}, status_code=503)
        body = await request.body()
        try:
            verified = await verifier.verify(
                method=request.method,
                path=request.url.path,
                workspace=request.path_params.get("workspace", ""),
                body=body,
                headers=dict(request.headers),
                mutation=request.method in ("POST", "PUT", "DELETE"),
            )
            request.state.verified = verified
        except SecurityError as e:
            return JSONResponse({"error": e.code}, status_code=e.status_code)
        return await call_next(request)

    @app.get("/health")
    async def health():
        return {"status": "alive"}

    @app.get("/ready")
    async def ready():
        deps = {"postgres": "unhealthy", "ollama": "unhealthy"}
        try:
            await app.state.pool.fetchval("select 1")
            deps["postgres"] = "healthy"
        except Exception:
            pass
        try:
            r = await app.state.http.get(str(settings.ollama_url).rstrip("/") + "/api/tags")
            r.raise_for_status()
            deps["ollama"] = "healthy"
        except Exception:
            pass
        all_healthy = all(v == "healthy" for v in deps.values())
        return {
            "status": "ready" if all_healthy else "not_ready",
            "service": "skill-evaluator",
            "limits": {
                "activeSessions": settings.active_session_limit,
                "runsPerSession": settings.run_concurrency_limit,
            },
            "dependencies": deps,
        }

    @app.get("/v1/workspaces/{workspace}/skill-evaluations/{session_id}/events")
    async def stream_events(workspace: str, session_id: str, request: Request):
        cursor_text = (
            request.headers.get("last-event-id")
            or request.query_params.get("cursor")
            or "0"
        )
        try:
            cursor = int(cursor_text)
        except ValueError:
            cursor = 0
        signal = asyncio.Event()

        coordinator: EvaluationCoordinator | None = getattr(app.state, "coordinator", None)
        event_ring: EventRing | None = getattr(app.state, "event_ring", None)

        if coordinator is not None:
            try:
                uid = UUID(session_id)
                event_ring = coordinator._event_rings.get(uid)
            except ValueError:
                pass

        if event_ring is None:
            event_ring = getattr(app.state, "event_ring", None)

        if event_ring is None:
            async def empty_stream():
                yield f"id: {cursor}\nevent: evaluation\ndata: {{}}\n\n"
            return StreamingResponse(empty_stream(), media_type="text/event-stream")

        async def event_stream():
            try:
                async for event in event_ring.stream(cursor, signal):
                    event_id = event.get("eventId", 0)
                    yield f"id: {event_id}\nevent: evaluation\ndata: {json.dumps(event)}\n\n"
            except asyncio.CancelledError:
                pass

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store, no-transform",
                "X-Accel-Buffering": "no",
            },
        )

    @app.post("/v1/workspaces/{workspace}/skill-evaluations")
    async def create_evaluation(workspace: str, request: Request):
        coordinator: EvaluationCoordinator = getattr(app.state, "coordinator", None)
        if coordinator is None:
            return {"error": "EVALUATION_NOT_AVAILABLE"}
        body = await request.json()
        session_id = UUID(body.get("sessionId", "")) if body.get("sessionId") else UUID(int=0)
        if session_id.int == 0:
            session_id = UUID(int=len(coordinator._sessions) + 1)
        session = await coordinator.create(session_id, body)
        return {
            "sessionId": str(session.session_id),
            "apiVersion": "1",
            "status": "created",
        }

    @app.put("/v1/workspaces/{workspace}/skill-evaluations/{session_id}/inputs")
    async def upload_input(workspace: str, session_id: str, request: Request):
        coordinator: EvaluationCoordinator = getattr(app.state, "coordinator", None)
        if coordinator is None:
            return {"error": "EVALUATION_NOT_AVAILABLE"}
        uid = UUID(session_id)
        workspace_path = coordinator.workspace_path(uid)
        os.makedirs(workspace_path / "inputs", exist_ok=True)
        body = await request.body()
        filename = request.headers.get("X-Filename", "input.bin")
        input_id = UUID(bytes=hashlib.sha256(body[:4096]).digest()[:16])
        dest = workspace_path / "inputs" / str(input_id)
        tmp = dest.with_suffix(".tmp")
        with open(tmp, "xb") as f:
            f.write(body)
            f.flush()
            os.fsync(f.fileno())
        tmp.rename(dest)
        return {
            "inputId": str(input_id),
            "filename": filename,
            "byteSize": len(body),
        }

    @app.post("/v1/workspaces/{workspace}/skill-evaluations/{session_id}/commands")
    async def submit_command(workspace: str, session_id: str, request: Request):
        coordinator: EvaluationCoordinator = getattr(app.state, "coordinator", None)
        if coordinator is None:
            return {"error": "EVALUATION_NOT_AVAILABLE"}
        uid = UUID(session_id)
        body = await request.json()
        effects = await coordinator.command(uid, body)
        return {
            "type": "accepted",
            "commandId": str(UUID(int=len(effects))),
        }

    @app.post("/v1/workspaces/{workspace}/skill-evaluations/{session_id}/confirmations/{confirmation_id}")
    async def resolve_confirmation(workspace: str, session_id: str, confirmation_id: str, request: Request):
        coordinator: EvaluationCoordinator = getattr(app.state, "coordinator", None)
        if coordinator is None:
            return JSONResponse({"error": "EVALUATION_NOT_AVAILABLE"}, status_code=503)
        uid = UUID(session_id)
        cid = UUID(confirmation_id)
        body = await request.json()
        accepted = body.get("accepted", False)
        result = await coordinator.resolve_confirmation(uid, cid, accepted)
        if result is None:
            return JSONResponse({"error": "CONFIRMATION_NOT_FOUND"}, status_code=404)
        return {"status": "recorded"}

    @app.delete("/v1/workspaces/{workspace}/skill-evaluations/{session_id}")
    async def delete_evaluation(workspace: str, session_id: str):
        coordinator: EvaluationCoordinator = getattr(app.state, "coordinator", None)
        if coordinator is None:
            return {"error": "EVALUATION_NOT_AVAILABLE"}
        uid = UUID(session_id)
        await coordinator.cancel(uid)
        await coordinator.cleanup(uid)
        return {"status": "deleted"}

    return app
