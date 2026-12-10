# Desain Database

Seluruh tabel domain PPID berada di PostgreSQL mandiri, di schema `ppid`.
Akses aplikasi melewati API NestJS dengan TypeORM; tidak ada Data API, role
Supabase, atau koneksi browser langsung. Migrasi dikelola TypeORM dengan
`synchronize: false` dan tabel `ppid_migrations` di schema `public`.

## Tabel

| Tabel                          | Fungsi                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `ppid.users`                   | Akun admin dan hash password                                                                         |
| `ppid.permohonan_informasi`    | Identitas pemohon, rincian, tiket, status, keputusan, dan audit                                      |
| `ppid.berkas_dokumen`          | Metadata KTP, ToR, dan satu hasil per permohonan                                                     |
| `ppid.keberatan_informasi`     | Identitas pengaju, referensi permohonan, jenis/alasan/kasus posisi, pernyataan, tanggapan, dan audit |
| `ppid.berkas_keberatan`        | Metadata dua slot lampiran privat opsional per keberatan                                             |
| `ppid.integration_idempotency` | Ledger idempotensi operasi integrasi                                                                 |

## Relasi dan batasan

- `permohonan_informasi.processed_by_user_id -> users.id` memakai `SET NULL`;
- `berkas_dokumen.permohonan_id -> permohonan_informasi.id` memakai `CASCADE`;
- kombinasi `(permohonan_id, jenis_berkas)` pada `berkas_dokumen` unik;
- `keberatan_informasi.permohonan_id -> permohonan_informasi.id` memakai
  `RESTRICT` dan unik, sehingga satu permohonan hanya memiliki satu keberatan;
- `keberatan_informasi.processed_by_user_id -> users.id` memakai `SET NULL`;
- `berkas_keberatan.keberatan_id -> keberatan_informasi.id` memakai `CASCADE`;
- kombinasi `(keberatan_id, jenis_berkas)` pada `berkas_keberatan` unik;
- status permohonan dibatasi ke `pending | approved | rejected`;
- status keberatan dibatasi ke `pending | responded`;
- `pernyataan_disetujui` pada keberatan harus bernilai benar;
- `jenis_keberatan` divalidasi backend terhadap tujuh pilihan UU KIP Pasal 35;
- `(operation, idempotency_key)` pada ledger integrasi unik.

Index komposit mengikuti pola daftar aplikasi: `(status, created_at, id)` untuk
antrian/riwayat dan `(created_at, id)` untuk urutan stabil. Arsip selesai
memakai `processed_at` dan hanya memilih status terminal.

## Dokumen privat

- file permohonan tersimpan di `UPLOAD_DIR/applications/<id>/`;
- file pendukung keberatan tersimpan di `UPLOAD_DIR/objections/<id>/`;
- `storage_path` selalu relatif terhadap `UPLOAD_DIR`;
- KTP/ToR dan pendukung keberatan hanya dapat diunduh admin;
- hasil permohonan hanya dapat diunduh setelah tiket + NIK diverifikasi;
- tidak ada direktori upload yang disajikan sebagai static files.

## Proyeksi arsip transparansi

`GET /api/public/data-permohonan` tidak membuka tabel langsung. API memilih
hanya permohonan `approved` atau `rejected` yang memiliki `processed_at`, lalu
membentuk respons berisi:

- `id`, `ticket_number`, dan `rincian_informasi`;
- `status`, `created_at`, dan `processed_at`.

Respons arsip tidak memiliki nama, NIK, alamat, telepon, email, pekerjaan,
tujuan, metode penerimaan, `admin_response`, `rejection_reason`, metadata file,
maupun URL download. Teks bebas keputusan tidak dipublikasikan karena dapat
memuat data pribadi. Filter yang tersedia adalah pencarian nomor tiket/rincian,
keputusan, tahun pemrosesan, dan pagination.

## Migrasi dan bootstrap

Migrasi awal membuat schema `ppid` beserta seluruh tabel dan index. Migrasi
dijalankan oleh `systems/ppid/api/dist/database/run-migrations.js` sebelum API
start. Bootstrap admin berjalan idempoten dan hanya membuat akun pertama saat
tabel `ppid.users` masih kosong.
