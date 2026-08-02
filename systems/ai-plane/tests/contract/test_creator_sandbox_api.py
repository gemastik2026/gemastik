import base64
import os
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.creator_sandbox.contracts import MAX_PACKAGE_BYTES
from app.creator_sandbox.main import create_app
from app.creator_sandbox.runner import SandboxError, SandboxResult

TOKEN = "test-token-" + "s" * 24
REQUEST_ID = "22222222-2222-4222-8222-222222222222"


def b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def valid_body(**overrides) -> dict:
    body = {
        "request_id": REQUEST_ID,
        "argv": ["python3", "scripts/check.py"],
        "package_files": [
            {"path": "scripts/check.py", "content_base64": b64("print('hi')")}
        ],
    }
    body.update(overrides)
    return body


def auth_headers(token: str = TOKEN) -> dict:
    return {"authorization": f"Bearer {token}"}


class FakeRunner:
    def __init__(self, result=None, error=None):
        self.result = result or SandboxResult(exit_code=0, stdout="ok", stderr="")
        self.error = error
        self.calls = []

    async def run(self, argv, package_dir, input_dir, output_dir, limits=None):
        self.calls.append({
            "argv": argv,
            "package_dir": package_dir,
            "input_dir": input_dir,
            "output_dir": output_dir,
            "limits": limits,
        })
        if self.error is not None:
            raise self.error
        return self.result


def test_health_is_public() -> None:
    app = create_app(token=TOKEN)
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_checks_requires_bearer_token() -> None:
    app = create_app(token=TOKEN)
    with TestClient(app) as client:
        assert client.post("/v1/checks", json=valid_body()).status_code == 401
        assert client.post(
            "/v1/checks",
            json=valid_body(),
            headers={"authorization": "Bearer wrong-token"},
        ).status_code == 401


def test_checks_rejects_unknown_authority_keys() -> None:
    app = create_app(token=TOKEN, runner=FakeRunner())
    with TestClient(app) as client:
        for key in ("env", "credentials", "network", "mounts", "database", "storage"):
            response = client.post(
                "/v1/checks", json=valid_body(**{key: {}}), headers=auth_headers()
            )
            assert response.status_code == 422, key


def test_checks_rejects_malformed_or_oversized_body() -> None:
    app = create_app(token=TOKEN, runner=FakeRunner())
    with TestClient(app) as client:
        assert client.post(
            "/v1/checks", json=valid_body(argv=["python3"]), headers=auth_headers()
        ).status_code == 422
        assert client.post(
            "/v1/checks", content=b"not json", headers=auth_headers()
        ).status_code == 422
        oversized = base64.b64encode(b"z" * (MAX_PACKAGE_BYTES + 1)).decode("ascii")
        assert client.post(
            "/v1/checks",
            json=valid_body(package_files=[
                {"path": "big.bin", "content_base64": oversized, "kind": "file"}
            ]),
            headers=auth_headers(),
        ).status_code == 422


def test_checks_rejects_body_over_transport_ceiling() -> None:
    from app.creator_sandbox.main import MAX_BODY_BYTES

    app = create_app(token=TOKEN, runner=FakeRunner())
    with TestClient(app) as client:
        response = client.post(
            "/v1/checks",
            content=b"x" * (MAX_BODY_BYTES + 1),
            headers={**auth_headers(), "content-type": "application/json"},
        )
        assert response.status_code == 413


def test_checks_large_package_is_not_rejected_at_the_transport_layer() -> None:
    app = create_app(token=TOKEN, runner=FakeRunner())
    with TestClient(app) as client:
        payload = base64.b64encode(b"z" * (19 * 1024 * 1024)).decode("ascii")
        response = client.post(
            "/v1/checks",
            json=valid_body(package_files=[
                {"path": "big.bin", "content_base64": payload, "kind": "file"}
            ]),
            headers=auth_headers(),
        )
        assert response.status_code == 200


def test_checks_maps_passed_result_and_materializes_under_system_temp() -> None:
    runner = FakeRunner(SandboxResult(exit_code=0, stdout="hello out", stderr=""))
    app = create_app(token=TOKEN, runner=runner)
    with TestClient(app) as client:
        response = client.post(
            "/v1/checks", json=valid_body(), headers=auth_headers()
        )
    assert response.status_code == 200
    data = response.json()
    assert data["request_id"] == REQUEST_ID
    assert data["status"] == "passed"
    assert data["exit_code"] == 0
    assert data["stdout"] == "hello out"
    assert data["stderr"] == ""
    assert data["error_code"] is None

    call = runner.calls[0]
    for key in ("package_dir", "input_dir", "output_dir"):
        path = Path(call[key])
        assert "creator-sandbox" in str(path)
        assert str(path).startswith(tempfile.gettempdir())
        assert "/home/" not in str(path)


def test_checks_maps_failed_script_result() -> None:
    runner = FakeRunner(SandboxResult(exit_code=2, stdout="", stderr="boom"))
    app = create_app(token=TOKEN, runner=runner)
    with TestClient(app) as client:
        response = client.post(
            "/v1/checks", json=valid_body(), headers=auth_headers()
        )
    data = response.json()
    assert data["status"] == "failed"
    assert data["exit_code"] == 2
    assert data["stderr"] == "boom"
    assert data["error_code"] is None


def test_checks_maps_sandbox_error_to_failed_with_code() -> None:
    runner = FakeRunner(error=SandboxError("SANDBOX_TIMEOUT"))
    app = create_app(token=TOKEN, runner=runner)
    with TestClient(app) as client:
        response = client.post(
            "/v1/checks", json=valid_body(), headers=auth_headers()
        )
    data = response.json()
    assert data["status"] == "failed"
    assert data["error_code"] == "SANDBOX_TIMEOUT"
    assert data["exit_code"] is None


def test_checks_maps_unavailable_when_bubblewrap_missing() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        app = create_app(
            token=TOKEN,
            runner=__import__(
                "app.creator_sandbox.runner", fromlist=["BwrapSandboxRunner"]
            ).BwrapSandboxRunner(
                bwrap_path=str(Path(tmp) / "missing-bwrap"),
                sandbox_root=Path(tmp) / "root",
                seccomp_path=None,
            ),
        )
        with TestClient(app) as client:
            response = client.post(
                "/v1/checks", json=valid_body(), headers=auth_headers()
            )
    data = response.json()
    assert response.status_code == 200
    assert data["status"] == "unavailable"
    assert data["error_code"] == "SANDBOX_UNAVAILABLE"


def test_checks_never_logs_request_contents(capsys) -> None:
    runner = FakeRunner()
    app = create_app(token=TOKEN, runner=runner)
    with TestClient(app) as client:
        client.post("/v1/checks", json=valid_body(), headers=auth_headers())
    captured = capsys.readouterr()
    assert "print('hi')" not in captured.out
    assert "print('hi')" not in captured.err
    assert TOKEN not in captured.out
    assert TOKEN not in captured.err


def test_response_is_snake_case_strict() -> None:
    runner = FakeRunner()
    app = create_app(token=TOKEN, runner=runner)
    with TestClient(app) as client:
        response = client.post(
            "/v1/checks", json=valid_body(), headers=auth_headers()
        )
    assert set(response.json().keys()) == {
        "request_id", "status", "exit_code", "stdout", "stderr", "error_code",
    }
