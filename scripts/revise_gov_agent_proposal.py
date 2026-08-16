#!/usr/bin/env python3
from __future__ import annotations

import argparse
import os
import sys
import tempfile
import zipfile
from copy import deepcopy
from pathlib import Path

from lxml import etree


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W}
XML = "http://www.w3.org/XML/1998/namespace"

EVIDENCE_MARKERS = (
    "Berdasarkan wawancara dengan pihak PPID Kabupaten Bojonegoro",
    "Laporan Akses Informasi Publik Kabupaten Bojonegoro Tahun 2025",
    "rekap layanan Januari-Juli 2026",
    "Gambar 1a. Masyarakat menanyakan informasi standar upah",
    "Gambar 1f. Masyarakat meminta arahan prosedur permohonan",
    "5 dari 7 permohonan tidak dikabulkan pada 2025",
    "5 dari 8 pada Jan-Jul 2026",
)

REQUIRED_MARKERS = (
    "platform AI agentik terfederasi",
    "prototipe integrasi PPID",
    "prototipe integrasi Dukcapil",
    "prototipe integrasi DPMPTSP",
    "Skill Creator",
    *EVIDENCE_MARKERS,
)

FORBIDDEN_MARKERS = (
    "difokuskan pada tiga proses layanan PPID",
    "Penerapan pada OPD di luar PPID",
    "Keempat inovasi tersebut",
    "studi kasus utama",
    "dasar studi kasus",
    "sistem PPID, prototipe integrasi Dukcapil",
    "Integrasi Dukcapil dan DPMPTSP pada proposal ini merupakan prototipe",
)

LATAR_EVIDENCE = (
    "Rangkaian contoh pada Gambar 1a-1f menunjukkan bahwa kebutuhan masyarakat "
    "dapat disampaikan melalui percakapan, tetapi penyelesaiannya masih bergantung "
    "pada petugas untuk menerjemahkan maksud pengguna, menjelaskan persyaratan satu "
    "per satu, dan mengarahkan kembali ke kanal pengajuan yang terpisah. Temuan PPID "
    "ini menjadi bukti lapangan atas pola yang juga dapat muncul pada layanan lain: "
    "warga berbicara dengan bahasa sehari-hari, sedangkan setiap instansi bekerja "
    "dengan prosedur, data, dan sistem yang berbeda. Gov-Agent menjembatani keduanya "
    "melalui percakapan terpandu yang membantu warga memahami prosedur, melengkapi "
    "data dan dokumen, serta menyiapkan pengajuan terstruktur sebelum diteruskan ke "
    "sistem instansi."
)

LATAR_PROTOTYPE_SCOPE = (
    "Prototipe integrasi PPID Kabupaten Bojonegoro memiliki prosedur yang jelas, "
    "bukti interaksi masyarakat-petugas, serta data layanan yang dapat digunakan "
    "sebagai baseline. Wawancara dan dokumentasi PPID menyediakan bukti lapangan "
    "atas kebutuhan layanan terpandu. Bersama prototipe integrasi Dukcapil dan "
    "prototipe integrasi DPMPTSP, ketiga integrasi menunjukkan bahwa pola Gov-Agent "
    "dapat digunakan "
    "untuk layanan informasi publik, administrasi kependudukan, dan perizinan tanpa "
    "melebur sistem masing-masing instansi."
)

LATAR_PLATFORM = (
    "Berdasarkan permasalahan tersebut, proposal ini mengusulkan Gov-Agent, platform "
    "AI agentik terfederasi sebagai satu pintu interaksi untuk memperoleh informasi "
    "resmi, mengajukan layanan, dan memantau status. Setiap instansi tetap mengelola "
    "aplikasi, data, aturan bisnis, dan kewenangannya, sedangkan Gov-Agent "
    "mengorkestrasi kemampuan yang dibutuhkan melalui Service Skill dan Institution "
    "Adapter berbasis Model Context Protocol (MCP). Dengan basis pengetahuan resmi, "
    "validasi, konfirmasi eksplisit, dan integrasi berbatas kewenangan, Gov-Agent "
    "menghadirkan layanan lintas instansi tanpa membangun ulang sistem yang telah ada."
)

