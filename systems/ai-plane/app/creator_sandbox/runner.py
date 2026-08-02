from __future__ import annotations

import asyncio
import os
import re
import resource
import signal
import unicodedata
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Iterable, Protocol

from app.creator_sandbox.contracts import (
    MAX_ARGV_AGGREGATE,
    MAX_ARGV_BYTE,
    MAX_ARGV_ITEMS,
    MAX_PACKAGE_BYTES,
    SandboxFile,
    decode_strict_base64,
    normalize_relative_path,
)

RUNTIME_ALLOWLIST = {
    "python3": "/usr/local/bin/python3",
    "node": "/usr/local/bin/node",
    "bash": "/usr/bin/bash",
}

SCRIPT_ROOT = PurePosixPath("scripts")

FORBIDDEN_ARGV_PREFIXES = ("/",)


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


class SandboxRunnerPort(Protocol):
    async def run(
        self,
        argv: list[str],
        package_dir: Path,
        input_dir: Path,
        output_dir: Path,
        limits: SandboxLimits | None = None,
    ) -> SandboxResult:
        ...


def validate_script_command(argv: list[str], package_dir: Path) -> tuple[Path, Path]:
    if len(argv) < 2:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "at least runtime and script path required")

    if len(argv) > MAX_ARGV_ITEMS:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "too many argv items")

    total_bytes = 0
    for item in argv:
        byte_len = len(item.encode("utf-8"))
        if byte_len > MAX_ARGV_BYTE:
            raise SandboxError("SCRIPT_COMMAND_INVALID", "argv item too long")
        total_bytes += byte_len
    if total_bytes > MAX_ARGV_AGGREGATE:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "argv aggregate too large")

    runtime_name = argv[0]
    runtime_path_str = RUNTIME_ALLOWLIST.get(runtime_name)
    if runtime_path_str is None:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "unknown runtime: " + runtime_name)

    script_rel = argv[1]
    if script_rel.startswith(FORBIDDEN_ARGV_PREFIXES):
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script path must be relative")
    if "\x00" in script_rel:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "null byte in path")
    for part in re.split(r"[\\/]", script_rel):
        if part in ("", ".."):
            raise SandboxError("SCRIPT_COMMAND_INVALID", "path traversal detected")

    script_path = PurePosixPath(script_rel)
    try:
        script_path.relative_to(SCRIPT_ROOT)
    except ValueError:
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script must be under scripts/")

    resolved = (package_dir / script_path).resolve()
    package_resolved = package_dir.resolve()
    if not str(resolved).startswith(str(package_resolved) + os.sep):
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script escapes package directory")
    if not resolved.is_file():
        raise SandboxError("SCRIPT_COMMAND_INVALID", "script not found or not a regular file")

    runtime_path = Path(runtime_path_str)
    return runtime_path, resolved


def materialize_files(root: Path, files: Iterable[SandboxFile]) -> None:
    """Write request files under ``root`` as regular mode-0o600 files.

    Paths are normalized before writing; duplicate Unicode-normalized paths,
    symlinks, traversal, absolute paths, and NUL bytes are rejected. The
    aggregate decoded byte count cannot exceed the 20 MiB ceiling.
    """
    seen: set[str] = set()
    total = 0
    for file in files:
        try:
            normalized = normalize_relative_path(file.path)
            data = decode_strict_base64(file.content_base64)
        except ValueError as error:
            raise SandboxError("SCRIPT_COMMAND_INVALID", str(error)) from error
        nfc = unicodedata.normalize("NFC", normalized)
        if nfc in seen:
            raise SandboxError("SCRIPT_COMMAND_INVALID", "duplicate normalized path")
        seen.add(nfc)
        total += len(data)
        if total > MAX_PACKAGE_BYTES:
            raise SandboxError("SCRIPT_COMMAND_INVALID", "aggregate file bytes exceed 20 MiB")
        target = root / nfc
        resolved = target.resolve()
        root_resolved = root.resolve()
        if resolved != root_resolved and not str(resolved).startswith(str(root_resolved) + os.sep):
            raise SandboxError("SCRIPT_COMMAND_INVALID", "path escapes root directory")
        target.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(target), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, data)
        finally:
            os.close(fd)


_SIGNAL_ERROR_MAP: dict[int, str] = {
    signal.SIGSYS: "SANDBOX_NETWORK_DENIED",
    signal.SIGXFSZ: "SANDBOX_WORKSPACE_LIMIT",
    signal.SIGXCPU: "SANDBOX_TIMEOUT",
}

_STDERR_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"KeyError"), "SANDBOX_SECRET_DENIED"),
    (re.compile(r"Permission denied"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"No such file or directory"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"No such device"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"Resource temporarily unavailable"), "SANDBOX_PID_LIMIT"),
    (re.compile(r"Cannot allocate memory"), "SANDBOX_MEMORY_LIMIT"),
    (re.compile(r"MemoryError"), "SANDBOX_MEMORY_LIMIT"),
    (re.compile(r"Network is unreachable"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"Temporary failure in name resolution"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"Name or service not known"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"connect: errno"), "SANDBOX_NETWORK_DENIED"),
    (re.compile(r"Operation not permitted"), "SANDBOX_PATH_DENIED"),
    (re.compile(r"Invalid argument"), "SANDBOX_OPERATION_DENIED"),
    (re.compile(r"File too large"), "SANDBOX_WORKSPACE_LIMIT"),
]


def classify_stderr(stderr: str) -> str | None:
    for pattern, code in _STDERR_PATTERNS:
        if pattern.search(stderr):
            return code
    return None


