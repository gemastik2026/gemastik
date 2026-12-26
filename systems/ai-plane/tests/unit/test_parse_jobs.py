import asyncio
import base64
import hashlib
import io
import time
import zipfile
from pathlib import Path

import pytest
from pypdf import PdfWriter

from app.admission import AdmissionController
from app.contracts import DocumentMediaType, ParseJobMetadata, ParseJobResponse, ParseProfile
from app.parse_jobs import MinerUClient, ParseJobService, canonical_markdown, markdown_statistics

KEY = "f" * 64
BODY = b"Beberapa paragraph panjang tentang kebijakan privasi dan perlindungan data pribadi sesuai dengan peraturan yang berlaku."
CHECKSUM = hashlib.sha256(BODY).hexdigest()
PIPELINE = "d" * 64
TERMINAL_PARSE_STATUSES = frozenset({"completed", "failed", "deleted"})
PARSE_SETTLE_TIMEOUT_SECONDS = 10.0


async def wait_for_parse_job(
    service: ParseJobService,
    workspace: str,
    parse_job_key: str,
) -> ParseJobResponse:
    timeout = PARSE_SETTLE_TIMEOUT_SECONDS
    deadline = time.monotonic() + timeout
    task_name = f"parse:{parse_job_key}"
    delay = 0.001
    while True:
        response = await service.status(workspace, parse_job_key)
        pending = [
            task
            for task in tuple(service.background_tasks)
            if task.get_name() == task_name and not task.done()
        ]
        if response.status in TERMINAL_PARSE_STATUSES and not pending:
            return response
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise AssertionError(
                f"parse job {parse_job_key} did not settle within {timeout}s: {response.status}"
            )
        if pending:
            try:
                await asyncio.wait_for(
                    asyncio.shield(asyncio.gather(*pending, return_exceptions=True)),
                    timeout=remaining,
                )
            except TimeoutError as error:
                raise AssertionError(
                    f"parse job {parse_job_key} task did not finish within {timeout}s"
                ) from error
        else:
            await asyncio.sleep(min(delay, remaining))
            delay = min(delay * 2, 0.05)


def parse_metadata(
    checksum: str = CHECKSUM,
    *,
    filename: str = "policy.txt",
    media_type: DocumentMediaType = "text/plain",
    parse_profile: ParseProfile = "knowledge",
) -> ParseJobMetadata:
    return ParseJobMetadata(
        parseJobKey=KEY,
        filename=filename,
        mediaType=media_type,
        inputChecksum=checksum,
        parseProfile=parse_profile,
    )


def fake_mineru(markdown_text: str) -> MinerUClient:
    class FakeMinerU:
        async def download_into(
            self,
            raw_dir: Path,
            source_path: Path,
            upload_name: str | None = None,
        ) -> None:
            (raw_dir / "content.md").write_text(markdown_text)

    return FakeMinerU()


def valid_pdf() -> bytes:
    output = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=10, height=10)
    writer.write(output)
    return output.getvalue()


def test_default_pdf_image_limit_covers_fragmented_word_exports(
    tmp_path: Path,
) -> None:
    service = ParseJobService(root=tmp_path, admission=AdmissionController())

    assert service.max_pages == 2000
    assert service.max_images == 3000


