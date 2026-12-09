#!/usr/bin/env python3
"""Two-phase AI-plane cleanup: inventory then apply."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path


CONTAINER_LABEL = "com.docker.compose.project=faishal-gemastik-ai-plane"
IMAGE_LABEL = "com.gemastik.project=ai-plane"
SLOT_PATTERN = re.compile(r"^[a-f0-9]{40}$")


class CleanupRefused(RuntimeError):
    pass


def _run(args: list[str], **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, **kwargs)


def _sha256(obj: object) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()


def inventory(root: Path, active_sha: str) -> dict:
    root = root.resolve()
    report: dict = {
        "containers": [],
        "images": [],
        "directories": [],
        "total_bytes": 0,
        "active_release": active_sha,
    }

    stopped = _run(
        [
            "docker",
            "ps",
            "-a",
            "--filter",
            f"label={CONTAINER_LABEL}",
            "--format",
            "{{.ID}}\t{{.Image}}\t{{.Status}}",
        ]
    )
    if stopped.returncode == 0 and stopped.stdout.strip():
        for line in stopped.stdout.strip().split("\n"):
            parts = line.split("\t")
            if len(parts) == 3:
                report["containers"].append(
                    {
                        "id": parts[0],
                        "image": parts[1],
                        "status": parts[2],
                    }
                )

    images = _run(
        [
            "docker",
            "images",
            "--filter",
            f"label={IMAGE_LABEL}",
            "--format",
            "{{.ID}}\t{{.Repository}}\t{{.Tag}}\t{{.Size}}",
        ]
    )
    if images.returncode == 0 and images.stdout.strip():
        for line in images.stdout.strip().split("\n"):
            parts = line.split("\t")
            if len(parts) >= 3:
                report["images"].append(
                    {
                        "id": parts[0],
                        "repository": parts[1],
                        "tag": parts[2],
                        "size": parts[3] if len(parts) > 3 else "",
                    }
                )

    index_slots = root / "data" / "index-slots"
    if index_slots.is_dir():
        for child in sorted(index_slots.iterdir()):
            if child.is_dir() and child.name != active_sha and SLOT_PATTERN.match(child.name):
                size = sum(f.stat().st_size for f in child.rglob("*") if f.is_file())
                report["directories"].append(
                    {
                        "path": str(child),
                        "size": size,
                    }
                )
                report["total_bytes"] += size

    for data_dir in ["evaluator", "office-converter"]:
        path = root / "data" / data_dir
        if path.is_dir():
            size = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
            report["directories"].append({"path": str(path), "size": size})
            report["total_bytes"] += size

    mineru_output = root / "data" / "mineru" / "output"
    if mineru_output.is_dir():
        for child in mineru_output.iterdir():
            if child.is_dir():
                report["directories"].append(
                    {
                        "path": str(child),
                        "size": 0,
                    }
                )

    report["inventory_sha256"] = _sha256(report)
    return report


def apply_inventory(inventory_path: Path, confirm_digest: str) -> list[dict]:
    report = json.loads(inventory_path.read_text())
    current_digest = _sha256(report)
    if current_digest != confirm_digest:
        raise CleanupRefused(
            f"confirmation digest mismatch: {current_digest[:16]}... != {confirm_digest[:16]}..."
        )
    removed: list[dict] = []
    for entry in report.get("directories", []):
        p = Path(entry["path"])
        if p.is_dir():
            _run(["rm", "-rf", str(p)])
            removed.append({"path": str(p), "action": "deleted"})
    for entry in report.get("containers", []):
        _run(["docker", "rm", "-f", entry["id"]])
        removed.append({"id": entry["id"], "action": "container_removed"})
    for entry in report.get("images", []):
        _run(["docker", "rmi", "-f", entry["id"]])
        removed.append({"id": entry["id"], "action": "image_removed"})
    return removed


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)

    inv = sub.add_parser("inventory")
    inv.add_argument("--root", type=Path, required=True)
    inv.add_argument("--active-sha", required=True)

    app = sub.add_parser("apply")
    app.add_argument("--inventory", type=Path, required=True)
    app.add_argument("--confirm-sha256", required=True)

    args = parser.parse_args()

    if args.command == "inventory":
        report = inventory(args.root, args.active_sha)
        json.dump(report, sys.stdout, indent=2)
        print()
    elif args.command == "apply":
        result = apply_inventory(args.inventory, args.confirm_sha256)
        json.dump(result, sys.stdout, indent=2)
        print()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
