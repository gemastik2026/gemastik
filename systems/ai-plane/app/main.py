import asyncio
import re
import sys
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import asyncpg
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import ValidationError
from starlette.datastructures import UploadFile

from app.admission import AdmissionController, AdmissionRejected
from app.config import LIGHTRAG_COMMIT, Settings, load_models_lock
from app.contracts import (
    DocumentMetadata,
    DocumentMutationResponse,
    DocumentStatusResponse,
    ErrorResponse,
    ParseJobMetadata,
    ParseJobResponse,
    QueryRequest,
)
from app.documents import DocumentError, DocumentService, purge_stale_uploads
from app.instances import WorkspaceCache
from app.model_leases import PostgresModelLeaseCoordinator
from app.models import create_lightrag
from app.office import OfficeConverter
from app.parse_jobs import ParseJobService
from app.query import QueryService
from app.security import PostgresSecurityLedger, SecurityError, SecurityVerifier
from app.telemetry import Metrics, configure_safe_logging


def error_response(code: str, retryable: bool, correlation_id: UUID, status: int):
    return JSONResponse(
        ErrorResponse(
            code=code, retryable=retryable, correlationId=correlation_id
        ).model_dump(mode="json"),
        status_code=status,
    )


async def bounded_body(request: Request, maximum: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > maximum:
                raise SecurityError("PAYLOAD_TOO_LARGE", 413)
        except ValueError as error:
            raise SecurityError("INVALID_REQUEST", 400) from error
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > maximum:
            raise SecurityError("PAYLOAD_TOO_LARGE", 413)
    raw = bytes(body)
    request._body = raw
    return raw


def create_app(settings: Settings | None = None, runtime=None) -> FastAPI:
    settings = settings or Settings()
    configure_safe_logging()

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
            password=settings.postgres_password.get_secret_value(),
            database=settings.postgres_database,
            min_size=2,
            max_size=settings.postgres_max_connections,
        )
        app.state.http = httpx.AsyncClient(timeout=2.0)
        model_response = await app.state.http.get(
            str(settings.ollama_url).rstrip("/") + "/api/tags"
        )
        model_response.raise_for_status()
        available_model_digests = {
            item["name"]: item["digest"] for item in model_response.json()["models"]
        }
        locked_models = load_models_lock()["ollama"]
        app.state.model_digests = {}
        for required in ("qwen3:14b", "bge-m3"):
            resolved = required if ":" in required else f"{required}:latest"
            digest = available_model_digests.get(required) or available_model_digests.get(resolved)
            if digest is None:
                raise RuntimeError("REQUIRED_MODEL_UNAVAILABLE")
            locked = locked_models.get(required) or locked_models.get(resolved)
            if not isinstance(locked, dict) or digest != locked.get("digest"):
                raise RuntimeError("MODEL_DIGEST_MISMATCH")
            app.state.model_digests[required] = digest
        app.state.background_tasks = set()
        app.state.lease_coordinator = PostgresModelLeaseCoordinator(app.state.pool)
        app.state.ledger = PostgresSecurityLedger(app.state.pool)
        app.state.security = SecurityVerifier(
            app.state.ledger,
            service_token=settings.service_token.get_secret_value(),
            signing_secret=settings.signing_secret.get_secret_value(),
        )
        app.state.admission = AdmissionController()
        app.state.cache = WorkspaceCache(
            settings.workspace_cache_limit,
            lambda workspace: create_lightrag(
                workspace, settings, lease_coordinator=app.state.lease_coordinator
            ),
        )
        app.state.documents = DocumentService(
            settings.working_dir,
            app.state.background_tasks,
            app.state.admission,
            office_converter=OfficeConverter(
                settings.working_dir,
                settings.converter_dir,
            ),
            parse_timeout_seconds=settings.parse_timeout_seconds,
        )
        app.state.parse_jobs = ParseJobService(
            root=settings.working_dir / "parse-jobs",
            admission=app.state.admission,
            office_converter=OfficeConverter(
                settings.working_dir,
                settings.converter_dir,
            ),
            pipeline_version=settings.pipeline_hash,
            ttl_seconds=settings.parse_artifact_ttl_seconds,
        )
        app.state.query = QueryService(settings.query_timeout_seconds)
        app.state.metrics = Metrics()
        await purge_stale_uploads(settings.working_dir, settings.parse_timeout_seconds)
        yield
        tasks = list(app.state.background_tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await app.state.cache.close()
        await app.state.http.aclose()
        await app.state.pool.close()

    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)

    @app.middleware("http")
    async def verify(request: Request, call_next):
        if request.url.path in {"/health", "/ready"}:
            return await call_next(request)
        correlation_text = request.headers.get("x-gemastik-correlation-id", "")
        try:
            correlation = UUID(correlation_text)
        except ValueError:
            correlation = uuid4()
        response = error_response("DEPENDENCY_UNAVAILABLE", True, correlation, 503)
        try:
            raw_body = await bounded_body(request, settings.max_file_bytes + 65_536)
            match = re.fullmatch(
                r"/v1/workspaces/(?P<workspace>[a-f0-9]{64})(?:/.*)?",
                request.url.path,
            )
            workspace = match.group("workspace") if match else ""
            context = await request.app.state.security.verify(
                method=request.method,
                path=request.url.path,
                workspace=workspace,
                body=raw_body,
                headers={key.lower(): value for key, value in request.headers.items()},
                mutation=request.method in {"POST", "DELETE"}
                and ("/documents" in request.url.path or "/parse-jobs" in request.url.path),
            )
            request.state.security = context
            response = await call_next(request)
        except SecurityError as error:
            response = error_response(
                error.code,
                error.status_code >= 500 or error.code == "OVERLOADED",
                correlation,
                error.status_code,
            )
        except Exception:
            request.app.state.metrics.increment("request", "internal_error")
        response.headers["x-correlation-id"] = str(correlation)
        return response

    @app.exception_handler(DocumentError)
    async def document_error(request: Request, error: DocumentError):
        status = {
            "NOT_FOUND": 404,
            "DOCUMENT_LIMIT_EXCEEDED": 413,
            "UNSUPPORTED_MEDIA_TYPE": 415,
            "PROCESSING_TIMEOUT": 503,
        }.get(error.code, 400)
        return error_response(
            error.code,
            error.retryable,
            UUID(request.state.security.correlation_id),
            status,
        )

    @app.exception_handler(AdmissionRejected)
    async def admission_error(request: Request, error: AdmissionRejected):
        response = error_response(
            error.code,
            True,
            UUID(request.state.security.correlation_id),
            429,
        )
        response.headers["Retry-After"] = str(error.retry_after)
        return response

    @app.get("/health")
    async def health():
        return {"status": "alive"}

    @app.get("/ready")
    async def ready(request: Request):
        async def probe(url: str) -> None:
            response = await request.app.state.http.get(url)
            response.raise_for_status()

        probes = {
            "postgres": request.app.state.pool.fetchval("select 1"),
            "ollama": probe(
                str(settings.ollama_url).rstrip("/") + "/api/tags"
            ),
            "mineru": probe(
                str(settings.mineru_url).rstrip("/") + "/health"
            ),
            "reranker": probe(
                str(settings.rerank_url).split("/v1/rerank", 1)[0] + "/health"
            ),
        }
        outcomes = await asyncio.gather(*probes.values(), return_exceptions=True)
        dependencies = {
            name: "healthy" if not isinstance(outcome, Exception) else "unhealthy"
            for name, outcome in zip(probes, outcomes, strict=True)
        }
        ready_state = all(value == "healthy" for value in dependencies.values())
        snapshot = request.app.state.cache.snapshot()
        return JSONResponse({
            "status": "ready" if ready_state else "not_ready",
            "apiVersion": "1",
            "lightragCommit": LIGHTRAG_COMMIT,
            "schemaVersion": settings.schema_version,
            "pipelineHash": settings.pipeline_hash,
            "workspace": {
                "algorithm": "hmac-sha256-v1",
                "cacheLimit": settings.workspace_cache_limit,
                "cacheSize": snapshot["size"],
            },
            "storage": {
                "kv": "PGKVStorage",
                "vector": "PGVectorStorage",
                "graph": "PGGraphStorage",
                "documentStatus": "PGDocStatusStorage",
            },
            "models": {
                "extract": settings.extract_model,
                "query": settings.query_model,
                "keyword": settings.keyword_model,
                "vlm": settings.vlm_model,
                "reranker": settings.reranker_model,
            },
            "embedding": {
                "model": settings.embedding_model,
                "dimensions": 1024,
                "prefixPolicy": "none",
                "fingerprint": settings.embedding_fingerprint(
                    request.app.state.model_digests["bge-m3"]
                ),
            },
            "dependencies": dependencies,
            "queue": request.app.state.admission.snapshot(),
        }, status_code=200 if ready_state else 503)

    @app.post("/v1/workspaces/{workspace_key}/documents", status_code=202)
    async def create_document(workspace_key: str, request: Request):
        if not request.headers.get("content-type", "").startswith("multipart/form-data;"):
            raise DocumentError("INVALID_DOCUMENT")
        form = await request.form()
        if set(form.keys()) != {"metadata", "file"}:
            raise DocumentError("INVALID_DOCUMENT")
        metadata_value = form["metadata"]
        upload = form["file"]
        if not isinstance(metadata_value, str) or not isinstance(upload, UploadFile):
            raise DocumentError("INVALID_DOCUMENT")
        try:
            metadata = DocumentMetadata.model_validate_json(metadata_value)
        except ValidationError as error:
            raise DocumentError("INVALID_DOCUMENT") from error
        body = await upload.read()
        if metadata.pipelineHash != settings.pipeline_hash:
            raise DocumentError("INVALID_DOCUMENT")
        cache_lease = request.app.state.cache.acquire(workspace_key)
        rag = await cache_lease.__aenter__()
        lease_transferred = False

        async def release_cache() -> None:
            await cache_lease.__aexit__(None, None, None)

        try:
            async def operation():
                nonlocal lease_transferred
                await register_document(
                    request.app.state.pool, workspace_key, metadata
                )
                result = await request.app.state.documents.enqueue(
                    rag,
                    metadata,
                    body,
                    on_complete=release_cache,
                )
                lease_transferred = True
                return result

            result = await run_idempotent(
                request.app.state.ledger,
                request.state.security,
                operation,
            )
        finally:
            if not lease_transferred:
                await cache_lease.__aexit__(None, None, None)
        return result.model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/documents/{document_key}")
    async def get_document(workspace_key: str, document_key: str, request: Request):
        metadata, deleted = await document_metadata(
            request.app.state.pool,
            workspace_key, document_key
        )
        if deleted:
            return DocumentStatusResponse(
                documentKey=document_key,
                status="deleted",
                contentChecksum=metadata.contentChecksum,
                pipelineHash=metadata.pipelineHash,
                failure=None,
            ).model_dump(mode="json")
        async with request.app.state.cache.acquire(workspace_key) as rag:
            result = await request.app.state.documents.status(rag, metadata)
        return result.model_dump(mode="json")

    @app.delete("/v1/workspaces/{workspace_key}/documents/{document_key}", status_code=202)
    async def delete_document(workspace_key: str, document_key: str, request: Request):
        metadata, deleted = await document_metadata(
            request.app.state.pool,
            workspace_key, document_key
        )
        if deleted:
            return DocumentMutationResponse(
                documentKey=document_key, status="deleted", replayed=True
            ).model_dump(mode="json")
        async with request.app.state.admission.ingestion():
            async with request.app.state.cache.acquire(workspace_key) as rag:
                async def operation():
                    result = await request.app.state.documents.delete(rag, metadata)
                    await request.app.state.pool.execute(
                        """
                        update gemastik_documents set deleted_at = now()
                        where workspace_key = $1 and document_key = $2
                        """,
                        workspace_key,
                        document_key,
                    )
                    return result

                result = await run_idempotent(
                    request.app.state.ledger,
                    request.state.security,
                    operation,
                )
        return result.model_dump(mode="json")

    @app.post("/v1/workspaces/{workspace_key}/query/stream")
    async def query_stream(workspace_key: str, request: Request):
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise DocumentError("INVALID_REQUEST")
        try:
            query = QueryRequest.model_validate_json(await request.body())
        except ValidationError as error:
            raise DocumentError("INVALID_REQUEST") from error
        admission = request.app.state.admission.query()
        lease = request.app.state.cache.acquire(workspace_key)
        await admission.__aenter__()
        try:
            rag = await lease.__aenter__()
        except BaseException:
            await admission.__aexit__(*sys.exc_info())
            raise

        async def body():
            try:
                async for line in request.app.state.query.stream(rag, query):
                    yield line
            finally:
                await lease.__aexit__(None, None, None)
                await admission.__aexit__(None, None, None)

        return StreamingResponse(body(), media_type="application/x-ndjson")

    @app.post("/v1/workspaces/{workspace_key}/parse-jobs", status_code=202)
    async def create_parse_job(workspace_key: str, request: Request):
        if not request.headers.get("content-type", "").startswith("multipart/form-data;"):
            raise DocumentError("INVALID_DOCUMENT")
        form = await request.form()
        if set(form.keys()) != {"metadata", "file"}:
            raise DocumentError("INVALID_DOCUMENT")
        metadata_value = form["metadata"]
        upload = form["file"]
        if not isinstance(metadata_value, str) or not isinstance(upload, UploadFile):
            raise DocumentError("INVALID_DOCUMENT")
        try:
            metadata = ParseJobMetadata.model_validate_json(metadata_value)
        except ValidationError as e:
            raise DocumentError("INVALID_DOCUMENT") from e
        body = await upload.read()

        async def operation():
            return await request.app.state.parse_jobs.create(workspace_key, metadata, body)

        return (await run_idempotent(
            request.app.state.ledger,
            request.state.security,
            operation,
            ParseJobResponse,
        )).model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}")
    async def get_parse_job(workspace_key: str, parse_job_key: str, request: Request):
        result = await request.app.state.parse_jobs.status(workspace_key, parse_job_key)
        return result.model_dump(mode="json")

    @app.delete("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}", status_code=202)
    async def delete_parse_job(workspace_key: str, parse_job_key: str, request: Request):
        async def operation():
            return await request.app.state.parse_jobs.delete(workspace_key, parse_job_key)

        return (await run_idempotent(
            request.app.state.ledger,
            request.state.security,
            operation,
            ParseJobResponse,
        )).model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}/manifest")
    async def get_parse_manifest(workspace_key: str, parse_job_key: str, request: Request):
        result = await request.app.state.parse_jobs.manifest(workspace_key, parse_job_key)
        return result.model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}/artifacts/{artifact_name}")
    async def get_parse_artifact(workspace_key: str, parse_job_key: str, artifact_name: str, request: Request):
        path, media_type = await request.app.state.parse_jobs.artifact(
            workspace_key, parse_job_key, artifact_name
        )
        return FileResponse(path=path, media_type=media_type)

    return app


