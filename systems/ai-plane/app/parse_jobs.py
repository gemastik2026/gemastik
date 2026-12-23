import asyncio
import datetime
import hashlib
import json
import logging
import re
import shutil
import time
from collections.abc import Callable
from contextlib import suppress
from html.parser import HTMLParser
from pathlib import Path
from typing import Protocol, Required, TypedDict, override

from pydantic import TypeAdapter, ValidationError

from app.admission import AdmissionController
from app.contracts import (
    CanonicalMediaType,
    DocumentMetadata,
    ParseArtifacts,
    ParseFailure,
    ParseJobMetadata,
    ParseJobResponse,
    ParseJobStatus,
    ParseManifest,
    ParseStatistics,
)
from app.documents import MEDIA_EXTENSIONS, OFFICE_TYPES, DocumentError, inspect_document
from app.fast_mineru import FastMinerUError
from app.visual_description import VisualDescriptionError

logger = logging.getLogger("uvicorn.error")

IMAGE_TOKEN_PATTERN = (
    rb"(?:!\[[^\]\r\n]*\]\([^()\r\n]*\)"
    rb"|!\[[^\]\r\n]*\]\[[^\]\r\n]*\]"
    rb"|<img\b[^>\r\n]*>)"
)
IMAGE_TOKEN = re.compile(IMAGE_TOKEN_PATTERN, re.IGNORECASE)
IMAGE_ONLY_LINE = re.compile(
    rb"^\s*" + IMAGE_TOKEN_PATTERN + rb"(?:\s*" + IMAGE_TOKEN_PATTERN + rb")*\s*$",
    re.IGNORECASE,
)
IMAGE_REFERENCE_DEFINITION = re.compile(
    rb"^\s*\[[^\]\r\n]+\]:\s*(?:<[^>\r\n]+>|\S+)"
    rb"(?:\s+(?:\"[^\"\r\n]*\"|'[^'\r\n]*'|\([^()\r\n]*\)))?\s*$",
    re.IGNORECASE,
)
IGNORED_TITLE_TOKENS = frozenset(
    {
        "a",
        "an",
        "and",
        "attachment",
        "copy",
        "doc",
        "document",
        "draft",
        "file",
        "final",
        "for",
        "in",
        "of",
        "on",
        "policy",
        "report",
        "scan",
        "the",
        "to",
        "with",
    }
)


def _meaningful_title_tokens(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[a-z0-9]+", value.lower())
        if not token.isdigit() and token not in IGNORED_TITLE_TOKENS
    }


def _looks_like_document_title(line: bytes, filename: str) -> bool:
    text = line.decode("utf-8", errors="ignore").strip()
    if re.match(r"^#{1,6}\s+", text):
        return True
    line_tokens = _meaningful_title_tokens(text)
    filename_tokens = _meaningful_title_tokens(Path(filename).stem)
    overlap = line_tokens & filename_tokens
    if (
        len(filename_tokens) >= 2
        and len(overlap) >= 2
        and len(overlap) / len(filename_tokens) >= 0.6
        and len(overlap) / len(line_tokens) >= 0.4
    ):
        return True
    return len(re.sub(rb"\s+", b"", line)) < 40


