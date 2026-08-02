from __future__ import annotations

import base64
import binascii
import re
import unicodedata
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_ARGV_ITEMS = 64
MAX_ARGV_BYTE = 4096
MAX_ARGV_AGGREGATE = 32768
MAX_PACKAGE_BYTES = 20 * 1024 * 1024
MAX_PACKAGE_FILES = 5_000
MAX_OUTPUT_BYTES = 1_048_576


def decode_strict_base64(value: str) -> bytes:
    try:
        return base64.b64decode(value.encode("ascii"), validate=True)
    except (binascii.Error, UnicodeEncodeError) as error:
        raise ValueError("content_base64 must be strict base64") from error


def normalize_relative_path(path: str) -> str:
    """Return a normalized relative POSIX path or raise ValueError.

    Rejects absolute paths, traversal, NUL bytes, empty or dot segments, and
    any Windows-style separator tricks. A request can never declare a symlink:
    ``SandboxFile.kind`` only accepts ``"file"``.
    """
    if "\x00" in path:
        raise ValueError("path contains a NUL byte")
    if len(path) == 0 or len(path) > 1024:
        raise ValueError("path length out of bounds")
    if path.startswith("/") or re.match(r"^[a-zA-Z]:[\\/]", path):
        raise ValueError("absolute paths are not allowed")
    for part in re.split(r"[\\/]", path):
        if part in ("", ".", ".."):
            raise ValueError("path must not contain empty, dot, or traversal segments")
    return "/".join(path.split("/"))


class SandboxFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    content_base64: str
    kind: Literal["file"] = "file"

    @field_validator("path")
    @classmethod
    def _validate_path(cls, value: str) -> str:
        normalize_relative_path(value)
        return value

    @field_validator("content_base64")
    @classmethod
    def _validate_base64(cls, value: str) -> str:
        decode_strict_base64(value)
        return value


class CreatorSandboxRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    argv: list[str]
    package_files: list[SandboxFile]
    input_files: list[SandboxFile] = Field(default_factory=list)

    @field_validator("argv")
    @classmethod
    def _validate_argv(cls, value: list[str]) -> list[str]:
        if len(value) < 2:
            raise ValueError("argv requires a runtime and a script path")
        if len(value) > MAX_ARGV_ITEMS:
            raise ValueError("argv cannot exceed 64 items")
        total = 0
        for item in value:
            byte_len = len(item.encode("utf-8"))
            if byte_len > MAX_ARGV_BYTE:
                raise ValueError("argv item cannot exceed 4096 bytes")
            total += byte_len
        if total > MAX_ARGV_AGGREGATE:
            raise ValueError("argv aggregate cannot exceed 32768 bytes")
        return value

    @model_validator(mode="after")
    def _validate_files(self) -> "CreatorSandboxRequest":
        all_files = [*self.package_files, *self.input_files]
        if len(all_files) > MAX_PACKAGE_FILES:
            raise ValueError("package and input files cannot exceed 5000 files")
        total = sum(len(decode_strict_base64(f.content_base64)) for f in all_files)
        if total > MAX_PACKAGE_BYTES:
            raise ValueError("package and input files cannot exceed 20 MiB aggregate")
        seen: set[str] = set()
        for file in all_files:
            normalized = unicodedata.normalize("NFC", normalize_relative_path(file.path))
            if normalized in seen:
                raise ValueError("duplicate normalized path")
            seen.add(normalized)
        return self


class CreatorSandboxResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    status: Literal["passed", "failed", "unavailable"]
    exit_code: int | None
    stdout: str
    stderr: str
    error_code: str | None
