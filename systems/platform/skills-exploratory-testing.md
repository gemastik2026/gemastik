# Pengujian katalog Skill MCP

[Platform](README.md) · [Panduan pengujian](docs/testing.md)

Gunakan [katalog Platform](http://localhost:3000/platform/skills) dengan
akun QA. Katalog bersifat baca saja. Pemilik layanan menerbitkan panduan di
server MCP. Halaman detail menampilkan hasil discovery yang tersimpan.

## Persiapan

Gunakan instansi uji yang telah menyelesaikan [discovery MCP](README.md#integrasi-mcp).
Siapkan akun admin Platform dan admin instansi untuk memeriksa batas akses.
Catat waktu mulai, peran, ID instansi, dan revisi discovery. Jangan mencatat
token atau cookie.

Simpan jurnal dan tangkapan layar yang telah disanitasi di
`test-results/skills-exploratory/<run-id>/`. Gunakan satu baris per pemeriksaan.

| Waktu | Skenario | URL dan ID | Aksi | Ekspektasi | Observasi | Status | Bukti |
| ----- | -------- | ---------- | ---- | ---------- | --------- | ------ | ----- |

## Alur browser

| ID    | Tindakan                                                                                                      | Hasil yang diharapkan                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| SK-01 | Buka katalog tanpa sesi, lalu login sebagai admin Platform.                                                   | Pengguna diarahkan ke login. Sesudah login muncul Katalog Skill MCP atau keadaan kosong.                |
| SK-02 | Buka `/platform/skills/new`.                                                                                  | Halaman kembali ke katalog. Tidak ada editor atau aksi tulis.                                           |
| SK-03 | Cari nama Skill melalui **Cari Skill** dan **Terapkan**. Ulangi dengan teks yang tidak cocok.                 | Hasil sesuai pencarian. Saat hasil kosong, kolom dan tombol tetap dapat dipakai.                        |
| SK-04 | Pilih pemilik, beralih antara **Aktif** dan **Semua**, lalu muat ulang halaman.                               | URL, pemilik, dan status filter konsisten. Hanya Skill aktif muncul pada pilihan Aktif.                 |
| SK-05 | Jika ada beberapa halaman, berpindah halaman lalu gunakan navigasi mundur dan maju.                           | Filter pencarian dan status tetap berlaku.                                                              |
| SK-06 | Pilih **Lihat detail**. Cocokkan pemilik, URI, status, digest, revisi, dan `SKILL.md` dengan hasil discovery. | Isi sesuai koneksi sumber. Referensi yang memiliki konten dapat dibuka melalui **Lihat isi referensi**. |
| SK-07 | Pilih **Kembali ke koneksi asal**.                                                                            | Detail koneksi yang ditampilkan sesuai dengan pemilik dan ID Skill.                                     |
| SK-08 | Login sebagai admin instansi dan buka `/workspace/<slug>/skills`. Coba akses detail instansi QA lain.         | Katalog dibatasi pada instansi yang diizinkan. Detail instansi lain tidak terungkap.                    |

Untuk setiap kegagalan, catat langkah reproduksi dan hasil aktual. Ulangi
skenario setelah perbaikan dan tandai prasyarat yang belum tersedia.
Gunakan [tes halaman katalog](web/tests/components/platform-skills-page.test.tsx)
dan [tes hasil kosong](web/tests/components/skill-catalog-empty.test.tsx)
untuk membantu diagnosis.
