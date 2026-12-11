# Rencana workspace admin instansi

Admin instansi masuk melalui login platform dan langsung melihat nama instansinya, koneksi MCP yang perlu diperiksa, serta dokumen yang menunggu tinjauan. Dari beranda, ia bisa menyelesaikan kedua pekerjaan itu dalam workspace yang sama. Admin platform masuk ke konsol lintas instansi untuk mengelola instansi dan memantau layanan.

## Alur dan navigasi

| Area | Pengalaman admin instansi |
| --- | --- |
| Beranda | Header menampilkan nama dan logo instansi, dengan nama tetap terbaca jika logo belum tersedia. Dua bagian merangkum Integrasi MCP dan Basis Pengetahuan. Status yang perlu tindakan membuka daftar terfilter atau objek terkait. |
| Integrasi MCP | Tab **Koneksi** memuat koneksi milik instansi, status, dan aksi **Tambah koneksi**. Dari detail, admin bisa menguji koneksi dan menjalankan discovery. Tab **Katalog Skill** menampilkan hasil discovery serta tautan kembali ke koneksi asal. |
| Basis Pengetahuan | Aksi **Tambah sumber** membuka alur input yang sudah ada. Admin dapat memantau pemrosesan, meninjau dokumen, dan menerbitkan hasil untuk instansinya. Antrean tinjauan serta hasil pengambilan sumber web tetap berada di area ini. |

Navigasi utama berisi **Beranda**, **Integrasi MCP**, dan **Basis Pengetahuan**. Pertahankan alamat katalog dan detail `/workspace/[institutionSlug]/skills` agar tautan lama tetap bekerja. Saat dibuka, navigasi menandai Integrasi MCP sebagai area aktif. Untuk Audit, gunakan tautan sekunder ke riwayat baca-saja yang sudah dibatasi per instansi. Pengelolaan instansi, audit global, dan kesehatan platform berada di konsol platform.

## Penerapan desain Atlassian

Gunakan token dan spesifikasi komponen dari [panduan desain Atlassian](../systems/platform/web/atlassian.design.md) untuk workspace, termasuk menu seluler, dialog, dan dropdown yang dirender di luar kontainer halaman.

| Elemen | Penerapan pada workspace |
| --- | --- |
| Beranda | Gunakan kanvas putih (`#ffffff`). Terapkan `product-card` pada ringkasan MCP dan Basis Pengetahuan, dengan garis 1 px `#dddee1`, radius 20 px, dan padding 32 px. Beri jarak 24 px antarkartu di desktop dan susun vertikal di ponsel. |
| Tipografi | Gunakan Charlie Display untuk judul halaman (`display-sm`, 32 px/500) dan Charlie Text untuk navigasi serta isi tabel (`body-sm`, 16 px/400). Metadata memakai `caption` 12 px. Gunakan Inter bila Charlie tidak tersedia. Pakai `ink` (`#101214`) untuk teks utama dan `ink-subtle` (`#505258`) untuk keterangan. |
| Navigasi | Gunakan `top-nav` setinggi 72 px. Nama instansi tetap terlihat saat sidebar seluler tertutup. Untuk tab **Koneksi** dan **Katalog Skill**, gunakan `tab-selected` dengan latar `ink` dan teks putih pada tab aktif, serta `tab-default` dengan latar putih dan teks sekunder pada tab lainnya. |
| Aksi | Tampilkan paling banyak satu tombol utama biru dalam satu tampilan, misalnya **Tambah sumber** pada halaman Basis Pengetahuan. Terapkan `button-primary` berbentuk pil dengan teks putih, latar `#1868db`, serta `#1558bc` saat disorot atau ditekan. Gunakan `button-secondary` atau tautan untuk aksi pendamping. |
| Formulir dan status | Gunakan bidang input putih dengan radius 3 px dan garis `#b7b9be`. Tampilkan indikator fokus biru saat navigasi keyboard. Tulis status seperti **Menunggu tinjauan** atau **Gagal memproses** agar maknanya terbaca tanpa mengandalkan warna. |

## Urutan implementasi

