#!/usr/bin/env python3
from __future__ import annotations

import errno
import os
import select
import sys
import time

JIT_PORT = "/dev/virtio-ports/gemastik-jit"
MAX_LINE_BYTES = 1024 * 1024
ACK_LINE = b"ACK\n"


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


def open_port(deadline: float) -> int:
    while time.monotonic() < deadline:
        try:
            return os.open(JIT_PORT, os.O_RDWR | os.O_NOCTTY | os.O_CLOEXEC)
        except OSError:
            select.select([], [], [], 0.2)
    return -1


def read_line(fd: int, deadline: float) -> bytes | None:
    os.set_blocking(fd, False)
    buffer = bytearray()
    error: str | None = None
    while time.monotonic() < deadline:
        remaining = deadline - time.monotonic()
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
            error = "gagal membaca port"
            break
        if not chunk:
            error = "port ditutup host"
            break
        buffer.extend(chunk)
        newline = buffer.find(b"\n")
        if newline >= 0:
            line = bytes(buffer[:newline])
            if len(line) > MAX_LINE_BYTES:
                error = "baris terlalu besar"
                break
            if not write_all(fd, ACK_LINE, 10.0):
                error = "gagal mengirim ACK"
                break
            return line
        if len(buffer) > MAX_LINE_BYTES:
            error = "baris terlalu besar"
            break
    if error is None:
        error = "timeout"
    sys.stderr.write(f"read-jit-line: {error}\n")
    return None


def main() -> int:
    timeout = 300.0
    if len(sys.argv) > 1:
        try:
            timeout = float(sys.argv[1])
        except ValueError:
            timeout = 300.0
    deadline = time.monotonic() + timeout
    fd = open_port(deadline)
    if fd < 0:
        sys.stderr.write("read-jit-line: port tidak tersedia\n")
        return 1
    try:
        line = read_line(fd, deadline)
        if line is None:
            return 1
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()
        return 0
    finally:
        try:
            os.close(fd)
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
