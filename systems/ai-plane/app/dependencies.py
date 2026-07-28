import asyncio
import hashlib
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal, TypedDict

import asyncpg
import httpx

from app.config import MODELS_LOCK_PATH, MODELS_LOCK_SHA256, Settings, load_models_lock

logger = logging.getLogger("uvicorn.error")

StageName = Literal[
    "upload", "pipeline_ocr", "mineru_vlm", "lightrag_vlm",
    "extract", "embedding", "rerank", "query",
]


class DependencySnapshot(TypedDict):
    postgres: Literal["healthy", "unhealthy"]
    ollama: Literal["healthy", "unhealthy"]
    mineru_api: Literal["healthy", "unhealthy"]
    mineru_vlm: Literal["healthy", "unhealthy"]
    reranker: Literal["healthy", "unhealthy"]
    pipeline_profile: Literal["healthy", "unhealthy"]


def workspace_fingerprint(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()[:16]


@asynccontextmanager
async def stage_timer(
    stage: StageName,
    workspace_key: str,
    model: str = "",
    model_digest: str = "",
    queue_depth: int = 0,
) -> AsyncIterator[None]:
    start = time.monotonic()
    outcome = "ok"
    try:
        yield
    except BaseException:
        outcome = "error"
        raise
    finally:
        duration_ms = int((time.monotonic() - start) * 1000)
        logger.info(
            "stage=%s duration_ms=%d outcome=%s model=%s model_digest=%s"
            " workspace_hash=%s queue_depth=%d",
            stage,
            duration_ms,
            outcome,
            model,
            model_digest,
            workspace_fingerprint(workspace_key),
            queue_depth,
        )


async def probe_postgres(pool: asyncpg.Pool) -> bool:
    try:
        await pool.fetchval("select 1")
        return True
    except Exception:
        return False


async def probe_ollama(client: httpx.AsyncClient, settings: Settings) -> bool:
    try:
        response = await client.get(
            str(settings.ollama_url).rstrip("/") + "/api/tags"
        )
        response.raise_for_status()
        models = response.json().get("models", [])
        available: dict[str, str] = {}
        for m in models:
            available[str(m["name"])] = str(m["digest"])
        locked = load_models_lock()["ollama"]
        assert isinstance(locked, dict)
        for required in ("gemma4:e4b-it-qat", "gemma4:e2b-it-bf16", "bge-m3:latest"):
            digest = available.get(required)
            if digest is None:
                resolved = required if ":" in required else f"{required}:latest"
                digest = available.get(resolved)
            if digest is None:
                return False
            locked_entry = locked.get(required) or locked.get(
                required if ":" in required else f"{required}:latest"
            )
            if not isinstance(locked_entry, dict) or digest != str(locked_entry.get("digest", "")):
                return False
        return True
    except Exception:
        return False


async def probe_mineru_api(client: httpx.AsyncClient, settings: Settings) -> bool:
    try:
        response = await client.get(
            str(settings.mineru_url).rstrip("/") + "/health"
        )
        response.raise_for_status()
        return True
    except Exception:
        return False


async def probe_mineru_vlm(client: httpx.AsyncClient, settings: Settings) -> bool:
    try:
        response = await client.get(
            str(settings.mineru_local_server_url).rstrip("/") + "/health"
        )
        response.raise_for_status()
        return True
    except Exception:
        return False


async def probe_reranker(client: httpx.AsyncClient, settings: Settings) -> bool:
    try:
        base = str(settings.rerank_url).split("/v1/rerank", 1)[0]
        health = await client.get(f"{base}/health")
        health.raise_for_status()
        corpus = await client.post(
            str(settings.rerank_url),
            json={
                "query": "test",
                "documents": ["test document"],
                "model": settings.reranker_model,
            },
        )
        corpus.raise_for_status()
        return True
    except Exception:
        return False


async def probe_pipeline_profile() -> bool:
    try:
        current_hash = hashlib.sha256(MODELS_LOCK_PATH.read_bytes()).hexdigest()
        return current_hash == MODELS_LOCK_SHA256
    except Exception:
        return False


async def probe_dependencies(
    settings: Settings,
    pool: asyncpg.Pool,
    client: httpx.AsyncClient,
) -> DependencySnapshot:
    postgres_ok = await probe_postgres(pool)
    ollama_ok = await probe_ollama(client, settings)
    mineru_api_ok = await probe_mineru_api(client, settings)
    mineru_vlm_ok = await probe_mineru_vlm(client, settings)
    reranker_ok = await probe_reranker(client, settings)
    pipeline_profile_ok = await probe_pipeline_profile()
    return DependencySnapshot(
        postgres="healthy" if postgres_ok else "unhealthy",
        ollama="healthy" if ollama_ok else "unhealthy",
        mineru_api="healthy" if mineru_api_ok else "unhealthy",
        mineru_vlm="healthy" if mineru_vlm_ok else "unhealthy",
        reranker="healthy" if reranker_ok else "unhealthy",
        pipeline_profile="healthy" if pipeline_profile_ok else "unhealthy",
    )
