import io
import zipfile

import pytest

from app.documents import DocumentError, inspect_office

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def office_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, content in entries.items():
            zf.writestr(name, content)
    return buf.getvalue()


def test_office_rejects_parent_paths() -> None:
    body = office_zip({"../escape.xml": b"x", "word/document.xml": b"x"})
    with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
        inspect_office(body, DOCX, 10_000, 209_715_200)


def test_office_rejects_external_relationships() -> None:
    body = office_zip(
        {
            "word/document.xml": b"x",
            "word/_rels/document.xml.rels": b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://evil.invalid/x" TargetMode="External"/></Relationships>',
            "[Content_Types].xml": b"x",
        }
    )
    with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
        inspect_office(body, DOCX, 10_000, 209_715_200)


def test_office_allows_external_hyperlinks() -> None:
    body = office_zip(
        {
            "word/document.xml": b"x",
            "word/_rels/document.xml.rels": b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/reference" TargetMode="External"/></Relationships>',
            "[Content_Types].xml": b"x",
        }
    )

    inspect_office(body, DOCX, 10_000, 209_715_200)


def test_office_allows_windows_local_attached_template_metadata() -> None:
    body = office_zip(
        {
            "word/document.xml": b"x",
            "word/_rels/settings.xml.rels": b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="file:///C:\\\\Users\\author\\template.dotx" TargetMode="External"/></Relationships>',
            "[Content_Types].xml": b"x",
        }
    )

    inspect_office(body, DOCX, 10_000, 209_715_200)


def test_office_rejects_macros() -> None:
    body = office_zip(
        {
            "word/document.xml": b"x",
            "word/vbaProject.bin": b"x",
        }
    )
    with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
        inspect_office(body, DOCX, 10_000, 209_715_200)


def test_office_rejects_encrypted_packages() -> None:
    body = office_zip(
        {
            "word/document.xml": b"x",
            "EncryptedPackage": b"x",
        }
    )
    with pytest.raises(DocumentError, match="UNSAFE_OFFICE_DOCUMENT"):
        inspect_office(body, DOCX, 10_000, 209_715_200)


def test_html_markdown_drops_active_and_remote_content() -> None:
    from app.parse_jobs import html_to_markdown

    markdown = html_to_markdown(
        "<h1>SOP</h1><script>alert(1)</script>"
        '<img src="https://evil.invalid/a.png" onerror="x"><p>Isi</p>'
    )
    assert markdown == "# SOP\n\nIsi\n"
