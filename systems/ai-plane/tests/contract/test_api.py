from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
from fastapi.testclient import TestClient

from app.config import Settings
from app.contracts import PlanRequest, PlanResponse, RetrieveRequest, RetrieveResponse
from app.main import create_app
from app.security import derive_operation_context_key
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


def _probe_client(*, reranker_status: int = 200) -> httpx.AsyncClient:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(200, json=MODEL_TAGS_RESPONSE)
        if request.method == "POST" and request.url.path == "/v1/rerank":
            return httpx.Response(reranker_status, json={})
        if request.url.host == "mineru-api" and request.url.path == "/v1/health":
            return httpx.Response(200, json={})
        if request.url.host == "ai-inference" and request.url.path == "/health":
            return httpx.Response(200, json={})
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(respond))


def test_health_is_public_but_every_other_operation_is_signed(
    test_settings: Settings,
    fake_runtime: SimpleNamespace,
) -> None:
    app = create_app(test_settings, fake_runtime)
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "alive"}
        assert client.get("/ready").status_code == 401
        assert client.get(f"/v1/workspaces/{'a' * 64}/documents/{'b' * 64}").status_code == 401


def test_query_stream_has_strict_media_type_and_correlation(
    test_settings: Settings,
    fake_runtime: SimpleNamespace,
) -> None:
    app = create_app(test_settings, fake_runtime)
    body = b'{"query":"Apa aturannya?"}'
    headers = signed_headers(
        method="POST",
        path=f"/v1/workspaces/{'a' * 64}/query/stream",
        body=body,
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(app) as client:
        response = client.post(
            f"/v1/workspaces/{'a' * 64}/query/stream",
            content=body,
            headers={**headers, "content-type": "application/json"},
        )
    assert response.headers["content-type"].startswith("application/x-ndjson")
    assert response.headers["x-correlation-id"] == headers["x-gemastik-correlation-id"]


def test_parse_routes_do_not_acquire_workspace_cache(
    test_settings: Settings,
    fake_runtime: SimpleNamespace,
) -> None:
    app = create_app(test_settings, fake_runtime)
    headers = signed_headers(
        method="POST",
        path=f"/v1/workspaces/{'a' * 64}/parse-jobs",
        body=b'{"parseJobKey":"'
        + b"c" * 64
        + b'","filename":"test.txt","mediaType":"text/plain","inputChecksum":"'
        + b"a" * 64
        + b'"}',
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(app) as client:
        client.post(
            f"/v1/workspaces/{'a' * 64}/parse-jobs",
            content=b'{"parseJobKey":"'
            + b"c" * 64
            + b'","filename":"test.txt","mediaType":"text/plain","inputChecksum":"'
            + b"a" * 64
            + b'"}',
            headers={**headers, "content-type": "application/json"},
        )
    assert fake_runtime.cache.acquire.calls == 0


async def test_ready_response_shape(test_settings: Settings, fake_runtime: SimpleNamespace) -> None:
    async with _probe_client() as fake_runtime.http:
        app = create_app(test_settings, fake_runtime)
        headers = signed_headers(
            method="GET",
            path="/ready",
            body=b"",
            workspace="a" * 64,
            settings=test_settings,
        )
        with TestClient(app) as client:
            response = client.get("/ready", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ready"
    assert data["apiVersion"] == "1"
    assert data["lightragCommit"] == "22ea2d0cbfa2b7002aa118bd0bf1780a69d489bc"
    assert "postgres" in data["dependencies"]
    assert "pipeline_profile" in data["dependencies"]
    assert isinstance(data["queue"]["activeQueries"], int)
    assert data["queue"]["activeQueries"] >= 0


def test_workspace_free_operations_require_their_derived_context_key(
    test_settings: Settings,
    fake_runtime: SimpleNamespace,
) -> None:
    class FakeKnowledge:
        async def plan(self, _request: PlanRequest) -> PlanResponse:
            return PlanResponse(action="finish", reason="Bukti cukup.")

    fake_runtime.knowledge = FakeKnowledge()
    app = create_app(test_settings, fake_runtime)
    body = b'{"question":"Apa syarat?","needs":[{"id":"n1","text":"syarat","status":"partial"}],"targets":[{"alias":"dukcapil","name":"Dukcapil","institution":"Dukcapil"}],"evidence":[],"history":[],"budget":{"remainingRounds":1,"remainingCalls":2,"remainingMs":1000}}'
    context = derive_operation_context_key(
        b"\x09" * 32,
        "knowledge-plan",
    )
    headers = signed_headers(
        method="POST",
        path="/v1/knowledge/plan",
        body=body,
        workspace=context,
        settings=test_settings,
    )
    with TestClient(app) as client:
        accepted = client.post(
            "/v1/knowledge/plan",
            content=body,
            headers={
                **headers,
                "content-type": "application/json",
                "x-gemastik-operation": "knowledge-plan",
            },
        )
        wrong_operation = client.post(
            "/v1/knowledge/plan",
            content=body,
            headers={
                **signed_headers(
                    method="POST",
                    path="/v1/knowledge/plan",
                    body=body,
                    workspace=context,
                    settings=test_settings,
                ),
                "content-type": "application/json",
                "x-gemastik-operation": "knowledge-rerank",
            },
        )
        wrong_context = client.post(
            "/v1/knowledge/plan",
            content=body,
            headers={
                **signed_headers(
                    method="POST",
                    path="/v1/knowledge/plan",
                    body=body,
                    workspace="a" * 64,
                    settings=test_settings,
                ),
                "content-type": "application/json",
                "x-gemastik-operation": "knowledge-plan",
            },
        )
        replay = client.post(
            "/v1/knowledge/plan",
            content=body,
            headers={
                **headers,
                "content-type": "application/json",
                "x-gemastik-operation": "knowledge-plan",
            },
        )
    assert accepted.status_code == 200
    assert accepted.json()["action"] == "finish"
    assert wrong_operation.status_code == 400
    assert wrong_context.status_code == 401
    assert replay.status_code == 401


def test_retrieve_route_returns_chunks_through_the_workspace_cache(
    test_settings: Settings,
    fake_runtime: SimpleNamespace,
) -> None:
    class FakeRetrieve:
        async def retrieve(self, _rag: AsyncMock, _request: RetrieveRequest) -> RetrieveResponse:
            return RetrieveResponse(chunks=[])

    fake_runtime.retrieve = FakeRetrieve()
    app = create_app(test_settings, fake_runtime)
    body = b'{"query":"Apa aturannya?","limit":5}'
    headers = signed_headers(
        method="POST",
        path=f"/v1/workspaces/{'a' * 64}/retrieve",
        body=body,
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(app) as client:
        response = client.post(
            f"/v1/workspaces/{'a' * 64}/retrieve",
            content=body,
            headers={**headers, "content-type": "application/json"},
        )
    assert response.status_code == 200
    assert response.json() == {"apiVersion": "1", "chunks": [], "dropped": 0}
    assert fake_runtime.cache.acquire.calls == 1


async def test_ready_reports_mineru_api_and_reranker_without_vlm(
    test_settings: Settings,
    fake_runtime: SimpleNamespace,
) -> None:
    async with _probe_client(reranker_status=503) as fake_runtime.http:
        app = create_app(test_settings, fake_runtime)
        headers = signed_headers(
            method="GET",
            path="/ready",
            body=b"",
            workspace="a" * 64,
            settings=test_settings,
        )
        with TestClient(app) as client:
            response = client.get("/ready", headers=headers)
    assert response.status_code == 503
    assert response.json()["status"] == "not_ready"
    deps = response.json()["dependencies"]
    assert deps["mineru_api"] == "healthy"
    assert deps["reranker"] == "unhealthy"
    assert "mineru_vlm" not in deps
