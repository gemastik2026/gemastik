from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from app.evaluator.config import EvaluatorSettings
from app.evaluator.main import create_evaluator_app


def _settings() -> EvaluatorSettings:
    return EvaluatorSettings(
        AI_PLANE_SERVICE_TOKEN="a" * 32,
        AI_PLANE_SIGNING_SECRET="b" * 32,
        POSTGRES_PASSWORD="password",
    )


def test_settings() -> None:
    settings = _settings()
    assert settings.active_session_limit == 1
    assert settings.run_concurrency_limit == 2
    assert settings.service_token == "a" * 32


@pytest.fixture
def runtime():
    pool = MagicMock()
    pool.fetchval = AsyncMock(return_value=1)
    http = MagicMock()
    response = MagicMock()
    response.raise_for_status = MagicMock()
    http.get = AsyncMock(return_value=response)
    return type("Runtime", (), {
        "pool": pool,
        "http": http,
        "settings": _settings(),
    })()


def test_evaluator_readiness_is_independent(runtime):
    app = create_evaluator_app(settings=_settings(), runtime=runtime)
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "alive"}
        ready = client.get("/ready")
        assert ready.status_code == 200
        assert ready.json()["limits"] == {"activeSessions": 1, "runsPerSession": 2}
        assert ready.json()["service"] == "skill-evaluator"
