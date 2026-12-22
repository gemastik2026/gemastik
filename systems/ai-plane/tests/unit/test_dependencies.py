import hashlib
import logging
from types import SimpleNamespace
from typing import NoReturn
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import TypeAdapter

from app.config import Settings
from app.dependencies import (
    DependencySnapshot,
    probe_dependencies,
    probe_mineru_api,
    probe_ollama,
    probe_pipeline_profile,
    probe_postgres,
    probe_reranker,
    stage_timer,
    workspace_fingerprint,
)
from app.main import create_app
from tests.helpers import signed_headers

pytest_plugins = ["tests.helpers"]


MODEL_TAGS_RESPONSE = {
    "models": [
        {
            "name": "gemma4:26b",
            "digest": "001e5dafc3c77684c2307ebc6ab8e336e10c9b18eca52acf547d72fc83c3ca8c",
        },
        {
            "name": "bge-m3:latest",
            "digest": "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab",
        },
    ]
}


def _ok_response(*, json_data: object | None = None) -> httpx.Response:
    return httpx.Response(
        200,
        json={} if json_data is None else json_data,
        request=httpx.Request("GET", "http://localhost"),
    )


@pytest.fixture
def mock_http() -> MagicMock:
    client = MagicMock(spec=httpx.AsyncClient)

    def _default_get(url: str, **kwargs: object) -> httpx.Response:
        if "/api/tags" in str(url):
            return _ok_response(json_data=MODEL_TAGS_RESPONSE)
        return _ok_response()

    def _default_post(url: str, **kwargs: object) -> httpx.Response:
        return _ok_response()

    client.get = AsyncMock(side_effect=_default_get)
    client.post = AsyncMock(side_effect=_default_post)
    return client


@pytest.fixture
def mock_pool() -> AsyncMock:
    pool = AsyncMock()
    pool.fetchval = AsyncMock(return_value=1)
    return pool


def _signed_ready(app: FastAPI, settings: Settings | None = None) -> tuple[int, dict[str, object]]:
    if settings is None:
        from app.config import get_settings

        settings = get_settings()
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=settings,
    )
    with TestClient(app) as client:
        response = client.get("/ready", headers=headers)
        return response.status_code, TypeAdapter(dict[str, object]).validate_json(response.content)


@pytest.fixture
def runtime_client(test_settings: Settings, fake_runtime: SimpleNamespace) -> FastAPI:
    runtime = fake_runtime

    def _default_get(url: str, **kwargs: object) -> httpx.Response:
        if "/api/tags" in str(url):
            return _ok_response(json_data=MODEL_TAGS_RESPONSE)
        return _ok_response()

    def _default_post(url: str, **kwargs: object) -> httpx.Response:
        return _ok_response()

    runtime.http.get = AsyncMock(side_effect=_default_get)
    runtime.http.post = AsyncMock(side_effect=_default_post)

    return create_app(test_settings, runtime)


@pytest.mark.asyncio
async def test_probe_postgres_healthy(mock_pool: AsyncMock) -> None:
    assert await probe_postgres(mock_pool) is True


@pytest.mark.asyncio
async def test_probe_postgres_unhealthy(mock_pool: AsyncMock) -> None:
    mock_pool.fetchval.side_effect = Exception("db down")
    assert await probe_postgres(mock_pool) is False


@pytest.mark.asyncio
async def test_probe_ollama_healthy(mock_http: MagicMock, test_settings: Settings) -> None:
    assert await probe_ollama(mock_http, test_settings) is True


