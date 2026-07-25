import pytest

from app import models
from app.models import model_profile, normalize_reference, ollama_role, storage_workspace_name


def test_model_profile_assigns_all_roles() -> None:
    profile = model_profile()
    assert profile == {
        "extract": {
            "model": "qwen3:14b",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 768,
        },
        "query": {"model": "qwen3:14b", "thinking": True, "num_ctx": 32768},
        "keyword": {"model": "qwen3:14b", "thinking": False, "num_ctx": 32768},
        "vlm": {"model": "qwen3:14b", "thinking": False, "num_ctx": 32768},
        "embedding": {"model": "bge-m3", "dimensions": 1024, "prefix_policy": "none"},
        "reranker": {"model": "BAAI/bge-reranker-v2-m3"},
    }


def test_reference_projection_strips_parser_hint_and_extension() -> None:
    key = "a" * 64
    assert normalize_reference(f"/data/{key}.[mineru-iteP].pdf") == key
    assert normalize_reference(key) == key


def test_storage_workspace_name_is_stable_and_age_safe() -> None:
    public_key = "a" * 64
    internal = storage_workspace_name(public_key)

    assert internal == storage_workspace_name(public_key)
    assert internal.startswith("w_")
    assert len(internal) == 34
    assert len(f"{internal}_chunk_entity_relation") <= 63
    assert public_key not in internal


@pytest.mark.asyncio
async def test_ollama_role_owns_the_host_argument(monkeypatch: pytest.MonkeyPatch) -> None:
    received: dict[str, object] = {}

    async def fake_model(*_args, **kwargs):
        received.update(kwargs)
        return "ok"

    monkeypatch.setattr(models, "_ollama_model_if_cache", fake_model)
    role = ollama_role(
        model="qwen3:14b",
        host="http://internal",
        thinking=False,
        timeout=1,
        num_ctx=8192,
        max_output=768,
    )

    assert await role("prompt", None, None, False, host="http://unexpected") == "ok"
    assert received["host"] == "http://internal"
    assert received["options"] == {"num_ctx": 8192, "temperature": 0.1, "num_predict": 768}
