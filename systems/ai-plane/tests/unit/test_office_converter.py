import asyncio
import json
from pathlib import Path

import pytest

from app.office import OfficeConverter


@pytest.mark.asyncio
async def test_office_converter_times_out_when_no_result(tmp_path: Path) -> None:
    converter_dir = tmp_path / "converter"
    converter_dir.mkdir(parents=True, exist_ok=True)
    converter = OfficeConverter(tmp_path, converter_dir, poll_interval=0.05, max_polls=2)
    with pytest.raises(TimeoutError):
        await converter.convert(b"fake content", "test.docx")


@pytest.mark.asyncio
async def test_office_converter_reads_successful_result(tmp_path: Path) -> None:
    converter_dir = tmp_path / "converter"
    converter_dir.mkdir(parents=True, exist_ok=True)
    converter = OfficeConverter(tmp_path, converter_dir, poll_interval=0.05, max_polls=10)

    async def simulate_converter() -> None:
        await asyncio.sleep(0.02)
        job_dirs = list(converter_dir.iterdir())
        assert len(job_dirs) == 1
        job_dir = job_dirs[0]
        pdf_bytes = b"%PDF-1.4 fake pdf content"
        output_dir = job_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "result.pdf").write_bytes(pdf_bytes)
        (job_dir / "result.json").write_text(
            json.dumps({"ok": True}),
        )

    task = asyncio.create_task(simulate_converter())
    try:
        converted = await converter.convert(b"fake content", "test.docx")
        assert converted.info.mediaType == "application/pdf"
        assert converted.info.byteSize > 0
        assert converted.body == b"%PDF-1.4 fake pdf content"
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


@pytest.mark.asyncio
async def test_office_converter_raises_on_failed_result(tmp_path: Path) -> None:
    converter_dir = tmp_path / "converter"
    converter_dir.mkdir(parents=True, exist_ok=True)
    converter = OfficeConverter(tmp_path, converter_dir, poll_interval=0.05, max_polls=10)

    async def simulate_failure() -> None:
        await asyncio.sleep(0.02)
        job_dirs = list(converter_dir.iterdir())
        assert len(job_dirs) == 1
        job_dir = job_dirs[0]
        output_dir = job_dir / "output"
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "result.pdf").write_bytes(b"%PDF-1.4 fake")
        (job_dir / "result.json").write_text(
            json.dumps({"ok": False, "stderr": "LibreOffice error", "stdout": ""}),
        )

    task = asyncio.create_task(simulate_failure())
    try:
        with pytest.raises(RuntimeError, match="Office conversion failed"):
            await converter.convert(b"fake content", "test.docx")
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