OBJECTIVES = (
    "Mengembangkan platform layanan publik berbasis percakapan yang membantu "
    "masyarakat memahami prosedur, memenuhi persyaratan, mengajukan layanan, dan "
    "memantau status melalui satu antarmuka.",
    "Mengembangkan arsitektur AI agentik terfederasi yang menghubungkan Gov-Agent "
    "dengan prototipe integrasi PPID, Dukcapil, dan DPMPTSP tanpa mengambil alih "
    "aturan bisnis atau kewenangan instansi.",
    "Menyediakan Skill Creator berbantuan AI agar administrator nonteknis dapat "
    "menerjemahkan proses layanan menjadi Service Skill yang terstruktur, teruji, dan "
    "siap diterbitkan.",
    "Mengevaluasi proof of concept melalui skenario end-to-end lintas instansi, "
    "kelengkapan pengajuan, keamanan tindakan transaksional, keberhasilan tugas, dan "
    "pengalaman pengguna.",
)

BOUNDARIES = (
    "Proof of concept mencakup prototipe integrasi PPID, Dukcapil, dan DPMPTSP "
    "dengan masing-masing tiga alur prioritas.",
    "Basis pengetahuan dan aturan layanan berasal dari sumber serta konfigurasi "
    "masing-masing instansi.",
    "Gov-Agent bertindak sebagai asisten dan orkestrator; keputusan administratif, "
    "validasi bisnis akhir, penyimpanan data, status, dan nomor registrasi tetap "
    "berasal dari sistem serta petugas institusi.",
    "Interaksi utama menggunakan Bahasa Indonesia dan setiap operasi tulis memerlukan "
    "data lengkap, rangkuman, serta konfirmasi eksplisit warga.",
    "Ketiga integrasi diimplementasikan sebagai prototipe untuk menguji pola federasi "
    "lintas instansi.",
)

SOLUTION_OVERVIEW = (
    "Gov-Agent merupakan platform layanan publik berbasis AI agentik yang "
    "menggabungkan pencarian informasi resmi dan eksekusi prosedur layanan dalam satu "
    "percakapan. Knowledge Base resmi menjaga jawaban tetap terikat pada sumber "
    "institusi, sedangkan Service Skill memuat tujuan layanan, data dan dokumen wajib, "
    "aturan validasi, tahapan, kebutuhan konfirmasi, serta tool institusi yang "
    "diizinkan. Dengan cara ini, perilaku layanan dapat diperiksa dan diperbarui tanpa "
    "bergantung pada prompt model semata."
)

SOLUTION_INTEGRATION = (
    "Integrasi dilakukan melalui Institution Adapter berbasis MCP yang mengekspos "
    "fungsi bertipe dan berbatas kewenangan, bukan akses database secara langsung. "
    "Gov-Agent terhubung dengan prototipe integrasi PPID, Dukcapil, dan DPMPTSP "
    "melalui adapter masing-masing. Berdasarkan kebutuhan warga dan state percakapan, "
    "Gov-Agent memilih Service Skill serta tool yang sesuai; operasi tulis dijalankan "
    "setelah pemeriksaan kelengkapan dan konfirmasi eksplisit. Pola ini menjadikan "
    "Gov-Agent lapisan federasi layanan, bukan sekadar chatbot informasi."
)

SKILL_CREATOR_INNOVATION = (
    "AI-Assisted Skill Creator, yaitu ruang kerja berbantuan AI yang membantu "
    "administrator nonteknis menerjemahkan SOP, persyaratan, validasi, dan tahapan "
    "layanan menjadi Service Skill. Administrator tetap meninjau, menguji, menyimpan, "
    "dan menerbitkan Skill sebelum digunakan Gov-Agent."
)

ARCHITECTURE_TEXT = (
    "Arsitektur Gov-Agent terdiri atas Access Layer, Gov-Agent Platform Layer, dan "
    "Institution Layer. Prototipe integrasi PPID, Dukcapil, dan DPMPTSP menggunakan "
    "pola koneksi institusi yang sama, sehingga setiap sistem dapat terhubung tanpa "
    "melebur data atau proses internalnya."
)

ARCHITECTURE_CAPTION = (
    "Gambar 2. Arsitektur tiga lapis Gov-Agent dengan koneksi prototipe integrasi "
    "PPID pada Institution Layer."
)

PROCESS_INTRO = (
    "Proses bisnis Gov-Agent dimulai ketika masyarakat menyampaikan kebutuhan melalui "
    "antarmuka percakapan. Orkestrator mengidentifikasi instansi, memilih Service Skill "
    "dan tool yang sesuai, lalu memandu pencarian informasi, pelacakan status, atau "
    "pengajuan layanan. Knowledge Base menjadi sumber jawaban resmi, sedangkan Service "
    "Skill mengendalikan pengumpulan data, validasi, tinjauan, konfirmasi, dan eksekusi."
)

