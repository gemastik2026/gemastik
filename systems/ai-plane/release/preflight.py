#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import shutil
import time
from collections.abc import Mapping
from contextlib import suppress
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from pathlib import Path
from typing import Literal, TypedDict
from urllib.parse import urlsplit

logging.basicConfig(level=logging.WARNING, format="%(levelname)s: %(message)s")
log = logging.getLogger("preflight")


class CheckRecord(TypedDict):
    status: Literal["FAIL", "PASS"]
    code: str
    message: str


class PreflightReportBase(TypedDict):
    timestamp: float
    checks: list[CheckRecord]


class PreflightReport(PreflightReportBase):
    all_passed: bool


def fail(code: str, message: str) -> CheckRecord:
    return {"status": "FAIL", "code": code, "message": message}


def pass_check(code: str, message: str) -> CheckRecord:
    return {"status": "PASS", "code": code, "message": message}


def _http_request(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    timeout: int = 10,
) -> tuple[int, bytes]:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or parsed.hostname is None:
        raise ValueError("invalid URL")
    connection_type = HTTPSConnection if parsed.scheme == "https" else HTTPConnection
    connection = connection_type(parsed.hostname, parsed.port, timeout=timeout)
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    try:
        connection.request(method, path, body=data, headers=dict(headers or {}))
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def evaluate_headroom(free_bytes: int, required_bytes: int) -> str | None:
    if free_bytes < required_bytes:
        return "DISK_HEADROOM_INSUFFICIENT"
    return None


def check_disk_headroom(
    ai_plane_home: Path, slot: str, build_allowance: int = 5 * 1024**3
) -> CheckRecord:
    try:
        usage = shutil.disk_usage(str(ai_plane_home))
    except OSError as e:
        return fail("DISK_HEADROOM_ERROR", f"cannot check disk: {e}")
    free = usage.free
    index_slots_dir = ai_plane_home / "data" / "index-slots"
    old_index_size = 0
    old_slot_dir = index_slots_dir / slot
    if old_slot_dir.is_dir():
        for dirpath, _, filenames in os.walk(str(old_slot_dir)):
            for f in filenames:
                with suppress(OSError):
                    old_index_size += (old_slot_dir / dirpath / f).stat().st_size
    required = old_index_size + build_allowance
    if free < required:
        return fail("DISK_HEADROOM_INSUFFICIENT", f"need {required} bytes, have {free} free")
    return pass_check("DISK_HEADROOM", f"{free} free, need {required}")


def check_ollama(ollama_url: str = "http://127.0.0.1:11434") -> CheckRecord:
    url = f"{ollama_url}/api/tags"
    try:
        status, raw = _http_request(url, timeout=10)
        if status != 200:
            return fail("OLLAMA_UNREACHABLE", f"HTTP {status}")
        data = json.loads(raw)
    except (OSError, ValueError, HTTPException) as error:
        return fail("OLLAMA_UNREACHABLE", str(error))
    models = data.get("models", [])
    if not models:
        return fail("OLLAMA_NO_MODELS", "no models in ollama")
    digests = {m["name"]: m.get("digest", "unknown") for m in models}
    return pass_check(
        "OLLAMA", f"reachable, {len(models)} models: {json.dumps(digests, sort_keys=True)}"
    )


def check_gpu_vram(device_id: int = 1) -> CheckRecord:
    try:
        import pynvml

        pynvml.nvmlInit()
        handle = pynvml.nvmlDeviceGetHandleByIndex(device_id)
        info = pynvml.nvmlDeviceGetMemoryInfo(handle)
        free_gb = info.free / 1024**3
        total_gb = info.total / 1024**3
        pct = info.used / info.total * 100
        return pass_check(
            "GPU_VRAM",
            f"GPU {device_id}: {free_gb:.1f}GiB free / {total_gb:.1f}GiB total ({pct:.0f}% used)",
        )
    except ImportError:
        return fail("GPU_VRAM_WARN", "nvidia-ml-py not available, VRAM check skipped")
    except Exception as error:
        return fail("GPU_VRAM_ERROR", f"VRAM check failed: {error}")


