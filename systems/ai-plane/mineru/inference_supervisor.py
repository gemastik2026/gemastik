from __future__ import annotations

import ipaddress
import json
import math
import os
import shutil
import signal
import tempfile
import threading
import time
from collections.abc import Mapping, Sequence
from contextlib import suppress
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from pathlib import Path
from urllib.parse import urlsplit

READINESS_MARKER = Path(tempfile.gettempdir()) / "ai-inference-ready"
PID_FILES = (Path(tempfile.gettempdir()) / "bge-reranker.pid",)
HEALTH_ENDPOINTS = ("http://127.0.0.1:8001/health",)
BIND_HOST = str(ipaddress.IPv4Address(0))
LOCKED_SETTINGS = {
    "RERANKER_MODEL_PATH": "/models/bge-reranker-v2-m3",
    "RERANKER_SERVED_MODEL": "BAAI/bge-reranker-v2-m3",
}


def _http_request(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    timeout: float = 5,
) -> tuple[int, bytes]:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
        raise ValueError("invalid URL")
    connection_type = HTTPSConnection if parsed.scheme == "https" else HTTPConnection
    connection = connection_type(parsed.hostname, parsed.port, timeout=timeout)
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    try:
        connection.request(method, path, body=data, headers=dict(headers or {}))
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def child_commands(env: Mapping[str, str]) -> tuple[list[str], ...]:
    for name, expected in LOCKED_SETTINGS.items():
        actual = env.get(name, expected)
        if actual != expected:
            raise ValueError(f"{name} must be {expected!r}")

    reranker = [
        "vllm",
        "serve",
        LOCKED_SETTINGS["RERANKER_MODEL_PATH"],
        "--served-model-name",
        LOCKED_SETTINGS["RERANKER_SERVED_MODEL"],
        "--runner",
        "pooling",
        "--convert",
        "classify",
        "--host",
        BIND_HOST,
        "--port",
        "8001",
        "--gpu-memory-utilization",
        "0.20",
        "--no-enable-log-requests",
    ]
    return (reranker,)


def _atomic_write(path: Path, value: str) -> None:
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_text(value)
    os.replace(temporary, path)


def _remove_runtime_files() -> None:
    READINESS_MARKER.unlink(missing_ok=True)
    for pid_file in PID_FILES:
        pid_file.unlink(missing_ok=True)


def json_request(
    url: str,
    payload: dict[str, object] | None = None,
    timeout: float = 5,
) -> dict[str, object]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"content-type": "application/json"} if data is not None else {}
    status, raw = _http_request(
        url,
        method="POST" if data is not None else "GET",
        data=data,
        headers=headers,
        timeout=timeout,
    )
    if status != 200:
        raise RuntimeError("INFERENCE_WARMUP_FAILED")
    decoded = json.loads(raw)
    if not isinstance(decoded, dict):
        raise RuntimeError("INFERENCE_WARMUP_FAILED")
    return {key: value for key, value in decoded.items() if isinstance(key, str)}