PROCESS_DOMAINS = (
    "Prototipe integrasi PPID mencakup Permohonan Informasi Publik, Keberatan "
    "Informasi, dan Pelacakan Status.",
    "Prototipe integrasi Dukcapil mencakup Akta Kelahiran, KTP Elektronik, dan Pindah "
    "Domisili.",
    "Prototipe integrasi DPMPTSP mencakup Rekomendasi Penelitian/KKN, Izin Reklame, "
    "dan Izin Tenaga Kesehatan.",
)

SKILL_CREATOR_PROCESS = (
    "Untuk menambahkan atau memperbarui layanan, administrator dapat menjelaskan "
    "proses dengan bahasa operasional melalui Skill Creator. AI membantu menyusunnya "
    "menjadi Service Skill yang terstruktur, kemudian administrator meninjau dan "
    "memvalidasinya sebelum publikasi. Dengan demikian, perluasan layanan tidak "
    "bergantung pada kemampuan menulis konfigurasi teknis secara manual."
)

SCREENSHOT_INTRO = (
    "Rangkaian gambar berikut mendokumentasikan prototipe integrasi PPID dalam "
    "platform Gov-Agent. Antarmuka warga, percakapan, dan Staff Workspace menunjukkan "
    "penerapan pola layanan terpandu dari kebutuhan awal hingga tindak lanjut petugas. "
    "Gambar 4 menunjukkan halaman beranda sebagai titik awal masyarakat mengakses "
    "Gov-Agent dari portal Pemerintah Kabupaten Bojonegoro."
)

SCREENSHOT_ENTRY_POINTS = (
    "Setelah memasuki Gov-Agent, Gambar 5 menunjukkan enam entry point PPID: Cari "
    "Informasi Publik, Permohonan Informasi, Keberatan Informasi, Cek Status "
    "Permohonan, Kategori Informasi, dan PPID Pelaksana. PPID merupakan salah satu "
    "domain layanan; kebutuhan Dukcapil dan DPMPTSP tetap disampaikan melalui "
    "antarmuka percakapan Gov-Agent yang sama."
)

SCREENSHOT_FEDERATION = (
    "Ketiga prototipe integrasi memisahkan antarmuka warga dan workspace petugas. "
    "Rangkaian gambar menunjukkan penerapannya pada PPID; Dukcapil dan DPMPTSP "
    "memiliki proses, data, dan workspace masing-masing, sementara Gov-Agent menjadi "
    "pintu interaksi bersama. Administrator institusi juga memperoleh Skill Creator "
    "untuk menyusun kemampuan layanan baru dengan bantuan AI tanpa harus menulis "
    "konfigurasi teknis dari awal."
)

USAGE_STEPS = (
    "Pengguna membuka Gov-Agent melalui portal layanan pemerintah.",
    "Pengguna menyampaikan kebutuhan menggunakan bahasa sehari-hari.",
    "Gov-Agent mengidentifikasi instansi dan memilih Service Skill yang relevan.",
    "Gov-Agent membaca pengetahuan resmi dan menjelaskan prosedur serta persyaratan "
    "layanan.",
    "Gov-Agent mengumpulkan data dan dokumen secara bertahap lalu memvalidasi "
    "kelengkapannya.",
    "Pengguna meninjau rangkuman, melakukan koreksi bila perlu, dan memberikan "
    "konfirmasi eksplisit.",
    "Institution Adapter terkait menjalankan fungsi yang diizinkan dan mengembalikan "
    "hasil resmi.",
    "Petugas institusi memverifikasi dan memproses pengajuan melalui workspace milik "
    "instansinya.",
    "Pengguna memantau status dan tindak lanjut melalui Gov-Agent.",
)

USAGE_ADMIN = (
    "Saat menambah atau memperbarui layanan, administrator institusi menggunakan Skill "
    "Creator untuk menerjemahkan proses operasional menjadi Service Skill, mengujinya, "
    "dan menerbitkannya setelah validasi."
)


def qn(local: str) -> str:
    return f"{{{W}}}{local}"


def normalized_text(node: etree._Element) -> str:
    return " ".join("".join(node.xpath(".//w:t/text()", namespaces=NS)).split())


def replace_paragraph_text(paragraph: etree._Element, text: str) -> None:
    p_pr = paragraph.find(qn("pPr"))
    first_r_pr = paragraph.find(f".//{qn('rPr')}")
    for child in list(paragraph):
        if child is not p_pr:
            paragraph.remove(child)
    run = etree.Element(qn("r"))
    if first_r_pr is not None:
        run.append(deepcopy(first_r_pr))
    text_node = etree.SubElement(run, qn("t"))
    if text != text.strip():
        text_node.set(f"{{{XML}}}space", "preserve")
    text_node.text = text
    paragraph.append(run)