def check_http_health(url: str, label: str, timeout: int = 10) -> CheckRecord:
    try:
        status, _ = _http_request(url, timeout=timeout)
        if status >= 400:
            return fail(f"{label}_UNHEALTHY", f"HTTP {status}")
        return pass_check(f"{label}_HEALTH", f"{url} responded: {status}")
    except (OSError, ValueError, HTTPException) as error:
        return fail(f"{label}_UNHEALTHY", str(error))


def check_rerank(url: str = "http://127.0.0.1:8001/v1/rerank") -> CheckRecord:
    payload = json.dumps(
        {
            "model": "BAAI/bge-reranker-v2-m3",
            "query": "what is the capital of France",
            "documents": ["Paris is the capital of France.", "Berlin is the capital of Germany."],
        }
    ).encode()
    try:
        status, raw = _http_request(
            url,
            method="POST",
            data=payload,
            headers={"Content-Type": "application/json"},
            timeout=15,
        )
        if status != 200:
            return fail("RERANK_UNHEALTHY", f"HTTP {status}")
        result = json.loads(raw)
    except (OSError, ValueError, HTTPException) as error:
        return fail("RERANK_UNHEALTHY", str(error))
    results = result.get("results", [])
    if len(results) < 2:
        return fail("RERANK_INSUFFICIENT_RESULTS", f"expected >=2 results, got {len(results)}")
    r0, r1 = results[0]["relevance_score"], results[1]["relevance_score"]
    if r0 <= r1:
        return fail("RERANK_WRONG_ORDER", f"index 0 score {r0} not greater than index 1 score {r1}")
    if not (0 < r0 < float("inf")) or not (0 < r1 < float("inf")):
        return fail("RERANK_NON_FINITE", f"scores not finite: {r0}, {r1}")
    return pass_check("RERANK", f"correct order: [{r0}, {r1}]")


def check_compose_ports(compose_file: Path) -> CheckRecord:
    text = compose_file.read_text()
    published = re.findall(r'ports:\s*\["([^"]+)"\]', text)
    for entry in published:
        if not entry.startswith("127.0.0.1:"):
            return fail("UNEXPECTED_PUBLISHED_PORT", f"port not restricted to 127.0.0.1: {entry}")
    expected = {
        "127.0.0.1:9621:9621",
        "127.0.0.1:${AI_PLANE_ADAPTER_PORT:-9621}:9621",
    }
    actual = set(published)
    unexpected = actual - expected
    if unexpected:
        return fail("UNEXPECTED_PUBLISHED_PORT", f"unexpected port mapping: {unexpected}")
    return pass_check("COMPOSE_PORTS", f"{len(actual)} host ports restricted to 127.0.0.1")


def check_model_store(ai_plane_home: Path) -> CheckRecord:
    models_dir = ai_plane_home / "data" / "models"
    required = ["mineru-pipeline", "bge-reranker-v2-m3"]
    missing = []
    for name in required:
        d = models_dir / name
        if not d.is_dir():
            missing.append(name)
    if missing:
        return fail("MODEL_STORE_MISSING", f"missing model directories: {', '.join(missing)}")
    return pass_check("MODEL_STORE", f"all {len(required)} model directories present")


def check_mineru_gpu_profile(compose_file: Path, lock_file: Path) -> CheckRecord:
    try:
        compose_text = compose_file.read_text()
        lock = json.loads(lock_file.read_text())
        mineru_config = json.loads(
            (compose_file.parent / "mineru" / "mineru-api.json").read_text()
        )
    except (OSError, ValueError) as error:
        return fail("MINERU_PROFILE_UNREADABLE", f"cannot inspect MinerU profile: {error}")
    mineru = lock.get("mineru") if isinstance(lock, dict) else None
    if not isinstance(mineru, dict):
        return fail("MINERU_PROFILE_INVALID", "models lock has no mineru section")
    revision = mineru.get("opendatalab/MinerU-4_models_torch")
    files = mineru.get("files")
    if (
        not isinstance(revision, str)
        or len(revision) != 40
        or not isinstance(files, dict)
        or len(files) != 12
    ):
        return fail("MINERU_PROFILE_INVALID", "torch model lock manifest is invalid")
    model = mineru_config.get("model") if isinstance(mineru_config, dict) else None
    if (
        not isinstance(model, dict)
        or model.get("small_backend") != "torch"
        or model.get("source") != "local"
        or model.get("base_dir") != "/models/mineru-pipeline"
    ):
        return fail("MINERU_PROFILE_INVALID", "mineru-api.json does not select local torch")
    required_fragments = (
        "runtime: nvidia",
        'device_ids: ["1"]',
        "MINERU_DEVICE_MODE: cuda",
        f"/snapshots/{revision}:/models/mineru-pipeline/MinerU-4_models_torch:ro",
        "mineru_gpu_check.py",
    )
    for fragment in required_fragments:
        if fragment not in compose_text:
            return fail("MINERU_PROFILE_INVALID", f"compose missing required setting: {fragment}")
    return pass_check("MINERU_PROFILE", "MinerU Torch CUDA profile and locked mount configured")


