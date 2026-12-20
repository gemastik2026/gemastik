import io
import zipfile
from pathlib import Path

import httpx
import pytest

from app.fast_mineru import FastMinerUClient


@pytest.mark.asyncio
async def test_fast_mineru_uses_pipeline_backend_and_extracts_markdown(
    tmp_path: Path,
) -> None:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr(
            "chat-file/auto/chat-file.md",
            "# Policy\n\nThe fast parser never calls a VLM.\n",
        )

    async def handler(request: httpx.Request) -> httpx.Response:
        body = await request.aread()
        assert request.url == httpx.URL("http://mineru-api:8000/file_parse")
        assert b'name="backend"\r\n\r\npipeline' in body
        assert b'name="parse_method"\r\n\r\nauto' in body
        assert b'name="formula_enable"\r\n\r\nfalse' in body
        assert b'name="table_enable"\r\n\r\ntrue' in body
        assert b'name="image_analysis"\r\n\r\nfalse' in body
        assert b'name="server_url"' not in body
        return httpx.Response(
            200,
            headers={"content-type": "application/zip"},
            content=output.getvalue(),
            request=request,
        )

    source = tmp_path / "input.pdf"
    source.write_bytes(b"%PDF-test")
    raw_dir = tmp_path / "raw"
    client = FastMinerUClient(
        "http://mineru-api:8000",
        timeout_seconds=5,
        transport=httpx.MockTransport(handler),
    )

    await client.download_into(raw_dir, source, upload_name="chat-file.pdf")

    assert (raw_dir / "content.md").read_text() == (
        "# Policy\n\nThe fast parser never calls a VLM.\n"
    )
