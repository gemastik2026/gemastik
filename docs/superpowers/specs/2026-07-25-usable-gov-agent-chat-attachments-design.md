# Desain Chat Gov-Agent yang Dapat Digunakan dengan Lampiran Sesi

**Tanggal:** 2026-07-25
**Status:** Disetujui untuk perencanaan implementasi
**Scope:** Chat informasi resmi multi-turn, lampiran sesi yang dapat dipahami
agent, dan lampiran form dinamis berbasis capability MCP dengan Permohonan
Informasi PPID sebagai implementasi referensi.

## Ringkasan

Landing page Pemkab Bojonegoro sudah memiliki tampilan Gov-Agent, API percakapan
streaming, persistence Supabase, workflow terstruktur, knowledge retrieval, AI
plane, dan MCP gateway. Namun pengalaman warga belum dapat dianggap sebagai chat
yang siap digunakan karena entry hero masih berupa tombol yang menyerupai input,
pertanyaan lanjutan setelah state selesai belum didukung, sesi baru dibuat ketika
dialog dibuka, retry belum bekerja, dan tombol lampiran masih presentasional.

Fase ini membuat chat informasi benar-benar dapat digunakan dan menambahkan
`Session Attachment Hub`. Hub mengelola file warga selama lifecycle sesi 24 jam,
memungkinkan AI plane memahami seluruh format yang didukungnya, serta
meneruskan lampiran form menurut requirement published capability MCP setiap
instansi. PPID menjadi implementasi referensi pertama, bukan sumber aturan
generik platform.

## Keputusan yang Dikunci

- Milestone awal tetap berfokus pada chat informasi berbasis sumber resmi.
- Jawaban informasi umum hanya menggunakan knowledge resmi yang aktif dan
  terpublikasi. Bukti yang tidak cukup menghasilkan fallback jujur.
- Enam kartu topik landing page dipertahankan. Topik yang belum memiliki bukti
  resmi menghasilkan penjelasan keterbatasan, bukan jawaban spekulatif.
- Percakapan anonim, lampiran, artefak parsing, dan indeks lampiran hidup selama
  24 jam sejak aktivitas sesi terakhir.
- Menutup dialog tidak menghapus atau mengganti percakapan.
- Pengguna dapat menghapus sesi melalui tindakan "Percakapan baru".
- Lampiran dapat diunggah kapan saja, dibahas dalam beberapa turn, dan kemudian
  dikaitkan ke field form.
- File yang sudah diteruskan ke MCP tetap tersedia di chat sampai sesi berakhir.
  Salinan yang diterima MCP mengikuti kebijakan retensi instansi.
- Lampiran warga tidak pernah menjadi knowledge resmi instansi.
- AI plane menerima seluruh format yang didukung kontraknya saat ini:
  PDF, TXT, Markdown, HTML, PNG, JPEG, WebP, DOCX, XLSX, dan PPTX.
- File yang dapat dipahami AI plane tetapi tidak memenuhi requirement form tetap
  dapat dibahas, tetapi tidak dapat digunakan untuk submit form tersebut.
- Nilai form boleh diekstrak dari lampiran hanya sebagai usulan. Pengguna wajib
  meninjau dan mengonfirmasi nilai serta lampiran sebelum submit.
- Format, ukuran, jumlah, total ukuran, required/optional, field tujuan, dan mode
  upload dokumen berasal dari published capability MCP instansi.
- Requirement MCP tidak boleh di-hardcode untuk PPID di komponen generik.
- Permohonan Informasi PPID adalah implementasi referensi pertama.
- Implementasi dilakukan dalam tiga increment berurutan: chat usable, attachment
  hub dan document understanding, lalu integrasi form MCP dinamis.

## Di Luar Scope

- Menjadikan upload warga sebagai knowledge source instansi.
- Mengaktifkan seluruh form seluruh instansi pada fase pertama.
- Menyimpan file warga tanpa batas waktu.
- Mengizinkan model memilih atau menjalankan mutasi MCP tanpa policy gate.
- Mengizinkan requirement MCP yang baru ditemukan langsung memengaruhi runtime
  tanpa mapping, validasi, dan publikasi.
- Menentukan kebijakan retensi salinan yang sudah diterima sistem instansi.
- Menambahkan format file di luar kontrak AI plane yang aktif.

