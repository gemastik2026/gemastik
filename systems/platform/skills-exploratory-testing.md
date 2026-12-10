# Exploratory testing Skills Platform

Gunakan browser interaktif di http://localhost:3000/platform/skills dan akun Platform Admin QA. Klik, ketik, unggah, dan navigasikan halaman seperti pengguna. Gunakan data sintetis dan ubah hanya objek yang dibuat dalam run ini.

## Sebelum klik pertama

Buat direktori test-results/skills-exploratory/<run-id>/ dari root repo. Gunakan waktu mulai sebagai ID, misalnya 20261210-143000. Salin **seluruh runbook ini** ke run.md di direktori itu. Isi checkpoint berikut dan tandai setiap skenario PENDING. Simpan bukti yang telah disanitasi di samping jurnal.

- Run / waktu / commit awal / peran:
- Fixture / pemilik / ID / URL:
- Skenario aktif / langkah terakhir yang terverifikasi:
- Aksi berikutnya / target:
- Kasus tersisa / blocker / keadaan akhir data:

Tambahkan satu baris per langkah penting. Catat target dan ekspektasi sebelum submit, mutasi, edit kode, atau restart. Lengkapi observasi segera sesudahnya. Hindari menyimpan cookie, token, atau kata sandi.

| Waktu | Skenario | URL dan ID | Aksi dan input | Ekspektasi | Observasi | Status | Bukti |
| ----- | -------- | ---------- | -------------- | ---------- | --------- | ------ | ----- |

## Alur browser

1. **SK-01 — Akses.** Buka URL di sesi tanpa login dan periksa pengalihan ke login. Masuk sebagai Platform Admin QA, buka kembali URL, dan periksa judul Skills Platform serta daftar atau keadaan kosong.
2. **SK-02 — Buat.** Buka editor pembuatan. Pilih Platform dan masukkan contoh di bawah ke SKILL.md setelah mengganti RUNID dengan ID run. Klik Validasi lalu Simpan skill. Kembali ke koleksi, cari nama, pilih Buka, catat ID dan URL detail, lalu refresh. Pastikan hanya satu baris cocok dan nama, deskripsi, pemilik serta isi bertahan. Bila tersedia institusi QA aktif, ulangi dengan pemilik itu dan nama berbeda.
3. **SK-03 — Temukan.** Cari nama fixture, cari teks tanpa hasil, lalu kosongkan pencarian. Gabungkan pencarian, filter pemilik jika tampil, dan tab All, Published, Unpublished, Archived. Periksa URL, tab, dan hasil setelah refresh serta Back/Forward. Uji paginasi jika data cukup. Ulangi pemeriksaan tab setelah transisi SK-07.
4. **SK-04 — Edit.** Tambahkan references/catatan.md, isi penanda, ubah nama, pindah file, simpan, lalu buka ulang untuk memeriksa nama dan isi. Hapus description dari frontmatter, klik Validasi, dan periksa pesan serta draf. Pulihkan description, validasi, simpan, lalu refresh. Batalkan penghapusan pendamping, cek isinya, lalu konfirmasi penghapusan dan periksa persistensinya setelah simpan. Pastikan SKILL.md terlindungi dari ubah nama dan hapus.
5. **SK-05 — Impor.** Tambahkan kembali pendamping. Siapkan SKILL.md tunggal dengan penanda baru, ZIP berisi SKILL.md di root dan references/baru.md, serta ZIP berisi hanya references/baru.md. Pakai nama skill QA yang sama. Unggah lewat pemilih file. Bandingkan daftar dan isi sebelum serta sesudah Terapkan hasil impor. Pratinjau saja harus mempertahankan draf. Simpan dan buka ulang setiap hasil valid. Impor tunggal harus mempertahankan pendamping lama, ZIP valid harus mengganti seluruh paket. ZIP tanpa entrypoint harus menunjukkan kesalahan dan tidak dapat diterapkan.
6. **SK-06 — Konflik.** Buka URL detail di dua tab. Beri penanda A dan B berbeda. Simpan A lalu B. Periksa konflik di B, klik Muat versi terbaru lalu Gunakan versi server. Periksa penanda A. Mulai lagi dari dua tab yang sudah dimuat ulang, ulangi dengan penanda baru, pilih Terapkan ulang perubahan lokal di B lalu simpan. Buka ulang detail dan periksa penanda B terbaru.
7. **SK-07 — Siklus hidup.** Pada baris fixture, jalankan Publikasikan, Turunkan publikasi, Arsipkan, lalu Pulihkan. Setelah setiap klik, refresh dan cocokkan badge, tab, serta aksi yang tersedia dengan status. Pilih Duplikasi, catat ID salinan, lalu ubah dan simpan isi salinan. Buka sumber dan pastikan isinya tetap seperti sebelum duplikasi.
8. **SK-08 — Referensi MCP.** Buka editor dalam viewport lebar lalu sempit. Periksa daftar koneksi atau keadaan kosong. Pada viewport sempit buka dan tutup Referensi MCP sambil mempertahankan teks draf. Jika layanan menampilkan kesalahan, klik Coba lagi dan periksa apakah editor tetap bisa menyimpan. Catat hasil cabang yang teramati.
9. **SK-09 — Hapus.** Pada salinan QA dari SK-07 pilih Hapus permanen lalu Batal. Pastikan salinan masih bisa dibuka. Ulangi, cocokkan ID salinan di jurnal, lalu konfirmasi. Refresh, cari salinan, dan buka URL lamanya. Pastikan salinan hilang dan sumber tetap bisa dibuka. Turunkan publikasi fixture run yang masih terbit. Catat keadaan akhir setiap objek.

Contoh isi SKILL.md untuk SK-02:

```markdown
---
name: qa-skill-RUNID
description: Catatan pengujian Skills Platform.
---

Tampilkan penanda uji RUNID saat merangkum catatan.
```

## Pemulihan konteks dan temuan

Setelah compaction, restart, atau pergantian agen, baca runbook dan run.md aktif, periksa diff, buka URL terakhir, ambil snapshot baru, lalu cocokkan ID dan keadaan objek. Jika hasil suatu aksi belum tercatat, cari objek dan periksa efeknya sebelum mengulang klik. Gunakan label aktual dari browser. Jika tampilan berbeda, simpan bukti dan periksa kontrak sebelum mengubah ekspektasi. Untuk eksplorasi tambahan, tulis sub-ID dan pertanyaan uji sebelum mencoba, lalu kembali ke langkah utama.

Untuk setiap FAIL, tulis langkah reproduksi, input, ekspektasi, observasi, dan bukti awal. Gunakan Network, console, log atau kode untuk menemukan penyebab. Catat perubahan dan hasil pemeriksaan terfokus. Ulangi langkah pengguna yang gagal di browser dan satu alur terkait. Jika masih gagal, lanjutkan perbaikan pada ID yang sama. Tandai FIXED-VERIFIED setelah efek yang benar terlihat di UI.

Tutup run dengan hasil per skenario dan cabang, tautan bukti, perubahan kode, serta status fixture. Gunakan PASS untuk hasil yang teramati. Jika prasyarat belum tersedia, tandai BLOCKED beserta penyebab dan langkah melanjutkan. Kerjakan kasus independen yang tersisa. Selesaikan seluruh kasus yang dapat dijalankan dan periksa bahwa setiap FAIL memiliki tindak lanjut sebelum menyerahkan jurnal.
