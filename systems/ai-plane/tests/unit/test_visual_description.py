import base64
import json

import httpx
import pytest

from app.visual_description import OllamaVisualDescriptionClient


@pytest.mark.asyncio
async def test_visual_description_client_sends_image_to_ollama() -> None:
    observed: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        observed["url"] = str(request.url)
        observed["payload"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={"message": {"content": "Visual: infografis alur PPID."}},
            request=request,
        )

    client = OllamaVisualDescriptionClient(
        "http://host.docker.internal:11434",
        transport=httpx.MockTransport(handler),
    )
    result = await client.describe(b"png-bytes", "image/png")

    assert result == "Visual: infografis alur PPID."
    assert observed["url"] == "http://host.docker.internal:11434/api/chat"
    payload = observed["payload"]
    assert isinstance(payload, dict)
    assert payload["model"] == "gemma4:e4b-it-qat"
    assert payload["stream"] is False
    assert payload["think"] is False
    assert payload["messages"][0]["images"] == [base64.b64encode(b"png-bytes").decode()]


@pytest.mark.asyncio
async def test_visual_description_client_rejects_empty_model_output() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"message": {"content": "   "}}, request=request)

    client = OllamaVisualDescriptionClient(
        "http://host.docker.internal:11434",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(RuntimeError, match="VISUAL_DESCRIPTION_EMPTY"):
        await client.describe(b"png-bytes", "image/png")