def check_mineru_model_files(ai_plane_home: Path, lock_file: Path) -> CheckRecord:
    try:
        lock = json.loads(lock_file.read_text())
        mineru = lock["mineru"]
        revision = mineru["opendatalab/MinerU-4_models_torch"]
        files = mineru["files"]
        snapshot = (
            ai_plane_home / "data" / "models" / "mineru-pipeline" / "snapshots" / revision
        )
        if not snapshot.is_dir():
            return fail("MINERU_SNAPSHOT_MISSING", f"snapshot directory missing: {snapshot}")
        for relative, expected in files.items():
            candidate = snapshot / relative
            if (
                not isinstance(expected, dict)
                or not candidate.is_file()
                or candidate.stat().st_size != expected.get("bytes")
            ):
                return fail("MINERU_SNAPSHOT_INCOMPLETE", f"snapshot file missing: {relative}")
    except (OSError, ValueError, KeyError, TypeError) as error:
        return fail("MINERU_SNAPSHOT_INVALID", f"cannot verify MinerU snapshot: {error}")
    return pass_check("MINERU_SNAPSHOT", f"12 locked files present for revision {revision}")


def check_no_ollama_mutation(report: PreflightReportBase) -> CheckRecord:
    serialized = json.dumps(report)
    forbidden = ["ollama pull", "ollama rm", "systemctl", "/api/pull", "/api/delete"]
    for pattern in forbidden:
        if pattern in serialized:
            return fail("OLLAMA_MUTATION_DETECTED", f"output contains forbidden pattern: {pattern}")
    return pass_check("NO_OLLAMA_MUTATION", "no mutation patterns in output")


def build_report(
    ai_plane_home: Path,
    slot: str,
    compose_file: Path,
    ollama_url: str = "http://127.0.0.1:11434",
    rerank_url: str = "http://127.0.0.1:8001/v1/rerank",
) -> PreflightReport:
    checks = [
        check_disk_headroom(ai_plane_home, slot),
        check_ollama(ollama_url),
        check_gpu_vram(),
        check_http_health("http://127.0.0.1:8000/v1/health", "MINERU_API"),
        check_rerank(rerank_url),
        check_compose_ports(compose_file),
        check_model_store(ai_plane_home),
        check_mineru_gpu_profile(compose_file, compose_file.parent / "models.lock.json"),
        check_mineru_model_files(ai_plane_home, compose_file.parent / "models.lock.json"),
    ]
    report: PreflightReportBase = {"timestamp": time.time(), "checks": checks}
    mutation_check = check_no_ollama_mutation(report)
    report["checks"].append(mutation_check)
    all_passed = all(c["status"] == "PASS" for c in report["checks"])
    return {
        "timestamp": report["timestamp"],
        "checks": report["checks"],
        "all_passed": all_passed,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="AI-plane preflight checks")
    parser.add_argument(
        "--ai-plane-home",
        type=Path,
        default=Path(os.environ.get("AI_PLANE_HOME", str(Path.home() / "gemastik-ai-plane"))),
    )
    parser.add_argument("--slot", default=os.environ.get("AI_PLANE_INDEX_SLOT", "default"))
    parser.add_argument("--compose-file", type=Path, default=Path("compose.yml"))
    args = parser.parse_args()
    report = build_report(
        ai_plane_home=args.ai_plane_home.resolve(),
        slot=args.slot,
        compose_file=args.compose_file.resolve(),
    )
    print(json.dumps(report, indent=2))
    return 0 if report["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
