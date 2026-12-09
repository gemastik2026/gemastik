#!/usr/bin/env python3
"""AI-plane Docker artifact management CLI."""

import argparse
import json
import math
import os
import re
import subprocess
import sys
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Dict, List, Set

GIB = 1024**3
COMPOSE_PROJECT = "faishal-gemastik-ai-plane"
BUILDER_NAME = "gemastik-ai-plane-builder"
EXAMPLE_POSTGRES_PASSWORD = "replace-with-at-least-32-random-characters"
EXAMPLE_BULL_AUTH_KEY = "replace-with-a-different-32-character-random-secret"
DIGEST_PATTERN = re.compile(r"^.+@sha256:[0-9a-f]{64}$")


@dataclass(frozen=True)
class LockedImage:
    reference: str
    compressed_bytes: int
    unpacked_bytes: int


@dataclass(frozen=True)
class PreflightReport:
    total_bytes: int
    free_bytes: int
    missing_compressed_bytes: int
    missing_unpacked_bytes: int
    reserve_bytes: int
    projected_free_bytes: int
    allowed: bool


def safety_reserve(total_bytes: int) -> int:
    return max(20 * GIB, math.ceil(total_bytes * 0.10))


def calculate_preflight(
    total_bytes: int,
    free_bytes: int,
    images: List[LockedImage],
    present_references: Set[str],
) -> PreflightReport:
    missing_compressed = 0
    missing_unpacked = 0
    for img in images:
        if img.reference not in present_references:
            missing_compressed += img.compressed_bytes
            missing_unpacked += img.unpacked_bytes
    reserve = safety_reserve(total_bytes)
    acquisition_cost = missing_compressed + missing_unpacked
    projected_free = free_bytes - acquisition_cost
    allowed = projected_free >= reserve
    return PreflightReport(
        total_bytes=total_bytes,
        free_bytes=free_bytes,
        missing_compressed_bytes=missing_compressed,
        missing_unpacked_bytes=missing_unpacked,
        reserve_bytes=reserve,
        projected_free_bytes=projected_free,
        allowed=allowed,
    )


def cleanup_image_ids(
    managed: Set[str],
    active: Set[str],
    in_use: Set[str],
) -> Set[str]:
    return managed - active - in_use


def inactive_release_names(
    release_names: Set[str],
    active: str,
) -> Set[str]:
    return {name for name in release_names if name != active}