def find_unique_paragraph(root: etree._Element, marker: str) -> etree._Element:
    matches = [
        paragraph
        for paragraph in root.xpath(".//w:p", namespaces=NS)
        if marker in normalized_text(paragraph)
    ]
    if len(matches) != 1:
        raise ValueError(
            f"expected one paragraph containing {marker!r}, found {len(matches)}"
        )
    return matches[0]


def replace_unique_paragraph(
    root: etree._Element, marker: str, replacement: str
) -> etree._Element:
    paragraph = find_unique_paragraph(root, marker)
    replace_paragraph_text(paragraph, replacement)
    return paragraph


def insert_cloned_paragraph_after(
    anchor: etree._Element, template: etree._Element, text: str
) -> etree._Element:
    paragraph = deepcopy(template)
    replace_paragraph_text(paragraph, text)
    anchor.addnext(paragraph)
    return paragraph


def replace_cell_text(cell: etree._Element, text: str) -> None:
    paragraphs = cell.xpath("./w:p", namespaces=NS)
    if not paragraphs:
        paragraph = etree.SubElement(cell, qn("p"))
        paragraphs = [paragraph]
    replace_paragraph_text(paragraphs[0], text)
    for extra in paragraphs[1:]:
        cell.remove(extra)


def set_table_row(row: etree._Element, values: list[str]) -> None:
    cells = row.xpath("./w:tc", namespaces=NS)
    if len(cells) != len(values):
        raise ValueError("table column count does not match replacement values")
    for cell, value in zip(cells, values, strict=True):
        replace_cell_text(cell, value)


def find_unique_table_row(table: etree._Element, marker: str) -> etree._Element:
    matches = []
    for row in table.xpath("./w:tr", namespaces=NS):
        cells = row.xpath("./w:tc", namespaces=NS)
        if cells and marker in normalized_text(cells[0]):
            matches.append(row)
    if len(matches) != 1:
        raise ValueError(f"expected one table row containing {marker!r}, found {len(matches)}")
    return matches[0]


def replace_table_row(table: etree._Element, marker: str, values: list[str]) -> None:
    set_table_row(find_unique_table_row(table, marker), values)


def append_table_row(table: etree._Element, values: list[str]) -> etree._Element:
    rows = table.xpath("./w:tr", namespaces=NS)
    if not rows:
        raise ValueError("cannot append to an empty table")
    row = deepcopy(rows[-1])
    set_table_row(row, values)
    table.append(row)
    return row


def assert_markers(root: etree._Element, markers: tuple[str, ...], label: str) -> None:
    body = normalized_text(root)
    missing = [marker for marker in markers if marker not in body]
    if missing:
        raise ValueError(f"missing {label}: " + ", ".join(missing))


def verify_document(root: etree._Element) -> None:
    body = normalized_text(root)
    missing = [marker for marker in REQUIRED_MARKERS if marker not in body]
    if missing:
        raise ValueError("missing proposal requirements: " + ", ".join(missing))
    forbidden = [marker for marker in FORBIDDEN_MARKERS if marker in body]
    if forbidden:
        raise ValueError("legacy proposal scope remains: " + ", ".join(forbidden))


