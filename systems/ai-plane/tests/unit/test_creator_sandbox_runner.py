import asyncio
import base64
import os
import signal
from pathlib import Path

import pytest

from app.creator_sandbox.contracts import SandboxFile
from app.creator_sandbox.runner import (
    BwrapSandboxRunner,
    SandboxError,
    SandboxLimits,
    SandboxResult,
    classify_stderr,
    materialize_files,
    validate_script_command,
)

SCRIPT = "print('hello')"


def b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def sandbox_file(path: str, content: str) -> SandboxFile:
    return SandboxFile(path=path, content_base64=b64(content))


def raw_sandbox_file(path: str, content: str) -> SandboxFile:
    return SandboxFile.model_construct(path=path, content_base64=b64(content))


def make_package(tmp_path: Path, name: str = "package", script: str = SCRIPT) -> Path:
    pkg = tmp_path / name
    (pkg / "scripts").mkdir(parents=True)
    (pkg / "scripts" / "check.py").write_text(script)
    return pkg


def test_limits_defaults_and_cannot_be_raised() -> None:
    assert SandboxLimits() == SandboxLimits(
        cpu_count=2, memory_bytes=1_073_741_824, pids=128,
        workspace_bytes=536_870_912, wall_seconds=300,
        stdout_bytes=1_048_576, stderr_bytes=1_048_576,
    )
    for field, bad in [
        ("cpu_count", 3),
        ("memory_bytes", 1_073_741_825),
        ("pids", 129),
        ("workspace_bytes", 536_870_913),
        ("wall_seconds", 301),
        ("stdout_bytes", 1_048_577),
        ("stderr_bytes", 1_048_577),
    ]:
        with pytest.raises(ValueError):
            SandboxLimits(**{field: bad})


@pytest.mark.parametrize("command", [
    ["/bin/sh", "-c", "id"],
    ["python3", "scripts/../escape.py"],
    ["python3", "scripts//check.py"],
    ["python3", "/scripts/check.py"],
    ["ruby", "scripts/check.rb"],
])
def test_command_and_path_escape_are_rejected(command) -> None:
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(command, Path("/workspace/package"))


def test_script_outside_scripts_dir_is_rejected(tmp_path) -> None:
    pkg = tmp_path / "package"
    pkg.mkdir(parents=True)
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(["python3", "run.py"], pkg)


def test_runtime_allowlist_is_exactly_three(tmp_path) -> None:
    pkg = make_package(tmp_path)
    expected = {
        "python3": "/usr/local/bin/python3",
        "node": "/usr/local/bin/node",
        "bash": "/usr/bin/bash",
    }
    for runtime, runtime_path_str in expected.items():
        runtime_path, _ = validate_script_command([runtime, "scripts/check.py"], pkg)
        assert str(runtime_path) == runtime_path_str
    for runtime in ("python", "sh", "deno", "python2"):
        with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
            validate_script_command([runtime, "scripts/check.py"], pkg)


def test_valid_commands_are_accepted(tmp_path) -> None:
    pkg = make_package(tmp_path)
    runtime_path, resolved = validate_script_command(
        ["python3", "scripts/check.py", "--input", "a b"],
        pkg,
    )
    assert runtime_path == Path("/usr/local/bin/python3")
    assert resolved == (pkg / "scripts" / "check.py").resolve()


def test_argv_limits_are_enforced(tmp_path) -> None:
    pkg = make_package(tmp_path)
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(["python3", "scripts/check.py", *(["a"] * 64)], pkg)
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(["python3", "scripts/check.py", "a" * 5000], pkg)
    long_items = ["python3", "scripts/check.py", *(["b" * 4096] * 8)]
    assert sum(len(item) for item in long_items) > 32768
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        validate_script_command(long_items, pkg)


def test_materialize_files_writes_regular_mode_0600(tmp_path) -> None:
    package_dir = tmp_path / "package"
    materialize_files(package_dir, [
        sandbox_file("scripts/check.py", "print('hi')"),
        sandbox_file("inputs/in.txt", "hello"),
    ])
    target = package_dir / "scripts" / "check.py"
    assert target.read_text() == "print('hi')"
    assert (package_dir / "inputs" / "in.txt").read_text() == "hello"
    assert os.stat(target).st_mode & 0o777 == 0o600


@pytest.mark.parametrize("path", [
    "/etc/passwd",
    "scripts/../escape.py",
    "scripts//double.py",
    "a\x00b",
    "scripts/",
])
def test_materialize_files_rejects_unsafe_paths(tmp_path, path: str) -> None:
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        materialize_files(tmp_path / "package", [raw_sandbox_file(path, "x")])


def test_materialize_files_rejects_duplicate_unicode_paths(tmp_path) -> None:
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        materialize_files(tmp_path / "package", [
            raw_sandbox_file("scripts/caf\u00e9.py", "a"),
            raw_sandbox_file("scripts/cafe\u0301.py", "b"),
        ])


def test_materialize_files_never_escapes_root(tmp_path) -> None:
    package_dir = tmp_path / "package"
    package_dir.mkdir()
    with pytest.raises(SandboxError, match="SCRIPT_COMMAND_INVALID"):
        materialize_files(package_dir, [raw_sandbox_file("x/../../etc/passwd", "evil")])