class ParseJobError(RuntimeError):
    def __init__(self, code: str, retryable: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


def canonical_markdown(value: str) -> bytes:
    normalized = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    return (normalized + "\n").encode("utf-8")


def markdown_statistics(value: str) -> ParseStatistics:
    return ParseStatistics(
        textLength=len(value),
        headingCount=len(re.findall(r"(?m)^#{1,6}\s+", value)),
        tableCount=len(re.findall(r"(?m)^\|.+\|\n\|(?:\s*:?-+:?\s*\|)+", value)),
        formulaCount=len(re.findall(r"\$\$[\s\S]+?\$\$|(?<!\\)\$[^\\n$]+(?<!\\)\$", value)),
        visualDescriptionCount=len(re.findall(r"(?im)^>?\s*(?:visual|gambar|diagram):", value)),
    )


def append_visual_description(markdown: str, description: str) -> str:
    lines = description.strip().splitlines()
    first_line = lines[0]
    remaining = "\n".join(lines[1:]).strip()
    detail = f"\n\n{remaining}" if remaining else ""
    return f"{markdown.rstrip()}\n\n## Deskripsi visual\n\nVisual: {first_line}{detail}\n"


class AllowlistHTMLParser(HTMLParser):
    ALLOWED_TAGS = frozenset(
        {
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "p",
            "ul",
            "ol",
            "li",
            "blockquote",
            "pre",
            "code",
            "table",
            "thead",
            "tbody",
            "tr",
            "th",
            "td",
            "strong",
            "em",
            "br",
            "hr",
            "a",
            "abbr",
            "address",
            "b",
            "cite",
            "dd",
            "del",
            "details",
            "dfn",
            "div",
            "dl",
            "dt",
            "i",
            "ins",
            "kbd",
            "mark",
            "q",
            "s",
            "samp",
            "small",
            "span",
            "sub",
            "summary",
            "sup",
            "time",
            "u",
            "var",
        }
    )

    def __init__(self) -> None:
        super().__init__()
        self._parts: list[str] = []
        self._skip = 0

    @override
    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "style", "iframe", "object", "embed", "form"):
            self._skip += 1
            return
        if self._skip:
            return
        if tag == "img":
            src = dict(attrs).get("src", "")
            if src is not None and src.startswith(("http://", "https://")):
                return
        if tag in self.ALLOWED_TAGS:
            self._parts.append(f"<{tag}>")

    @override
    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style", "iframe", "object", "embed", "form"):
            self._skip -= 1
            return
        if self._skip:
            return
        if tag in self.ALLOWED_TAGS:
            self._parts.append(f"</{tag}>")

    @override
    def handle_data(self, data: str) -> None:
        if not self._skip:
            self._parts.append(data)

    def result(self) -> str:
        return "".join(self._parts)


