import io
import zipfile

import pytest

from app.documents import DocumentError, inspect_office
from app.security import detect_active_content


class TestOfficeActiveContent:
    def test_detects_macros_in_docx(self) -> None:
        result = detect_active_content(b"dummy docx with VBA macro content")
        assert result.has_active_content is True

    def test_detects_embedded_ole_objects(self) -> None:
        result = detect_active_content(b"embedded OLE object detected")
        assert result.has_active_content is True

    def test_detects_external_links(self) -> None:
        result = detect_active_content(b"hyperlink to http://evil.example.com")
        assert result.has_active_content is True

    def test_rejects_documents_with_active_content(self) -> None:
        body = io.BytesIO()
        with zipfile.ZipFile(body, "w") as archive:
            archive.writestr("word/document.xml", b"<document/>")
            archive.writestr("word/vbaProject.bin", b"macro")
        with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
            inspect_office(
                body.getvalue(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                10000,
                209715200,
            )

    def test_accepts_clean_documents(self) -> None:
        result = detect_active_content(b"clean document with plain text only")
        assert result.has_active_content is False

    def test_handles_encrypted_documents(self) -> None:
        result = detect_active_content(b"EncryptedPackage document with encryption")
        assert result.has_active_content is True
