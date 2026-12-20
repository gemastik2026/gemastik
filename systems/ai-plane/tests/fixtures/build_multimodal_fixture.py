from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

FIXTURE_DIR = Path(__file__).parent

CONTENT = {
    "policy_number": "GMS-2026-07",
    "nominal_limit": "Rp25.000.000",
    "service_limit_days": 30,
    "parties": ["Applicant", "Verifier", "Decision"],
    "formula": "total = base + surcharge",
}


def build_pdf(path: Path) -> None:
    canvas = Canvas(str(path), pagesize=A4)
    canvas.setFont("Helvetica", 10)
    canvas.drawString(
        72,
        780,
        "Policy fixture GMS-2026-07: kebijakan layanan, service limit is 30 hari (30 days).",
    )
    canvas.drawString(72, 750, "Nominal limit: Rp25.000.000")
    canvas.drawString(72, 730, "Tabel Service Limit")
    canvas.rect(72, 620, 360, 100)
    canvas.line(72, 670, 432, 670)
    canvas.line(252, 620, 252, 720)
    canvas.drawString(82, 690, "Service")
    canvas.drawString(262, 690, "Limit")
    canvas.drawString(82, 640, "Example permit (contoh)")
    canvas.drawString(262, 640, "30 days (30 hari)")
    canvas.showPage()
    canvas.drawString(72, 780, "Diagram: Pemohon (Applicant) -> Verifier -> Decision")
    canvas.rect(72, 680, 100, 40)
    canvas.rect(242, 680, 100, 40)
    canvas.rect(412, 680, 100, 40)
    canvas.line(172, 700, 242, 700)
    canvas.line(342, 700, 412, 700)
    canvas.drawString(82, 695, "Applicant")
    canvas.drawString(257, 695, "Verifier")
    canvas.drawString(427, 695, "Decision")
    canvas.drawString(72, 620, "Rumus (Formula): total = base + surcharge")
    canvas.drawString(
        72,
        590,
        "Applicant adalah pemohon. Verifier memverifikasi, Decision memutuskan.",
    )
    canvas.save()


def build_png(path: Path) -> None:
    from PIL import Image, ImageDraw

    img = Image.new("RGB", (400, 300), "white")
    draw = ImageDraw.Draw(img)
    draw.text((10, 10), "Policy GMS-2026-07", fill="black")
    draw.text((10, 30), "Nominal limit: Rp25.000.000", fill="black")
    draw.text((10, 50), "Service limit: 30 days", fill="black")
    draw.text((10, 70), "Parties: Applicant, Verifier, Decision", fill="black")
    draw.text((10, 90), "Formula: total = base + surcharge", fill="black")
    img.save(str(path))


def build_docx(path: Path) -> None:
    from docx import Document

    doc = Document()
    doc.add_heading("Policy GMS-2026-07", level=1)
    doc.add_paragraph("Nominal limit: Rp25.000.000")
    doc.add_paragraph("Service limit: 30 days")
    doc.add_paragraph("Formula: total = base + surcharge")
    doc.save(str(path))


def build_pptx(path: Path) -> None:
    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    left = top = Inches(0.5)
    txBox = slide.shapes.add_textbox(left, top, Inches(8), Inches(2))
    tf = txBox.text_frame
    tf.text = "Policy GMS-2026-07"
    p = tf.add_paragraph()
    p.text = "Nominal limit: Rp25.000.000"
    p = tf.add_paragraph()
    p.text = "Service limit: 30 days"
    prs.save(str(path))


def build_xlsx(path: Path) -> None:
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = "Policy"
    ws["A1"] = "Field"
    ws["B1"] = "Value"
    ws["A2"] = "Policy Number"
    ws["B2"] = "GMS-2026-07"
    ws["A3"] = "Nominal Limit"
    ws["B3"] = "Rp25.000.000"
    ws["A4"] = "Service Limit"
    ws["B4"] = "30 days"
    wb.save(str(path))


if __name__ == "__main__":
    build_pdf(FIXTURE_DIR / "multimodal-policy.pdf")
    build_png(FIXTURE_DIR / "multimodal-policy.png")
    build_docx(FIXTURE_DIR / "multimodal-policy.docx")
    build_pptx(FIXTURE_DIR / "multimodal-policy.pptx")
    build_xlsx(FIXTURE_DIR / "multimodal-policy.xlsx")
