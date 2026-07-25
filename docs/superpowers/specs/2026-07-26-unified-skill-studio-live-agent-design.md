# Desain Unified Skill Studio dan Agent Live

**Tanggal:** 2026-07-26
**Status:** Disetujui untuk perencanaan
**Cakupan:** `systems/platform/web` dan skema Supabase platform

## Ringkasan

Setiap workspace tetap memiliki tepat satu Agent. Agent selalu aktif dan
konfigurasinya berlaku langsung setelah disimpan. Lifecycle draft, publish, dan
rollback tidak lagi berada pada tingkat Agent.

Skill menjadi unit authoring dan publikasi. Setiap Skill dikelola melalui satu
Editor Skill yang sama untuk pembuatan dan penyuntingan. AI co-authoring, impor,
validasi, referensi MCP, dan penyimpanan revisi tersedia di dalam editor tersebut.

Skill memiliki status `published` atau `unpublished`. Skill juga dapat
diarsipkan, dipulihkan, atau dihapus permanen. Runtime hanya memuat Skill
published yang tidak diarsipkan.

Knowledge tidak dipetakan atau ditampilkan dalam proses authoring. Knowledge
tetap bekerja sebagai mesin retrieval workspace. Tool MCP juga tidak dipetakan,
tetapi metadata tool aktif ditampilkan sebagai referensi read-only dalam Editor
Skill.

## Masalah yang Diselesaikan

Implementasi saat ini memiliki beberapa ketidaksesuaian produk dan regresi:

- halaman `/workspace/{slug}/agent` menggunakan redirect sisi-klien yang dapat
  meninggalkan halaman kosong ketika resolusi Agent gagal;
- penyimpanan Skill dapat gagal dengan HTTP 500 karena metadata audit tidak
  memenuhi `audit_events_metadata_check`;
- UI Agent masih membawa konsep draft serta bagian "Knowledge dan tools";
- pembuatan manual, edit, AI, dan impor belum diposisikan sebagai kemampuan dari
  satu editor tunggal;
- lifecycle publikasi masih berpusat pada Agent, padahal produk membutuhkan
  lifecycle per Skill;
- model mapping Knowledge dan MCP bertentangan dengan keputusan bahwa seluruh
  resource workspace tersedia otomatis.

## Tujuan

1. Menjaga invariant satu Agent per workspace dan membuat Agent selalu aktif.
2. Menyediakan CRUD Skill lengkap: buat, baca, ubah, duplikasi, publish,
   unpublish, arsip, pulihkan, dan hard delete.
3. Menyatukan create dan edit dalam satu Editor Skill.
4. Menyediakan AI co-authoring di dalam Editor Skill, bukan sebagai mode atau
   jalur terpisah.
5. Mendukung impor `.skill`, `.md`, dan `.zip` dengan kontrak format eksplisit.
6. Menampilkan MCP sebagai referensi read-only tanpa pemetaan.
7. Menggunakan seluruh Knowledge aktif dan tool MCP aktif secara otomatis pada
   runtime.
8. Menghilangkan layar kosong dan membuat kegagalan CRUD dapat dipulihkan.
9. Membuat dan memverifikasi seluruh perubahan skema melalui Supabase CLI.

## Non-tujuan

- Mendukung lebih dari satu Agent dalam satu workspace.
- Menambahkan pemetaan Knowledge atau MCP ke Agent maupun Skill.
- Menampilkan Knowledge dalam Editor Skill.
- Mempertahankan workflow draft/publish/rollback pada tingkat Agent.
- Membuat mode editor terpisah untuk create manual dan edit.
- Memberikan izin eksekusi MCP dari panel referensi; panel hanya menampilkan
  metadata.
- Menghapus histori Agent lama sebagai bagian dari perubahan ini.

## Keputusan Arsitektur

### Agent singleton live

Tabel `agents` tetap memiliki tepat satu row per institution. Database tetap
menjadi penjaga invariant tersebut.

Konfigurasi Agent berikut berlaku langsung setelah disimpan:

- nama;
- deskripsi;
- instruksi;
- fallback; dan
- skenario pengujian.

Penyimpanan tetap memakai optimistic locking. Istilah `lock_version` berarti
versi konkurensi, bukan versi draft.

Entry point `/workspace/{slug}/agent` menyelesaikan Agent singleton di server dan
melakukan server redirect ke route detail. Kegagalan resolusi ditampilkan sebagai
error state yang dapat dicoba ulang. Halaman tidak boleh merender komponen kosong
sambil menunggu Server Action sisi-klien.

