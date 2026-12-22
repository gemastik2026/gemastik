import asyncio
import hashlib
import io
import logging
import shutil
import time
import zipfile
from collections.abc import Awaitable, Callable, Iterator
from contextlib import AbstractAsyncContextManager
from pathlib import Path, PurePosixPath

import magic
from defusedxml.ElementTree import ParseError, fromstring
from lightrag import LightRAG
from lightrag.constants import (
    FILE_EXTRACTION_SUMMARY_PREFIX,
    FULL_DOCS_FORMAT_PENDING_PARSE,
    PROCESS_OPTION_CHUNK_FIXED,
)
from lightrag.kg.shared_storage import get_namespace_data, get_namespace_lock
from lightrag.parser.routing import (
    FilenameParserHintError,
    chunk_strategy_key,
    encode_parse_engine,
    parse_process_options,
    resolve_chunk_options,
    resolve_parser_directives,
)
from lightrag.utils import (
    compute_mdhash_id,
    generate_track_id,
)
from lightrag.utils_pipeline import input_dir_path
from PIL import Image
from pypdf import PdfReader
from pypdf.generic import DictionaryObject, IndirectObject

from app.admission import AdmissionController
from app.contracts import (
    DocumentMetadata,
    DocumentMutationResponse,
    DocumentState,
    DocumentStatusResponse,
    Failure,
)

logger = logging.getLogger("uvicorn.error")
TEMP_PREFIX = "__tmp__"
ENQUEUE_ERRORS = (OSError, ValueError, RuntimeError, TypeError, KeyError)


def validate_effective_chunk_overlap(
    chunk_options: dict[str, dict[str, object]], strategy_key: str, strategy_name: str
) -> None:
    sub = chunk_options.get(strategy_key)
    if sub is None:
        return
    if (
        strategy_key == "fixed_token"
        and sub.get("split_by_character")
        and sub.get("split_by_character_only")
    ):
        return
    overlap = sub.get("chunk_overlap_token_size")
    if not isinstance(overlap, (int, float)):
        return
    size = sub.get("chunk_token_size")
    if size is None:
        size = chunk_options.get("chunk_token_size")
    if isinstance(size, (int, float)) and overlap >= size:
        raise ValueError(
            f"chunking for strategy '{strategy_name}': effective "
            f"chunk_overlap_token_size ({overlap}) must be < chunk_token_size "
            f"({size})"
        )


async def enqueue_error_document(
    rag: LightRAG,
    file_path: Path,
    track_id: str,
    description: str,
    error: object,
    file_size: int,
) -> None:
    await rag.apipeline_enqueue_error_documents(
        [
            {
                "file_path": str(file_path.name),
                "error_description": FILE_EXTRACTION_SUMMARY_PREFIX + description,
                "original_error": str(error),
                "file_size": file_size,
            }
        ],
        track_id,
    )


