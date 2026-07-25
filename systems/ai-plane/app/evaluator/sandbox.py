from __future__ import annotations

import asyncio
import os
import re
import signal
import resource
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Protocol


RUNTIME_ALLOWLIST = {
    "python3": "/usr/local/bin/python3",
    "node": "/usr/local/bin/node",
    "bash": "/usr/bin/bash",
}

SCRIPT_ROOT = PurePosixPath("scripts")

MAX_ARGV_ITEMS = 64
MAX_ARGV_BYTE = 4096
MAX_ARGV_AGGREGATE = 32768


@dataclass(frozen=True)
class SandboxLimits:
    cpu_count: int = 2
    memory_bytes: int = 1_073_741_824
    pids: int = 128
    workspace_bytes: int = 536_870_912
    wall_seconds: int = 300
    stdout_bytes: int = 1_048_576
    stderr_bytes: int = 1_048_576

    def __post_init__(self) -> None:
        if self.memory_bytes > 1_073_741_824:
            raise ValueError("memory_bytes cannot exceed 1 GiB")
        if self.cpu_count > 2:
            raise ValueError("cpu_count cannot exceed 2")
        if self.pids > 128:
            raise ValueError("pids cannot exceed 128")
        if self.workspace_bytes > 536_870_912:
            raise ValueError("workspace_bytes cannot exceed 512 MiB")
        if self.wall_seconds > 300:
            raise ValueError("wall_seconds cannot exceed 300")
        if self.stdout_bytes > 1_048_576:
            raise ValueError("stdout_bytes cannot exceed 1 MiB")
        if self.stderr_bytes > 1_048_576:
            raise ValueError("stderr_bytes cannot exceed 1 MiB")


class SandboxError(Exception):
    def __init__(self, code: str, message: str = "") -> None:
        self.code = code
        super().__init__(f"{code}: {message}" if message else code)


@dataclass
class SandboxResult:
    exit_code: int
    stdout: str
    stderr: str
    stdout_truncated: bool = False
    stderr_truncated: bool = False


class SandboxRunner(Protocol):
    async def run(
        self,
        argv: list[str],
        package_dir: Path,
        input_dir: Path,
        output_dir: Path,
        limits: SandboxLimits | None = None,
    ) -> SandboxResult:
        ...


def validate_script_command(
    argv: list[str],
    package_dir: Path,
) -> tuple[Path, Path]:
    if len(argv) < 2:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "at least runtime and script path required")

    if len(argv) > MAX_ARGV_ITEMS:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "too many argv items")

    for item in argv:
        if len(item) > MAX_ARGV_BYTE:
            raise SandboxError("SCRIPT_COMMAND_INVALID", "argv item too long")

    total_bytes = sum(len(item) for item in argv)
    if total_bytes > MAX_ARGV_AGGREGATE:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "argv aggregate too large")

    runtime_name = argv[0]
    runtime_path_str = RUNTIME_ALLOWLIST.get(runtime_name)
    if runtime_path_str is None:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "unknown runtime: " + runtime_name)

    script_rel = argv[1]
    if script_rel.startswith("/"):
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script path must be relative")

    script_path = PurePosixPath(script_rel)
    if ".." in script_path.parts:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "path traversal detected")
    if "\x00" in script_rel:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "null byte in path")

    try:
        script_path.relative_to(SCRIPT_ROOT)
    except ValueError:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script must be under scripts/")

    resolved = (package_dir / script_path).resolve()
    package_resolved = package_dir.resolve()
    if not str(resolved).startswith(str(package_resolved)):
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script escapes package directory")
    if not resolved.is_file():
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script not found or not a regular file")

    runtime_path = Path(runtime_path_str)
    return runtime_path, resolved


_SIGNAL_ERROR_MAP: dict[int, str] = {
    signal.SIGSYS: "SANDBOX_NETWORK_DENIED",
    signal.SIGXFSZ: "SANDBOX_WORKSPACE_LIMIT",
    signal.SIGXCPU: "SANDBOX_TIMEOUT",
}

_STDERR_PATTERNS: list[tuple[re.Pattern, str]] = [
    (re.compile(r"KeyError"), "SANDBOX_SECRET_DENIED"),
    (re.compile(r"Permission denied"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"No such file or directory"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"No such device"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"Resource temporarily unavailable"), "SANDBOX_PID_LIMIT"),
    (re.compile(r"Cannot allocate memory"), "SANDBOX_PID_LIMIT"),
    (re.compile(r"Network is unreachable"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"Temporary failure in name resolution"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"connect: errno"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"File too large"), "SANDBOX_WORKSPACE_LIMIT"),
]