def transform_document(root: etree._Element) -> None:
    assert_markers(root, EVIDENCE_MARKERS, "PPID evidence")

    replace_unique_paragraph(
        root,
        "Kondisi ini memperkuat kebutuhan Gov-Agent sebagai guided service interface",
        LATAR_EVIDENCE,
    )
    replace_unique_paragraph(
        root,
        "Sebagai proof of concept, proposal ini memfokuskan implementasi",
        LATAR_PROTOTYPE_SCOPE,
    )
    replace_unique_paragraph(
        root,
        "Berdasarkan permasalahan tersebut, proposal ini mengusulkan Gov-Agent",
        LATAR_PLATFORM,
    )

    objective_one = replace_unique_paragraph(
        root,
        "mengajukan permohonan berdasarkan sumber resmi",
        OBJECTIVES[0],
    )
    replace_unique_paragraph(
        root,
        "Mengembangkan arsitektur integrasi terfederasi",
        OBJECTIVES[1],
    )
    objective_three = replace_unique_paragraph(
        root,
        "Mengevaluasi proof of concept melalui skenario layanan end-to-end",
        OBJECTIVES[2],
    )
    insert_cloned_paragraph_after(objective_three, objective_one, OBJECTIVES[3])

    replace_unique_paragraph(
        root,
        "Gov-Agent membantu mengurangi klarifikasi berulang",
        "Gov-Agent membantu mengurangi klarifikasi berulang melalui validasi sebelum "
        "pengajuan diteruskan. Administrator institusi dapat memperbarui kemampuan "
        "layanan melalui Skill Creator berbantuan AI, sementara sistem instansi tetap "
        "menjadi sumber keputusan dan hasil administratif.",
    )
    replace_unique_paragraph(
        root,
        "Gov-Agent mendukung evaluasi pelayanan melalui data interaksi",
        "Gov-Agent mendukung evaluasi pelayanan melalui data interaksi dan transaksi "
        "yang terdokumentasi. Pola Service Skill dan Institution Adapter dapat digunakan "
        "kembali untuk memperluas layanan tanpa membangun ulang sistem yang telah "
        "berjalan.",
    )

    boundary_markers = (
        "Implementasi proof of concept Gov-Agent difokuskan",
        "Basis pengetahuan dibangun dari sumber resmi PPID",
        "Gov-Agent berfungsi sebagai asisten digital dan orkestrator layanan",
        "Interaksi utama antara pengguna dan sistem menggunakan Bahasa Indonesia",
        "Penerapan pada OPD di luar PPID",
    )
    for marker, replacement in zip(boundary_markers, BOUNDARIES, strict=True):
        replace_unique_paragraph(root, marker, replacement)

    replace_unique_paragraph(
        root,
        "Gov-Agent merupakan platform layanan publik berbasis AI agentik yang",
        SOLUTION_OVERVIEW,
    )
    replace_unique_paragraph(
        root,
        "Integrasi dengan sistem pemerintah dilakukan melalui Institution Adapter",
        SOLUTION_INTEGRATION,
    )
    innovation_four = find_unique_paragraph(
        root, "Grounded and Human-in-the-Loop Agentic AI"
    )
    insert_cloned_paragraph_after(
        innovation_four, innovation_four, SKILL_CREATOR_INNOVATION
    )
    replace_unique_paragraph(
        root,
        "Keempat inovasi tersebut membentuk transformasi",
        "Kelima inovasi tersebut membentuk transformasi dari kanal digital yang "
        "terpisah menjadi layanan terpadu lintas instansi. Perbandingan proses layanan "
        "saat ini (AS-IS) dan proses dengan Gov-Agent (TO-BE) ditunjukkan pada Tabel 1.",
    )

    tables = root.xpath(".//w:tbl", namespaces=NS)
    if len(tables) != 9:
        raise ValueError(f"expected 9 proposal tables, found {len(tables)}")

    replace_table_row(
        tables[2],
        "Perpindahan dari informasi ke pengajuan",
        [
            "Perpindahan dari informasi ke pengajuan dan pelacakan terjadi melalui "
            "kanal berbeda.",
            "Informasi, pengajuan, pelacakan status, dan tindak lanjut dapat berlanjut "
            "dalam satu konteks percakapan lintas layanan.",
        ],
    )

    replace_unique_paragraph(
        root,
        "Arsitektur Gov-Agent terdiri atas Access Layer",
        ARCHITECTURE_TEXT,
    )
    replace_unique_paragraph(
        root,
        "Gambar 2. Arsitektur tiga lapis Gov-Agent",
        ARCHITECTURE_CAPTION,
    )

    process_intro = replace_unique_paragraph(
        root,
        "Proses bisnis Gov-Agent dimulai ketika masyarakat menyampaikan kebutuhan",
        PROCESS_INTRO,
    )
    replace_unique_paragraph(
        root,
        "Untuk Permohonan Informasi Publik, pengguna menyampaikan",
        PROCESS_DOMAINS[0],
    )
    replace_unique_paragraph(
        root,
        "Untuk Keberatan Informasi, Gov-Agent menggunakan",
        PROCESS_DOMAINS[1],
    )
    process_three = replace_unique_paragraph(
        root,
        "Untuk Pelacakan Status, pengguna memasukkan",
        PROCESS_DOMAINS[2],
    )
    insert_cloned_paragraph_after(
        process_three, process_intro, SKILL_CREATOR_PROCESS
    )

    readiness_rows = {
        "Regulasi dan Kelembagaan": [
            "Regulasi dan Kelembagaan",
            "Bukti wawancara, data layanan, SOP, dan kesiapan kelembagaan PPID tersedia "
            "sebagai bukti lapangan; alur prototipe integrasi PPID, Dukcapil, dan "
            "DPMPTSP telah dipetakan.",
            "Memformalkan Service Skill dan tata kelola integrasi lintas instansi, "
            "termasuk hak akses, audit, dan eskalasi.",
        ],
        "Infrastruktur Fisik, TIK, dan Sosial": [
            "Infrastruktur Fisik, TIK, dan Sosial",
            "Tersedia satu Gov-Agent, tiga sistem institusi, Staff Workspace, serta "
            "koneksi MCP masing-masing.",
            "Menyiapkan deployment, monitoring, pencadangan, autentikasi petugas, dan "
            "kanal pendampingan pengguna.",
        ],
        "Aplikasi dan Data": [
            "Aplikasi dan Data",
            "Proof of concept telah memiliki antarmuka warga, Knowledge Base, Service "
            "Skill, Skill Creator, dan tiga Institution Adapter.",
            "Menjalankan pembaruan sumber, pengujian retrieval dan workflow, serta "
            "penguatan validasi data untuk perluasan layanan.",
        ],
        "Literasi Stakeholder dan Pengguna": [
            "Literasi Stakeholder dan Pengguna",
            "Masyarakat dan petugas memiliki tingkat literasi digital yang beragam; "
            "administrator nonteknis memahami proses layanan institusinya.",
            "Menyediakan panduan, simulasi skenario, onboarding Skill Creator, kanal "
            "umpan balik, dan SOP eskalasi.",
        ],
    }
    for marker, values in readiness_rows.items():
        replace_table_row(tables[4], marker, values)

    risk_row = find_unique_table_row(tables[5], "Data permohonan tidak lengkap")
    risk_cells = risk_row.xpath("./w:tc", namespaces=NS)
    replace_cell_text(
        risk_cells[1],
        normalized_text(risk_cells[1]).replace(
            "sistem PPID tetap melakukan validasi bisnis akhir",
            "sistem institusi tetap melakukan validasi bisnis akhir",
        ),
    )
    append_table_row(
        tables[5],
        [
            "Konfigurasi layanan tidak sesuai proses instansi",
            "Skill Creator menghasilkan draft terstruktur yang harus ditinjau, "
            "divalidasi, dan diterbitkan administrator sebelum tersedia bagi Gov-Agent.",
        ],
    )

    replace_table_row(
        tables[6],
        "Menjamin keberhasilan tugas end-to-end",
        [
            "Menjamin keberhasilan tugas end-to-end",
            "Task completion rate untuk pemilihan instansi dan penyelesaian sembilan "
            "alur prototipe",
            "Sembilan alur utama harus menyelesaikan langkah yang benar dan "
            "mengembalikan hasil dari sumber atau tool institusi yang sesuai.",
        ],
    )
    replace_table_row(
        tables[6],
        "Mengukur penerimaan pengguna",
        [
            "Mengukur penerimaan pengguna",
            "Waktu penyelesaian tugas, tingkat keberhasilan, dan umpan balik usability "
            "dari masyarakat, petugas, serta administrator institusi",
            "Diukur pada pilot atau simulasi pengguna untuk membandingkan kemudahan "
            "penggunaan dan beban verifikasi.",
        ],
    )
    append_table_row(
        tables[6],
        [
            "Mempercepat perluasan layanan",
            "Keberhasilan administrator nonteknis menyusun dan memvalidasi Service Skill "
            "melalui Skill Creator",
            "Skill baru memiliki tujuan, field, validasi, tool, konfirmasi, dan skenario "
            "uji yang lengkap sebelum diterbitkan.",
        ],
    )

    replace_unique_paragraph(
        root,
        "Sebagai validasi awal, prototipe telah disimulasikan",
        "Validasi awal dilakukan melalui skenario terkontrol pada prototipe integrasi "
        "PPID, Dukcapil, dan DPMPTSP serta Skill Creator. Hasil fungsionalnya "
        "dirangkum pada Tabel 6.",
    )
    validation_labels = (
        ("Pertanyaan prosedural PPID", "Prototipe PPID – Pertanyaan prosedural"),
        ("Permohonan Informasi Publik", "Prototipe PPID – Permohonan informasi"),
        ("Pelacakan Status", "Prototipe PPID – Pelacakan status"),
        ("Keberatan Informasi", "Prototipe PPID – Keberatan informasi"),
    )
    for marker, replacement in validation_labels:
        row = find_unique_table_row(tables[7], marker)
        first_cell = row.xpath("./w:tc", namespaces=NS)[0]
        replace_cell_text(first_cell, replacement)
    append_table_row(
        tables[7],
        [
            "Prototipe Dukcapil",
            "Memilih Service Skill yang sesuai, membaca persyaratan, memvalidasi draft, "
            "meminta konfirmasi, dan mengembalikan tiket/status dari tool Dukcapil.",
            "Berhasil; tiga alur prototipe tersedia untuk Akta Kelahiran, KTP "
            "Elektronik, dan Pindah Domisili.",
        ],
    )
    append_table_row(
        tables[7],
        [
            "Prototipe DPMPTSP",
            "Menjalankan pola layanan yang sama dengan persyaratan dan tool milik "
            "DPMPTSP.",
            "Berhasil; tiga alur prototipe tersedia untuk Rekomendasi Penelitian/KKN, "
            "Izin Reklame, dan Izin Tenaga Kesehatan.",
        ],
    )
    append_table_row(
        tables[7],
        [
            "Skill Creator",
            "Membantu admin menerjemahkan proses layanan menjadi Service Skill yang "
            "tervalidasi.",
            "Berhasil; AI membantu penyusunan paket Skill, pengujian perilaku, dan "
            "kesiapan publikasi melalui kontrol admin.",
        ],
    )

    replace_unique_paragraph(
        root,
        "Pada tahap ini telah dikembangkan prototipe Gov-Agent",
        SCREENSHOT_INTRO,
    )
    replace_unique_paragraph(
        root,
        "Setelah memasuki Gov-Agent, Gambar 5 menunjukkan enam entry point PPID",
        SCREENSHOT_ENTRY_POINTS,
    )
    staff_workspace = find_unique_paragraph(
        root, "Setelah berhasil login, petugas diarahkan ke Staff Workspace"
    )
    insert_cloned_paragraph_after(
        staff_workspace, staff_workspace, SCREENSHOT_FEDERATION
    )

    usage_markers = (
        "Pengguna membuka Gov-Agent melalui portal Pemerintah Kabupaten Bojonegoro/PPID",
        "Pengguna memilih layanan atau menyampaikan kebutuhan",
        "Gov-Agent menentukan apakah kebutuhan berupa pencarian informasi",
        "Untuk pengajuan layanan, Gov-Agent mengumpulkan data",
        "Sistem menampilkan ringkasan data dan tujuan tindakan",
        "Institution Adapter menjalankan fungsi PPID",
        "Petugas PPID melakukan verifikasi",
        "Pengguna memantau status melalui Gov-Agent",
    )
    usage_template = find_unique_paragraph(root, usage_markers[0])
    usage_last = None
    for marker, replacement in zip(usage_markers, USAGE_STEPS[:8], strict=True):
        usage_last = replace_unique_paragraph(root, marker, replacement)
    if usage_last is None:
        raise ValueError("usage steps were not updated")
    usage_nine = insert_cloned_paragraph_after(
        usage_last, usage_template, USAGE_STEPS[8]
    )
    usage_intro = find_unique_paragraph(
        root, "Dokumentasi penggunaan menggambarkan tahapan interaksi masyarakat"
    )
    insert_cloned_paragraph_after(usage_nine, usage_intro, USAGE_ADMIN)

    replace_unique_paragraph(
        root,
        "Gov-Agent dirancang untuk masyarakat, petugas PPID, administrator sistem",
        "Gov-Agent dirancang untuk masyarakat, petugas instansi, administrator "
        "institusi, administrator platform, dan pemerintah daerah. Peran masing-masing "
        "pengguna ditunjukkan pada Tabel 7.",
    )
    target_rows = (
        (
            "Masyarakat",
            "Mengakses informasi, mengajukan layanan, dan memantau status lintas "
            "instansi melalui Gov-Agent.",
        ),
        (
            "Petugas Instansi",
            "Memverifikasi dan memproses pengajuan melalui workspace milik instansinya.",
        ),
        (
            "Administrator Institusi",
            "Mengelola pengetahuan dan menggunakan Skill Creator untuk menyusun, "
            "menguji, serta menerbitkan Service Skill.",
        ),
        (
            "Administrator Platform",
            "Mengelola koneksi institusi, akses, dan operasional platform.",
        ),
        (
            "Pemerintah Daerah",
            "Mengevaluasi layanan dan memperluas pola integrasi ke proses prioritas lain.",
        ),
    )
    current_target_markers = (
        "Masyarakat",
        "Petugas PPID",
        "Administrator Sistem",
        "Pemerintah Daerah",
    )
    for marker, values in zip(
        current_target_markers, target_rows[:4], strict=True
    ):
        replace_table_row(tables[8], marker, list(values))
    append_table_row(tables[8], list(target_rows[4]))
    closing_paragraph = find_unique_paragraph(
        root, "Gov-Agent dikembangkan sebagai pola federasi layanan yang dapat diperluas"
    )
    closing_paragraph.getparent().remove(closing_paragraph)

    bibliography_heading = find_unique_paragraph(root, "DAFTAR PUSTAKA")
    page_break_paragraph = bibliography_heading.getprevious()
    if (
        page_break_paragraph is None
        or normalized_text(page_break_paragraph)
        or len(
            page_break_paragraph.xpath(
                ".//w:br[@w:type='page']", namespaces=NS
            )
        )
        != 1
    ):
        raise ValueError("expected a dedicated page break before the bibliography")
    page_break_paragraph.getparent().remove(page_break_paragraph)
    heading_properties = bibliography_heading.find(qn("pPr"))
    if heading_properties is None:
        heading_properties = etree.Element(qn("pPr"))
        bibliography_heading.insert(0, heading_properties)
    page_break_before = etree.Element(qn("pageBreakBefore"))
    paragraph_style = heading_properties.find(qn("pStyle"))
    if paragraph_style is None:
        heading_properties.insert(0, page_break_before)
    else:
        paragraph_style.addnext(page_break_before)

    verify_document(root)


