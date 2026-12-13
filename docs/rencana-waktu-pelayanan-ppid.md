# Rencana pelacakan waktu respons dan penyelesaian PPID

**Keputusan utama (opsi B)** — Respons pertama tercatat ketika petugas menekan **Mulai Proses** dan server berhasil menyimpan status **Sedang Diproses** yang dapat dilihat pemohon. Membuka detail tiket, membuat tanda terima otomatis, atau membaca tiket lewat AI tidak memulai proses.

Terapkan pada **Permohonan Informasi** dan **Keberatan**. Setiap tiket memiliki waktu mulai sendiri, termasuk keberatan yang terhubung ke permohonan lama. Dashboard admin menampilkan statistik kedua layanan secara terpisah.

## Alur petugas dan pemohon

| Tahap                           | Tindakan petugas                                                    | Yang terlihat oleh pemohon melalui MCP                                    |
| ------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Menunggu (`pending`)            | Buka detail dan periksa pengajuan                                   | Waktu pengajuan dan lama menunggu                                         |
| Sedang Diproses (`in_progress`) | Tekan **Mulai Proses** sekali                                       | “Petugas PPID mulai memproses pengajuan Anda pada {tanggal dan jam} WIB.” |
| Selesai                         | Setujui atau tolak permohonan, atau kirim tanggapan akhir keberatan | Hasil akhir, waktu respons pertama, dan total waktu penyelesaian          |

Pemohon melihat pembaruan status, durasi, dan riwayat tiket **hanya melalui layanan Status PPID di MCP**. Pembaruan tersedia saat pemohon mengecek tiket berikutnya, termasuk setelah tiket selesai. Waktu respons tercatat saat perubahan status berhasil disimpan, terlepas dari kapan pemohon membacanya.

Usulan alur admin mengharuskan **Mulai Proses** sebelum tindakan akhir agar setiap respons baru memiliki catatan yang dapat diverifikasi. Petugas boleh langsung menyelesaikan tiket setelah memulai proses. Petugas yang menyelesaikan boleh berbeda dari petugas pertama.

## Definisi durasi

| Metrik                | Rumus                             | Selama belum ada waktu akhir                            |
| --------------------- | --------------------------------- | ------------------------------------------------------- |
| Waktu respons pertama | `first_responded_at - created_at` | Tampilkan “Menunggu …” pada tiket baru yang masih antre |
| Waktu penyelesaian    | `processed_at - created_at`       | Tampilkan “Berjalan …” selama tiket masih terbuka       |

Contoh pengajuan Senin pukul 08.00 WIB, mulai diproses Senin pukul 10.00, dan selesai Selasa pukul 12.00 menghasilkan **respons 2 jam** dan **penyelesaian 1 hari 4 jam**. Waktu menunggu sudah termasuk dalam penyelesaian.

- Gunakan waktu kalender 24 jam termasuk akhir pekan. Simpan waktu kejadian dari server sebagai `timestamptz`, hitung selisih dalam detik, dan tampilkan tanggal dalam WIB. Bulatkan hanya saat menampilkan hasil. Durasi positif di bawah satu menit ditulis “<1 menit”.
- Hitung durasi berjalan dari waktu server saat data dimuat dan perbarui tampilan setiap menit tanpa menulis ke database. Setelah waktu akhir ada, durasi terkait berhenti berubah.
- Untuk tiket lama yang sudah selesai tanpa catatan respons pertama, tampilkan **Tidak tercatat**. Tetap gunakan waktu penyelesaiannya bila valid. Tiket lama yang masih menunggu dapat dimulai dengan tombol baru. Jangan menebak waktu respons dari `updated_at` atau `processed_at`.

## Dashboard admin

Tambahkan bagian **Kinerja Pelayanan** di `AdminDashboardPage.tsx` setelah ringkasan jumlah tiket. Tampilkan kedua layanan berdampingan pada layar lebar dan bertumpuk pada ponsel. Contoh berikut memakai data ilustrasi.