## Pendekatan Terpilih

### Session Attachment Hub

Platform menjadi pengelola lampiran sementara selama sesi. File diunggah sekali,
divalidasi, disimpan terenkripsi, dan dapat digunakan oleh dua consumer:

1. AI plane memproses file menjadi artefak dan indeks retrieval khusus sesi agar
   pengguna dapat membahasnya secara natural.
2. MCP Attachment Dispatcher meneruskan file atau referensi upload saat pengguna
   mengonfirmasi submit form.

Pendekatan ini menjaga lifecycle percakapan tetap konsisten sekaligus
mengisolasi variasi protokol MCP.

### Alternatif yang Ditolak

#### MCP-first upload

Mengunggah langsung ke MCP mengurangi penyimpanan platform, tetapi lifecycle
berbeda pada setiap instansi, file sulit dibahas sebelum form dan instansi
dipilih, serta tidak memenuhi lifecycle sesi yang disepakati.

#### AI-plane-first upload

Menjadikan AI plane sebagai sumber lampiran memudahkan analisis, tetapi
mencampurkan tanggung jawab knowledge processing dengan transaksi instansi dan
membuat AI plane harus memahami variasi transfer MCP.

## Arsitektur

```text
Chat UI
   |
   |-- Conversation API
   |      `-- Information Workflow
   |             `-- Published Official Knowledge
   |
   `-- Attachment API
          `-- Session Attachment Hub
                 |-- Encrypted Temporary Object Store
                 |-- Validation and Lifecycle Service
                 |-- AI Plane Adapter
                 |      `-- Session-scoped Parsed Artifacts and Retrieval
                 |-- Capability Constraint Resolver
                 `-- MCP Attachment Dispatcher
                        `-- Institution MCP Adapter
```

### Chat UI

Chat UI mengelola entry hero, dialog percakapan, progres upload dan parsing,
preview metadata aman, status attachment-to-form, review, retry, dan tindakan
percakapan baru. UI tidak menentukan policy file dan tidak menerima signed URL
MCP atau object storage yang dapat digunakan di luar operasi terotorisasi.

### Conversation Service

Conversation Service mengelola:

- binding sesi anonim;
- resume percakapan selama 24 jam;
- multi-turn information workflow;
- optimistic version;
- idempotency turn;
- persistence boundary;
- retry turn; dan
- penghapusan percakapan beserta lampirannya.

State terminal dari satu jawaban informasi tidak menutup percakapan. Setelah
jawaban tersimpan, state percakapan kembali menerima pesan informasi berikutnya.
State form yang sedang berjalan tetap menggunakan transisi deterministik.

### Session Attachment Hub

Hub adalah sumber kebenaran lampiran pada sisi platform selama sesi. Tanggung
jawabnya:

- membuat upload intent yang terikat sesi;
- menyimpan objek dengan identifier dan path opaque;
- memverifikasi metadata dan isi file;
- mengelola status lifecycle;
- mengoordinasikan parsing AI plane;
- menyimpan referensi artefak turunan terenkripsi;
- membangun retrieval scope per conversation;
- mengelola relasi lampiran ke pesan dan field form;
- menyediakan byte atau referensi file hanya kepada dispatcher terotorisasi; dan
- menghapus seluruh data saat sesi berakhir.

### AI Plane Adapter

Adapter menggunakan kontrak document ingestion AI plane yang sudah ada tanpa
menjadikan lampiran warga sebagai knowledge source. Setiap dokumen diproses dalam
workspace atau namespace ephemeral yang diturunkan secara server-side dari
conversation ID.

Hasil parsing dapat menyertakan teks, struktur, lokasi halaman, sheet, slide,
bagian, tabel, dan deskripsi gambar yang tersedia dari pipeline. Retrieval selalu
memakai scope sesi dan attachment ID yang ditentukan server. Browser dan model
tidak dapat memperlebar scope.

### Capability Constraint Resolver

Resolver memuat requirement dokumen dari published agent snapshot, memastikan
bentuknya valid, lalu menghitung constraint efektif sebagai irisan:

```text
batas aman platform ∩ kemampuan aktif AI plane ∩ requirement published MCP
```

Constraint resolver tidak membaca requirement langsung dari input browser atau
output bebas model.

### MCP Attachment Dispatcher

Dispatcher menjalankan transfer setelah deterministic gate memverifikasi
consent, kelengkapan, review, confirmation, published version, constraint,
checksum, idempotency, dan ownership sesi. Dispatcher mendukung beberapa mode
transfer agar platform tidak mengasumsikan satu protokol untuk seluruh MCP.

## Kontrak Requirement Dokumen MCP

Published capability MCP menambahkan konfigurasi per operasi:

```ts
type DocumentRequirement = {
  fieldKey: string;
  label: string;
  required: boolean;
  minFiles: number;
  maxFiles: number;
  allowedMimeTypes: string[];
  maxBytesPerFile: number;
  maxTotalBytes: number;
  uploadMode: "direct" | "upload_intent" | "opaque_reference";
  adapterPolicyRef: string | null;
};

