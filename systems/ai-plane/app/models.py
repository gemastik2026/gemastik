import asyncio
import hashlib
import logging
import math
import os
import re
from functools import partial
from pathlib import Path
from typing import Any, AsyncIterator, Callable
from uuid import uuid4

import numpy as np
from lightrag import LightRAG, RoleLLMConfig
from lightrag.llm.ollama import _ollama_model_if_cache, ollama_embed
from lightrag.rerank import cohere_rerank
from lightrag.utils import EmbeddingFunc

from app.config import ROLE_PROFILE, Settings, get_settings
from app.errors import DependencyFailure

logger = logging.getLogger("uvicorn.error")
OPAQUE_REFERENCE = re.compile(r"^([a-f0-9]{64})(?:\.\[[^\]]+\])?(?:\.[A-Za-z0-9]+)?$")


def storage_workspace_name(workspace: str) -> str:
    """Map the public opaque key to an AGE-safe internal workspace name.

    LightRAG appends ``_chunk_entity_relation`` to its workspace when it
    creates an Apache AGE graph. A public key is intentionally 64 characters,
    which exceeds PostgreSQL's 63-byte identifier limit after that suffix is
    added. A prefixed 128-bit digest keeps the name deterministic, starts with
    a letter, and preserves tenant isolation without exposing the public key in
    database identifiers.
    """
    return "w_" + hashlib.sha256(workspace.encode("ascii")).hexdigest()[:32]


def model_profile() -> dict[str, dict[str, object]]:
    return {
        **{role: dict(values) for role, values in ROLE_PROFILE.items()},
        "embedding": {"model": "bge-m3", "dimensions": 1024, "prefix_policy": "none"},
        "reranker": {"model": "BAAI/bge-reranker-v2-m3"},
    }


def normalize_reference(file_path: str) -> str:
    basename = Path(file_path).name
    match = OPAQUE_REFERENCE.fullmatch(basename)
    if match is None:
        raise ValueError("INVALID_LIGHTRAG_REFERENCE")
    return match.group(1)


def ollama_role(
    *,
    model: str,
    host: str,
    thinking: bool,
    timeout: int,
    num_ctx: int = 32768,
    max_output: int | None = None,
    lease_coordinator=None,
    workload: str = "query",
) -> Callable[..., Any]:
    async def _call(
        prompt: str,
        system_prompt: str | None,
        history_messages: list[dict[str, str]] | None,
        enable_cot: bool,
        **kwargs: Any,
    ) -> str | AsyncIterator[str]:
        # LightRAG supplies llm_model_kwargs to role callbacks as well. The
        # adapter owns the internal Ollama endpoint, so avoid forwarding a
        # duplicate ``host`` keyword to its client.
        kwargs.pop("host", None)
        options = dict(kwargs.pop("options", {}))
        options.update({"num_ctx": num_ctx, "temperature": 0.1})
        if max_output is not None:
            options["num_predict"] = max_output
        kwargs["think"] = thinking
        return await _ollama_model_if_cache(
            model,
            prompt,
            system_prompt=system_prompt,
            history_messages=history_messages or [],
            enable_cot=enable_cot and thinking,
            host=host,
            timeout=timeout,
            options=options,
            **kwargs,
        )

    async def complete(
        prompt: str,
        system_prompt: str | None = None,
        history_messages: list[dict[str, str]] | None = None,
        enable_cot: bool = False,
        **kwargs: Any,
    ) -> str | AsyncIterator[str]:
        if lease_coordinator is not None:
            owner_id = uuid4()
            async with lease_coordinator.acquire(workload, owner_id):
                return await _call(prompt, system_prompt, history_messages, enable_cot, **kwargs)
        return await _call(prompt, system_prompt, history_messages, enable_cot, **kwargs)

    return complete


def validate_embeddings(values: object, expected_count: int) -> np.ndarray:
    try:
        vectors = np.asarray(values, dtype=np.float32)
    except (TypeError, ValueError, OverflowError) as error:
        raise DependencyFailure("EMBEDDING_INVALID") from error
    if vectors.shape != (expected_count, 1024) or not np.isfinite(vectors).all():
        raise DependencyFailure("EMBEDDING_INVALID")
    return vectors


async def safe_ollama_embed(*args: Any, **kwargs: Any) -> np.ndarray:
    texts = args[0] if args else kwargs.get("texts", [])
    try:
        result = await ollama_embed.func(*args, **kwargs)
        return validate_embeddings(result, expected_count=len(texts))
    except DependencyFailure:
        if len(texts) <= 1:
            raise
    except Exception:
        if len(texts) <= 1:
            raise

    vectors = await asyncio.gather(*(safe_ollama_embed([text], **kwargs) for text in texts))
    return validate_embeddings(np.concatenate(vectors, axis=0), expected_count=len(texts))


async def validated_vllm_rerank(
    query: str,
    documents: list[str],
    top_n: int | None = None,
    **_: Any,
) -> list[dict[str, int | float]]:
    try:
        results = await cohere_rerank(
            query=query,
            documents=documents,
            top_n=top_n,
            model="BAAI/bge-reranker-v2-m3",
            api_key="local-only",
            base_url=str(get_settings().rerank_url),
            enable_chunking=True,
            max_tokens_per_doc=480,
        )
    except Exception as error:
        raise DependencyFailure("RERANKER_UNAVAILABLE") from error
    if not isinstance(results, list) or not all(isinstance(item, dict) for item in results):
        raise DependencyFailure("RERANKER_UNAVAILABLE")
    indices = [item.get("index") for item in results]
    scores = [item.get("relevance_score") for item in results]
    valid_indices = all(
        type(index) is int and 0 <= index < len(documents) for index in indices
    ) and len(indices) == len(set(indices))
    valid_scores = all(
        type(score) in (int, float) and math.isfinite(score) for score in scores
    )
    ordered = valid_scores and all(
        left >= right for left, right in zip(scores, scores[1:])
    )
    if not results or not valid_indices or not valid_scores or not ordered:
        raise DependencyFailure("RERANKER_UNAVAILABLE")
    return results