@pytest.mark.asyncio
async def test_completed_parse_never_receives_a_lightrag_instance(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def forbidden_lightrag_factory(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("parse job must not create a LightRAG instance")

    def forbidden_workspace_cache(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("parse job must not create a workspace cache")

    monkeypatch.setattr("app.models.create_lightrag", forbidden_lightrag_factory)
    monkeypatch.setattr("app.instances.WorkspaceCache", forbidden_workspace_cache)
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=lambda: fake_mineru("# Kebijakan\n\nIsi kebijakan cukup panjang."),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    result = await service.create(KEY, parse_metadata(), BODY)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)
    assert status.status == "completed"
    assert status.failure is None
    manifest = await service.manifest(KEY, result.parseJobKey)
    assert manifest.inputChecksum == CHECKSUM
    artifact_path, media_type = await service.artifact(KEY, result.parseJobKey, "markdown")
    assert media_type == "text/markdown; charset=utf-8"
    assert artifact_path.read_bytes() == canonical_markdown(BODY.decode())


@pytest.mark.asyncio
async def test_parse_job_goes_through_queued_parsing_completed(
    tmp_path: Path,
) -> None:
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=lambda: fake_mineru("# Test\n\nContent."),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    result = await service.create(KEY, parse_metadata(), BODY)
    assert result.status == "queued"
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)
    assert status.status == "completed"
    assert status.failure is None


@pytest.mark.asyncio
async def test_manifest_includes_quality_statistics(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mineru_output = "# Heading 1\n\n|a|b|\n|-|-|\n|c|d|\n\n$$E=mc^2$$\n\n> visual: chart"
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=lambda: fake_mineru(mineru_output),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    pdf_body = valid_pdf()
    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    pdf_metadata = ParseJobMetadata(
        parseJobKey=KEY,
        filename="doc.pdf",
        mediaType="application/pdf",
        inputChecksum=pdf_checksum,
    )
    result = await service.create(KEY, pdf_metadata, pdf_body)
    await wait_for_parse_job(service, KEY, result.parseJobKey)
    manifest = await service.manifest(KEY, result.parseJobKey)
    assert manifest.statistics.headingCount >= 1
    assert manifest.statistics.tableCount >= 1
    assert manifest.statistics.textLength > 0


@pytest.mark.asyncio
async def test_pdf_pipeline_failure_does_not_fallback_to_hybrid(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_body = valid_pdf()
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    calls: list[str] = []

    class HybridMinerU:
        async def download_into(
            self,
            raw_dir: Path,
            source_path: Path,
            upload_name: str | None = None,
        ) -> None:
            calls.append("hybrid")
            raise AssertionError("pipeline parsing must not start the hybrid client")

    class FailingPipelineMinerU:
        parser_version = "mineru-pipeline-fast-v1"

        async def download_into(
            self,
            raw_dir: Path,
            source_path: Path,
            upload_name: str | None = None,
        ) -> None:
            calls.append("pipeline")
            raise RuntimeError("pipeline unavailable")

    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=HybridMinerU,
        fast_mineru_factory=FailingPipelineMinerU,
        prefer_fast_pdf=True,
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        pdf_checksum,
        filename="struktur.pdf",
        media_type="application/pdf",
    )

    result = await service.create(KEY, metadata, pdf_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "failed"
    assert status.failure is not None
    assert status.failure.retryable is True
    assert calls == ["pipeline"]


@pytest.mark.asyncio
async def test_production_pdf_profile_uses_mineru_pipeline_before_hybrid(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_body = valid_pdf()
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    calls: list[str] = []

    class HybridMinerU:
        async def download_into(
            self,
            raw_dir: Path,
            source_path: Path,
            upload_name: str | None = None,
        ) -> None:
            calls.append("hybrid")
            raise AssertionError("production PDFs should not start hybrid first")

    class PipelineMinerU:
        parser_version = "mineru-pipeline-fast-v1"

        async def download_into(
            self,
            raw_dir: Path,
            source_path: Path,
            upload_name: str | None = None,
        ) -> None:
            calls.append("pipeline")
            (raw_dir / "content.md").write_text(
                "# Masterplan\n\nHasil OCR MinerU pipeline untuk dokumen PDF yang cukup panjang."
            )

    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=HybridMinerU,
        fast_mineru_factory=PipelineMinerU,
        prefer_fast_pdf=True,
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        pdf_checksum,
        filename="masterplan.pdf",
        media_type="application/pdf",
    )

    result = await service.create(KEY, metadata, pdf_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "completed"
    assert calls == ["pipeline"]
    manifest = await service.manifest(KEY, result.parseJobKey)
    assert manifest.parserVersion == "mineru-pipeline-fast-v1"


@pytest.mark.asyncio
async def test_chat_fast_profile_uses_the_non_vlm_mineru_factory(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_body = valid_pdf()
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    calls: list[str] = []

    def full_mineru() -> MinerUClient:
        calls.append("knowledge")
        return fake_mineru(
            "# Full parser\n\nThis is the knowledge pipeline output with enough text."
        )

    def fast_mineru() -> MinerUClient:
        calls.append("chat-fast")
        return fake_mineru("# Fast parser\n\nThis is the chat pipeline output with enough text.")

    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=full_mineru,
        fast_mineru_factory=fast_mineru,
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        pdf_checksum,
        filename="chat.pdf",
        media_type="application/pdf",
        parse_profile="chat-fast",
    )

    result = await service.create(KEY, metadata, pdf_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "completed"
    assert calls == ["chat-fast"]
    assert (await service.artifact(KEY, result.parseJobKey, "markdown"))[0].read_text() == (
        "# Fast parser\n\nThis is the chat pipeline output with enough text.\n"
    )


@pytest.mark.asyncio
async def test_knowledge_image_appends_visual_description_to_ocr_markdown(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    image_body = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk"
        "YAAAAAYAAjCB0C8AAAAASUVORK5CYII="
    )
    image_checksum = hashlib.sha256(image_body).hexdigest()
    calls: list[str] = []

    def ocr_mineru() -> MinerUClient:
        calls.append("ocr")
        return fake_mineru("# OCR\n\nTeks yang terbaca dari gambar.")

    class VisualDescription:
        async def describe(self, body: bytes, media_type: str) -> str:
            calls.append(f"visual:{len(body)}:{media_type}")
            return "Infografis biru yang menjelaskan alur permohonan informasi PPID."

    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "image/png",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=lambda: fake_mineru("full parser should not be selected"),
        fast_mineru_factory=ocr_mineru,
        visual_description_factory=VisualDescription,
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        image_checksum,
        filename="diagram.png",
        media_type="image/png",
        parse_profile="knowledge",
    )

    result = await service.create(KEY, metadata, image_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "completed"
    markdown = (await service.artifact(KEY, result.parseJobKey, "markdown"))[0].read_text()
    assert "## Deskripsi visual" in markdown
    assert "Visual: Infografis biru" in markdown
    assert markdown_statistics(markdown).visualDescriptionCount == 1
    assert calls == ["ocr", "visual:68:image/png"]


@pytest.mark.asyncio
async def test_office_parse_forwards_original_bytes_to_mineru(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    media_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr("word/document.xml", b"<document/>")
    body = output.getvalue()
    observed: dict[str, object] = {}

    class CapturingMinerU:
        async def download_into(
            self,
            raw_dir: Path,
            source_path: Path,
            upload_name: str | None = None,
        ) -> None:
            observed["body"] = source_path.read_bytes()
            observed["suffix"] = source_path.suffix
            observed["upload_name"] = upload_name
            (raw_dir / "content.md").write_text(
                "# Office\n\nKonten Office diteruskan langsung ke MinerU."
            )

    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: media_type,
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=CapturingMinerU,
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = ParseJobMetadata(
        parseJobKey=KEY,
        filename="policy.docx",
        mediaType=media_type,
        inputChecksum=hashlib.sha256(body).hexdigest(),
    )

    result = await service.create(KEY, metadata, body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "completed"
    assert observed == {
        "body": body,
        "suffix": ".docx",
        "upload_name": f"{KEY}.docx",
    }
    manifest = await service.manifest(KEY, result.parseJobKey)
    assert manifest.canonicalMediaType == "application/pdf"
    assert manifest.artifacts.derivative is None


@pytest.mark.asyncio
async def test_quality_floor_rejects_almost_empty_output(tmp_path: Path) -> None:
    svc = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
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
    status = await wait_for_parse_job(svc, "e" * 64, result.parseJobKey)
    assert status.status == "failed"
    assert status.failure is not None
    assert "QUALITY_FLOOR_NOT_MET" in status.failure.code


@pytest.mark.asyncio
async def test_quality_floor_rejects_pdf_output_with_only_image_references(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_body = valid_pdf()
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    image_only_markdown = (
        "SI408 – Software Testing Module Designation and Responsible Lecturer\n\n"
        "![](images/page-1.jpg)\n\n"
        '<img src="images/page-2.jpg" alt="">\n\n'
        "![Page 3][page-three]\n\n"
        '[page-three]: images/page-3.jpg "Page scan"\n'
    )
    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        fast_mineru_factory=lambda: fake_mineru(image_only_markdown),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        pdf_checksum,
        filename="75 SI408 – Software Testing (1).pdf",
        media_type="application/pdf",
        parse_profile="chat-fast",
    )

    result = await service.create(KEY, metadata, pdf_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)
    assert status.status == "failed"
    assert status.failure is not None
    assert status.failure.code == "QUALITY_FLOOR_NOT_MET"


@pytest.mark.asyncio
async def test_quality_floor_accepts_pdf_table_content_alongside_images(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_body = valid_pdf()
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    table_markdown = (
        "# SI408 – Software Testing\n\n"
        "| Module field | Value |\n"
        "| --- | --- |\n"
        "| Person responsible for the module | "
        "Dr. Indra Kharisma Raharjana, S.Kom., M.T. |\n\n"
        "![](images/page-1.jpg)\n"
    )
    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        fast_mineru_factory=lambda: fake_mineru(table_markdown),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        pdf_checksum,
        filename="software-testing.pdf",
        media_type="application/pdf",
        parse_profile="chat-fast",
    )

    result = await service.create(KEY, metadata, pdf_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "completed"
    artifact_path, _ = await service.artifact(KEY, result.parseJobKey, "markdown")
    assert "Dr. Indra Kharisma Raharjana, S.Kom., M.T." in artifact_path.read_text()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("filename", "markdown_text", "expected_text"),
    [
        (
            "software-testing.pdf",
            "![](images/a.jpg) The responsible lecturer is explicitly named in "
            "this readable sentence. ![](images/b.jpg)\n",
            "responsible lecturer is explicitly named",
        ),
        (
            "software-testing.pdf",
            "This substantive paragraph explains the responsible lecturer and "
            "contains enough readable document context for the agent.\n\n"
            "![](images/page-1.jpg)\n",
            "substantive paragraph explains",
        ),
        (
            "policy.pdf",
            "This policy explains retention periods, responsible officers, and "
            "the complete appeal procedure.\n\n"
            "![](images/page.jpg)\n",
            "policy explains retention periods",
        ),
        (
            "software-testing.pdf",
            "Software testing helps teams detect defects early and provides "
            "enough readable context to answer the user accurately.\n\n"
            "![](images/page.jpg)\n",
            "helps teams detect defects early",
        ),
    ],
)
async def test_quality_floor_preserves_substantive_prose_near_pdf_images(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
    markdown_text: str,
    expected_text: str,
) -> None:
    pdf_body = valid_pdf()
    pdf_checksum = hashlib.sha256(pdf_body).hexdigest()
    monkeypatch.setattr(
        "app.documents.magic.from_buffer",
        lambda *_args, **_kwargs: "application/pdf",
    )
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        fast_mineru_factory=lambda: fake_mineru(markdown_text),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    metadata = parse_metadata(
        pdf_checksum,
        filename=filename,
        media_type="application/pdf",
        parse_profile="chat-fast",
    )

    result = await service.create(KEY, metadata, pdf_body)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)

    assert status.status == "completed"
    artifact_path, _ = await service.artifact(KEY, result.parseJobKey, "markdown")
    assert expected_text in artifact_path.read_text()


@pytest.mark.asyncio
async def test_parse_job_rejected_on_checksum_mismatch(tmp_path: Path) -> None:
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=lambda: fake_mineru("# Content"),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    bad_checksum = "e" * 64
    bad_metadata = parse_metadata(bad_checksum)
    result = await service.create(KEY, bad_metadata, BODY)
    status = await wait_for_parse_job(service, KEY, result.parseJobKey)
    assert status.status == "failed"
    assert status.failure is not None


@pytest.mark.asyncio
async def test_delete_is_idempotent(tmp_path: Path) -> None:
    service = ParseJobService(
        root=tmp_path,
        admission=AdmissionController(),
        mineru_factory=lambda: fake_mineru("# Kebijakan"),
        pipeline_version=PIPELINE,
        ttl_seconds=3600,
    )
    result = await service.create(KEY, parse_metadata(), BODY)
    await wait_for_parse_job(service, KEY, result.parseJobKey)
    deleted = await service.delete(KEY, result.parseJobKey)
    assert deleted.status == "deleted"
    replayed = await service.delete(KEY, result.parseJobKey)
    assert replayed.replayed is True


def test_canonical_markdown_normalizes_lf() -> None:
    assert canonical_markdown("a\r\nb\r\nc") == b"a\nb\nc\n"


def test_canonical_markdown_strips_trailing_space() -> None:
    assert canonical_markdown("  hello  \n\n") == b"hello\n"


def test_markdown_statistics_counts_headings() -> None:
    stats = markdown_statistics("# A\n\n## B\n\n### C")
    assert stats.headingCount == 3


def test_markdown_statistics_counts_tables() -> None:
    stats = markdown_statistics("|a|b|\n|-|-|\n|c|d|")
    assert stats.tableCount == 1
