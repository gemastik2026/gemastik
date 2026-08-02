# Demo Sumber Pengetahuan Bojonegoro

## Tujuan

Mengganti isi halaman sumber pengetahuan dengan data UI contoh hasil web scraping untuk 22 URL PPID dan Portal Kabupaten Bojonegoro. Implementasi tidak menjalankan scraper atau mengubah database.

## Struktur

- Halaman sumber menampilkan 22 dokumen web berstatus siap.
- Pencarian dan filter tetap bekerja terhadap fixture di server.
- Halaman Web Scraping menampilkan dua konfigurasi `batch_scrape`: 10 URL PPID dan 12 URL Portal Kabupaten.
- Detail konfigurasi memperlihatkan seluruh seed URL secara read-only.
- Detail sumber berkala PPID menampilkan contoh hasil ekstraksi Markdown.
- Detail sumber dummy bersifat read-only agar tombol aksi tidak memanggil database dengan ID fixture.

## Desain

Gunakan tema manajemen yang sudah mengimplementasikan `atlassian.design.md`: kanvas putih, ink `#101214`, Atlassian Blue `#1868db` untuk interaksi, hairline `#dddee1`, kartu radius 20px, kontrol radius 3–4px, dan tombol pill. Informasi padat tetap memakai tabel pada desktop dan kartu pada layar kecil.

## Verifikasi

- Unit test memastikan tepat 22 URL unik, pembagian konfigurasi 10/12, dan satu sumber memiliki Markdown.
- Component test memastikan Markdown dirender di detail read-only.
- Typecheck dan lint dijalankan setelah implementasi.
- Halaman sumber, konfigurasi, dan detail diperiksa pada desktop serta mobile.