class BwrapSandboxRunner:
    def __init__(
        self,
        sandbox_root: Path = Path("/opt/sandbox-root"),
        seccomp_path: Path | None = Path("/opt/sandbox-seccomp.bpf"),
    ):
        self._sandbox_root = sandbox_root
        self._seccomp_path = seccomp_path
        self.live_processes: set[int] = set()

    async def run(
        self,
        argv: list[str],
        package_dir: Path,
        input_dir: Path,
        output_dir: Path,
        limits: SandboxLimits | None = None,
    ) -> SandboxResult:
        limits = limits or SandboxLimits()
        runtime_path, script_path = validate_script_command(argv, package_dir)

        bwrap_argv = self._build_bwrap_command(
            runtime_path, script_path, argv[2:],
            package_dir, input_dir, output_dir, limits,
        )

        extra_fds: list[int] = []
        seccomp_fd = self._open_seccomp_fd()
        if seccomp_fd is not None:
            extra_fds.append(seccomp_fd)
            bwrap_argv.insert(-2, "--seccomp")
            bwrap_argv.insert(-2, str(seccomp_fd))

        proc = await asyncio.create_subprocess_exec(
            *bwrap_argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            preexec_fn=lambda: sandbox_preexec(limits),
            pass_fds=extra_fds,
        )
        self.live_processes.add(proc.pid)

        if seccomp_fd is not None:
            os.close(seccomp_fd)

        async def read_with_timeout(stream, limit):
            chunks = []
            total = 0
            while True:
                try:
                    chunk = await asyncio.wait_for(
                        stream.read(65536), timeout=limits.wall_seconds
                    )
                except asyncio.TimeoutError:
                    self._kill_process_group(proc)
                    raise SandboxError("SANDBOX_TIMEOUT")
                if not chunk:
                    break
                total += len(chunk)
                chunks.append(chunk)
                if total > limit:
                    self._kill_process_group(proc)
                    return b"".join(chunks), True
            return b"".join(chunks), False

        try:
            results = await asyncio.gather(
                read_with_timeout(proc.stdout, limits.stdout_bytes),
                read_with_timeout(proc.stderr, limits.stderr_bytes),
                return_exceptions=True,
            )
            for r in results:
                if isinstance(r, Exception):
                    self._kill_process_group(proc)
                    raise r
            (stdout_data, stdout_exceeded), (stderr_data, stderr_exceeded) = results
        except SandboxError:
            raise
        except Exception:
            self._kill_process_group(proc)
            raise
        finally:
            self.live_processes.discard(proc.pid)

        await proc.wait()

        stdout_str = stdout_data.decode("utf-8", errors="replace")
        stderr_str = stderr_data.decode("utf-8", errors="replace")

        if stdout_exceeded:
            raise SandboxError("SANDBOX_STDOUT_LIMIT")

        if stderr_exceeded:
            raise SandboxError("SANDBOX_STDERR_LIMIT")

        if proc.returncode is not None and proc.returncode < 0:
            error_code = _SIGNAL_ERROR_MAP.get(-proc.returncode)
            if error_code:
                raise SandboxError(error_code)

        if proc.returncode not in (0, None):
            for pattern, error_code in _STDERR_PATTERNS:
                if pattern.search(stderr_str):
                    raise SandboxError(error_code)

        return SandboxResult(
            exit_code=proc.returncode or 0,
            stdout=stdout_str,
            stderr=stderr_str,
            stdout_truncated=stdout_exceeded,
            stderr_truncated=stderr_exceeded,
        )

    def _open_seccomp_fd(self) -> int | None:
        if self._seccomp_path and self._seccomp_path.exists():
            return os.open(str(self._seccomp_path), os.O_RDONLY)
        return None

    def _build_bwrap_command(
        self, runtime_path, script_path, args,
        package_dir, input_dir, output_dir, limits,
    ):
        binds = [
            "--ro-bind", str(self._sandbox_root), "/",
            "--ro-bind", str(package_dir), "/skill",
            "--ro-bind", str(input_dir), "/inputs",
            "--bind", str(output_dir), "/output",
        ]

        python_lib = self._sandbox_root / "usr" / "local" / "lib" / "python3.13"
        if not python_lib.is_dir():
            binds += ["--ro-bind", "/usr/local/lib", "/usr/local/lib"]

        cmd = [
            "/usr/bin/bwrap",
            "--die-with-parent", "--new-session",
            "--unshare-user", "--unshare-pid", "--unshare-ipc",
            "--unshare-uts", "--unshare-cgroup", "--unshare-net",
            "--uid", "65534", "--gid", "65534",
            "--clearenv",
            *binds,
            "--proc", "/proc", "--dev", "/dev",
            "--chdir", "/skill",
            str(runtime_path), str(script_path.relative_to(package_dir)), *args,
        ]
        return cmd

    def _kill_process_group(self, proc):
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except ProcessLookupError:
            pass


def sandbox_preexec(limits: SandboxLimits) -> None:
    os.setsid()
    resource.setrlimit(resource.RLIMIT_AS, (limits.memory_bytes, limits.memory_bytes))
    resource.setrlimit(resource.RLIMIT_NPROC, (limits.pids, limits.pids))
    resource.setrlimit(resource.RLIMIT_FSIZE, (limits.workspace_bytes, limits.workspace_bytes))
    resource.setrlimit(resource.RLIMIT_CPU, (limits.wall_seconds, limits.wall_seconds))
    available = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, set(available[:limits.cpu_count]))
