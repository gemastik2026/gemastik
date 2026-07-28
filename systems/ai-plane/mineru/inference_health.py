from __future__ import annotations

import os
import urllib.request
from pathlib import Path

READINESS_MARKER = Path("/tmp/ai-inference-ready")
PID_FILES = (
    Path("/tmp/mineru-vlm.pid"),
    Path("/tmp/bge-reranker.pid"),
)
HEALTH_ENDPOINTS = (
    "http://127.0.0.1:30000/health",
    "http://127.0.0.1:8001/health",
)


def _pid_is_alive(pid_file: Path) -> bool:
    try:
        pid = int(pid_file.read_text().strip())
        if pid <= 0:
            return False
        os.kill(pid, 0)
    except (FileNotFoundError, PermissionError, ProcessLookupError, ValueError):
        return False
    return True


def healthy() -> bool:
    if not READINESS_MARKER.is_file():
        return False
    if not all(_pid_is_alive(pid_file) for pid_file in PID_FILES):
        return False
    for endpoint in HEALTH_ENDPOINTS:
        try:
            with urllib.request.urlopen(endpoint, timeout=2) as response:
                if response.status != 200:
                    return False
        except Exception:
            return False
    return True


def main() -> int:
    return 0 if healthy() else 1


if __name__ == "__main__":
    raise SystemExit(main())
