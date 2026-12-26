import asyncio
import hashlib
import io
import json
import zipfile
from collections.abc import AsyncIterator, Callable, Coroutine
from pathlib import Path
from typing import override

import httpx
import pytest

from app.fast_mineru import FastMinerUClient, FastMinerUError

SOURCE_BYTES = b"%PDF-test"


def zip_payload(entries: dict[str, bytes]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return output.getvalue()


def task_created(
    *,
    task_id: str = "task-1",
    file_id: str = "file-1",
    status: str = "waiting-file",
    upload: bool = True,
) -> dict[str, object]:
    item: dict[str, object] = {
        "file_id": file_id,
        "file_name": "chat-file.pdf",
        "status": status,
    }
    if upload:
        item["upload"] = {
            "url": f"http://mineru-api:8000/v1/tasks/{task_id}/uploads/{file_id}",
            "headers": {"Content-Type": "application/octet-stream"},
            "expires_at": 1_900_000_000,
        }
    return {"task_id": task_id, "status": status, "files": [item]}


def task_detail(
    *,
    task_id: str = "task-1",
    file_id: str = "file-1",
    status: str = "completed",
    result_url: str | None = "http://mineru-api:8000/v1/files/file-1/content",
    error: dict[str, object] | None = None,
) -> dict[str, object]:
    item: dict[str, object] = {
        "file_id": file_id,
        "file_name": "chat-file.pdf",
        "status": status,
    }
    if result_url is not None:
        item["result_url"] = result_url
    if error is not None:
        item["error"] = error
    return {
        "task_id": task_id,
        "status": status,
        "output_formats": ["default"],
        "progress": {"completed": int(status == "completed"), "failed": 0, "total": 1},
        "files": [item],
    }


@pytest.mark.asyncio
async def test_fast_mineru_uses_v1_tasks_and_extracts_markdown(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.fast_mineru.POLL_INTERVAL_SECONDS", 0)
    payload = zip_payload(
        {
            "markdown.md": b"# Policy\n\nThe fast parser never calls a VLM.\n",
            "middle_json.json": b"{}",
            "structured_content.json": b"{}",
        }
    )
    calls: list[tuple[str, str]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, str(request.url)))
        if request.method == "POST" and request.url.path == "/v1/tasks":
            body = json.loads((await request.aread()).decode())
            assert body["files"] == [
                {
                    "file_name": "chat-file.pdf",
                    "bytes": len(SOURCE_BYTES),
                    "sha256sum": hashlib.sha256(SOURCE_BYTES).hexdigest(),
                }
            ]
            assert body["output_formats"] == ["default"]
            assert body["tier"] == "basic"
            assert body["ocr_mode"] == "auto"
            return httpx.Response(202, json=task_created(), request=request)
        if request.method == "PUT":
            assert request.url == httpx.URL("http://mineru-api:8000/v1/tasks/task-1/uploads/file-1")
            assert await request.aread() == SOURCE_BYTES
            assert request.headers["content-type"] == "application/octet-stream"
            return httpx.Response(
                200,
                json={"task_id": "task-1", "file_id": "file-1", "status": "pending"},
                request=request,
            )
        if request.method == "GET" and request.url.path == "/v1/tasks/task-1":
            return httpx.Response(200, json=task_detail(), request=request)
        if request.method == "GET" and request.url.path == "/v1/files/file-1/content":
            return httpx.Response(
                200,
                headers={"content-type": "application/zip"},
                content=payload,
                request=request,
            )
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    source = tmp_path / "input.pdf"
    source.write_bytes(SOURCE_BYTES)
    raw_dir = tmp_path / "raw"
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=5,
        transport=httpx.MockTransport(handler),
    )

    await client.download_into(raw_dir, source, upload_name="chat-file.pdf")

    assert calls == [
        ("POST", "http://mineru-api:8000/v1/tasks"),
        ("PUT", "http://mineru-api:8000/v1/tasks/task-1/uploads/file-1"),
        ("GET", "http://mineru-api:8000/v1/tasks/task-1"),
        ("GET", "http://mineru-api:8000/v1/files/file-1/content"),
    ]
    assert (raw_dir / "content.md").read_text() == (
        "# Policy\n\nThe fast parser never calls a VLM.\n"
    )


@pytest.mark.asyncio
async def test_fast_mineru_skips_upload_when_task_is_already_completed(
    tmp_path: Path,
) -> None:
    payload = zip_payload({"markdown.md": b"# Cached\n\nNo upload was needed.\n"})

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/v1/tasks":
            return httpx.Response(
                202,
                json=task_created(status="completed", upload=False),
                request=request,
            )
        if request.method == "GET" and request.url.path == "/v1/tasks/task-1":
            return httpx.Response(200, json=task_detail(), request=request)
        if request.method == "GET" and request.url.path == "/v1/files/file-1/content":
            return httpx.Response(200, content=payload, request=request)
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    source = tmp_path / "input.pdf"
    source.write_bytes(SOURCE_BYTES)
    raw_dir = tmp_path / "raw"
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=5,
        transport=httpx.MockTransport(handler),
    )

    await client.download_into(raw_dir, source, upload_name="chat-file.pdf")

    assert (raw_dir / "content.md").read_text() == "# Cached\n\nNo upload was needed.\n"


