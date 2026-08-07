import base64

import httpx


MAX_DESCRIPTION_CHARS = 20_000


class VisualDescriptionError(RuntimeError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class OllamaVisualDescriptionClient:
    """Generate a bounded, factual Markdown description for one image."""

    def __init__(
        self,
        endpoint: str,
        *,
        model: str = "gemma4:e4b-it-qat",
        timeout_seconds: float = 300,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.endpoint = endpoint.rstrip("/")
        self.model = model
        self.timeout_seconds = timeout_seconds
        self.transport = transport

    async def describe(self, body: bytes, media_type: str) -> str:
        encoded = base64.b64encode(body).decode("ascii")
        payload = {
            "model": self.model,
            "messages": [
                {
                    "role": "user",
                    "content": (
                        "Analisis gambar ini dalam bahasa Indonesia. Tulis deskripsi "
                        "visual lengkap dan faktual dalam Markdown: judul, elemen visual, "
                        "semua teks yang terbaca, serta alur informasi dari kiri ke kanan. "
                        "Jangan mengarang informasi yang tidak terlihat."
                    ),
                    "images": [encoded],
                }
            ],
            "stream": False,
            "think": False,
            "options": {"temperature": 0.1, "num_predict": 1200},
        }
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(
                    self.timeout_seconds,
                    connect=min(30.0, self.timeout_seconds),
                ),
                transport=self.transport,
            ) as client:
                response = await client.post(f"{self.endpoint}/api/chat", json=payload)
                response.raise_for_status()
                data = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise VisualDescriptionError("VISUAL_DESCRIPTION_UNAVAILABLE") from error

        message = data.get("message") if isinstance(data, dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise VisualDescriptionError("VISUAL_DESCRIPTION_EMPTY")
        description = content.replace("\x00", "").strip()
        if not description:
            raise VisualDescriptionError("VISUAL_DESCRIPTION_EMPTY")
        return description[:MAX_DESCRIPTION_CHARS]


__all__ = ["OllamaVisualDescriptionClient", "VisualDescriptionError"]
