import asyncio
import hashlib
import logging
import math
import os
import re
from collections.abc import AsyncIterator
from contextlib import AbstractAsyncContextManager
from functools import partial
from pathlib import Path
from typing import Protocol
from uuid import UUID, uuid4

import numpy as np
from lightrag import LightRAG, RoleLLMConfig
from lightrag.llm.ollama import _ollama_model_if_cache, ollama_embed
from lightrag.rerank import cohere_rerank
from lightrag.utils import EmbeddingFunc

from app.config import ROLE_PROFILE, Settings, get_settings
from app.errors import DependencyFailure

logger = logging.getLogger("uvicorn.error")
OPAQUE_REFERENCE = re.compile(r"^([a-f0-9]{64})(?:\.\[[^\]]+\])?(?:\.[A-Za-z0-9]+)?$")


class LeaseCoordinator(Protocol):
    def acquire(self, workload: str, owner_id: UUID) -> AbstractAsyncContextManager[None]:
        pass


def storage_workspace_name(workspace: str) -> str:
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
    key = match.group(1)
    if not isinstance(key, str):
        raise ValueError("INVALID_LIGHTRAG_REFERENCE")
    return key


class OllamaRole(Protocol):
    async def __call__(
        self,
        prompt: str,
        system_prompt: str | None = None,
        history_messages: list[dict[str, str]] | None = None,
        enable_cot: bool = False,
        **kwargs: object,
    ) -> str | AsyncIterator[str]:
        pass


def ollama_role(
    *,
    model: str,
    host: str,
    thinking: bool,
    timeout: int,
    num_ctx: int = 32768,
    max_output: int | None = None,
    lease_coordinator: LeaseCoordinator | None = None,
    workload: str = "query",
) -> OllamaRole:
    async def _call(
        prompt: str,
        system_prompt: str | None,
        history_messages: list[dict[str, str]] | None,
        enable_cot: bool,
        **kwargs: object,
    ) -> str | AsyncIterator[str]:
        kwargs.pop("host", None)
        raw_options = kwargs.pop("options", {})
        if not isinstance(raw_options, dict):
            raise TypeError("options must be a dictionary")
        options = raw_options.copy()
        image_inputs = kwargs.pop("image_inputs", None)
        if image_inputs is not None and not isinstance(image_inputs, list):
            raise TypeError("image_inputs must be a list")
        options.update({"num_ctx": num_ctx, "temperature": 0.1})
        if max_output is not None:
            options["num_predict"] = max_output
        kwargs["think"] = thinking
        invocation = await _ollama_model_if_cache(
            model,
            prompt,
            system_prompt=system_prompt,
            history_messages=history_messages or [],
            enable_cot=enable_cot and thinking,
            host=host,
            timeout=timeout,
            options=options,
            image_inputs=image_inputs,
            **kwargs,
        )
        if not thinking or isinstance(invocation, str):
            return invocation

        async def stream_with_fallback() -> AsyncIterator[str]:
            produced = False
            async for chunk in invocation:
                if not chunk:
                    continue
                produced = True
                yield chunk
            if produced:
                return
            fallback = await _ollama_model_if_cache(
                model,
                prompt,
                system_prompt=system_prompt,
                history_messages=history_messages or [],
                enable_cot=False,
                host=host,
                timeout=timeout,
                options=options,
                image_inputs=image_inputs,
                **{**kwargs, "think": False},
            )
            if isinstance(fallback, str):
                if fallback:
                    yield fallback
                return
            async for chunk in fallback:
                if chunk:
                    yield chunk

        return stream_with_fallback()

    async def complete(
        prompt: str,
        system_prompt: str | None = None,
        history_messages: list[dict[str, str]] | None = None,
        enable_cot: bool = False,
        **kwargs: object,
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


async def safe_ollama_embed(texts: list[str], **kwargs: object) -> np.ndarray:
    try:
        result = await ollama_embed.func(texts, **kwargs)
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
    **_: object,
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
    if not results:
        raise DependencyFailure("RERANKER_UNAVAILABLE")
    seen: set[int] = set()
    previous = math.inf
    validated: list[dict[str, int | float]] = []
    for item in results:
        index = item.get("index")
        score = item.get("relevance_score")
        if (
            type(index) is not int
            or not 0 <= index < len(documents)
            or index in seen
            or (type(score) is not int and type(score) is not float)
            or not math.isfinite(score)
            or score > previous
        ):
            raise DependencyFailure("RERANKER_UNAVAILABLE")
        seen.add(index)
        previous = score
        validated.append({"index": index, "relevance_score": score})
    return validated


def configure_mineru_environment(settings: Settings) -> None:
    os.environ.pop("MINERU_HYBRID_EFFORT", None)
    os.environ.pop("MINERU_LOCAL_SERVER_URL", None)
    os.environ.update(
        {
            "MINERU_API_MODE": settings.mineru_api_mode,
            "MINERU_LOCAL_BACKEND": settings.mineru_local_backend,
            "MINERU_LOCAL_IMAGE_ANALYSIS": str(settings.mineru_local_image_analysis).lower(),
            "MINERU_ENABLE_TABLE": str(settings.mineru_enable_table).lower(),
            "MINERU_ENABLE_FORMULA": str(settings.mineru_enable_formula).lower(),
        }
    )


def create_lightrag(
    workspace: str,
    settings: Settings | None = None,
    lease_coordinator: LeaseCoordinator | None = None,
) -> LightRAG:
    settings = settings or get_settings()
    configure_mineru_environment(settings)
    internal_workspace = storage_workspace_name(workspace)
    host = str(settings.ollama_url).rstrip("/")
    role_configs = {
        role: RoleLLMConfig(
            func=ollama_role(
                model=values["model"],
                host=host,
                thinking=values["thinking"],
                timeout=600 if role in {"extract", "vlm"} else settings.query_timeout_seconds,
                num_ctx=values["num_ctx"],
                max_output=values["max_output"],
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
        for role, values in ROLE_PROFILE.items()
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
        role_llm_configs={**role_configs},
        embedding_func=embedding,
        embedding_batch_num=32,
        embedding_func_max_async=4,
        rerank_model_func=validated_vllm_rerank,
        rerank_model_max_async=5,
        default_rerank_timeout=10,
        vector_db_storage_cls_kwargs={"cosine_better_than_threshold": 0.2},
        entity_extract_max_gleaning=0,
        entity_extract_max_records=40,
        entity_extract_max_entities=20,
        vlm_process_enable=settings.vlm_process_enable,
        max_parallel_insert=1,
        max_parallel_parse_mineru=1,
        max_parallel_analyze=1,
        addon_params={"language": "Indonesian"},
    )
