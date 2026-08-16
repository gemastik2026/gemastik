# Gov-Agent PPID Peer Prototype Correction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merevisi proposal dan transformernya agar PPID, Dukcapil, dan DPMPTSP selalu diposisikan setara sebagai prototipe integrasi, sementara bukti PPID tetap dipertahankan tanpa label “studi kasus utama”.

**Architecture:** Perubahan copy dilakukan pada transformer OOXML yang sudah ada agar proposal tetap dapat diregenerasi secara deterministik dari fixture legacy. Tes end-to-end mengunci marker “prototipe integrasi PPID”, menolak frasa hierarkis, dan tetap memeriksa bukti PPID, media, serta layout PDF.

**Tech Stack:** Python 3.13, `unittest`, `zipfile`, `lxml`, Office Open XML, Pandoc, LibreOffice headless, dan Poppler.

## Global Constraints

- PPID, Dukcapil, dan DPMPTSP harus disebut sebagai prototipe integrasi yang setara.
- Jangan menggunakan frasa “studi kasus utama”, “dasar studi kasus”, atau bahasa lain yang memberi hierarki antartiga prototipe.
- Wawancara, data 2025 dan Januari–Juli 2026, enam dokumentasi percakapan, serta baseline `5 dari 7` dan `5 dari 8` dari PPID harus tetap utuh.
- Bukti PPID hanya diposisikan sebagai bukti lapangan yang tersedia.
- Skill Creator tetap ditonjolkan sebagai bantuan AI bagi administrator nonteknis.
- Jangan menambah caveat defensif atau memperpanjang narasi tanpa kebutuhan.
- Pertahankan seluruh 26 media dan semua entry OOXML selain `word/document.xml`.
- Jangan menyentuh perubahan pengguna lain di working tree.

---

### Task 1: Kunci Posisi Tiga Prototipe pada Transformer

**Files:**

- Modify: `tests/test_revise_gov_agent_proposal.py`
- Modify: `scripts/revise_gov_agent_proposal.py`
- Read: `tests/fixtures/gov_agent_legacy_document_xml.gz.b64`

**Interfaces:**

- Consumes: fixture legacy yang direkonstruksi oleh `write_legacy_source(destination: Path)`.
- Produces: DOCX dengan marker `prototipe integrasi PPID`, `prototipe integrasi Dukcapil`, dan `prototipe integrasi DPMPTSP`, tanpa frasa hierarkis.

- [ ] **Step 1: Tambahkan assertion yang gagal pada copy saat ini**

Pada `test_transform_produces_federated_platform_narrative`, tambahkan marker berikut:

```python
for marker in (
    "prototipe integrasi PPID",
    "prototipe integrasi Dukcapil",
    "prototipe integrasi DPMPTSP",
):
    self.assertIn(marker, body)
```

Tambahkan larangan berikut pada daftar `legacy_scope`:

```python
"studi kasus utama",
"dasar studi kasus",
```

Tambahkan assertion yang memastikan screenshot disebut sebagai dokumentasi prototipe:

```python
self.assertIn(
    "mendokumentasikan prototipe integrasi PPID dalam platform Gov-Agent",
    body,
)
```

- [ ] **Step 2: Jalankan tes dan pastikan gagal karena hierarki PPID lama**

Run:

```bash
python3 -m unittest \
  tests.test_revise_gov_agent_proposal.ReviseGovAgentProposalTest.test_transform_produces_federated_platform_narrative \
  -v
```

Expected: FAIL karena output belum memuat `prototipe integrasi PPID` dan masih memuat `studi kasus utama`.

- [ ] **Step 3: Normalisasi copy utama pada transformer**

Gunakan copy kanonis berikut untuk paragraf cakupan pada Latar Belakang:

```text
Prototipe integrasi PPID Kabupaten Bojonegoro memiliki prosedur yang jelas, bukti interaksi masyarakat-petugas, serta data layanan yang dapat digunakan sebagai baseline. Wawancara dan dokumentasi PPID menyediakan bukti lapangan atas kebutuhan layanan terpandu. Bersama prototipe integrasi Dukcapil dan DPMPTSP, ketiga integrasi menunjukkan bahwa pola Gov-Agent dapat digunakan untuk layanan informasi publik, administrasi kependudukan, dan perizinan tanpa melebur sistem masing-masing instansi.
```

Ubah tujuan kedua menjadi:

```text
Mengembangkan arsitektur AI agentik terfederasi yang menghubungkan Gov-Agent dengan prototipe integrasi PPID, Dukcapil, dan DPMPTSP tanpa mengambil alih aturan bisnis atau kewenangan instansi.
```

