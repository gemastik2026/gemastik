import base64

import pytest
from pydantic import ValidationError

from app.creator_sandbox.contracts import (
    MAX_ARGV_AGGREGATE,
    MAX_ARGV_BYTE,
    MAX_ARGV_ITEMS,
    MAX_PACKAGE_BYTES,
    MAX_PACKAGE_FILES,
    CreatorSandboxRequest,
    CreatorSandboxResponse,
    SandboxFile,
    normalize_relative_path,
)

REQUEST_ID = "11111111-1111-4111-8111-111111111111"


def b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def make_request(**overrides) -> CreatorSandboxRequest:
    payload = {
        "request_id": REQUEST_ID,
        "argv": ["python3", "scripts/check.py"],
        "package_files": [
            {"path": "scripts/check.py", "content_base64": b64("print('hi')")}
        ],
    }
    payload.update(overrides)
    return CreatorSandboxRequest.model_validate(payload)


def make_file(path: str, content: str = "data", kind: str = "file") -> dict:
    return {"path": path, "content_base64": b64(content), "kind": kind}


AUTHORITY_KEYS = ["env", "credentials", "network", "mounts", "database", "storage"]


@pytest.mark.parametrize("key", AUTHORITY_KEYS)
def test_request_rejects_authority_keys(key: str) -> None:
    with pytest.raises(ValidationError):
        make_request(**{key: {}})


def test_request_accepts_regular_files_and_argv() -> None:
    request = make_request(
        argv=["node", "scripts/check.js", "--flag"],
        package_files=[make_file("scripts/check.js")],
        input_files=[make_file("inputs/in.txt", "hello")],
    )
    assert request.argv == ["node", "scripts/check.js", "--flag"]
    assert [f.path for f in request.package_files] == ["scripts/check.js"]
    assert [f.path for f in request.input_files] == ["inputs/in.txt"]


def test_file_rejects_unknown_keys() -> None:
    with pytest.raises(ValidationError):
        make_request(
            package_files=[{**make_file("scripts/check.py"), "executable": True}]
        )


@pytest.mark.parametrize("path", [
    "/etc/passwd",
    "C:/windows",
    "scripts/../escape.py",
    "scripts/a/../b.py",
    "a\x00b",
    "scripts//double.py",
    "scripts/",
    "scripts/./dot.py",
    "..",
])
def test_normalize_relative_path_rejects_unsafe_paths(path: str) -> None:
    with pytest.raises(ValueError):
        normalize_relative_path(path)


def test_normalize_relative_path_accepts_safe_paths() -> None:
    assert normalize_relative_path("scripts/check.py") == "scripts/check.py"
    assert normalize_relative_path("SKILL.md") == "SKILL.md"


def test_duplicate_unicode_normalized_paths_are_rejected() -> None:
    with pytest.raises(ValidationError):
        make_request(
            package_files=[
                make_file("scripts/caf\u00e9.py"),  # NFC
                make_file("scripts/cafe\u0301.py"),  # NFD
            ]
        )


def test_declared_symlink_is_rejected() -> None:
    with pytest.raises(ValidationError):
        make_request(package_files=[make_file("scripts/check.py", kind="symlink")])


def test_request_rejects_duplicate_exact_paths() -> None:
    with pytest.raises(ValidationError):
        make_request(
            package_files=[
                make_file("scripts/check.py"),
                make_file("scripts/check.py"),
            ]
        )


def test_argv_item_byte_limit() -> None:
    with pytest.raises(ValidationError):
        make_request(argv=["python3", "scripts/check.py", "x" * (MAX_ARGV_BYTE + 1)])


def test_argv_item_byte_limit_counts_utf8_bytes() -> None:
    with pytest.raises(ValidationError):
        make_request(argv=["python3", "scripts/check.py", "\u00e9" * 2500])


def test_argv_count_limit() -> None:
    with pytest.raises(ValidationError):
        make_request(argv=["python3", "scripts/check.py", *(["a"] * (MAX_ARGV_ITEMS - 1))])


def test_argv_aggregate_limit() -> None:
    item = "y" * (MAX_ARGV_BYTE - 1)
    count = (MAX_ARGV_AGGREGATE // (MAX_ARGV_BYTE - 1)) + 1
    argv = ["python3", "scripts/check.py", *([item] * count)]
    assert sum(len(a) for a in argv) > MAX_ARGV_AGGREGATE
    with pytest.raises(ValidationError):
        make_request(argv=argv)


def test_package_bytes_ceiling() -> None:
    oversized = base64.b64encode(b"z" * (MAX_PACKAGE_BYTES + 1)).decode("ascii")
    with pytest.raises(ValidationError):
        make_request(
            package_files=[
                {"path": "big.bin", "content_base64": oversized, "kind": "file"}
            ]
        )


def test_package_file_count_at_ceiling_is_accepted() -> None:
    request = make_request(
        package_files=[
            make_file(f"scripts/f{i}.py") for i in range(MAX_PACKAGE_FILES)
        ]
    )
    assert len(request.package_files) == MAX_PACKAGE_FILES


def test_package_file_count_ceiling_is_enforced() -> None:
    with pytest.raises(ValidationError):
        make_request(
            package_files=[
                make_file(f"scripts/f{i}.py") for i in range(MAX_PACKAGE_FILES + 1)
            ]
        )


def test_package_and_input_file_count_is_combined() -> None:
    with pytest.raises(ValidationError):
        make_request(
            package_files=[
                make_file(f"scripts/p{i}.py") for i in range(MAX_PACKAGE_FILES - 2)
            ],
            input_files=[
                make_file(f"inputs/i{i}.txt") for i in range(3)
            ],
        )


def test_base64_must_be_strict() -> None:
    with pytest.raises(ValidationError):
        make_request(
            package_files=[
                {"path": "scripts/check.py", "content_base64": "not base64!", "kind": "file"}
            ]
        )
    with pytest.raises(ValidationError):
        make_request(
            package_files=[make_file("scripts/check.py")],
            input_files=[
                {"path": "in.txt", "content_base64": "!!!!", "kind": "file"}
            ],
        )


def test_response_rejects_unknown_keys() -> None:
    with pytest.raises(ValidationError):
        CreatorSandboxResponse.model_validate({
            "request_id": REQUEST_ID,
            "status": "passed",
            "exit_code": 0,
            "stdout": "",
            "stderr": "",
            "error_code": None,
            "secret": "x",
        })


def test_response_status_literal() -> None:
    with pytest.raises(ValidationError):
        CreatorSandboxResponse.model_validate({
            "request_id": REQUEST_ID,
            "status": "hacked",
            "exit_code": 0,
            "stdout": "",
            "stderr": "",
            "error_code": None,
        })
