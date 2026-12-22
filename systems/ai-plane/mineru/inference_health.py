from __future__ import annotations

import os
import tempfile
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from pathlib import Path
from urllib.parse import urlsplit

READINESS_MARKER = Path(tempfile.gettempdir()) / "ai-inference-ready"
PID_FILES = (Path(tempfile.gettempdir()) / "bge-reranker.pid",)
HEALTH_ENDPOINTS = ("http://127.0.0.1:8001/health",)


def _pid_is_alive(pid_file: Path) -> bool:
    try:
        pid = int(pid_file.read_text().strip())
        if pid <= 0:
            return False
        os.kill(pid, 0)
    except (FileNotFoundError, PermissionError, ProcessLookupError, ValueError):
        return False
    return True


def _http_status(url: str, timeout: float = 2) -> int:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
        raise ValueError("invalid URL")
    connection_type = HTTPSConnection if parsed.scheme == "https" else HTTPConnection
    connection = connection_type(parsed.hostname, parsed.port, timeout=timeout)
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        response.read()
        return response.status
    finally:
        connection.close()


def healthy() -> bool:
    if not READINESS_MARKER.is_file():
        return False
    if not all(_pid_is_alive(pid_file) for pid_file in PID_FILES):
        return False
    for endpoint in HEALTH_ENDPOINTS:
        try:
            if _http_status(endpoint, timeout=2) != 200:
                return False
        except (OSError, ValueError, HTTPException):
            return False
    return True


def main() -> int:
    return 0 if healthy() else 1


if __name__ == "__main__":
    raise SystemExit(main())
