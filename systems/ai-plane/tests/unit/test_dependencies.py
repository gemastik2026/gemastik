import hashlib
import logging
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.dependencies import (
    DependencySnapshot,
    probe_dependencies,
    probe_mineru_api,
    probe_mineru_vlm,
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
        {"name": "gemma4:e4b-it-qat", "digest": "ee665637121887cf3befff38abbb1be4ee117c7db867d97a67e29049ecd7e15f"},
        {"name": "gemma4:e2b-it-bf16", "digest": "850bc7fea32ff39701f2d2ea1feaf3909a348d54a183db6dc0f1c969afb4b6c7"},
        {"name": "bge-m3:latest", "digest": "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab"},
    ]
}


def _ok_response(*, json_data=None):
    resp = MagicMock(spec=httpx.Response)
    resp.raise_for_status = MagicMock()
    if json_data is not None:
        resp.json = MagicMock(return_value=json_data)
    else:
        resp.json = MagicMock(return_value={})
    return resp


@pytest.fixture
def mock_http():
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
def mock_pool():
    pool = AsyncMock()
    pool.fetchval = AsyncMock(return_value=1)
    return pool


def _signed_ready(app, settings=None):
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
        return client.get("/ready", headers=headers)


@pytest.fixture
def runtime_client(test_settings, fake_runtime):
    runtime = fake_runtime

    def _default_get(url: str, **kwargs: object) -> httpx.Response:
        if "/api/tags" in str(url):
            return _ok_response(json_data=MODEL_TAGS_RESPONSE)
        return _ok_response()

    def _default_post(url: str, **kwargs: object) -> httpx.Response:
        return _ok_response()

    runtime.http.get = AsyncMock(side_effect=_default_get)
    runtime.http.post = AsyncMock(side_effect=_default_post)

    app = create_app(test_settings, runtime)
    return app


# --- Direct probe tests ---


@pytest.mark.asyncio
async def test_probe_postgres_healthy(mock_pool):
    assert await probe_postgres(mock_pool) is True


@pytest.mark.asyncio
async def test_probe_postgres_unhealthy(mock_pool):
    mock_pool.fetchval.side_effect = Exception("db down")
    assert await probe_postgres(mock_pool) is False


@pytest.mark.asyncio
async def test_probe_ollama_healthy(mock_http, test_settings):
    assert await probe_ollama(mock_http, test_settings) is True


