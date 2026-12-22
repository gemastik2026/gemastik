#!/usr/bin/env python3

import argparse
import asyncio
import json
import math
import os
import re
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import NamedTuple, TypedDict

GIB = 1024**3
COMPOSE_PROJECT = "faishal-gemastik-ai-plane"
BUILDER_NAME = "gemastik-ai-plane-builder"
POSTGRES_PLACEHOLDER_VALUE = "replace-with-at-least-32-random-characters"
BULL_AUTH_PLACEHOLDER_VALUE = "replace-with-a-different-32-character-random-secret"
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


class Arguments(argparse.Namespace):
    command: str
    lock: str
    root: str
    report: str
    compose_json: str
    state_dir: str
    releases_dir: str
    image_ids: list[str]


class ActiveImagesPayload(TypedDict):
    release_sha: str
    images: dict[str, str]


class ManagedImages(TypedDict):
    image_ids: list[str]


class CleanupPlan(TypedDict):
    active_container_ids: list[str]
    stopped_container_ids: list[str]
    stale_image_ids: list[str]
    builder_name: str
    stale_release_dirs: list[str]
    active_release: str


def safety_reserve(total_bytes: int) -> int:
    return max(20 * GIB, math.ceil(total_bytes * 0.10))


def calculate_preflight(
    total_bytes: int,
    free_bytes: int,
    images: list[LockedImage],
    present_references: set[str],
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
    managed: set[str],
    active: set[str],
    in_use: set[str],
) -> set[str]:
    return managed - active - in_use


def inactive_release_names(
    release_names: set[str],
    active: str,
) -> set[str]:
    return {name for name in release_names if name != active}


