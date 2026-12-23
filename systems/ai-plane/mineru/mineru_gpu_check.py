from __future__ import annotations

import importlib
import os
import shutil
import signal
import subprocess
import sys
from pathlib import Path

PROBE_TIMEOUT_SECONDS = 120.0
WRAPPER_COMMAND = "mineru-api"


class CheckFailure(RuntimeError):
    def __init__(self, code: str, reason: str) -> None:
        super().__init__(reason)
        self.code = code
        self.reason = reason


def _safe_text(value: object, limit: int = 500) -> str:
    text = str(value).replace("\r", " ").replace("\n", " ")
    return "".join(ch for ch in text if ch.isprintable() or ch == " ")[:limit]


def probe() -> str:
    try:
        torch = importlib.import_module("torch")
        get_config = importlib.import_module("mineru.config").get_config
        verify_model_repo = importlib.import_module("mineru.model.download").verify_model_repo
        small_model_repo = importlib.import_module("mineru.model.registry").small_model_repo
        resolve_small_model_backend = importlib.import_module(
            "mineru.model.runtime.device"
        ).resolve_small_model_backend
        resolve_runtime_device = importlib.import_module(
            "mineru.model.runtime.device_state"
        ).resolve_runtime_device
    except Exception as error:
        raise CheckFailure("IMPORT_FAILED", type(error).__name__) from error

    try:
        config = get_config()
        if config.model.small_backend != "torch":
            raise CheckFailure("BACKEND_CONFIG", f"small_backend={config.model.small_backend}")
        backend = resolve_small_model_backend()
        if backend != "torch":
            raise CheckFailure("BACKEND_RESOLVED", f"backend={backend}")
        runtime = resolve_runtime_device()
        if runtime.backend != "torch" or runtime.device != "gpu":
            raise CheckFailure(
                "DEVICE_RESOLVED", f"backend={runtime.backend} device={runtime.device}"
            )
        if not runtime.model_device.startswith("cuda"):
            raise CheckFailure("DEVICE_RESOLVED", f"model_device={runtime.model_device}")
        if not torch.cuda.is_available():
            raise CheckFailure("CUDA_UNAVAILABLE", "torch.cuda.is_available() is false")
        count = torch.cuda.device_count()
        if count != 1:
            raise CheckFailure("CUDA_DEVICE_COUNT", f"visible_devices={count}")
        repository = small_model_repo("torch")
        local_dir = repository.local_dir()
        if not local_dir.is_dir():
            raise CheckFailure("MODEL_DIR_MISSING", str(local_dir))
        missing: list[str] = []
        for model_path in repository.required_paths():
            relative = model_path.relative_path
            candidate = local_dir / relative
            if candidate.is_dir():
                if not any(candidate.rglob("*")):
                    missing.append(relative)
            elif not candidate.is_file() or candidate.stat().st_size <= 0:
                missing.append(relative)
        if missing:
            raise CheckFailure("MODEL_FILES_MISSING", ",".join(missing[:4]))
        readiness = verify_model_repo(repository)
        if not readiness.ready:
            raise CheckFailure("MODEL_FILES_MISSING", ",".join(readiness.missing_paths[:4]))
        for required in (
            "Layout/PP-DocLayoutV2/config.json",
            "Layout/PP-DocLayoutV2/preprocessor_config.json",
        ):
            candidate = local_dir / required
            if not candidate.is_file() or candidate.stat().st_size <= 0:
                raise CheckFailure("MODEL_FILES_MISSING", required)
        device = torch.device(runtime.model_device)
        with torch.inference_mode():
            left = torch.ones((4, 4), device=device)
            right = torch.eye(4, device=device)
            result = (left @ right).sum().item()
        torch.cuda.synchronize(device)
        if abs(result - 16.0) > 1e-3:
            raise CheckFailure("CUDA_COMPUTE_FAILED", f"result={result}")
        properties = torch.cuda.get_device_properties(0)
        uuid = getattr(properties, "uuid", "unknown")
        name = getattr(properties, "name", "cuda")
        return (
            f"MINERU_GPU_CHECK_OK backend=torch device={runtime.model_device} "
            f"gpu_uuid={_safe_text(uuid)} gpu_name={_safe_text(name)} "
            f"torch={_safe_text(torch.__version__)}"
        )
    except CheckFailure:
        raise
    except Exception as error:
        raise CheckFailure("CHECK_ERROR", f"{type(error).__name__}: {_safe_text(error)}") from error


def run_probe_only() -> int:
    try:
        print(probe(), flush=True)
        return 0
    except CheckFailure as error:
        print(
            f"MINERU_GPU_CHECK_FAILED code={error.code} reason={_safe_text(error.reason)}",
            flush=True,
            file=sys.stderr,
        )
        return 1


