# Gov-Agent README Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mengganti README placeholder dengan ringkasan tingkat tinggi Gov-Agent yang membantu juri GEMASTIK memahami masalah, solusi, fungsi utama, MVP PPID, tata kelola AI, dan arah pengembangan.

**Architecture:** README menggunakan struktur *pitch-first*: nilai publik dan diferensiasi produk ditempatkan sebelum rincian fungsional. Dua diagram Mermaid menjelaskan alur layanan dan arsitektur konseptual, sementara tabel merangkum hubungan masalah-solusi, stakeholder, fitur, dan skill PPID.

**Tech Stack:** GitHub-Flavored Markdown, Mermaid, dokumen sumber PDF `Gov-Agent_18-06.pdf`.

## Global Constraints

- Audiens utama adalah juri GEMASTIK.
- Bahasa README adalah Bahasa Indonesia.
- Sumber fakta utama adalah `Gov-Agent_18-06.pdf`, versi 1.0, Juni 2026.
- Fitur harus ditulis sebagai rancangan konsep atau cakupan MVP, bukan diklaim sudah tersedia di produksi.
- Bagian metrik keberhasilan dan skenario demo GEMASTIK tidak boleh dimasukkan.
- README tidak memuat instruksi instalasi karena repository belum menyediakan implementasi yang dapat dijalankan.
- PDF sumber tidak diubah atau dimasukkan ke commit implementasi; README hanya membuat tautan relatif ke berkas tersebut.

---

### Task 1: Menulis README tingkat tinggi Gov-Agent

**Files:**
- Modify: `README.md`
- Reference only: `Gov-Agent_18-06.pdf`
- Reference only: `docs/superpowers/specs/2026-07-18-gov-agent-readme-design.md`

**Interfaces:**
- Consumes: konsep produk, fitur, alur, MVP, tata kelola, dan roadmap dari `Gov-Agent_18-06.pdf`.
- Produces: `README.md` mandiri yang dapat dibaca juri dari atas ke bawah tanpa harus membuka PDF terlebih dahulu.

- [ ] **Step 1: Ganti README placeholder dengan konten final**

Tulis isi berikut ke `README.md` menggunakan `apply_patch`:

````markdown
# Gov-Agent

> **AI Agent untuk Otomasi Layanan Publik**

Gov-Agent adalah konsep platform *agentic AI* berbasis percakapan yang membantu masyarakat menemukan, mengajukan, dan memantau layanan publik lintas instansi. Platform ini dirancang sebagai lapisan percakapan dan otomasi awal yang melengkapi kanal resmi pemerintah—bukan menggantikannya.

Alih-alih berhenti pada tanya jawab, Gov-Agent mengubah kebutuhan warga menjadi proses layanan yang dapat ditindaklanjuti: **intent → data terstruktur → tiket → routing petugas → status → tindak lanjut**.

> **Fokus MVP:** layanan PPID Kabupaten Bojonegoro, meliputi permohonan informasi publik, keberatan informasi, dan pelacakan status.

## Masalah yang Diselesaikan

| Masalah | Dampak | Respons Gov-Agent |
| --- | --- | --- |
| Kanal layanan tersebar | Warga tidak mengetahui instansi atau kanal yang tepat | Mengklasifikasikan kebutuhan dan mengarahkan warga ke agent serta skill layanan yang sesuai |
| Formulir sulit dipahami | Data permohonan sering tidak lengkap | Menanyakan data wajib satu per satu dengan bahasa sederhana |
| Pertanyaan dasar berulang | Waktu petugas tersita untuk menjawab informasi yang sama | Menjawab berdasarkan SOP dan knowledge resmi |
| Permintaan tidak terstruktur | Petugas sulit memproses dan memprioritaskan permohonan | Mengubah percakapan menjadi data terstruktur dan tiket layanan |
| Status tidak transparan | Warga perlu bertanya ulang tentang perkembangan layanan | Menyediakan nomor tiket dan pelacakan status |
| Konteks hilang saat eskalasi | Petugas harus membaca ulang percakapan panjang | Menyediakan ringkasan percakapan dan data penting |

