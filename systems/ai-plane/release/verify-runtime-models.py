#!/usr/bin/env python3

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from http.client import HTTPConnection, HTTPSConnection
from pathlib import Path
from typing import Never, TypedDict
from urllib.parse import urlsplit

MINERU_TORCH_REPO = "opendatalab/MinerU-4_models_torch"
MINERU_DIR = "mineru-pipeline"
RERANKER_DIR = "bge-reranker-v2-m3"
RERANKER_REQUIRED_FILES = ("model.safetensors", "config.json")


class OllamaModel(TypedDict):
    digest: str
    size: int


class RerankerLock(TypedDict):
    revision: str


class ModelsLock(TypedDict):
    ollama: dict[str, OllamaModel]
    mineru: dict[str, object]
    reranker: RerankerLock


class ManifestFile(TypedDict):
    bytes: int
    sha256: str


def fail(message: str) -> Never:
    raise RuntimeError(message)


def _get_json(url: str, timeout: int = 10) -> object:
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
        body = response.read()
        if response.status != 200:
            fail(f"HTTP {response.status} from {url}")
    finally:
        connection.close()
    return json.loads(body)


def ollama_models(url: str) -> dict[str, OllamaModel]:
    loaded = _get_json(url, timeout=10)
    if not isinstance(loaded, dict):
        fail("invalid Ollama response")
    items = loaded.get("models", [])
    if not isinstance(items, list):
        fail("invalid Ollama model list")
    return {item["name"]: item for item in items if isinstance(item, dict)}


def verify_ollama(lock: ModelsLock, ollama_url: str) -> None:
    available = ollama_models(ollama_url)
    for name, expected in lock["ollama"].items():
        actual = available.get(name)
        if actual is None:
            fail(f"required Ollama model is missing: {name}")
        if actual.get("digest") != expected["digest"]:
            fail(f"Ollama digest mismatch for {name}")
        if actual.get("size") != expected["size"]:
            fail(f"Ollama size mismatch for {name}")


def manifest_files(raw_mineru: object) -> dict[str, ManifestFile]:
    if not isinstance(raw_mineru, dict):
        fail("invalid MinerU lock")
    raw_files = raw_mineru.get("files")
    if not isinstance(raw_files, dict) or len(raw_files) != 12:
        fail("invalid MinerU file manifest")
    result: dict[str, ManifestFile] = {}
    for raw_relative, raw_entry in raw_files.items():
        if not isinstance(raw_relative, str) or not isinstance(raw_entry, dict):
            fail("invalid MinerU manifest entry")
        relative = Path(raw_relative)
        if (
            relative.is_absolute()
            or "\\" in raw_relative
            or any(part in ("", ".", "..") for part in relative.parts)
        ):
            fail(f"unsafe MinerU path: {raw_relative}")
        size = raw_entry.get("bytes")
        digest = raw_entry.get("sha256")
        if type(size) is not int or size <= 0:
            fail(f"invalid MinerU size: {raw_relative}")
        if (
            not isinstance(digest, str)
            or len(digest) != 64
            or any(char not in "0123456789abcdef" for char in digest)
        ):
            fail(f"invalid MinerU sha256: {raw_relative}")
        result[relative.as_posix()] = {"bytes": size, "sha256": digest}
    return result