def read_document_root(path: Path) -> etree._Element:
    with zipfile.ZipFile(path) as archive:
        return etree.fromstring(archive.read("word/document.xml"))


def archive_crc_map(path: Path) -> dict[str, int]:
    with zipfile.ZipFile(path) as archive:
        return {item.filename: item.CRC for item in archive.infolist()}


def media_crc_map(path: Path) -> dict[str, int]:
    return {
        name: crc
        for name, crc in archive_crc_map(path).items()
        if name.startswith("word/media/")
    }


def write_transformed_package(
    source: Path, output: Path, document_xml: bytes
) -> None:
    source_resolved = source.resolve()
    output_resolved = output.resolve()
    if source_resolved == output_resolved:
        raise ValueError("source and output must be different paths")
    if not output.parent.exists():
        raise ValueError(f"output directory does not exist: {output.parent}")

    source_crcs = archive_crc_map(source)
    source_media = media_crc_map(source)
    temporary_handle = tempfile.NamedTemporaryFile(
        prefix=f".{output.name}.", suffix=".tmp", dir=output.parent, delete=False
    )
    temporary_path = Path(temporary_handle.name)
    temporary_handle.close()
    try:
        with zipfile.ZipFile(source, "r") as source_archive:
            with zipfile.ZipFile(temporary_path, "w") as output_archive:
                output_archive.comment = source_archive.comment
                for item in source_archive.infolist():
                    data = (
                        document_xml
                        if item.filename == "word/document.xml"
                        else source_archive.read(item.filename)
                    )
                    output_archive.writestr(item, data)

        with zipfile.ZipFile(temporary_path) as candidate:
            bad_entry = candidate.testzip()
            if bad_entry is not None:
                raise ValueError(f"invalid OOXML entry: {bad_entry}")

        candidate_crcs = archive_crc_map(temporary_path)
        if set(candidate_crcs) != set(source_crcs):
            raise ValueError("OOXML package entry list changed")
        for name, crc in source_crcs.items():
            if name != "word/document.xml" and candidate_crcs[name] != crc:
                raise ValueError(f"OOXML entry changed unexpectedly: {name}")
        if media_crc_map(temporary_path) != source_media:
            raise ValueError("media list or CRC changed")

        verify_document(read_document_root(temporary_path))
        os.replace(temporary_path, output)
    finally:
        temporary_path.unlink(missing_ok=True)


def transform_package(source: Path, output: Path) -> None:
    parser = etree.XMLParser(remove_blank_text=False, resolve_entities=False)
    with zipfile.ZipFile(source) as archive:
        root = etree.fromstring(archive.read("word/document.xml"), parser=parser)
    transform_document(root)
    document_xml = etree.tostring(
        root,
        encoding="UTF-8",
        xml_declaration=True,
        standalone=True,
    )
    write_transformed_package(source, output, document_xml)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Revise the Gov-Agent proposal while preserving its OOXML package."
    )
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--verify-only", action="store_true")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        if args.verify_only:
            if args.output is not None:
                raise ValueError("output path is not accepted with --verify-only")
            verify_document(read_document_root(args.source))
            return 0
        if args.output is None:
            raise ValueError("output path is required unless --verify-only is used")
        transform_package(args.source, args.output)
        return 0
    except (OSError, ValueError, zipfile.BadZipFile, KeyError, etree.XMLSyntaxError) as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