async def register_document(
    pool: asyncpg.Pool,
    workspace_key: str,
    metadata: DocumentMetadata,
) -> None:
    await pool.execute(
        """
        insert into gemastik_documents (
          workspace_key, document_key, media_type, content_checksum, pipeline_hash
        ) values ($1, $2, $3, $4, $5)
        on conflict (workspace_key, document_key) do nothing
        """,
        workspace_key,
        metadata.documentKey,
        metadata.mediaType,
        metadata.contentChecksum,
        metadata.pipelineHash,
    )
    existing, deleted = await document_metadata(pool, workspace_key, metadata.documentKey)
    if deleted:
        # A failed ingestion is deliberately purged before retry. Revive its
        # immutable metadata row when the control plane retries the same
        # document key with a fresh idempotency generation.
        await pool.execute(
            """
            update gemastik_documents
            set media_type = $3, content_checksum = $4, pipeline_hash = $5, deleted_at = null
            where workspace_key = $1 and document_key = $2 and deleted_at is not null
            """,
            workspace_key,
            metadata.documentKey,
            metadata.mediaType,
            metadata.contentChecksum,
            metadata.pipelineHash,
        )
        return
    if (
        existing.documentKey,
        existing.mediaType,
        existing.contentChecksum,
        existing.pipelineHash,
    ) != (
        metadata.documentKey,
        metadata.mediaType,
        metadata.contentChecksum,
        metadata.pipelineHash,
    ):
        raise SecurityError("IDEMPOTENCY_CONFLICT", 409)