async def pipeline_enqueue_file(
    rag: LightRAG,
    file_path: Path,
) -> tuple[bool, str]:
    track_id = generate_track_id("unknown")
    file_size = 0
    try:
        stat = await asyncio.to_thread(file_path.stat)
        file_size = stat.st_size
    except OSError:
        file_size = 0
    try:
        directives = resolve_parser_directives(file_path)
    except FilenameParserHintError as error:
        await enqueue_error_document(
            rag, file_path, track_id, "Filename hint error", error, file_size
        )
        logger.warning("[File Extraction]Invalid filename hint in %s: %s", file_path.name, error)
        return False, track_id
    except ENQUEUE_ERRORS as error:
        await enqueue_error_document(
            rag, file_path, track_id, "Filename directive error", error, file_size
        )
        logger.warning("[File Extraction]Invalid directive in %s: %s", file_path.name, error)
        return False, track_id
    api_process_options = directives.process_options or PROCESS_OPTION_CHUNK_FIXED
    hint_chunk_options = None
    active_strategy = parse_process_options(api_process_options).chunking
    hint_chunk_params = directives.chunk_params.get(active_strategy)
    if hint_chunk_params is not None:
        try:
            strategy_key = chunk_strategy_key(api_process_options)
            hint_chunk_options = resolve_chunk_options(
                rag.addon_params, process_options=api_process_options
            )
            hint_chunk_options[strategy_key].update(hint_chunk_params)
            validate_effective_chunk_overlap(hint_chunk_options, strategy_key, strategy_key)
        except ValueError as error:
            await enqueue_error_document(
                rag, file_path, track_id, "Chunk parameter error", error, file_size
            )
            logger.warning(
                "[File Extraction]Invalid chunk parameters in %s: %s", file_path.name, error
            )
            return False, track_id
    parse_engine_field = encode_parse_engine(directives.engine, directives.engine_params)
    try:
        if hint_chunk_options is None:
            await rag.apipeline_enqueue_documents(
                "",
                file_paths=str(file_path),
                track_id=track_id,
                docs_format=FULL_DOCS_FORMAT_PENDING_PARSE,
                parse_engine=parse_engine_field,
                process_options=api_process_options,
                from_scan=False,
            )
        else:
            await rag.apipeline_enqueue_documents(
                "",
                file_paths=str(file_path),
                track_id=track_id,
                docs_format=FULL_DOCS_FORMAT_PENDING_PARSE,
                parse_engine=parse_engine_field,
                process_options=api_process_options,
                chunk_options=hint_chunk_options,
                from_scan=False,
            )
        logger.info("[File Extraction]Deferred %s to %s parser", file_path.name, directives.engine)
        return True, track_id
    except ENQUEUE_ERRORS as error:
        await enqueue_error_document(
            rag,
            file_path,
            track_id,
            "Parser enqueue error",
            f"Failed to enqueue file for parser: {error}",
            file_size,
        )
        logger.exception(
            "[File Extraction]Error enqueuing %s for %s", file_path.name, directives.engine
        )
        return False, track_id
    finally:
        if file_path.name.startswith(TEMP_PREFIX):
            try:
                file_path.unlink()
            except OSError:
                logger.warning("Error deleting temporary file %s", file_path)


class DocumentError(RuntimeError):
    def __init__(self, code: str, retryable: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
OFFICE_TYPES = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
}
BLOCKED_OFFICE_SUFFIXES = frozenset(
    {
        ".exe",
        ".dll",
        ".so",
        ".dylib",
        ".bat",
        ".cmd",
        ".ps1",
        ".vbs",
        ".js",
        ".jar",
        ".class",
        ".swf",
        ".wsf",
        ".sh",
        ".bash",
        ".py",
        ".rb",
        ".hta",
        ".msi",
        ".msp",
    }
)
OFFICE_CONTAINER_MAGIC_TYPES = frozenset({"application/zip", "application/x-zip-compressed"})

MEDIA_EXTENSIONS = {
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/x-markdown": ".md",
    "text/html": ".html",
    **IMAGE_TYPES,
    **OFFICE_TYPES,
}
STATUS_MAP: dict[str, DocumentState] = {
    "pending": "pending",
    "preprocessed": "processing",
    "parsing": "processing",
    "analyzing": "processing",
    "processing": "processing",
    "processed": "processed",
    "failed": "failed",
}


def opaque_filename(document_key: str, media_type: str) -> str:
    try:
        return f"{document_key}{MEDIA_EXTENSIONS[media_type]}"
    except KeyError as error:
        raise DocumentError("UNSUPPORTED_MEDIA_TYPE") from error


