# File Tab Multi-File Upload Design

**Tanggal:** 2026-08-06  
**Status:** Disetujui

## Tujuan

Menggabungkan kemampuan unggah banyak file ke tab **File** pada form
**Tambahkan sumber**, sehingga pengguna tidak perlu memilih antara alur File
dan Batch. Tab Batch dan komponen UI khusus Batch dihapus, sementara batch
tetap digunakan sebagai mekanisme internal untuk mengelompokkan pemrosesan
beberapa file.

## Ruang Lingkup

Termasuk:

- input File menerima satu atau beberapa file sekaligus;
- tab **Batch** dihapus;
- validasi format, ukuran per file, jumlah file, dan total ukuran tetap
  berlaku;
- satu file memakai judul yang diisi pengguna;
- beberapa file memakai nama file sebagai judul masing-masing sumber;
- hasil unggah beberapa file menampilkan jumlah berhasil/gagal dan kesalahan
  per file;
- kontrak komponen dan server action disederhanakan menjadi satu callback;
- test komponen diperbarui untuk perilaku baru.

Tidak termasuk:

- penghapusan tabel `knowledge_upload_batches`, RPC batch, halaman detail
  batch, atau pipeline parsing;
- perubahan batas 20 file, 20 MiB per file, atau 100 MiB per upload;
- perubahan format file yang diterima;
- perubahan pada alur sumber Teks atau Web Scraping.

## Desain UI

`AddSourceForm` menjadi pemilik seluruh alur unggah file. Tab yang ditampilkan
hanya **File** dan **Teks**. Input File menggunakan `multiple` dan menerima
`KNOWLEDGE_UPLOAD_ACCEPT`. Helper text menjelaskan batas upload serta bahwa
judul beberapa sumber akan mengikuti nama file.

Kolom **Judul sumber** tetap ditampilkan. Untuk satu file, nilainya diteruskan
ke sumber. Untuk beberapa file, nilainya tidak digunakan; setiap file diberi
judul dari nama file tanpa ekstensi, mengikuti perilaku multi-file yang sudah
ada di backend.

Tombol tetap bernama **Tambahkan sumber**. Setelah callback mengembalikan
`KnowledgeBatchResult`, form menampilkan jumlah file berhasil, jumlah file
gagal bila ada, detail error per file, dan tombol **Unggah lagi**. Alur satu
file mempertahankan submit normal yang sudah ada.

## Kontrak dan Data Flow

Varian file pada `AddSourceInput` berubah dari satu `file` menjadi `files`:

```ts
type AddSourceInput =
  | { kind: "file"; title: string; files: File[] }
  | { kind: "text"; title: string; text: string };
```

`AddSourceSurface` hanya meneruskan `onSubmit`; prop `onBatchSubmit`
dihapus. Server action `addSourceAction` memilih operasi berdasarkan jumlah
file:

```text
files.length === 1 → createFileSource(title, files[0])
files.length > 1    → createFileBatch(files)
```

`createFileBatch` tetap membuat `knowledge_upload_batches` dan satu source
independen per file. Ia tetap menjadi detail implementasi server, bukan mode
yang harus dipilih pengguna.

## Validasi dan Error Handling

Client menggunakan validasi batch yang sudah ada untuk daftar file, termasuk
batas jumlah, total byte, format, MIME, dan ukuran per file. Tidak ada request
dikirim jika daftar kosong atau melanggar batas keseluruhan. Error per file
ditampilkan dengan nama file agar pengguna dapat memperbaiki pilihan.

Server tetap menjadi otoritas terakhir dan mempertahankan validasi serta
toleransi kegagalan per file dari `createFileBatch`. Jika sebagian upload
berhasil, hasil yang sudah ada ditampilkan dan file gagal tetap dilaporkan.

Kegagalan action yang tidak terklasifikasi ditampilkan sebagai pesan umum
`Sumber tidak dapat ditambahkan.` pada form.

## Perubahan File

- `systems/platform/web/components/knowledge/add-source-form.tsx`: satukan
  uploader file multi-file, validasi, dan hasil upload.
- `systems/platform/web/components/knowledge/add-source-surface.tsx`: hapus
  `onBatchSubmit` dan teruskan callback tunggal.
- `systems/platform/web/app/(management)/platform/knowledge/actions.ts`:
  route payload file tunggal atau multi-file.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`:
  route payload file tunggal atau multi-file.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx`:
  berhenti meneruskan callback batch terpisah.
- `systems/platform/web/tests/components/add-source-form.test.tsx`: ganti
  ekspektasi tab Batch dan tambah coverage multi-file.
- `systems/platform/web/tests/components/upload-batch.test.tsx`: hapus karena
  komponen UI `UploadBatch` tidak lagi digunakan.
- `systems/platform/web/components/knowledge/upload-batch.tsx`: hapus karena
  logika UI-nya dipindahkan ke `AddSourceForm`.

## Pengujian

Test komponen harus membuktikan:

1. tab Batch tidak ada;
2. input File memiliki atribut `multiple` dan daftar format yang sama;
3. dua file valid dikirim dalam satu payload `files`;
4. judul tetap dikirim untuk payload satu file;
5. batas jumlah/ukuran dan file invalid menampilkan error tanpa memanggil
   callback;
6. hasil multi-file menampilkan jumlah sukses, gagal, dan detail error.

Verifikasi akhir menjalankan test komponen Knowledge yang relevan, typecheck
workspace Platform, dan lint pada file yang diubah. Kegagalan baseline yang
tidak berkaitan dicatat terpisah dan tidak dianggap regresi fitur ini.
