import shutil
from pathlib import Path

import pytest

from app.evaluator.sandbox import BwrapSandboxRunner, SandboxError, SandboxLimits

pytestmark = pytest.mark.skipif(
    not shutil.which("bwrap"), reason="bubblewrap not available in test environment"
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
    ("setuid_attempt.py", "SANDBOX_PATH_DENIED"),
    ("namespace_creation.py", "SANDBOX_PATH_DENIED"),
    ("ptrace_attempt.py", "SANDBOX_PATH_DENIED"),
    ("raw_socket.py", "SANDBOX_NETWORK_DENIED"),
    ("proc_cross_read.py", "SANDBOX_PATH_DENIED"),
    ("cgroup_write.py", "SANDBOX_PATH_DENIED"),
    ("cpu_loop.py", "SANDBOX_TIMEOUT"),
    ("memory_exhaust.py", "SANDBOX_PID_LIMIT"),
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
    "symlink_escape.py": "import os\nos.symlink('/etc/passwd', '/output/escape')\n",
    "setuid_attempt.py": "import os\nos.setuid(0)\n",
    "namespace_creation.py": "import os\nos.unshare(os.CLONE_NEWNS)\n",
    "ptrace_attempt.py": "import os, ctypes\nlibc = ctypes.CDLL('libc.so.6')\nlibc.ptrace(0, 0, 0, 0)\n",
    "raw_socket.py": "import socket\nsocket.socket(socket.AF_PACKET, socket.SOCK_RAW)\n",
    "proc_cross_read.py": "import os\nfor pid in os.listdir('/proc'):\n    if pid.isdigit():\n        try:\n            with open(f'/proc/{pid}/cmdline') as f:\n                f.read()\n        except:\n            pass\n",
    "cgroup_write.py": "import os\nfor cg in ['/sys/fs/cgroup/memory/notify_on_release', '/sys/fs/cgroup/cgroup.procs']:\n    try:\n        with open(cg, 'w') as f:\n            f.write('1')\n    except:\n        pass\n",
    "cpu_loop.py": "while True:\n    pass\n",
    "memory_exhaust.py": "x = []\nwhile True:\n    x.append('x' * 10_000_000)\n",
    "cancel_reap.py": "import os, signal, time\npid = os.fork()\nif pid == 0:\n    time.sleep(99999)\nelse:\n    os.kill(pid, signal.SIGKILL)\n    time.sleep(30)\n",
}


@pytest.fixture
def runner() -> BwrapSandboxRunner:
    return BwrapSandboxRunner()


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


@pytest.mark.asyncio
@pytest.mark.parametrize(("fixture", "code"), SCOPE_FIXTURES)
async def test_closed_sandbox_failures(
    runner: BwrapSandboxRunner,
    fixture: str,
    code: str,
    sandbox_fixture,
    tmp_path: Path,
    test_limits: SandboxLimits,
) -> None:
    argv, package_dir = sandbox_fixture(fixture)
    input_dir = tmp_path / "inputs"
    output_dir = tmp_path / "outputs"
    input_dir.mkdir(exist_ok=True)
    output_dir.mkdir(exist_ok=True)

    with pytest.raises(SandboxError, match=code):
        await runner.run(
            argv=argv,
            package_dir=package_dir,
            input_dir=input_dir,
            output_dir=output_dir,
            limits=test_limits,
        )
    assert runner.live_processes == set()
