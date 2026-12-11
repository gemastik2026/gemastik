# Rencana katalog Skill MCP di AI Plane

**Status** · Rencana implementasi

MCP menjadi satu-satunya sumber skill untuk agen. Tim pemilik layanan mengubah panduan dan referensi di server MCP, lalu melakukan deployment. Setelah discovery berhasil, platform memakai hasil sinkronisasi yang sama untuk katalog admin dan runtime agen. Admin dapat memeriksa isi yang sudah diterima platform tanpa membuka setiap koneksi atau mengelola revisi secara manual.

## Pengalaman admin

- Pertahankan menu **Skills** di panel platform dan gunakan judul **Katalog Skill MCP**. Tampilkan nama, ringkasan, instansi atau pemilik platform, serta koneksi asal. Sediakan pencarian nama/deskripsi dan filter pemilik. Tampilkan skill aktif dari hasil discovery secara default.
- Buka detail skill dalam mode baca-saja. Tampilkan isi `SKILL.md` dan daftar referensi dari hasil sinkronisasi yang tersimpan. Gunakan ID entri katalog untuk tautan detail. Pasangan koneksi dan URI membedakan skill yang bernama sama.
- Sediakan tautan **Lihat koneksi MCP** menuju halaman yang sudah menyediakan pemeriksaan kesehatan dan discovery. Pada halaman koneksi, arahkan setiap skill ke detail katalog. Jika koneksi belum menghasilkan skill, jelaskan keadaan tersebut di halaman koneksi.
- Gunakan tampilan katalog yang sama di workspace instansi dengan cakupan instansi dari sesi admin. Pensiunkan editor, impor, duplikasi, publikasi, arsip, dan riwayat revisi lokal beserta aksi tulis yang mendukungnya. Arahkan tautan lama ke editor menuju katalog sesuai cakupan.

## Urutan implementasi

1. **Sediakan pembacaan katalog.** Tambahkan operasi daftar berpaginasi dan detail baca-saja atas `mcp_skills` dan `mcp_connections`. Terapkan otorisasi platform atau instansi di server pada kedua operasi. Daftar cukup memuat metadata ringkas. Ambil instruksi dan referensi ketika detail dibuka. Gunakan hasil discovery tersimpan agar membuka katalog tidak harus menghubungi setiap server MCP.
2. **Alihkan seluruh jalur agen ke MCP.** Gunakan skill MCP aktif pada pencarian layanan, pemuatan katalog, pemuatan berdasarkan ID, dan pembacaan resource di [runtime skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts). Pertahankan cakupan instansi untuk setiap percakapan. Hasil pencarian hanya memuat metadata publik. Saat warga menyetujui tawaran, validasi identitas koneksi, revisi discovery, dan digest sebelum memberikan instruksi serta tool yang diizinkan. Perbarui fungsi keputusan tawaran melalui migrasi SQL baru agar ID lokal juga ditolak di jalur persetujuan langsung.
3. **Tangani percakapan lama saat peralihan.** Tutup tawaran lokal tertunda dan kosongkan pilihan aktif yang berasal dari skill lokal. Naikkan versi aktivasi saat pilihan aktif dikosongkan agar kartu lama tidak dapat memicu operasi. Selaraskan pemulihan sesi setelah muat ulang. Simpan riwayat, draf, dan hasil transaksi yang sudah dikirim. Untuk melanjutkan layanan, warga memilih kembali layanan MCP dan memberi persetujuan baru. Jalankan penyesuaian data secara idempoten.
4. **Aktifkan katalog dan pensiunkan pengelolaan lokal.** Rilis perubahan panel platform dan workspace bersamaan dengan peralihan runtime. Periksa rute langsung, server action, dan API pengelolaan agar editor lama tidak bisa membuat paket baru. Pertahankan data historis lokal selama masih dirujuk oleh percakapan atau transaksi. Penghapusan data permanen memerlukan pekerjaan tersendiri.

## Kriteria penerimaan

- Admin platform menemukan skill dua instansi yang bernama sama dan dapat membuka panduan serta koneksi yang benar untuk masing-masing. Admin instansi hanya dapat membuka skill di cakupannya, termasuk melalui URL langsung.
- Setelah panduan PPID diperbarui dan discovery berhasil, detail katalog dan aktivasi baru memakai instruksi terbaru tanpa langkah publish di platform. Jika discovery gagal, katalog tidak menampilkan sinkronisasi tersebut sebagai berhasil. Skill yang ditarik pada discovery sukses berikutnya hilang dari daftar aktif dan pencarian agen.
- Skill lokal terpublikasi tidak muncul dalam pencarian dan tidak dapat dimuat atau diaktifkan melalui ID maupun tawaran lama. Saat layanan MCP diaktifkan, agen hanya memperoleh resource dan tool yang diizinkan untuk layanan tersebut.
- Uji peralihan pada percakapan dengan layanan lokal aktif, tawaran lokal tertunda, serta layanan MCP aktif dengan tawaran lokal tertunda. Setelah muat ulang, riwayat terlihat, pilihan MCP yang sah tetap berlaku, dan kartu lokal lama tidak dapat mengirim transaksi. Menjalankan migrasi kedua kali tidak mengubah sesi yang sudah ditangani.
- Admin dapat menelusuri katalog dan menjalankan discovery dari detail koneksi. Periksa bahwa tautan editor lama mengarah ke katalog dan panggilan langsung ke aksi tulis lama tidak mengubah data.