def _read_json(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _write_json(path: str, data: object) -> None:
    tmp = path + ".tmp." + str(os.getpid())
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def _run(cmd: List[str], **kwargs) -> subprocess.CompletedProcess:
    use_capture = "stdout" not in kwargs and "stderr" not in kwargs
    if use_capture:
        kwargs.setdefault("capture_output", True)
    return subprocess.run(cmd, text=True, check=True, **kwargs)


def cmd_resolve_lock(args: argparse.Namespace) -> None:
    lock_path: str = args.lock
    lock = _read_json(lock_path)
    images: Dict[str, dict] = lock.setdefault("images", {})

    for name, info in images.items():
        ref = info["reference"]
        if not DIGEST_PATTERN.match(ref):
            raise SystemExit(f"{name}: reference {ref!r} is not a valid digest reference")

    for name, info in images.items():
        ref = info["reference"]
        print(f"Pulling {name} ({ref})...", file=sys.stderr)
        _run(["docker", "pull", ref])

        print("  inspecting manifest...", file=sys.stderr)
        manifest_str = _run(
            ["docker", "manifest", "inspect", ref],
        ).stdout
        manifest = json.loads(manifest_str)

        if (
            manifest.get("mediaType", "").endswith("manifest.list.v2+json")
            or "manifests" in manifest
        ):
            target = None
            for entry in manifest.get("manifests", []):
                plat = entry.get("platform", {})
                if plat.get("architecture") == "amd64" and plat.get("os") == "linux":
                    target = entry["digest"]
                    break
            if target is None:
                raise SystemExit(f"{name}: no linux/amd64 manifest found in manifest list")
            platform_ref = ref.rsplit("@", 1)[0] + "@" + target
            manifest_str = _run(
                ["docker", "manifest", "inspect", platform_ref],
            ).stdout
            manifest = json.loads(manifest_str)

        compressed = sum(layer.get("size", 0) for layer in manifest.get("layers", []))

        size_str = _run(
            ["docker", "image", "inspect", ref, "--format", "{{.Size}}"],
        ).stdout.strip()
        unpacked = int(size_str)

        info["compressedBytes"] = compressed
        info["unpackedBytes"] = unpacked
        print(f"  compressed={compressed} unpacked={unpacked}", file=sys.stderr)

    _write_json(lock_path, lock)
    print(f"Wrote {lock_path}", file=sys.stderr)


def _secrets_valid() -> bool:
    pg_pass = os.environ.get("FIRECRAWL_POSTGRES_PASSWORD", "")
    bull_key = os.environ.get("FIRECRAWL_BULL_AUTH_KEY", "")
    if len(pg_pass) < 32 or pg_pass == EXAMPLE_POSTGRES_PASSWORD:
        return False
    if len(bull_key) < 32 or bull_key == EXAMPLE_BULL_AUTH_KEY:
        return False
    return True


def cmd_preflight(args: argparse.Namespace) -> None:
    lock_path: str = args.lock
    root: str = args.root
    report_path: str = args.report

    if not _secrets_valid():
        s = os.statvfs(root)
        total = s.f_blocks * s.f_frsize
        free = s.f_bfree * s.f_frsize
        report = PreflightReport(
            total_bytes=total,
            free_bytes=free,
            missing_compressed_bytes=0,
            missing_unpacked_bytes=0,
            reserve_bytes=safety_reserve(total),
            projected_free_bytes=free,
            allowed=False,
        )
        _write_json(report_path, asdict(report))
        raise SystemExit(65)

    lock = _read_json(lock_path)
    images = [
        LockedImage(
            reference=info["reference"],
            compressed_bytes=info.get("compressedBytes", 0),
            unpacked_bytes=info.get("unpackedBytes", 0),
        )
        for info in lock.get("images", {}).values()
    ]

    present: Set[str] = set()
    for img in images:
        try:
            _run(["docker", "image", "inspect", img.reference], stdout=subprocess.DEVNULL)
            present.add(img.reference)
        except subprocess.CalledProcessError:
            pass

    s = os.statvfs(root)
    total = s.f_blocks * s.f_frsize
    free = s.f_bfree * s.f_frsize

    report = calculate_preflight(
        total_bytes=total,
        free_bytes=free,
        images=images,
        present_references=present,
    )

    _write_json(report_path, asdict(report))

    if report.allowed:
        sys.exit(0)
    else:
        sys.exit(65)


def cmd_record_active(args: argparse.Namespace) -> None:
    compose_json: str = args.compose_json
    state_dir: str = args.state_dir

    compose = _read_json(compose_json)
    services = compose.get("services", {})

    active_images: Dict[str, str] = {}
    for svc_name, svc_config in services.items():
        image_ref = svc_config.get("image", "")
        if not image_ref:
            continue
        try:
            inspect_str = _run(
                ["docker", "image", "inspect", image_ref, "--format", "{{.Id}}"],
            ).stdout.strip()
            active_images[svc_name] = inspect_str
        except subprocess.CalledProcessError:
            print(f"warning: {svc_name}: image {image_ref} not found locally", file=sys.stderr)
            active_images[svc_name] = image_ref

    release_sha = os.environ.get("AI_PLANE_RELEASE_SHA", "unknown")

    payload = {
        "release_sha": release_sha,
        "images": active_images,
    }

    os.makedirs(state_dir, exist_ok=True)
    _write_json(os.path.join(state_dir, "active-images.json"), payload)
    print(f"Recorded {len(active_images)} active images for release {release_sha}", file=sys.stderr)


def cmd_record_managed(args: argparse.Namespace) -> None:
    state_dir: str = args.state_dir
    image_ids: List[str] = args.image_ids

    path = os.path.join(state_dir, "managed-images.json")
    try:
        managed = _read_json(path)
    except (FileNotFoundError, json.JSONDecodeError):
        managed = {"image_ids": []}

    existing = set(managed["image_ids"])
    for img_id in image_ids:
        existing.add(img_id)
    managed["image_ids"] = sorted(existing)

    os.makedirs(state_dir, exist_ok=True)
    _write_json(path, managed)
    print(f"Recorded {len(existing)} managed images", file=sys.stderr)


def _active_container_ids() -> Set[str]:
    try:
        result = _run(
            [
                "docker",
                "ps",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={COMPOSE_PROJECT}",
            ],
        )
        return set(filter(None, result.stdout.strip().splitlines()))
    except subprocess.CalledProcessError:
        return set()


def _all_container_image_ids() -> Set[str]:
    ids: Set[str] = set()
    try:
        result = _run(["docker", "ps", "-a", "-q"])
        containers = list(filter(None, result.stdout.strip().splitlines()))
        for cid in containers:
            try:
                img_id = _run(
                    ["docker", "inspect", cid, "--format", "{{.Image}}"],
                ).stdout.strip()
                if img_id:
                    ids.add(img_id)
            except subprocess.CalledProcessError:
                pass
    except subprocess.CalledProcessError:
        pass
    return ids


def _stopped_containers_for_project() -> List[str]:
    try:
        result = _run(
            [
                "docker",
                "ps",
                "-a",
                "-q",
                "--filter",
                f"label=com.docker.compose.project={COMPOSE_PROJECT}",
                "--filter",
                "status=exited",
                "--filter",
                "status=created",
                "--filter",
                "status=dead",
            ],
        )
        cids = list(filter(None, result.stdout.strip().splitlines()))
        stopped: List[str] = []
        for cid in cids:
            try:
                cstate = _run(
                    ["docker", "inspect", cid, "--format", "{{.State.Status}}"],
                ).stdout.strip()
                if cstate in ("exited", "created", "dead"):
                    stopped.append(cid)
            except subprocess.CalledProcessError:
                pass
        return stopped
    except subprocess.CalledProcessError:
        return []


def cmd_cleanup_plan(args: argparse.Namespace) -> None:
    state_dir: str = args.state_dir
    releases_dir: str = args.releases_dir

    active_containers = _active_container_ids()
    all_container_image_ids = _all_container_image_ids()

    path = os.path.join(state_dir, "managed-images.json")
    try:
        managed_data = _read_json(path)
        managed_ids = set(managed_data.get("image_ids", []))
    except (FileNotFoundError, json.JSONDecodeError):
        managed_ids = set()

    path = os.path.join(state_dir, "active-images.json")
    try:
        active_data = _read_json(path)
        active_ids = set(active_data.get("images", {}).values())
    except (FileNotFoundError, json.JSONDecodeError):
        active_ids = set()

    stale_image_ids = cleanup_image_ids(managed_ids, active_ids, all_container_image_ids)

    releases_path = Path(releases_dir)
    if releases_path.is_dir():
        all_releases = {d.name for d in releases_path.iterdir() if d.is_dir()}
    else:
        all_releases = set()

    # remote-release.sh creates the current symlink at $root/current,
    # not inside the releases directory.
    current_symlink = releases_path.parent / "current"
    active_release = ""
    if current_symlink.is_symlink():
        try:
            active_release = os.path.basename(os.readlink(str(current_symlink)))
        except OSError:
            pass

    stale_releases = inactive_release_names(all_releases, active_release)

    plan = {
        "active_container_ids": sorted(active_containers),
        "stopped_container_ids": _stopped_containers_for_project(),
        "stale_image_ids": sorted(stale_image_ids),
        "builder_name": BUILDER_NAME,
        "stale_release_dirs": sorted(stale_releases),
        "active_release": active_release,
    }

    os.makedirs(state_dir, exist_ok=True)
    plan_path = os.path.join(state_dir, "cleanup-plan.json")
    _write_json(plan_path, plan)
    print(f"Cleanup plan written to {plan_path}", file=sys.stderr)
    print(f"  containers to remove: {len(plan['stopped_container_ids'])}", file=sys.stderr)
    print(f"  images to remove: {len(stale_image_ids)}", file=sys.stderr)
    print(f"  releases to remove: {len(stale_releases)}", file=sys.stderr)


def cmd_cleanup(args: argparse.Namespace) -> None:
    state_dir: str = args.state_dir
    releases_dir: str = args.releases_dir

    plan_path = os.path.join(state_dir, "cleanup-plan.json")
    try:
        plan = _read_json(plan_path)
    except FileNotFoundError:
        raise SystemExit("cleanup-plan.json not found; run cleanup-plan first")

    planned_active_containers: Set[str] = set(plan.get("active_container_ids", []))
    planned_active_release: str = plan.get("active_release", "")

    releases_path = Path(releases_dir)

    def _recheck() -> None:
        current_active = _active_container_ids()
        if current_active != planned_active_containers:
            raise SystemExit("active containers changed since planning; aborting cleanup")
        current_symlink = releases_path.parent / "current"
        current_release = ""
        if current_symlink.is_symlink():
            try:
                current_release = os.path.basename(os.readlink(str(current_symlink)))
            except OSError:
                pass
        if current_release != planned_active_release:
            raise SystemExit("active release changed since planning; aborting cleanup")

    for cid in plan.get("stopped_container_ids", []):
        _recheck()
        print(f"Removing container {cid}...", file=sys.stderr)
        subprocess.run(["docker", "rm", cid], capture_output=True, check=False)

    for img_id in plan.get("stale_image_ids", []):
        _recheck()
        print(f"Removing image {img_id}...", file=sys.stderr)
        subprocess.run(["docker", "rmi", img_id], capture_output=True, check=False)

    builder = plan.get("builder_name", BUILDER_NAME)
    _recheck()
    print(f"Pruning builder {builder}...", file=sys.stderr)
    subprocess.run(
        ["docker", "builder", "prune", "--force", "--builder", builder],
        capture_output=True,
        check=False,
    )

    for release_name in plan.get("stale_release_dirs", []):
        _recheck()
        release_path = releases_path / release_name
        if release_path.is_dir():
            print(f"Removing release directory {release_name}...", file=sys.stderr)
            subprocess.run(["rm", "-rf", str(release_path)], check=False)

    print("Cleanup complete", file=sys.stderr)


def main() -> None:
    parser = argparse.ArgumentParser(description="AI-plane Docker artifact management")
    sub = parser.add_subparsers(dest="command", required=True)

    p_resolve = sub.add_parser("resolve-lock", help="Resolve image sizes into lock file")
    p_resolve.add_argument("--lock", required=True)

    p_preflight = sub.add_parser("preflight", help="Check disk space for image acquisition")
    p_preflight.add_argument("--lock", required=True)
    p_preflight.add_argument("--root", default="/")
    p_preflight.add_argument("--report", required=True)

    p_active = sub.add_parser("record-active", help="Record active images from compose")
    p_active.add_argument("--compose-json", required=True)
    p_active.add_argument("--state-dir", default="state")

    p_managed = sub.add_parser("record-managed", help="Record managed image IDs")
    p_managed.add_argument("--state-dir", default="state")
    p_managed.add_argument("image_ids", nargs="+")

    p_cplan = sub.add_parser("cleanup-plan", help="Compute cleanup plan")
    p_cplan.add_argument("--state-dir", default="state")
    p_cplan.add_argument("--releases-dir", required=True)

    p_cleanup = sub.add_parser("cleanup", help="Execute cleanup plan with revalidation")
    p_cleanup.add_argument("--state-dir", default="state")
    p_cleanup.add_argument("--releases-dir", required=True)

    ns = parser.parse_args()

    match ns.command:
        case "resolve-lock":
            cmd_resolve_lock(ns)
        case "preflight":
            cmd_preflight(ns)
        case "record-active":
            cmd_record_active(ns)
        case "record-managed":
            cmd_record_managed(ns)
        case "cleanup-plan":
            cmd_cleanup_plan(ns)
        case "cleanup":
            cmd_cleanup(ns)
        case _:
            parser.print_help()
            raise SystemExit(1)


if __name__ == "__main__":
    main()