@pytest.mark.asyncio
async def test_probe_ollama_missing_model(mock_http: MagicMock, test_settings: Settings) -> None:
    def _missing(*args: object, **kwargs: object) -> httpx.Response:
        return _ok_response(json_data={})

    mock_http.get = AsyncMock(side_effect=_missing)
    assert await probe_ollama(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_ollama_digest_mismatch(mock_http: MagicMock, test_settings: Settings) -> None:
    def _bad_digest(*args: object, **kwargs: object) -> httpx.Response:
        return _ok_response(
            json_data={
                "models": [
                    {"name": "gemma4:26b", "digest": "bad_digest"},
                    {
                        "name": "bge-m3:latest",
                        "digest": "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab",
                    },
                ]
            }
        )

    mock_http.get = AsyncMock(side_effect=_bad_digest)
    assert await probe_ollama(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_mineru_api_healthy(mock_http: MagicMock, test_settings: Settings) -> None:
    assert await probe_mineru_api(mock_http, test_settings) is True
    called_url = mock_http.get.await_args.args[0]
    assert called_url == "http://mineru-api:8000/v1/health"


@pytest.mark.asyncio
async def test_probe_reranker_healthy(mock_http: MagicMock, test_settings: Settings) -> None:
    assert await probe_reranker(mock_http, test_settings) is True


@pytest.mark.asyncio
async def test_probe_reranker_unhealthy(mock_http: MagicMock, test_settings: Settings) -> None:
    def _fail(*args: object, **kwargs: object) -> NoReturn:
        raise httpx.RequestError("rerank down")

    mock_http.post = MagicMock(side_effect=_fail)
    assert await probe_reranker(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_pipeline_profile_healthy() -> None:
    assert await probe_pipeline_profile() is True


@pytest.mark.asyncio
async def test_probe_dependencies_all_healthy(
    mock_http: MagicMock,
    test_settings: Settings,
    mock_pool: AsyncMock,
) -> None:
    result = await probe_dependencies(test_settings, mock_pool, mock_http)
    assert result == dict.fromkeys(DependencySnapshot.__annotations__, "healthy")


@pytest.mark.asyncio
async def test_probe_dependencies_reranker_unhealthy(
    mock_http: MagicMock,
    test_settings: Settings,
    mock_pool: AsyncMock,
) -> None:
    def _selective_get(url: str, **kwargs: object) -> httpx.Response:
        if str(url).startswith("http://ai-inference:8001") and "health" in str(url):
            raise httpx.RequestError("reranker down")
        return _ok_response(json_data=MODEL_TAGS_RESPONSE)

    mock_http.get = AsyncMock(side_effect=_selective_get)
    result = await probe_dependencies(test_settings, mock_pool, mock_http)
    assert result["postgres"] == "healthy"
    assert result["ollama"] == "healthy"
    assert result["mineru_api"] == "healthy"
    assert result["reranker"] == "unhealthy"
    assert result["pipeline_profile"] == "healthy"


def _reranker_fail(url: str, **kwargs: object) -> httpx.Response:
    if str(url).startswith("http://ai-inference:8001") and "health" in str(url):
        raise httpx.RequestError("reranker down")
    if "/api/tags" in str(url):
        return _ok_response(json_data=MODEL_TAGS_RESPONSE)
    return _ok_response()


def test_readiness_reports_reranker_failure_without_vlm_dependency(
    runtime_client: FastAPI, test_settings: Settings
) -> None:
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(runtime_client) as client:
        mock_get = AsyncMock(side_effect=_reranker_fail)
        runtime_client.state.http.get = mock_get
        response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    deps = response.json()["dependencies"]
    assert deps["postgres"] == "healthy"
    assert deps["ollama"] == "healthy"
    assert deps["mineru_api"] == "healthy"
    assert deps["reranker"] == "unhealthy"
    assert deps["pipeline_profile"] == "healthy"
    assert "mineru_vlm" not in deps


def test_readiness_healthy(runtime_client: FastAPI, test_settings: Settings) -> None:
    status, data = _signed_ready(runtime_client, test_settings)
    assert status == 200
    assert data["status"] == "ready"
    assert data["lightragCommit"] == "22ea2d0cbfa2b7002aa118bd0bf1780a69d489bc"


def test_readiness_missing_model(runtime_client: FastAPI, test_settings: Settings) -> None:
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=test_settings,
    )

    def _empty(*args: object, **kwargs: object) -> httpx.Response:
        return _ok_response(json_data={})

    with TestClient(runtime_client) as client:
        runtime_client.state.http.get = AsyncMock(side_effect=_empty)
        response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    assert response.json()["status"] == "not_ready"


def test_readiness_digest_mismatch(runtime_client: FastAPI, test_settings: Settings) -> None:
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=test_settings,
    )

    def _bad_digest(*args: object, **kwargs: object) -> httpx.Response:
        return _ok_response(
            json_data={
                "models": [
                    {"name": "gemma4:26b", "digest": "bad_digest"},
                    {
                        "name": "bge-m3:latest",
                        "digest": "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab",
                    },
                ]
            }
        )

    with TestClient(runtime_client) as client:
        runtime_client.state.http.get = AsyncMock(side_effect=_bad_digest)
        response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    assert response.json()["status"] == "not_ready"


def test_workspace_fingerprint() -> None:
    result = workspace_fingerprint("a" * 64)
    assert len(result) == 16
    assert result == hashlib.sha256(("a" * 64).encode()).hexdigest()[:16]
    assert workspace_fingerprint("a" * 64) == workspace_fingerprint("a" * 64)
    assert workspace_fingerprint("a" * 64) != workspace_fingerprint("b" * 64)


@pytest.mark.asyncio
async def test_stage_timer_logs_safe_dimensions(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    workspace_key = "a" * 64
    async with stage_timer("query", workspace_key, model="gemma4:26b", queue_depth=2):
        pass
    assert len(caplog.records) == 1
    msg = caplog.records[0].getMessage()
    assert "stage=query" in msg
    assert "duration_ms=" in msg
    assert "outcome=ok" in msg
    assert "model=gemma4:26b" in msg
    assert "workspace_hash=" in msg
    assert "queue_depth=2" in msg
    assert workspace_key not in caplog.text


@pytest.mark.asyncio
async def test_stage_timer_logs_error_outcome(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    workspace_key = "b" * 64
    failure: ValueError | None = None
    try:
        async with stage_timer("extract", workspace_key):
            raise ValueError("processing failed")
    except ValueError as error:
        failure = error
    assert failure is not None
    assert str(failure) == "processing failed"
    assert len(caplog.records) == 1
    assert "outcome=error" in caplog.records[0].getMessage()
    assert workspace_key not in caplog.text
