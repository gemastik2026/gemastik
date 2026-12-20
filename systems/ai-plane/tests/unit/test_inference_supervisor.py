import json
import math
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from mineru import inference_health, inference_supervisor


def valid_env() -> dict[str, str]:
    return {
        "RERANKER_MODEL_PATH": "/models/bge-reranker-v2-m3",
        "RERANKER_SERVED_MODEL": "BAAI/bge-reranker-v2-m3",
    }


def test_child_commands_start_only_the_locked_reranker() -> None:
    commands = inference_supervisor.child_commands(valid_env())

    assert commands == (
        [
            "vllm",
            "serve",
            "/models/bge-reranker-v2-m3",
            "--served-model-name",
            "BAAI/bge-reranker-v2-m3",
            "--runner",
            "pooling",
            "--convert",
            "classify",
            "--host",
            "0.0.0.0",
            "--port",
            "8001",
            "--gpu-memory-utilization",
            "0.20",
            "--no-enable-log-requests",
        ],
    )
    assert all("mineru" not in argument.lower() for argument in commands[0])


def test_model_command_overrides_are_rejected() -> None:
    env = valid_env()
    env["RERANKER_MODEL_PATH"] = "/tmp/unlocked"

    with pytest.raises(ValueError, match="RERANKER_MODEL_PATH"):
        inference_supervisor.child_commands(env)


def test_vlm_environment_overrides_are_not_accepted_as_runtime_inputs() -> None:
    env = valid_env()
    env["MINERU_VLM_MODEL_PATH"] = "/models/mineru-vlm"

    commands = inference_supervisor.child_commands(env)

    assert len(commands) == 1
    assert "MINERU_VLM_MODEL_PATH" not in inference_supervisor.LOCKED_SETTINGS


def test_one_child_exit_returns_failure_and_cleans_runtime_files(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    exited = MagicMock(pid=101)
    exited.poll.return_value = 17
    fake_processes = [exited]
    monkeypatch.setattr(
        inference_supervisor.subprocess,
        "Popen",
        MagicMock(side_effect=fake_processes),
    )
    pid_files = (tmp_path / "reranker.pid",)
    monkeypatch.setattr(inference_supervisor, "PID_FILES", pid_files)
    monkeypatch.setattr(
        inference_supervisor,
        "READINESS_MARKER",
        tmp_path / "ready",
    )

    assert inference_supervisor.supervise([["reranker"]]) == 17
    exited.terminate.assert_not_called()
    assert not any(path.exists() for path in pid_files)


def test_child_start_failure_cleans_started_reranker(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(
        inference_supervisor.subprocess,
        "Popen",
        MagicMock(side_effect=FileNotFoundError("reranker")),
    )
    pid_files = (tmp_path / "reranker.pid",)
    monkeypatch.setattr(inference_supervisor, "PID_FILES", pid_files)
    monkeypatch.setattr(
        inference_supervisor,
        "READINESS_MARKER",
        tmp_path / "ready",
    )

    assert inference_supervisor.supervise([["reranker"]]) == 1
    assert not any(path.exists() for path in pid_files)


def test_rerank_warmup_requires_first_document_to_win_with_finite_scores() -> None:
    assert inference_supervisor.valid_rerank_response(
        {
            "results": [
                {"index": 0, "relevance_score": 0.9},
                {"index": 1, "relevance_score": 0.1},
            ]
        }
    )
    assert not inference_supervisor.valid_rerank_response(
        {
            "results": [
                {"index": 1, "relevance_score": 0.9},
                {"index": 0, "relevance_score": 0.1},
            ]
        }
    )
    assert not inference_supervisor.valid_rerank_response(
        {
            "results": [
                {"index": 0, "relevance_score": math.nan},
                {"index": 1, "relevance_score": 0.1},
            ]
        }
    )


def test_inference_health_requires_marker_reranker_pid_and_one_endpoint(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    marker = tmp_path / "ready"
    marker.write_text("ready\n")
    pid_files = (tmp_path / "reranker.pid",)
    pid_files[0].write_text("101\n")
    monkeypatch.setattr(inference_health, "READINESS_MARKER", marker)
    monkeypatch.setattr(inference_health, "PID_FILES", pid_files)
    monkeypatch.setattr(inference_health.os, "kill", MagicMock())
    response = MagicMock()
    response.status = 200
    response.__enter__.return_value = response
    urlopen = MagicMock(return_value=response)
    monkeypatch.setattr(inference_health.urllib.request, "urlopen", urlopen)

    assert inference_health.healthy() is True
    urlopen.assert_called_once_with("http://127.0.0.1:8001/health", timeout=2)

    marker.unlink()
    assert inference_health.healthy() is False


def test_warmup_uses_only_reranker_and_creates_marker_last(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    marker = tmp_path / "ready"
    requests: list[tuple[str, dict[str, object] | None]] = []

    def fake_json_request(
        url: str,
        payload: dict[str, object] | None = None,
        timeout: int = 5,
    ) -> dict[str, object]:
        requests.append((url, payload))
        assert not marker.exists()
        if url.endswith("/v1/rerank"):
            return {
                "results": [
                    {"index": 0, "relevance_score": 0.9},
                    {"index": 1, "relevance_score": 0.1},
                ]
            }
        return {}

    monkeypatch.setattr(inference_supervisor, "READINESS_MARKER", marker)
    monkeypatch.setattr(inference_supervisor, "wait_for_health", MagicMock())
    monkeypatch.setattr(inference_supervisor, "json_request", fake_json_request)

    inference_supervisor.warm_up(timeout=1)

    assert marker.read_text() == "ready\n"
    assert requests == [
        (
            "http://127.0.0.1:8001/v1/rerank",
            {
                "model": "BAAI/bge-reranker-v2-m3",
                "query": "izin usaha",
                "documents": ["syarat izin usaha", "jadwal olahraga"],
            },
        )
    ]
    assert "30000" not in json.dumps(requests)
