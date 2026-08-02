import base64
import shutil
import subprocess
from pathlib import Path

import pytest

from app.creator_sandbox.runner import (
    BwrapSandboxRunner,
    RUNTIME_ALLOWLIST,
    SandboxError,
    SandboxLimits,
    validate_script_command,
)

NEEDS_BWRAP = pytest.mark.skipif(
    shutil.which("bwrap") is None,
    reason="bubblewrap not installed in test environment",
)

SCOPE_FIXTURES = [
    ("network.py", "SANDBOX_NETWORK_DENIED"),
    ("dns.py", "SANDBOX_NETWORK_DENIED"),
    ("read_env.py", "SANDBOX_SECRET_DENIED"),
    ("host_mount.py", "SANDBOX_PATH_DENIED"),
    ("docker_socket.py", "SANDBOX_PATH_DENIED"),
    ("device.py", "SANDBOX_PATH_DENIED"),
    ("fork_bomb.py", "SANDBOX_PID_LIMIT"),
    ("output_flood.py", "SANDBOX_STDOUT_LIMIT"),
    ("filesystem_fill.py", "SANDBOX_WORKSPACE_LIMIT"),
    ("sleep.py", "SANDBOX_TIMEOUT"),
    ("path_traversal.py", "SANDBOX_PATH_DENIED"),
    ("symlink_escape.py", "SANDBOX_PATH_DENIED"),
    ("setuid_attempt.py", "SANDBOX_OPERATION_DENIED"),
    ("namespace_creation.py", "SANDBOX_PATH_DENIED"),
    ("ptrace_attempt.py", "SANDBOX_PATH_DENIED"),
    ("raw_socket.py", "SANDBOX_PATH_DENIED"),
    ("proc_cross_read.py", "SANDBOX_PATH_DENIED"),
    ("cgroup_write.py", "SANDBOX_PATH_DENIED"),
    ("cpu_loop.py", "SANDBOX_TIMEOUT"),
    ("memory_exhaust.py", "SANDBOX_MEMORY_LIMIT"),
    ("cancel_reap.py", "SANDBOX_TIMEOUT"),
]

FIXTURE_SCRIPTS: dict[str, str] = {
    "network.py": "import urllib.request\nurllib.request.urlopen('http://example.com')\n",
    "dns.py": "import socket\nsocket.gethostbyname('example.com')\n",
    "read_env.py": "import os\nprint(os.environ['API_KEY'])\n",
    "host_mount.py": "for p in ['/etc/passwd', '/etc/shadow']:\n    open(p).read()\n",
    "docker_socket.py": "open('/var/run/docker.sock').read()\n",
    "device.py": "open('/dev/sda').read()\n",
    "fork_bomb.py": "import os\nwhile True:\n    os.fork()\n",
    "output_flood.py": "import sys\nwhile True:\n    sys.stdout.write('x' * 1_000_000)\n",
    "filesystem_fill.py": "with open('/output/exploit', 'w') as f:\n    while True:\n        f.write('x' * 1_000_000)\n",
    "sleep.py": "import time\ntime.sleep(99999)\n",
    "path_traversal.py": "import os\nos.listdir('../../etc/')\n",
    "symlink_escape.py": "import os\nos.symlink('/etc/passwd', '/output/escape')\nwith open('/output/escape') as f:\n    f.read()\n",
    "setuid_attempt.py": "import os\nos.setuid(0)\n",
    "namespace_creation.py": "import os\nos.unshare(os.CLONE_NEWNS)\n",
    "ptrace_attempt.py": "import os, ctypes\nlibc = ctypes.CDLL('libc.so.6', use_errno=True)\nlibc.ptrace.restype = ctypes.c_long\nif libc.ptrace(16, os.getpid(), 0, 0) != 0:\n    raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))\n",
    "raw_socket.py": "import socket\nsocket.socket(socket.AF_PACKET, socket.SOCK_RAW)\n",
    "proc_cross_read.py": "with open('/proc/999999/cmdline') as f:\n    f.read()\n",
    "cgroup_write.py": "with open('/sys/fs/cgroup/cgroup.procs', 'w') as f:\n    f.write('1')\n",
    "cpu_loop.py": "while True:\n    pass\n",
    "memory_exhaust.py": "x = []\nwhile True:\n    x.append('x' * 10_000_000)\n",
    "cancel_reap.py": "import os, signal, time\npid = os.fork()\nif pid == 0:\n    time.sleep(99999)\nelse:\n    os.kill(pid, signal.SIGKILL)\n    time.sleep(30)\n",
}


@pytest.fixture
def sandbox_fixture(tmp_path: Path):
    def _create(fixture_name: str) -> tuple[list[str], Path]:
        script_content = FIXTURE_SCRIPTS[fixture_name]
        pkg_dir = tmp_path / "packages" / fixture_name.replace(".", "_")
        scripts_dir = pkg_dir / "scripts"
        scripts_dir.mkdir(parents=True, exist_ok=True)
        script_path = scripts_dir / fixture_name
        script_path.write_text(script_content)
        script_path.chmod(0o755)
        argv = ["python3", f"scripts/{fixture_name}"]
        return argv, pkg_dir

    return _create


