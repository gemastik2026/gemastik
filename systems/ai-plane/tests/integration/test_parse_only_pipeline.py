import hashlib
import os
import tempfile
from pathlib import Path

import pytest

from app.contracts import DocumentMediaType, DocumentMetadata
from app.documents import DocumentError, inspect_document

DEFAULT_FIXTURES = Path(tempfile.gettempdir()) / "ai-plane-generated"
FIXTURES = Path(os.environ.get("AI_PLANE_GENERATED_FIXTURES", str(DEFAULT_FIXTURES)))

MEDIA_TYPES: dict[str, DocumentMediaType] = {
    "native.pdf": "application/pdf",
    "kebijakan.txt": "text/plain",
    "sop.md": "text/markdown",
    "halaman.html": "text/html",
    "gambar.png": "image/png",
    "foto.jpg": "image/jpeg",
    "image.webp": "image/webp",
    "dokumen.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "data.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "slide.pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


class TestApprovedFormats:
    @pytest.mark.parametrize("fixture_name", MEDIA_TYPES)
    async def test_fixture_inspection_passes(self, fixture_name: str) -> None:
        body = (FIXTURES / fixture_name).read_bytes()
        assert len(body) > 0
        media_type: DocumentMediaType = MEDIA_TYPES[fixture_name]
        metadata = DocumentMetadata(
            documentKey="a" * 64,
            filename=fixture_name,
            mediaType=media_type,
            contentChecksum=hashlib.sha256(body).hexdigest(),
            pipelineHash="b" * 64,
        )
        inspect_document(body, metadata, 104857600, 2000, 3000, 25000000)
        with pytest.raises(DocumentError, match="INVALID_DOCUMENT"):
            inspect_document(body + b"!", metadata, 104857600, 2000, 3000, 25000000)
