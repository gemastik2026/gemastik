#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import sys
from http.client import HTTPConnection, HTTPSConnection
from pathlib import Path
from typing import Never, TypedDict
from urllib.parse import urlsplit


class OllamaModel(TypedDict):
    digest: str
    size: int


class RerankerLock(TypedDict):
    revision: str


MINERU_ONNX_REPO = "opendatalab/MinerU-4_models_onnx"
MINERU_ONNX_REQUIRED_FILES = (
    "Layout/PP-DocLayoutV2/inference.onnx",
    "Layout/PP-DocLayoutV2/inference.yml",
    "OCR/paddleocr/ch_PP-OCRv6_tiny_det_infer.onnx",
    "OCR/paddleocr/ch_PP-OCRv6_tiny_det_inference.yml",
    "OCR/paddleocr/ch_PP-OCRv6_small_rec_infer.onnx",
    "OCR/paddleocr/ch_PP-OCRv6_small_rec_inference.yml",
    "OCR/paddleocr/seal_PP-OCRv4_det_infer.onnx",
    "OCR/paddleocr/seal_PP-OCRv4_det_inference.yml",
    "MFR/pp_formulanet_plus_m/PP-FormulaNet_plus-M.onnx",
    "MFR/pp_formulanet_plus_m/PP-FormulaNet_plus-M_inference.yml",
    "Table/slanet-plus.onnx",
    "Table/unet.onnx",
    "Table/PP-LCNet_x1_0_table_cls.onnx",
)


class ModelsLock(TypedDict):
    ollama: dict[str, OllamaModel]
    mineru: dict[str, str]
    reranker: RerankerLock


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


def verify_mineru_snapshot(snapshot_dir: Path, expected_revision: str, role: str) -> None:
    if not snapshot_dir.is_dir():
        fail(f"MinerU {role} snapshot directory missing: {snapshot_dir}")
    snapshots_dir = snapshot_dir / "snapshots"
    if not snapshots_dir.is_dir():
        fail(f"MinerU {role} snapshots directory missing: {snapshots_dir}")
    revision_dir = snapshots_dir / expected_revision
    if not revision_dir.is_dir():
        fail(f"MinerU {role} revision {expected_revision} not found in {snapshots_dir}")
    for required in MINERU_ONNX_REQUIRED_FILES:
        candidate = revision_dir / required
        if not candidate.is_file() or candidate.stat().st_size == 0:
            fail(f"MinerU {role} missing required file: {required}")


def verify_bge_reranker(model_dir: Path, expected_revision: str) -> None:
    if not model_dir.is_dir():
        fail(f"reranker model directory missing: {model_dir}")
    snapshots_dir = model_dir / "snapshots"
    if not snapshots_dir.is_dir():
        fail(f"reranker snapshots directory missing: {snapshots_dir}")
    revision_dir = snapshots_dir / expected_revision
    if not revision_dir.is_dir():
        fail(f"reranker revision {expected_revision} not found")
    for f in ["model.safetensors", "config.json"]:
        if not (revision_dir / f).is_file():
            fail(f"reranker missing required file: {f}")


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
    pipeline = MINERU_ONNX_REPO
    revision = raw["mineru"][pipeline]
    reranker = raw["reranker"]["revision"]
    if not isinstance(revision, str) or not isinstance(reranker, str):
        fail("invalid revision")
    lock: ModelsLock = {
        "ollama": models,
        "mineru": {pipeline: revision},
        "reranker": {"revision": reranker},
    }

    verify_ollama(lock, ollama_url)

    models_dir = root / "data" / "models"

    pipeline_dir = models_dir / "mineru-pipeline"
    verify_mineru_snapshot(pipeline_dir, lock["mineru"][MINERU_ONNX_REPO], "pipeline")

    reranker_dir = models_dir / "bge-reranker-v2-m3"
    verify_bge_reranker(reranker_dir, lock["reranker"]["revision"])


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
