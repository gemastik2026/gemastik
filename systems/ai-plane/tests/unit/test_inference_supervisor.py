import json
import math
from unittest.mock import MagicMock

import pytest

from mineru import inference_health, inference_supervisor


def valid_env() -> dict[str, str]:
    return {
        "MINERU_VLM_MODEL_PATH": "/models/mineru-vlm",
        "MINERU_VLM_SERVED_MODEL": "opendatalab/MinerU2.5-Pro-2605-1.2B",
        "RERANKER_MODEL_PATH": "/models/bge-reranker-v2-m3",
        "RERANKER_SERVED_MODEL": "BAAI/bge-reranker-v2-m3",
    }


def test_child_commands_are_locked_and_content_logging_is_disabled() -> None:
    mineru, reranker = inference_supervisor.child_commands(valid_env())

    assert mineru == [
        "mineru-openai-server",
        "--model",
        "/models/mineru-vlm",
        "--served-model-name",
        "opendatalab/MinerU2.5-Pro-2605-1.2B",
        "--host",
        "0.0.0.0",
        "--port",
        "30000",
        "--max-model-len",
        "8192",
        "--max-num-seqs",
        "1",
        "--gpu-memory-utilization",
        "0.30",
        "--generation-config",
        "auto",
        "--no-enable-log-requests",
    ]
    assert reranker == [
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
    ]


def test_model_command_overrides_are_rejected() -> None:
    env = valid_env()
    env["MINERU_VLM_MODEL_PATH"] = "/tmp/unlocked"

    with pytest.raises(ValueError, match="MINERU_VLM_MODEL_PATH"):
        inference_supervisor.child_commands(env)


def test_one_child_exit_terminates_sibling_and_returns_failure(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    exited = MagicMock(pid=101)
    exited.poll.return_value = 17
    sibling = MagicMock(pid=102)
    sibling.poll.return_value = None
    fake_processes = [exited, sibling]
    monkeypatch.setattr(
        inference_supervisor.subprocess,
        "Popen",
        MagicMock(side_effect=fake_processes),
    )
    monkeypatch.setattr(
        inference_supervisor,
        "PID_FILES",
        (tmp_path / "mineru.pid", tmp_path / "reranker.pid"),
    )
    monkeypatch.setattr(
        inference_supervisor,
        "READINESS_MARKER",
        tmp_path / "ready",
    )

    assert inference_supervisor.supervise([["mineru"], ["reranker"]]) == 17
    sibling.terminate.assert_called_once()
    sibling.wait.assert_called_once_with(timeout=10)


def test_second_child_start_failure_terminates_first_child(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    first = MagicMock(pid=101)
    first.poll.return_value = None
    monkeypatch.setattr(
        inference_supervisor.subprocess,
        "Popen",
        MagicMock(side_effect=[first, FileNotFoundError("reranker")]),
    )
    pid_files = (tmp_path / "mineru.pid", tmp_path / "reranker.pid")
    monkeypatch.setattr(inference_supervisor, "PID_FILES", pid_files)
    monkeypatch.setattr(
        inference_supervisor,
        "READINESS_MARKER",
        tmp_path / "ready",
    )

    assert inference_supervisor.supervise([["mineru"], ["reranker"]]) == 1
    first.terminate.assert_called_once()
    assert not any(path.exists() for path in pid_files)


def test_vllm_child_receives_env_without_mineru_pythonpath(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HF_HUB_OFFLINE", "1")
    monkeypatch.setenv("PYTHONPATH", "/opt/mineru-packages:/other")
    monkeypatch.setenv("PATH", "/opt/mineru-packages/bin:/usr/bin")

    assert (
        inference_supervisor._child_env(["mineru-openai-server", "--host", "0.0.0.0"])
        is None
    )
    assert inference_supervisor._child_env(["python3", "script.py"]) is None

    vllm_env = inference_supervisor._child_env(["vllm", "serve", "/a/b"])
    assert vllm_env is not None
    assert "PYTHONPATH" not in vllm_env
    assert vllm_env["HF_HUB_OFFLINE"] == "1"
    assert vllm_env["PATH"] == "/opt/mineru-packages/bin:/usr/bin"


def test_supervise_passes_per_child_env_to_popen(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    monkeypatch.setenv("PYTHONPATH", "/opt/mineru-packages")
    monkeypatch.setenv("HF_HUB_OFFLINE", "1")

    calls: list[dict[str, object]] = []
    exited = MagicMock(pid=77)
    exited.poll.return_value = 1

    def capture_popen(*args: object, **kwargs: object) -> MagicMock:
        calls.append(kwargs)
        return exited

    monkeypatch.setattr(inference_supervisor.subprocess, "Popen", capture_popen)
    monkeypatch.setattr(
        inference_supervisor,
        "PID_FILES",
        (tmp_path / "vlm.pid", tmp_path / "reranker.pid"),
    )
    monkeypatch.setattr(inference_supervisor, "READINESS_MARKER", tmp_path / "ready")

    inference_supervisor.supervise(
        [["mineru-openai-server", "--model", "/a"], ["vllm", "serve", "/b"]]
    )

    assert calls[0]["env"] is None
    assert calls[1]["env"] is not None
    assert isinstance(calls[1]["env"], dict)
    assert "PYTHONPATH" not in calls[1]["env"]
    assert calls[1]["env"]["HF_HUB_OFFLINE"] == "1"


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


def test_inference_health_requires_marker_pids_and_both_endpoints(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    marker = tmp_path / "ready"
    marker.write_text("ready\n")
    pid_files = (tmp_path / "mineru.pid", tmp_path / "reranker.pid")
    for pid_file, pid in zip(pid_files, (101, 102)):
        pid_file.write_text(f"{pid}\n")
    monkeypatch.setattr(inference_health, "READINESS_MARKER", marker)
    monkeypatch.setattr(inference_health, "PID_FILES", pid_files)
    monkeypatch.setattr(inference_health.os, "kill", MagicMock())
    response = MagicMock()
    response.status = 200
    response.__enter__.return_value = response
    monkeypatch.setattr(inference_health.urllib.request, "urlopen", MagicMock(return_value=response))

    assert inference_health.healthy() is True

    marker.unlink()
    assert inference_health.healthy() is False


def test_warmup_request_uses_fixed_models_and_creates_marker_last(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    marker = tmp_path / "ready"
    requests: list[tuple[str, dict[str, object] | None]] = []

    def fake_json_request(url: str, payload=None, timeout=5):
        requests.append((url, payload))
        assert not marker.exists()
        if url.endswith("/v1/chat/completions"):
            return {"choices": [{"message": {"content": "document"}}]}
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
    assert requests[0][0] == "http://127.0.0.1:30000/v1/chat/completions"
    assert requests[0][1]["model"] == "opendatalab/MinerU2.5-Pro-2605-1.2B"
    assert requests[1] == (
        "http://127.0.0.1:8001/v1/rerank",
        {
            "model": "BAAI/bge-reranker-v2-m3",
            "query": "izin usaha",
            "documents": ["syarat izin usaha", "jadwal olahraga"],
        },
    )
    json.dumps(requests)