### Skill sebagai unit publikasi

Setiap Skill memiliki:

- `publication_status` bernilai `published` atau `unpublished`;
- `archived_at` nullable;
- pointer ke package dan revisi aktif;
- immutable package revisions.

Aturan lifecycle:

- Skill baru dimulai sebagai `unpublished`.
- Skill `published` tersedia langsung bagi runtime.
- Skill `unpublished` tetap dapat diedit tetapi tidak tersedia bagi runtime.
- Menyimpan Skill `published` membuat revisi immutable baru dan langsung
  mengaktifkannya.
- Duplikasi menghasilkan Skill baru berstatus `unpublished`.
- Arsip mengisi `archived_at` dan secara atomik mengubah status menjadi
  `unpublished`.
- Pulihkan menghapus `archived_at`; Skill tetap `unpublished`.
- Hard delete diizinkan untuk semua kondisi, termasuk Skill `published`, dan
  langsung menghapusnya dari runtime.
- Hard delete bersifat permanen dan menghapus histori paket Skill tersebut.

`archived_at` tidak menjadi status publikasi ketiga. Pemisahan ini menjaga
filter publikasi tetap sederhana dan membuat arsip dapat dipulihkan tanpa
ambigu mengenai ketersediaan runtime.

### Revisi immutable

Isi Skill tetap disimpan sebagai package revision immutable. Penyimpanan membuat
revisi baru dan memperbarui pointer aktif dalam satu transaksi database.

Immutable berarti revisi tidak dapat diedit in-place. Hard delete merupakan
pengecualian lifecycle yang secara eksplisit menghapus Skill beserta seluruh
historinya.

Histori revisi tidak membutuhkan halaman Versi tingkat Agent. Jika histori perlu
ditampilkan, konteksnya berada pada Skill, bukan Agent.

## Struktur UI

### Halaman Agent

Halaman Agent hanya memiliki tiga bagian:

1. **Identitas** — konfigurasi live Agent.
2. **Skills** — koleksi dan lifecycle Skill.
3. **Skenario** — pengujian Agent live.

Bagian "Knowledge dan tools" dihapus. Navigasi **Versi** tingkat Agent dan aksi
publish/rollback Agent juga dihapus dari workflow aktif.

### Koleksi Skill

Koleksi Skill menyediakan:

- pencarian;
- filter `published`, `unpublished`, dan `archived`;
- tombol **Buat Skill**;
- buka/edit;
- publish/unpublish;
- duplikasi;
- arsip/pulihkan; dan
- hard delete.

Hard delete menggunakan dialog konfirmasi yang menyatakan bahwa:

- tindakan permanen;
- histori paket akan hilang; dan
- jika Skill sedang published, perubahan runtime terjadi langsung.

UI tidak mewajibkan unpublish sebelum hard delete.

### Editor Skill tunggal

Editor Skill adalah satu-satunya jalur masuk Skill Studio. Editor yang sama
digunakan untuk:

- membuat Skill baru;
- mengedit Skill existing;
- AI co-authoring;
- impor;
- validasi;
- pengelolaan file paket; dan
- penyimpanan.

Create dan edit berbeda hanya pada ada atau tidaknya identitas/revisi tersimpan.
Keduanya memakai layout, komponen, state, dan aksi yang sama.

Editor mempertahankan kemampuan file tree, editor teks, metadata dari frontmatter,
validasi, serta preview perubahan. `SKILL.md` tetap menjadi entrypoint wajib dan
tidak dapat dihapus dari paket kerja.

### AI co-authoring

AI co-authoring merupakan panel di dalam Editor Skill, bukan mode, route, atau
wizard terpisah.

AI menerima konteks file kerja yang diizinkan dan menghasilkan proposal operasi:

- membuat file;
- memperbarui file; atau
- menghapus file selain `SKILL.md`.

Proposal selalu ditampilkan sebagai diff. Pengguna dapat menerima atau menolak
setiap perubahan. File kerja tidak berubah sebelum proposal diterima, dan
database tidak berubah sebelum pengguna menekan Simpan.

Jika layanan AI tidak tersedia, editor manual, impor, validasi, dan penyimpanan
tetap berfungsi.

### Panel referensi MCP

Editor menampilkan panel **Referensi MCP** yang berisi:

- nama koneksi;
- status kesehatan koneksi;
- nama tool aktif;
- deskripsi tool; dan
- input schema tool.