Ubah batasan pertama menjadi:

```text
Proof of concept mencakup prototipe integrasi PPID, Dukcapil, dan DPMPTSP dengan masing-masing tiga alur prioritas.
```

Ubah paragraf solusi integrasi menjadi:

```text
Integrasi dilakukan melalui Institution Adapter berbasis MCP yang mengekspos fungsi bertipe dan berbatas kewenangan, bukan akses database secara langsung. Gov-Agent terhubung dengan prototipe integrasi PPID, Dukcapil, dan DPMPTSP melalui adapter masing-masing. Berdasarkan kebutuhan warga dan state percakapan, Gov-Agent memilih Service Skill serta tool yang sesuai; operasi tulis dijalankan setelah pemeriksaan kelengkapan dan konfirmasi eksplisit. Pola ini menjadikan Gov-Agent lapisan federasi layanan, bukan sekadar chatbot informasi.
```

Ubah contoh proses PPID menjadi:

```text
Prototipe integrasi PPID mencakup Permohonan Informasi Publik, Keberatan Informasi, dan Pelacakan Status.
```

- [ ] **Step 4: Hilangkan hierarki tersirat pada arsitektur, kesiapan, validasi, dan screenshot**

Gunakan narasi arsitektur berikut:

```text
Arsitektur Gov-Agent terdiri atas Access Layer, Gov-Agent Platform Layer, dan Institution Layer. Prototipe integrasi PPID, Dukcapil, dan DPMPTSP menggunakan pola koneksi institusi yang sama, sehingga setiap sistem dapat terhubung tanpa melebur data atau proses internalnya.
```

Gunakan caption berikut:

```text
Gambar 2. Arsitektur tiga lapis Gov-Agent dengan koneksi prototipe integrasi PPID pada Institution Layer.
```

Pada tabel Kesiapan Implementasi, ubah sel Regulasi dan Kelembagaan menjadi:

```text
Bukti wawancara, data layanan, SOP, dan kesiapan kelembagaan PPID tersedia sebagai bukti lapangan; alur prototipe integrasi PPID, Dukcapil, dan DPMPTSP telah dipetakan.
```

Ubah pengantar validasi menjadi:

```text
Validasi awal dilakukan melalui skenario terkontrol pada prototipe integrasi PPID, Dukcapil, dan DPMPTSP serta Skill Creator. Hasil fungsionalnya dirangkum pada Tabel 6.
```

Ubah pengantar screenshot menjadi:

```text
Rangkaian gambar berikut mendokumentasikan prototipe integrasi PPID dalam platform Gov-Agent. Antarmuka warga, percakapan, dan Staff Workspace menunjukkan penerapan pola layanan terpandu dari kebutuhan awal hingga tindak lanjut petugas. Gambar 4 menunjukkan halaman beranda sebagai titik awal masyarakat mengakses Gov-Agent dari portal Pemerintah Kabupaten Bojonegoro.
```

Ubah penjelasan setelah Gambar 9 menjadi:

```text
Ketiga prototipe integrasi memisahkan antarmuka warga dan workspace petugas. Rangkaian gambar menunjukkan penerapannya pada PPID; Dukcapil dan DPMPTSP memiliki proses, data, dan workspace masing-masing, sementara Gov-Agent menjadi pintu interaksi bersama. Administrator institusi juga memperoleh Skill Creator untuk menyusun kemampuan layanan baru dengan bantuan AI tanpa harus menulis konfigurasi teknis dari awal.
```

- [ ] **Step 5: Nyatakan PPID sebagai prototipe pada tabel validasi**

Ubah label empat skenario PPID pada Tabel 6 menjadi:

```text
Prototipe PPID – Pertanyaan prosedural
Prototipe PPID – Permohonan informasi
Prototipe PPID – Pelacakan status
Prototipe PPID – Keberatan informasi
```

Pertahankan perilaku yang diharapkan dan hasil prototipe pada empat baris tersebut.

- [ ] **Step 6: Perkuat verifier semantik**

Tambahkan `prototipe integrasi PPID` ke `REQUIRED_MARKERS` dan tambahkan marker berikut ke `FORBIDDEN_MARKERS`:

```python
"studi kasus utama",
"dasar studi kasus",
"sistem PPID, prototipe integrasi Dukcapil",
```

Larangan ketiga mencegah PPID kembali ditulis sebagai implementasi nyata sementara dua institusi lain disebut prototipe.

- [ ] **Step 7: Jalankan seluruh tes proposal**

Run:

```bash
python3 -m unittest tests/test_revise_gov_agent_proposal.py -v
```