async def document_metadata(
    pool: asyncpg.Pool,
    workspace_key: str,
    document_key: str,
) -> tuple[DocumentMetadata, bool]:
    row = await pool.fetchrow(
        """
        select document_key, media_type, content_checksum, pipeline_hash, deleted_at
        from gemastik_documents
        where workspace_key = $1 and document_key = $2
        """,
        workspace_key,
        document_key,
    )
    if row is None:
        raise SecurityError("NOT_FOUND", 404)
    return (
        DocumentMetadata(
            documentKey=row["document_key"],
            filename="opaque",
            mediaType=row["media_type"],
            contentChecksum=row["content_checksum"],
            pipelineHash=row["pipeline_hash"],
        ),
        row["deleted_at"] is not None,
    )


async def run_idempotent(ledger, verified, operation, response_model=None):
    if not verified.idempotency_key:
        raise SecurityError("INVALID_REQUEST", 400)
    state, status_code, response = await ledger.begin_mutation(
        verified.idempotency_key,
        verified.request_hash,
    )
    if state == "completed":
        model = response_model or DocumentMutationResponse
        replay = model.model_validate(response)
        return replay.model_copy(update={"replayed": True})
    if state == "running":
        raise SecurityError("OVERLOADED", 409)
    try:
        result = await operation()
    except BaseException:
        await ledger.finish_mutation(
            verified.idempotency_key,
            verified.request_hash,
            500,
            {"error": "INTERNAL_ERROR"},
        )
        raise
    payload = result.model_dump(mode="json")
    await ledger.finish_mutation(
        verified.idempotency_key,
        verified.request_hash,
        202,
        payload,
    )
    return result
