import asyncio
import logging
import re
import sys
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from uuid import UUID, uuid4

import asyncpg
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ValidationError
from starlette.datastructures import UploadFile

from app.admission import AdmissionController, AdmissionRejected
from app.config import LIGHTRAG_COMMIT, Settings
from app.contracts import (
    DocumentMetadata,
    DocumentMutationResponse,
    DocumentStatusResponse,
    ErrorResponse,
    ParseJobMetadata,
    ParseJobResponse,
    PlanRequest,
    QueryRequest,
    RerankRequest,
    RetrieveRequest,
    SynthesizeRequest,
)
from app.dependencies import probe_dependencies
from app.documents import DocumentError, DocumentService, purge_stale_uploads
from app.errors import DependencyFailure
from app.fast_mineru import FastMinerUClient
from app.instances import WorkspaceCache
from app.knowledge import KnowledgeService, KnowledgeValidationError
from app.model_leases import PostgresModelLeaseCoordinator
from app.models import create_lightrag
from app.parse_jobs import ParseJobService
from app.query import QueryService, RetrieveService
from app.security import (
    OPERATION_CONTEXTS,
    PostgresSecurityLedger,
    SecurityError,
    SecurityVerifier,
    VerifiedRequest,
)
from app.telemetry import Metrics, configure_safe_logging
from app.visual_description import OllamaVisualDescriptionClient

logger = logging.getLogger("uvicorn.error")


def knowledge_operation(path: str) -> str | None:
    for operation in OPERATION_CONTEXTS:
        suffix = operation.removeprefix("knowledge-")
        if path == f"/v1/knowledge/{suffix}":
            return operation
    return None


