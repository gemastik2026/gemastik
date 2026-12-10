# User Stories Portal Layanan PPID

## Masyarakat

### Permohonan Informasi

- Mengirim permohonan dengan KTP wajib dan ToR opsional tanpa membuat akun.
- Menerima nomor tiket unik setelah pengajuan berhasil.
- Mengecek status dan hasil menggunakan tiket serta NIK.
- Mengunduh berkas hasil tanpa membuka KTP, ToR, atau identitas kepada publik.

### Keberatan Informasi

- Mengajukan keberatan dengan mencantumkan nomor permohonan yang dikeberatkan.
- Memilih tepat satu dari tujuh jenis keberatan UU KIP Pasal 35:
  1. Penolakan atas permintaan informasi berdasarkan alasan pengecualian;
  2. Tidak disediakannya informasi berkala;
  3. Tidak ditanggapinya permintaan informasi;
  4. Permintaan informasi ditanggapi tidak sebagaimana yang diminta;
  5. Tidak dipenuhinya permintaan informasi;
  6. Pengenaan biaya yang tidak wajar; atau
  7. Penyampaian informasi yang melebihi waktu yang diatur.
- Menjelaskan alasan keberatan dan kasus posisi serta mengunggah satu berkas
  pendukung opsional.
- Menyetujui pernyataan bahwa data yang disampaikan benar dan dapat
  dipertanggungjawabkan sebelum formulir dapat dikirim.
- Menerima nomor registrasi keberatan yang unik setelah pengajuan berhasil.
- Mendapat informasi alur bahwa Atasan PPID memberikan tanggapan tertulis
  paling lambat 20 hari sejak keberatan dicatat, Petugas Informasi menyampaikan
  putusan paling lambat 2 hari kerja setelah diterima, dan pemohon yang belum
  puas dapat mengajukan sengketa ke Komisi Informasi paling lambat 14 hari kerja
  setelah putusan diterima.

### Data Permohonan Informasi

- Melihat arsip permohonan yang sudah selesai diproses untuk transparansi.
- Mencari arsip berdasarkan nomor registrasi atau ringkasan informasi.
- Memfilter arsip berdasarkan keputusan dan tahun pemrosesan.
- Melihat nomor registrasi, tanggal, ringkasan, serta status keputusan tanpa
  nama, NIK, alamat, kontak, tujuan, metode penerimaan, tanggapan admin, alasan
  penolakan, ataupun dokumen pemohon.

## Admin PPID

- Login dan logout menggunakan sesi yang terlindungi.
- Melihat statistik serta tren permohonan dan keberatan.
- Memeriksa detail dan dokumen privat permohonan.
- Menyetujui permohonan dengan jawaban/hasil atau menolak dengan alasan.
- Melihat antrian dan riwayat keberatan.
- Memeriksa kesesuaian nomor permohonan, jenis keberatan, alasan, kasus posisi,
  pernyataan, serta berkas pendukung.
- Mengunduh berkas pendukung melalui endpoint yang terautentikasi.
- Memberikan satu tanggapan tertulis atas keberatan dan mencatat waktu serta
  admin pemroses.

## Aturan privasi dan akses

- Identitas serta dokumen permohonan dan keberatan hanya tersedia bagi admin.
- Arsip publik dibentuk dari DTO khusus; tabel database tidak diakses langsung
  dari frontend.
- Permohonan dan keberatan yang telah diproses bersifat terminal melalui UI
  biasa untuk menjaga jejak keputusan.
