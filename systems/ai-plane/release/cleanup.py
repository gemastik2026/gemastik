#!/usr/bin/env python3

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Literal, NamedTuple, TypedDict

CONTAINER_LABEL = (
    "com.docker.compose.project="
    + os.environ.get("AI_PLANE_COMPOSE_PROJECT", "faishal-gemastik-ai-plane")
)
IMAGE_LABEL = "com.gemastik.project=ai-plane"
SLOT_PATTERN = re.compile(r"^[a-f0-9]{40}$")


class CleanupRefused(RuntimeError):
    pass


class ContainerRecord(TypedDict):
    id: str
    image: str
    status: str


class ImageRecord(TypedDict):
    id: str
    repository: str
    tag: str
    size: str


class DirectoryRecord(TypedDict):
    path: str
    size: int


class InventoryBase(TypedDict):
    containers: list[ContainerRecord]
    images: list[ImageRecord]
    directories: list[DirectoryRecord]
    total_bytes: int
    active_release: str


class InventoryReport(InventoryBase):
    inventory_sha256: str


class RemovedPath(TypedDict):
    path: str
    action: Literal["deleted"]


class RemovedImage(TypedDict):
    id: str
    action: Literal["container_removed", "image_removed"]


class CommandResult(NamedTuple):
    args: list[str]
    returncode: int
    stdout: str
    stderr: str


async def _run_async(args: list[str]) -> CommandResult:
    executable = shutil.which("docker")
    if executable is None or args[0] != "docker" or len(args) < 2:
        raise FileNotFoundError(args[0] if args else "docker")
    subcommand = args[1]
    if subcommand == "ps":
        process = await asyncio.create_subprocess_exec(
            executable,
            "ps",
            *args[2:],
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    elif subcommand == "images":
        process = await asyncio.create_subprocess_exec(
            executable,
            "images",
            *args[2:],
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    elif subcommand == "rm":
        process = await asyncio.create_subprocess_exec(
            executable,
            "rm",
            *args[2:],
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    elif subcommand == "rmi":
        process = await asyncio.create_subprocess_exec(
            executable,
            "rmi",
            *args[2:],
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    else:
        raise ValueError(f"Perintah docker tidak didukung: {subcommand}")
    stdout, stderr = await process.communicate()
    result = CommandResult(
        args,
        process.returncode or 0,
        (stdout or b"").decode("utf-8", errors="replace"),
        (stderr or b"").decode("utf-8", errors="replace"),
    )
    if result.returncode:
        raise subprocess.CalledProcessError(result.returncode, args, result.stdout, result.stderr)
    return result


def _run(args: list[str]) -> CommandResult:
    return asyncio.run(_run_async(args))


def _sha256(obj: object) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()


def inventory(root: Path, active_sha: str) -> InventoryReport:
    root = root.resolve()
    report: InventoryBase = {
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

    return {
        "containers": report["containers"],
        "images": report["images"],
        "directories": report["directories"],
        "total_bytes": report["total_bytes"],
        "active_release": report["active_release"],
        "inventory_sha256": _sha256(report),
    }


def apply_inventory(inventory_path: Path, confirm_digest: str) -> list[RemovedPath | RemovedImage]:
    report = json.loads(inventory_path.read_text())
    if not isinstance(report, dict):
        raise CleanupRefused("invalid inventory")
    current_digest = _sha256(report)
    if current_digest != confirm_digest:
        raise CleanupRefused(
            f"confirmation digest mismatch: {current_digest[:16]}... != {confirm_digest[:16]}..."
        )
    removed: list[RemovedPath | RemovedImage] = []
    for entry in report.get("directories", []):
        p = Path(entry["path"])
        if p.is_dir():
            shutil.rmtree(p)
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

    try:
        if args.command == "inventory":
            report = inventory(args.root, args.active_sha)
            json.dump(report, sys.stdout, indent=2)
            print()
        elif args.command == "apply":
            result = apply_inventory(args.inventory, args.confirm_sha256)
            json.dump(result, sys.stdout, indent=2)
            print()
    except subprocess.CalledProcessError as error:
        print(f"cleanup command failed with exit code {error.returncode}", file=sys.stderr)
        return error.returncode

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
