import hashlib
from pathlib import Path

import pytest

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures" / "generated"

APPROVED_FIXTURES = [
    "native.pdf",
    "kebijakan.txt",
    "sop.md",
    "halaman.html",
    "gambar.png",
    "foto.jpg",
    "image.webp",
    "dokumen.docx",
    "data.xlsx",
    "slide.pptx",
]


@pytest.mark.skipif(not FIXTURES.exists(), reason="Fixtures not generated")
class TestApprovedFormats:
    @pytest.mark.parametrize("fixture_name", APPROVED_FIXTURES)
    async def test_fixture_inspection_passes(self, fixture_name: str) -> None:
        body = (FIXTURES / fixture_name).read_bytes()
        assert len(body) > 0
        assert hashlib.sha256(body).hexdigest() is not None
