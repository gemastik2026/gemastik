import io
import os
import tempfile
import zipfile
from pathlib import Path

DEFAULT_FIXTURES = Path(tempfile.gettempdir()) / "ai-plane-generated"
FIXTURES = Path(os.environ.get("AI_PLANE_GENERATED_FIXTURES", str(DEFAULT_FIXTURES)))


def write(name: str, body: bytes) -> Path:
    path = FIXTURES / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    return path


def generate() -> None:
    from pypdf import PdfWriter

    pdf = PdfWriter()
    pdf.add_blank_page(100, 100)
    buf = io.BytesIO()
    pdf.write(buf)
    write("native.pdf", buf.getvalue())

    write("kebijakan.txt", b"# Kebijakan Privasi\n\nIni adalah kebijakan privasi.\n")

    write("sop.md", b"# SOP\n\n## Langkah 1\n\nLakukan ini.\n")

    write("halaman.html", b"<h1>Halaman</h1><p>Konten.</p>")

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (100, 100)).save(buf, "PNG")
    write("gambar.png", buf.getvalue())

    buf = io.BytesIO()
    Image.new("RGB", (100, 100)).save(buf, "JPEG")
    write("foto.jpg", buf.getvalue())

    buf = io.BytesIO()
    Image.new("RGB", (100, 100)).save(buf, "WebP")
    write("image.webp", buf.getvalue())

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "word/document.xml",
            b"<w:document><w:body><w:p><w:r><w:t>Test</w:t></w:r></w:p></w:body></w:document>",
        )
        zf.writestr(
            "[Content_Types].xml",
            b"<?xml version='1.0'?><Types xmlns='http://schemas.openxmlformats.org/package/2006/content-types'></Types>",
        )
    write("dokumen.docx", buf.getvalue())

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "xl/workbook.xml", b"<workbook><sheets><sheet name='Sheet1'/></sheets></workbook>"
        )
    write("data.xlsx", buf.getvalue())

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "ppt/presentation.xml",
            b"<p:presentation><p:sldIdLst><p:sldId id='1'/></p:sldIdLst></p:presentation>",
        )
    write("slide.pptx", buf.getvalue())

    print(f"Fixtures generated in {FIXTURES}")


if __name__ == "__main__":
    generate()