Panel bersifat read-only. Tidak ada checkbox, selector, atau aksi pemetaan.
Konfigurasi koneksi, credential, discovery, aktivasi tool, dan test call tetap
berada pada halaman **Integrasi MCP**.

Kegagalan memuat referensi MCP tidak memblokir edit atau save. Panel menampilkan
status gagal dan aksi coba lagi. Pada desktop panel dapat diciutkan; pada mobile
panel dibuka sebagai drawer.

### Knowledge

Knowledge tidak ditampilkan dalam halaman Agent atau Editor Skill. Knowledge
merupakan mesin retrieval, bukan bagian dari authoring Skill.

Pengelolaan sumber tetap berada pada halaman **Knowledge**. Runtime menggunakan
seluruh sumber dalam institution yang:

- aktif;
- berstatus siap; dan
- memiliki revision aktif yang valid.

Tidak ada pilihan atau pemetaan sumber pada Agent maupun Skill.

## Kontrak Impor dan Ekspor

### `.skill`

`.skill` adalah file teks tunggal dengan format yang sama seperti Markdown Skill.
Isinya dinormalisasi sebagai `SKILL.md`. `.skill` bukan arsip.

### `.md`

`.md` adalah file teks tunggal. Nama file asal tidak menentukan entrypoint;
isinya dinormalisasi sebagai `SKILL.md`.

### `.zip`

`.zip` adalah satu-satunya format arsip multi-file. Arsip harus:

- memiliki tepat satu `SKILL.md` setelah normalisasi root wrapper;
- tidak mengandung path traversal, absolute path, drive prefix, symlink, atau
  entry non-regular;
- memenuhi batas ukuran, jumlah file, kedalaman path, dan ukuran hasil ekstraksi;
- memakai tipe file yang diizinkan; dan
- menghasilkan checksum paket yang valid.

### Perilaku penerapan impor

- Impor `.skill` atau `.md` mengganti isi `SKILL.md` dan mempertahankan file
  pendamping yang sudah ada.
- Impor `.zip` mengganti seluruh paket kerja.
- Semua impor menampilkan preview dan hasil validasi sebelum diterapkan.
- Penerapan impor hanya mengubah state lokal editor.
- Database dan Storage baru berubah setelah Simpan berhasil.

### Ekspor

- Ekspor teks tunggal menggunakan `.skill` dan hanya berisi `SKILL.md`.
- Ekspor seluruh paket multi-file menggunakan `.zip`.

Dengan kontrak ini, ekstensi `.skill` tidak boleh lagi digunakan untuk payload
ZIP.

## Data Model dan Migrasi

### Perubahan Skill

Skema menambahkan atau menormalkan:

- `skills.publication_status`;
- `skills.archived_at`;
- constraint status tertutup;
- index untuk query institution, status publikasi, dan arsip; serta
- fungsi/RPC lifecycle yang tenant-scoped dan atomic.

Backfill memetakan Skill existing yang aktif menjadi `published` dan Skill tidak
aktif menjadi `unpublished`. Semua row existing dimulai dengan
`archived_at = null`.

Pointer package/revision yang sudah ada tetap digunakan. Penyimpanan revisi,
perubahan pointer aktif, status runtime, dan audit harus konsisten secara
transaksional.

### Pemisahan penyimpanan Agent dan Skill

Penyimpanan Agent tidak lagi mengirim seluruh koleksi Skill sebagai satu draft.
Service Agent hanya mengubah konfigurasi live Agent dan skenario yang berada
dalam cakupannya. CRUD Skill dimiliki oleh service Skill.

Hal ini mencegah save identitas Agent menimpa perubahan Skill dan mencegah
Skill Studio bergantung pada lifecycle draft Agent.

### Penghapusan mapping

`agent_knowledge_scopes` dipensiunkan dari aplikasi dan runtime. Migration
menghapus fungsi, policy, dan dependency aktifnya sebelum tabel dihapus.

`skill_mcp_tools` dan fungsi mapping yang sudah dihapus tidak diperkenalkan
kembali.

Snapshot, schema, publication check, sandbox, dan runtime contract dibersihkan
dari field mapping Knowledge/MCP. Data mapping lama tidak boleh memengaruhi
runtime setelah cutover.

### Histori Agent lama

Tabel histori/version Agent lama tidak dibaca atau ditulis oleh runtime baru.
Data existing dipertahankan read-only pada perubahan ini agar cutover tidak
menghapus histori secara tidak sengaja. Penghapusan fisik data legacy memerlukan
desain dan persetujuan terpisah.