def wait_for_health(timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        healthy = True
        for endpoint in HEALTH_ENDPOINTS:
            try:
                status, _ = _http_request(endpoint, timeout=2)
                healthy = healthy and status == 200
            except (OSError, ValueError, HTTPException):
                healthy = False
        if healthy:
            return
        threading.Event().wait(1)
    raise RuntimeError("INFERENCE_STARTUP_TIMEOUT")


def valid_rerank_response(payload: object) -> bool:
    if not isinstance(payload, dict):
        return False
    results = payload.get("results")
    if not isinstance(results, list) or len(results) != 2:
        return False
    scores: dict[int, float] = {}
    for result in results:
        if not isinstance(result, dict):
            return False
        index = result.get("index")
        score = result.get("relevance_score")
        if type(index) is not int or index not in (0, 1):
            return False
        if type(score) not in (int, float) or not math.isfinite(score):
            return False
        scores[index] = float(score)
    return set(scores) == {0, 1} and scores[0] > scores[1]


def warm_up(timeout: float) -> None:
    wait_for_health(timeout)
    rerank = json_request(
        "http://127.0.0.1:8001/v1/rerank",
        {
            "model": LOCKED_SETTINGS["RERANKER_SERVED_MODEL"],
            "query": "izin usaha",
            "documents": ["syarat izin usaha", "jadwal olahraga"],
        },
        timeout=timeout,
    )
    if not valid_rerank_response(rerank):
        raise RuntimeError("RERANKER_WARMUP_FAILED")
    _atomic_write(READINESS_MARKER, "ready\n")


class ChildProcess:
    def __init__(self, pid: int) -> None:
        self.pid = pid
        self._returncode: int | None = None

    def _signal_group(self, signum: int) -> None:
        with suppress(ProcessLookupError):
            os.killpg(self.pid, signum)

    def poll(self) -> int | None:
        if self._returncode is not None:
            return self._returncode
        try:
            pid, status = os.waitpid(self.pid, os.WNOHANG)
        except ChildProcessError:
            self._returncode = -1
            return self._returncode
        if pid == 0:
            return None
        self._returncode = os.waitstatus_to_exitcode(status)
        return self._returncode

    def terminate(self) -> None:
        self._signal_group(signal.SIGTERM)

    def kill(self) -> None:
        self._signal_group(signal.SIGKILL)

    def wait(self, timeout: float | None = None) -> int:
        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            code = self.poll()
            if code is not None:
                return code
            if deadline is not None and time.monotonic() >= deadline:
                raise TimeoutError
            threading.Event().wait(0.05)


posix_spawn = os.posix_spawnp


def spawn_process(command: list[str]) -> ChildProcess:
    executable = shutil.which(command[0])
    if executable is None:
        raise FileNotFoundError(command[0])
    pid = posix_spawn(
        executable,
        [executable, *command[1:]],
        dict(os.environ),
        setsid=True,
    )
    return ChildProcess(pid)


def _terminate_children(processes: Sequence[ChildProcess]) -> None:
    running = [process for process in processes if process.poll() is None]
    for process in running:
        with suppress(ProcessLookupError):
            process.terminate()
    for process in running:
        try:
            process.wait(timeout=10)
        except TimeoutError:
            with suppress(ProcessLookupError):
                process.kill()
            with suppress(TimeoutError):
                process.wait(timeout=10)


def supervise(commands: Sequence[Sequence[str]]) -> int:
    if len(commands) != len(PID_FILES):
        raise ValueError(f"exactly {len(PID_FILES)} inference child command is required")
    _remove_runtime_files()
    processes: list[ChildProcess] = []
    try:
        processes.extend(spawn_process(list(command)) for command in commands)
    except OSError:
        _terminate_children(processes)
        _remove_runtime_files()
        return 1
    for pid_file, process in zip(PID_FILES, processes, strict=True):
        _atomic_write(pid_file, f"{process.pid}\n")

    stop_signal = 0
    warmup_error: list[BaseException] = []
    warmup_started = False

    def handle_signal(signum: int, _frame: object) -> None:
        nonlocal stop_signal
        stop_signal = signum
        for process in processes:
            if process.poll() is None:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signum)

    def readiness_worker() -> None:
        try:
            warm_up(float(os.getenv("AI_INFERENCE_STARTUP_TIMEOUT_SECONDS", "600")))
        except (Exception, KeyboardInterrupt, SystemExit, GeneratorExit) as error:
            warmup_error.append(error)

    previous_handlers = {
        signum: signal.signal(signum, handle_signal) for signum in (signal.SIGTERM, signal.SIGINT)
    }
    try:
        while True:
            if stop_signal:
                return 128 + stop_signal
            exit_codes = [process.poll() for process in processes]
            completed = next((code for code in exit_codes if code is not None), None)
            if completed is not None:
                return completed if completed != 0 else 1
            if warmup_error:
                return 1
            if not warmup_started:
                warmup_started = True
                threading.Thread(
                    target=readiness_worker,
                    name="inference-readiness",
                    daemon=True,
                ).start()
            threading.Event().wait(0.1)
    finally:
        READINESS_MARKER.unlink(missing_ok=True)
        _terminate_children(processes)
        for pid_file in PID_FILES:
            pid_file.unlink(missing_ok=True)
        for signum, previous in previous_handlers.items():
            signal.signal(signum, previous)


def main() -> int:
    return supervise(child_commands(os.environ))


if __name__ == "__main__":
    raise SystemExit(main())