| Layanan              | Rata-rata respons pertama | Rata-rata penyelesaian  |
| -------------------- | ------------------------- | ----------------------- |
| Permohonan Informasi | 2 jam 15 menit · 42 tiket | 3 hari 4 jam · 38 tiket |
| Keberatan            | 4 jam 10 menit · 6 tiket  | 5 hari · 4 tiket        |

Usulan filter **7, 30, atau 90 hari terakhir**, dengan 30 hari sebagai pilihan awal. Beri keterangan “Berdasarkan tanggal respons pertama atau penyelesaian”. Filter ini hanya berlaku pada bagian kinerja.

- **Respons** menghitung tiket dengan `first_responded_at` dalam periode, termasuk tiket yang masih diproses.
- **Penyelesaian** menghitung tiket dengan `processed_at` dalam periode dan status akhir yang sesuai. Sertakan permohonan disetujui maupun ditolak serta keberatan yang sudah ditanggapi. Tiket yang diajukan sebelum periode tetap masuk jika kejadian terkait terjadi dalam periode.
- Gunakan awal hari WIB pada tanggal pertama hingga waktu laporan dibuat. Untuk 7 hari, ambil hari ini dan 6 tanggal sebelumnya. Gunakan satu waktu acuan untuk semua metrik.
- Hitung rata-rata dari durasi valid per tiket. Tampilkan jumlah sampel masing-masing karena kedua kelompok dapat berbeda. Jika kosong, kembalikan `null` dengan jumlah 0 dan tampilkan **Belum ada data**. Pisahkan kegagalan memuat statistik dari kondisi kosong dan sediakan **Coba lagi**.
- Pada ringkasan antrean saat ini, pisahkan **Menunggu** dan **Sedang Diproses** dengan tautan ke daftar terfilter. Perbarui diagram distribusi, badge, dan sidebar agar jumlah semua status sama dengan total. Jumlah antrean tetap mencakup tiket terbuka dari semua tanggal.

## Urutan implementasi

### 1. Data dan transisi status

- [x] Tambahkan migrasi SQL baru di `systems/ppid/api/src/database/sql/` dan daftarkan di `migrations/migrations.ts`. Pertahankan baseline dan data lama. Perluas `ck_permohonan_status` dan `ck_keberatan_status` untuk menerima `in_progress`.
- [x] Pada kedua tabel dan entitas, tambahkan `first_responded_at` serta `first_responded_by_user_id` yang boleh kosong. Gunakan relasi pengguna seperti `processed_by_user_id`. Pertahankan `processed_at` dan `processed_by_user_id` untuk keputusan akhir.
- [x] Tambahkan aksi admin `POST /api/admin/permohonan/:request_id/start` dan `POST /api/admin/keberatan/:objection_id/start` dengan pelindung akses admin yang sama seperti keputusan akhir. Ambil identitas dari sesi dan waktu dari server.
- [x] Kunci baris dalam transaksi. Untuk `pending`, catat waktu dan petugas pertama sekaligus ubah status. Untuk `in_progress`, kembalikan kondisi tersimpan tanpa menimpa catatan. Tolak aksi mulai pada tiket selesai dengan HTTP 409.
- [x] Sesuaikan validasi `approve`, `reject`, dan `respond` agar menerima `in_progress` saja setelah alur baru aktif. Pertahankan validasi jawaban, dokumen, dan alasan penolakan. Pastikan `created_at ≤ first_responded_at ≤ processed_at` untuk tiket baru yang selesai.

### 2. API laporan dan integrasi

