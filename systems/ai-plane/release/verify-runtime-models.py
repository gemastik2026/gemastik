#!/usr/bin/env python3
"""Verify that mutable runtime model stores match the release lock file."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import urllib.request
from pathlib import Path


def fail(message: str) -> None:
    raise RuntimeError(message)


def ollama_models(url: str) -> dict[str, dict[str, object]]:
    with urllib.request.urlopen(url, timeout=10) as response:
        payload = json.load(response)
    return {item["name"]: item for item in payload.get("models", [])}


def container_path_on_host(root: Path, value: str) -> Path:
    prefix = "/var/lib/mineru/"
    if not value.startswith(prefix):
        fail(f"unexpected MinerU model path: {value}")
    return root / "data" / "mineru" / value.removeprefix(prefix)


def verify(root: Path, ollama_url: str) -> None:
    release = root / "current" / "systems" / "ai-plane"
    lock = json.loads((release / "models.lock.json").read_text())

    available = ollama_models(ollama_url)
    for name, expected in lock["ollama"].items():
        actual = available.get(name)
        if actual is None:
            fail(f"required Ollama model is missing: {name}")
        if actual.get("digest") != expected["digest"]:
            fail(f"Ollama digest mismatch for {name}")
        if actual.get("size") != expected["size"]:
            fail(f"Ollama size mismatch for {name}")

    mineru_config = json.loads((root / "data" / "mineru" / "mineru.json").read_text())
    configured = mineru_config.get("models-dir", {})
    expected_snapshots = {
        "pipeline": lock["mineru"]["opendatalab/PDF-Extract-Kit-1.0"],
        "vlm": lock["mineru"]["opendatalab/MinerU2.5-Pro-2605-1.2B"],
    }
    for role, revision in expected_snapshots.items():
        model_path = configured.get(role, "")
        if f"/snapshots/{revision}" not in model_path:
            fail(f"MinerU {role} revision mismatch")
        if not container_path_on_host(root, model_path).is_dir():
            fail(f"MinerU {role} snapshot is missing")

    reranker_dir = root / "data" / "reranker" / "models" / "bge-reranker-v2-m3"
    revision = subprocess.run(
        ["git", "-C", str(reranker_dir), "rev-parse", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if revision != lock["reranker"]["revision"]:
        fail("reranker revision mismatch")
    if not (reranker_dir / "model.safetensors").is_file():
        fail("reranker weights are missing")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument(
        "--ollama-url",
        default="http://127.0.0.1:11434/api/tags",
    )
    args = parser.parse_args()
    try:
        verify(args.root.resolve(), args.ollama_url)
    except Exception as error:
        print(f"runtime model verification failed: {error}", file=sys.stderr)
        return 1
    print("runtime model verification passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
