#!/usr/bin/env python3
from __future__ import annotations

import argparse
import contextlib
import errno
import json
import os
import re
import select
import signal
import socket
import sys
import time
from pathlib import Path
from typing import TypeGuard

MAX_LINE_BYTES = 1024 * 1024
RUN_KEY_RE = re.compile(r"^[1-9][0-9]*-[1-9][0-9]*$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def log(message: str) -> None:
    sys.stderr.write(f"result-relay: {message}\n")
    sys.stderr.flush()


def is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_object_dict(value: object) -> TypeGuard[dict[str, object]]:
    return isinstance(value, dict)


class RelayArgs:
    def __init__(
        self,
        run_key: str | None,
        job_id: int | None,
        candidate_sha: str | None,
        spool_dir: str,
    ) -> None:
        self.run_key = run_key
        self.job_id = job_id
        self.candidate_sha = candidate_sha
        self.spool_dir = spool_dir


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def validate_result_record(
    record: object,
    expected_run_key: str | None,
    expected_job_id: int | None,
    expected_candidate_sha: str | None,
) -> dict[str, object]:
    if not is_object_dict(record):
        raise ValueError("file hasil harus objek JSON")
    data = record
    require(
        data.get("type") == "result" and data.get("schemaVersion") == 1,
        "tipe/schemaVersion hasil tidak valid",
    )
    require(is_int(data.get("schemaVersion")), "tipe/schemaVersion hasil tidak valid")
    run_key = data.get("runKey")
    require(
        isinstance(run_key, str) and bool(RUN_KEY_RE.match(run_key)),
        "runKey hasil tidak valid",
    )
    if expected_run_key is not None:
        require(run_key == expected_run_key, "runKey hasil tidak cocok dengan run aktif")
    job_id = data.get("jobId")
    require(is_int(job_id) and isinstance(job_id, int) and job_id > 0, "jobId hasil tidak valid")
    if expected_job_id is not None:
        require(job_id == expected_job_id, "jobId hasil tidak cocok")
    candidate_sha = data.get("candidateSha")
    require(
        isinstance(candidate_sha, str) and bool(SHA_RE.match(candidate_sha)),
        "candidateSha hasil tidak valid",
    )
    if expected_candidate_sha is not None:
        require(candidate_sha == expected_candidate_sha, "candidateSha hasil tidak cocok")
    result = data.get("result")
    require(result in ("success", "failure"), "nilai result tidak valid")
    return {
        "type": "result",
        "schemaVersion": 1,
        "runKey": run_key,
        "jobId": job_id,
        "candidateSha": candidate_sha,
        "result": result,
    }


def validate_result_file(
    path: Path,
    expected_run_key: str | None,
    expected_job_id: int | None,
    expected_candidate_sha: str | None,
) -> tuple[dict[str, object] | None, str | None]:
    try:
        raw = path.read_bytes()[: MAX_LINE_BYTES + 1]
    except FileNotFoundError:
        return None, None
    except OSError as exc:
        return None, f"tidak dapat membaca {path}: {exc}"
    if len(raw) > MAX_LINE_BYTES:
        return None, "file hasil terlalu besar"
    try:
        record: object = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None, "file hasil bukan JSON valid"
    try:
        canonical = validate_result_record(
            record,
            expected_run_key,
            expected_job_id,
            expected_candidate_sha,
        )
    except ValueError as exc:
        return None, str(exc)
    return canonical, None


def parse_ready_line(line: bytes) -> str | None:
    if len(line) > MAX_LINE_BYTES:
        return None
    try:
        message: object = json.loads(line.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not is_object_dict(message) or message.get("type") != "ready":
        return None
    run_key = message.get("runKey")
    if not isinstance(run_key, str) or not RUN_KEY_RE.match(run_key):
        return None
    return run_key


def handle_connection(
    conn: socket.socket,
    args: RelayArgs,
    expected_run_key: str | None,
    expected_job_id: int | None,
    expected_candidate_sha: str | None,
    stop_flag: list[bool],
) -> None:
    conn.setblocking(False)
    active_run_key = args.run_key
    sent = False
    outbuf = bytearray()
    inbuf = bytearray()
    discarding = False
    last_file_check = 0.0
    invalid_logged: set[str] = set()
    spool_dir = Path(args.spool_dir)

    while not stop_flag[0]:
        writable = [conn] if outbuf else []
        try:
            readable, writable, _ = select.select([conn], writable, [], 0.2)
        except InterruptedError:
            continue
        except OSError as exc:
            if exc.errno == errno.EBADF:
                break
            raise
        if conn in readable:
            data: bytes | None = None
            try:
                data = conn.recv(65536)
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                    log(f"error socket guest: {exc}")
                    break
            if data is not None:
                if data == b"":
                    break
                inbuf.extend(data)
                while True:
                    newline = inbuf.find(b"\n")
                    if newline < 0:
                        if len(inbuf) > MAX_LINE_BYTES:
                            inbuf.clear()
                            discarding = True
                        break
                    line = bytes(inbuf[:newline])
                    del inbuf[: newline + 1]
                    if discarding:
                        discarding = False
                        continue
                    if len(line) > MAX_LINE_BYTES:
                        continue
                    line = line.rstrip(b"\r")
                    if not line:
                        continue
                    ready_key = parse_ready_line(line)
                    if ready_key is not None:
                        if args.run_key is not None and ready_key != args.run_key:
                            log("ready runKey tidak cocok dengan argumen; diabaikan")
                            continue
                        if active_run_key != ready_key:
                            active_run_key = ready_key
                            log(f"guest ready untuk runKey={ready_key}")
                        if not sent:
                            log(f"ready diterima untuk runKey={ready_key}")

        now = time.monotonic()
        if not sent and active_run_key is not None and now - last_file_check >= 0.2:
            last_file_check = now
            result_path = spool_dir / f"{active_run_key}.json"
            record, error = validate_result_file(
                result_path,
                active_run_key,
                expected_job_id,
                expected_candidate_sha,
            )
            if record is not None:
                line = json.dumps(record, separators=(",", ":")).encode("utf-8") + b"\n"
                outbuf.extend(line)
                sent = True
                log(
                    f"mengirim hasil untuk runKey={active_run_key} "
                    f"jobId={record['jobId']} result={record['result']}"
                )
            elif error is not None and error not in invalid_logged and result_path.exists():
                invalid_logged.add(error)
                log(f"file hasil diabaikan: {error}")

        if conn in writable and outbuf:
            try:
                written = conn.send(outbuf)
                if written <= 0:
                    break
                del outbuf[:written]
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                    log(f"gagal mengirim hasil ke guest: {exc}")
                    break


def main() -> int:
    parser = argparse.ArgumentParser(description="Gemastik ephemeral result relay")
    parser.add_argument("--socket-path", default="/run/gemastik-ephemeral/result.sock")
    parser.add_argument("--spool-dir", default="/var/lib/gemastik-ephemeral/results")
    parser.add_argument("--run-key", default=None)
    parser.add_argument("--job-id", type=int, default=None)
    parser.add_argument("--candidate-sha", default=None)
    args = parser.parse_args()

    if not args.socket_path.startswith("/") or len(args.socket_path) > 100:
        log("path socket tidak valid")
        return 2
    run_key: str | None = args.run_key if isinstance(args.run_key, str) else None
    job_id: int | None = args.job_id if isinstance(args.job_id, int) else None
    candidate_sha: str | None = args.candidate_sha if isinstance(args.candidate_sha, str) else None
    spool_dir = args.spool_dir if isinstance(args.spool_dir, str) else ""
    socket_display = args.socket_path if isinstance(args.socket_path, str) else ""
    if run_key is not None and not RUN_KEY_RE.match(run_key):
        log("--run-key tidak valid")
        return 2
    if candidate_sha is not None and not SHA_RE.match(candidate_sha):
        log("--candidate-sha tidak valid")
        return 2
    relay_args = RelayArgs(
        run_key=run_key,
        job_id=job_id,
        candidate_sha=candidate_sha,
        spool_dir=spool_dir,
    )

    Path(spool_dir).mkdir(mode=0o700, parents=True, exist_ok=True)
    socket_path = Path(socket_display)
    runtime_dir = socket_path.parent
    runtime_dir.mkdir(mode=0o750, parents=True, exist_ok=True)
    socket_path.unlink(missing_ok=True)

    stop_flag = [False]

    def handle_signal(_signum: int, _frame: object) -> None:
        stop_flag[0] = True

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        server.bind(socket_display)
        os.chmod(socket_display, 0o600)
        server.listen(8)
    except OSError as exc:
        log(f"gagal listen {socket_display}: {exc}")
        server.close()
        return 1

    log(f"listening di {socket_display}, spool={spool_dir}")
    try:
        while not stop_flag[0]:
            try:
                readable, _, _ = select.select([server], [], [], 0.5)
            except InterruptedError:
                continue
            if not readable:
                continue
            try:
                conn, _ = server.accept()
            except OSError as exc:
                if exc.errno in (errno.EINTR, errno.EAGAIN):
                    continue
                raise
            try:
                handle_connection(
                    conn,
                    relay_args,
                    run_key,
                    job_id,
                    candidate_sha,
                    stop_flag,
                )
            finally:
                with contextlib.suppress(OSError):
                    conn.close()
    finally:
        with contextlib.suppress(OSError):
            server.close()
        with contextlib.suppress(OSError):
            socket_path.unlink()
        with contextlib.suppress(OSError):
            runtime_dir.rmdir()
        log("relay berhenti")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
