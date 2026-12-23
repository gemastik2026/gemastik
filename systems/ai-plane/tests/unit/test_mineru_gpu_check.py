from __future__ import annotations

import importlib.util
import signal
import subprocess
import sys
from pathlib import Path

import pytest

MODULE_PATH = Path(__file__).parents[2] / "mineru" / "mineru_gpu_check.py"
SPEC = importlib.util.spec_from_file_location("mineru_gpu_check", MODULE_PATH)
assert SPEC is not None
assert SPEC.loader is not None
GPU_CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GPU_CHECK)


@pytest.mark.parametrize(
    ("command", "expected"),
    [
        ([], "NO_COMMAND"),
        (["sh", "-c", "echo unsafe"], "INVALID_COMMAND"),
        (["mineru-api", "bad\x00arg"], "INVALID_COMMAND"),
        (["mineru-api", ""], "INVALID_COMMAND"),
    ],
)
def test_wrapper_rejects_invalid_argv(
    command: list[str],
    expected: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert GPU_CHECK.run_wrapper(command) == 64
    assert expected in capsys.readouterr().err


def test_probe_timeout_kills_child(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class SlowProbe:
        pid = 42
        killed = False

        def kill(self) -> None:
            self.killed = True

        def wait(self, timeout: float) -> int:
            if not self.killed:
                raise subprocess.TimeoutExpired("probe", timeout)
            return -1

    probe = SlowProbe()
    monkeypatch.setattr(GPU_CHECK, "_spawn_probe", lambda: probe)
    assert GPU_CHECK._run_probe_child(0.2, {"signal": 0, "pid": 0}) == 124
    assert probe.killed
    assert "STARTUP_TIMEOUT" in capsys.readouterr().err


def test_probe_child_reports_forwarded_signal(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeProcess:
        pid = 99

        def wait(self, timeout: float | None = None) -> int:
            _ = timeout
            return 0

    monkeypatch.setattr(GPU_CHECK, "_spawn_probe", lambda: FakeProcess())
    forwarded = {"signal": signal.SIGTERM, "pid": 0}

    result = GPU_CHECK._run_probe_child(5.0, forwarded)

    assert result == 128 + signal.SIGTERM
    assert forwarded["pid"] == 99


def test_wrapper_executes_only_installed_server(monkeypatch: pytest.MonkeyPatch) -> None:
    class Server:
        @staticmethod
        def main() -> int:
            assert sys.argv == ["mineru-api", "--port", "8000"]
            return 0

    def load_server(name: str) -> type[Server]:
        assert name == "mineru.kit.commands.api_server"
        return Server

    monkeypatch.setattr(sys, "argv", ["check"])
    monkeypatch.setattr(GPU_CHECK, "_run_probe_child", lambda _timeout, _forwarded: 0)
    monkeypatch.setattr(GPU_CHECK.importlib, "import_module", load_server)
    assert GPU_CHECK.main(["check", "--port", "8000"]) == 0