def _pdf_image_dimensions(reader: PdfReader) -> Iterator[tuple[int, int]]:
    for page in reader.pages:
        resources = page.get("/Resources") or {}
        xobjects = resources.get("/XObject") or {}
        if isinstance(xobjects, IndirectObject):
            xobjects = xobjects.get_object()
        if not isinstance(xobjects, (DictionaryObject, dict)):
            raise DocumentError("INVALID_DOCUMENT")
        for candidate in xobjects.values():
            obj = candidate.get_object()
            if obj.get("/Subtype") == "/Image":
                yield int(obj.get("/Width", 0)), int(obj.get("/Height", 0))


def inspect_image(body: bytes, media_type: str, max_pixels: int) -> None:
    try:
        img = Image.open(io.BytesIO(body))
        img.verify()
    except Exception as error:
        raise DocumentError("INVALID_DOCUMENT") from error
    width, height = img.size
    if width * height > max_pixels:
        raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")


def unsafe_archive_path(name: str) -> bool:
    normalized = name.replace("\\", "/")
    path = PurePosixPath(normalized)
    return path.is_absolute() or ".." in path.parts or "\x00" in normalized


REQUIRED_OFFICE_MEMBERS = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word/document.xml",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xl/workbook.xml",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "ppt/presentation.xml",
}
HYPERLINK_RELATIONSHIP_TYPE = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
)
ATTACHED_TEMPLATE_RELATIONSHIP_TYPE = (
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate"
)


def is_windows_local_file_target(target: str) -> bool:
    prefix = "file:///"
    path = target[len(prefix) :] if target.casefold().startswith(prefix) else ""
    return len(path) >= 3 and path[0].isalpha() and path[1] == ":" and path[2] in "/\\"


def inspect_office(
    body: bytes,
    media_type: str,
    max_entries: int,
    max_expanded_bytes: int,
) -> None:
    try:
        zf = zipfile.ZipFile(io.BytesIO(body))
    except Exception as error:
        raise DocumentError("INVALID_DOCUMENT") from error
    entries = zf.infolist()
    if len(entries) > max_entries:
        raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")

    has_macro = False
    has_encrypted = False
    rels_files: list[str] = []
    total = 0

    for info in entries:
        name = info.filename
        if unsafe_archive_path(name):
            raise DocumentError("UNSAFE_OFFICE_DOCUMENT")
        path = PurePosixPath(name.replace("\\", "/"))
        suffix = path.suffix.lower()
        if suffix in BLOCKED_OFFICE_SUFFIXES:
            raise DocumentError("UNSAFE_OFFICE_DOCUMENT")
        if info.file_size > max_expanded_bytes:
            raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
        total += info.file_size
        if total > max_expanded_bytes:
            raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
        if (
            "vbaproject.bin" in name.lower()
            or "embeddings/" in name.lower()
            or "oleobject" in name.lower()
        ):
            has_macro = True
        if "EncryptedPackage" in name or "EncryptionInfo" in name:
            has_encrypted = True
        if name.endswith(".rels"):
            rels_files.append(name)

    if has_macro:
        raise DocumentError("UNSAFE_OFFICE_DOCUMENT")
    if has_encrypted:
        raise DocumentError("UNSAFE_OFFICE_DOCUMENT")

    required = REQUIRED_OFFICE_MEMBERS.get(media_type)
    if required is not None and required not in [e.filename for e in entries]:
        raise DocumentError("INVALID_DOCUMENT")

    for rels in rels_files:
        try:
            data = zf.read(rels)
            root = fromstring(data)
            ns = {"r": "http://schemas.openxmlformats.org/package/2006/relationships"}
            candidates = []
            raw_tag = root.tag.split("}")[-1] if "}" in root.tag else root.tag
            if raw_tag == "Relationships":
                candidates = root.findall("r:Relationship", ns) + root.findall("Relationship")
            elif raw_tag == "Relationship":
                candidates = [root]
            for rel in candidates:
                target_mode = rel.get("TargetMode", "").casefold()
                relationship_type = rel.get("Type", "").casefold()
                local_attached_template = (
                    relationship_type == ATTACHED_TEMPLATE_RELATIONSHIP_TYPE.casefold()
                    and is_windows_local_file_target(rel.get("Target", ""))
                )
                if (
                    target_mode == "external"
                    and relationship_type != HYPERLINK_RELATIONSHIP_TYPE.casefold()
                    and not local_attached_template
                ):
                    raise DocumentError("UNSAFE_OFFICE_DOCUMENT")
        except ParseError:
            continue

    total_file_size = sum(info.file_size for info in entries)
    if body and len(body) > 0:
        compression_ratio = total_file_size / len(body)
        if compression_ratio > 100:
            raise DocumentError("UNSAFE_OFFICE_DOCUMENT")