1. **Tetapkan konteks dan periksa izin yang sudah ada.** Telusuri login di `web/lib/auth/actions.ts`, pemeriksaan keanggotaan di `web/lib/auth/access.ts`, serta layanan MCP dan knowledge di `systems/platform/api/src`. Gunakan tujuan login yang sudah ada, yaitu `/platform` untuk admin platform dan `/workspace/[institutionSlug]` untuk keanggotaan instansi aktif. Jika satu akun memiliki beberapa keanggotaan, setiap permintaan berlaku untuk satu workspace yang telah diverifikasi.
2. **Verifikasi kepemilikan sampai ke layanan data.** Turunkan ID pemilik dari keanggotaan aktif di server saat membuat koneksi atau sumber. Untuk membaca dan mengubah objek, cocokkan ID objek beserta ID instansi, termasuk pada tool hasil discovery, batch, dokumen asli, hasil scraping, serta aksi tinjau dan terbitkan. Terapkan batas yang sama pada pencarian, jumlah total, pagination, dan cache. Periksa implementasi yang sudah ada dan perbaiki jalur yang belum memenuhi aturan tersebut.
3. **Sesuaikan kerangka workspace.** Pada `systems/platform/web/components/admin/admin-shell.tsx`, gunakan cabang `scope="workspace"` untuk identitas, navigasi, dan tema Atlassian. Selaraskan breadcrumb dan menu aktif untuk rute katalog lama. Gunakan kembali sidebar, tabel, formulir, serta dialog yang ada. Batasi penerapan tema ke workspace agar komponen bersama tetap mengikuti konteksnya saat dibuka dari konsol platform.
4. **Hubungkan beranda ke pekerjaan nyata.** Ubah `web/lib/workspace/overview.ts` dan `web/components/admin/workspace-overview.tsx` di bawah `systems/platform`. Ringkasan saat ini bergantung pada prasyarat agen dan publikasi Skill. Ambil jumlah koneksi bermasalah dari status MCP dan jumlah dokumen menunggu tinjauan dari status `awaiting_review` yang dipakai koleksi knowledge. Samakan cakupan hitungan dengan daftar tujuan, termasuk saat ada beberapa halaman. Saat instansi baru belum punya data, sediakan **Tambah koneksi** dan **Tambah sumber**. Saat pemuatan gagal, tampilkan status gagal dan aksi **Coba lagi**.
5. **Selesaikan alur kedua modul.** Kaitkan koneksi dan katalog melalui tab, seragamkan label Basis Pengetahuan pada halaman daftar dan detail, lalu periksa tautan kembali setelah admin menguji koneksi atau selesai meninjau dokumen. Formulir workspace menampilkan konteks instansi dan menetapkan pemilik secara otomatis.

## Kriteria penerimaan

- [ ] Login admin platform membuka konsol lintas instansi. Login admin Dukcapil membuka workspace Dukcapil. Akun dengan keanggotaan atau instansi nonaktif ditolak untuk workspace tersebut.
- [ ] Dengan data Dukcapil dan DPMPTSP dalam lingkungan uji, admin Dukcapil hanya melihat data Dukcapil pada beranda, daftar, pencarian, antrean, dan katalog. Sumber atau koneksi baru tercatat sebagai milik Dukcapil.
- [ ] Uji permintaan langsung ke halaman dan API menggunakan slug, ID objek, atau pemilik dari instansi lain serta objek milik platform. Detail dan unduhan terlindungi, perubahan ditolak, dan data pemilik asal tetap utuh. Akses langsung ke fungsi admin platform juga ditolak.
- [ ] Satu koneksi bermasalah dan satu dokumen berstatus `awaiting_review` muncul pada ringkasan yang sesuai. Setiap tautan membuka data yang dihitung. Setelah status berubah, ringkasan dan daftar tujuan kembali cocok.
- [ ] Tautan lama ke detail Skill membuka Skill yang sesuai dengan tab katalog dan menu Integrasi MCP aktif. Admin dapat kembali ke koneksi asal. Riwayat baca-saja hanya berisi aktivitas instansi aktif.
- [ ] Pada desktop dan ponsel, nama instansi terbaca, daftar dan dialog dapat digunakan, serta alur tambah koneksi dan tinjau dokumen dapat diselesaikan dengan keyboard. Cocokkan kartu, tab aktif, tombol utama, dan fokus keyboard dengan panduan Atlassian pada tampilan berisi data, kosong, dan gagal.
- [ ] Jalankan pengujian akses, shell, ringkasan, MCP, dan knowledge yang relevan di web dan API. Tambahkan kasus regresi untuk batas lintas instansi atau alur navigasi yang belum tercakup.
