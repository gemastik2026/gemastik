#!/usr/bin/env python3
from __future__ import annotations

import errno
import json
import os
import re
import select
import sys
import termios
import time
import tty
from typing import NoReturn, TypeGuard

RESULT_PORT = "/dev/virtio-ports/gemastik-result"
MAX_REQUEST_BYTES = 1024 * 1024
MAX_LINE_BYTES = 1024 * 1024
TIMEOUT_SECONDS = 172 * 60

REPOSITORY_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
RUN_KEY_RE = re.compile(r"^[1-9][0-9]*-[1-9][0-9]*$")
RUNNER_LABEL_RE = re.compile(r"^[A-Za-z0-9_.-]{1,100}$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
CORRELATION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


def log(message: str) -> None:
    sys.stderr.write(f"wait-for-status: {message}\n")
    sys.stderr.flush()


def fail_config(message: str) -> NoReturn:
    log(message)
    raise SystemExit(2)


def is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_object_dict(value: object) -> TypeGuard[dict[str, object]]:
    return isinstance(value, dict)


def require_positive_int(record: dict[str, object], key: str) -> int:
    value = record.get(key)
    if not is_int(value) or not isinstance(value, int) or value <= 0:
        fail_config(f"field {key} wajib bilangan bulat positif")
    return value


def validate_optional_fields(record: dict[str, object]) -> None:
    if "repositoryId" in record:
        require_positive_int(record, "repositoryId")
    if "runnerId" in record:
        require_positive_int(record, "runnerId")
    if "runnerLabel" in record:
        label = record.get("runnerLabel")
        if not isinstance(label, str) or not RUNNER_LABEL_RE.match(label):
            fail_config("runnerLabel tidak valid")
    if "expectedMainSha" in record:
        sha = record.get("expectedMainSha")
        if not isinstance(sha, str) or not SHA_RE.match(sha):
            fail_config("expectedMainSha tidak valid")
    if "correlationId" in record:
        correlation = record.get("correlationId")
        if not isinstance(correlation, str) or not CORRELATION_ID_RE.match(correlation):
            fail_config("correlationId tidak valid")
    if "mode" in record and record.get("mode") not in ("warm", "cold"):
        fail_config("mode tidak valid")
    if "promotionEnabled" in record and not isinstance(record.get("promotionEnabled"), bool):
        fail_config("promotionEnabled tidak valid")


def validate_request(raw: bytes) -> dict[str, object]:
    if len(raw) > MAX_REQUEST_BYTES:
        fail_config("request terlalu besar")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        fail_config("request bukan UTF-8 valid")
    if not text.strip():
        fail_config("request kosong")
    try:
        parsed: object = json.loads(text)
    except json.JSONDecodeError:
        fail_config("request JSON tidak valid")
    if not is_object_dict(parsed):
        fail_config("request harus berupa objek JSON")
    record = parsed

    if record.get("schemaVersion") != 1 or not is_int(record.get("schemaVersion")):
        fail_config("schemaVersion wajib 1")
    if record.get("action") != "wait-for-status":
        fail_config("action wajib wait-for-status")

    repository = record.get("repository")
    if not isinstance(repository, str) or not REPOSITORY_RE.match(repository):
        fail_config("repository tidak valid")

    run_id = require_positive_int(record, "runId")
    run_attempt = require_positive_int(record, "runAttempt")
    run_key = record.get("runKey")
    if not isinstance(run_key, str) or not RUN_KEY_RE.match(run_key):
        fail_config("runKey tidak valid")
    if run_key != f"{run_id}-{run_attempt}":
        fail_config("runKey tidak cocok dengan runId/runAttempt")
    job_id = require_positive_int(record, "jobId")

    candidate_sha = record.get("candidateSha")
    if not isinstance(candidate_sha, str) or not SHA_RE.match(candidate_sha):
        fail_config("candidateSha tidak valid")

    validate_optional_fields(record)

    return {
        "runKey": run_key,
        "jobId": job_id,
        "candidateSha": candidate_sha,
    }


def configure_raw(fd: int) -> None:
    if os.isatty(fd):
        try:
            tty.setraw(fd, termios.TCSANOW)
        except (termios.error, OSError):
            return


def write_all(fd: int, data: bytes, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    view = memoryview(data)
    while view:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        try:
            _, writable, _ = select.select([], [fd], [], remaining)
        except InterruptedError:
            continue
        if not writable:
            return False
        try:
            written = os.write(fd, view)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                continue
            return False
        if written <= 0:
            return False
        view = view[written:]
    return True


def parse_result_line(line: bytes, expected: dict[str, object]) -> int | None:
    try:
        message: object = json.loads(line.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(message, dict):
        return None
    schema_version = message.get("schemaVersion")
    valid = (
        message.get("type") == "result"
        and is_int(schema_version)
        and schema_version == 1
        and message.get("runKey") == expected["runKey"]
        and message.get("candidateSha") == expected["candidateSha"]
    )
    if not valid:
        return None
    job_id = message.get("jobId")
    if not is_int(job_id) or job_id != expected["jobId"]:
        return None
    result = message.get("result")
    if result not in ("success", "failure"):
        return None
    log(f"hasil {result} diterima")
    return 0 if result == "success" else 1


def wait_for_result(fd: int, expected: dict[str, object]) -> int:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    buffer = bytearray()
    discarding = False

    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            log("timeout menunggu hasil")
            return 1
        try:
            readable, _, _ = select.select([fd], [], [], min(remaining, 1.0))
        except InterruptedError:
            continue
        if not readable:
            continue
        try:
            chunk = os.read(fd, 4096)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                continue
            log("gagal membaca port hasil")
            return 1
        if not chunk:
            log("port hasil ditutup sebelum hasil diterima")
            return 1
        buffer.extend(chunk)

        while True:
            newline = buffer.find(b"\n")
            if newline < 0:
                if len(buffer) > MAX_LINE_BYTES:
                    buffer.clear()
                    discarding = True
                break
            line = bytes(buffer[:newline])
            del buffer[: newline + 1]
            if discarding:
                discarding = False
                continue
            if len(line) > MAX_LINE_BYTES:
                continue
            line = line.rstrip(b"\r")
            if not line:
                continue
            outcome = parse_result_line(line, expected)
            if outcome is not None:
                return outcome


def open_result_port(timeout_seconds: float = 15.0) -> int:
    deadline = time.monotonic() + timeout_seconds
    last_errno: int | None = None
    while True:
        try:
            return os.open(RESULT_PORT, os.O_RDWR | os.O_NOCTTY | os.O_CLOEXEC)
        except OSError as exc:
            last_errno = exc.errno
            if time.monotonic() >= deadline:
                break
            select.select([], [], [], 0.2)
    log(f"port hasil tidak tersedia (errno={last_errno})")
    return -1


def main() -> int:
    raw = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
    expected = validate_request(raw)

    fd = open_result_port()
    if fd < 0:
        return 1
    try:
        configure_raw(fd)
        os.set_blocking(fd, False)
        ready = (
            json.dumps(
                {"type": "ready", "runKey": expected["runKey"]},
                separators=(",", ":"),
            ).encode("utf-8")
            + b"\n"
        )
        if not write_all(fd, ready, 10.0):
            log("gagal mengirim pesan ready")
            return 1
        return wait_for_result(fd, expected)
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