## Alur Data Runtime

Untuk setiap turn, runtime:

1. menyelesaikan institution dan Agent singleton live;
2. memuat seluruh Skill `published` dengan `archived_at is null`;
3. memuat revisi aktif setiap Skill;
4. memuat seluruh Knowledge institution yang aktif dan siap;
5. memuat seluruh tool MCP aktif dari koneksi institution yang aktif;
6. memilih Skill berdasarkan instruksi dan input pengguna;
7. menjalankan retrieval sebagai mesin pencarian workspace; dan
8. menawarkan tool MCP sesuai policy keamanan dan konfirmasi mutasi yang sudah
   ada.

Tidak ada lookup mapping resource ke Skill. `SKILL.md` mengarahkan kapan
Knowledge dan tool digunakan, tetapi tidak memberikan izin baru. Policy MCP,
schema validation, tenant isolation, credential encryption, dan mutation
confirmation tetap menjadi batas otoritatif.

## Alur CRUD Skill

### Create

1. Editor membuka state lokal baru.
2. Pengguna menulis, menggunakan AI co-author, atau mengimpor file.
3. Editor memvalidasi paket.
4. Simpan membuat Skill `unpublished`, package, revisi pertama, file, dan audit
   secara atomik sejauh berada di database.

### Read

Koleksi membaca metadata Skill berdasarkan institution dan filter lifecycle.
Editor membaca revisi aktif dan memverifikasi checksum file sebelum menampilkan
konten.

### Update

Simpan membuat revisi immutable, memperbarui pointer aktif dengan optimistic
locking, dan mencatat audit. Skill `published` langsung memakai revisi baru.

### Duplicate

Duplikasi menyalin package aktif ke Skill baru dalam institution dan Agent yang
sama. Nama dibuat unik, status awal `unpublished`, dan operasi dicatat dalam
audit.

### Archive dan restore

Arsip mengubah Skill menjadi unavailable dan mengisi `archived_at`. Restore
menghapus `archived_at` tetapi tidak memublikasikan Skill otomatis.

### Hard delete

Hard delete:

1. menghapus row Skill dan relasi database dalam transaksi;
2. mencatat audit minimum yang tidak mengandung isi paket;
3. menghapus objek Storage dengan daftar key yang telah diselesaikan secara
   tenant-scoped; dan
4. membuat cleanup job bila penghapusan objek gagal.

UI tidak boleh menyatakan seluruh operasi berhasil jika database terhapus tetapi
cleanup Storage masih tertunda.

## Error Handling

### Halaman Agent

- Resolusi singleton dilakukan di server.
- Zero atau multiple Agent menghasilkan domain error yang dapat ditindaklanjuti.
- Error boundary menampilkan muat ulang dan jalur kembali ke workspace.
- Tidak ada halaman kosong atau promise rejection yang tidak ditangani.

### Editor

Perubahan lokal dipertahankan ketika terjadi:

- validation failure;
- optimistic-lock conflict;
- database failure;
- Storage failure;
- audit failure; atau
- AI failure.

Konflik menyediakan reload state server dan penerapan ulang perubahan lokal.

### Audit

Metadata audit dikirim sebagai object JSON yang sesuai constraint skema, bukan
string JSON berlapis. Jalur save, publish, unpublish, archive, restore,
duplicate, import commit, dan hard delete memiliki test constraint audit.

Kegagalan audit pada operasi yang wajib atomic membatalkan transaksi. UI tidak
boleh menerima status sukses palsu.

### MCP dan Knowledge

- Kegagalan panel referensi MCP tidak memblokir authoring.
- Tool dari koneksi tidak sehat tetap dapat dijelaskan sebagai unavailable pada
  runtime; mutasi tidak diulang otomatis.
- Kegagalan retrieval Knowledge tidak mengubah status Skill dan menghasilkan
  respons runtime yang menyatakan evidence tidak tersedia.

## Perubahan Supabase melalui CLI

Seluruh perubahan Supabase wajib menggunakan Supabase CLI dan migration file
yang masuk version control. Tidak ada perubahan skema ad hoc melalui Dashboard.

Workflow implementation:

1. konfirmasi project development yang aman dan project reference;
2. buat migration bernama melalui Supabase CLI;
3. terapkan migration pada environment development yang dikonfirmasi;
4. jalankan lint/diff/status migration melalui CLI;
5. regenerasi tipe database dari skema hasil migration;
6. jalankan integration test dan advisor keamanan/performa; dan
7. dokumentasikan hasil tanpa mencetak credential atau connection string.