## Solusi dan Proposisi Nilai

Gov-Agent menyediakan satu pintu percakapan yang membantu warga tanpa mengharuskan mereka memahami struktur birokrasi. Platform dirancang untuk:

- memahami maksud warga dan memilih proses layanan yang relevan;
- mengumpulkan data wajib melalui percakapan terpandu;
- menjawab pertanyaan prosedural berdasarkan knowledge resmi;
- membuat tiket setelah warga memeriksa dan mengonfirmasi ringkasan data;
- meneruskan tiket beserta konteksnya kepada petugas berwenang;
- menampilkan perkembangan layanan kepada warga; dan
- memungkinkan admin memperluas layanan melalui builder terstruktur.

### Bukan Sekadar Chatbot

| Chatbot umum | Gov-Agent |
| --- | --- |
| Berfokus pada jawaban percakapan | Berfokus pada penyelesaian proses layanan |
| Respons dapat berhenti sebagai teks | Menghasilkan data terstruktur, tiket, routing, dan status |
| Konteks layanan sering bersifat umum | Menggunakan agent, skill, dan knowledge per instansi |
| Tidak selalu terhubung dengan petugas | Menempatkan petugas sebagai pengambil keputusan akhir |
| Sulit diperluas secara terkontrol | Menyediakan builder konfigurasi layanan berbasis form |

## Pengguna dan Stakeholder

| Pengguna | Kebutuhan | Nilai yang Diberikan |
| --- | --- | --- |
| Warga umum | Menemukan informasi dan kanal layanan | Akses melalui percakapan dengan bahasa natural |
| Pemohon layanan | Mengajukan permohonan formal | Panduan pengisian data dan nomor tiket |
| Petugas PPID | Memverifikasi serta memproses permohonan | Data terstruktur, ringkasan percakapan, dan pengelolaan status |
| Admin kabupaten | Mengelola instansi, skill, knowledge, dan routing | Perluasan layanan tanpa membangun sistem baru dari nol |
| Pengambil keputusan | Memahami performa dan kebutuhan layanan | Dasar data untuk monitoring dan evaluasi layanan |

PPID menjadi stakeholder utama MVP. Damkar, PMI, dan OPD lain diposisikan sebagai arah perluasan setelah alur PPID tervalidasi.

## Rangkuman Fungsional

| Komponen | Fungsi |
| --- | --- |
| **Portal Percakapan Layanan** | Pintu masuk bagi warga untuk menyampaikan kebutuhan, mengajukan layanan, dan mengecek status |
| **Service Intent Router** | Mengenali intent, memilih instansi dan skill, serta meminta klarifikasi ketika kebutuhan ambigu |
| **Instansi Agent** | Merepresentasikan satu instansi atau stakeholder, seperti PPID Agent |
| **Agent Skill** | Mendefinisikan satu proses layanan beserta trigger, data wajib, pertanyaan, output, status, dan routing |
| **Conversational Service Form** | Mengubah formulir menjadi pertanyaan bertahap yang lebih mudah dipahami |
| **Knowledge-Grounded Answering** | Mengambil jawaban SOP, syarat, dan prosedur dari knowledge resmi melalui RAG |
| **Service Ticketing** | Membuat nomor tiket setelah data minimal lengkap dan dikonfirmasi warga |
| **Status Tracking** | Memungkinkan warga memantau perkembangan tiket melalui percakapan |
| **Conversation Summary** | Merangkum kebutuhan dan informasi penting untuk membantu petugas |
| **Staff Workspace** | Tempat petugas membaca, memverifikasi, meminta data tambahan, dan memperbarui status tiket |
| **Integrated Agent Platform Builder** | Memungkinkan admin mengonfigurasi instansi dan skill melalui form terstruktur, bukan prompt bebas |
| **Admin Monitoring Dashboard** | Merangkum volume tiket, status, waktu respons, layanan populer, dan performa operasional |
| **Local AI Model Support** | Menyediakan opsi penggunaan model lokal untuk mengurangi risiko data keluar dari lingkungan sistem |