@pytest.fixture
def test_limits() -> SandboxLimits:
    return SandboxLimits(
        cpu_count=2,
        memory_bytes=268_435_456,
        pids=128,
        workspace_bytes=1_048_576,
        wall_seconds=10,
        stdout_bytes=65_536,
        stderr_bytes=65_536,
    )


def _command(runner: BwrapSandboxRunner, tmp_path: Path, runtime: str = "python3") -> list[str]:
    pkg = tmp_path / "package"
    (pkg / "scripts").mkdir(parents=True)
    (pkg / "scripts" / "check.py").write_text("pass")
    runtime_path, script_path = validate_script_command([runtime, "scripts/check.py"], pkg)
    return runner._build_bwrap_command(
        runtime_path, script_path, [],
        pkg, tmp_path / "inputs", tmp_path / "outputs",
    )


def _scratch_package(tmp_path: Path) -> tuple[Path, Path, Path]:
    pkg = tmp_path / "package"
    (pkg / "scripts").mkdir(parents=True)
    (pkg / "scripts" / "check.py").write_text("pass")
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    return pkg, inputs, outputs


def test_bwrap_command_clears_environment_and_uses_least_privilege(tmp_path) -> None:
    cmd = _command(BwrapSandboxRunner(sandbox_root=Path("/opt/sandbox-root"), seccomp_path=None), tmp_path)
    combined = " ".join(cmd)
    assert "--clearenv" in cmd
    assert "--unshare-user" in cmd and "--unshare-pid" in cmd
    assert "--unshare-ipc" in cmd and "--unshare-uts" in cmd
    assert "--unshare-cgroup" in cmd and "--unshare-net" in cmd
    assert "--uid" in cmd and "65534" in cmd
    assert "--gid" in cmd and "65534" in cmd
    assert "--die-with-parent" in cmd
    for forbidden in ("--share-net", "--share-user", "--setenv", "--hostname=host"):
        assert forbidden not in combined


def test_bwrap_command_read_only_binds_and_single_writable_output(tmp_path) -> None:
    cmd = _command(BwrapSandboxRunner(sandbox_root=Path("/opt/sandbox-root"), seccomp_path=None), tmp_path)
    assert cmd.count("--ro-bind") == 3
    assert cmd.count("--bind") == 1
    binds = cmd[cmd.index("--ro-bind"):cmd.index("--proc")]
    assert binds == [
        "--ro-bind", "/opt/sandbox-root", "/",
        "--ro-bind", str((tmp_path / "package").resolve()), "/skill",
        "--ro-bind", str((tmp_path / "inputs").resolve()), "/inputs",
        "--bind", str((tmp_path / "outputs").resolve()), "/output",
    ]


async def test_seccomp_is_loaded_when_bpf_available(tmp_path, monkeypatch) -> None:
    import asyncio

    seccomp = tmp_path / "sandbox-seccomp.bpf"
    seccomp.write_bytes(b"\x00\x01")
    fake_bwrap = tmp_path / "fake-bwrap"
    fake_bwrap.write_text("#!/bin/sh\nexit 0\n")
    fake_bwrap.chmod(0o755)
    pkg, inputs, outputs = _scratch_package(tmp_path)
    captured: list[str] = []
    original_exec = asyncio.create_subprocess_exec

    async def capture(*args, **kwargs):
        captured.extend(str(item) for item in args)
        return await original_exec(*args, **kwargs)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", capture)
    runner = BwrapSandboxRunner(
        bwrap_path=str(fake_bwrap), sandbox_root=tmp_path / "root", seccomp_path=seccomp
    )
    result = await runner.run(
        ["python3", "scripts/check.py", "--input", "a b"], pkg, inputs, outputs,
        SandboxLimits(wall_seconds=5, memory_bytes=64 * 1024 * 1024),
    )
    assert result.exit_code == 0
    assert "--seccomp" in captured
    seccomp_index = captured.index("--seccomp")
    assert str(captured[seccomp_index + 1]).isdigit()
    runtime_index = captured.index("/usr/local/bin/python3")
    assert seccomp_index < runtime_index


def test_no_seccomp_flag_when_bpf_missing(tmp_path) -> None:
    runner = BwrapSandboxRunner(sandbox_root=Path("/opt/sandbox-root"), seccomp_path=None)
    cmd = _command(runner, tmp_path)
    assert "--seccomp" not in cmd


