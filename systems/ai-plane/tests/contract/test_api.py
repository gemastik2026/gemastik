from fastapi.testclient import TestClient

from app.main import create_app
from tests.helpers import signed_headers

pytest_plugins = ["tests.helpers"]


def test_health_is_public_but_every_other_operation_is_signed(test_settings, fake_runtime) -> None:
    app = create_app(test_settings, fake_runtime)
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "alive"}
        assert client.get("/ready").status_code == 401
        assert client.get(f"/v1/workspaces/{'a' * 64}/documents/{'b' * 64}").status_code == 401


def test_query_stream_has_strict_media_type_and_correlation(test_settings, fake_runtime) -> None:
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


def test_parse_routes_do_not_acquire_workspace_cache(test_settings, fake_runtime) -> None:
    app = create_app(test_settings, fake_runtime)
    headers = signed_headers(
        method="POST",
        path=f"/v1/workspaces/{'a' * 64}/parse-jobs",
        body=b'{"parseJobKey":"' + b'c' * 64 + b'","filename":"test.txt","mediaType":"text/plain","inputChecksum":"' + b'a' * 64 + b'"}',
        workspace="a" * 64,
        settings=test_settings,
    )
    with TestClient(app) as client:
        client.post(
            f"/v1/workspaces/{'a' * 64}/parse-jobs",
            content=b'{"parseJobKey":"' + b'c' * 64 + b'","filename":"test.txt","mediaType":"text/plain","inputChecksum":"' + b'a' * 64 + b'"}',
            headers={**headers, "content-type": "application/json"},
        )
    assert fake_runtime.cache.acquire.calls == 0
