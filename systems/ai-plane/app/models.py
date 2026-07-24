import re
from functools import partial
from pathlib import Path
from typing import Any, AsyncIterator, Callable
from uuid import uuid4

from lightrag import LightRAG, RoleLLMConfig
from lightrag.llm.ollama import _ollama_model_if_cache, ollama_embed
from lightrag.rerank import cohere_rerank
from lightrag.utils import EmbeddingFunc

from app.config import Settings, get_settings
from app.mineru_compat import enforce_mineru_high_effort

OPAQUE_REFERENCE = re.compile(r"^([a-f0-9]{64})(?:\.\[[^\]]+\])?(?:\.[A-Za-z0-9]+)?$")


def model_profile() -> dict[str, dict[str, object]]:
    return {
        "extract": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "query": {"model": "gemma4:31b", "thinking": True, "num_ctx": 32768},
        "keyword": {"model": "qwen3:8b", "thinking": False, "num_ctx": 32768},
        "vlm": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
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
        options = dict(kwargs.pop("options", {}))
        options.update({"num_ctx": 32768, "temperature": 0.1})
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


def create_lightrag(
    workspace: str, settings: Settings | None = None, lease_coordinator=None
) -> LightRAG:
    settings = settings or get_settings()
    enforce_mineru_high_effort()
    host = str(settings.ollama_url).rstrip("/")
    profile = model_profile()
    role_configs = {
        role: RoleLLMConfig(
            func=ollama_role(
                model=str(values["model"]),
                host=host,
                thinking=bool(values["thinking"]),
                timeout=600 if role in {"extract", "vlm"} else settings.query_timeout_seconds,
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
            ollama_embed.func,
            embed_model=settings.embedding_model,
            host=host,
            query_prefix=None,
            document_prefix=None,
        ),
    )
    reranker = partial(
        cohere_rerank,
        model=settings.reranker_model,
        api_key="local-only",
        base_url=str(settings.rerank_url),
        enable_chunking=True,
        max_tokens_per_doc=480,
    )
    return LightRAG(
        working_dir=str(settings.working_dir / workspace),
        workspace=workspace,
        kv_storage="PGKVStorage",
        vector_storage="PGVectorStorage",
        graph_storage="PGGraphStorage",
        doc_status_storage="PGDocStatusStorage",
        llm_model_func=role_configs["extract"].func,
        llm_model_name=settings.extract_model,
        llm_model_kwargs={"host": host, "options": {"num_ctx": 32768}},
        role_llm_configs=role_configs,
        embedding_func=embedding,
        rerank_model_func=reranker,
        rerank_model_max_async=5,
        default_rerank_timeout=10,
        vector_db_storage_cls_kwargs={"cosine_better_than_threshold": 0.2},
        vlm_process_enable=True,
        max_parallel_insert=1,
        max_parallel_parse_mineru=1,
        max_parallel_analyze=1,
        addon_params={"language": "Indonesian"},
    )