type OperationDocumentPolicy = {
  operation: string;
  documentFields: DocumentRequirement[];
};
```

Semantik mode transfer:

- `direct`: platform mengirim byte file melalui invocation MCP yang tervalidasi;
- `upload_intent`: MCP mengembalikan tujuan upload sementara, kemudian platform
  menyelesaikan acknowledgment melalui MCP; dan
- `opaque_reference`: MCP mengambil file melalui referensi server-to-server
  sekali pakai yang memiliki expiry, audience, dan batas penggunaan.

Discovery dapat menemukan schema atau metadata requirement, tetapi hasilnya baru
aktif setelah:

1. platform memvalidasi bentuk dan batas aman;
2. admin memetakan requirement ke operation dan field;
3. readiness memastikan capability dapat dipenuhi; dan
4. admin mempublikasikan agent version baru.

Conversation dipasangkan ke satu published version. Perubahan requirement tidak
mengubah form yang sedang berjalan. Adapter tetap boleh melakukan validasi final
saat submit. Requirement hilang, tidak valid, atau melampaui batas aman
menghasilkan fail-closed dan tidak mengirim file.

## Model Data

### `agent_attachments`

Menyimpan metadata aman:

- attachment ID;
- conversation ID;
- nama tampilan yang sudah disanitasi;
- MIME yang dideklarasikan dan MIME hasil deteksi;
- byte size dan checksum;
- lifecycle state;
- opaque object reference;
- expiry;
- created/updated timestamp; dan
- safe failure code.

### `agent_attachment_artifacts`

Menyimpan referensi artefak turunan:

- attachment ID;
- parser/pipeline version;
- encrypted artifact reference;
- session retrieval namespace;
- processing state;
- location metadata summary; dan
- expiry.

Tabel tidak menyimpan teks parsing mentah dalam kolom audit atau message.

### `agent_attachment_links`

Menyimpan relasi eksplisit ke:

- turn atau message;
- form operation;
- document field;
- review version; dan
- MCP delivery action.

Relasi form dapat diubah sampai review diterima. Submit menggunakan snapshot
relasi yang telah dikonfirmasi, bukan pilihan model terbaru.

### `agent_attachment_deliveries`

Menyimpan metadata delivery aman:

- attachment ID dan operation;
- published capability version;
- idempotency key;
- mode transfer;
- status started/succeeded/failed/unknown;
- opaque external reference bila aman; dan
- safe failure code.

Raw request, raw response, signed URL, token, dan isi dokumen tidak disimpan.

### Storage dan Akses

Tabel, bucket, dan retrieval namespace hanya dapat diakses service role melalui
server. Browser menggunakan attachment ID opaque dan upload URL berumur pendek.
Object path tidak mengandung nama file, NIK, nama warga, nama instansi, atau
identifier eksternal yang sensitif.

File asli dan artefak turunan dienkripsi saat tersimpan. Kunci enkripsi berada
di server dan tidak disimpan bersama ciphertext. Akses file dan artefak harus
memverifikasi binding cookie, conversation ownership, expiry, dan purpose.

## Lifecycle Lampiran

```text
selected
  -> uploading
  -> validating
  -> processing
  -> ready

