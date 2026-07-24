# Firecrawl Multimodal AI Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the existing LightRAG adapter for PNG/JPEG/WebP and safely convert DOCX/XLSX/PPTX to PDF before MinerU/VLM processing, while preserving the original platform artifact for citations.

**Architecture:** The adapter contract accepts the original media type and bytes. Images are inspected in-process and passed to LightRAG; Office ZIP containers are inspected for active/external content, copied into an opaque filesystem job, and converted by a separate networkless LibreOffice polling service. Only the PDF derivative reaches MinerU, while document identity stays bound to the original candidate/serving document key.

**Tech Stack:** Python 3.13, FastAPI, Pydantic 2, Pillow, python-magic, pypdf, LibreOffice headless, LightRAG/MultimodalLightRAG, MinerU, Pytest, Docker Compose.

## Global Constraints

- Accepted new media are exactly PNG, JPEG, WebP, DOCX, XLSX, and PPTX.
- Media type, magic bytes, size, pages, images, pixels, archive expansion, encryption, active content, external relationships, and parser time are bounded.
- Office macros, scripts, remote templates, external resource retrieval, and active content fail closed.
- The converter has `network_mode: none`, runs non-root, has a read-only root filesystem, and writes only its opaque job directory.
- Citations and downloads continue to identify the original artifact and source URL.
- Candidate and serving ingestion continue to share the existing one-ingestion admission limit and query priority.
- The authenticated adapter adds one read-only derivative route; it uses the existing signed workspace/document boundary and never exposes a filesystem path.

---

### Task 1: Extend the cross-language media contract

**Files:**
- Modify: `contracts/lightrag-adapter-v1.openapi.yaml`
- Modify: `systems/ai-plane/app/contracts.py`
- Modify: `systems/platform/web/lib/lightrag/contracts.ts`
- Modify: `systems/platform/web/lib/lightrag/lifecycle.ts`
- Modify: `systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts`
- Modify: `systems/ai-plane/tests/contract/test_openapi_contract.py`
- Modify: `systems/platform/web/lib/lightrag/client.ts`

**Interfaces:**
- Consumes: existing `DocumentMetadata.mediaType`.
- Produces: shared `AdapterMediaType` with 11 exact values and
  `GET /v1/workspaces/{workspaceKey}/documents/{documentKey}/derivative`.

- [ ] **Step 1: Write failing contract assertions**

Add to the TypeScript contract test:

```typescript
it("accepts approved image and Office originals only", () => {
  const contract = YAML.parse(readFileSync(contractPath, "utf8"));
  expect(contract.components.schemas.DocumentMetadata.properties.mediaType.enum).toEqual([
    "application/pdf",
    "text/plain",
    "text/markdown",
    "text/x-markdown",
    "text/html",
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ]);
});

it("exposes only the signed read-only Office derivative route", () => {
  const contract = YAML.parse(readFileSync(contractPath, "utf8"));
  const route = contract.paths[
    "/v1/workspaces/{workspaceKey}/documents/{documentKey}/derivative"
  ];
  expect(Object.keys(route)).toEqual(["get"]);
  expect(route.get.responses["200"].content["application/pdf"]).toBeDefined();
});
```

Add to `systems/ai-plane/tests/contract/test_openapi_contract.py`:

```python
def test_media_contract_matches_python_model(openapi_contract) -> None:
    media = openapi_contract["components"]["schemas"]["DocumentMetadata"]["properties"]["mediaType"]["enum"]
    for value in media:
        DocumentMetadata(
            documentKey="a" * 64,
            filename="opaque",
            mediaType=value,
            contentChecksum="b" * 64,
            pipelineHash="c" * 64,
        )
    with pytest.raises(ValidationError):
        DocumentMetadata(
            documentKey="a" * 64,
            filename="opaque",
            mediaType="image/svg+xml",
            contentChecksum="b" * 64,
            pipelineHash="c" * 64,
        )
```