def test_bwrap_command_closed_contract(tmp_path) -> None:
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    runner = BwrapSandboxRunner(
        bwrap_path="/usr/bin/bwrap",
        sandbox_root=tmp_path / "sandbox-root",
        seccomp_path=None,
    )
    runtime_path, script_path = validate_script_command(["python3", "scripts/check.py"], pkg)
    cmd = runner._build_bwrap_command(
        runtime_path, script_path, ["--flag"], pkg, inputs, outputs
    )
    assert cmd[0] == "/usr/bin/bwrap"
    assert "--die-with-parent" in cmd
    assert "--new-session" in cmd
    for flag in ("--unshare-user", "--unshare-pid", "--unshare-ipc",
                 "--unshare-uts", "--unshare-cgroup", "--unshare-net"):
        assert flag in cmd
    assert "--clearenv" in cmd
    assert "--uid" in cmd and "65534" in cmd
    assert "--gid" in cmd and "65534" in cmd
    assert cmd.count("--ro-bind") == 3
    assert cmd.count("--bind") == 1
    bind_index = cmd.index("--bind")
    assert cmd[bind_index + 1] == str(outputs)
    assert cmd[bind_index + 2] == "/output"
    ro_index = cmd.index("--ro-bind")
    assert cmd[ro_index + 1] == str(tmp_path / "sandbox-root")
    assert cmd[ro_index + 2] == "/"
    assert cmd[ro_index + 4] == str(pkg)
    assert cmd[ro_index + 5] == "/skill"
    assert cmd[ro_index + 7] == str(inputs)
    assert cmd[ro_index + 8] == "/inputs"
    assert cmd[cmd.index("--chdir") + 1] == "/skill"
    assert cmd[-3:] == [str(runtime_path), str(script_path.relative_to(pkg)), "--flag"]


def test_bwrap_command_has_no_host_root_or_workspace_mounts(tmp_path) -> None:
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    runner = BwrapSandboxRunner(
        sandbox_root=Path("/opt/sandbox-root"), seccomp_path=None
    )
    runtime_path, script_path = validate_script_command(["python3", "scripts/check.py"], pkg)
    cmd = runner._build_bwrap_command(runtime_path, script_path, [], pkg, inputs, outputs)
    combined = " ".join(cmd)
    assert "/opt/sandbox-root" in combined
    for forbidden in ("/etc", "/var/lib", "/home"):
        assert f"--bind {forbidden}" not in combined
        assert f"--ro-bind {forbidden}" not in combined


async def test_runner_reports_unavailable_without_bubblewrap(tmp_path) -> None:
    runner = BwrapSandboxRunner(
        bwrap_path=str(tmp_path / "missing-bwrap"),
        sandbox_root=tmp_path / "root",
        seccomp_path=None,
    )
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    with pytest.raises(SandboxError, match="SANDBOX_UNAVAILABLE"):
        await runner.run(
            ["python3", "scripts/check.py"],
            pkg, inputs, outputs,
            SandboxLimits(wall_seconds=1, memory_bytes=64 * 1024 * 1024),
        )


async def test_timeout_kills_group_and_cleans_live_processes(tmp_path) -> None:
    fake_bwrap = tmp_path / "fake-bwrap"
    fake_bwrap.write_text("#!/bin/sh\nexec sleep 1000\n")
    fake_bwrap.chmod(0o755)
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    runner = BwrapSandboxRunner(
        bwrap_path=str(fake_bwrap),
        sandbox_root=tmp_path / "root",
        seccomp_path=None,
    )
    with pytest.raises(SandboxError, match="SANDBOX_TIMEOUT"):
        await runner.run(
            ["python3", "scripts/check.py"],
            pkg, inputs, outputs,
            SandboxLimits(wall_seconds=1, memory_bytes=64 * 1024 * 1024,
                          workspace_bytes=1_048_576, stdout_bytes=65_536,
                          stderr_bytes=65_536),
        )
    assert runner.live_processes == set()


async def test_stdout_overflow_returns_stable_code(tmp_path) -> None:
    fake_bwrap = tmp_path / "fake-bwrap"
    fake_bwrap.write_text("#!/bin/sh\nwhile true; do printf 'xxxxxxxxxxxxxxxx'; done\n")
    fake_bwrap.chmod(0o755)
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    runner = BwrapSandboxRunner(bwrap_path=str(fake_bwrap), sandbox_root=tmp_path / "root", seccomp_path=None)
    with pytest.raises(SandboxError, match="SANDBOX_STDOUT_LIMIT"):
        await runner.run(
            ["python3", "scripts/check.py"], pkg, inputs, outputs,
            SandboxLimits(wall_seconds=5, memory_bytes=64 * 1024 * 1024,
                          workspace_bytes=1_048_576, stdout_bytes=65_536,
                          stderr_bytes=65_536),
        )
    assert runner.live_processes == set()