def inspect_document(
    body: bytes,
    metadata: DocumentMetadata,
    max_bytes: int,
    max_pages: int,
    max_images: int,
    max_pixels: int,
    max_office_entries: int = 10_000,
    max_office_expanded: int = 209_715_200,
) -> None:
    if not body or len(body) > max_bytes:
        raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
    if hashlib.sha256(body).hexdigest() != metadata.contentChecksum:
        raise DocumentError("INVALID_DOCUMENT")
    if metadata.mediaType not in MEDIA_EXTENSIONS:
        raise DocumentError("UNSUPPORTED_MEDIA_TYPE")
    detected = magic.from_buffer(body[:8192], mime=True).lower()
    allowed_magic = {
        "application/pdf": {"application/pdf"},
        "text/plain": {"text/plain"},
        "text/markdown": {"text/plain"},
        "text/x-markdown": {"text/plain"},
        "text/html": {"text/html", "text/plain"},
        "image/png": {"image/png"},
        "image/jpeg": {"image/jpeg"},
        "image/webp": {"image/webp"},
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            *OFFICE_CONTAINER_MAGIC_TYPES,
        },
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            *OFFICE_CONTAINER_MAGIC_TYPES,
        },
        "application/vnd.openxmlformats-officedocument.presentationml.presentation": {
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            *OFFICE_CONTAINER_MAGIC_TYPES,
        },
    }
    if detected not in allowed_magic.get(metadata.mediaType, set()):
        raise DocumentError("INVALID_DOCUMENT")
    if metadata.mediaType == "application/pdf":
        if not body.startswith(b"%PDF-"):
            raise DocumentError("INVALID_DOCUMENT")
        try:
            reader = PdfReader(io.BytesIO(body), strict=True)
            dimensions = list(_pdf_image_dimensions(reader))
        except Exception as error:
            raise DocumentError("INVALID_DOCUMENT") from error
        if len(reader.pages) > max_pages or len(dimensions) > max_images:
            raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
        if any(width * height > max_pixels for width, height in dimensions):
            raise DocumentError("DOCUMENT_LIMIT_EXCEEDED")
    elif metadata.mediaType.startswith("text/"):
        try:
            body.decode("utf-8", errors="strict")
        except UnicodeDecodeError as error:
            raise DocumentError("INVALID_DOCUMENT") from error
    elif metadata.mediaType in IMAGE_TYPES:
        inspect_image(body, metadata.mediaType, max_pixels)
    elif metadata.mediaType in OFFICE_TYPES:
        inspect_office(body, metadata.mediaType, max_office_entries, max_office_expanded)


async def purge_stale_uploads(working_dir: Path, older_than_seconds: int) -> None:
    def purge() -> None:
        cutoff = time.time() - older_than_seconds
        for incoming in working_dir.glob("*/incoming"):
            if not incoming.is_dir() or incoming.is_symlink():
                continue
            for candidate in incoming.iterdir():
                if (
                    candidate.is_dir()
                    and not candidate.is_symlink()
                    and candidate.stat(follow_symlinks=False).st_mtime < cutoff
                ):
                    shutil.rmtree(candidate)

    await asyncio.to_thread(purge)