def error_response(code: str, retryable: bool, correlation_id: UUID, status: int) -> JSONResponse:
    return JSONResponse(
        ErrorResponse(code=code, retryable=retryable, correlationId=correlation_id).model_dump(
            mode="json"
        ),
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


def create_app(settings: Settings | None = None, runtime: object | None = None) -> FastAPI:
    settings = settings or Settings()
    configure_safe_logging()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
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
        app.state.model_digests = {}
        try:
            model_response = await app.state.http.get(
                str(settings.ollama_url).rstrip("/") + "/api/tags"
            )
            model_response.raise_for_status()
            available_model_digests = {
                item["name"]: item["digest"] for item in model_response.json()["models"]
            }
            for required in ("gemma4:26b", "bge-m3"):
                resolved = required if ":" in required else f"{required}:latest"
                digest = available_model_digests.get(required) or available_model_digests.get(
                    resolved
                )
                if digest is not None:
                    app.state.model_digests[required] = digest
        except Exception as error:
            logger.warning("model_probe_failed: %s", type(error).__name__)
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
            parse_timeout_seconds=settings.parse_timeout_seconds,
        )
        app.state.parse_jobs = ParseJobService(
            root=settings.working_dir / "parse-jobs",
            admission=app.state.admission,
            mineru_factory=lambda: FastMinerUClient(
                str(settings.mineru_url),
                timeout_seconds=settings.parse_timeout_seconds,
            ),
            fast_mineru_factory=lambda: FastMinerUClient(
                str(settings.mineru_url),
                timeout_seconds=settings.parse_timeout_seconds,
            ),
            visual_description_factory=lambda: OllamaVisualDescriptionClient(
                str(settings.ollama_url),
                model=settings.vlm_model,
                timeout_seconds=settings.parse_timeout_seconds,
            ),
            pipeline_version=settings.pipeline_hash,
            ttl_seconds=settings.parse_artifact_ttl_seconds,
            max_bytes=settings.max_file_bytes,
            max_pages=settings.max_pdf_pages,
            max_images=settings.max_pdf_images,
            max_pixels=settings.max_image_pixels,
            prefer_fast_pdf=True,
        )
        app.state.query = QueryService(settings.query_timeout_seconds)
        app.state.retrieve = RetrieveService(settings.query_timeout_seconds)
        app.state.knowledge = KnowledgeService(
            settings, lease_coordinator=app.state.lease_coordinator
        )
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
    async def verify(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        if request.url.path == "/health":
            return await call_next(request)
        correlation_text = request.headers.get("x-gemastik-correlation-id", "")
        try:
            correlation = UUID(correlation_text)
        except ValueError:
            correlation = uuid4()
        response = error_response("DEPENDENCY_UNAVAILABLE", True, correlation, 503)
        try:
            requested_operation = knowledge_operation(request.url.path)
            maximum = 524_288 if requested_operation else settings.max_file_bytes + 65_536
            raw_body = await bounded_body(request, maximum)
            headers = {key.lower(): value for key, value in request.headers.items()}
            if requested_operation:
                if headers.get("x-gemastik-operation", "") != requested_operation:
                    raise SecurityError("INVALID_REQUEST", 400)
                workspace = request.app.state.security.context_key(requested_operation)
            else:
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
                headers=headers,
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
            logger.exception("request_failed")
            request.app.state.metrics.increment("request", "internal_error")
        response.headers["x-correlation-id"] = str(correlation)
        return response

    @app.exception_handler(DocumentError)
    async def document_error(request: Request, error: DocumentError) -> JSONResponse:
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

    @app.exception_handler(KnowledgeValidationError)
    async def knowledge_validation_error(
        request: Request, error: KnowledgeValidationError
    ) -> JSONResponse:
        return error_response(
            error.code,
            error.status_code >= 500,
            UUID(request.state.security.correlation_id),
            error.status_code,
        )

    @app.exception_handler(DependencyFailure)
    async def dependency_failure(request: Request, error: DependencyFailure) -> JSONResponse:
        code = error.code
        if code not in {
            "OLLAMA_UNAVAILABLE",
            "MINERU_UNAVAILABLE",
            "VLM_UNAVAILABLE",
            "RERANKER_UNAVAILABLE",
            "DEPENDENCY_UNAVAILABLE",
        }:
            code = "DEPENDENCY_UNAVAILABLE"
        return error_response(
            code,
            error.retryable,
            UUID(request.state.security.correlation_id),
            503,
        )

    @app.exception_handler(AdmissionRejected)
    async def admission_error(request: Request, error: AdmissionRejected) -> JSONResponse:
        response = error_response(
            error.code,
            True,
            UUID(request.state.security.correlation_id),
            429,
        )
        response.headers["Retry-After"] = str(error.retry_after)
        return response

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "alive"}

    @app.get("/ready")
    async def ready(request: Request) -> JSONResponse:
        deps = await probe_dependencies(
            settings,
            request.app.state.pool,
            request.app.state.http,
        )
        ready_state = all(v == "healthy" for v in deps.values())
        snapshot = request.app.state.cache.snapshot()
        return JSONResponse(
            {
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
                        request.app.state.model_digests.get("bge-m3", "")
                    ),
                },
                "dependencies": dict(deps),
                "queue": request.app.state.admission.snapshot(),
            },
            status_code=200 if ready_state else 503,
        )

    @app.post("/v1/workspaces/{workspace_key}/documents", status_code=202)
    async def create_document(workspace_key: str, request: Request) -> dict[str, object]:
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

            async def operation() -> DocumentMutationResponse:
                nonlocal lease_transferred
                await register_document(request.app.state.pool, workspace_key, metadata)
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
    async def get_document(
        workspace_key: str, document_key: str, request: Request
    ) -> dict[str, object]:
        metadata, deleted = await document_metadata(
            request.app.state.pool, workspace_key, document_key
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
    async def delete_document(
        workspace_key: str, document_key: str, request: Request
    ) -> dict[str, object]:
        metadata, deleted = await document_metadata(
            request.app.state.pool, workspace_key, document_key
        )
        if deleted:
            return DocumentMutationResponse(
                documentKey=document_key, status="deleted", replayed=True
            ).model_dump(mode="json")
        async with request.app.state.admission.ingestion():
            async with request.app.state.cache.acquire(workspace_key) as rag:

                async def operation() -> DocumentMutationResponse:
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
    async def query_stream(workspace_key: str, request: Request) -> StreamingResponse:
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

        async def body() -> AsyncIterator[str]:
            try:
                async for line in request.app.state.query.stream(rag, query):
                    yield line
            finally:
                await lease.__aexit__(None, None, None)
                await admission.__aexit__(None, None, None)

        return StreamingResponse(body(), media_type="application/x-ndjson")

    @app.post("/v1/workspaces/{workspace_key}/retrieve")
    async def retrieve_chunks(workspace_key: str, request: Request) -> dict[str, object]:
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise DocumentError("INVALID_REQUEST")
        try:
            retrieve_request = RetrieveRequest.model_validate_json(await request.body())
        except ValidationError as error:
            raise DocumentError("INVALID_REQUEST") from error
        async with request.app.state.admission.query():
            async with request.app.state.cache.acquire(workspace_key) as rag:
                result = await request.app.state.retrieve.retrieve(rag, retrieve_request)
        return result.model_dump(mode="json")

    @app.post("/v1/knowledge/plan")
    async def knowledge_plan(request: Request) -> dict[str, object]:
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise DocumentError("INVALID_REQUEST")
        try:
            plan_request = PlanRequest.model_validate_json(await request.body())
        except ValidationError as error:
            raise DocumentError("INVALID_REQUEST") from error
        async with request.app.state.admission.query():
            result = await request.app.state.knowledge.plan(plan_request)
        return result.model_dump(mode="json")

    @app.post("/v1/knowledge/rerank")
    async def knowledge_rerank(request: Request) -> dict[str, object]:
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise DocumentError("INVALID_REQUEST")
        try:
            rerank_request = RerankRequest.model_validate_json(await request.body())
        except ValidationError as error:
            raise DocumentError("INVALID_REQUEST") from error
        async with request.app.state.admission.query():
            result = await request.app.state.knowledge.rerank(rerank_request)
        return result.model_dump(mode="json")

    @app.post("/v1/knowledge/synthesize")
    async def knowledge_synthesize(request: Request) -> dict[str, object]:
        if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            raise DocumentError("INVALID_REQUEST")
        try:
            synthesize_request = SynthesizeRequest.model_validate_json(await request.body())
        except ValidationError as error:
            raise DocumentError("INVALID_REQUEST") from error
        async with request.app.state.admission.query():
            result = await request.app.state.knowledge.synthesize(synthesize_request)
        return result.model_dump(mode="json")

    @app.post("/v1/workspaces/{workspace_key}/parse-jobs", status_code=202)
    async def create_parse_job(workspace_key: str, request: Request) -> dict[str, object]:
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

        async def operation() -> ParseJobResponse:
            return await request.app.state.parse_jobs.create(workspace_key, metadata, body)

        return (
            await run_idempotent(
                request.app.state.ledger,
                request.state.security,
                operation,
                ParseJobResponse,
            )
        ).model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}")
    async def get_parse_job(
        workspace_key: str, parse_job_key: str, request: Request
    ) -> dict[str, object]:
        result = await request.app.state.parse_jobs.status(workspace_key, parse_job_key)
        return result.model_dump(mode="json")

    @app.delete("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}", status_code=202)
    async def delete_parse_job(
        workspace_key: str, parse_job_key: str, request: Request
    ) -> dict[str, object]:
        async def operation() -> ParseJobResponse:
            return await request.app.state.parse_jobs.delete(workspace_key, parse_job_key)

        return (
            await run_idempotent(
                request.app.state.ledger,
                request.state.security,
                operation,
                ParseJobResponse,
            )
        ).model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}/manifest")
    async def get_parse_manifest(
        workspace_key: str, parse_job_key: str, request: Request
    ) -> dict[str, object]:
        result = await request.app.state.parse_jobs.manifest(workspace_key, parse_job_key)
        return result.model_dump(mode="json")

    @app.get("/v1/workspaces/{workspace_key}/parse-jobs/{parse_job_key}/artifacts/{artifact_name}")
    async def get_parse_artifact(
        workspace_key: str, parse_job_key: str, artifact_name: str, request: Request
    ) -> FileResponse:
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


async def run_idempotent(
    ledger: PostgresSecurityLedger,
    verified: VerifiedRequest,
    operation: Callable[[], Awaitable[BaseModel]],
    response_model: type[BaseModel] | None = None,
) -> BaseModel:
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