def enforce_postgres_age_compat() -> None:
    """Ignore Apache AGE's duplicate-graph SQLSTATE during pool setup.

    LightRAG treats a pre-existing graph as normal, but its pinned client only
    catches a subset of duplicate errors. PostgreSQL reports ``42P06`` for
    an existing AGE graph, so each new pooled connection otherwise retries
    unnecessarily and can interrupt document indexing.
    """
    from lightrag.kg.postgres_impl import PostgreSQLDB

    current = PostgreSQLDB.configure_age
    if getattr(current, "_gemastik_duplicate_graph_compatible", False):
        return

    async def configure_age(connection: Any, graph_name: str) -> None:
        try:
            await current(connection, graph_name)
        except Exception as error:
            if getattr(error, "sqlstate", None) == "42P06":
                return
            raise

    configure_age._gemastik_duplicate_graph_compatible = True  # type: ignore[attr-defined]
    PostgreSQLDB.configure_age = staticmethod(configure_age)


def configure_mineru_environment(settings: Settings) -> None:
    """Keep the patched LightRAG MinerU client aligned with adapter settings."""
    os.environ.update(
        {
            "MINERU_API_MODE": settings.mineru_api_mode,
            "MINERU_LOCAL_BACKEND": settings.mineru_local_backend,
            "MINERU_HYBRID_EFFORT": settings.mineru_hybrid_effort,
            "MINERU_LOCAL_SERVER_URL": str(settings.mineru_local_server_url).rstrip("/"),
            "MINERU_LOCAL_IMAGE_ANALYSIS": str(settings.mineru_local_image_analysis).lower(),
            "MINERU_ENABLE_TABLE": str(settings.mineru_enable_table).lower(),
            "MINERU_ENABLE_FORMULA": str(settings.mineru_enable_formula).lower(),
        }
    )


def create_lightrag(
    workspace: str, settings: Settings | None = None, lease_coordinator=None
) -> LightRAG:
    settings = settings or get_settings()
    configure_mineru_environment(settings)
    internal_workspace = storage_workspace_name(workspace)
    enforce_postgres_age_compat()
    host = str(settings.ollama_url).rstrip("/")
    profile = model_profile()
    role_configs = {
        role: RoleLLMConfig(
            func=ollama_role(
                model=str(values["model"]),
                host=host,
                thinking=bool(values["thinking"]),
                timeout=600 if role in {"extract", "vlm"} else settings.query_timeout_seconds,
                num_ctx=int(values.get("num_ctx", 32768)),
                max_output=(
                    int(values["max_output"])
                    if values.get("max_output") is not None
                    else None
                ),
                lease_coordinator=lease_coordinator,
                workload="ingestion" if role in {"extract", "vlm"} else "query",
            ),
            max_async=1 if role in {"extract", "vlm"} else 5,
            timeout=600 if role in {"extract", "vlm"} else settings.query_timeout_seconds,
            metadata={
                "binding": "ollama",
                "model": values["model"],
                "host": host,
                "thinking": values["thinking"],
            },
        )
        for role, values in profile.items()
        if role in {"extract", "query", "keyword", "vlm"}
    }
    embedding = EmbeddingFunc(
        embedding_dim=1024,
        max_token_size=8192,
        model_name=settings.embedding_model,
        supports_asymmetric=False,
        func=partial(
            safe_ollama_embed,
            embed_model=settings.embedding_model,
            host=host,
            query_prefix=None,
            document_prefix=None,
        ),
    )
    return LightRAG(
        working_dir=str(settings.working_dir / internal_workspace),
        workspace=internal_workspace,
        kv_storage="PGKVStorage",
        vector_storage="PGVectorStorage",
        graph_storage="PGGraphStorage",
        doc_status_storage="PGDocStatusStorage",
        llm_model_func=role_configs["extract"].func,
        llm_model_name=settings.extract_model,
        llm_model_kwargs={"host": host, "options": {"num_ctx": 8192}},
        role_llm_configs=role_configs,
        embedding_func=embedding,
        # A scanned document can yield hundreds of entities and relations.
        # Sending those embeddings one at a time turns the graph-merge stage
        # into a multi-minute serial queue even after OCR has completed.
        # Keep the same embedding model and graph semantics, but batch writes
        # so the local embedding server can use the available GPU efficiently.
        embedding_batch_num=32,
        embedding_func_max_async=4,
        rerank_model_func=validated_vllm_rerank,
        rerank_model_max_async=5,
        default_rerank_timeout=10,
        vector_db_storage_cls_kwargs={"cosine_better_than_threshold": 0.2},
        entity_extract_max_gleaning=0,
        entity_extract_max_records=40,
        entity_extract_max_entities=20,
        # MinerU marks figures that need semantic interpretation in its parsed
        # output. LightRAG must run the configured VLM role for those sources.
        vlm_process_enable=settings.vlm_process_enable,
        max_parallel_insert=1,
        max_parallel_parse_mineru=1,
        max_parallel_analyze=1,
        addon_params={"language": "Indonesian"},
    )