def _record(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return {key: item for key, item in value.items() if isinstance(key, str)}


def _read_json(path: str) -> dict[str, object]:
    with open(path, encoding="utf-8") as stream:
        return _record(json.load(stream))


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        raise ValueError("Expected a JSON array")
    return [_string(item) for item in value]


def _string(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("Expected a string")
    return value


def _size(value: object) -> int:
    if type(value) is not int or value < 0:
        raise ValueError("Expected an image size in bytes")
    return value


def _image_entries(lock: dict[str, object]) -> dict[str, dict[str, object]]:
    return {name: _record(value) for name, value in _record(lock.get("images", {})).items()}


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


class CommandResult(NamedTuple):
    args: list[str]
    returncode: int
    stdout: str
    stderr: str


async def _run_async(cmd: list[str], *, check: bool, capture_stdout: bool) -> CommandResult:
    executable = shutil.which("docker")
    if executable is None or cmd[0] != "docker" or len(cmd) < 2:
        raise FileNotFoundError(cmd[0] if cmd else "docker")
    subcommand = cmd[1]
    stdout_target = asyncio.subprocess.PIPE if capture_stdout else asyncio.subprocess.DEVNULL
    if subcommand == "pull":
        process = await asyncio.create_subprocess_exec(
            executable, "pull", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "manifest":
        process = await asyncio.create_subprocess_exec(
            executable, "manifest", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "image":
        process = await asyncio.create_subprocess_exec(
            executable, "image", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "ps":
        process = await asyncio.create_subprocess_exec(
            executable, "ps", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "inspect":
        process = await asyncio.create_subprocess_exec(
            executable, "inspect", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "rm":
        process = await asyncio.create_subprocess_exec(
            executable, "rm", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "rmi":
        process = await asyncio.create_subprocess_exec(
            executable, "rmi", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    elif subcommand == "builder":
        process = await asyncio.create_subprocess_exec(
            executable, "builder", *cmd[2:], stdout=stdout_target, stderr=asyncio.subprocess.PIPE
        )
    else:
        raise ValueError(f"Perintah docker tidak didukung: {subcommand}")
    stdout, stderr = await process.communicate()
    result = CommandResult(
        cmd,
        process.returncode or 0,
        (stdout or b"").decode("utf-8", errors="replace"),
        (stderr or b"").decode("utf-8", errors="replace"),
    )
    if check and result.returncode:
        raise subprocess.CalledProcessError(result.returncode, cmd, result.stdout, result.stderr)
    return result


def _run(cmd: list[str], *, stdout: int = subprocess.PIPE) -> CommandResult:
    return asyncio.run(_run_async(cmd, check=True, capture_stdout=stdout != subprocess.DEVNULL))


def _run_unchecked(cmd: list[str]) -> CommandResult:
    return asyncio.run(_run_async(cmd, check=False, capture_stdout=True))


def cmd_resolve_lock(args: Arguments) -> None:
    lock_path: str = args.lock
    lock = _read_json(lock_path)
    images = _image_entries(lock)
    lock["images"] = images

    for name, info in images.items():
        ref = _string(info["reference"])
        if not DIGEST_PATTERN.match(ref):
            raise SystemExit(f"{name}: reference {ref!r} is not a valid digest reference")

    for name, info in images.items():
        ref = _string(info["reference"])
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
    if len(pg_pass) < 32 or pg_pass == POSTGRES_PLACEHOLDER_VALUE:
        return False
    return len(bull_key) >= 32 and bull_key != BULL_AUTH_PLACEHOLDER_VALUE


def cmd_preflight(args: Arguments) -> None:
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
            reference=_string(info["reference"]),
            compressed_bytes=_size(info.get("compressedBytes", 0)),
            unpacked_bytes=_size(info.get("unpackedBytes", 0)),
        )
        for info in _image_entries(lock).values()
    ]

    present: set[str] = set()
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


def cmd_record_active(args: Arguments) -> None:
    compose_json: str = args.compose_json
    state_dir: str = args.state_dir

    services = _record(_read_json(compose_json)["services"])

    active_images: dict[str, str] = {}
    for svc_name, svc_config in services.items():
        image_ref = _string(_record(svc_config).get("image", ""))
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

    payload: ActiveImagesPayload = {
        "release_sha": release_sha,
        "images": active_images,
    }

    os.makedirs(state_dir, exist_ok=True)
    _write_json(os.path.join(state_dir, "active-images.json"), payload)
    print(f"Recorded {len(active_images)} active images for release {release_sha}", file=sys.stderr)


def cmd_record_managed(args: Arguments) -> None:
    state_dir: str = args.state_dir
    image_ids: list[str] = args.image_ids

    path = os.path.join(state_dir, "managed-images.json")
    managed: ManagedImages
    try:
        managed = {"image_ids": _strings(_read_json(path)["image_ids"])}
    except (FileNotFoundError, json.JSONDecodeError):
        managed = {"image_ids": []}

    existing = set(managed["image_ids"])
    for img_id in image_ids:
        existing.add(img_id)
    managed["image_ids"] = sorted(existing)

    os.makedirs(state_dir, exist_ok=True)
    _write_json(path, managed)
    print(f"Recorded {len(existing)} managed images", file=sys.stderr)


def _active_container_ids() -> set[str]:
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


def _all_container_image_ids() -> set[str]:
    ids: set[str] = set()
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


def _stopped_containers_for_project() -> list[str]:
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
        stopped: list[str] = []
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


def cmd_cleanup_plan(args: Arguments) -> None:
    state_dir: str = args.state_dir
    releases_dir: str = args.releases_dir

    active_containers = _active_container_ids()
    all_container_image_ids = _all_container_image_ids()

    path = os.path.join(state_dir, "managed-images.json")
    try:
        managed_ids = set(_strings(_read_json(path)["image_ids"]))
    except (FileNotFoundError, json.JSONDecodeError):
        managed_ids = set()

    path = os.path.join(state_dir, "active-images.json")
    try:
        active_ids = {_string(value) for value in _record(_read_json(path)["images"]).values()}
    except (FileNotFoundError, json.JSONDecodeError):
        active_ids = set()

    stale_image_ids = cleanup_image_ids(managed_ids, active_ids, all_container_image_ids)

    releases_path = Path(releases_dir)
    if releases_path.is_dir():
        all_releases = {d.name for d in releases_path.iterdir() if d.is_dir()}
    else:
        all_releases = set()

    current_symlink = releases_path.parent / "current"
    active_release = ""
    if current_symlink.is_symlink():
        try:
            active_release = os.path.basename(os.readlink(str(current_symlink)))
        except OSError:
            pass

    stale_releases = inactive_release_names(all_releases, active_release)

    plan: CleanupPlan = {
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


def cmd_cleanup(args: Arguments) -> None:
    state_dir: str = args.state_dir
    releases_dir: str = args.releases_dir

    plan_path = os.path.join(state_dir, "cleanup-plan.json")
    try:
        data = _read_json(plan_path)
        plan: CleanupPlan = {
            "active_container_ids": _strings(data["active_container_ids"]),
            "stopped_container_ids": _strings(data["stopped_container_ids"]),
            "stale_image_ids": _strings(data["stale_image_ids"]),
            "builder_name": _string(data["builder_name"]),
            "stale_release_dirs": _strings(data["stale_release_dirs"]),
            "active_release": _string(data["active_release"]),
        }
    except FileNotFoundError as error:
        raise SystemExit("cleanup-plan.json not found; run cleanup-plan first") from error

    planned_active_containers: set[str] = set(plan.get("active_container_ids", []))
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

    failed_codes: list[int] = []
    for cid in plan.get("stopped_container_ids", []):
        _recheck()
        print(f"Removing container {cid}...", file=sys.stderr)
        result = _run_unchecked(["docker", "rm", cid])
        if result.returncode != 0:
            print(f"Failed to remove container {cid} (exit {result.returncode})", file=sys.stderr)
            failed_codes.append(result.returncode)

    for img_id in plan.get("stale_image_ids", []):
        _recheck()
        print(f"Removing image {img_id}...", file=sys.stderr)
        result = _run_unchecked(["docker", "rmi", img_id])
        if result.returncode != 0:
            print(f"Failed to remove image {img_id} (exit {result.returncode})", file=sys.stderr)
            failed_codes.append(result.returncode)

    builder = plan.get("builder_name", BUILDER_NAME)
    _recheck()
    print(f"Pruning builder {builder}...", file=sys.stderr)
    result = _run_unchecked(["docker", "builder", "prune", "--force", "--builder", builder])
    if result.returncode != 0:
        print(f"Failed to prune builder {builder} (exit {result.returncode})", file=sys.stderr)
        failed_codes.append(result.returncode)

    for release_name in plan.get("stale_release_dirs", []):
        _recheck()
        release_path = releases_path / release_name
        if (
            not release_name
            or release_name in {".", "..", planned_active_release}
            or release_path.is_symlink()
            or release_path.resolve().parent != releases_path.resolve()
        ):
            raise SystemExit("Invalid release directory in cleanup plan")
        if release_path.is_dir():
            print(f"Removing release directory {release_name}...", file=sys.stderr)
            try:
                shutil.rmtree(release_path)
            except OSError as error:
                print(
                    f"Failed to remove release directory {release_name}: {error}", file=sys.stderr
                )
                failed_codes.append(1)

    if failed_codes:
        raise SystemExit(failed_codes[0])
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

    ns = parser.parse_args(namespace=Arguments())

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
