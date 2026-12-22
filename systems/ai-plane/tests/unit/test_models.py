import numpy as np
import pytest

from app import models
from app.errors import DependencyFailure
from app.models import (
    model_profile,
    normalize_reference,
    ollama_role,
    storage_workspace_name,
    validate_embeddings,
)


def test_model_profile_assigns_all_roles() -> None:
    profile = model_profile()
    assert profile == {
        "extract": {
            "model": "gemma4:26b",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 768,
        },
        "query": {
            "model": "gemma4:26b",
            "thinking": True,
            "num_ctx": 32768,
            "max_output": 4096,
        },
        "keyword": {
            "model": "gemma4:26b",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 512,
        },
        "vlm": {
            "model": "gemma4:26b",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 1024,
        },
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


@pytest.mark.parametrize(
    "payload",
    [
        [[0.0] * 1023],
        [[0.0] * 1025],
        [[float("nan")] * 1024],
        [[float("inf")] * 1024],
        [[0.0] * 1024, [0.0] * 1024],
    ],
)
def test_embedding_validation_rejects_wrong_shape_or_non_finite(
    payload: list[list[float]],
) -> None:
    with pytest.raises(DependencyFailure, match="EMBEDDING_INVALID"):
        validate_embeddings(payload, expected_count=1)


def test_embedding_validation_returns_finite_float32_matrix() -> None:
    result = validate_embeddings([[0.25] * 1024], expected_count=1)

    assert result.shape == (1, 1024)
    assert result.dtype == np.float32
    assert np.isfinite(result).all()


@pytest.mark.asyncio
async def test_ollama_role_owns_the_host_argument(monkeypatch: pytest.MonkeyPatch) -> None:
    received: dict[str, object] = {}

    async def fake_model(*_args: object, **kwargs: object) -> str:
        received.update(kwargs)
        return "ok"

    monkeypatch.setattr(models, "_ollama_model_if_cache", fake_model)
    role = ollama_role(
        model="gemma4:26b",
        host="http://internal",
        thinking=False,
        timeout=1,
        num_ctx=8192,
        max_output=768,
    )

    assert await role("prompt", None, None, False, host="http://unexpected") == "ok"
    assert received["host"] == "http://internal"
    assert received["options"] == {"num_ctx": 8192, "temperature": 0.1, "num_predict": 768}


@pytest.mark.asyncio
async def test_thinking_stream_falls_back_when_response_has_no_content(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[bool] = []

    async def fake_model(*_args: object, **kwargs: object) -> object:
        think = kwargs["think"]
        assert isinstance(think, bool)
        calls.append(think)
        if think:

            async def empty() -> object:
                yield ""
                yield ""

            return empty()

        async def content() -> object:
            yield "Jawaban"

        return content()

    monkeypatch.setattr(models, "_ollama_model_if_cache", fake_model)
    role = ollama_role(
        model="gemma4:26b",
        host="http://internal",
        thinking=True,
        timeout=1,
        num_ctx=32768,
        max_output=4096,
    )
    result = await role("prompt", None, None, False, stream=True)
    assert not isinstance(result, str)
    tokens = [token async for token in result]
    assert tokens == ["Jawaban"]
    assert calls == [True, False]