Perubahan destruktif tidak diterapkan ke production sebagai bagian dari
implementasi lokal. Push ke target remote memerlukan target development yang
telah dikonfirmasi sesuai runbook repository.

## Strategi Cutover

1. Tambahkan lifecycle Skill dan backfill status existing.
2. Tambahkan service/RPC CRUD Skill baru dan test atomicity.
3. Ubah runtime agar membaca Agent live, Skill published, Knowledge workspace,
   dan MCP workspace tanpa mapping.
4. Ubah Editor Skill, impor/ekspor, AI co-authoring, dan panel MCP.
5. Ubah halaman Agent dan hapus UI Knowledge/tools serta Versi Agent.
6. Hentikan penulisan snapshot/mapping lama.
7. Hapus dependency fungsi dan tabel mapping setelah dependency check.
8. Pertahankan histori Agent lama read-only.
9. Jalankan acceptance dan E2E sebelum release.

Cutover runtime dilakukan setelah backfill status selesai agar tidak ada periode
di mana semua Skill hilang dari Agent live.

## Pengujian

### Unit

- invariant singleton Agent;
- state transition published/unpublished/archive/restore;
- hard delete pada Skill published dan unpublished;
- duplicate selalu menghasilkan unpublished;
- pemilihan Skill runtime;
- query seluruh Knowledge siap;
- query seluruh MCP aktif;
- parsing `.skill` dan `.md` sebagai teks;
- parsing `.zip` sebagai arsip;
- validasi archive security;
- format metadata audit.

### Komponen

- halaman Agent hanya menampilkan Identitas, Skills, dan Skenario;
- koleksi Skill dan filter lifecycle;
- create dan edit memakai editor yang sama;
- AI co-author tersedia di editor dan memakai diff approval;
- impor `.skill`, `.md`, dan `.zip`;
- preview sebelum penerapan impor;
- panel MCP read-only;
- editor tetap berfungsi saat AI atau panel MCP gagal;
- dialog archive, restore, dan hard delete.

### Integrasi

- backfill status migration;
- atomic revision save dan pointer update;
- save Skill published langsung terlihat oleh runtime;
- archive mengeluarkan Skill dari runtime;
- restore tetap unpublished;
- hard delete menghapus relasi dan menjadwalkan cleanup Storage bila perlu;
- tenant isolation untuk seluruh operasi;
- audit constraint untuk setiap mutasi;
- runtime tidak membaca mapping Knowledge/MCP;
- histori Agent lama tidak berubah.

### End-to-end

1. Buka entry point Agent tanpa layar kosong.
2. Buat Skill melalui editor kosong.
3. Gunakan AI co-author dalam editor yang sama.
4. Impor `.skill` teks.
5. Impor `.md` teks.
6. Impor `.zip` multi-file.
7. Publish Skill dan buktikan runtime menggunakannya.
8. Edit Skill published dan buktikan revisi baru langsung aktif.
9. Unpublish, archive, restore, duplicate, dan hard delete.
10. Buktikan Knowledge siap dan MCP aktif tersedia tanpa mapping.
11. Simpan Skill tanpa pelanggaran `audit_events_metadata_check`.
12. Verifikasi layout desktop dan mobile serta akses keyboard.

## Kriteria Penerimaan

- Setiap workspace memiliki tepat satu Agent yang selalu aktif.
- Entry point Agent tidak pernah berhenti pada halaman kosong.
- Agent tidak memiliki workflow draft/publish/rollback.
- Status published/unpublished hanya dimiliki Skill.
- Semua aksi CRUD dan lifecycle Skill bekerja dari UI.
- Create dan edit memakai satu Editor Skill.
- AI co-authoring tersedia di editor yang sama.
- `.skill` dan `.md` diperlakukan sebagai teks `SKILL.md`.
- `.zip` menjadi satu-satunya format arsip.
- Knowledge tidak muncul dalam authoring dan otomatis tersedia sebagai retrieval.
- MCP muncul sebagai referensi read-only dan otomatis tersedia tanpa mapping.
- Menyimpan Skill published langsung mengaktifkan revisi baru.
- Hard delete Skill published diizinkan dan langsung memengaruhi runtime.
- Arsip dapat dipulihkan sebagai unpublished.
- Tidak ada mutasi Skill yang gagal karena metadata audit salah format.
- Perubahan skema dibuat dan diverifikasi melalui Supabase CLI pada target
  development yang dikonfirmasi.
