import asyncio
import hashlib
import io
import json
import mimetypes
import time
import zipfile
from pathlib import Path
from urllib.parse import quote, urljoin

import httpx

FAST_PARSER_VERSION = "mineru4-basic-torch-cuda-v1"
MAX_RESPONSE_BYTES = 128 * 1024 * 1024
MAX_MARKDOWN_BYTES = 2 * 1024 * 1024
MAX_STATUS_BYTES = 64 * 1024
POLL_INTERVAL_SECONDS: float | None = None
POLL_INTERVALS_SECONDS = (0.25, 0.5, 1.0, 2.0)
TERMINAL_FAILURE_STATES = frozenset({"failed", "canceled", "submission_unknown", "partial"})


class FastMinerUError(RuntimeError):
    pass


class FastMinerUClient:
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

    def _task_payload(
        self,
        filename: str,
        source_bytes: bytes,
    ) -> dict[str, object]:
        return {
            "files": [
                {
                    "file_name": filename,
                    "bytes": len(source_bytes),
                    "sha256sum": hashlib.sha256(source_bytes).hexdigest(),
                }
            ],
            "output_formats": ["default"],
            "tier": "basic",
            "ocr_mode": "auto",
        }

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
        timeout = httpx.Timeout(
            self.timeout_seconds,
            connect=min(30.0, self.timeout_seconds),
        )
        deadline = time.monotonic() + self.timeout_seconds
        try:
            async with asyncio.timeout_at(deadline):
                async with httpx.AsyncClient(
                    timeout=timeout,
                    transport=self.transport,
                ) as client:
                    async with client.stream(
                        "POST",
                        f"{self.endpoint}/v1/tasks",
                        json=self._task_payload(filename, source_bytes),
                    ) as response:
                        response.raise_for_status()
                        task = await self._read_json_bounded(response, MAX_STATUS_BYTES)
                    task_id, item = self._task_item(task)
                    upload = item.get("upload")
                    if item.get("status") == "waiting-file" and isinstance(upload, dict):
                        upload_url = upload.get("url")
                        if not isinstance(upload_url, str) or not upload_url:
                            raise FastMinerUError("FAST_PARSER_INVALID_RESPONSE")
                        headers = upload.get("headers")
                        upload_headers = (
                            {str(key).lower(): str(value) for key, value in headers.items()}
                            if isinstance(headers, dict)
                            else {}
                        )
                        upload_headers.setdefault("content-type", content_type)
                        upload_headers["content-length"] = str(len(source_bytes))
                        async with client.stream(
                            "PUT",
                            urljoin(self.endpoint + "/", upload_url),
                            headers=upload_headers,
                            content=source_bytes,
                        ) as upload_response:
                            upload_response.raise_for_status()
                            await upload_response.aread()
                    result_url = await self._wait_for_result(client, task_id, task, deadline)
                    async with client.stream("GET", result_url) as result_response:
                        result_response.raise_for_status()
                        payload = await self._read_bounded(result_response)
        except FastMinerUError:
            raise
        except TimeoutError as error:
            raise FastMinerUError("FAST_PARSER_UNAVAILABLE") from error
        except (httpx.HTTPError, OSError, ValueError) as error:
            raise FastMinerUError("FAST_PARSER_UNAVAILABLE") from error

        await asyncio.to_thread(self._write_markdown, raw_dir, payload)

    @staticmethod
    def _task_item(task: dict[str, object]) -> tuple[str, dict[str, object]]:
        task_id = task.get("task_id")
        files = task.get("files")
        if (
            not isinstance(task_id, str)
            or not task_id
            or not isinstance(files, list)
            or len(files) != 1
            or not isinstance(files[0], dict)
        ):
            raise FastMinerUError("FAST_PARSER_INVALID_RESPONSE")
        return task_id, {str(key): value for key, value in files[0].items() if isinstance(key, str)}

    @staticmethod
    def _task_status(task: dict[str, object], item: dict[str, object]) -> str:
        return str(item.get("status") or task.get("status") or "").lower()

    @staticmethod
    def _poll_delay(attempt: int) -> float:
        if POLL_INTERVAL_SECONDS is not None:
            return max(0.0, float(POLL_INTERVAL_SECONDS))
        return POLL_INTERVALS_SECONDS[min(attempt, len(POLL_INTERVALS_SECONDS) - 1)]

    async def _wait_for_result(
        self,
        client: httpx.AsyncClient,
        task_id: str,
        initial_task: dict[str, object],
        deadline: float,
    ) -> str:
        task = initial_task
        _, item = self._task_item(task)
        status = self._task_status(task, item)
        if status == "completed":
            result_url = item.get("result_url")
            if isinstance(result_url, str) and result_url:
                return urljoin(self.endpoint + "/", result_url)
        elif status in TERMINAL_FAILURE_STATES:
            raise FastMinerUError("FAST_PARSER_UNAVAILABLE")
        status_url = f"{self.endpoint}/v1/tasks/{quote(task_id, safe='')}"
        attempt = 0
        while True:
            delay = self._poll_delay(attempt)
            attempt += 1
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise FastMinerUError("FAST_PARSER_UNAVAILABLE")
            if delay > 0:
                await asyncio.sleep(min(delay, remaining))
            async with client.stream("GET", status_url) as response:
                response.raise_for_status()
                task = await self._read_json_bounded(response, MAX_STATUS_BYTES)
            _, item = self._task_item(task)
            status = self._task_status(task, item)
            if status == "completed":
                result_url = item.get("result_url")
                if not isinstance(result_url, str) or not result_url:
                    raise FastMinerUError("FAST_PARSER_INVALID_RESPONSE")
                return urljoin(self.endpoint + "/", result_url)
            if status in TERMINAL_FAILURE_STATES:
                raise FastMinerUError("FAST_PARSER_UNAVAILABLE")

    @staticmethod
    async def _read_bounded(
        response: httpx.Response,
        limit: int | None = None,
    ) -> bytes:
        maximum = MAX_RESPONSE_BYTES if limit is None else limit
        chunks: list[bytes] = []
        total = 0
        async for chunk in response.aiter_bytes():
            total += len(chunk)
            if total > maximum:
                raise FastMinerUError("FAST_PARSER_RESPONSE_TOO_LARGE")
            chunks.append(chunk)
        return b"".join(chunks)

    @classmethod
    async def _read_json_bounded(
        cls,
        response: httpx.Response,
        limit: int,
    ) -> dict[str, object]:
        body = await cls._read_bounded(response, limit)
        try:
            payload = json.loads(body)
        except ValueError as error:
            raise FastMinerUError("FAST_PARSER_INVALID_RESPONSE") from error
        if not isinstance(payload, dict):
            raise FastMinerUError("FAST_PARSER_INVALID_RESPONSE")
        return {key: value for key, value in payload.items() if isinstance(key, str)}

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