def _validated_argv(argv: list[str]) -> list[str]:
    if not argv:
        raise ValueError("missing argv")
    validated: list[str] = []
    for value in argv:
        if not isinstance(value, str) or not value or "\x00" in value:
            raise ValueError("invalid argv")
        validated.append(value)
    return validated


def _spawn(executable: str, argv: list[str]) -> subprocess.Popen[bytes]:
    if (
        not isinstance(executable, str)
        or not executable
        or "\x00" in executable
        or not Path(executable).is_absolute()
    ):
        raise ValueError("invalid executable")
    validated = _validated_argv(argv)
    return subprocess.Popen(
        args=validated,
        executable=executable,
        shell=False,
        env=dict(os.environ),
    )


def _signal_process(pid: int, signum: int) -> None:
    if pid <= 0:
        return
    try:
        os.kill(pid, signum)
    except (OSError, ValueError):
        return


def _kill_process(process: subprocess.Popen[bytes]) -> None:
    try:
        process.kill()
    except OSError:
        return
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        return


def _wrapper_configuration(command: list[str]) -> tuple[int, float]:
    if not command:
        print("MINERU_GPU_CHECK_FAILED code=NO_COMMAND reason=missing command", file=sys.stderr)
        return 64, 0.0
    try:
        validated = _validated_argv(command)
    except ValueError:
        print("MINERU_GPU_CHECK_FAILED code=INVALID_COMMAND reason=bad argv", file=sys.stderr)
        return 64, 0.0
    if validated[0] != WRAPPER_COMMAND:
        print(
            "MINERU_GPU_CHECK_FAILED code=INVALID_COMMAND reason=command not allowed",
            file=sys.stderr,
        )
        return 64, 0.0
    timeout_value = os.environ.get("MINERU_GPU_CHECK_TIMEOUT_SECONDS", "")
    try:
        timeout = float(timeout_value) if timeout_value else PROBE_TIMEOUT_SECONDS
        if not 1.0 <= timeout <= 600.0:
            raise ValueError
    except ValueError:
        print("MINERU_GPU_CHECK_FAILED code=INVALID_TIMEOUT reason=bad timeout", file=sys.stderr)
        return 64, 0.0
    return 0, timeout


def _run_probe_child(
    probe_script: str,
    timeout: float,
    forwarded: dict[str, int],
) -> int:
    try:
        process = _spawn(sys.executable, [sys.executable, probe_script, "--probe"])
    except (OSError, ValueError):
        print(
            "MINERU_GPU_CHECK_FAILED code=EXEC_FAILED reason=probe spawn failed",
            file=sys.stderr,
        )
        return 127
    forwarded["pid"] = process.pid
    try:
        probe_code = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_process(process)
        print(
            f"MINERU_GPU_CHECK_FAILED code=STARTUP_TIMEOUT limit_seconds={int(timeout)}",
            file=sys.stderr,
        )
        return 124
    if forwarded["signal"]:
        return 128 + forwarded["signal"]
    if probe_code != 0:
        return probe_code or 1
    return 0


def _forwarded_signals() -> tuple[int, ...]:
    signals: list[int] = []
    for name in ("SIGTERM", "SIGINT", "SIGHUP"):
        value = getattr(signal, name, None)
        if isinstance(value, int):
            signals.append(value)
    return tuple(signals)


def run_wrapper(command: list[str]) -> int:
    configuration_error, timeout = _wrapper_configuration(command)
    if configuration_error:
        return configuration_error
    forwarded = {"signal": 0, "pid": 0}

    def forward(signum: int, _frame: object) -> None:
        forwarded["signal"] = signum
        _signal_process(forwarded["pid"], signum)

    previous_handlers = {signum: signal.getsignal(signum) for signum in _forwarded_signals()}
    for signum in previous_handlers:
        signal.signal(signum, forward)
    try:
        probe_script = str(Path(__file__).resolve())
        probe_result = _run_probe_child(probe_script, timeout, forwarded)
        if probe_result:
            return probe_result
        executable = shutil.which(WRAPPER_COMMAND)
        if executable is None:
            print("MINERU_GPU_CHECK_FAILED code=EXEC_FAILED reason=not_found", file=sys.stderr)
            return 127
        try:
            server = _spawn(executable, [executable, *command[1:]])
        except (OSError, ValueError):
            print("MINERU_GPU_CHECK_FAILED code=EXEC_FAILED reason=spawn failed", file=sys.stderr)
            return 127
        forwarded["pid"] = server.pid
        code = server.wait()
        if forwarded["signal"] and code <= 0:
            return 128 + forwarded["signal"]
        return code
    finally:
        for signum, previous in previous_handlers.items():
            signal.signal(signum, previous)


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] in ("--probe", "--verify"):
        return run_probe_only()
    args = argv[1:]
    command = args if args and args[0] == "mineru-api" else ["mineru-api", *args]
    return run_wrapper(command)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