Expected: 4 tests PASS, termasuk render PDF tanpa halaman kosong dan preservasi 26 media.

- [ ] **Step 8: Commit transformer dan tes**

```bash
git add scripts/revise_gov_agent_proposal.py tests/test_revise_gov_agent_proposal.py
git diff --cached --check
git commit -m "docs: treat PPID as a peer prototype"
```

Pastikan fixture legacy dan perubahan pengguna lain tidak ikut ter-stage.

---

### Task 2: Regenerasi dan Verifikasi Proposal Final

**Files:**

- Modify: `Proposal_GEMASTIK_XIX_Gov-Agent.docx`
- Read: `tests/fixtures/gov_agent_legacy_document_xml.gz.b64`
- Test: `/tmp/gov-agent-peer-prototype.md` dan PDF hasil LibreOffice

**Interfaces:**

- Consumes: transformer Task 1 dan package legacy sementara.
- Produces: proposal final pada nama file asli dengan tiga prototipe setara.

- [ ] **Step 1: Rekonstruksi package legacy sementara**

Run:

```bash
python3 -c "from pathlib import Path; from tests.test_revise_gov_agent_proposal import write_legacy_source; write_legacy_source(Path('/tmp/Proposal_GEMASTIK_XIX_Gov-Agent.legacy.docx'))"
```

Expected: `/tmp/Proposal_GEMASTIK_XIX_Gov-Agent.legacy.docx` berisi XML proposal sebelum transformasi dengan media dari package final.

- [ ] **Step 2: Hasilkan kandidat baru**

Run:

```bash
python3 scripts/revise_gov_agent_proposal.py \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.legacy.docx \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.docx
```

Expected: exit 0; semua entry selain `word/document.xml` memiliki CRC yang sama dengan input.

- [ ] **Step 3: Ekstrak teks dan jalankan assertion semantik**

```bash
pandoc /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.docx \
  -t gfm --wrap=none -o /tmp/gov-agent-peer-prototype.md
rg -n "prototipe integrasi PPID|prototipe integrasi Dukcapil|prototipe integrasi DPMPTSP|Skill Creator|5 dari 7|5 dari 8" \
  /tmp/gov-agent-peer-prototype.md
```

Expected: seluruh marker ditemukan.

Run:

```bash
rg -n "studi kasus utama|dasar studi kasus|sistem PPID, prototipe integrasi Dukcapil" \
  /tmp/gov-agent-peer-prototype.md
```

Expected: exit 1 tanpa output.

- [ ] **Step 4: Verifikasi paket dan media**

```bash
unzip -t /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.docx
python3 scripts/revise_gov_agent_proposal.py \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.docx --verify-only
```

Expected: ZIP valid, verifier exit 0, dan tes preservasi menyatakan 26/26 media identik.

- [ ] **Step 5: Render dan inspeksi layout**

```bash
render_dir=$(mktemp -d /tmp/gov-agent-peer-render.XXXXXX)
libreoffice --headless --convert-to pdf --outdir "$render_dir" \
  /tmp/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.docx
pdfinfo "$render_dir/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.pdf"
pdftotext -layout \
  "$render_dir/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.pdf" \
  "$render_dir/proposal.txt"
```

Render dan periksa halaman Latar Belakang, Gambar 2, Tabel 3, Tabel 6, pengantar screenshot, Gambar 9, Target Pengguna, dan Daftar Pustaka. Tidak boleh ada teks terpotong, tabel bertumpuk, gambar hilang, atau halaman kosong.

- [ ] **Step 6: Ganti proposal utama secara atomik**

Setelah seluruh pemeriksaan lulus:

```bash
python3 -c "import os; os.replace('/tmp/Proposal_GEMASTIK_XIX_Gov-Agent.peer-prototype.docx', 'Proposal_GEMASTIK_XIX_Gov-Agent.docx')"
```

- [ ] **Step 7: Jalankan verifikasi final pada nama file asli**

```bash
python3 -m unittest tests/test_revise_gov_agent_proposal.py -v
unzip -t Proposal_GEMASTIK_XIX_Gov-Agent.docx
python3 scripts/revise_gov_agent_proposal.py \
  Proposal_GEMASTIK_XIX_Gov-Agent.docx --verify-only
```

Expected: 4 tests PASS, ZIP valid, dan verifier exit 0.

- [ ] **Step 8: Commit proposal final**

```bash
git add Proposal_GEMASTIK_XIX_Gov-Agent.docx
git diff --cached --check
git commit -m "docs: align PPID with peer prototype integrations"
```

Pastikan tidak ada perubahan pengguna lain yang ikut ter-stage.
