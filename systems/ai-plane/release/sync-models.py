#!/usr/bin/env python3
"""Sync/Download required HuggingFace model snapshots for AI-Plane runtime."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

try:
    from huggingface_hub import snapshot_download
except ImportError:
    snapshot_download = None


def chmod_recursive(path: Path, mode: int = 0o755) -> None:
    for root, dirs, files in os.walk(path):
        for d in dirs:
            try:
                os.chmod(os.path.join(root, d), mode)
            except OSError:
                pass
        for f in files:
            try:
                os.chmod(os.path.join(root, f), 0o644)
            except OSError:
                pass
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def sync_models(ai_plane_home: Path, lock_file: Path) -> None:
    if snapshot_download is None:
        raise RuntimeError("huggingface_hub package is required for downloading models. Run: pip install huggingface_hub")

    lock = json.loads(lock_file.read_text())
    models_dir = ai_plane_home / "data" / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    # 1. mineru-pipeline
    pipeline_repo = "opendatalab/PDF-Extract-Kit-1.0"
    pipeline_rev = lock["mineru"][pipeline_repo]
    pipeline_dest = models_dir / "mineru-pipeline" / "snapshots" / pipeline_rev
    if not pipeline_dest.is_dir() or not any(pipeline_dest.iterdir()):
        print(f"Downloading {pipeline_repo} (revision {pipeline_rev})...")
        snapshot_download(repo_id=pipeline_repo, revision=pipeline_rev, local_dir=str(pipeline_dest))
        chmod_recursive(models_dir / "mineru-pipeline")

    # 2. mineru-vlm
    vlm_repo = "opendatalab/MinerU2.5-Pro-2605-1.2B"
    vlm_rev = lock["mineru"][vlm_repo]
    vlm_dest = models_dir / "mineru-vlm" / "snapshots" / vlm_rev
    if not vlm_dest.is_dir() or not any(vlm_dest.iterdir()):
        print(f"Downloading {vlm_repo} (revision {vlm_rev})...")
        snapshot_download(repo_id=vlm_repo, revision=vlm_rev, local_dir=str(vlm_dest))
        chmod_recursive(models_dir / "mineru-vlm")

    # 3. bge-reranker-v2-m3
    reranker_repo = "BAAI/bge-reranker-v2-m3"
    reranker_rev = lock["reranker"]["revision"]
    reranker_dest = models_dir / "bge-reranker-v2-m3" / "snapshots" / reranker_rev
    if not reranker_dest.is_dir() or not any(reranker_dest.iterdir()):
        print(f"Downloading {reranker_repo} (revision {reranker_rev})...")
        snapshot_download(repo_id=reranker_repo, revision=reranker_rev, local_dir=str(reranker_dest))
        chmod_recursive(models_dir / "bge-reranker-v2-m3")

    chmod_recursive(models_dir)
    print("All runtime models synced and permissions updated.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync HuggingFace runtime models for AI-plane")
    parser.add_argument("--root", type=Path, default=Path(os.environ.get("AI_PLANE_HOME", str(Path.home() / "gemastik-ai-plane"))))
    parser.add_argument("--lock", type=Path, default=Path("models.lock.json"))
    args = parser.parse_args()
    try:
        sync_models(args.root.resolve(), args.lock.resolve())
    except Exception as e:
        print(f"Model sync failed: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
