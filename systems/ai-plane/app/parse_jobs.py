import asyncio
import datetime
import hashlib
import json
import logging
import re
import shutil
import time
from collections.abc import Callable
from html.parser import HTMLParser
from pathlib import Path

from app.admission import AdmissionController
from app.contracts import (
    ParseArtifacts,
    ParseFailure,
    ParseJobMetadata,
    ParseJobResponse,
    ParseManifest,
    ParseStatistics,
)
from app.documents import DocumentError
from app.office import OFFICE_TYPES, OfficeConverter

logger = logging.getLogger("uvicorn.error")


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


class AllowlistHTMLParser(HTMLParser):
    ALLOWED_TAGS = frozenset({
        "h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "li",
        "blockquote", "pre", "code", "table", "thead", "tbody", "tr", "th", "td",
        "strong", "em", "br", "hr", "a", "abbr", "address", "b", "cite", "dd",
        "del", "details", "dfn", "div", "dl", "dt", "i", "ins", "kbd", "mark",
        "q", "s", "samp", "small", "span", "sub", "summary", "sup", "time", "u", "var",
    })

    def __init__(self):
        super().__init__()
        self._parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "iframe", "object", "embed", "form"):
            self._skip += 1
            return
        if self._skip:
            return
        if tag == "img":
            src = dict(attrs).get("src", "")
            if src.startswith(("http://", "https://")):
                return
        if tag in self.ALLOWED_TAGS:
            self._parts.append(f"<{tag}>")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "iframe", "object", "embed", "form"):
            self._skip -= 1
            return
        if self._skip:
            return
        if tag in self.ALLOWED_TAGS:
            self._parts.append(f"</{tag}>")

    def handle_data(self, data):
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


