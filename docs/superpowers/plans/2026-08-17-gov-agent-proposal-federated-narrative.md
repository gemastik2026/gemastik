# Gov-Agent Proposal Federated Narrative Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Revisi `Proposal_GEMASTIK_XIX_Gov-Agent.docx` agar menampilkan Gov-Agent sebagai platform AI agentik terfederasi, mempertahankan seluruh bukti PPID, menyebut Dukcapil dan DPMPTSP sebagai prototipe integrasi, serta menonjolkan Skill Creator untuk administrator nonteknis.

**Architecture:** Mutasi dilakukan langsung pada `word/document.xml` agar gambar, style, numbering, section, header, footer, dan relasi OOXML lain tetap dipertahankan. Skrip melakukan preflight terhadap anchor teks, membuat berkas kandidat, memverifikasi isi dan paket ZIP, lalu mengganti dokumen sasaran secara atomik hanya setelah seluruh pemeriksaan lulus.

**Tech Stack:** Python 3.13, `zipfile`, `lxml`, Office Open XML, Pandoc, LibreOffice headless, dan Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`).

## Global Constraints

- Gunakan pendekatan *platform-first*; PPID adalah studi kasus lapangan dan sumber bukti utama, bukan keseluruhan identitas solusi.
- Pertahankan hasil wawancara PPID, data 2025 dan Januari–Juli 2026, enam dokumentasi percakapan, kesiapan kelembagaan, serta baseline `5 dari 7` dan `5 dari 8` tanpa perubahan angka atau makna.
- Sebut Dukcapil dan DPMPTSP secara konsisten sebagai prototipe integrasi.
- Jelaskan batasan prototipe sekali saja; jangan mengulang caveat secara defensif.
- Tonjolkan Skill Creator sebagai bantuan AI bagi administrator nonteknis untuk menerjemahkan proses layanan menjadi Service Skill yang ditinjau dan diterbitkan admin.
- Pertahankan seluruh gambar yang sudah ada; tidak ada kewajiban menambah gambar baru.
- Gunakan Bahasa Indonesia yang ringkas, percaya diri, dan berorientasi manfaat.
- Jangan menyentuh perubahan pengguna lain di working tree.

## File Map

- Create: `scripts/revise_gov_agent_proposal.py` — transformasi OOXML deterministik, preflight anchor, penambahan baris tabel, dan verifikasi semantik.
- Modify: `Proposal_GEMASTIK_XIX_Gov-Agent.docx` — keluaran proposal yang telah direposisi.
- Read: `docs/superpowers/specs/2026-08-17-gov-agent-proposal-federated-narrative-design.md` — sumber keputusan narasi.
- Read: `docs/quality/2026-08-14-dukcapil-dpmptsp-mvp-acceptance.md` dan `docs/quality/skill-creator-ai-e2e-acceptance.md` — sumber fakta prototipe.

---

### Task 1: Bangun Transformasi OOXML yang Aman

**Files:**

- Create: `scripts/revise_gov_agent_proposal.py`
- Read: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Test: pemeriksaan mandiri melalui mode `--verify-only`

**Interfaces:**

- Consumes: path DOCX sumber dan path DOCX keluaran.
- Produces: DOCX kandidat yang hanya mengubah `word/document.xml`, plus exit code nonzero bila anchor, bukti PPID, atau struktur paket tidak sesuai.

- [ ] **Step 1: Tulis preflight dan verifier yang gagal pada narasi lama**

Implementasikan CLI berikut:

```python
parser.add_argument("source", type=Path)
parser.add_argument("output", type=Path, nargs="?")
parser.add_argument("--verify-only", action="store_true")
```

Gunakan helper berikut sebagai kontrak minimum:

```python
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W}
XML = "http://www.w3.org/XML/1998/namespace"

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

def append_table_row(table: etree._Element, values: list[str]) -> None:
    row = deepcopy(table.xpath("./w:tr", namespaces=NS)[-1])
    cells = row.xpath("./w:tc", namespaces=NS)
    if len(cells) != len(values):
        raise ValueError("table column count does not match replacement values")
    for cell, value in zip(cells, values, strict=True):
        paragraphs = cell.xpath("./w:p", namespaces=NS)
        replace_paragraph_text(paragraphs[0], value)
        for extra in paragraphs[1:]:
            cell.remove(extra)
    table.append(row)

