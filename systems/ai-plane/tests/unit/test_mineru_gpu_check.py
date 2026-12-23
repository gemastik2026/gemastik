from __future__ import annotations

import importlib.util
import signal
import subprocess
import sys
import time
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


def test_spawn_runs_argument_literally_without_shell(tmp_path: Path) -> None:
    target = tmp_path / "argv.txt"
    code = (
        "import sys; from pathlib import Path; "
        "Path(sys.argv[1]).write_text(sys.argv[2], encoding='utf-8')"
    )
    argument = "a; echo injected && echo bad"

    process = GPU_CHECK._spawn(
        sys.executable,
        [sys.executable, "-c", code, str(target), argument],
    )

    assert process.wait(timeout=10) == 0
    assert target.read_text(encoding="utf-8") == argument


@pytest.mark.parametrize(
    "argv",
    [
        [],
        [sys.executable, "bad\x00arg"],
        [sys.executable, ""],
    ],
)
def test_spawn_rejects_invalid_argv(argv: list[str]) -> None:
    with pytest.raises(ValueError, match="argv"):
        GPU_CHECK._spawn(sys.executable, argv)


def test_spawn_rejects_relative_executable() -> None:
    with pytest.raises(ValueError, match="executable"):
        GPU_CHECK._spawn("python", ["python", "--version"])


def test_probe_timeout_kills_child(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    real_spawn = GPU_CHECK._spawn
    child_code = "import time; time.sleep(30)"

    def spawn_slow_child(executable: str, argv: list[str]) -> subprocess.Popen[bytes]:
        _ = executable, argv
        return real_spawn(sys.executable, [sys.executable, "-c", child_code])

    monkeypatch.setattr(GPU_CHECK, "_spawn", spawn_slow_child)
    started = time.monotonic()

    result = GPU_CHECK._run_probe_child("unused", 0.2, {"signal": 0, "pid": 0})

    assert result == 124
    assert time.monotonic() - started < 10
    assert "STARTUP_TIMEOUT" in capsys.readouterr().err


def test_probe_child_reports_forwarded_signal(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeProcess:
        pid = 99

        def wait(self, timeout: float | None = None) -> int:
            _ = timeout
            return 0

    monkeypatch.setattr(GPU_CHECK, "_spawn", lambda _executable, _argv: FakeProcess())
    forwarded = {"signal": signal.SIGTERM, "pid": 0}

    result = GPU_CHECK._run_probe_child("unused", 5.0, forwarded)

    assert result == 128 + signal.SIGTERM
    assert forwarded["pid"] == 99


def test_wrapper_forwards_signal_to_server(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    handlers: dict[int, object] = {}
    sent: list[tuple[int, int]] = []

    def fake_signal(signum: int, handler: object) -> object:
        handlers[signum] = handler
        return handler

    def fake_probe(_probe_script: str, _timeout: float, _forwarded: dict[str, int]) -> int:
        return 0

    def fake_which(command: str) -> str:
        assert command == GPU_CHECK.WRAPPER_COMMAND
        return sys.executable

    class FakeProcess:
        pid = 4242

        def wait(self, timeout: float | None = None) -> int:
            _ = timeout
            handler = handlers[signal.SIGTERM]
            assert callable(handler)
            handler(signal.SIGTERM, None)
            return 0

    def fake_spawn(_executable: str, argv: list[str]) -> FakeProcess:
        assert argv[0] == sys.executable
        return FakeProcess()

    monkeypatch.setattr(GPU_CHECK.signal, "signal", fake_signal)
    monkeypatch.setattr(GPU_CHECK, "_run_probe_child", fake_probe)
    monkeypatch.setattr(GPU_CHECK.shutil, "which", fake_which)
    monkeypatch.setattr(GPU_CHECK, "_spawn", fake_spawn)
    monkeypatch.setattr(
        GPU_CHECK,
        "_signal_process",
        lambda pid, signum: sent.append((pid, signum)),
    )

    result = GPU_CHECK.run_wrapper(["mineru-api", "--port", "8000"])

    assert result == 128 + signal.SIGTERM
    assert sent == [(4242, signal.SIGTERM)]