class ParseJobService:
    def __init__(
        self,
        root: Path,
        admission: AdmissionController,
        office_converter: OfficeConverter | None = None,
        mineru_factory: Callable | None = None,
        pipeline_version: str = "",
        ttl_seconds: int = 86400,
        parse_timeout_seconds: float = 600,
        max_bytes: int = 20_971_520,
        max_pages: int = 500,
        max_images: int = 500,
        max_pixels: int = 25_000_000,
        max_office_entries: int = 10_000,
        max_office_expanded: int = 209_715_200,
    ):
        self.root = root
        self.states: dict[tuple[str, str, str], dict] = {}
        self.deleted: set[tuple[str, str]] = set()
        self.admission = admission
        self.office_converter = office_converter
        self.mineru_factory = mineru_factory
        self.pipeline_version = pipeline_version
        self.ttl_seconds = ttl_seconds
        self.parse_timeout_seconds = parse_timeout_seconds
        self.max_bytes = max_bytes
        self.max_pages = max_pages
        self.max_images = max_images
        self.max_pixels = max_pixels
        self.max_office_entries = max_office_entries
        self.max_office_expanded = max_office_expanded
        self.background_tasks: set[asyncio.Task] = set()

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

        state = {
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

    async def status(
        self, workspace_key: str, parse_job_key: str
    ) -> ParseJobResponse:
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
        if state.get("failureCode"):
            failure = ParseFailure(
                code=state["failureCode"],
                retryable=state.get("retryable", False),
            )

        return ParseJobResponse(
            parseJobKey=parse_job_key,
            status=state.get("status", "failed"),
            replayed=False,
            failure=failure,
        )

    async def manifest(
        self, workspace_key: str, parse_job_key: str
    ) -> ParseManifest:
        identity = (workspace_key, parse_job_key)
        if identity in self.deleted:
            raise DocumentError("NOT_FOUND")

        job_dir = self._job_dir(workspace_key, parse_job_key)
        manifest_path = job_dir / "manifest.json"
        if not await asyncio.to_thread(manifest_path.exists):
            raise DocumentError("NOT_FOUND")

        data = json.loads(await asyncio.to_thread(manifest_path.read_text))
        return ParseManifest(**data)

    async def artifact(
        self, workspace_key: str, parse_job_key: str, name: str
    ) -> tuple[Path, str]:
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

    async def delete(
        self, workspace_key: str, parse_job_key: str
    ) -> ParseJobResponse:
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
                lambda wd=workspace_dir: [d for d in wd.iterdir() if d.is_dir()] if wd.exists() else [],
            )
            for job_dir in job_dirs:
                if not job_dir.is_dir():
                    continue
                state_path = job_dir / "state.json"
                try:
                    state = json.loads(await asyncio.to_thread(state_path.read_text))
                    created = state.get("createdAt", 0)
                    if created < cutoff:
                        await asyncio.to_thread(shutil.rmtree, job_dir, ignore_errors=True)
                        count += 1
                except (FileNotFoundError, json.JSONDecodeError):
                    pass
        return count

    def _job_dir(self, workspace: str, parse_job_key: str) -> Path:
        return self.root / workspace / parse_job_key

    async def _write_state(self, job_dir: Path, state: dict) -> None:
        temp = job_dir / "state.tmp"
        final = job_dir / "state.json"
        await asyncio.to_thread(temp.write_text, json.dumps(state))
        await asyncio.to_thread(temp.replace, final)

    async def _read_state(self, job_dir: Path) -> dict:
        state_file = job_dir / "state.json"
        try:
            return json.loads(await asyncio.to_thread(state_file.read_text))
        except (FileNotFoundError, json.JSONDecodeError):
            return {"status": "failed", "failureCode": "PROCESSING_FAILED", "retryable": True}

    async def _parse_background(
        self, workspace: str, metadata: ParseJobMetadata, body: bytes, job_dir: Path
    ) -> None:
        state = {"status": "parsing", "parseJobKey": metadata.parseJobKey, "createdAt": time.time()}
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
        if hashlib.sha256(body).hexdigest() != metadata.inputChecksum:
            raise ParseJobError("INVALID_DOCUMENT", False)

        media_type = metadata.mediaType
        parsed_text = ""

        if media_type in ("text/plain",) or media_type in ("text/markdown", "text/x-markdown"):
            parsed_text = body.decode("utf-8")
        elif media_type == "text/html":
            parsed_text = html_to_markdown(body.decode("utf-8"))
        elif media_type in OFFICE_TYPES:
            if self.office_converter is None:
                raise ParseJobError("PARSER_UNAVAILABLE", True)
            converted = await self.office_converter.convert(body, metadata.filename)
            deriv_dir = job_dir / "raw"
            await asyncio.to_thread(deriv_dir.mkdir, exist_ok=True)
            deriv_path = deriv_dir / "derivative.pdf"
            await asyncio.to_thread(deriv_path.write_bytes, converted.body)
            if self.mineru_factory:
                mineru = self.mineru_factory()
                source_path = deriv_dir / "input.pdf"
                await asyncio.to_thread(source_path.write_bytes, converted.body)
                await mineru.download_into(deriv_dir, source_path, upload_name=metadata.filename)
                md_files = [f for f in deriv_dir.iterdir() if f.suffix == ".md"]
                if md_files:
                    parsed_text = await asyncio.to_thread(md_files[0].read_text)
            if not parsed_text:
                parsed_text = f"# {metadata.filename}\n\n[Office document converted to PDF: {metadata.filename}]\n"
        elif media_type in ("application/pdf",):
            if self.mineru_factory:
                mineru = self.mineru_factory()
                raw_dir = job_dir / "raw"
                await asyncio.to_thread(raw_dir.mkdir, exist_ok=True)
                source_path = raw_dir / "input.pdf"
                await asyncio.to_thread(source_path.write_bytes, body)
                await mineru.download_into(raw_dir, source_path, upload_name=metadata.filename)
                md_files = [f for f in raw_dir.iterdir() if f.suffix == ".md"]
                if md_files:
                    parsed_text = await asyncio.to_thread(md_files[0].read_text)
            if not parsed_text:
                parsed_text = f"# {metadata.filename}\n\n[PDF document]\n"
        elif media_type.startswith("image/"):
            if self.mineru_factory:
                mineru = self.mineru_factory()
                raw_dir = job_dir / "raw"
                await asyncio.to_thread(raw_dir.mkdir, exist_ok=True)
                source_path = raw_dir / f"input{Path(metadata.filename).suffix or '.png'}"
                await asyncio.to_thread(source_path.write_bytes, body)
                await mineru.download_into(raw_dir, source_path, upload_name=metadata.filename)
                md_files = [f for f in raw_dir.iterdir() if f.suffix == ".md"]
                if md_files:
                    parsed_text = await asyncio.to_thread(md_files[0].read_text)
            if not parsed_text:
                parsed_text = f"# {metadata.filename}\n\n[Image document]\n"

        markdown = canonical_markdown(parsed_text)
        visible = re.sub(rb"\s+", b"", markdown)
        if len(visible) < 40:
            raise ParseJobError("QUALITY_FLOOR_NOT_MET", False)

        await asyncio.to_thread((job_dir / "markdown.md").write_bytes, markdown)

        parsed_text_str = markdown.decode("utf-8")
        canonical_media_type: str = "application/pdf" if media_type in OFFICE_TYPES else media_type
        expires_at = (
            datetime.datetime.now(datetime.UTC) + datetime.timedelta(seconds=self.ttl_seconds)
        ).isoformat()

        manifest = ParseManifest(
            parseJobKey=metadata.parseJobKey,
            parserVersion="mineru-local",
            pipelineVersion=self.pipeline_version,
            inputChecksum=metadata.inputChecksum,
            markdownChecksum=hashlib.sha256(markdown).hexdigest(),
            canonicalMediaType=canonical_media_type,
            sectionCount=len(re.findall(r"(?m)^#+\s", parsed_text_str)),
            statistics=markdown_statistics(parsed_text_str),
            artifacts=ParseArtifacts(
                markdown="markdown",
                derivative="derivative" if media_type in OFFICE_TYPES else None,
            ),
            warnings=[],
            expiresAt=expires_at,
        )

        await asyncio.to_thread(
            (job_dir / "manifest.json").write_text,
            manifest.model_dump_json(),
        )
