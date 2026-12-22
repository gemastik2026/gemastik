import os

import pytest

from app.config import MODELS_LOCK_SHA256, ROLE_PROFILE, Settings, load_models_lock
from app.models import configure_mineru_environment, model_profile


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
    assert settings.extract_model == "gemma4:26b"
    assert settings.query_model == "gemma4:26b"
    assert settings.keyword_model == "gemma4:26b"
    assert settings.vlm_model == "gemma4:26b"
    assert settings.embedding_model == "bge-m3"
    assert settings.embedding_dimensions == 1024
    assert settings.query_mode == "mix"
    assert settings.parser_rules == (
        "pdf:mineru-iteP,png:mineru-iteP,jpg:mineru-iteP,jpeg:mineru-iteP,"
        "webp:mineru-iteP,docx:mineru-iteP,pptx:mineru-iteP,xlsx:mineru-iteP,"
        "*:legacy-R"
    )
    assert settings.mineru_local_backend == "pipeline"
    assert settings.mineru_local_image_analysis is False
    assert settings.mineru_enable_table is True
    assert settings.mineru_enable_formula is True
    assert settings.vlm_process_enable is False
    assert settings.ollama_url.host == "host.docker.internal"
    assert len(settings.pipeline_hash) == 64
    assert len(MODELS_LOCK_SHA256) == 64
    lightrag = load_models_lock()["lightrag"]
    assert isinstance(lightrag, dict)
    assert lightrag["version"] == "1.5.4"


def test_role_options_and_active_profile_are_exact() -> None:
    assert ROLE_PROFILE == {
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
    monkeypatch.setenv("VLM_PROCESS_ENABLE", "false")

    assert Settings().vlm_process_enable is False


def test_hybrid_mineru_backend_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("MINERU_LOCAL_BACKEND", "hybrid-http-client")

    with pytest.raises(ValueError, match=r"Input should be 'pipeline'"):
        Settings()


def test_pdf_image_limit_covers_fragmented_word_exports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)

    assert Settings().max_pdf_images == 3000


def test_pdf_limits_cover_long_transparency_exports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)

    settings = Settings()

    assert settings.max_file_bytes == 100 * 1024 * 1024
    assert settings.max_pdf_pages == 2000
    assert settings.max_pdf_images == 3000
    assert settings.parse_timeout_seconds == 1800


def test_mineru_settings_are_propagated_to_the_parser_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)

    settings = Settings()
    monkeypatch.delenv("MINERU_HYBRID_EFFORT", raising=False)
    monkeypatch.delenv("MINERU_LOCAL_SERVER_URL", raising=False)
    configure_mineru_environment(settings)

    assert os.getenv("MINERU_LOCAL_BACKEND") == "pipeline"
    assert os.getenv("MINERU_LOCAL_IMAGE_ANALYSIS") == "false"
    assert os.getenv("MINERU_ENABLE_TABLE") == "true"
    assert os.getenv("MINERU_ENABLE_FORMULA") == "true"
    assert "MINERU_HYBRID_EFFORT" not in os.environ
    assert "MINERU_LOCAL_SERVER_URL" not in os.environ