class DocumentService:
    def __init__(
        self,
        working_dir: Path,
        background_tasks: set[asyncio.Task[None]],
        admission: AdmissionController,
        parse_timeout_seconds: float = 600,
        inspection_timeout_seconds: float = 10,
        input_root: Path | None = None,
    ) -> None:
        self.working_dir = working_dir
        self.background_tasks = background_tasks
        self.admission = admission
        self.parse_timeout_seconds = parse_timeout_seconds
        self.inspection_timeout_seconds = inspection_timeout_seconds
        self.input_root = input_root or input_dir_path()
        self.deleted: set[tuple[str, str]] = set()
        self.processing_failures: dict[tuple[str, str], str] = {}

    @staticmethod
    def internal_id(document_key: str, media_type: str) -> str:
        return compute_mdhash_id(opaque_filename(document_key, media_type), prefix="doc-")

    _MAX_BYTES = 104_857_600
    _MAX_PAGES = 2000
    _MAX_IMAGES = 3000
    _MAX_PIXELS = 25_000_000

    async def _enqueue_file(self, rag: LightRAG, path: Path) -> tuple[bool, str | None]:
        return await pipeline_enqueue_file(rag, path)

    async def _cancel_pipeline(self, rag: LightRAG) -> None:
        status = await get_namespace_data("pipeline_status", workspace=rag.workspace)
        lock = get_namespace_lock("pipeline_status", workspace=rag.workspace)
        async with lock:
            if status.get("busy", False):
                status["cancellation_requested"] = True
                status["latest_message"] = "Adapter parse timeout"
                status.setdefault("history_messages", []).append("Adapter parse timeout")

    def _start_processing(
        self,
        rag: LightRAG,
        source_path: Path,
        admission_lease: AbstractAsyncContextManager[None],
        on_complete: Callable[[], Awaitable[None]] | None,
    ) -> None:
        async def process() -> None:
            identity = (rag.workspace, source_path.stem)
            pipeline = asyncio.create_task(rag.apipeline_process_enqueue_documents())
            try:
                try:
                    await asyncio.wait_for(
                        asyncio.shield(pipeline),
                        timeout=self.parse_timeout_seconds,
                    )
                except TimeoutError:
                    self.processing_failures[identity] = "PROCESSING_TIMEOUT"
                    await self._cancel_pipeline(rag)
                    try:
                        await asyncio.wait_for(pipeline, timeout=30)
                    except TimeoutError:
                        pipeline.cancel()
                        await asyncio.gather(pipeline, return_exceptions=True)
                except Exception:
                    logger.exception("LightRAG pipeline failed for document %s", identity[1])
                    self.processing_failures[identity] = "PROCESSING_FAILED"
            finally:
                if not pipeline.done():
                    pipeline.cancel()
                    await asyncio.gather(pipeline, return_exceptions=True)
                try:
                    await asyncio.to_thread(source_path.unlink, missing_ok=True)
                    await admission_lease.__aexit__(None, None, None)
                finally:
                    if on_complete is not None:
                        await on_complete()

        task = asyncio.create_task(process(), name=f"lightrag-ingest:{source_path.name}")
        self.background_tasks.add(task)

        def completed(done: asyncio.Task[None]) -> None:
            self.background_tasks.discard(done)
            if not done.cancelled():
                done.exception()

        task.add_done_callback(completed)

    async def enqueue(
        self,
        rag: LightRAG,
        metadata: DocumentMetadata,
        body: bytes,
        *,
        on_complete: Callable[[], Awaitable[None]] | None = None,
    ) -> DocumentMutationResponse:
        try:
            async with asyncio.timeout(self.inspection_timeout_seconds):
                await asyncio.to_thread(
                    inspect_document,
                    body,
                    metadata,
                    self._MAX_BYTES,
                    self._MAX_PAGES,
                    self._MAX_IMAGES,
                    self._MAX_PIXELS,
                )
        except TimeoutError as error:
            raise DocumentError("PROCESSING_TIMEOUT", retryable=True) from error
        identity = (rag.workspace, metadata.documentKey)
        enqueue_body = body
        enqueue_media_type = metadata.mediaType
        admission_lease = self.admission.ingestion()
        admission_entered = False
        try:
            await admission_lease.__aenter__()
            admission_entered = True
            source_dir = self.input_root / rag.workspace
            await asyncio.to_thread(source_dir.mkdir, parents=True, exist_ok=True)
            source = source_dir / opaque_filename(metadata.documentKey, enqueue_media_type)
            await asyncio.to_thread(source.write_bytes, enqueue_body)
            accepted, _track_id = await self._enqueue_file(rag, source)
            if not accepted:
                row = await rag.doc_status.get_by_id(
                    self.internal_id(metadata.documentKey, enqueue_media_type)
                )
                if row is None or not row:
                    await asyncio.to_thread(shutil.rmtree, source_dir, True)
                    raise DocumentError("PROCESSING_FAILED", retryable=True)
            self.deleted.discard(identity)
            self.processing_failures.pop(identity, None)
            self._start_processing(rag, source, admission_lease, on_complete)
            admission_entered = False
            return DocumentMutationResponse(documentKey=metadata.documentKey, status="pending")
        finally:
            if admission_entered:
                await admission_lease.__aexit__(None, None, None)

    async def status(self, rag: LightRAG, metadata: DocumentMetadata) -> DocumentStatusResponse:
        identity = (rag.workspace, metadata.documentKey)
        if identity in self.deleted:
            state = "deleted"
            row = None
        else:
            row = await rag.doc_status.get_by_id(
                self.internal_id(metadata.documentKey, metadata.mediaType)
            )
            if row is None and identity in self.processing_failures:
                state = "failed"
                row = {"error_msg": self.processing_failures[identity]}
            elif row is None:
                raise DocumentError("NOT_FOUND")
            else:
                raw = str(row.get("status", "")).lower().split(".")[-1]
                state = STATUS_MAP.get(raw, "failed")
                if state in {"pending", "processing", "processed"}:
                    self.processing_failures.pop(identity, None)
        failure = None
        if state == "processed" and row is not None:
            chunk_ids = list(row.get("chunks_list") or [])
            full_doc, text_rows, vector_rows = await asyncio.gather(
                rag.full_docs.get_by_id(self.internal_id(metadata.documentKey, metadata.mediaType)),
                rag.text_chunks.get_by_ids(chunk_ids),
                rag.chunks_vdb.get_by_ids(chunk_ids),
            )
            if (
                full_doc is None
                or not full_doc
                or not chunk_ids
                or len(text_rows) != len(chunk_ids)
                or len(vector_rows) != len(chunk_ids)
            ):
                state = "failed"
        if state == "failed":
            error_text = str(row.get("error_msg", "") if row is not None else "").casefold()
            code = "PROCESSING_TIMEOUT" if "timeout" in error_text else "PROCESSING_FAILED"
            failure = Failure(code=code, retryable=True)
        return DocumentStatusResponse(
            documentKey=metadata.documentKey,
            status=state,
            contentChecksum=metadata.contentChecksum,
            pipelineHash=metadata.pipelineHash,
            failure=failure,
            derivative=None,
        )

    async def delete(self, rag: LightRAG, metadata: DocumentMetadata) -> DocumentMutationResponse:
        identity = (rag.workspace, metadata.documentKey)
        if identity in self.deleted:
            return DocumentMutationResponse(
                documentKey=metadata.documentKey, status="deleted", replayed=True
            )
        await rag.adelete_by_doc_id(self.internal_id(metadata.documentKey, metadata.mediaType))
        self.deleted.add(identity)
        self.processing_failures.pop(identity, None)
        return DocumentMutationResponse(documentKey=metadata.documentKey, status="deleting")
