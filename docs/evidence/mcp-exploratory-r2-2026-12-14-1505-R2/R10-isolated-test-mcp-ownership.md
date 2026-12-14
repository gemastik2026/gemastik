# Matriks penerimaan kepemilikan MCP

Dijalankan: 2026-12-14T18:53:32.446Z — 2026-12-14T18:53:38.876Z

| ID | Skenario | Hasil |
| --- | --- | --- |
| A01 | Tiga pemilik instansi aktif ditemukan | Lulus |
| A01 | Seed dua kali tidak menduplikasi PPID | Lulus |
| A01 | Dukcapil memiliki dua koneksi terpisah | Lulus |
| A03 | Admin Dukcapil melihat semua koneksi miliknya | Lulus |
| A03 | Admin Dukcapil tidak melihat koneksi PPID | Lulus |
| A06 | B tidak bisa membaca detail koneksi A | Lulus |
| A06 | B tidak bisa menjalankan discovery koneksi A | Lulus |
| A06 | B tidak bisa mengubah publikasi koneksi A | Lulus |
| A06 | B tidak bisa menghapus koneksi A | Lulus |
| A04 | Endpoint instansi lain ditolak | Lulus |
| A04 | Nama beda kapital pada instansi sama ditolak | Lulus |
| A05 | Koneksi tersimpan sebagai draf dan belum tampil ke warga | Lulus |
| A05 | Layanan draf tidak muncul pada pencarian warga | Lulus |
| A05 | Publikasi langsung tersedia tanpa persetujuan platform | Lulus |
| A05 | Layanan publik muncul pada pencarian warga setelah publikasi | Lulus |
| A05 | Tarik publikasi menyembunyikan layanan dari warga | Lulus |
| A05 | Publikasi ulang memakai revisi yang sama | Lulus |
| A07 | Dua koneksi memakai nama tool dan URI yang sama tanpa saling menimpa | Lulus |
| A07 | Uji tool A hanya memanggil server A | Lulus |
| A07 | Uji tool B hanya memanggil server B | Lulus |
| A07 | Menonaktifkan tool A tidak memengaruhi tool B | Lulus |
| A08 | Discovery gagal dilaporkan sebagai gangguan kesehatan | Lulus |
| A08 | Publikasi tanpa discovery valid ditolak | Lulus |
| A08 | Publikasi dari tab dengan revisi lama ditolak | Lulus |
| A09 | Tarik publikasi menutup tawaran dan sesi lama | Lulus |
| A06 | Permintaan lintas instansi menghasilkan nol panggilan server | Lulus |
| A10 | Warga global dapat menemukan layanan dari lebih dari satu instansi | Lulus |
| A11 | Konteks admin kosong tidak menjadi akses global | Lulus |
| A11 | Admin instansi lain tidak bisa memakai workspace PPID | Lulus |

Ringkasan: 29/29 lulus.

Bukti tangkapan layar: `C:/Users/faishal/Documents/gemastik/.data/r2-acceptance-run/docs/evidence/mcp-ownership-2026-12-14/workspace-dukcapil.png`, `C:/Users/faishal/Documents/gemastik/.data/r2-acceptance-run/docs/evidence/mcp-ownership-2026-12-14/workspace-platform.png`
