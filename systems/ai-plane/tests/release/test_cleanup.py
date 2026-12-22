import json
import subprocess
from pathlib import Path

import pytest

from release.cleanup import CleanupRefused, apply_inventory, inventory

ACTIVE_SHA = "a" * 40


@pytest.fixture(autouse=True)
def isolated_docker_inventory(monkeypatch: pytest.MonkeyPatch) -> None:
    def list_inventory(args: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        assert args[0] == "docker"
        assert args[1] in ("ps", "images")
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr("release.cleanup._run", list_inventory)


def test_inventory_excludes_unrelated_and_ollama_artifacts(tmp_path: Path) -> None:
    report = inventory(root=tmp_path, active_sha=ACTIVE_SHA)
    serialized = json.dumps(report)
    assert "firecrawl" not in serialized
    assert "supabase" not in serialized
    assert "ollama" not in serialized
    assert report["active_release"] == ACTIVE_SHA


def test_apply_requires_exact_inventory_digest(tmp_path: Path) -> None:
    inventory_file = tmp_path / "inventory.json"
    data = {
        "images": [],
        "containers": [],
        "directories": [],
        "total_bytes": 0,
        "active_release": ACTIVE_SHA,
    }
    inventory_file.write_text(json.dumps(data))
    with pytest.raises(CleanupRefused, match="confirmation digest"):
        apply_inventory(inventory_file, "0" * 64)


def test_inventory_sha256_is_stable(tmp_path: Path) -> None:
    r1 = inventory(root=tmp_path, active_sha=ACTIVE_SHA)
    r2 = inventory(root=tmp_path, active_sha=ACTIVE_SHA)
    assert r1["inventory_sha256"] == r2["inventory_sha256"]


def test_inventory_finds_no_directories_in_empty_root(tmp_path: Path) -> None:
    report = inventory(root=tmp_path, active_sha=ACTIVE_SHA)
    assert report["total_bytes"] == 0
    assert len(report["directories"]) == 0
