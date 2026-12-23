from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

MODULE_PATH = Path(__file__).parents[2] / "release" / "sync-models.py"
SPEC = importlib.util.spec_from_file_location("sync_models", MODULE_PATH)
assert SPEC is not None
assert SPEC.loader is not None
SYNC_MODELS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SYNC_MODELS)

CONTENT = b"{}"
SHA = hashlib.sha256(CONTENT).hexdigest()
PATHS = tuple(f"Layout/PP-DocLayoutV2/file-{index}.json" for index in range(12))


def write_lock(path: Path) -> None:
    path.write_text(
        json.dumps(
            {
                "mineru": {
                    "opendatalab/MinerU-4_models_torch": "a" * 40,
                    "files": {
                        relative: {"bytes": len(CONTENT), "sha256": SHA} for relative in PATHS
                    },
                },
                "reranker": {"revision": "b" * 40},
            }
        )
    )


def test_sync_downloads_once_and_verifies_manifest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    lock = tmp_path / "models.lock.json"
    write_lock(lock)
    calls: list[tuple[str, str]] = []
    devnull = None

    def fake_download(*, repo_id: str, revision: str, local_dir: str) -> None:
        calls.append((repo_id, revision))
        if repo_id == "opendatalab/MinerU-4_models_torch":
            for relative in PATHS:
                path = Path(local_dir) / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(CONTENT)
        else:
            target = Path(local_dir)
            (target / "config.json").write_text("{}")
            (target / "model.safetensors").write_bytes(b"weights")
        _ = devnull

    monkeypatch.setattr(SYNC_MODELS, "snapshot_download", fake_download)
    SYNC_MODELS.sync_models(home, lock)
    assert calls == [
        ("opendatalab/MinerU-4_models_torch", "a" * 40),
        ("BAAI/bge-reranker-v2-m3", "b" * 40),
    ]
    snapshot = home / "data/models/mineru-pipeline/snapshots" / ("a" * 40)
    assert SYNC_MODELS.mineru_manifest(json.loads(lock.read_text()))
    assert (snapshot / PATHS[0]).stat().st_mode & 0o022 == 0
    marker = json.loads((snapshot / ".mineru_complete").read_text())
    assert marker["version"] == 1
    assert marker["files"][PATHS[0]] == len(CONTENT)
    assert (snapshot / ".mineru_complete").stat().st_mode & 0o022 == 0

    SYNC_MODELS.sync_models(home, lock)
    assert len(calls) == 2


def test_sync_rejects_corrupt_download_and_replaces_partial_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    lock = tmp_path / "models.lock.json"
    write_lock(lock)
    snapshot = home / "data/models/mineru-pipeline/snapshots" / ("a" * 40)
    (snapshot / PATHS[0]).parent.mkdir(parents=True)
    (snapshot / PATHS[0]).write_bytes(b"{}")
    attempts: list[int] = []

    def fake_download(*, repo_id: str, revision: str, local_dir: str) -> None:
        _ = revision, local_dir
        if repo_id == "opendatalab/MinerU-4_models_torch":
            attempts.append(1)
            for relative in PATHS:
                path = Path(local_dir) / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                content = b"[]" if len(attempts) == 1 and relative == PATHS[0] else CONTENT
                path.write_bytes(content)
        else:
            target = Path(local_dir)
            (target / "config.json").write_text("{}")
            (target / "model.safetensors").write_bytes(b"weights")

    monkeypatch.setattr(SYNC_MODELS, "snapshot_download", fake_download)
    with pytest.raises(SYNC_MODELS.ModelSyncError, match="checksum mismatch"):
        SYNC_MODELS.sync_models(home, lock)
    assert not list((snapshot.parent).glob(".staging-*"))
    assert not (snapshot / PATHS[1]).exists()

    SYNC_MODELS.sync_models(home, lock)
    assert len(attempts) == 2
    for relative in PATHS:
        assert (snapshot / relative).read_bytes() == CONTENT


def test_sync_survives_interrupted_download_and_retries_without_partial_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    lock = tmp_path / "models.lock.json"
    write_lock(lock)
    attempts: list[int] = []

    def fake_download(*, repo_id: str, revision: str, local_dir: str) -> None:
        _ = revision
        if repo_id == "opendatalab/MinerU-4_models_torch":
            attempts.append(1)
            if len(attempts) == 1:
                partial = Path(local_dir) / PATHS[0]
                partial.parent.mkdir(parents=True, exist_ok=True)
                partial.write_bytes(CONTENT[:1])
                raise ConnectionError("download interrupted")
            for relative in PATHS:
                path = Path(local_dir) / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(CONTENT)
        else:
            target = Path(local_dir)
            (target / "config.json").write_text("{}")
            (target / "model.safetensors").write_bytes(b"weights")

    monkeypatch.setattr(SYNC_MODELS, "snapshot_download", fake_download)
    with pytest.raises(SYNC_MODELS.ModelSyncError, match="download interrupted"):
        SYNC_MODELS.sync_models(home, lock)
    snapshots = home / "data/models/mineru-pipeline/snapshots"
    assert not (snapshots / ("a" * 40)).exists()
    assert not list(snapshots.glob(".staging-*"))

    SYNC_MODELS.sync_models(home, lock)
    assert len(attempts) == 2
    snapshot = snapshots / ("a" * 40)
    for relative in PATHS:
        assert (snapshot / relative).read_bytes() == CONTENT
    marker = snapshot / ".mineru_complete"
    marker.write_text('{"version": 1, "files": {}}')
    with pytest.raises(SYNC_MODELS.ModelSyncError, match="marker"):
        SYNC_MODELS.verify_mineru_snapshot(snapshot, json.loads(lock.read_text()))


def test_manifest_rejects_traversal_and_wrong_file_count(tmp_path: Path) -> None:
    lock = json.loads(
        json.dumps(
            {
                "mineru": {
                    "opendatalab/MinerU-4_models_torch": "a" * 40,
                    "files": {"../escape": {"bytes": 1, "sha256": SHA}},
                }
            }
        )
    )
    with pytest.raises(SYNC_MODELS.ModelSyncError):
        SYNC_MODELS.mineru_manifest(lock)

    bad = {
        "mineru": {
            "opendatalab/MinerU-4_models_torch": "a" * 40,
            "files": {PATHS[0]: {"bytes": 1, "sha256": SHA}},
        }
    }
    with pytest.raises(SYNC_MODELS.ModelSyncError, match="exactly 12"):
        SYNC_MODELS.mineru_manifest(bad)
