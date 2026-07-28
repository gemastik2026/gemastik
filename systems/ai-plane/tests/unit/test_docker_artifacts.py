import math
import re

import pytest

from release.docker_artifacts import (
    LockedImage,
    PreflightReport,
    calculate_preflight,
    cleanup_image_ids,
    inactive_release_names,
    safety_reserve,
)

GIB = 1024 ** 3


def test_reserve_is_greater_of_twenty_gib_or_ten_percent() -> None:
    assert safety_reserve(194 * GIB) == 20 * GIB
    assert safety_reserve(300 * GIB) == 30 * GIB


def test_preflight_counts_only_missing_download_and_unpack_cost() -> None:
    images = [
        LockedImage("api@sha256:" + "a" * 64, 3 * GIB, 5 * GIB),
        LockedImage("redis@sha256:" + "b" * 64, 1 * GIB, 2 * GIB),
    ]
    report = calculate_preflight(
        total_bytes=194 * GIB,
        free_bytes=40 * GIB,
        images=images,
        present_references={images[1].reference},
    )
    assert report.missing_compressed_bytes == 3 * GIB
    assert report.missing_unpacked_bytes == 5 * GIB
    assert report.projected_free_bytes == 32 * GIB
    assert report.allowed is True


def test_cleanup_never_selects_active_in_use_or_unmanaged_images() -> None:
    assert cleanup_image_ids(
        managed={"sha256:old", "sha256:active", "sha256:shared"},
        active={"sha256:active"},
        in_use={"sha256:active", "sha256:shared"},
    ) == {"sha256:old"}


def test_release_cleanup_keeps_only_the_active_directory() -> None:
    assert inactive_release_names(
        {"commit-a", "commit-b", ".extract.123"},
        active="commit-b",
    ) == {"commit-a", ".extract.123"}


SOURCE_PATH = "release/docker_artifacts.py"

FORBIDDEN_PATTERNS = [
    ("docker system prune", "forbidden broad prune"),
    (r"docker\s+image\s+prune(?!\s+--)", "unscoped image prune"),
    ("docker volume", "volume operations forbidden"),
    (r"rm\s+-rf(?!\s+\$\{?RELEASES_DIR\b)", "unscoped recursive deletion"),
]


def test_source_forbids_dangerous_docker_operations() -> None:
    source = open(SOURCE_PATH, encoding="utf-8").read()
    for pattern, hint in FORBIDDEN_PATTERNS:
        matches = re.findall(pattern, source, re.MULTILINE)
        assert not matches, f"{hint}: found {matches!r}"