@pytest.mark.asyncio
async def test_fast_mineru_rejects_failed_polled_request(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.fast_mineru.POLL_INTERVAL_SECONDS", 0)

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(202, json=task_created(upload=False), request=request)
        if request.method == "GET" and request.url.path == "/v1/tasks/task-1":
            return httpx.Response(
                200,
                json=task_detail(
                    status="failed",
                    result_url=None,
                    error={"code": "parse_failed", "message": "failed"},
                ),
                request=request,
            )
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    source = tmp_path / "input.pdf"
    source.write_bytes(SOURCE_BYTES)
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=5,
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(FastMinerUError, match="FAST_PARSER_UNAVAILABLE"):
        await client.download_into(tmp_path / "raw", source)


@pytest.mark.asyncio
async def test_fast_mineru_times_out_during_polling(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.fast_mineru.POLL_INTERVAL_SECONDS", 0)
    started = asyncio.Event()
    release = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(202, json=task_created(upload=False), request=request)
        if request.method == "GET" and request.url.path == "/v1/tasks/task-1":
            started.set()
            await release.wait()
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    source = tmp_path / "input.pdf"
    source.write_bytes(SOURCE_BYTES)
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=0.25,
        transport=httpx.MockTransport(handler),
    )

    try:
        async with asyncio.timeout(2):
            with pytest.raises(FastMinerUError, match="FAST_PARSER_UNAVAILABLE"):
                await client.download_into(tmp_path / "raw", source)
        assert started.is_set()
    finally:
        release.set()


@pytest.mark.asyncio
async def test_fast_mineru_times_out_during_download(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.fast_mineru.POLL_INTERVAL_SECONDS", 0)
    started = asyncio.Event()
    release = asyncio.Event()

    class HangingStream(httpx.AsyncByteStream):
        @override
        async def __aiter__(self) -> AsyncIterator[bytes]:
            started.set()
            await release.wait()
            yield b""

    async def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return httpx.Response(202, json=task_created(upload=False), request=request)
        if request.method == "GET" and request.url.path == "/v1/tasks/task-1":
            return httpx.Response(200, json=task_detail(), request=request)
        if request.method == "GET" and request.url.path == "/v1/files/file-1/content":
            return httpx.Response(200, stream=HangingStream(), request=request)
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    source = tmp_path / "input.pdf"
    source.write_bytes(SOURCE_BYTES)
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=0.25,
        transport=httpx.MockTransport(handler),
    )

    try:
        async with asyncio.timeout(2):
            with pytest.raises(FastMinerUError, match="FAST_PARSER_UNAVAILABLE"):
                await client.download_into(tmp_path / "raw", source)
        assert started.is_set()
    finally:
        release.set()


@pytest.mark.asyncio
async def test_fast_mineru_rejects_invalid_zip_and_oversized_markdown(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("app.fast_mineru.POLL_INTERVAL_SECONDS", 0)

    def make_handler(
        body: bytes,
    ) -> Callable[[httpx.Request], Coroutine[None, None, httpx.Response]]:
        async def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "POST":
                return httpx.Response(
                    202,
                    json=task_created(status="completed", upload=False),
                    request=request,
                )
            if request.url.path == "/v1/tasks/task-1":
                return httpx.Response(200, json=task_detail(), request=request)
            if request.url.path == "/v1/files/file-1/content":
                return httpx.Response(
                    200,
                    headers={"content-type": "application/zip"},
                    content=body,
                    request=request,
                )
            raise AssertionError(f"unexpected request: {request.method} {request.url}")

        return handler

    source = tmp_path / "input.pdf"
    source.write_bytes(SOURCE_BYTES)
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=5,
        transport=httpx.MockTransport(make_handler(b"not-a-zip")),
    )
    with pytest.raises(FastMinerUError, match="FAST_PARSER_INVALID_RESPONSE"):
        await client.download_into(tmp_path / "raw-invalid", source)

    monkeypatch.setattr("app.fast_mineru.MAX_MARKDOWN_BYTES", 8)
    large = zip_payload({"markdown.md": b"# Markdown that exceeds the limit\n"})
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=5,
        transport=httpx.MockTransport(make_handler(large)),
    )
    with pytest.raises(FastMinerUError, match="FAST_PARSER_MARKDOWN_TOO_LARGE"):
        await client.download_into(tmp_path / "raw-large", source)