async def test_filesystem_fill_returns_stable_code(tmp_path) -> None:
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    fill_script = tmp_path / "fill.py"
    fill_script.write_text(
        f"f = open({str(outputs)!r} + '/big', 'w')\n"
        "while True:\n"
        "    f.write('x' * 1048576)\n"
    )
    fake_bwrap = tmp_path / "fake-bwrap"
    fake_bwrap.write_text(f"#!/bin/sh\nexec python3 {fill_script}\n")
    fake_bwrap.chmod(0o755)
    pkg = make_package(tmp_path)
    runner = BwrapSandboxRunner(bwrap_path=str(fake_bwrap), sandbox_root=tmp_path / "root", seccomp_path=None)
    with pytest.raises(SandboxError, match="SANDBOX_WORKSPACE_LIMIT"):
        await runner.run(
            ["python3", "scripts/check.py"], pkg, inputs, outputs,
            SandboxLimits(wall_seconds=5, memory_bytes=64 * 1024 * 1024,
                          workspace_bytes=1_048_576, stdout_bytes=65_536,
                          stderr_bytes=65_536),
        )
    assert runner.live_processes == set()


def test_signal_map_returns_stable_codes() -> None:
    from app.creator_sandbox.runner import _SIGNAL_ERROR_MAP
    assert _SIGNAL_ERROR_MAP[signal.SIGSYS] == "SANDBOX_NETWORK_DENIED"
    assert _SIGNAL_ERROR_MAP[signal.SIGXFSZ] == "SANDBOX_WORKSPACE_LIMIT"
    assert _SIGNAL_ERROR_MAP[signal.SIGXCPU] == "SANDBOX_TIMEOUT"


@pytest.mark.parametrize("signum, code", [
    (signal.SIGSYS, "SANDBOX_NETWORK_DENIED"),
    (signal.SIGXFSZ, "SANDBOX_WORKSPACE_LIMIT"),
    (signal.SIGXCPU, "SANDBOX_TIMEOUT"),
])
async def test_runner_maps_bwrap_signal_exit_codes(tmp_path, signum: int, code: str) -> None:
    """bwrap reports a signal-killed child as exit code 128 + signum."""
    fake_bwrap = tmp_path / "fake-bwrap"
    fake_bwrap.write_text(f"#!/bin/sh\nexit {128 + signum}\n")
    fake_bwrap.chmod(0o755)
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    runner = BwrapSandboxRunner(
        bwrap_path=str(fake_bwrap), sandbox_root=tmp_path / "root", seccomp_path=None
    )
    with pytest.raises(SandboxError, match=code):
        await runner.run(
            ["python3", "scripts/check.py"], pkg, inputs, outputs,
            SandboxLimits(wall_seconds=5, memory_bytes=64 * 1024 * 1024),
        )
    assert runner.live_processes == set()


@pytest.mark.parametrize(("stderr", "code"), [
    ("urllib.error: <urlopen error [Errno 101] Network is unreachable>", "SANDBOX_NETWORK_DENIED"),
    ("socket.gaierror: [Errno -3] Temporary failure in name resolution", "SANDBOX_NETWORK_DENIED"),
    ("[Errno 11] Resource temporarily unavailable", "SANDBOX_PID_LIMIT"),
    ("OSError: [Errno 12] Cannot allocate memory", "SANDBOX_MEMORY_LIMIT"),
    ("MemoryError", "SANDBOX_MEMORY_LIMIT"),
    ("File too large", "SANDBOX_WORKSPACE_LIMIT"),
    ("KeyError: 'API_KEY'", "SANDBOX_SECRET_DENIED"),
    ("Permission denied", "SANDBOX_PATH_DENIED"),
    ("PermissionError: [Errno 1] Operation not permitted", "SANDBOX_PATH_DENIED"),
    ("gaierror: [Errno -2] Name or service not known", "SANDBOX_NETWORK_DENIED"),
])
def test_stderr_classification_returns_stable_codes(stderr: str, code: str) -> None:
    assert classify_stderr(stderr) == code


def test_stderr_invalid_argument_maps_to_operation_denied() -> None:
    assert classify_stderr("OSError: [Errno 22] Invalid argument") == "SANDBOX_OPERATION_DENIED"


async def test_cancellation_kills_process_group_and_cleans(tmp_path) -> None:
    fake_bwrap = tmp_path / "fake-bwrap"
    fake_bwrap.write_text("#!/bin/sh\nexec sleep 1000\n")
    fake_bwrap.chmod(0o755)
    pkg = make_package(tmp_path)
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    runner = BwrapSandboxRunner(bwrap_path=str(fake_bwrap), sandbox_root=tmp_path / "root", seccomp_path=None)

    coro = runner.run(
        ["python3", "scripts/check.py"], pkg, inputs, outputs,
        SandboxLimits(wall_seconds=60, memory_bytes=64 * 1024 * 1024,
                      workspace_bytes=1_048_576, stdout_bytes=65_536,
                      stderr_bytes=65_536),
    )
    task = asyncio.get_running_loop().create_task(coro)
    await asyncio.sleep(0.2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert runner.live_processes == set()


def test_runner_result_contract() -> None:
    result = SandboxResult(exit_code=0, stdout="ok", stderr="")
    assert result.exit_code == 0
    assert not result.stdout_truncated