def _sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def verify_mineru_snapshot(snapshot_dir: Path, manifest: dict[str, ManifestFile]) -> None:
    if snapshot_dir.is_symlink() or not snapshot_dir.is_dir():
        fail(f"MinerU snapshot directory missing: {snapshot_dir}")
    root = snapshot_dir.resolve()
    for relative, expected in manifest.items():
        candidate = root / relative
        if candidate.is_symlink() or not candidate.is_file():
            fail(f"MinerU missing required file: {relative}")
        if candidate.stat().st_size != expected["bytes"]:
            fail(f"MinerU file size mismatch: {relative}")
        if _sha256(candidate) != expected["sha256"]:
            fail(f"MinerU file checksum mismatch: {relative}")
        file_mode = candidate.stat().st_mode & 0o777
        if not file_mode & 0o400 or file_mode & 0o022:
            fail(f"MinerU unsafe file permissions: {relative}")
        for parent in candidate.parents:
            if parent == root:
                break
            if parent.is_symlink():
                fail(f"MinerU snapshot contains symlink directory: {parent.name}")
            mode = parent.stat().st_mode & 0o777
            if not mode & 0o500 or mode & 0o022:
                fail(f"MinerU unsafe directory permissions: {parent.name}")
    mode = snapshot_dir.stat().st_mode & 0o777
    if not mode & 0o500 or mode & 0o022:
        fail("MinerU unsafe snapshot root permissions")
    marker = snapshot_dir / ".mineru_complete"
    if marker.exists() or marker.is_symlink():
        if marker.is_symlink() or not marker.is_file():
            fail("MinerU manifest marker is invalid")
        try:
            data = json.loads(marker.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            fail(f"MinerU manifest marker is unreadable: {error}")
        expected = {relative: expected["bytes"] for relative, expected in manifest.items()}
        if not isinstance(data, dict) or data.get("version") != 1 or data.get("files") != expected:
            fail("MinerU manifest marker does not match locked files")


def verify_bge_reranker(model_dir: Path, expected_revision: str) -> None:
    if model_dir.is_dir():
        snapshots_dir = model_dir / "snapshots"
        revision_dir = snapshots_dir / expected_revision
    else:
        fail(f"reranker model directory missing: {model_dir}")
    if not revision_dir.is_dir():
        fail(f"reranker revision {expected_revision} not found")
    for name in RERANKER_REQUIRED_FILES:
        candidate = revision_dir / name
        if candidate.is_symlink() or not candidate.is_file() or candidate.stat().st_size <= 0:
            fail(f"reranker missing required file: {name}")


def verify(root: Path, ollama_url: str, release_dir: Path | None = None) -> None:
    release = release_dir or root / "current" / "systems" / "ai-plane"
    raw = json.loads((release / "models.lock.json").read_text())
    if not isinstance(raw, dict) or not isinstance(raw.get("ollama"), dict):
        fail("invalid models lock")
    models: dict[str, OllamaModel] = {}
    for name, model in raw["ollama"].items():
        if not isinstance(name, str) or not isinstance(model, dict):
            fail("invalid Ollama model")
        digest, size = model.get("digest"), model.get("size")
        if not isinstance(digest, str) or type(size) is not int:
            fail("invalid Ollama digest or size")
        models[name] = {"digest": digest, "size": size}
    raw_mineru = raw.get("mineru")
    raw_reranker = raw.get("reranker")
    if not isinstance(raw_mineru, dict) or not isinstance(raw_reranker, dict):
        fail("invalid MinerU or reranker lock")
    revision = raw_mineru.get(MINERU_TORCH_REPO)
    reranker = raw_reranker.get("revision")
    if (
        not isinstance(revision, str)
        or any(c not in "0123456789abcdef" for c in revision)
        or len(revision) != 40
    ):
        fail("invalid MinerU revision")
    if (
        not isinstance(reranker, str)
        or any(c not in "0123456789abcdef" for c in reranker)
        or len(reranker) != 40
    ):
        fail("invalid reranker revision")
    manifest = manifest_files(raw_mineru)
    lock: ModelsLock = {
        "ollama": models,
        "mineru": raw_mineru,
        "reranker": {"revision": reranker},
    }

    verify_ollama(lock, ollama_url)

    models_dir = root / "data" / "models"
    pipeline_dir = models_dir / MINERU_DIR / "snapshots" / revision
    verify_mineru_snapshot(pipeline_dir, manifest)

    reranker_dir = models_dir / RERANKER_DIR
    verify_bge_reranker(reranker_dir, reranker)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument(
        "--ollama-url",
        default="http://127.0.0.1:11434/api/tags",
    )
    parser.add_argument(
        "--release-dir",
        type=Path,
        help="release directory whose models.lock.json should be verified",
    )
    args = parser.parse_args()
    try:
        verify(
            args.root.resolve(),
            args.ollama_url,
            release_dir=args.release_dir.resolve() if args.release_dir else None,
        )
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        print(f"runtime model verification failed: {error}", file=sys.stderr)
        return 1
    print("runtime model verification passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
