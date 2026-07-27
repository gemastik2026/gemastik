import hashlib
from unittest.mock import AsyncMock

import pytest

from app.admission import AdmissionController
from app.contracts import ParseJobMetadata
from app.parse_jobs import ParseJobService, canonical_markdown, markdown_statistics

KEY = "f" * 64
BODY = b"Beberapa paragraph panjang tentang kebijakan privasi dan perlindungan data pribadi sesuai dengan peraturan yang berlaku."
CHECKSUM = hashlib.sha256(BODY).hexdigest()
PIPELINE = "d" * 64


def parse_metadata(checksum: str = CHECKSUM) -> ParseJobMetadata:
    return ParseJobMetadata(
        parseJobKey=KEY,
        filename="policy.txt",
        mediaType="text/plain",
        inputChecksum=checksum,
    )


def fake_mineru(markdown_text: str):
    class FakeMinerU:
        async def download_into(self, raw_dir, source_path, upload_name=None):
            (raw_dir / "content.md").write_text(markdown_text)
    return FakeMinerU()


@pytest.mark.asyncio
async def test_completed_parse_never_receives_a_lightrag_instance(tmp_path):
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        office_converter=AsyncMock(),
        mineru_factory=lambda: fake_mineru("# Kebijakan\n\nIsi kebijakan cukup panjang."),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    result = await service.create(KEY, parse_metadata(), BODY)
    await service.wait_for_test_tasks()
    status = await service.status(KEY, result.parseJobKey)
    assert status.status == "completed"
    assert not hasattr(service, "rag")
    assert not hasattr(service, "workspace_cache")


@pytest.mark.asyncio
async def test_parse_job_goes_through_queued_parsing_completed(tmp_path):
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        office_converter=AsyncMock(),
        mineru_factory=lambda: fake_mineru("# Test\n\nContent."),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    result = await service.create(KEY, parse_metadata(), BODY)
    assert result.status == "queued"
    await service.wait_for_test_tasks()
    status = await service.status(KEY, result.parseJobKey)
    assert status.status == "completed"
    assert status.failure is None


@pytest.mark.asyncio
async def test_manifest_includes_quality_statistics(tmp_path):
    mineru_output = "# Heading 1\n\n|a|b|\n|-|-|\n|c|d|\n\n$$E=mc^2$$\n\n> visual: chart"
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        office_converter=AsyncMock(),
        mineru_factory=lambda: fake_mineru(mineru_output),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    pdf_body = b"%PDF-1.4 some pdf content that passes the quality floor minimum length check"
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    pdf_metadata = ParseJobMetadata(
        parseJobKey=KEY,
        filename="doc.pdf",
        mediaType="application/pdf",
        inputChecksum=pdf_checksum,
    )
    result = await service.create(KEY, pdf_metadata, pdf_body)
    await service.wait_for_test_tasks()
    manifest = await service.manifest(KEY, result.parseJobKey)
    assert manifest.statistics.headingCount >= 1
    assert manifest.statistics.tableCount >= 1
    assert manifest.statistics.textLength > 0


@pytest.mark.asyncio
async def test_quality_floor_rejects_almost_empty_output(tmp_path):
    svc = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        office_converter=AsyncMock(),
        mineru_factory=lambda: fake_mineru("   \n\n  \n"),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    short_body = b"short"
    short_checksum = hashlib.sha256(short_body).hexdigest()
    short_metadata = ParseJobMetadata(
        parseJobKey="e" * 64,
        filename="short.txt",
        mediaType="text/plain",
        inputChecksum=short_checksum,
    )
    result = await svc.create("e" * 64, short_metadata, short_body)
    await svc.wait_for_test_tasks()
    status = await svc.status("e" * 64, result.parseJobKey)
    assert status.status == "failed"
    assert status.failure is not None
    assert "QUALITY_FLOOR_NOT_MET" in status.failure.code


@pytest.mark.asyncio
async def test_parse_job_rejected_on_checksum_mismatch(tmp_path):
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        office_converter=AsyncMock(),
        mineru_factory=lambda: fake_mineru("# Content"),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    bad_checksum = "e" * 64  # valid hex but does not match BODY
    bad_metadata = parse_metadata(bad_checksum)
    result = await service.create(KEY, bad_metadata, BODY)
    await service.wait_for_test_tasks()
    status = await service.status(KEY, result.parseJobKey)
    assert status.status == "failed"
    assert status.failure is not None


@pytest.mark.asyncio
async def test_delete_is_idempotent(tmp_path):
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        office_converter=AsyncMock(),
        mineru_factory=lambda: fake_mineru("# Kebijakan"),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    result = await service.create(KEY, parse_metadata(), BODY)
    await service.wait_for_test_tasks()
    deleted = await service.delete(KEY, result.parseJobKey)
    assert deleted.status == "deleted"
    replayed = await service.delete(KEY, result.parseJobKey)
    assert replayed.replayed is True


def test_canonical_markdown_normalizes_lf():
    assert canonical_markdown("a\r\nb\r\nc") == b"a\nb\nc\n"


def test_canonical_markdown_strips_trailing_space():
    assert canonical_markdown("  hello  \n\n") == b"hello\n"


def test_markdown_statistics_counts_headings():
    stats = markdown_statistics("# A\n\n## B\n\n### C")
    assert stats.headingCount == 3


def test_markdown_statistics_counts_tables():
    stats = markdown_statistics("|a|b|\n|-|-|\n|c|d|")
    assert stats.tableCount == 1
