# Desain Upload Knowledge Multi-Format dan Review Parsing LightRAG

**Tanggal:** 2026-07-27

## Tujuan

Memperluas upload knowledge agar mendukung seluruh format dokumen yang telah
disetujui oleh adapter LightRAG proyek, menyediakan preview hasil parsing yang
dapat diedit, dan mewajibkan persetujuan admin sebelum konten masuk ke vector
store atau knowledge graph LightRAG.

Hasil yang diindeks harus identik secara checksum dengan Markdown final yang
disetujui. File asli tetap menjadi sumber audit dan pembanding sampai knowledge
source dihapus.

## Ruang Lingkup

Format yang didukung:

- PDF;
- TXT, Markdown, dan HTML;
- PNG, JPEG, dan WebP; serta
- DOCX, XLSX, dan PPTX.

Upload menerima maksimal 20 file dalam satu batch, maksimal 20 MiB per file,
dan maksimal 100 MiB per batch. Setiap file menjadi knowledge source independen
meskipun dikirim dalam batch yang sama.

Fitur yang termasuk:

- validasi dan upload banyak file;
- parsing asinkron tanpa indexing;
- derivative PDF untuk preview dokumen Office;
- preview dokumen asli dan Markdown hasil parsing;
- edit, autosave, reset, parsing ulang, penolakan, dan persetujuan draft;
- indexing Markdown final setelah persetujuan;
- retry parsing dan indexing secara terpisah;
- audit persetujuan dan checksum artefak; serta
- status dan progres per file maupun per batch.

Fitur yang tidak termasuk:

- format Office lama DOC, XLS, dan PPT;
- audio, video, archive umum, atau format di luar daftar yang disetujui;
- konfigurasi parser, chunking, embedding, atau query oleh pengguna;
- approval satu klik untuk seluruh batch; dan
- perubahan pada lifecycle web scraping yang tidak diperlukan oleh fitur ini.

## Pendekatan yang Dipilih

Sistem menggunakan pipeline dua tahap dengan Markdown sebagai artefak kanonis:

```text
Upload → Validasi → Parse draft → Review/edit → Persetujuan
       → Indeks LightRAG → Aktif
```

AI plane tetap memiliki parsing dan konversi dokumen. Platform memiliki draft,
review, persetujuan, audit, dan aktivasi knowledge. Pendekatan ini dipilih
karena memisahkan parsing dari graph/vector indexing, membuat batas keamanan
mudah dibuktikan, dan memastikan konten yang diindeks sama dengan konten yang
ditinjau.

Alternatif staging di internal LightRAG ditolak karena memperdalam perubahan
pada lifecycle upstream. Parsing di Next.js juga ditolak karena akan
menduplikasi MinerU dan LibreOffice di control plane serta memperlebar
permukaan keamanan platform.

## Arsitektur dan Tanggung Jawab

### Platform web

- Menampilkan multi-file uploader, progres batch, daftar draft, dan halaman
  review.
- Memeriksa izin admin instansi sebelum upload, edit, reject, reparse, approve,
  retry, atau delete.
- Menyediakan signed URL berumur pendek untuk file asli dan derivative.
- Menyimpan edit Markdown dengan optimistic concurrency.
- Memanggil RPC atomik untuk approval dan pembuatan job indexing.

### Supabase

- Menyimpan file asli dan artefak parsing di bucket privat.
- Menyimpan metadata batch, draft, status review, checksum, error, dan audit.
- Menegakkan isolasi instansi melalui RLS dan fungsi lifecycle yang sempit.
- Menjadi antrean persisten untuk pekerjaan parse dan index.

### Knowledge worker

- Mengambil pekerjaan parse dan index sebagai operasi terpisah.
- Mengunduh file asli dari Storage dan mengirimkannya ke endpoint parse-only.
- Menyalin Markdown, derivative, dan metadata hasil parse ke Storage platform.
- Mengirim hanya Markdown final yang approved ke lifecycle indexing LightRAG
  yang sudah ada.
- Mempertahankan lease, idempotency, retry classification, dan redacted
  logging.

### AI-plane adapter

- Menyediakan contract parse-only yang asinkron dan tidak menulis vector,
  chunk, entity, relation, atau document status ke workspace LightRAG.
