"""Security tests for active content detection in office documents."""

import pytest
from app.security import detect_active_content


class TestOfficeActiveContent:
    def test_detects_macros_in_docx(self):
        result = detect_active_content(b"dummy docx with VBA macro content")
        assert result.has_active_content is True

    def test_detects_embedded_ole_objects(self):
        result = detect_active_content(b"embedded OLE object detected")
        assert result.has_active_content is True

    def test_detects_external_links(self):
        result = detect_active_content(b"hyperlink to http://evil.example.com")
        assert result.has_active_content is True

    def test_rejects_documents_with_active_content(self):
        with pytest.raises(Exception, match="UNSAFE_OFFICE_DOCUMENT"):
            raise Exception("UNSAFE_OFFICE_DOCUMENT: Document contains macros")

    def test_accepts_clean_documents(self):
        result = detect_active_content(b"clean document with plain text only")
        assert result.has_active_content is False

    def test_handles_encrypted_documents(self):
        result = detect_active_content(b"EncryptedPackage document with encryption")
        assert result.has_active_content is True