## Alur Layanan End-to-End

```mermaid
flowchart LR
    A[Warga menyampaikan kebutuhan] --> B[Service Intent Router]
    B --> C[Instansi Agent dan Agent Skill]
    C --> D[Pengumpulan data bertahap]
    D --> E[Ringkasan dan konfirmasi warga]
    E --> F[Pembuatan tiket]
    F --> G[Staff Workspace]
    G --> H[Verifikasi dan tindak lanjut petugas]
    H --> I[Pembaruan status]
    I --> J[Warga memantau hasil]
    G -. data belum lengkap .-> K[Permintaan klarifikasi]
    K --> D
```

Jika kebutuhan warga ambigu, Gov-Agent tidak langsung membuat tiket. Sistem terlebih dahulu meminta klarifikasi agar permintaan masuk ke layanan yang tepat.

## Arsitektur Konseptual

```mermaid
flowchart TB
    W[Warga] --> P[Gov-Agent Portal]
    P --> R[Service Intent Router]
    R --> A[Instansi Agent]
    A --> S[Agent Skill]
    S <--> K[(RAG Knowledge Base)]
    S --> T[Ticketing Tools]
    T --> SW[Staff Workspace]
    SW --> O[Petugas Berwenang]
    O --> T
    T --> P
    AD[Admin Kabupaten] --> B[Integrated Agent Platform Builder]
    B --> A
    B --> S
    B --> K
```

Struktur konseptualnya menggunakan **satu agent per instansi** dan **beberapa skill per proses layanan**. Konfigurasi alur dipisahkan dari knowledge resmi agar SOP dapat diperbarui tanpa mengubah perilaku dasar platform.

## Fokus MVP: PPID

PPID Kabupaten Bojonegoro dipilih sebagai *proof of concept* karena prosesnya jelas, datanya dapat distrukturkan, dan relevan dengan keterbukaan informasi publik. Konteks historis Bojonegoro sebagai daerah percontohan *open government* memperkuat relevansinya, tetapi validasi lapangan tetap diperlukan untuk membuktikan masalah dan baseline layanan saat ini.

### Skill PPID

| Skill | Data utama yang dikumpulkan | Output |
| --- | --- | --- |
| **Permohonan Informasi Publik** | Nama, kontak, informasi yang diminta, tujuan penggunaan, format, dan metode penyampaian | Tiket permohonan informasi |
| **Keberatan Informasi** | Nomor tiket, alasan keberatan, tanggal pengajuan, tanggapan, dan dokumen pendukung | Tiket keberatan informasi |
| **Pelacakan Status** | Nomor tiket atau identitas permohonan | Status terakhir dan catatan tindak lanjut |

Status layanan PPID yang dirancang meliputi **Baru**, **Diverifikasi**, **Butuh Data Tambahan**, **Diproses**, **Selesai**, **Ditolak dengan alasan**, dan **Dialihkan**.

## Keamanan Data dan Tata Kelola AI

Gov-Agent dirancang untuk memproses data pribadi dan dokumen layanan secara terkendali. Prinsip utamanya meliputi:

- **Data minimization:** hanya mengumpulkan data yang diperlukan untuk layanan;
- **Consent:** warga mengonfirmasi ringkasan sebelum tiket dibuat;
- **Role-based access:** petugas hanya mengakses tiket sesuai kewenangan;
- **Audit log:** akses, perubahan status, dan tindakan petugas dicatat;
- **Knowledge governance:** dokumen memiliki versi, pemilik, tanggal berlaku, dan status aktif;
- **Grounded response:** jawaban prosedural bersumber dari knowledge resmi;
- **Fallback:** kasus dengan informasi atau keyakinan yang tidak memadai dialihkan kepada petugas; dan
- **Human-in-the-loop:** keputusan administratif final tetap berada pada petugas berwenang.

Model lokal dapat mengurangi risiko data keluar dari lingkungan sistem, tetapi tidak otomatis menghilangkan halusinasi. Karena itu, mitigasi tetap mengandalkan RAG, guardrail, validasi, audit, dan eskalasi manusia.