- Menjalankan magic-byte validation, inspeksi PDF/image/Office, LibreOffice
  conversion, MinerU OCR/layout extraction, table/formula extraction, dan VLM
  description untuk konten visual.
- Menghasilkan Markdown terstruktur, metadata halaman, statistik kualitas,
  serta derivative PDF ketika diperlukan.
- Mempertahankan admission control satu pekerjaan parsing berat pada satu
  waktu sesuai kapasitas GPU saat ini.

## Contract Parse-Only

Contract adapter baru harus tetap memakai authentication, request signing,
opaque workspace key, correlation ID, dan idempotency convention adapter yang
ada. Contract menyediakan operasi berikut secara konseptual:

1. Membuat parse job dari satu file tervalidasi.
2. Membaca status parse job sampai terminal.
3. Mengambil manifest hasil parse.
4. Mengambil Markdown dan derivative dengan akses terautentikasi.
5. Menghapus artefak sementara parse job setelah platform berhasil
   menyalinnya atau setelah TTL.

Manifest terminal yang berhasil sekurang-kurangnya memuat:

- parser dan pipeline version;
- checksum input dan checksum Markdown;
- media type kanonis;
- jumlah halaman atau bagian;
- path/identifier Markdown dan derivative;
- statistik hasil seperti panjang teks, jumlah heading, tabel, formula, dan
  deskripsi visual; serta
- warning non-fatal yang aman ditampilkan.

Parse job tidak boleh menggunakan endpoint upload dokumen LightRAG yang
langsung melakukan indexing. Artefak sementara AI plane dihapus setelah
acknowledgement platform atau saat TTL kedaluwarsa.

## Model Data dan Lifecycle

### Batch upload

`knowledge_upload_batches` mengelompokkan file untuk kebutuhan UI dan audit.
Batch menyimpan instansi, pembuat, jumlah file, total byte, serta aggregate
status. Batch tidak menjadi unit transaksi approval atau indexing.

### Draft parsing

`knowledge_parse_drafts` terikat pada source dan revision. Satu baris draft
menyimpan:

- status review;
- parser/pipeline version;
- checksum file asli;
- path Markdown hasil parser;
- path Markdown edit terakhir;
- path derivative;
- metadata dan statistik parse;
- version counter untuk optimistic concurrency;
- error code dan error message yang aman;
- approver, waktu approval, dan checksum Markdown final.

Markdown dan derivative disimpan sebagai object privat, bukan sebagai payload
besar di kolom database. Baris database hanya menyimpan path, checksum,
metadata terbatas, dan lifecycle state.

### Status

State machine sumber adalah:

```text
uploaded
  → parsing
  → awaiting_review
      ├→ rejected
      └→ approved → indexing → ready
  → parse_failed
  → index_failed
```

Aturan lifecycle:

- `rejected` tidak menghapus file; admin dapat mengedit, reparse, atau delete.
- Draft belum approved tidak dapat membuat job `index_revision`.
- Approval memeriksa version counter dan checksum draft terbaru.
- Approval, pencatatan audit, penguncian checksum final, dan pembuatan job
  index terjadi dalam satu transaksi database.
- Duplicate approval mengembalikan hasil idempoten dan tidak membuat job baru.
- Index retry memakai Markdown final yang sama tanpa mengulang parsing.
- Reparse membuat draft baru tanpa mengubah versi knowledge yang sedang aktif.
- Versi aktif lama tetap melayani query sampai versi baru selesai diindeks dan
  diaktifkan melalui atomic cutover yang sudah ada.

Operasi antrean menambahkan `parse_document` di samping `index_revision` dan
`delete_document`. Klaim job, lease renewal, failure classification, dan
idempotency key harus tetap eksplisit per operasi.

## Pengalaman Upload dan Review

### Upload

- File picker menerima seluruh format yang disetujui dan mendukung multiple
  selection.
- Client dan server menerapkan batas 20 file, 20 MiB per file, dan 100 MiB per
  batch.
- Validasi menampilkan error per file tanpa membatalkan file lain yang valid.
- Halaman batch memperlihatkan status upload, antre parse, parsing, perlu
  ditinjau, ditolak, gagal, indexing, dan aktif untuk setiap file.

### Review

Halaman review menggunakan dua panel:

