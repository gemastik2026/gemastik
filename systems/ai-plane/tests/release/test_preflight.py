from __future__ import annotations

import json
import tempfile
from pathlib import Path

from release.preflight import build_report, check_compose_ports, evaluate_headroom

ROOT = Path(__file__).resolve().parent.parent.parent


def test_preflight_rejects_insufficient_headroom() -> None:
    result = evaluate_headroom(free_bytes=50, required_bytes=100)
    assert result == "DISK_HEADROOM_INSUFFICIENT"


def test_preflight_accepts_sufficient_headroom() -> None:
    result = evaluate_headroom(free_bytes=200, required_bytes=100)
    assert result is None


def test_preflight_never_returns_ollama_mutation_actions() -> None:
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


def test_preflight_checks_all_have_status() -> None:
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


def test_preflight_compose_ports_check_expected() -> None:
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


def test_preflight_accepts_adapter_port_override_placeholder(tmp_path: Path) -> None:
    compose = tmp_path / "compose.yml"
    compose.write_text(
        'services:\n  lightrag-adapter:\n    ports: ["127.0.0.1:${AI_PLANE_ADAPTER_PORT:-9621}:9621"]\n'
    )
    record = check_compose_ports(compose)
    assert record["status"] == "PASS"
    assert record["code"] == "COMPOSE_PORTS"

    compose.write_text('services:\n  lightrag-adapter:\n    ports: ["127.0.0.1:59621:9621"]\n')
    record = check_compose_ports(compose)
    assert record["status"] == "FAIL"
    assert record["code"] == "UNEXPECTED_PUBLISHED_PORT"