def verify_document(root: etree._Element) -> None:
    body = normalized_text(root)
    required = (
        "platform AI agentik terfederasi",
        "prototipe integrasi Dukcapil",
        "prototipe integrasi DPMPTSP",
        "Skill Creator",
        "5 dari 7 permohonan tidak dikabulkan pada 2025",
        "5 dari 8 pada Jan-Jul 2026",
    )
    missing = [marker for marker in required if marker not in body]
    if missing:
        raise ValueError("missing proposal requirements: " + ", ".join(missing))
```

`verify_document()` wajib mencari frasa `platform AI agentik terfederasi`, `prototipe integrasi Dukcapil`, `prototipe integrasi DPMPTSP`, dan `Skill Creator`. Pada dokumen saat ini, jalankan:

```bash
python3 scripts/revise_gov_agent_proposal.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx --verify-only
```

Expected: FAIL karena narasi lama belum memenuhi seluruh marker federasi dan Skill Creator.

- [ ] **Step 2: Tambahkan preflight anchor dan perlindungan bukti PPID**

Sebelum mutasi, pastikan setiap paragraf sasaran muncul tepat satu kali. Verifier juga harus mempertahankan frasa berikut:

```text
Berdasarkan wawancara dengan pihak PPID Kabupaten Bojonegoro
Laporan Akses Informasi Publik Kabupaten Bojonegoro Tahun 2025
rekap layanan Januari-Juli 2026
Gambar 1a. Masyarakat menanyakan informasi standar upah
Gambar 1f. Masyarakat meminta arahan prosedur permohonan
5 dari 7 permohonan tidak dikabulkan pada 2025
5 dari 8 pada Jan-Jul 2026
```

Simpan daftar dan CRC seluruh `word/media/*` sebelum menulis kandidat. Setelah penulisan, daftar dan CRC tersebut wajib identik.

- [ ] **Step 3: Terapkan copy platform-first pada paragraf utama**

Gunakan isi berikut sebagai copy kanonis untuk bagian yang paling menentukan posisi proposal:

```text
Rangkaian contoh pada Gambar 1a-1f menunjukkan bahwa kebutuhan masyarakat dapat disampaikan melalui percakapan, tetapi penyelesaiannya masih bergantung pada petugas untuk menerjemahkan maksud pengguna, menjelaskan persyaratan satu per satu, dan mengarahkan kembali ke kanal pengajuan yang terpisah. Temuan PPID ini menjadi bukti lapangan atas pola yang juga dapat muncul pada layanan lain: warga berbicara dengan bahasa sehari-hari, sedangkan setiap instansi bekerja dengan prosedur, data, dan sistem yang berbeda. Gov-Agent menjembatani keduanya melalui percakapan terpandu yang membantu warga memahami prosedur, melengkapi data dan dokumen, serta menyiapkan pengajuan terstruktur sebelum diteruskan ke sistem instansi.

PPID Kabupaten Bojonegoro menjadi studi kasus utama karena memiliki prosedur yang jelas, bukti interaksi masyarakat-petugas, serta data layanan yang dapat digunakan sebagai baseline. Implementasi kemudian diperluas melalui prototipe integrasi Dukcapil dan DPMPTSP. Cakupan tersebut membuktikan bahwa pola Gov-Agent dapat digunakan untuk layanan informasi publik, administrasi kependudukan, dan perizinan tanpa melebur sistem masing-masing instansi.

Berdasarkan permasalahan tersebut, proposal ini mengusulkan Gov-Agent, platform AI agentik terfederasi sebagai satu pintu interaksi untuk memperoleh informasi resmi, mengajukan layanan, dan memantau status. Setiap instansi tetap mengelola aplikasi, data, aturan bisnis, dan kewenangannya, sedangkan Gov-Agent mengorkestrasi kemampuan yang dibutuhkan melalui Service Skill dan Institution Adapter berbasis Model Context Protocol (MCP). Dengan basis pengetahuan resmi, validasi, konfirmasi eksplisit, dan integrasi berbatas kewenangan, Gov-Agent menghadirkan layanan lintas instansi tanpa membangun ulang sistem yang telah ada.
```

Tujuan wajib menjadi empat butir berikut:

```text
1. Mengembangkan platform layanan publik berbasis percakapan yang membantu masyarakat memahami prosedur, memenuhi persyaratan, mengajukan layanan, dan memantau status melalui satu antarmuka.
2. Mengembangkan arsitektur AI agentik terfederasi yang menghubungkan Gov-Agent dengan sistem PPID serta prototipe Dukcapil dan DPMPTSP tanpa mengambil alih aturan bisnis atau kewenangan instansi.
3. Menyediakan Skill Creator berbantuan AI agar administrator nonteknis dapat menerjemahkan proses layanan menjadi Service Skill yang terstruktur, teruji, dan siap diterbitkan.
4. Mengevaluasi proof of concept melalui skenario end-to-end lintas instansi, kelengkapan pengajuan, keamanan tindakan transaksional, keberhasilan tugas, dan pengalaman pengguna.
```

Pada manfaat bagi petugas dan instansi, tambahkan bahwa administrator dapat
memperbarui kemampuan layanan melalui Skill Creator. Pada manfaat bagi pemerintah
daerah, tegaskan bahwa pola integrasi dapat digunakan kembali tanpa membangun
ulang sistem yang telah berjalan.

Batasan wajib menjadi lima butir berikut:

```text
1. Proof of concept mencakup PPID, prototipe integrasi Dukcapil, dan prototipe integrasi DPMPTSP dengan masing-masing tiga alur prioritas.
2. Basis pengetahuan dan aturan layanan berasal dari sumber serta konfigurasi masing-masing instansi.
3. Gov-Agent bertindak sebagai asisten dan orkestrator; keputusan administratif, validasi bisnis akhir, penyimpanan data, status, dan nomor registrasi tetap berasal dari sistem serta petugas institusi.
4. Interaksi utama menggunakan Bahasa Indonesia dan setiap operasi tulis memerlukan data lengkap, rangkuman, serta konfirmasi eksplisit warga.
5. Integrasi Dukcapil dan DPMPTSP pada proposal ini merupakan prototipe untuk membuktikan pola federasi lintas instansi.
```

- [ ] **Step 4: Tonjolkan Skill Creator dan pola federasi pada solusi**

Paragraf solusi wajib menjelaskan bahwa Service Skill memuat tujuan, data wajib, validasi, tahapan, konfirmasi, serta tool yang diizinkan. Tambahkan inovasi kelima berikut setelah empat inovasi yang sudah ada:

```text
5) AI-Assisted Skill Creator, yaitu ruang kerja berbantuan AI yang membantu administrator nonteknis menerjemahkan SOP, persyaratan, validasi, dan tahapan layanan menjadi Service Skill. Administrator tetap meninjau, menguji, menyimpan, dan menerbitkan Skill sebelum digunakan Gov-Agent.
```

Ubah `Keempat inovasi` menjadi `Kelima inovasi`. Paragraf integrasi harus menyebut tiga koneksi institusi dan menyatakan bahwa Gov-Agent memilih Service Skill serta tool sesuai kebutuhan warga.

Pada Tabel 1, ubah baris TO-BE yang menyebut keberatan menjadi:

```text
Informasi, pengajuan, pelacakan status, dan tindak lanjut dapat berlanjut dalam satu konteks percakapan lintas layanan.
```

Ubah narasi serta caption Gambar 2 menjadi:

```text
Arsitektur Gov-Agent terdiri atas Access Layer, Gov-Agent Platform Layer, dan Institution Layer. Pola koneksi institusi yang ditunjukkan melalui PPID diterapkan kembali pada prototipe Dukcapil dan DPMPTSP, sehingga setiap sistem dapat terhubung tanpa melebur data atau proses internalnya.

Gambar 2. Arsitektur tiga lapis Gov-Agent; koneksi PPID menjadi contoh pola integrasi pada prototipe Dukcapil dan DPMPTSP.
```

Pada bagian Proses Bisnis, ganti tiga contoh PPID menjadi tiga contoh domain:

```text
1) PPID mencakup Permohonan Informasi Publik, Keberatan Informasi, dan Pelacakan Status.
2) Prototipe integrasi Dukcapil mencakup Akta Kelahiran, KTP Elektronik, dan Pindah Domisili.
3) Prototipe integrasi DPMPTSP mencakup Rekomendasi Penelitian/KKN, Izin Reklame, dan Izin Tenaga Kesehatan.
```

Tambahkan satu paragraf setelah ketiga contoh:

```text
Untuk menambahkan atau memperbarui layanan, administrator dapat menjelaskan proses dengan bahasa operasional melalui Skill Creator. AI membantu menyusunnya menjadi Service Skill yang terstruktur, kemudian administrator meninjau dan memvalidasinya sebelum publikasi. Dengan demikian, perluasan layanan tidak bergantung pada kemampuan menulis konfigurasi teknis secara manual.
```

- [ ] **Step 5: Jalankan transformasi ke berkas kandidat**

```bash
python3 scripts/revise_gov_agent_proposal.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.revised.docx
```

Expected: exit 0; paket kandidat valid; daftar media identik; semua anchor lama yang ditargetkan terganti tepat satu kali.

---

### Task 2: Selaraskan Tabel, Dokumentasi, dan Target Pengguna

**Files:**

- Modify: `scripts/revise_gov_agent_proposal.py`
- Generate: `/tmp/Proposal_GEMASTIK_XIX_Gov-Agent.revised.docx`
- Test: ekstraksi Pandoc dan assertion semantik

**Interfaces:**

- Consumes: transformasi paragraf dari Task 1.
- Produces: tabel dan daftar yang konsisten dengan tiga domain prototipe serta Skill Creator.

- [ ] **Step 1: Perbarui tabel kesiapan dan risiko**

Pada tabel Kesiapan Implementasi, gunakan cakupan platform:

- Regulasi dan Kelembagaan: bukti/SOP PPID serta pemetaan alur prototipe Dukcapil dan DPMPTSP; rencana aksi berupa formalisasi Service Skill dan tata kelola lintas instansi.
- Infrastruktur: satu Gov-Agent, tiga sistem institusi, Staff Workspace, serta koneksi MCP masing-masing.
- Aplikasi dan Data: antarmuka warga, Knowledge Base, Service Skill, Skill Creator, dan tiga Institution Adapter.
- Literasi: masyarakat, petugas, serta administrator nonteknis; rencana aksi mencakup onboarding Skill Creator.

Pada tabel risiko, ubah `sistem PPID tetap melakukan validasi bisnis akhir` menjadi `sistem institusi tetap melakukan validasi bisnis akhir`, lalu sisipkan baris:

```text
Konfigurasi layanan tidak sesuai proses instansi | Skill Creator menghasilkan draft terstruktur yang harus ditinjau, divalidasi, dan diterbitkan administrator sebelum tersedia bagi Gov-Agent.
```

- [ ] **Step 2: Perbarui indikator dan validasi prototipe**

Pertahankan baseline PPID persis. Ubah indikator *task completion* agar mencakup pemilihan instansi dan penyelesaian sembilan alur prototipe. Tambahkan indikator:

```text
Mempercepat perluasan layanan | Keberhasilan administrator nonteknis menyusun dan memvalidasi Service Skill melalui Skill Creator | Skill baru memiliki tujuan, field, validasi, tool, konfirmasi, dan skenario uji yang lengkap sebelum diterbitkan.
```

Tambahkan tiga baris pada Tabel 6:

```text
Prototipe Dukcapil | Memilih Service Skill yang sesuai, membaca persyaratan, memvalidasi draft, meminta konfirmasi, dan mengembalikan tiket/status dari tool Dukcapil. | Berhasil; tiga alur prototipe tersedia untuk Akta Kelahiran, KTP Elektronik, dan Pindah Domisili.
Prototipe DPMPTSP | Menjalankan pola layanan yang sama dengan persyaratan dan tool milik DPMPTSP. | Berhasil; tiga alur prototipe tersedia untuk Rekomendasi Penelitian/KKN, Izin Reklame, dan Izin Tenaga Kesehatan.
Skill Creator | Membantu admin menerjemahkan proses layanan menjadi Service Skill yang tervalidasi. | Berhasil; AI membantu penyusunan paket Skill, pengujian perilaku, dan kesiapan publikasi melalui kontrol admin.
```

- [ ] **Step 3: Reposisi narasi screenshot tanpa menambah gambar**

Pengantar screenshot harus menyatakan bahwa rangkaian gambar memperlihatkan implementasi PPID sebagai studi kasus utama dalam platform. Penjelasan Gambar 5 harus menyebut bahwa enam entry point PPID adalah salah satu domain dan kebutuhan Dukcapil/DPMPTSP tetap masuk melalui antarmuka percakapan yang sama.

Setelah Gambar 9, tambahkan:

```text
Pola pemisahan antarmuka warga dan workspace petugas yang ditunjukkan pada PPID juga diterapkan pada prototipe Dukcapil dan DPMPTSP. Masing-masing instansi memiliki proses, data, dan workspace sendiri, sementara Gov-Agent menjadi pintu interaksi bersama. Administrator institusi juga memperoleh Skill Creator untuk menyusun kemampuan layanan baru dengan bantuan AI tanpa harus menulis konfigurasi teknis dari awal.
```

- [ ] **Step 4: Perbarui dokumentasi penggunaan dan target pengguna**

Dokumentasi penggunaan harus mengikuti alur sembilan langkah: membuka Gov-Agent; menyampaikan kebutuhan; memilih instansi/Skill; membaca pengetahuan/persyaratan; mengumpulkan serta memvalidasi data; meninjau dan mengonfirmasi; menjalankan Institution Adapter terkait; diproses petugas institusi; dan memantau status. Tambahkan keterangan singkat bahwa admin menggunakan Skill Creator saat menambah atau memperbarui Service Skill.

Tabel Target Pengguna wajib memiliki lima baris data:

```text
Masyarakat | Mengakses informasi, mengajukan layanan, dan memantau status lintas instansi melalui Gov-Agent.
Petugas Instansi | Memverifikasi dan memproses pengajuan melalui workspace milik instansinya.
Administrator Institusi | Mengelola pengetahuan dan menggunakan Skill Creator untuk menyusun, menguji, serta menerbitkan Service Skill.
Administrator Platform | Mengelola koneksi institusi, akses, dan operasional platform.
Pemerintah Daerah | Mengevaluasi layanan dan memperluas pola integrasi ke proses prioritas lain.
```

- [ ] **Step 5: Ekstrak teks dan jalankan assertion**

```bash
pandoc /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.revised.docx \
  -t gfm --wrap=none -o /tmp/gov-agent-proposal-revised.md
rg -n "platform AI agentik terfederasi|prototipe integrasi Dukcapil|prototipe integrasi DPMPTSP|Skill Creator|5 dari 7|5 dari 8" \
  /tmp/gov-agent-proposal-revised.md
```

Expected: seluruh marker ditemukan. Pemeriksaan berikut tidak boleh menemukan narasi lama:

```bash
rg -n "difokuskan pada tiga proses layanan PPID|Penerapan pada OPD di luar PPID|Keempat inovasi tersebut" \
  /tmp/gov-agent-proposal-revised.md
```

Expected: tidak ada output.

---

### Task 3: Verifikasi Paket, Tata Letak, dan Serahkan Dokumen

**Files:**

- Modify: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Keep: `scripts/revise_gov_agent_proposal.py`
- Test: ZIP integrity, LibreOffice round-trip, PDF text, dan inspeksi visual

**Interfaces:**

- Consumes: kandidat terverifikasi dari Task 2.
- Produces: proposal final pada nama file asli dan bukti verifikasi yang dapat diulang.

- [ ] **Step 1: Verifikasi integritas OOXML dan preservasi media**

```bash
unzip -t /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.revised.docx
python3 scripts/revise_gov_agent_proposal.py \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.revised.docx --verify-only
```

Expected: `No errors detected`; verifier exit 0; seluruh 26 media tetap ada dan CRC-nya sama dengan dokumen sumber.

- [ ] **Step 2: Konversi ke PDF dan periksa hasil render**

```bash
render_dir=$(mktemp -d)
libreoffice --headless --convert-to pdf --outdir "$render_dir" \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.revised.docx
pdfinfo "$render_dir/Proposal_GEMASTIK_XIX_Gov-Agent.revised.pdf"
pdftotext -layout "$render_dir/Proposal_GEMASTIK_XIX_Gov-Agent.revised.pdf" \
  "$render_dir/proposal.txt"
```

Expected: PDF A4 dapat dibuka, seluruh halaman memiliki teks, tabel tidak kehilangan header, dan bagian Daftar Pustaka tetap berada setelah Target Pengguna.

Render halaman yang memuat Gambar 1, Gambar 2, Tabel 3–6, serta Gambar 9 dengan `pdftoppm`, lalu inspeksi bahwa tidak ada teks terpotong, baris tabel tumpang-tindih, gambar hilang, atau halaman kosong.

- [ ] **Step 3: Ganti dokumen sasaran secara atomik**

Gunakan Python `os.replace()` dari kandidat yang sudah lolos ke `Proposal_GEMASTIK_XIX_Gov-Agent.docx`. Jangan menulis langsung ke arsip sumber selama transformasi.

- [ ] **Step 4: Jalankan verifikasi final pada nama file asli**

```bash
unzip -t Proposal_GEMASTIK_XIX_Gov-Agent.docx
python3 scripts/revise_gov_agent_proposal.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx --verify-only
pandoc Proposal_GEMASTIK_XIX_Gov-Agent.docx -t plain \
  | rg "platform AI agentik terfederasi|Skill Creator|5 dari 7|5 dari 8"
```

Expected: seluruh perintah lulus dan keempat marker ditemukan.

- [ ] **Step 5: Commit hanya artefak tugas**

```bash
git add Proposal_GEMASTIK_XIX_Gov-Agent.docx scripts/revise_gov_agent_proposal.py
git diff --cached --check
git commit -m "docs: reposition Gov-Agent proposal as federated platform"
```

Pastikan tidak ada file kerja pengguna lain yang ikut ter-stage.