- Panel kiri menampilkan dokumen asli. PDF dan gambar tampil langsung;
  DOCX/XLSX/PPTX memakai derivative PDF; HTML disanitasi dan dirender dalam
  sandbox tanpa script atau remote execution.
- Panel kanan memiliki editor Markdown dan rendered-preview tab.

Editor mempertahankan heading, daftar, tabel, formula, nomor halaman/bagian,
dan deskripsi semantik gambar. Edit disimpan otomatis dengan version counter.
Tombol approval menyebut versi terakhir yang akan diindeks.

Tindakan yang tersedia adalah simpan, reset ke hasil parser, parsing ulang,
tolak, dan setujui lalu indeks.

Normalisasi format:

- gambar dan diagram menghasilkan deskripsi tekstual VLM yang masuk ke
  Markdown kanonis;
- setiap sheet XLSX menjadi bagian terpisah dengan heading dan tabel; dan
- setiap slide PPTX menjadi bagian dengan judul, teks, catatan, serta
  deskripsi visual.

## Keamanan

- Ekstensi, declared MIME, magic bytes, ukuran, struktur internal, jumlah
  halaman, jumlah gambar, pixel count, dan expanded archive size divalidasi.
- Macro, embedded executable, path traversal, unsafe external relationship,
  dan archive bomb pada dokumen Office ditolak sebelum konversi.
- HTML tidak boleh menjalankan script, iframe, event handler, atau remote
  asset. Preview menggunakan sanitasi dan sandbox browser.
- Bucket file asli dan artefak parsing bersifat privat dan terisolasi per
  instansi.
- Draft belum approved tidak boleh muncul dalam query, citation, vector store,
  knowledge graph, atau workspace document status LightRAG.
- Tabel exposed mengaktifkan RLS. Policy melakukan authorization berdasarkan
  membership instansi, bukan hanya role `authenticated`.
- Fungsi privileged mencabut `EXECUTE` dari `PUBLIC`, `anon`, dan
  `authenticated` kecuali role tersebut memang memerlukan fungsi yang sempit.
- Service key, signing secret, database credential, signed URL, isi dokumen,
  Markdown, dan prompt tidak dicatat dalam log.

## Penanganan Error dan Recovery

- Timeout MinerU, converter, Storage, adapter, atau dependency lain dapat
  di-retry dengan idempotency key.
- Dokumen invalid dan pelanggaran keamanan menjadi kegagalan terminal dan
  tidak di-retry otomatis.
- Output kosong atau di bawah quality floor menjadi `parse_failed`, bukan
  `awaiting_review`.
- Kegagalan satu file tidak menghalangi file lain dalam batch.
- Worker restart, lease expiry, atau duplicate delivery tidak boleh
  menghasilkan draft, mapping, atau job index ganda.
- Kegagalan index setelah approval mempertahankan Markdown final agar retry
  tidak memerlukan parsing ulang.
- Penghapusan sumber menghapus file asli, draft/final Markdown, derivative,
  mapping LightRAG, dan pekerjaan yang masih berlaku melalui lifecycle
  deactivation terkoordinasi, bukan melalui delete parsial. Catatan audit tetap
  dipertahankan, tetapi artefak dokumen yang telah dihapus tidak dapat
  dipulihkan.

## Workflow Supabase Hosted melalui CLI

Semua inspeksi dan perubahan schema, function, RLS, serta Storage policy pada
Supabase hosted proyek ini wajib menggunakan Supabase CLI dari
`systems/platform/web`, yang memiliki `supabase/config.toml`. Dashboard SQL
Editor dan Supabase MCP tidak digunakan untuk melakukan perubahan hosted.

Workflow wajib:

1. Jalankan `supabase --version` dan temukan command/flag aktual melalui
   `supabase --help` serta help subcommand. Sintaks tidak boleh ditebak karena
   versi CLI dapat berubah.
2. Verifikasi CLI terautentikasi dan direktori lokal terhubung ke project
   hosted yang dimaksud tanpa mencetak token, password, atau connection
   string.
3. Baca daftar migration lokal dan linked/hosted melalui command yang tersedia
   pada versi CLI terpasang. Hentikan deployment jika terdapat drift yang
   belum dipahami.