def html_to_markdown(html: str) -> str:
    parser = AllowlistHTMLParser()
    parser.feed(html)
    text = parser.result()
    text = re.sub(r"<h1>", "# ", text)
    text = re.sub(r"</h1>", "\n\n", text)
    text = re.sub(r"<h2>", "## ", text)
    text = re.sub(r"</h2>", "\n\n", text)
    text = re.sub(r"<h3>", "### ", text)
    text = re.sub(r"</h3>", "\n\n", text)
    text = re.sub(r"<h4>", "#### ", text)
    text = re.sub(r"</h4>", "\n\n", text)
    text = re.sub(r"<h5>", "##### ", text)
    text = re.sub(r"</h5>", "\n\n", text)
    text = re.sub(r"<h6>", "###### ", text)
    text = re.sub(r"</h6>", "\n\n", text)
    text = re.sub(r"<p>", "", text)
    text = re.sub(r"</p>", "\n\n", text)
    text = re.sub(r"<li>", "- ", text)
    text = re.sub(r"</li>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip() + "\n"


class MinerUClient(Protocol):
    async def download_into(
        self,
        raw_dir: Path,
        source_file_path: Path,
        /,
        *,
        upload_name: str | None = None,
    ) -> None:
        pass


class VisualDescriptionClient(Protocol):
    async def describe(self, body: bytes, media_type: str) -> str:
        pass


class ParseState(TypedDict, total=False):
    status: Required[ParseJobStatus]
    parseJobKey: str
    filename: str
    mediaType: str
    inputChecksum: str
    createdAt: float
    failureCode: str
    retryable: bool


PARSE_STATE = TypeAdapter(ParseState)
CANONICAL_MEDIA = TypeAdapter(CanonicalMediaType)


class ParseJobService:
    def __init__(
        self,
        root: Path,
        admission: AdmissionController,
        mineru_factory: Callable[[], MinerUClient] | None = None,
        fast_mineru_factory: Callable[[], MinerUClient] | None = None,
        visual_description_factory: Callable[[], VisualDescriptionClient] | None = None,
        pipeline_version: str = "",
        ttl_seconds: int = 86400,
        parse_timeout_seconds: float = 600,
        max_bytes: int = 104_857_600,
        max_pages: int = 2000,
        max_images: int = 3000,
        max_pixels: int = 25_000_000,
        max_office_entries: int = 10_000,
        max_office_expanded: int = 209_715_200,
        prefer_fast_pdf: bool = False,
    ) -> None:
        self.root = root
        self.states: dict[tuple[str, str, str], ParseState] = {}
        self.deleted: set[tuple[str, str]] = set()
        self.admission = admission
        self.mineru_factory = mineru_factory
        self.fast_mineru_factory = fast_mineru_factory
        self.visual_description_factory = visual_description_factory
        self.pipeline_version = pipeline_version
        self.ttl_seconds = ttl_seconds
        self.parse_timeout_seconds = parse_timeout_seconds
        self.max_bytes = max_bytes
        self.max_pages = max_pages
        self.max_images = max_images
        self.max_pixels = max_pixels
        self.max_office_entries = max_office_entries
        self.max_office_expanded = max_office_expanded
        self.prefer_fast_pdf = prefer_fast_pdf
        self.background_tasks: set[asyncio.Task[None]] = set()

    async def create(
        self, workspace_key: str, metadata: ParseJobMetadata, body: bytes
    ) -> ParseJobResponse:
        workspace = workspace_key
        identity = (workspace, metadata.parseJobKey)
        if identity in self.deleted:
            return ParseJobResponse(
                parseJobKey=metadata.parseJobKey,
                status="deleted",
                replayed=True,
            )

        job_dir = self._job_dir(workspace, metadata.parseJobKey)
        await asyncio.to_thread(job_dir.mkdir, parents=True, exist_ok=True)

        state: ParseState = {
            "status": "queued",
            "parseJobKey": metadata.parseJobKey,
            "filename": metadata.filename,
            "mediaType": metadata.mediaType,
            "inputChecksum": metadata.inputChecksum,
            "createdAt": time.time(),
        }
        await self._write_state(job_dir, state)
        self.states[(workspace, metadata.parseJobKey, "response")] = state

        input_dir = job_dir / "input"
        await asyncio.to_thread(input_dir.mkdir, exist_ok=True)
        await asyncio.to_thread((input_dir / "original.bin").write_bytes, body)

        task = asyncio.create_task(
            self._parse_background(workspace, metadata, body, job_dir),
            name=f"parse:{metadata.parseJobKey}",
        )
        self.background_tasks.add(task)
        task.add_done_callback(self.background_tasks.discard)

        return ParseJobResponse(
            parseJobKey=metadata.parseJobKey,
            status="queued",
        )

    async def status(self, workspace_key: str, parse_job_key: str) -> ParseJobResponse:
        identity = (workspace_key, parse_job_key)
        if identity in self.deleted:
            return ParseJobResponse(
                parseJobKey=parse_job_key,
                status="deleted",
                replayed=True,
            )

        job_dir = self._job_dir(workspace_key, parse_job_key)
        if not await asyncio.to_thread(job_dir.exists):
            raise DocumentError("NOT_FOUND")

        state = await self._read_state(job_dir)
        failure = None
        if state.get("failureCode") is not None:
            failure = ParseFailure.model_validate(
                {
                    "code": state["failureCode"],
                    "retryable": state.get("retryable", False),
                }
            )

        return ParseJobResponse(
            parseJobKey=parse_job_key,
            status=state.get("status", "failed"),
            replayed=False,
            failure=failure,
        )

    async def manifest(self, workspace_key: str, parse_job_key: str) -> ParseManifest:
        identity = (workspace_key, parse_job_key)
        if identity in self.deleted:
            raise DocumentError("NOT_FOUND")

        job_dir = self._job_dir(workspace_key, parse_job_key)
        manifest_path = job_dir / "manifest.json"
        if not await asyncio.to_thread(manifest_path.exists):
            raise DocumentError("NOT_FOUND")

        data = json.loads(await asyncio.to_thread(manifest_path.read_text))
        return ParseManifest(**data)

    async def artifact(self, workspace_key: str, parse_job_key: str, name: str) -> tuple[Path, str]:
        identity = (workspace_key, parse_job_key)
        if identity in self.deleted:
            raise DocumentError("NOT_FOUND")

        job_dir = self._job_dir(workspace_key, parse_job_key)
        if name == "markdown":
            path = job_dir / "markdown.md"
            media_type = "text/markdown; charset=utf-8"
        elif name == "derivative":
            path = job_dir / "derivative.pdf"
            media_type = "application/pdf"
        else:
            raise DocumentError("NOT_FOUND")

        if not await asyncio.to_thread(path.exists):
            raise DocumentError("NOT_FOUND")

        return path, media_type

    async def delete(self, workspace_key: str, parse_job_key: str) -> ParseJobResponse:
        identity = (workspace_key, parse_job_key)
        if identity in self.deleted:
            return ParseJobResponse(
                parseJobKey=parse_job_key,
                status="deleted",
                replayed=True,
            )

        job_dir = self._job_dir(workspace_key, parse_job_key)
        await asyncio.to_thread(shutil.rmtree, job_dir, ignore_errors=True)
        self.deleted.add(identity)

        return ParseJobResponse(
            parseJobKey=parse_job_key,
            status="deleted",
        )

    async def wait_for_test_tasks(self) -> None:
        if self.background_tasks:
            await asyncio.gather(*self.background_tasks, return_exceptions=True)

    async def purge_expired(self) -> int:
        count = 0
        cutoff = time.time() - self.ttl_seconds
        root = self.root

        workspaces = await asyncio.to_thread(
            lambda: [d for d in root.iterdir() if d.is_dir()] if root.exists() else []
        )
        for workspace_dir in workspaces:
            job_dirs = await asyncio.to_thread(
                lambda wd=workspace_dir: [d for d in wd.iterdir() if d.is_dir()]
                if wd.exists()
                else [],
            )
            for job_dir in job_dirs:
                if not job_dir.is_dir():
                    continue
                state_path = job_dir / "state.json"
                with suppress(FileNotFoundError, ValidationError):
                    state = PARSE_STATE.validate_json(
                        await asyncio.to_thread(state_path.read_bytes), strict=True
                    )
                    created = state.get("createdAt", 0)
                    if created < cutoff:
                        await asyncio.to_thread(shutil.rmtree, job_dir, ignore_errors=True)
                        count += 1
        return count

    def _job_dir(self, workspace: str, parse_job_key: str) -> Path:
        return self.root / workspace / parse_job_key

    async def _write_state(self, job_dir: Path, state: ParseState) -> None:
        temp = job_dir / "state.tmp"
        final = job_dir / "state.json"
        await asyncio.to_thread(temp.write_text, json.dumps(state))
        await asyncio.to_thread(temp.replace, final)

    async def _read_state(self, job_dir: Path) -> ParseState:
        state_file = job_dir / "state.json"
        try:
            return PARSE_STATE.validate_json(
                await asyncio.to_thread(state_file.read_bytes), strict=True
            )
        except (FileNotFoundError, ValidationError):
            return {"status": "failed", "failureCode": "PROCESSING_FAILED", "retryable": True}

    async def _parse_background(
        self, workspace: str, metadata: ParseJobMetadata, body: bytes, job_dir: Path
    ) -> None:
        state: ParseState = {
            "status": "parsing",
            "parseJobKey": metadata.parseJobKey,
            "createdAt": time.time(),
        }
        await self._write_state(job_dir, state)

        try:
            await self._do_parse(workspace, metadata, body, job_dir)
            state = {"status": "completed", "parseJobKey": metadata.parseJobKey}
            await self._write_state(job_dir, state)
        except ParseJobError as e:
            state = {
                "status": "failed",
                "parseJobKey": metadata.parseJobKey,
                "failureCode": e.code,
                "retryable": e.retryable,
            }
            await self._write_state(job_dir, state)
        except FastMinerUError as e:
            code = str(e)
            failure_code = {
                "FAST_PARSER_EMPTY_OUTPUT": "QUALITY_FLOOR_NOT_MET",
                "FAST_PARSER_INVALID_RESPONSE": "PROCESSING_FAILED",
                "FAST_PARSER_RESPONSE_TOO_LARGE": "PROCESSING_FAILED",
                "FAST_PARSER_MARKDOWN_TOO_LARGE": "PROCESSING_FAILED",
                "FAST_PARSER_UNAVAILABLE": "PARSER_UNAVAILABLE",
            }.get(code, "PROCESSING_FAILED")
            state = {
                "status": "failed",
                "parseJobKey": metadata.parseJobKey,
                "failureCode": failure_code,
                "retryable": failure_code == "PARSER_UNAVAILABLE",
            }
            await self._write_state(job_dir, state)
        except Exception:
            logger.exception("Parse job failed unexpectedly for %s", metadata.parseJobKey)
            state = {
                "status": "failed",
                "parseJobKey": metadata.parseJobKey,
                "failureCode": "PROCESSING_FAILED",
                "retryable": True,
            }
            await self._write_state(job_dir, state)

    async def _do_parse(
        self, workspace: str, metadata: ParseJobMetadata, body: bytes, job_dir: Path
    ) -> None:
        inspection_metadata = DocumentMetadata(
            documentKey=metadata.parseJobKey,
            filename=metadata.filename,
            mediaType=metadata.mediaType,
            contentChecksum=metadata.inputChecksum,
            pipelineHash=self.pipeline_version,
        )
        try:
            await asyncio.to_thread(
                inspect_document,
                body,
                inspection_metadata,
                self.max_bytes,
                self.max_pages,
                self.max_images,
                self.max_pixels,
                self.max_office_entries,
                self.max_office_expanded,
            )
        except DocumentError as error:
            raise ParseJobError(error.code, error.retryable) from error

        media_type = metadata.mediaType
        parsed_text = ""
        parser_version = "mineru-local"

        if media_type in ("text/plain",) or media_type in ("text/markdown", "text/x-markdown"):
            parsed_text = body.decode("utf-8")
        elif media_type == "text/html":
            parsed_text = html_to_markdown(body.decode("utf-8"))
        elif (
            media_type == "application/pdf"
            or media_type.startswith("image/")
            or media_type in OFFICE_TYPES
        ):
            image_knowledge_profile = (
                metadata.parseProfile == "knowledge" and media_type.startswith("image/")
            )
            use_pdf_pipeline = (
                media_type == "application/pdf"
                and metadata.parseProfile != "chat-fast"
                and self.prefer_fast_pdf
                and self.fast_mineru_factory is not None
            )
            mineru_factory = (
                self.fast_mineru_factory
                if metadata.parseProfile == "chat-fast"
                or image_knowledge_profile
                or use_pdf_pipeline
                else self.mineru_factory
            )
            if mineru_factory is None:
                raise ParseJobError("PARSER_UNAVAILABLE", True)
            mineru = mineru_factory()
            parser_version = getattr(mineru, "parser_version", parser_version)
            raw_dir = job_dir / "raw"
            await asyncio.to_thread(raw_dir.mkdir, exist_ok=True)
            source_path = raw_dir / f"input{MEDIA_EXTENSIONS[media_type]}"
            await asyncio.to_thread(source_path.write_bytes, body)

            async def run_pdf_pipeline() -> tuple[str, Path]:
                pipeline_dir = job_dir / "raw-pipeline"
                await asyncio.to_thread(shutil.rmtree, pipeline_dir, ignore_errors=True)
                await asyncio.to_thread(pipeline_dir.mkdir, parents=True, exist_ok=True)
                pipeline_source = pipeline_dir / source_path.name
                await asyncio.to_thread(pipeline_source.write_bytes, body)
                await mineru.download_into(
                    pipeline_dir,
                    pipeline_source,
                    upload_name=f"{metadata.parseJobKey}{MEDIA_EXTENSIONS[media_type]}",
                )
                pipeline_version = getattr(mineru, "parser_version", "mineru-pipeline-fast-v1")
                if not isinstance(pipeline_version, str):
                    raise ParseJobError("PROCESSING_FAILED", True)
                return pipeline_version, pipeline_dir

            parse_dir = raw_dir
            if media_type == "application/pdf" and self.prefer_fast_pdf and use_pdf_pipeline:
                parser_version, parse_dir = await run_pdf_pipeline()
            else:
                await mineru.download_into(
                    raw_dir,
                    source_path,
                    upload_name=f"{metadata.parseJobKey}{MEDIA_EXTENSIONS[media_type]}",
                )

            md_files = sorted(
                (
                    path
                    for path in parse_dir.rglob("*.md")
                    if path.is_file() and path.stat().st_size > 0
                ),
                key=lambda path: path.stat().st_size,
                reverse=True,
            )
            if md_files:
                parsed_text = await asyncio.to_thread(md_files[0].read_text)
            if not parsed_text:
                raise ParseJobError("QUALITY_FLOOR_NOT_MET", False)
            if image_knowledge_profile:
                if self.visual_description_factory is None:
                    raise ParseJobError("PARSER_UNAVAILABLE", True)
                try:
                    visual_description = await self.visual_description_factory().describe(
                        body, media_type
                    )
                except VisualDescriptionError as error:
                    raise ParseJobError("PROCESSING_FAILED", True) from error
                parsed_text = append_visual_description(parsed_text, visual_description)
                parser_version = f"{parser_version}+visual-ollama-v1"
        else:
            raise ParseJobError("UNSUPPORTED_MEDIA_TYPE", False)

        markdown = canonical_markdown(parsed_text)
        mineru_output = (
            media_type == "application/pdf"
            or media_type.startswith("image/")
            or media_type in OFFICE_TYPES
        )
        content_lines: list[bytes] = []
        has_image_markup = False
        if mineru_output:
            for line in markdown.splitlines():
                stripped = line.strip()
                if not stripped:
                    continue
                if IMAGE_ONLY_LINE.fullmatch(stripped):
                    has_image_markup = True
                    continue
                if IMAGE_REFERENCE_DEFINITION.fullmatch(stripped):
                    continue
                if IMAGE_TOKEN.search(stripped):
                    has_image_markup = True
                content_lines.append(IMAGE_TOKEN.sub(b"", stripped).strip())
            content_lines = [line for line in content_lines if line]
            if has_image_markup and (
                not content_lines
                or (
                    len(content_lines) == 1
                    and _looks_like_document_title(content_lines[0], metadata.filename)
                )
            ):
                raise ParseJobError("QUALITY_FLOOR_NOT_MET", False)
            text_for_quality = b"\n".join(content_lines)
        else:
            text_for_quality = markdown
        visible = re.sub(rb"\s+", b"", text_for_quality)
        if len(visible) < 40:
            raise ParseJobError("QUALITY_FLOOR_NOT_MET", False)

        await asyncio.to_thread((job_dir / "markdown.md").write_bytes, markdown)

        parsed_text_str = markdown.decode("utf-8")
        canonical_media_type = "application/pdf" if media_type in OFFICE_TYPES else media_type
        expires_at = (
            datetime.datetime.now(datetime.UTC) + datetime.timedelta(seconds=self.ttl_seconds)
        ).isoformat()

        manifest = ParseManifest(
            parseJobKey=metadata.parseJobKey,
            parserVersion=parser_version,
            pipelineVersion=self.pipeline_version,
            inputChecksum=metadata.inputChecksum,
            markdownChecksum=hashlib.sha256(markdown).hexdigest(),
            canonicalMediaType=CANONICAL_MEDIA.validate_python(canonical_media_type),
            sectionCount=len(re.findall(r"(?m)^#+\s", parsed_text_str)),
            statistics=markdown_statistics(parsed_text_str),
            artifacts=ParseArtifacts(
                markdown="markdown",
                derivative=None,
            ),
            warnings=[],
            expiresAt=expires_at,
        )

        await asyncio.to_thread(
            (job_dir / "manifest.json").write_text,
            manifest.model_dump_json(),
        )