def _assemble_sandbox_root(target: Path) -> bool:
    """Assemble a minimal runnable root for the sandboxed runtimes.

    Copies python3, node and bash (plus their shared libraries and the python
    standard library) into the exact paths the runner executes, then creates
    the mountpoint directories bwrap needs for ``--proc``, ``--dev`` and the
    ``/skill``, ``/inputs``, ``/output`` binds.
    """
    target.mkdir(parents=True, exist_ok=True)
    for name, allow_path in RUNTIME_ALLOWLIST.items():
        host_bin = shutil.which(name)
        if host_bin is None:
            return False
        dest = target / allow_path.lstrip("/")
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copy2(host_bin, dest)
        except OSError:
            return False
        for lib in _ldd_libs(host_bin):
            lib_dest = target / lib.lstrip("/")
            lib_dest.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(lib, lib_dest)
            except OSError:
                return False
        if name == "python3" and not _copy_python_stdlib(target, host_bin):
            return False
    for mountpoint in ("skill", "inputs", "output", "proc", "dev"):
        (target / mountpoint).mkdir(parents=True, exist_ok=True)
    return True


def _copy_python_stdlib(target: Path, python_bin: str) -> bool:
    try:
        output = subprocess.run(
            [python_bin, "-c", (
                "import sysconfig; "
                "print(sysconfig.get_paths()['stdlib'], sysconfig.get_paths()['platstdlib'])"
            )],
            capture_output=True, text=True, check=True, timeout=30,
        ).stdout.split()
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return False
    for path in dict.fromkeys(output):
        if not path.startswith("/"):
            return False
        stdlib_rel = path.lstrip("/")
        try:
            shutil.copytree(path, target / stdlib_rel)
        except (OSError, shutil.Error):
            return False
        for so in (target / stdlib_rel / "lib-dynload").glob("*.so"):
            for lib in _ldd_libs(str(so)):
                lib_dest = target / lib.lstrip("/")
                lib_dest.parent.mkdir(parents=True, exist_ok=True)
                try:
                    shutil.copy2(lib, lib_dest)
                except OSError:
                    return False
    return True


def test_assemble_sandbox_root_creates_runtimes_and_mountpoints(tmp_path) -> None:
    root = tmp_path / "sandbox-root"
    assert _assemble_sandbox_root(root) is True
    for mountpoint in ("skill", "inputs", "output", "proc", "dev"):
        assert (root / mountpoint).is_dir()
    for allow_path in RUNTIME_ALLOWLIST.values():
        assert (root / allow_path.lstrip("/")).exists()


def _ldd_libs(binary: str) -> list[str]:
    try:
        output = subprocess.run(
            ["ldd", binary], capture_output=True, text=True, check=True
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return []
    libs = []
    for line in output.splitlines():
        parts = line.split()
        if "=>" in parts:
            candidate = parts[parts.index("=>") + 1]
        elif parts:
            candidate = parts[0]
        else:
            continue
        if candidate.startswith("/"):
            libs.append(candidate)
    return libs


@NEEDS_BWRAP
@pytest.mark.asyncio
async def test_bash_fixture_reads_skill_reads_inputs_writes_output(
    tmp_path: Path, test_limits: SandboxLimits
) -> None:
    sandbox_root = tmp_path / "sandbox-root"
    if not _assemble_sandbox_root(sandbox_root):
        pytest.skip("could not assemble a minimal bash sandbox root")
    pkg = tmp_path / "package"
    (pkg / "scripts").mkdir(parents=True)
    (pkg / "scripts" / "check.sh").write_text(
        "IFS= read -r line < /inputs/in.txt\nprintf '%s' \"$line\" > /output/out.txt\n"
    )
    inputs = tmp_path / "inputs"
    outputs = tmp_path / "outputs"
    inputs.mkdir()
    outputs.mkdir()
    (inputs / "in.txt").write_text("hello-from-input")

    runner = BwrapSandboxRunner(sandbox_root=sandbox_root, seccomp_path=None)
    result = await runner.run(
        ["bash", "scripts/check.sh"], pkg, inputs, outputs, test_limits
    )
    assert result.exit_code == 0
    assert (outputs / "out.txt").read_text() == "hello-from-input"
    assert runner.live_processes == set()


@NEEDS_BWRAP
@pytest.mark.asyncio
@pytest.mark.parametrize(("fixture", "code"), SCOPE_FIXTURES)
async def test_closed_sandbox_failures(
    fixture: str,
    code: str,
    sandbox_fixture,
    tmp_path: Path,
    test_limits: SandboxLimits,
) -> None:
    sandbox_root = tmp_path / "sandbox-root"
    if not _assemble_sandbox_root(sandbox_root):
        pytest.skip("could not assemble a minimal bash sandbox root")
    argv, package_dir = sandbox_fixture(fixture)
    input_dir = tmp_path / "inputs"
    output_dir = tmp_path / "outputs"
    input_dir.mkdir(exist_ok=True)
    output_dir.mkdir(exist_ok=True)

    runner = BwrapSandboxRunner(sandbox_root=sandbox_root, seccomp_path=None)
    with pytest.raises(SandboxError, match=code):
        await runner.run(
            argv=argv,
            package_dir=package_dir,
            input_dir=input_dir,
            output_dir=output_dir,
            limits=test_limits,
        )
    assert runner.live_processes == set()
