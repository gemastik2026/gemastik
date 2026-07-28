# Knowledge Inline Editing and Immutable Source Lifecycle

**Tanggal:** 2026-07-31
**Status:** Disetujui untuk ditinjau sebelum implementation plan

## Ringkasan

Halaman detail Knowledge akan menjadi workspace terintegrasi untuk membaca dan
mengedit hasil Knowledge. Admin instansi dapat mengubah judul dan Markdown hasil
yang sudah ada untuk semua tipe sumber (`file`, `text`, dan `web`). Sumber
aslinya immutable: mengunggah dokumen baru selalu membuat Knowledge item baru,
dan item lama tidak dapat diganti file-nya, di-parse ulang, di-reset ke parser,
atau diindeks ulang melalui tombol terpisah.

Penyimpanan dilakukan secara eksplisit melalui **Simpan & indeks ulang**.
Setiap penyimpanan membuat snapshot revisi immutable. Judul dan konten yang
terlihat di halaman berubah segera. Revisi terbaru menjadi satu-satunya revisi
yang berhak diaktifkan (“latest wins”), sementara Gov-Agent tetap memakai
revisi RAG lama yang valid sampai indexing terbaru selesai. Editor tetap dapat
digunakan ketika indexing berjalan; penyimpanan berikutnya membuat revisi yang
lebih baru dan membatalkan hak aktivasi pekerjaan sebelumnya.

## Konteks dan masalah

Halaman detail saat ini hanya menampilkan metadata dan secara eksplisit
menyembunyikan isi sumber. Editor yang ada berada di route review parser dan
hanya berlaku untuk draft dengan status review tertentu. Detail sumber juga
menawarkan `Indeks ulang` dan `Ganti file`, sehingga lifecycle saat ini
memungkinkan pemrosesan ulang sumber asli.

Kebutuhan baru:

1. Hasil Knowledge yang sudah tersedia harus dapat dibaca langsung pada detail
   sumber.
2. Judul dan hasil Markdown harus dapat diedit dalam satu halaman.
3. Upload sumber baru harus tetap membuat item baru.
4. Perubahan harus disimpan eksplisit dan memicu indexing.
5. Beberapa penyimpanan berurutan tidak boleh membuat revisi lama mengambil
   alih indeks terbaru.
6. Perubahan pada halaman admin tidak boleh membuat masa kosong pada indeks
   yang sedang dipakai Gov-Agent.

## Tujuan

- Menyediakan editor terintegrasi (judul, Markdown, pratinjau, metadata) pada
  route detail Knowledge.
- Menyediakan konten editor untuk `file`, `text`, dan `web` melalui satu
  representasi Markdown.
- Mempertahankan sumber asli dan hasil revisi sebagai artefak immutable.
- Menjamin aturan latest-wins dengan cutover RAG atomik.
- Memungkinkan pengguna menyimpan lagi ketika pekerjaan indexing sebelumnya
  masih berjalan.
- Menyediakan retry melalui aksi simpan yang sama ketika indexing gagal, tanpa
  tombol indeks ulang terpisah.
- Mem-backfill item lama tanpa mengunduh ulang atau mem-parse ulang sumber asli.
- Mempertahankan isolasi tenant, audit, dan validasi ukuran/format yang ada.

## Di luar cakupan

- Mengubah file asli, URL, atau konfigurasi Web Scraping dari halaman detail.
- Menjalankan fetch URL atau parser ulang untuk item yang sudah ada.
- Menambah editor rich-text selain Markdown.
- Mengubah retrieval, ranking, scope agent, atau format citation Gov-Agent.
- Mengubah lifecycle konfigurasi dan run Web Scraping.
- Membuat UI riwayat revisi lengkap; data revisi tetap disimpan untuk audit dan
  kebutuhan cutover, tetapi halaman pertama hanya menampilkan revisi terbaru.

## Keputusan produk yang disetujui

### Layout

Gunakan layout **editor terintegrasi**:

