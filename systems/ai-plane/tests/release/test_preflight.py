from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT / "release"))

from preflight import build_report, evaluate_headroom  # noqa: E402


def test_preflight_rejects_insufficient_headroom():
    result = evaluate_headroom(free_bytes=50, required_bytes=100)
    assert result == "DISK_HEADROOM_INSUFFICIENT"


def test_preflight_accepts_sufficient_headroom():
    result = evaluate_headroom(free_bytes=200, required_bytes=100)
    assert result is None


def test_preflight_never_returns_ollama_mutation_actions():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        report = build_report(
            ai_plane_home=home,
            slot="test",
            compose_file=ROOT / "compose.yml",
            ollama_url="http://127.0.0.1:11434",
            rerank_url="http://127.0.0.1:8001/v1/rerank",
        )
    serialized = json.dumps(report)
    for forbidden in ("ollama pull", "ollama rm", "systemctl", "/api/pull", "/api/delete"):
        assert forbidden not in serialized


def test_preflight_checks_all_have_status():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        report = build_report(
            ai_plane_home=home,
            slot="test",
            compose_file=ROOT / "compose.yml",
            ollama_url="http://127.0.0.1:11434",
            rerank_url="http://127.0.0.1:8001/v1/rerank",
        )
    assert len(report["checks"]) > 0
    for check in report["checks"]:
        assert "status" in check
        assert check["status"] in ("PASS", "FAIL")


def test_preflight_compose_ports_check_expected():
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        report = build_report(
            ai_plane_home=home,
            slot="test",
            compose_file=ROOT / "compose.yml",
            ollama_url="http://127.0.0.1:11434",
            rerank_url="http://127.0.0.1:8001/v1/rerank",
        )
    compose_check = next(c for c in report["checks"] if c["code"] == "COMPOSE_PORTS")
    assert compose_check["status"] == "PASS"