- [ ] **Step 2: Run both contract tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/contract/lightrag-adapter-contract.test.ts
cd systems/ai-plane && python -m pytest tests/contract/test_openapi_contract.py -q
```

Expected: both fail because the six media types are absent.

- [ ] **Step 3: Add the exact enum values to all four contracts**

Use this literal union in TypeScript:

```typescript
export const adapterMediaTypeSchema = z.enum([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "text/html",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
export type AdapterMediaType = z.infer<typeof adapterMediaTypeSchema>;
```

Use the same values in `DocumentMetadata.mediaType` and the OpenAPI enum. Replace the inline media union in `indexRevisionForScopes()` with `AdapterMediaType`.
Add nullable derivative metadata to `DocumentStatusResponse`:

```typescript
derivative: {
  mediaType: "application/pdf";
  contentChecksum: string;
  byteSize: number;
} | null;
```

Add `LightRagClient.downloadDerivative(workspaceKey, documentKey, signal)`; it
signs the read-only GET with no idempotency key, requires `application/pdf`,
caps the body at 100 MiB, and returns bytes only after checksum verification.
Update the existing approved-path assertion to include the derivative route.

- [ ] **Step 4: Run contract tests and commit**

Run the Step 2 commands.

Expected: PASS.

```bash
git add contracts/lightrag-adapter-v1.openapi.yaml \
  systems/ai-plane/app/contracts.py \
  systems/platform/web/lib/lightrag/contracts.ts \
  systems/platform/web/lib/lightrag/lifecycle.ts \
  systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts \
  systems/ai-plane/tests/contract/test_openapi_contract.py
git commit -m "feat(ai-plane): extend multimodal media contract"
```

### Task 2: Validate images and Office containers

**Files:**
- Modify: `systems/ai-plane/pyproject.toml`
- Modify: `systems/ai-plane/app/documents.py`
- Modify: `systems/ai-plane/tests/unit/test_documents.py`

**Interfaces:**
- Consumes: original document bytes and `DocumentMetadata`.
- Produces:
  - `inspect_image(body, media_type, max_pixels) -> None`
  - `inspect_office(body, media_type, max_entries, max_expanded_bytes) -> str`

- [ ] **Step 1: Write failing safety tests**

Add to `systems/ai-plane/tests/unit/test_documents.py`:

```python
def test_image_magic_and_pixel_limits() -> None:
    image = Image.new("RGB", (64, 32), "white")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    body = buffer.getvalue()
    inspect_document(body, metadata_for(body, "image/png"), 20_971_520, 500, 500, 4096)
    with pytest.raises(DocumentError, match="DOCUMENT_LIMIT_EXCEEDED"):
        inspect_document(body, metadata_for(body, "image/png"), 20_971_520, 500, 500, 1024)
    with pytest.raises(DocumentError, match="INVALID_DOCUMENT"):
        inspect_document(body, metadata_for(body, "image/jpeg"), 20_971_520, 500, 500, 4096)

def test_office_rejects_macros_external_targets_and_zip_bombs() -> None:
    safe = office_zip("[Content_Types].xml", WORD_CONTENT_TYPES)
    inspect_document(safe, metadata_for(safe, DOCX), 20_971_520, 500, 500, 25_000_000)
    for member, content in [
        ("word/vbaProject.bin", b"macro"),
        ("word/_rels/document.xml.rels", EXTERNAL_RELATIONSHIP),
    ]:
        body = office_zip(member, content)
        with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
            inspect_document(body, metadata_for(body, DOCX), 20_971_520, 500, 500, 25_000_000)
```

Define `metadata_for` and `office_zip` in the test with `hashlib.sha256`, `zipfile.ZipFile`, and in-memory bytes.

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/unit/test_documents.py -q
```

Expected: FAIL because images/Office are unsupported.

- [ ] **Step 3: Pin Pillow and implement bounded inspection**

Add `Pillow==11.3.0` to `systems/ai-plane/pyproject.toml`.

In `documents.py`, extend `MEDIA_EXTENSIONS` and implement:

```python
IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
OFFICE_TYPES = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
}
BLOCKED_OFFICE_SUFFIXES = (
    "vbaproject.bin", "vbaData.xml", "customUI.xml", ".js", ".vbs",
)

def inspect_image(body: bytes, media_type: str, max_pixels: int) -> None:
    expected = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}[media_type]
    try:
        with Image.open(io.BytesIO(body)) as image:
            if image.format != expected or image.width * image.height > max_pixels:
                raise DocumentError(
                    "DOCUMENT_LIMIT_EXCEEDED"
                    if image.width * image.height > max_pixels
                    else "INVALID_DOCUMENT"
                )
            image.verify()
    except DocumentError:
        raise
    except Exception as error:
        raise DocumentError("INVALID_DOCUMENT") from error

def inspect_office(
    body: bytes,
    media_type: str,
    max_entries: int = 10_000,
    max_expanded_bytes: int = 200 * 1024 * 1024,
) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            entries = archive.infolist()
            if len(entries) > max_entries or sum(item.file_size for item in entries) > max_expanded_bytes:
                raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
            names = {item.filename.casefold() for item in entries}
            if any(name.endswith(BLOCKED_OFFICE_SUFFIXES) for name in names):
                raise DocumentError("UNSAFE_OFFICE_DOCUMENT")
            for item in entries:
                if item.flag_bits & 0x1:
                    raise DocumentError("INVALID_DOCUMENT")
                if item.filename.casefold().endswith(".rels"):
                    xml = archive.read(item)
                    if b'TargetMode="External"' in xml or b"TargetMode='External'" in xml:
                        raise DocumentError("UNSAFE_OFFICE_DOCUMENT")
            return OFFICE_TYPES[media_type]
    except DocumentError:
        raise
    except (KeyError, zipfile.BadZipFile, RuntimeError) as error:
        raise DocumentError("INVALID_DOCUMENT") from error
```

Call these branches from `inspect_document`; add `UNSAFE_OFFICE_DOCUMENT` as non-retryable to Python/OpenAPI/TypeScript error enums.

- [ ] **Step 4: Run unit/contract tests and commit**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/unit/test_documents.py tests/contract/test_openapi_contract.py -q
ruff check app tests
```

Expected: PASS.

```bash
git add systems/ai-plane/pyproject.toml systems/ai-plane/app/documents.py \
  systems/ai-plane/app/contracts.py contracts/lightrag-adapter-v1.openapi.yaml \
  systems/platform/web/lib/lightrag/contracts.ts \
  systems/ai-plane/tests/unit/test_documents.py
git commit -m "feat(ai-plane): validate image and Office inputs"
```

### Task 3: Add a networkless Office conversion service

**Files:**
- Create: `systems/ai-plane/converter/Dockerfile`
- Create: `systems/ai-plane/converter/worker.py`
- Create: `systems/ai-plane/app/office.py`
- Create: `systems/ai-plane/tests/unit/test_office_converter.py`
- Modify: `systems/ai-plane/compose.yml`
- Modify: `systems/ai-plane/compose.test.yml`

**Interfaces:**
- Consumes: opaque job directories under `/var/lib/office-conversion`.
- Produces: `OfficeConverter.convert(document_key, extension, body, signal_timeout) -> bytes`.
- IPC files: `input.<ext>`, atomic `request.json`, `output.pdf`, and atomic `result.json`.
- Adapter derivative files live below the document's workspace directory until document deletion.

- [ ] **Step 1: Write failing filesystem protocol tests**

Create `systems/ai-plane/tests/unit/test_office_converter.py`:

```python
import asyncio
import json

import pytest

from app.office import OfficeConversionError, OfficeConverter

@pytest.mark.asyncio
async def test_converter_uses_opaque_atomic_job_protocol(tmp_path) -> None:
    converter = OfficeConverter(tmp_path, timeout_seconds=1)

    async def complete() -> None:
        while not list(tmp_path.glob("*/request.json")):
            await asyncio.sleep(0)
        job = next(tmp_path.iterdir())
        (job / "output.pdf").write_bytes(b"%PDF-1.7\n%%EOF")
        (job / "result.json.tmp").write_text(json.dumps({"status": "converted"}))
        (job / "result.json.tmp").replace(job / "result.json")

    task = asyncio.create_task(complete())
    output = await converter.convert("a" * 64, ".docx", b"office")
    await task
    assert output.startswith(b"%PDF-")
    assert not any(tmp_path.iterdir())

@pytest.mark.asyncio
async def test_converter_times_out_and_cleans_job(tmp_path) -> None:
    converter = OfficeConverter(tmp_path, timeout_seconds=0.01)
    with pytest.raises(OfficeConversionError, match="PROCESSING_TIMEOUT"):
        await converter.convert("b" * 64, ".pptx", b"office")
    assert not any(tmp_path.iterdir())
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/unit/test_office_converter.py -q
```

Expected: FAIL because `app.office` does not exist.

- [ ] **Step 3: Implement the adapter-side filesystem client**

Create `systems/ai-plane/app/office.py`:

```python
import asyncio
import json
import shutil
from pathlib import Path

class OfficeConversionError(RuntimeError):
    pass

class OfficeConverter:
    def __init__(self, root: Path, timeout_seconds: float = 120) -> None:
        self.root = root
        self.timeout_seconds = timeout_seconds

    async def convert(self, document_key: str, extension: str, body: bytes) -> bytes:
        if len(document_key) != 64 or extension not in {".docx", ".xlsx", ".pptx"}:
            raise OfficeConversionError("INVALID_DOCUMENT")
        job = self.root / document_key
        await asyncio.to_thread(job.mkdir, parents=True, exist_ok=False)
        try:
            await asyncio.to_thread((job / f"input{extension}").write_bytes, body)
            temporary = job / "request.json.tmp"
            await asyncio.to_thread(
                temporary.write_text,
                json.dumps({"documentKey": document_key, "extension": extension}),
                "utf-8",
            )
            await asyncio.to_thread(temporary.replace, job / "request.json")
            async with asyncio.timeout(self.timeout_seconds):
                while not (job / "result.json").exists():
                    await asyncio.sleep(0.1)
            result = json.loads(await asyncio.to_thread((job / "result.json").read_text, "utf-8"))
            if result != {"status": "converted"}:
                raise OfficeConversionError("UNSAFE_CONVERSION_INPUT")
            output = await asyncio.to_thread((job / "output.pdf").read_bytes)
            if not output.startswith(b"%PDF-"):
                raise OfficeConversionError("INVALID_DOCUMENT")
            return output
        except TimeoutError as error:
            raise OfficeConversionError("PROCESSING_TIMEOUT") from error
        finally:
            await asyncio.to_thread(shutil.rmtree, job, True)
```

- [ ] **Step 4: Implement the converter process and image**

Create `systems/ai-plane/converter/worker.py`:

```python
import json
import os
import subprocess
import time
from pathlib import Path

ROOT = Path("/work")

def convert(request: Path) -> None:
    job = request.parent
    payload = json.loads(request.read_text("utf-8"))
    key = payload["documentKey"]
    extension = payload["extension"]
    if job.name != key or len(key) != 64 or extension not in {".docx", ".xlsx", ".pptx"}:
        raise ValueError("invalid conversion job")
    source = job / f"input{extension}"
    profile = job / "profile"
    profile.mkdir(mode=0o700)
    environment = {"HOME": str(job), "PATH": os.environ["PATH"], "LANG": "C.UTF-8"}
    subprocess.run([
        "timeout", "120",
        "libreoffice", "--headless", "--nologo", "--nodefault",
        "--nolockcheck", "--norestore",
        f"-env:UserInstallation=file://{profile}",
        "--convert-to", "pdf", "--outdir", str(job), str(source),
    ], check=True, timeout=125, env=environment, cwd=job)
    generated = job / f"{source.stem}.pdf"
    generated.replace(job / "output.pdf")
    temporary = job / "result.json.tmp"
    temporary.write_text('{"status":"converted"}', "utf-8")
    temporary.replace(job / "result.json")

while True:
    for request in ROOT.glob("*/request.json"):
        if (request.parent / "result.json").exists():
            continue
        try:
            convert(request)
        except Exception:
            temporary = request.parent / "result.json.tmp"
            temporary.write_text('{"status":"failed"}', "utf-8")
            temporary.replace(request.parent / "result.json")
    time.sleep(0.1)
```

Create `systems/ai-plane/converter/Dockerfile`:

```dockerfile
FROM python:3.13.5-slim-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress \
 && rm -rf /var/lib/apt/lists/*
RUN addgroup --system --gid 10002 converter \
 && adduser --system --uid 10002 --ingroup converter --home /nonexistent converter
WORKDIR /app
COPY worker.py /app/worker.py
USER 10002:10002
CMD ["python3", "/app/worker.py"]
```

- [ ] **Step 5: Add Compose isolation**

Add to `systems/ai-plane/compose.yml`:

```yaml
  office-converter:
    <<: *runtime
    user: "${AI_PLANE_UID:?AI_PLANE_UID required}:${AI_PLANE_GID:?AI_PLANE_GID required}"
    image: "gemastik/office-converter:${AI_PLANE_RELEASE_SHA:?AI_PLANE_RELEASE_SHA required}"
    build:
      context: converter
    network_mode: none
    volumes:
      - "${AI_PLANE_HOME}/data/office-conversion:/work"
    read_only: true
    tmpfs: ["/tmp:size=512m,mode=1777"]
    pids_limit: 64
    mem_limit: 2g
    cpus: 1.0
```

Mount the same directory into `lightrag-adapter` at `/var/lib/office-conversion`; add `OFFICE_CONVERSION_DIR` and `OFFICE_CONVERSION_TIMEOUT_SECONDS` to strict settings. Do not add a health port or network.

- [ ] **Step 6: Run unit and Compose tests**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/unit/test_office_converter.py -q
docker compose -f systems/ai-plane/compose.yml config
```

Expected: PASS; rendered converter has `network_mode: none`, no ports, read-only root, limits, and non-root user.

- [ ] **Step 7: Commit the converter**

```bash
git add systems/ai-plane/converter systems/ai-plane/app/office.py \
  systems/ai-plane/tests/unit/test_office_converter.py \
  systems/ai-plane/compose.yml systems/ai-plane/compose.test.yml
git commit -m "feat(ai-plane): isolate Office conversion"
```

### Task 4: Route images and Office derivatives through LightRAG and golden tests

**Files:**
- Modify: `systems/ai-plane/app/documents.py`
- Modify: `systems/ai-plane/app/main.py`
- Modify: `systems/ai-plane/app/query.py`
- Create: `systems/ai-plane/tests/fixtures/build_firecrawl_multimodal_fixtures.py`
- Create: `systems/ai-plane/tests/acceptance/test_firecrawl_multimodal.py`
- Modify: `systems/ai-plane/tests/integration/test_document_pipeline.py`

**Interfaces:**
- Consumes: `OfficeConverter`, admitted original bytes, and existing `DocumentService`.
- Produces: processed status/references for every supported media type under the original document key.

- [ ] **Step 1: Write failing integration routing tests**

Extend `test_document_pipeline.py` with one PNG and one DOCX fixture. Assert:

```python
assert await service.status(rag, image_meta) == expected_processed(image_meta)
office_converter.convert.assert_awaited_once()
assert office_converter.convert.call_args.args[0:2] == (office_meta.documentKey, ".docx")
assert enqueue_path.suffix == ".pdf"
assert service.internal_id(office_meta.documentKey, office_meta.mediaType).startswith("doc-")
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
cd systems/ai-plane && python -m pytest tests/integration/test_document_pipeline.py -q
```

Expected: FAIL because `DocumentService` does not route new media.

- [ ] **Step 3: Integrate conversion and preserve original identity**

Inject `OfficeConverter` into `DocumentService`. In `enqueue()`:

```python
extension = MEDIA_EXTENSIONS[metadata.mediaType]
pipeline_body = body
pipeline_extension = extension
if metadata.mediaType in OFFICE_TYPES:
    pipeline_body = await self.office_converter.convert(
        metadata.documentKey, extension, body
    )
pipeline_extension = ".pdf"
source = source_dir / f"{metadata.documentKey}{pipeline_extension}"
await asyncio.to_thread(source.write_bytes, pipeline_body)
```

For Office media, atomically copy `pipeline_body` to:

```python
derivative = (
    self.working_dir / rag.workspace / "derivatives"
    / f"{metadata.documentKey}.pdf"
)
```

`status()` returns its SHA-256/size metadata only for the matching workspace and
document. The derivative GET uses the already verified request workspace,
rejects non-Office metadata, streams only that exact PDF, and logs no path.
`delete()` removes the derivative with the candidate/serving document.

Preserve existing internal IDs and map Office originals to their PDF pipeline
filename:

```python
@staticmethod
def internal_id(document_key: str, media_type: str) -> str:
    extension = ".pdf" if media_type in OFFICE_TYPES else MEDIA_EXTENSIONS[media_type]
    return compute_mdhash_id(f"{document_key}{extension}", prefix="doc-")
```

Extend `OPAQUE_FILE` in `app/query.py` to
`r"^(?P<key>[a-f0-9]{64})\.(pdf|txt|md|html|png|jpg|webp)$"` so image and
Office-derived PDF references project back to the original opaque document key.
Update main runtime wiring and tests so deletion/status use the original media
metadata and document key.

Add route tests proving another workspace/document key receives 404 and that a
deleted candidate derivative is no longer downloadable.

- [ ] **Step 4: Build versioned golden fixtures**

Create `build_firecrawl_multimodal_fixtures.py` using ReportLab, Pillow, `python-docx==1.2.0`, `openpyxl==3.1.5`, and `python-pptx==1.0.2` to generate:

- born-digital PDF;
- scanned PDF;
- standalone text image;
- image-rich PDF;
- DOCX with heading and embedded image;
- XLSX with two sheets/tables;
- PPTX with text and diagram.

Pin these packages in the test dependency group and commit the generated binaries under `systems/ai-plane/tests/fixtures/firecrawl-multimodal/`.

- [ ] **Step 5: Add golden evidence assertions**

Create `test_firecrawl_multimodal.py`. For each fixture, upload, wait for `processed`, query a fixture-specific fact, and assert:

- the original document key appears in references;
- expected OCR text appears;
- expected table cell values appear;
- the image/diagram description contains the fixture label;
- unsupported/encrypted/oversized fixtures return bounded stable failure codes.

- [ ] **Step 6: Run complete multimodal gates and commit**

Run:

```bash
cd systems/ai-plane
python -m pytest tests/unit/test_documents.py tests/unit/test_office_converter.py \
  tests/integration/test_document_pipeline.py -q
AI_PLANE_INTEGRATION=1 python -m pytest \
  tests/acceptance/test_firecrawl_multimodal.py -q
ruff check app tests
```

Expected: local tests pass; live golden test passes or is recorded `NOT RUN` when the explicit AI-plane gate is absent.

```bash
git add systems/ai-plane/app/documents.py systems/ai-plane/app/main.py \
  systems/ai-plane/pyproject.toml systems/ai-plane/tests/fixtures/firecrawl-multimodal \
  systems/ai-plane/tests/fixtures/build_firecrawl_multimodal_fixtures.py \
  systems/ai-plane/tests/acceptance/test_firecrawl_multimodal.py \
  systems/ai-plane/tests/integration/test_document_pipeline.py
git commit -m "feat(ai-plane): process Firecrawl multimodal artifacts"
```
