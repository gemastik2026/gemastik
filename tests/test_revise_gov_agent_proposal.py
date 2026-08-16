from __future__ import annotations

import base64
import gzip
import subprocess
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from lxml import etree


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "revise_gov_agent_proposal.py"
SOURCE = ROOT / "Proposal_GEMASTIK_XIX_Gov-Agent.docx"
LEGACY_DOCUMENT_XML = (
    ROOT / "tests" / "fixtures" / "gov_agent_legacy_document_xml.gz.b64"
)
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W}


def document_text(path: Path) -> str:
    with zipfile.ZipFile(path) as archive:
        root = etree.fromstring(archive.read("word/document.xml"))
    return " ".join("".join(root.xpath(".//w:t/text()", namespaces=NS)).split())


def archive_crcs(path: Path) -> dict[str, int]:
    with zipfile.ZipFile(path) as archive:
        return {item.filename: item.CRC for item in archive.infolist()}


def write_legacy_source(destination: Path) -> None:
    encoded = "".join(LEGACY_DOCUMENT_XML.read_text(encoding="ascii").split())
    legacy_document_xml = gzip.decompress(base64.b64decode(encoded))
    with zipfile.ZipFile(SOURCE, "r") as source_archive:
        with zipfile.ZipFile(destination, "w") as destination_archive:
            destination_archive.comment = source_archive.comment
            for item in source_archive.infolist():
                data = (
                    legacy_document_xml
                    if item.filename == "word/document.xml"
                    else source_archive.read(item.filename)
                )
                destination_archive.writestr(item, data)


class ReviseGovAgentProposalTest(unittest.TestCase):
    def test_verify_only_rejects_legacy_narrative_with_requirement_details(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            legacy_source = Path(temporary_directory) / "legacy.docx"
            write_legacy_source(legacy_source)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), str(legacy_source), "--verify-only"],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

            self.assertNotEqual(result.returncode, 0)
            self.assertIn("missing proposal requirements", result.stderr)

    def test_transform_produces_federated_platform_narrative(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            temporary_path = Path(temporary_directory)
            legacy_source = temporary_path / "legacy.docx"
            output = temporary_path / "revised.docx"
            write_legacy_source(legacy_source)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), str(legacy_source), str(output)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            body = document_text(output)
            for marker in (
                "platform AI agentik terfederasi",
                "prototipe integrasi PPID",
                "prototipe integrasi Dukcapil",
                "prototipe integrasi DPMPTSP",
                "AI-Assisted Skill Creator",
                "Akta Kelahiran, KTP Elektronik, dan Pindah Domisili",
                "Rekomendasi Penelitian/KKN, Izin Reklame, dan Izin Tenaga Kesehatan",
            ):
                self.assertIn(marker, body)
            for legacy_scope in (
                "difokuskan pada tiga proses layanan PPID",
                "Penerapan pada OPD di luar PPID",
                "Keempat inovasi tersebut",
                "studi kasus utama",
                "dasar studi kasus",
                "Integrasi Dukcapil dan DPMPTSP pada proposal ini merupakan prototipe",
            ):
                self.assertNotIn(legacy_scope, body)
            self.assertIn(
                "mendokumentasikan prototipe integrasi PPID dalam platform Gov-Agent",
                body,
            )

    def test_transform_preserves_ppid_evidence_and_package_media(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            temporary_path = Path(temporary_directory)
            legacy_source = temporary_path / "legacy.docx"
            output = temporary_path / "revised.docx"
            write_legacy_source(legacy_source)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), str(legacy_source), str(output)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            body = document_text(output)
            for evidence in (
                "Berdasarkan wawancara dengan pihak PPID Kabupaten Bojonegoro",
                "Laporan Akses Informasi Publik Kabupaten Bojonegoro Tahun 2025",
                "rekap layanan Januari-Juli 2026",
                "Gambar 1a. Masyarakat menanyakan informasi standar upah",
                "Gambar 1f. Masyarakat meminta arahan prosedur permohonan",
                "5 dari 7 permohonan tidak dikabulkan pada 2025",
                "5 dari 8 pada Jan-Jul 2026",
            ):
                self.assertIn(evidence, body)

            source_crcs = archive_crcs(legacy_source)
            output_crcs = archive_crcs(output)
            source_media = {
                name: crc for name, crc in source_crcs.items() if name.startswith("word/media/")
            }
            output_media = {
                name: crc for name, crc in output_crcs.items() if name.startswith("word/media/")
            }
            self.assertEqual(len(source_media), 26)
            self.assertEqual(output_media, source_media)
            self.assertEqual(set(output_crcs), set(source_crcs))
            for name, crc in source_crcs.items():
                if name != "word/document.xml":
                    self.assertEqual(output_crcs[name], crc)
            self.assertNotEqual(output_crcs["word/document.xml"], source_crcs["word/document.xml"])

    @unittest.skipUnless(
        shutil.which("libreoffice") and shutil.which("pdftotext"),
        "LibreOffice and Poppler are required for layout verification",
    )
    def test_render_does_not_strand_closing_copy_before_bibliography(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            temporary_path = Path(temporary_directory)
            legacy_source = temporary_path / "legacy.docx"
            output = temporary_path / "revised.docx"
            write_legacy_source(legacy_source)
            transform = subprocess.run(
                [sys.executable, str(SCRIPT), str(legacy_source), str(output)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(transform.returncode, 0, transform.stderr)

            render = subprocess.run(
                [
                    "libreoffice",
                    "--headless",
                    "--convert-to",
                    "pdf",
                    "--outdir",
                    str(temporary_path),
                    str(output),
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(render.returncode, 0, render.stderr)

            text_output = temporary_path / "revised.txt"
            extract = subprocess.run(
                [
                    "pdftotext",
                    "-layout",
                    str(temporary_path / "revised.pdf"),
                    str(text_output),
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(extract.returncode, 0, extract.stderr)
            pages = text_output.read_text(encoding="utf-8").split("\f")
            bibliography_index = next(
                index for index, page in enumerate(pages) if "DAFTAR PUSTAKA" in page
            )

            self.assertIn("Target Pengguna", pages[bibliography_index - 1])


if __name__ == "__main__":
    unittest.main()
