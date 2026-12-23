#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import sys
import tempfile
from collections.abc import Callable, Mapping
from contextlib import suppress
from pathlib import Path, PurePosixPath
from typing import TypedDict

try:
    from huggingface_hub import snapshot_download
except ImportError:
    snapshot_download = None

MINERU_REPO = "opendatalab/MinerU-4_models_torch"
MINERU_DIR = "mineru-pipeline"
RERANKER_REPO = "BAAI/bge-reranker-v2-m3"
RERANKER_DIR = "bge-reranker-v2-m3"
RERANKER_FILES = ("config.json", "model.safetensors")
REVISION_PATTERN = re.compile(r"^[a-f0-9]{40}$")
SHA256_PATTERN = re.compile(r"^[a-f0-9]{64}$")
MAX_MANIFEST_FILES = 128


class ModelSyncError(RuntimeError):
    pass


class ManifestEntry(TypedDict):
    bytes: int
    sha256: str


def validate_revision(value: object, label: str = "revision") -> str:
    if not isinstance(value, str) or not REVISION_PATTERN.fullmatch(value):
        raise ModelSyncError(f"invalid {label}: {value!r}")
    return value


def mineru_manifest(lock: Mapping[str, object]) -> dict[str, ManifestEntry]:
    mineru = lock.get("mineru")
    if not isinstance(mineru, dict):
        raise ModelSyncError("models lock is missing mineru")
    validate_revision(mineru.get(MINERU_REPO), "MinerU revision")
    raw_files = mineru.get("files")
    if not isinstance(raw_files, dict) or not raw_files:
        raise ModelSyncError("models lock is missing mineru files")
    if len(raw_files) > MAX_MANIFEST_FILES:
        raise ModelSyncError("too many MinerU manifest files")
    manifest: dict[str, ManifestEntry] = {}
    for raw_path, raw_entry in raw_files.items():
        if not isinstance(raw_path, str):
            raise ModelSyncError("invalid MinerU manifest path")
        posix = PurePosixPath(raw_path)
        if posix.is_absolute() or not posix.parts or any(p in ("", ".", "..") for p in posix.parts):
            raise ModelSyncError(f"unsafe MinerU manifest path: {raw_path!r}")
        if "\\" in raw_path or raw_path.startswith("/"):
            raise ModelSyncError(f"unsafe MinerU manifest path: {raw_path!r}")
        if not isinstance(raw_entry, dict):
            raise ModelSyncError(f"invalid MinerU manifest entry: {raw_path}")
        size = raw_entry.get("bytes")
        digest = raw_entry.get("sha256")
        if type(size) is not int or size <= 0:
            raise ModelSyncError(f"invalid MinerU manifest size: {raw_path}")
        if not isinstance(digest, str) or not SHA256_PATTERN.fullmatch(digest):
            raise ModelSyncError(f"invalid MinerU manifest sha256: {raw_path}")
        manifest[posix.as_posix()] = {"bytes": size, "sha256": digest}
    if len(manifest) != 12:
        raise ModelSyncError("MinerU manifest must contain exactly 12 files")
    return manifest


def file_sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def safe_member(snapshot_dir: Path, relative: str) -> Path:
    posix = PurePosixPath(relative)
    if posix.is_absolute() or any(p in ("", ".", "..") for p in posix.parts):
        raise ModelSyncError(f"unsafe manifest path: {relative!r}")
    root = snapshot_dir.resolve()
    candidate = (root / Path(*posix.parts)).resolve()
    if candidate != root and root not in candidate.parents:
        raise ModelSyncError(f"manifest path escapes snapshot: {relative!r}")
    return candidate


def check_snapshot_file(path: Path, expected: Mapping[str, object]) -> None:
    if path.is_symlink() or not path.is_file():
        raise ModelSyncError(f"model file missing or unsafe: {path.name}")
    size = path.stat().st_size
    if size <= 0 or size != expected.get("bytes"):
        raise ModelSyncError(f"model file size mismatch: {path.name}")
    if file_sha256(path) != expected.get("sha256"):
        raise ModelSyncError(f"model file checksum mismatch: {path.name}")