- Header berisi judul, tipe sumber, status, dan waktu perubahan.
- Input judul berada di atas area konten.
- Area utama memiliki tab `Editor Markdown` dan `Pratinjau`.
- Panel metadata berada di sisi kanan pada desktop dan di bawah editor pada
  layar kecil.
- Aksi utama adalah `Batalkan perubahan` dan `Simpan & indeks ulang`.
- Aksi destruktif `Hapus item` dipisahkan dari aksi simpan.

### Editability

Yang editable hanya:

- judul sumber; dan
- Markdown hasil Knowledge.

URL, tipe, MIME type, ukuran, status, tanggal, dan identitas revisi adalah
read-only. File asli tetap dapat dipertahankan sebagai artefak referensi, tetapi
tidak ada aksi penggantian file pada halaman ini.

### Lifecycle sumber

- Upload file/teks/URL/web baru membuat item baru melalui alur ingestion yang
  sudah ada.
- Item lama tidak memiliki `Ganti file`, `Parsing ulang`, `Reset ke hasil
  parser`, atau `Indeks ulang`.
- Penghapusan item tetap tersedia dan membatalkan hak aktivasi pekerjaan yang
  belum selesai.

### Save dan concurrency

- Tidak ada autosave.
- Tombol save memvalidasi judul (2–200 karakter), Markdown non-kosong, dan
  maksimum 20 MiB setelah normalisasi newline.
- Editor tidak dikunci selama indexing. Hanya permintaan save yang sedang
  dikirim yang boleh menampilkan state pending pada tombolnya.
- Jika pengguna mengetik ketika save berjalan, respons server tidak boleh
  menimpa nilai lokal yang lebih baru.
- Save berikutnya membuat revisi baru dan selalu mengalahkan revisi sebelumnya.
- Jika indeks gagal, tombol save tetap dapat ditekan walaupun isi tidak berubah
  untuk membuat retry revision.

## Arsitektur revisi

### Pointer revisi

`knowledge_sources.active_revision_id` tetap berarti revisi yang sedang
melayani Gov-Agent. Tambahkan pointer terpisah:

- `latest_revision_id`: revisi terbaru yang dipilih admin dan ditampilkan pada
  halaman.
- `edit_version`: counter optimistic-concurrency pada sumber.

Dengan dua pointer ini, konten admin dapat berubah segera tanpa memindahkan
revisi RAG sebelum indexing selesai.

### Payload revisi

Perluas `knowledge_source_revisions` dengan data snapshot berikut:

- `title_snapshot`: judul yang dikirim ke revisi tersebut.
- `content_storage_bucket`: bucket snapshot, default `knowledge-files`.
- `content_storage_path`: path Markdown immutable.
- `content_checksum`: checksum SHA-256 Markdown.
- `superseded_at`: waktu ketika revisi kehilangan hak aktivasi.

Kolom payload ditambahkan nullable agar schema migration tidak merusak data
lama. Setelah backfill, RPC ingestion dan edit menolak pembuatan revisi baru
tanpa payload lengkap. Revisi parser lama yang memiliki
`knowledge_parse_drafts.final_markdown_path` akan dipetakan ke kolom ini.

Tambahkan nilai `superseded` pada `job_status` dan `processing_status`, serta
kolom `superseded_at` pada job dan revisi. Fungsi claim mengecualikan job
superseded. Worker yang sudah memegang lease akan kehilangan lease pada renewal,
membatalkan request melalui `AbortSignal`, membersihkan mapping non-serving,
dan menutup job tanpa mengubah status source menjadi gagal. Status sumber tetap
mencerminkan revisi terbaru (`indexing`, `ready`, atau `index_failed`), bukan
status revisi lama.

### Transaksi save

Server action baru menerima:

```text
institutionSlug
sourceId
expectedEditVersion
title
markdown
```

Service melakukan langkah berikut:

1. Memastikan actor adalah `institution_admin` aktif pada institution yang
   benar.
