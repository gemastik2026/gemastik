import hashlib
import os
from pathlib import Path
from uuid import UUID
from dataclasses import dataclass

MAX_INPUT_BYTES = 20_971_520
MAX_SESSION_BYTES = 104_857_600


@dataclass(frozen=True)
class TemporaryInput:
    input_id: UUID
    display_name: str
    media_type: str
    byte_size: int
    checksum: str
    path: Path


class TemporaryWorkspace:
    def __init__(self, working_dir: Path, session_id: UUID) -> None:
        self._session_dir = working_dir / str(session_id)
        self._inputs_dir = self._session_dir / "inputs"
        self._outputs_dir = self._session_dir / "outputs"
        self._inputs_dir.mkdir(parents=True, exist_ok=True)
        self._outputs_dir.mkdir(parents=True, exist_ok=True)
        self._total_bytes = 0

    @property
    def input_dir(self) -> Path:
        return self._inputs_dir

    @property
    def output_dir(self) -> Path:
        return self._outputs_dir

    async def add_input(self, display_name: str, data: bytes, media_type: str = "application/octet-stream") -> TemporaryInput:
        if len(data) > MAX_INPUT_BYTES:
            raise ValueError("INPUT_FILE_TOO_LARGE")
        if self._total_bytes + len(data) > MAX_SESSION_BYTES:
            raise ValueError("SESSION_INPUT_LIMIT")
        input_id = UUID(bytes=hashlib.sha256(data[:4096]).digest()[:16])
        dest = self._inputs_dir / str(input_id)
        tmp = dest.with_suffix(".tmp")
        with open(tmp, "xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        tmp.rename(dest)
        self._total_bytes += len(data)
        return TemporaryInput(
            input_id=input_id,
            display_name=display_name,
            media_type=media_type,
            byte_size=len(data),
            checksum=hashlib.sha256(data).hexdigest(),
            path=dest,
        )

    def cleanup(self) -> None:
        import shutil
        shutil.rmtree(self._session_dir, ignore_errors=True)