validating -> rejected
processing -> failed
ready -> attached_to_form
attached_to_form -> submitted
ready | submitted | rejected | failed -> expired -> deleted
```

`selected` hanya merupakan state UI. State server dimulai pada `uploading`.

### Upload dan Validasi

1. UI meminta upload intent untuk satu conversation.
2. Server mengevaluasi platform upload ceiling sebelum menerbitkan intent.
3. Browser mengunggah ke lokasi sementara dengan batas ukuran eksplisit.
4. Server menghitung checksum dan mendeteksi MIME dari isi.
5. Inspector memvalidasi struktur PDF, dimensi gambar, encoding text, dan arsip
   Office; file rusak atau berbahaya ditolak.
6. Nama file disanitasi hanya untuk display.
7. File valid berpindah ke penyimpanan terenkripsi dan masuk antrean parsing.

Batas platform mengikuti konfigurasi aman dan capability aktual AI plane, bukan
nilai yang dikirim browser. Batas form dapat lebih ketat.

### Parsing dan Percakapan

1. AI Plane Adapter mengirim file menggunakan opaque document key.
2. Status pending/processing/processed/failed dipetakan ke state lampiran.
3. Artefak processed menjadi retrieval source khusus sesi.
4. Pertanyaan tentang lampiran mencari hanya attachment yang dirujuk atau
   attachment yang tidak ambigu dalam sesi.
5. Bila beberapa file cocok dengan rujukan seperti "dokumen tadi", agent meminta
   pengguna memilih file.
6. Jawaban memberi label "dokumen Anda" dan lokasi yang tersedia.

Konten lampiran tidak dimasukkan secara penuh ke model history. Agent menerima
hanya potongan relevan untuk turn aktif. Prompt injection di dalam dokumen
diperlakukan sebagai data dokumen, bukan instruksi sistem atau tool authority.

### Pengaitan dan Pengiriman Form

1. Workflow memuat `DocumentRequirement` dari published capability.
2. Agent menjelaskan requirement sebelum meminta file.
3. Lampiran ready dievaluasi terhadap field yang dituju.
4. Agent boleh menyarankan relasi attachment-to-field.
5. Review menampilkan nama, tipe, ukuran, status, dan nilai ekstraksi termasking.
6. Pengguna dapat mengganti atau melepaskan lampiran.
7. Confirmation mengunci review version.
8. Dispatcher memvalidasi ulang constraint dan menjalankan transfer idempotent.
9. Status berhasil atau tidak pasti disimpan tanpa raw payload.
10. Salinan sesi tetap tersedia sampai expiry agar percakapan dapat berlanjut.

File yang valid untuk analisis tetapi tidak valid untuk form diberi status
`analysis_only` pada proyeksi UI. Status tersebut bukan lifecycle storage baru;
ia merupakan hasil evaluasi constraint per form field.

### Expiry dan Purge

Conversation, file asli, artefak parsing, session retrieval namespace, link, dan
delivery metadata memiliki expiry yang sama: 24 jam sejak aktivitas sesi
terakhir. Aktivitas yang memperpanjang sesi memperpanjang seluruh attachment
yang masih dimiliki sesi tersebut.

Tindakan "Percakapan baru" menghapus conversation dan seluruh data terkait.
Purge terjadwal:

- idempotent;
- membersihkan multipart/upload intent yang ditinggalkan;
- menghapus artefak AI plane dan object storage;
- menghapus metadata setelah cleanup eksternal dicatat selesai; dan
- dapat mencoba ulang cleanup parsial tanpa menghidupkan kembali sesi.

Penghapusan platform tidak mencoba menghapus salinan yang telah diterima MCP
kecuali kontrak MCP secara eksplisit menyediakan capability tersebut dan
pengguna meminta tindakan yang sesuai.

## Alur Percakapan

### Entry Hero

Chat bar hero menjadi form yang dapat digunakan:

- input teks menerima pertanyaan pertama;
- Enter atau tombol kirim membuka dialog dan mengirim pesan;
- Shift+Enter membuat baris baru bila kontrol multi-line digunakan;
- tombol lampiran membuka file picker dan dialog progres; dan
- draft tidak hilang ketika dialog sedang dibuka.

Enam kartu topik tetap terlihat di layar awal dialog dan mengirim prompt
informasi. Kartu tidak menjanjikan bahwa sumber resmi untuk topik tersebut pasti
tersedia.

### Multi-turn dan Resume

- Jawaban informasi selesai mengembalikan workflow ke state yang menerima pesan
  berikutnya.
- Menutup dialog menghentikan rendering aktif bila diperlukan tetapi tidak
  membuat conversation baru.
- Client menyimpan conversation ID secara aman melalui binding server dan
  memuat view terakhir saat dialog dibuka atau halaman direload.
- Partial stream tidak menjadi committed message.
- Resume memakai snapshot version terakhir yang committed.
- Dua tab yang mengirim dari version sama menghasilkan conflict yang meminta
  reload, bukan silent overwrite.

### Percakapan Baru

Header dialog menyediakan tindakan "Percakapan baru". Bila sesi memiliki pesan
atau lampiran, UI meminta konfirmasi. Server menghapus conversation lama dan
seluruh data sesinya, lalu membuat conversation kosong dengan binding yang sama.

### Jawaban Informasi

- Pertanyaan umum menggunakan published official knowledge.
- Jawaban hanya diberikan jika retrieval menghasilkan bukti yang cukup.
- Sitasi menampilkan judul sumber dan lokasi yang aman.
- Ketika bukti tidak cukup, agent menjelaskan bahwa informasi belum ditemukan
  pada sumber resmi yang tersedia.
- Pengetahuan umum model tidak digunakan untuk mengisi kekosongan fakta layanan.
- Pertanyaan tentang attachment menggunakan session attachment retrieval dan
  memberi label berbeda dari sumber resmi.
- Agent dapat menggabungkan official knowledge dan attachment hanya jika jawaban
  membedakan provenance keduanya dengan jelas.

### Ekstraksi Nilai Form

Agent dapat mengusulkan nilai field dari dokumen. Usulan:

- tidak langsung menjadi nilai confirmed;
- memiliki provenance attachment dan lokasi;
- dimasking jika sensitif;
- dapat diedit atau ditolak pengguna; dan
- baru menjadi input mutasi setelah review dan confirmation.

## UI Lampiran

Setiap attachment card atau chip menampilkan:

- nama display;
- format dan ukuran;
- progres upload;
- status validasi dan parsing;
- status retryable;
- tindakan batal, hapus, atau coba lagi; dan
- eligibility untuk form aktif.

Pesan penolakan menggunakan bahasa warga, misalnya file terlalu besar, format
tidak diterima form, file rusak, atau proses analisis sementara tidak tersedia.
UI tidak menampilkan exception, stack trace, raw error code, atau nama service
internal.

Composer tetap dapat digunakan ketika satu attachment gagal. Submit form hanya
aktif ketika seluruh field dan attachment wajib valid.

## Reliability dan Error Handling

### Idempotency dan Concurrency

- Conversation turn, upload finalization, parsing enqueue, dan MCP delivery
  memiliki idempotency key masing-masing.
- Replay dengan key dan payload sama mengembalikan hasil sebelumnya.
- Replay dengan key sama dan payload berbeda ditolak.
- Optimistic conversation version mencegah dua tab memajukan workflow yang sama.
- Attachment review version mencegah file diganti setelah confirmation tanpa
  review ulang.

### Upload Terputus

Upload yang belum finalized tidak dapat diproses atau dikirim ke MCP. UI dapat
mengulang upload. Multipart yang ditinggalkan dibersihkan oleh purge.

### Parsing Gagal

File valid tetap tersimpan selama sesi dan dapat diproses ulang tanpa upload
ulang. Kegagalan satu file tidak mengubah attachment lain atau chat teks menjadi
failed. Bila AI plane tidak tersedia, chat official knowledge tetap dapat
berjalan selama dependency retrieval resminya sehat.

### Constraint Mismatch

File tetap dapat dibahas jika didukung AI plane, tetapi status form menunjukkan
alasan ketidakcocokan. Submit tidak tersedia sampai requirement terpenuhi.
Requirement yang tidak dapat divalidasi menghasilkan handoff atau instruksi
perbaikan, bukan asumsi permisif.

### Stream Terputus

Workflow hanya menyimpan kemajuan pada persistence boundary. Client memuat ulang
view committed setelah disconnect. Turn yang aman dapat dicoba ulang. Mutasi
dengan hasil tidak diketahui tidak dijalankan ulang otomatis.

### MCP Delivery Tidak Pasti

Jika platform tidak dapat membuktikan apakah MCP menerima file atau membuat
permohonan:

- delivery berstatus `unknown`;
- platform tidak mengirim ulang otomatis;
- UI menjelaskan bahwa status perlu diperiksa;
- reconciliation capability digunakan bila tersedia; dan
- fallback mengarahkan ke petugas jika hasil tetap tidak diketahui.

## Keamanan dan Privasi

- Browser tidak dapat menentukan tenant, agent version, retrieval namespace,
  object path, MCP operation, atau policy file.
- MIME dideteksi dari isi; ekstensi dan `Content-Type` browser hanya menjadi
  sinyal awal.
- File melewati inspeksi ukuran, checksum, struktur, halaman, piksel, dan isi
  arsip sebelum parsing.
- HTML diperlakukan sebagai dokumen dan tidak dirender sebagai markup aktif.
- Office macro/embedded executable dan entry berbahaya ditolak.
- File dan artefak dienkripsi saat tersimpan.
- Signed upload URL memiliki expiry, audience, method, dan size constraint.
- Opaque download reference untuk MCP hanya dapat digunakan server-to-server,
  sekali, dan untuk attachment serta operation tertentu.
- Model tidak menerima credential, signed URL, raw MCP payload, atau authority
  untuk mengirim file.
- Message history, logs, telemetry, dan audit events tidak menyimpan byte file,
  teks parsing mentah, nilai sensitif mentah, atau URL rahasia.
- Retrieval attachment selalu dibatasi conversation ID dan attachment allowlist.
- Setiap akses memverifikasi binding cookie dan conversation ownership.
- Konten dokumen tidak dapat mengubah system instruction, policy, consent,
  confirmation, atau tool authorization.

## Increment Implementasi

### Increment 1 — Chat Informasi yang Dapat Digunakan

- hero input nyata;
- multi-turn information state;
- resume saat dialog dibuka kembali atau halaman reload;
- lifecycle sesi 24 jam;
- tindakan percakapan baru;
- retry turn yang bekerja;
- friendly error mapping;
- enam kartu topik tetap tersedia; dan
- jawaban official knowledge dengan sitasi atau fallback jujur.

### Increment 2 — Session Attachment Hub

- upload intent dan encrypted temporary storage;
- lifecycle attachment;
- validasi seluruh format AI plane;
- parsing dan session-scoped retrieval;
- attachment UI;
- pembahasan multi-turn dengan provenance;
- ekstraksi nilai sebagai usulan;
- retry parsing; dan
- purge menyeluruh bersama sesi.

### Increment 3 — Dynamic MCP Form Attachments

- published `DocumentRequirement`;
- discovery, mapping, readiness, dan publication validation;
- capability constraint resolver;
- relasi attachment-to-field;
- review dan confirmation;
- tiga mode MCP delivery;
- idempotency dan unknown-outcome handling; dan
- Permohonan Informasi PPID sebagai fixture end-to-end pertama.

Setiap increment memiliki gate verifikasi sendiri. Increment berikutnya tidak
mengurangi acceptance criteria increment sebelumnya.

## Pengujian

### Unit

- conversation dan attachment state machines;
- multi-turn transition setelah jawaban informasi;
- constraint intersection;
- MIME/size/count/total evaluation;
- sanitasi nama file;
- masking dan provenance ekstraksi;
- attachment-to-field review version;
- idempotency dan optimistic version;
- error translation; dan
- expiry/purge planning.

### Contract

- semua MIME dalam kontrak AI plane;
- limit dan failure code AI plane;
- `direct`, `upload_intent`, dan `opaque_reference`;
- required/optional, min/max files, per-file size, total size;
- minimal dua fixture MCP tambahan dengan requirement yang berbeda dari PPID;
- discovery-to-published snapshot compatibility; dan
- backward compatibility untuk published snapshot tanpa document requirement.

Snapshot lama tanpa requirement dokumen tetap dapat menjalankan chat informasi,
tetapi form attachment fail-closed.

### Integration

- Supabase metadata, RLS/grant boundary, dan object storage;
- encryption/decryption dan key failure;
- upload finalization;
- AI plane enqueue/status/delete;
- session retrieval isolation;
- resume 24 jam;
- conversation deletion dan scheduled purge;
- MCP delivery dan reconciliation; dan
- PPID reference form.

### Security

- akses lintas conversation, binding, dan tenant;
- spoofed MIME dan extension;
- file rusak, polyglot, oversized, decompression bomb, dan unsafe Office archive;
- HTML active content;
- expired/replayed signed URL;
- expired/replayed opaque MCP reference;
- prompt injection dalam dokumen;
- raw content leakage pada log, audit, event, error, dan telemetry; dan
- MCP requirement yang mencoba melewati platform ceiling.

### End-to-End dan UI

- mengetik dan mengirim dari hero;
- memilih kartu topik;
- multi-turn official information chat;
- close/reopen dan reload/resume;
- retry turn;
- percakapan baru;
- upload setiap kelompok format;
- progres, cancel, delete, retry, dan rejected state;
- membahas satu dan beberapa attachment;
- rujukan ambigu meminta pemilihan;
- attachment yang analysis-only;
- ekstraksi usulan field;
- mengganti attachment saat review;
- PPID submit sukses, gagal, dan unknown;
- desktop, laptop pendek, dan mobile;
- keyboard, focus management, live region, dan screen reader label; dan
- tidak ada horizontal overflow atau composer yang tertutup.

## Kriteria Penerimaan

1. Warga dapat mengetik pertanyaan dari hero dan menerima jawaban streaming.
2. Jawaban fakta layanan berasal dari official published knowledge dan memiliki
   sitasi, atau menggunakan fallback jujur ketika bukti tidak cukup.
3. Percakapan menerima pertanyaan lanjutan setelah setiap jawaban selesai.
4. Menutup dialog atau reload tidak membuat sesi baru selama sesi 24 jam masih
   valid.
5. Retry mengulangi turn aman tanpa menduplikasi committed message.
6. Percakapan baru menghapus conversation, attachment, artefak, dan retrieval
   namespace lama.
7. Seluruh format aktif AI plane dapat diunggah, divalidasi, dan diproses.
8. File dapat dibahas dalam beberapa turn tanpa upload ulang.
9. Jawaban attachment menunjukkan provenance file dan lokasi bila tersedia.
10. Konten attachment tidak menjadi official knowledge atau muncul di sesi lain.
11. File yang tidak valid untuk form tetap dapat dibahas jika valid untuk AI
    plane, tetapi submit form menolaknya dengan alasan yang jelas.
12. Nilai hasil ekstraksi hanya menjadi usulan sampai dikonfirmasi pengguna.
13. Requirement form berasal dari published capability MCP dan dapat berbeda
    antarinstansi tanpa perubahan komponen generik.
14. PPID reference form menerima lampiran yang memenuhi requirement dan menolak
    lampiran yang tidak memenuhi requirement.
15. MCP hanya menerima attachment yang terlihat pada review yang dikonfirmasi.
16. Hasil mutasi yang tidak diketahui tidak diulang otomatis.
17. Purge menghapus seluruh salinan platform dan AI plane yang terikat sesi
    secara idempotent.
18. File, teks parsing mentah, nilai sensitif, signed URL, dan raw MCP payload
    tidak bocor melalui message history, log, audit, event, error, atau telemetry.
19. Pengalaman utama lulus pengujian desktop, mobile, keyboard, dan screen reader.

## Risiko dan Mitigasi

| Risiko | Mitigasi |
| --- | --- |
| Parsing dokumen besar memperlambat chat | Status asynchronous, antrean terpisah, limit aktif AI plane, dan chat teks tetap tersedia |
| Requirement MCP berubah saat sesi berjalan | Pin published version dan validasi final adapter |
| File valid untuk AI tetapi tidak untuk form | Status `analysis_only` dan constraint feedback sebelum review |
| Dokumen mengandung prompt injection | Treat-as-data boundary dan deterministic tool/confirmation gate |
| Cleanup eksternal gagal sebagian | Idempotent tombstone dan retry purge |
| MCP menerima mutasi tetapi respons hilang | Unknown state, tanpa automatic retry, lalu reconciliation/handoff |
| Banyak format meningkatkan attack surface | MIME sniffing, structural inspection, archive limits, encryption, dan security corpus |
| Attachment retrieval bocor lintas sesi | Server-derived namespace, attachment allowlist, dan post-query verification |