2. Menormalisasi newline, memvalidasi judul/Markdown, dan menghitung checksum.
3. Membuat UUID revisi di service, lalu mengunggah objek Markdown ke path
   immutable yang mengandung `institution_id`, `source_id`, revision UUID, dan
   checksum. UUID yang sama dikirim ke RPC.
4. Memanggil RPC transaksional yang mengunci `knowledge_sources`.
5. Memeriksa `expectedEditVersion`; mismatch menghasilkan konflik tanpa
   mengubah nilai database.
6. Membuat `knowledge_source_revisions` baru dan snapshot payload.
7. Memindahkan `latest_revision_id`, menaikkan `edit_version`, dan memperbarui
   `knowledge_sources.title` serta status menjadi `indexing`.
8. Menandai pekerjaan revisi sebelumnya sebagai `superseded`/tidak eligible
   untuk claim dan activation.
9. Membuat `knowledge_jobs` untuk indexing revisi baru.
10. Mencatat audit event berisi actor, source, revision, checksum, dan hasil,
    tanpa isi Markdown.

Jika RPC gagal setelah upload, service menghapus objek yang baru diunggah.
Jika penghapusan objek gagal, error dicatat secara redacted dan objek tetap
tidak direferensikan oleh database. Snapshot revisi yang berhasil dibuat tidak
dihapus ketika superseded; snapshot tersebut dipertahankan sesuai kebijakan
retensi audit.

### Worker dan latest-wins guard

Worker indexing harus membaca snapshot dari
`content_storage_bucket/content_storage_path` lebih dulu. Fallback ke sumber
asli hanya berlaku untuk job ingestion legacy yang belum memiliki snapshot;
jalur save/edit tidak boleh memakai file asli atau fetch URL.

Worker melakukan pemeriksaan pointer terbaru:

- sebelum memulai pemrosesan mahal;
- setelah dokumen selesai di LightRAG; dan
- tepat sebelum memanggil activation RPC.

Activation RPC mengunci sumber dan hanya boleh mengubah
`active_revision_id` apabila `target_revision_id = latest_revision_id`,
revisi tidak superseded, job masih valid, dan semua mapping target sudah
`processed`. Jika guard gagal, mapping hasil pekerjaan lama dibersihkan/tidak
disajikan dan job diselesaikan sebagai superseded. Revisi terbaru kemudian
dapat diproses tanpa mengganggu revisi aktif lama.

Cutover yang berhasil:

1. menandai mapping target sebagai serving;
2. menandai revisi target `ready`;
3. memindahkan `active_revision_id`;
4. menandai revisi serving sebelumnya tidak aktif; dan
5. menyelesaikan job dengan progress 100.

Urutan tersebut tetap atomik sehingga Gov-Agent selalu melihat revisi lama atau
revisi baru yang lengkap.

## Backfill dan kompatibilitas data lama

Backfill dijalankan sebagai migration/release step satu kali, bukan sebagai
reparse:

- **File:** gunakan `final_markdown_path` dari draft parser yang sudah
  disetujui.
- **Teks:** serialisasikan `content_text` menjadi snapshot Markdown di
  `knowledge-files`.
- **Web:** temukan `web_scrape_item_revision` yang dipromosikan dan salin
  `normalized_storage_key` dari bucket `web-scrape-files` ke snapshot
  `knowledge-files`.
- **URL legacy:** gunakan hasil Markdown yang sudah tersimpan; jika hasil
  tersebut tidak ada, perlakukan sebagai item tanpa konten dan jangan fetch URL
  lagi.
- Isi `latest_revision_id` dengan revisi terbaru yang memiliki payload; untuk
  sumber lama tanpa revision, buat snapshot dari hasil yang memang tersimpan,
  bukan dari dokumen asli.

Backfill memverifikasi checksum dan tenant pada setiap copy. Item yang tidak
memiliki hasil Markdown tersimpan menghasilkan derived UI state
`content_unavailable`; ini bukan status database baru. Detail tidak diberi
konten kosong secara diam-diam. Item tersebut tidak memiliki jalur reparse
baru; operator dapat menghapusnya atau membuat item baru dengan upload ulang.

