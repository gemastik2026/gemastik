import pytest

from app.config import Settings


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
    assert settings.extract_model == "gemma4:31b"
    assert settings.query_model == "gemma4:31b"
    assert settings.keyword_model == "qwen3:8b"
    assert settings.vlm_model == "gemma4:31b"
    assert settings.embedding_model == "bge-m3"
    assert settings.embedding_dimensions == 1024
    assert settings.query_mode == "mix"
    assert settings.parser_rules == "pdf:mineru-iteP,*:legacy-R"
    assert settings.mineru_local_backend == "hybrid-auto-engine"
    assert settings.mineru_hybrid_effort == "high"
    assert settings.mineru_local_image_analysis is True
    assert settings.mineru_enable_table is True
    assert settings.mineru_enable_formula is True
    assert settings.ollama_url.host == "host.docker.internal"
    assert len(settings.pipeline_hash) == 64


def test_remote_model_endpoint_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    for name, value in valid_env().items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("AI_PLANE_OLLAMA_URL", "https://models.example.com")
    with pytest.raises(ValueError, match="local or internal"):
        Settings()