def check_snapshot_permissions(root: Path, files: Mapping[str, object]) -> None:
    def check_dir(path: Path) -> None:
        mode = path.stat().st_mode & 0o777
        if not mode & 0o500 or mode & 0o022:
            raise ModelSyncError(f"unsafe model directory permissions: {path.name}")

    def check_file(path: Path) -> None:
        mode = path.stat().st_mode & 0o777
        if not mode & 0o400 or mode & 0o022:
            raise ModelSyncError(f"unsafe model file permissions: {path.name}")

    check_dir(root)
    seen_dirs = {root}
    for relative in files:
        path = safe_member(root, str(relative))
        if path.is_symlink() or not path.is_file():
            raise ModelSyncError(f"model file missing or unsafe: {relative}")
        check_file(path)
        parent = path.parent
        while parent != root and parent not in seen_dirs:
            if root.resolve() not in parent.resolve().parents:
                raise ModelSyncError(f"model path escapes snapshot: {relative}")
            seen_dirs.add(parent)
            check_dir(parent)
            parent = parent.parent


def verify_mineru_snapshot(
    snapshot_dir: Path,
    lock: Mapping[str, object],
    *,
    check_permissions: bool = True,
) -> None:
    if not snapshot_dir.is_dir() or snapshot_dir.is_symlink():
        raise ModelSyncError(f"MinerU snapshot directory missing: {snapshot_dir}")
    manifest = mineru_manifest(lock)
    for relative, expected in manifest.items():
        check_snapshot_file(safe_member(snapshot_dir, relative), expected)
    for relative in manifest:
        parts = PurePosixPath(relative).parts[:-1]
        for index in range(1, len(parts) + 1):
            candidate = snapshot_dir / Path(*parts[:index])
            if candidate.is_symlink():
                raise ModelSyncError(f"model directory is a symlink: {relative}")
    verify_mineru_marker(snapshot_dir, manifest)
    if check_permissions:
        check_snapshot_permissions(snapshot_dir, manifest)


MINERU_FILE_MANIFEST = ".mineru_complete"
SNAPSHOT_DIR_MODE = stat.S_IRWXU | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH
SNAPSHOT_FILE_MODE = stat.S_IRUSR | stat.S_IWUSR | stat.S_IRGRP | stat.S_IROTH


def write_mineru_marker(root: Path, manifest: Mapping[str, ManifestEntry]) -> None:
    marker = root / MINERU_FILE_MANIFEST
    if marker.is_symlink():
        raise ModelSyncError("MinerU manifest marker must not be a symlink")
    payload = {
        "version": 1,
        "files": {name: entry["bytes"] for name, entry in manifest.items()},
    }
    marker.write_text(json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n")
    os.chmod(marker, SNAPSHOT_FILE_MODE)


def verify_mineru_marker(root: Path, manifest: Mapping[str, ManifestEntry]) -> None:
    marker = root / MINERU_FILE_MANIFEST
    if not marker.exists() and not marker.is_symlink():
        return
    if marker.is_symlink() or not marker.is_file():
        raise ModelSyncError("MinerU manifest marker is invalid")
    try:
        value = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ModelSyncError("MinerU manifest marker is unreadable") from error
    expected = {name: entry["bytes"] for name, entry in manifest.items()}
    if not isinstance(value, dict) or value.get("version") != 1 or value.get("files") != expected:
        raise ModelSyncError("MinerU manifest marker does not match locked files")


def set_snapshot_permissions(root: Path, files: Mapping[str, object] | None = None) -> None:
    if root.is_symlink():
        raise ModelSyncError("snapshot root must not be a symlink")
    os.chmod(root, SNAPSHOT_DIR_MODE)
    parent_dirs: set[Path] = set()
    for relative in files or {}:
        path = safe_member(root, str(relative))
        current = path.parent
        while current != root:
            parent_dirs.add(current)
            current = current.parent
    for directory in sorted(parent_dirs, key=lambda item: len(item.parts)):
        os.chmod(directory, SNAPSHOT_DIR_MODE)
    for relative in files or {}:
        path = safe_member(root, str(relative))
        if path.is_file():
            os.chmod(path, SNAPSHOT_FILE_MODE)
    marker = root / MINERU_FILE_MANIFEST
    if marker.is_file():
        os.chmod(marker, SNAPSHOT_FILE_MODE)


def ensure_parent_traversable(directory: Path) -> None:
    current = directory
    while True:
        with suppress(OSError):
            mode = current.stat().st_mode & 0o777
            if current == directory:
                if mode & 0o500 != 0o500:
                    os.chmod(current, (mode | 0o750) & ~0o022)
            elif mode & 0o100 == 0:
                os.chmod(current, (mode | 0o100) & ~0o022)
        if current.parent == current:
            break
        current = current.parent


def sync_snapshot(
    models_dir: Path,
    *,
    repo_id: str,
    directory: str,
    revision: str,
    files: Mapping[str, ManifestEntry] | None,
    verifier: Callable[[Path], None],
) -> Path:
    if snapshot_download is None:
        raise ModelSyncError(
            "huggingface_hub package is required for downloading models. Run: pip install huggingface_hub"
        )
    validate_revision(revision)
    root = models_dir / directory
    snapshots = root / "snapshots"
    target = snapshots / revision
    if target.is_dir() and not target.is_symlink():
        try:
            verifier(target)
            return target
        except (ModelSyncError, OSError, ValueError):
            pass
    if target.is_symlink():
        raise ModelSyncError(f"snapshot target must not be a symlink: {target}")
    snapshots.mkdir(parents=True, exist_ok=True)
    ensure_parent_traversable(snapshots)
    staging = Path(tempfile.mkdtemp(prefix=f".staging-{revision[:12]}-", dir=snapshots))
    try:
        with suppress(OSError):
            os.chmod(staging, SNAPSHOT_DIR_MODE)
        snapshot_download(repo_id=repo_id, revision=revision, local_dir=str(staging))
        if files is not None:
            write_mineru_marker(staging, files)
            set_snapshot_permissions(staging, files)
        else:
            for dirpath, _dirnames, filenames in os.walk(staging):
                os.chmod(dirpath, SNAPSHOT_DIR_MODE)
                for filename in filenames:
                    file_path = Path(dirpath) / filename
                    if file_path.is_symlink():
                        raise ModelSyncError(f"snapshot contains symlink: {file_path}")
                    os.chmod(file_path, SNAPSHOT_FILE_MODE)
        verifier(staging)
        if target.exists():
            if target.is_symlink() or not target.is_dir():
                raise ModelSyncError(f"invalid snapshot target: {target}")
            invalid = snapshots / f".invalid-{revision[:12]}-{os.getpid()}"
            target.rename(invalid)
            try:
                staging.rename(target)
            except OSError:
                invalid.rename(target)
                raise
            shutil.rmtree(invalid, ignore_errors=True)
        else:
            staging.rename(target)
        return target
    except (OSError, ValueError, RuntimeError) as error:
        if isinstance(error, ModelSyncError):
            message = str(error)
        else:
            message = f"{type(error).__name__}: {error}"
        raise ModelSyncError(f"download failed for {repo_id}@{revision}: {message}") from error
    finally:
        with suppress(OSError):
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)