@pytest.mark.asyncio
async def test_probe_ollama_missing_model(mock_http, test_settings):
    def _missing(*args: object, **kwargs: object):
        return _ok_response(json_data={})

    mock_http.get = MagicMock(side_effect=_missing)
    assert await probe_ollama(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_ollama_digest_mismatch(mock_http, test_settings):
    def _bad_digest(*args: object, **kwargs: object):
        return _ok_response(json_data={
            "models": [
                {"name": "gemma4:e4b-it-qat", "digest": "bad_digest"},
                {"name": "gemma4:e2b-it-bf16", "digest": "850bc7fea32ff39701f2d2ea1feaf3909a348d54a183db6dc0f1c969afb4b6c7"},
                {"name": "bge-m3:latest", "digest": "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab"},
            ]
        })

    mock_http.get = MagicMock(side_effect=_bad_digest)
    assert await probe_ollama(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_mineru_api_healthy(mock_http, test_settings):
    assert await probe_mineru_api(mock_http, test_settings) is True


@pytest.mark.asyncio
async def test_probe_mineru_vlm_healthy(mock_http, test_settings):
    assert await probe_mineru_vlm(mock_http, test_settings) is True


@pytest.mark.asyncio
async def test_probe_mineru_vlm_unhealthy(mock_http, test_settings):
    def _fail(*args: object, **kwargs: object):
        raise httpx.RequestError("vlm down")

    mock_http.get = MagicMock(side_effect=_fail)
    assert await probe_mineru_vlm(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_reranker_healthy(mock_http, test_settings):
    assert await probe_reranker(mock_http, test_settings) is True


@pytest.mark.asyncio
async def test_probe_reranker_unhealthy(mock_http, test_settings):
    def _fail(*args: object, **kwargs: object):
        raise httpx.RequestError("rerank down")

    mock_http.post = MagicMock(side_effect=_fail)
    assert await probe_reranker(mock_http, test_settings) is False


@pytest.mark.asyncio
async def test_probe_pipeline_profile_healthy():
    assert await probe_pipeline_profile() is True


@pytest.mark.asyncio
async def test_probe_dependencies_all_healthy(mock_http, test_settings, mock_pool):
    result = await probe_dependencies(test_settings, mock_pool, mock_http)
    for key in DependencySnapshot.__annotations__:
        assert result[key] == "healthy"


@pytest.mark.asyncio
async def test_probe_dependencies_vlm_unhealthy(mock_http, test_settings, mock_pool):
    def _selective_get(url: str, **kwargs: object):
        if str(url).startswith("http://ai-inference:30000") and "health" in str(url):
            raise httpx.RequestError("vlm down")
        return _ok_response(json_data=MODEL_TAGS_RESPONSE)

    mock_http.get = AsyncMock(side_effect=_selective_get)
    result = await probe_dependencies(test_settings, mock_pool, mock_http)
    assert result["postgres"] == "healthy"
    assert result["ollama"] == "healthy"
    assert result["mineru_api"] == "healthy"
    assert result["mineru_vlm"] == "unhealthy"
    assert result["reranker"] == "healthy"
    assert result["pipeline_profile"] == "healthy"


# --- Readiness API tests ---


def _vlm_fail(url: str, **kwargs: object):
    if str(url).startswith("http://ai-inference:30000") and "health" in str(url):
        raise httpx.RequestError("vlm down")
    if "/api/tags" in str(url):
        return _ok_response(json_data=MODEL_TAGS_RESPONSE)
    return _ok_response()


def test_readiness_distinguishes_both_inference_children(runtime_client, test_settings):
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(runtime_client) as client:
        mock_get = AsyncMock(side_effect=_vlm_fail)
        client.app.state.http.get = mock_get
        response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    deps = response.json()["dependencies"]
    assert deps["mineru_vlm"] == "unhealthy"
    assert deps["postgres"] == "healthy"
    assert deps["ollama"] == "healthy"
    assert deps["mineru_api"] == "healthy"
    assert deps["reranker"] == "healthy"
    assert deps["pipeline_profile"] == "healthy"


def test_readiness_healthy(runtime_client, test_settings):
    response = _signed_ready(runtime_client, test_settings)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ready"
    assert data["lightragCommit"] == "9a45b64c2ee25b1d806e90db926a8af37480bb16"


def test_readiness_missing_model(runtime_client, test_settings):
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=test_settings,
    )

    def _empty(*args: object, **kwargs: object):
        return _ok_response(json_data={})

    with TestClient(runtime_client) as client:
        client.app.state.http.get = AsyncMock(side_effect=_empty)
        response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    assert response.json()["status"] == "not_ready"


def test_readiness_digest_mismatch(runtime_client, test_settings):
    headers = signed_headers(
        method="GET",
        path="/ready",
        body=b"",
        workspace="a" * 64,
        settings=test_settings,
    )

    def _bad_digest(*args: object, **kwargs: object):
        return _ok_response(json_data={
            "models": [
                {"name": "gemma4:e4b-it-qat", "digest": "bad_digest"},
                {"name": "gemma4:e2b-it-bf16", "digest": "850bc7fea32ff39701f2d2ea1feaf3909a348d54a183db6dc0f1c969afb4b6c7"},
                {"name": "bge-m3:latest", "digest": "7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab"},
            ]
        })

    with TestClient(runtime_client) as client:
        client.app.state.http.get = AsyncMock(side_effect=_bad_digest)
        response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    assert response.json()["status"] == "not_ready"


# --- Telemetry tests ---


def test_workspace_fingerprint():
    result = workspace_fingerprint("a" * 64)
    assert len(result) == 16
    assert result == hashlib.sha256(("a" * 64).encode()).hexdigest()[:16]
    assert workspace_fingerprint("a" * 64) == workspace_fingerprint("a" * 64)
    assert workspace_fingerprint("a" * 64) != workspace_fingerprint("b" * 64)


@pytest.mark.asyncio
async def test_stage_timer_logs_safe_dimensions(caplog):
    caplog.set_level(logging.INFO)
    workspace_key = "a" * 64
    async with stage_timer("query", workspace_key, model="gemma4:e2b-it-bf16", queue_depth=2):
        pass
    assert len(caplog.records) == 1
    msg = caplog.records[0].getMessage()
    assert "stage=query" in msg
    assert "duration_ms=" in msg
    assert "outcome=ok" in msg
    assert "model=gemma4:e2b-it-bf16" in msg
    assert "workspace_hash=" in msg
    assert "queue_depth=2" in msg
    assert workspace_key not in caplog.text


@pytest.mark.asyncio
async def test_stage_timer_logs_error_outcome(caplog):
    caplog.set_level(logging.INFO)
    workspace_key = "b" * 64
    with pytest.raises(ValueError):
        async with stage_timer("extract", workspace_key):
            raise ValueError("processing failed")
    assert len(caplog.records) == 1
    assert "outcome=error" in caplog.records[0].getMessage()
    assert workspace_key not in caplog.text