## Roadmap Pengembangan

1. **Validasi PPID** — survei, pain point, data wajib, SOP, dan perjalanan pengguna.
2. **MVP PPID** — portal chat, PPID Agent, skill PPID, ticketing, status tracking, dan Staff Workspace.
3. **Builder dasar** — konfigurasi instansi, skill, field data, status, routing, dan knowledge.
4. **Uji coba stakeholder** — evaluasi bersama petugas PPID dan perbaikan alur.
5. **Pilot publik terbatas** — penggunaan oleh kelompok warga dan evaluasi hasil pilot.
6. **Perluasan layanan** — template agent dan skill untuk Damkar, PMI, dan OPD lain.
7. **Integrasi lanjutan** — webhook atau API; MCP dipertimbangkan hanya ketika kebutuhan dan sistem dasar sudah stabil.

## Ruang Lingkup dan Batasan

### Termasuk dalam MVP

- PPID sebagai instansi utama;
- permohonan informasi, keberatan, dan pelacakan status;
- percakapan terpandu, ticketing, dan Staff Workspace terpusat;
- builder dasar untuk konfigurasi layanan; dan
- AI sebagai asisten layanan, pengumpul data, peringkas, dan pencari knowledge.

### Di luar MVP awal

- implementasi seluruh OPD sekaligus;
- integrasi penuh dengan seluruh sistem internal instansi;
- workflow automation visual yang kompleks;
- MCP sebagai prasyarat integrasi; dan
- AI sebagai pengambil keputusan administratif final.

Gov-Agent juga **bukan kanal darurat**, tidak menentukan kelayakan medis, tidak menjanjikan hasil layanan, dan tidak menggantikan petugas resmi.

## Dokumen Konsep

Rangkuman ini disusun berdasarkan [Gov-Agent — AI Agent untuk Otomasi Layanan Publik, Versi 1.0 (Juni 2026)](./Gov-Agent_18-06.pdf).

Referensi pendukung yang disebutkan dalam dokumen konsep:

- [Bappeda Kabupaten Bojonegoro — Bojonegoro Terpilih sebagai Percontohan Pemerintah Daerah Terbuka](https://bappeda.bojonegorokab.go.id/berita/baca/16)
- [Model Context Protocol — Introduction](https://modelcontextprotocol.io/docs/getting-started/intro)
````

- [ ] **Step 2: Jalankan pemeriksaan struktur dan larangan konten**

Run:

```bash
test "$(head -n 1 README.md)" = "# Gov-Agent"
test "$(rg -c '^## ' README.md)" -eq 11
test "$(rg -c '^```mermaid$' README.md)" -eq 2
! rg -n '^## (Metrik Keberhasilan|Skenario Demo GEMASTIK)$' README.md
```

Expected: semua perintah selesai dengan exit code `0` tanpa output.

- [ ] **Step 3: Periksa klaim, istilah, dan kualitas Markdown**

Run:

```bash
rg -n 'sudah tersedia|telah diimplementasikan|siap produksi|menggantikan petugas' README.md
git diff --check
```

Expected:

- `rg` hanya menemukan frasa “tidak menggantikan petugas resmi” pada bagian batasan; tidak ada klaim fitur telah tersedia atau siap produksi.
- `git diff --check` selesai tanpa output dan exit code `0`.

Lakukan pembacaan akhir dengan membandingkan bagian README terhadap judul bagian 1, 3, 5–13, 15, 17, dan 18 pada PDF. Pastikan istilah `Instansi Agent`, `Agent Skill`, `RAG Knowledge Base`, `Staff Workspace`, dan `Integrated Agent Platform Builder` digunakan secara konsisten.

- [ ] **Step 4: Simpan perubahan README secara terpisah**

```bash
git add README.md
git commit -m "docs: add Gov-Agent project overview"
```

Expected: commit hanya memuat perubahan `README.md`; `Gov-Agent_18-06.pdf` tetap tidak terlacak dan tidak masuk commit.