def sync_models(ai_plane_home: Path, lock_file: Path) -> None:
    try:
        lock = json.loads(lock_file.read_text())
    except (OSError, ValueError) as error:
        raise ModelSyncError("models lock is unreadable") from error
    if not isinstance(lock, dict):
        raise ModelSyncError("models lock must be a JSON object")
    mineru = lock.get("mineru")
    if not isinstance(mineru, dict):
        raise ModelSyncError("models lock is missing mineru")
    pipeline_rev = validate_revision(mineru.get(MINERU_REPO), "MinerU revision")
    mineru_manifest(lock)
    reranker = lock.get("reranker")
    if not isinstance(reranker, dict):
        raise ModelSyncError("models lock is missing reranker")
    reranker_rev = validate_revision(reranker.get("revision"), "reranker revision")
    models_dir = ai_plane_home / "data" / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    sync_snapshot(
        models_dir,
        repo_id=MINERU_REPO,
        directory=MINERU_DIR,
        revision=pipeline_rev,
        files=mineru_manifest(lock),
        verifier=lambda path: verify_mineru_snapshot(path, lock),
    )

    def verify_reranker(path: Path) -> None:
        if path.is_symlink() or not path.is_dir():
            raise ModelSyncError("reranker snapshot missing")
        for name in RERANKER_FILES:
            candidate = path / name
            if candidate.is_symlink() or not candidate.is_file() or candidate.stat().st_size <= 0:
                raise ModelSyncError(f"reranker missing required file: {name}")

    sync_snapshot(
        models_dir,
        repo_id=RERANKER_REPO,
        directory=RERANKER_DIR,
        revision=reranker_rev,
        files=None,
        verifier=verify_reranker,
    )
    print("All runtime models synced and verified.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync HuggingFace runtime models for AI-plane")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(os.environ.get("AI_PLANE_HOME", str(Path.home() / "gemastik-ai-plane"))),
    )
    parser.add_argument("--lock", type=Path, default=Path("models.lock.json"))
    args = parser.parse_args()
    try:
        sync_models(args.root.resolve(), args.lock.resolve())
    except (OSError, ValueError, KeyError, RuntimeError, ModelSyncError) as error:
        print(f"Model sync failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
