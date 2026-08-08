import os

import pytest

from app.config import MODELS_LOCK_SHA256, ROLE_PROFILE, Settings, load_models_lock
from app.models import configure_mineru_environment
from app.models import model_profile


def valid_env() -> dict[str, str]:
    return {
        "AI_PLANE_SERVICE_TOKEN": "s" * 40,
        "AI_PLANE_SIGNING_SECRET": "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
        "POSTGRES_PASSWORD": "p" * 32,
    }


def test_profile_is_immutable_and_local(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    settings = Settings()
    assert settings.extract_model == "gemma4:e4b-it-qat"
    assert settings.query_model == "gemma4:e2b-it-bf16"
    assert settings.keyword_model == "gemma4:e2b-it-bf16"
    assert settings.vlm_model == "gemma4:e4b-it-qat"
    assert settings.embedding_model == "bge-m3"
    assert settings.embedding_dimensions == 1024
    assert settings.query_mode == "mix"
    assert settings.parser_rules == (
        "pdf:mineru-iteP,png:mineru-iteP,jpg:mineru-iteP,jpeg:mineru-iteP,"
        "webp:mineru-iteP,docx:mineru-iteP,pptx:mineru-iteP,xlsx:mineru-iteP,"
        "*:legacy-R"
    )
    assert settings.mineru_local_backend == "hybrid-http-client"
    assert settings.mineru_hybrid_effort == "high"
    assert settings.mineru_local_image_analysis is True
    assert settings.mineru_enable_table is True
    assert settings.mineru_enable_formula is True
    assert settings.vlm_process_enable is True
    assert settings.ollama_url.host == "host.docker.internal"
    assert len(settings.pipeline_hash) == 64
    assert len(MODELS_LOCK_SHA256) == 64
    assert load_models_lock()["lightrag"]["version"] == "1.5.4"


def test_role_options_and_active_profile_are_exact() -> None:
    assert ROLE_PROFILE == {
        "extract": {
            "model": "gemma4:e4b-it-qat",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 768,
        },
        "query": {
            "model": "gemma4:e2b-it-bf16",
            "thinking": True,
            "num_ctx": 32768,
            "max_output": 4096,
        },
        "keyword": {
            "model": "gemma4:e2b-it-bf16",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 512,
        },
        "vlm": {
            "model": "gemma4:e4b-it-qat",
            "thinking": False,
            "num_ctx": 8192,
            "max_output": 1024,
        },
    }
    serialized = repr(model_profile())
    assert "qwen3:14b" not in serialized
    assert "qllama" not in serialized


def test_remote_model_endpoint_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AI_PLANE_OLLAMA_URL", "https://models.example.com")
    with pytest.raises(ValueError, match="local or internal"):
        Settings()


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("MINERU_LOCAL_ENDPOINT", "http://ai-inference:8000"),
        ("MINERU_LOCAL_SERVER_URL", "http://mineru-api:30000"),
        ("AI_PLANE_RERANK_URL", "http://mineru-api:8001/v1/rerank"),
    ],
)
def test_internal_model_endpoints_cannot_cross_service_boundaries(
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    value: str,
) -> None:
    for env_name, env_value in valid_env().items():
        monkeypatch.setenv(env_name, env_value)
    monkeypatch.setenv(name, value)

    with pytest.raises(ValueError, match="local or internal"):
        Settings()


def test_vlm_process_enable_accepts_compose_boolean(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("VLM_PROCESS_ENABLE", "true")

    assert Settings().vlm_process_enable is True


def test_pdf_image_limit_covers_fragmented_word_exports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)

    assert Settings().max_pdf_images == 1000


def test_mineru_settings_are_propagated_to_the_parser_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)

    settings = Settings()
    configure_mineru_environment(settings)

    assert os.getenv("MINERU_LOCAL_BACKEND") == "hybrid-http-client"
    assert os.getenv("MINERU_HYBRID_EFFORT") == "high"
    assert os.getenv("MINERU_LOCAL_SERVER_URL") == "http://ai-inference:30000"
    assert os.getenv("MINERU_LOCAL_IMAGE_ANALYSIS") == "true"
    assert os.getenv("MINERU_ENABLE_TABLE") == "true"
    assert os.getenv("MINERU_ENABLE_FORMULA") == "true"