Ingestion baru wajib mengisi payload snapshot sebelum item dapat ditampilkan
sebagai siap diedit. Untuk web promotion, normalized Markdown harus disalin
atau direferensikan secara aman sebelum job indexing dibuat.

## Komponen UI dan kontrak server

### Komponen

- `KnowledgeSourceDetail` menjadi shell server/client yang mengambil detail
  editable.
- `KnowledgeEditor` menangani state judul, Markdown, preview, dirty state,
  optimistic version, dan save response.
- `KnowledgeMetadataPanel` menampilkan metadata read-only.
- `KnowledgeProcessingStatus` menampilkan status indexing terbaru, versi yang
  sedang terlihat, dan versi yang sedang melayani Gov-Agent.
- `KnowledgeDangerZone` menampung konfirmasi penghapusan.

Komponen review parser yang lama dapat tetap dipakai untuk alur upload/review
yang belum dihapus, tetapi route detail tidak lagi mengarahkan pengguna ke
review workspace untuk edit item yang sudah ada. Aksi penggantian file,
reparse, reset, dan manual reindex dihapus dari `SourceDetail` serta action
server yang hanya melayaninya.

### State UI

State minimal:

- `serverTitle`, `serverMarkdown`, `serverEditVersion`;
- `draftTitle`, `draftMarkdown`;
- `saveState`: `idle`, `saving`, `saved`, `error`;
- `latestJobState` dan `latestRevision`;
- `dirty` dihitung terhadap snapshot yang benar-benar dikirim, bukan hanya
  terhadap nilai awal halaman.

Saat save diklik, client menangkap snapshot title/Markdown dan version dalam
closure. Jika pengguna mengedit setelah itu, hasil response hanya memperbarui
`server*`; nilai draft yang lebih baru tetap utuh. Setelah response, dirty
status dihitung ulang.

Status dan pesan yang terlihat:

- `Belum disimpan` untuk perubahan lokal.
- `Menyimpan...` hanya pada aksi request.
- `Mengindeks versi N` setelah transaksi berhasil.
- `Siap` setelah activation terbaru.
- `Gagal indeks — simpan lagi untuk mencoba kembali` jika job gagal.
- `Konten berubah di sesi lain` untuk optimistic-concurrency conflict.

Markdown dipratinjau dengan renderer yang sama seperti review workspace dan
tetap disanitasi. Preview tidak boleh mengeksekusi HTML, script, URL
javascript, atau atribut berbahaya.

Navigasi internal dan penutupan tab ketika `dirty = true` menampilkan
peringatan perubahan belum disimpan. Setelah save berhasil, peringatan hanya
hilang apabila draft lokal masih sama dengan snapshot yang dikirim.

### Action server

Tambahkan action yang mengembalikan:

```text
{
  revisionId: string,
  editVersion: number,
  jobId: string,
  status: "indexing"
}
```

Detail query mengembalikan:

```text
{
  ...metadata,
  title,
  markdown,
  editVersion,
  latestRevisionId,
  activeRevisionId,
  latestJob: { id, status, progress, error }
}
```

Semua query dan mutation memfilter `institution_id` serta `source_id`.

## Error handling dan keamanan

- Validasi tenant dan role dilakukan ulang di action dan service; UI tidak
  dipercaya sebagai boundary keamanan.
- Error Storage, RPC, checksum, dan worker dipetakan ke pesan singkat yang
  aman. Isi Markdown, token, URL signed, dan credential tidak masuk log.
- Konflik version tidak menghapus draft lokal. Pengguna dapat memuat versi
  terbaru, atau memilih overwrite; overwrite mengambil `edit_version` terbaru
  setelah konfirmasi dan mengirim konten lokal sebagai revisi baru.
- Jika indexing baru gagal, `active_revision_id` dan mapping serving lama tidak
  diubah.
- Jika item dihapus saat job berjalan, source menjadi inactive dan activation
  guard menolak job tersebut.
- Signed URL untuk artefak file tetap berumur pendek dan hanya dibuat setelah
  pemeriksaan akses tenant.