- [x] Tambahkan `in_progress` dan `objections_in_progress` ke `GET /api/admin/dashboard/summary`. Jaga arti `pending` sebagai tiket yang belum mulai diproses.
- [x] Tambahkan `GET /api/admin/dashboard/performance?days=30` di modul `reporting`. Validasi pilihan periode. Hitung agregat di PostgreSQL dan kembalikan batas periode serta dua kelompok `requests` dan `objections`. Masing-masing memiliki `first_response` dan `resolution` berisi `average_seconds` dan `count`.
- [x] Perbarui filter status dan serializer daftar serta detail admin. Pastikan layanan Status PPID melalui MCP mendukung tiket permohonan dan keberatan dengan verifikasi pemohon yang berlaku. Pertahankan batas akses berkas dan arsip publik yang hanya berisi keputusan akhir.
- [x] Selaraskan `integration.service.ts`, `systems/ppid/contracts/ppid-integration-v1.json`, tipe klien, skema dan tampilan MCP. Sertakan waktu respons pada status tiket dan jumlah sedang diproses pada ringkasan. Jangan tampilkan identitas petugas atau statistik khusus admin melalui cek status pemohon.

### 3. Antarmuka dan peluncuran

- [x] Tambahkan tombol **Mulai Proses** di halaman detail kedua layanan. Nonaktifkan selama permintaan berlangsung. Tampilkan tindakan akhir setelah server mengonfirmasi perubahan. Jika gagal, muat ulang kondisi tiket dan tampilkan pesan yang sesuai.
- [x] Perbarui tipe web, label status, filter, tabel, serta detail admin. Tampilkan kedua durasi dan sediakan urutan menunggu terlama untuk antrean. Segarkan daftar, ringkasan, dan statistik setelah tindakan berhasil.
- [x] Tampilkan riwayat pengajuan, mulai proses, dan hasil akhir beserta kedua durasi saat pemohon mengecek tiket melalui MCP. Gunakan label status dan format waktu yang konsisten dengan dashboard admin.
- [x] Rilis migrasi serta dukungan baca status baru sebelum mengaktifkan tombol. Aktifkan kewajiban memulai proses bersama pembaruan UI admin agar petugas tetap bisa menyelesaikan tiket selama transisi. Perbarui pengujian lama yang langsung menyelesaikan tiket.

## Kriteria penerimaan

| Skenario uji                                                         | Hasil yang diharapkan                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Petugas membuka detail tanpa menekan tombol                          | Status tetap Menunggu. Statistik respons belum berubah.                                          |
| Dua petugas menekan Mulai Proses hampir bersamaan                    | Hanya satu waktu dan petugas pertama tersimpan. Sampel respons bertambah satu.                   |
| Petugas lain menyelesaikan tiket                                     | Waktu respons tetap. Waktu penyelesaian berhenti dan identitas petugas akhir tersimpan terpisah. |
| Dua tiket direspons dalam 1 dan 3 jam, baru satu selesai dalam 8 jam | Dashboard menunjukkan respons 2 jam dari 2 tiket dan penyelesaian 8 jam dari 1 tiket.            |
| Tiket lama selesai dalam periode tanpa waktu respons                 | Hanya sampel penyelesaian bertambah. Riwayat respons tertulis Tidak tercatat.                    |
| Tiket direspons sebelum periode dan selesai di dalam periode         | Hanya masuk statistik penyelesaian. Uji juga batas pukul 00.00 WIB.                              |
| Permohonan ditolak atau keberatan ditanggapi                         | Masing-masing masuk statistik penyelesaian layanannya sendiri.                                   |
| Tidak ada sampel atau API laporan gagal                              | Kondisi kosong dan gagal dibedakan. Ringkasan antrean tetap dapat digunakan.                     |
| Pemohon mengecek tiket permohonan atau keberatan melalui MCP         | Status, riwayat, dan durasi sesuai dengan catatan admin. Identitas petugas tetap tersembunyi.    |

Verifikasi dengan migrasi pada database kosong dan berisi tiket lama, pengujian API dengan waktu tetap, uji kontrak MCP, serta uji antarmuka admin dan layanan Status PPID di MCP pada desktop dan ponsel.

## Pengembangan berikutnya

Setelah target layanan, kalender kerja, dan aturan perpanjangan ditetapkan, tambahkan indikator ketepatan waktu dan peringatan tenggat. Statistik awal menggunakan durasi kalender sehingga belum dapat dipakai untuk menyimpulkan kepatuhan terhadap SLA.
