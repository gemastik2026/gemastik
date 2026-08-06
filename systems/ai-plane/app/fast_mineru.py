import asyncio
import io
import mimetypes
import zipfile
from pathlib import Path

import httpx


FAST_PARSER_VERSION = "mineru-pipeline-fast-v1"
MAX_RESPONSE_BYTES = 32 * 1024 * 1024
MAX_MARKDOWN_BYTES = 2 * 1024 * 1024


class FastMinerUError(RuntimeError):
    pass


class FastMinerUClient:
    """Small chat-only MinerU client that uses the CPU pipeline backend.

    The normal LightRAG parser remains responsible for the full hybrid/VLM
    knowledge pipeline. Chat attachments only need bounded Markdown context,
    so they use MinerU's hallucination-free ``pipeline`` backend instead.
    """

    parser_version = FAST_PARSER_VERSION

    def __init__(
        self,
        endpoint: str,
        *,
        timeout_seconds: float = 900,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.endpoint = endpoint.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.transport = transport

    async def download_into(
        self,
        raw_dir: Path,
        source_file_path: Path,
        *,
        upload_name: str | None = None,
    ) -> None:
        source_bytes = await asyncio.to_thread(source_file_path.read_bytes)
        filename = upload_name or source_file_path.name
        content_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
        form_data = {
            "lang_list": "ch",
            "backend": "pipeline",
            "parse_method": "auto",
            "formula_enable": "false",
            "table_enable": "false",
            "image_analysis": "false",
            "return_md": "true",
            "return_middle_json": "false",
            "return_model_output": "false",
            "return_content_list": "false",
            "return_images": "false",
            "response_format_zip": "true",
            "return_original_file": "false",
            "start_page_id": "0",
            "end_page_id": "99999",
        }
        timeout = httpx.Timeout(
            self.timeout_seconds,
            connect=min(30.0, self.timeout_seconds),
        )
        try:
            async with httpx.AsyncClient(
                timeout=timeout,
                transport=self.transport,
            ) as client:
                async with client.stream(
                    "POST",
                    f"{self.endpoint}/file_parse",
                    data=form_data,
                    files={"files": (filename, source_bytes, content_type)},
                ) as response:
                    response.raise_for_status()
                    payload = await self._read_bounded(response)
        except FastMinerUError:
            raise
        except (httpx.HTTPError, OSError) as error:
            raise FastMinerUError("FAST_PARSER_UNAVAILABLE") from error

        await asyncio.to_thread(self._write_markdown, raw_dir, payload)

    @staticmethod
    async def _read_bounded(response: httpx.Response) -> bytes:
        chunks: list[bytes] = []
        total = 0
        async for chunk in response.aiter_bytes():
            total += len(chunk)
            if total > MAX_RESPONSE_BYTES:
                raise FastMinerUError("FAST_PARSER_RESPONSE_TOO_LARGE")
            chunks.append(chunk)
        return b"".join(chunks)

    @staticmethod
    def _write_markdown(raw_dir: Path, payload: bytes) -> None:
        raw_dir.mkdir(parents=True, exist_ok=True)
        try:
            archive = zipfile.ZipFile(io.BytesIO(payload))
        except zipfile.BadZipFile as error:
            raise FastMinerUError("FAST_PARSER_INVALID_RESPONSE") from error

        with archive:
            markdown_entries = [
                entry
                for entry in archive.infolist()
                if not entry.is_dir() and entry.filename.lower().endswith(".md")
            ]
            if not markdown_entries:
                raise FastMinerUError("FAST_PARSER_EMPTY_OUTPUT")
            entry = markdown_entries[0]
            if entry.file_size > MAX_MARKDOWN_BYTES:
                raise FastMinerUError("FAST_PARSER_MARKDOWN_TOO_LARGE")
            markdown = archive.read(entry)

        temporary = raw_dir / ".content.md.tmp"
        temporary.write_bytes(markdown)
        temporary.replace(raw_dir / "content.md")


__all__ = ["FAST_PARSER_VERSION", "FastMinerUClient", "FastMinerUError"]