- Audit mencatat `knowledge.source.edit_started`,
  `knowledge.source.edit_indexed`, `knowledge.source.edit_failed`, dan
  `knowledge.source.edit_superseded` dengan metadata redacted.
- Markdown yang ditampilkan diproses melalui sanitizer yang sudah ada;
  Markdown mentah tetap berada di private Storage.

## Rencana pengujian

### Unit

- Validasi judul, Markdown non-kosong, newline, ukuran 20 MiB, dan checksum.
- Resolver snapshot untuk file, teks, dan web.
- Perhitungan dirty state ketika pengguna mengedit saat request berjalan.
- Pemetaan error version conflict, storage failure, dan superseded job.

### Database/integration

- RPC menolak actor lintas tenant atau role non-admin.
- `edit_version` mencegah silent overwrite dan revision number berurutan.
- Save memindahkan `latest_revision_id`, tetapi tidak memindahkan
  `active_revision_id` sebelum activation.
- Save N+1 menandai job N superseded.
- Activation job N ditolak ketika latest pointer sudah N+1.
- Activation job terbaru mematikan mapping lama secara atomik.
- Failure job baru mempertahankan serving revision lama.
- Delete membatalkan eligibility semua job dan mempertahankan audit.
- Backfill memverifikasi checksum dan tidak memanggil parser/fetch URL.

### Component/E2E

- Detail menampilkan Markdown dan judul pada initial render.
- Tab editor/preview, label form, keyboard navigation, dan error live region
  bekerja.
- Aksi ganti file, reparse, reset parser, dan manual reindex tidak muncul.
- Editor tetap dapat diketik ketika status indexing.
- Save response tidak menghapus ketikan yang dibuat setelah request dimulai.
- Save ulang dengan konten sama setelah failure membuat retry revision.
- Upload sumber baru menghasilkan item baru dan tidak mengubah item lama.
- Alur file, text, dan web dapat membuka, mengedit, menyimpan, dan melihat
  status indexing.
- Gov-Agent tetap memakai indeks lama sampai cutover, lalu memakai indeks
  terbaru setelah job selesai.

## Kriteria penerimaan

1. Admin dapat membuka item file, teks, dan web dan melihat hasil Markdown yang
   tersimpan.
2. Admin dapat mengubah judul dan Markdown dalam satu halaman.
3. Tombol save eksplisit membuat revisi baru dan memulai indexing.
4. Upload sumber baru tidak pernah mengganti item lama.
5. Tidak ada aksi penggantian file, parsing ulang, reset, atau manual reindex
   pada item lama.
6. Editor tidak dikunci selama indexing dan save berikutnya menjadi latest.
7. Revisi lama tidak dapat mengaktifkan indeks setelah revisi yang lebih baru
   disimpan.
8. Kegagalan indeks baru tidak memutus serving revision lama.
9. Retry dapat dilakukan melalui aksi save yang sama.
10. Isolasi tenant, checksum, sanitasi preview, dan audit tetap terjaga.
11. Item lama yang memiliki snapshot dapat diedit setelah backfill tanpa
    reparse sumber asli.
12. Test unit, integration, component, dan E2E yang tercantum lulus.

## Dampak dan rollout

Implementasi memerlukan perubahan migration, service/action server, query
detail, komponen client, worker claim/activation, dan test suite. Rollout
disarankan dalam urutan:

1. deploy kolom/status dan helper RPC yang backward-compatible;
2. jalankan backfill dan verifikasi checksum/count per tipe sumber;
3. deploy worker yang memahami payload snapshot dan latest-wins guard;
4. deploy halaman editor serta hapus action lama dari UI;
5. jalankan smoke test save, concurrent save, failure, retry, dan delete;
6. aktifkan enforcement bahwa ingestion baru wajib memiliki snapshot.

Selama rollout bertahap, job ingestion legacy tetap boleh memakai fallback
source asli. Jalur edit baru selalu memakai payload snapshot dan tidak pernah
memproses ulang sumber asli.