4. Buat setiap migration baru dengan command seperti
   `supabase migration new add_knowledge_parse_review`; filename migration
   tidak boleh dibuat manual.
5. Jalankan migration dan pengujian pada Supabase lokal terlebih dahulu,
   termasuk RLS, RPC lifecycle, storage policy, approval concurrency, dan
   rollback/failure behavior.
6. Review SQL migration, privilege grants, RLS policy, function security, dan
   destructive effects sebelum mengirimnya ke hosted.
7. Terapkan migration ke linked hosted project hanya dengan workflow push
   Supabase CLI yang dikonfirmasi oleh help versi terpasang.
8. Setelah deployment, baca kembali migration/schema state hosted, jalankan
   database advisors melalui CLI bila versi mendukung, dan lakukan query
   verifikasi read-only untuk lifecycle upload, parse, approve, serta index.
9. Simpan migration dan pengujian yang telah diverifikasi di repository.

Jika command `db query` atau `db advisors` tidak tersedia pada versi CLI,
implementation harus berhenti dan melaporkan kebutuhan upgrade CLI; fallback
ke Dashboard atau MCP tidak boleh dilakukan tanpa perubahan eksplisit terhadap
spec ini.

Tidak ada credential Supabase hosted, project secret, isi file, atau hasil
parsing sensitif yang boleh masuk ke spec, command output yang dibagikan, log,
fixture, atau commit.

## Pengujian

### Unit

- Validasi seluruh extension/MIME pair dan magic bytes.
- Batas file/batch, HTML sanitization, Office inspection, dan image limits.
- State transition, retry classification, idempotency, checksum, autosave,
  optimistic concurrency, dan approval conflict.

### Contract

- OpenAPI parse-only memakai closed schemas dan approved media type set.
- Status, manifest, derivative, cleanup, authentication, signing, error code,
  dan idempotency contract sinkron antara TypeScript client dan Python
  adapter.
- Contract membuktikan parse-only tidak memanggil indexing LightRAG.

### Integration dan acceptance

- Fixture PDF native/scanned, TXT, Markdown, HTML, PNG/JPEG/WebP, DOCX, XLSX
  multi-sheet, dan PPTX dengan diagram.
- Alur upload → parse → edit → approve → index → query menghasilkan citation
  ke source asli yang benar.
- Draft yang belum approved tidak dapat ditemukan melalui query.
- Reparse dan replacement mempertahankan versi aktif lama sampai atomic
  cutover.
- Hosted Supabase verification melalui CLI menguji RLS lintas instansi, RPC
  privileges, storage isolation, dan lifecycle state.

### Security, E2E, dan recovery

- Macro/active content, ZIP bomb, path traversal, malformed image, oversized
  PDF, HTML aktif, expired signed URL, dan cross-tenant access.
- Batch campuran sukses/gagal, edit conflict, reject, reset, retry parse,
  retry index, replacement, dan delete.
- Worker restart, lease expiry, duplicate delivery, adapter timeout, dan
  kegagalan setelah approval.
- Load test batch maksimum 20 file/100 MiB dengan concurrency parsing berat
  tetap satu.

## Kriteria Penerimaan

- Seluruh format yang disetujui dapat mencapai `awaiting_review`.
- Tidak ada konten atau artefak draft yang masuk ke LightRAG sebelum approval.
- Checksum input parsing cocok dengan file asli, dan checksum input indexing
  cocok dengan Markdown final yang disetujui.
- Admin dapat membandingkan dokumen asli dengan Markdown, mengedit, merender,
  menolak, reparse, dan menyetujui satu file secara independen.
- Kegagalan satu file tidak menghalangi file lain dalam batch.
- Versi aktif lama tetap dapat ditanya sampai penggantinya aktif.
- Citation tetap mengarah ke source dan file asli yang benar.
- RLS, Storage policy, RPC privilege, audit, retry, cleanup, dan tenant
  isolation lulus pengujian.
- Migration hosted dibuat, diterapkan, dan diverifikasi melalui Supabase CLI
  yang terhubung ke proyek ini; tidak ada perubahan manual melalui Dashboard
  atau MCP.
- Seluruh pengujian unit, contract, integration, acceptance, security, E2E,
  recovery, dan load yang relevan lulus.