class BwrapSandboxRunner:
    def __init__(
        self,
        bwrap_path: str | os.PathLike[str] = "/usr/bin/bwrap",
        sandbox_root: Path = Path("/opt/sandbox-root"),
        seccomp_path: Path | None = Path("/opt/sandbox-seccomp.bpf"),
    ):
        self._bwrap_path = str(bwrap_path)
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
            package_dir, input_dir, output_dir,
        )

        extra_fds: list[int] = []
        seccomp_fd = self._open_seccomp_fd()
        if seccomp_fd is not None:
            extra_fds.append(seccomp_fd)
            bwrap_argv.insert(-len(argv), "--seccomp")
            bwrap_argv.insert(-len(argv), str(seccomp_fd))

        try:
            proc = await asyncio.create_subprocess_exec(
                *bwrap_argv,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                preexec_fn=lambda: sandbox_preexec(limits),
                pass_fds=extra_fds,
            )
        except FileNotFoundError as error:
            raise SandboxError("SANDBOX_UNAVAILABLE", "bubblewrap is not installed") from error
        finally:
            if seccomp_fd is not None:
                os.close(seccomp_fd)

        self.live_processes.add(proc.pid)
        try:
            try:
                stdout_data, stdout_exceeded, stderr_data, stderr_exceeded = await self._collect_output(proc, limits)
            except asyncio.CancelledError:
                self._kill_process_group(proc)
                raise
            finally:
                try:
                    await proc.wait()
                except Exception:
                    pass
        finally:
            self.live_processes.discard(proc.pid)

        if stdout_exceeded:
            raise SandboxError("SANDBOX_STDOUT_LIMIT")
        if stderr_exceeded:
            raise SandboxError("SANDBOX_STDERR_LIMIT")

        stdout_str = stdout_data.decode("utf-8", errors="replace")
        stderr_str = stderr_data.decode("utf-8", errors="replace")

        if proc.returncode is not None and proc.returncode < 0:
            error_code = _SIGNAL_ERROR_MAP.get(-proc.returncode)
            if error_code:
                raise SandboxError(error_code)

        if proc.returncode is not None and proc.returncode > 128:
            # bubblewrap re-raises a signal-killed sandboxed child as exit
            # status 128 + signum, so a seccomp kill, RLIMIT_FSIZE or
            # RLIMIT_CPU signal surfaces as a positive exit code here.
            error_code = _SIGNAL_ERROR_MAP.get(proc.returncode - 128)
            if error_code:
                raise SandboxError(error_code)

        if proc.returncode not in (0, None):
            error_code = classify_stderr(stderr_str)
            if error_code:
                raise SandboxError(error_code)

        return SandboxResult(
            exit_code=proc.returncode or 0,
            stdout=stdout_str,
            stderr=stderr_str,
            stdout_truncated=stdout_exceeded,
            stderr_truncated=stderr_exceeded,
        )

    def _open_seccomp_fd(self) -> int | None:
        if self._seccomp_path is not None and self._seccomp_path.exists():
            return os.open(str(self._seccomp_path), os.O_RDONLY)
        return None

    def _build_bwrap_command(
        self,
        runtime_path: Path,
        script_path: Path,
        args: list[str],
        package_dir: Path,
        input_dir: Path,
        output_dir: Path,
    ) -> list[str]:
        binds = [
            "--ro-bind", str(self._sandbox_root), "/",
            "--ro-bind", str(package_dir), "/skill",
            "--ro-bind", str(input_dir), "/inputs",
            "--bind", str(output_dir), "/output",
        ]

        cmd = [
            self._bwrap_path,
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

    async def _collect_output(
        self,
        proc: asyncio.subprocess.Process,
        limits: SandboxLimits,
    ) -> tuple[bytes, bool, bytes, bool]:
        async def read_stream(stream: asyncio.StreamReader, limit: int) -> tuple[bytes, bool]:
            chunks = []
            total = 0
            while True:
                try:
                    chunk = await asyncio.wait_for(stream.read(65536), timeout=limits.wall_seconds)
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

        stdout_reader = read_stream(proc.stdout, limits.stdout_bytes) if proc.stdout is not None else None
        stderr_reader = read_stream(proc.stderr, limits.stderr_bytes) if proc.stderr is not None else None
        results = await asyncio.gather(
            *[reader for reader in (stdout_reader, stderr_reader) if reader is not None],
            return_exceptions=True,
        )
        for result in results:
            if isinstance(result, BaseException):
                self._kill_process_group(proc)
                raise result
        stdout_data, stdout_exceeded = results[0] if stdout_reader is not None else (b"", False)  # type: ignore[index]
        stderr_data, stderr_exceeded = results[1] if stderr_reader is not None else (b"", False)  # type: ignore[index]
        return stdout_data, stdout_exceeded, stderr_data, stderr_exceeded
    def _kill_process_group(self, proc: asyncio.subprocess.Process) -> None:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


def sandbox_preexec(limits: SandboxLimits) -> None:
    os.setsid()
    resource.setrlimit(resource.RLIMIT_AS, (limits.memory_bytes, limits.memory_bytes))
    resource.setrlimit(resource.RLIMIT_NPROC, (limits.pids, limits.pids))
    resource.setrlimit(resource.RLIMIT_FSIZE, (limits.workspace_bytes, limits.workspace_bytes))
    resource.setrlimit(resource.RLIMIT_CPU, (limits.wall_seconds, limits.wall_seconds))
    available = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, set(available[:limits.cpu_count]))
