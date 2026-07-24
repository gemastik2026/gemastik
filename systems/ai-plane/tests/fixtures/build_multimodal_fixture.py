from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen.canvas import Canvas

target = Path(__file__).with_name("multimodal-policy.pdf")
canvas = Canvas(str(target), pagesize=A4)
canvas.drawString(72, 780, "Policy fixture: service limit is 30 days.")
canvas.rect(72, 620, 360, 100)
canvas.line(72, 670, 432, 670)
canvas.line(252, 620, 252, 720)
canvas.drawString(82, 690, "Service")
canvas.drawString(262, 690, "Limit")
canvas.drawString(82, 640, "Example permit")
canvas.drawString(262, 640, "30 days")
canvas.showPage()
canvas.drawString(72, 780, "Diagram: Applicant -> Verifier -> Decision")
canvas.rect(72, 680, 100, 40)
canvas.rect(242, 680, 100, 40)
canvas.rect(412, 680, 100, 40)
canvas.line(172, 700, 242, 700)
canvas.line(342, 700, 412, 700)
canvas.drawString(82, 695, "Applicant")
canvas.drawString(257, 695, "Verifier")
canvas.drawString(427, 695, "Decision")
canvas.drawString(72, 620, "Formula: total = base + surcharge")
canvas.save()
