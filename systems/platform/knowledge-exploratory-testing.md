# Exploratory testing Knowledge dan Scrape Jobs

Jalankan skenario lewat klik, ketik, upload, dan navigasi browser. Gunakan browser interaktif atau sesi headed Playwright CLI (`playwright-cli -s=gemastikqa tab-list` untuk menemukan sesi QA yang ada). Gunakan Network, console, log, dan kode untuk diagnosis. Setelah perbaikan, ulangi langkah pengguna di browser.

## Persiapan dan checkpoint

1. Gunakan `http://localhost:3000`, akun Platform Admin QA, dan data sintetis. Gunakan pemilik Platform sebagai baseline. Uji pemilik institusi jika ada institusi aktif khusus QA. Lakukan perubahan hanya pada data yang dibuat dalam sesi ini.
2. Jika pekerjaan asinkron terhenti, cek kesehatan web/API, worker Knowledge dan Scraping, storage, dan tunnel Firecrawl/LightRAG sesuai [README Platform](./README.md). Setelah lima menit tanpa kemajuan, catat status terakhir dan mulai diagnosis sambil menjalankan kasus independen.
3. Sebelum klik pertama, buat `test-results/knowledge-exploratory/<run-id>/run.md` dari root repo. Pakai ID berbasis waktu dan awali judul serta nama fixture dengan `QA-<run-id>`. Simpan screenshot dan catatan yang sudah disanitasi di direktori yang sama. `test-results/` diabaikan Git.
4. Perbarui jurnal setelah langkah penting dan sebelum submit, perubahan status, edit kode, atau restart. Pisahkan ekspektasi dari observasi. Simpan ID job, result, source, atau batch yang muncul. Jangan simpan kata sandi, cookie, atau token.
5. Setelah compaction atau pergantian agen, buka runbook dan jurnal, cek diff saat ini, buka URL terakhir, ambil snapshot baru, lalu cocokkan ID dan status sebelum menjalankan aksi berikutnya. Jika hasil submit belum tercatat, cari objeknya di UI sebelum mengulangi submit. Pakai label aktual dari snapshot. Jika UI berbeda dari runbook, catat bukti dan periksa kontraknya sebelum mengubah ekspektasi.

Salin format ini ke jurnal. Buat satu entri per hasil atau perubahan status penting.

```markdown
Run / waktu / commit awal:
Runbook: systems/platform/knowledge-exploratory-testing.md
Lingkungan / peran / pemilik:
Fixture dan URL:
Skenario aktif / langkah terakhir:
Aksi berikutnya:

| Waktu | ID / opsi | URL dan ID objek | Aksi dan input | Ekspektasi | Observasi | Status | Bukti |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | PENDING | |

Temuan / langkah reproduksi / perubahan / hasil pemeriksaan:
Skenario tersisa / blocker / status data QA:
```

Gunakan `PENDING`, `PASS`, `FAIL`, `BLOCKED`, atau `FIXED-VERIFIED`. Catat hasil per opsi, termasuk ketika payload benar tetapi efeknya belum bisa dibuktikan.

## Alur pengguna

| ID | Langkah di browser | Hasil yang diperiksa |
| --- | --- | --- |
| NAV-01 | Buka `/platform/knowledge` dan `/platform/knowledge/web-scraping` tanpa sesi. Login sebagai Platform Admin dan berpindah lewat **Knowledge Items** dan **Scrape Jobs**. Coba refresh dan Back/Forward. | Tanpa sesi diarahkan ke login. Setelah login, URL, tab aktif, dan isi halaman sesuai. |
| KN-01 | Klik **Tambah sumber → Teks**. Submit isi kosong, lalu masukkan Markdown dengan judul `QA-<run-id>-teks`. Cari dan buka item. Setelah indeks siap, klik **Publish**, tunggu selesai, refresh, lalu lakukan hal yang sama dengan **Unpublish**. | Validasi kosong tampil. Satu item tercipta dengan isi dan pemilik benar. Status publikasi bertahan setelah refresh. |
| KN-02 | Klik **Tambah sumber → File**. Submit tanpa file, lalu unggah salinan PDF [fixture repo](../ai-plane/tests/fixtures/multimodal-policy.pdf) dan TXT kecil dengan nama berbeda. Buka tautan batch, kembali ke antrean Knowledge, dan klik **Review** ketika tersedia. Buka pratinjau asli, edit Markdown, simpan, refresh, dan reset. Tolak satu draft dan setujui draft uji lainnya lewat **Setujui versi … lalu indeks**. | Status per file sesuai. Edit bertahan setelah refresh. Reset memulihkan hasil parser. Draft yang disetujui muncul sebagai Knowledge Item setelah indeks siap. |
| KN-03 | Gabungkan **Cari sumber**, pemilik, jenis, dan status. Coba pencarian tanpa hasil, hapus filter, dan pindah halaman jika data cukup. | Hasil cocok dengan filter. Paginasi antrean unggahan dan koleksi bekerja sendiri-sendiri serta mempertahankan query yang relevan. |
| SC-01 | Jalankan **Scrape**, pantau **Response**, lalu buka **Detail** dan **Preview**. Pilih **Approve** pada satu hasil dan **Reject** pada hasil dari job berbeda. | Hasil yang disetujui dapat diikuti lewat **Open knowledge items** setelah indeks siap. Hasil yang ditolak tidak masuk indeks. |
| SC-02 | Jalankan **Crawl** dengan batas tiga halaman dan depth rendah. Buka detail lalu ikuti Knowledge hasil Crawl. | Halaman yang diperoleh sesuai cakupan dan batas. Periksa pengindeksan serta publikasi otomatis sebagaimana dijanjikan di formulir. |
| SC-03 | Jalankan **Map** dengan batas lima URL. Periksa **Map discoveries**, **Copy All**, dan **Download JSON**. Pilih satu penemuan lalu klik **Scrape selected**. | Clipboard dan JSON sesuai data penemuan. Job Scrape baru menggunakan URL dan pemilik yang benar. |
| SC-04 | Uji **Cari pekerjaan**, filter pemilik, operasi, status, dan pagination. Gunakan **Cancel**, **Retry**, dan **Fail** pada job uji saat tersedia. Buka **Delete** lalu **Batal**. | Daftar sesuai filter. Status dan percobaan berubah sesuai aksi. Membatalkan dialog mempertahankan job. Catat jika job berpindah status sebelum aksi teruji. |

## Matriks formulir Scrape Job

Gunakan [kategori Travel](https://books.toscrape.com/catalogue/category/books/travel_2/index.html) untuk baseline Scrape dan Crawl serta [beranda Books to Scrape](https://books.toscrape.com/) untuk Map. Untuk setiap opsi yang berpengaruh pada hasil, jalankan dua job pada URL yang sama dengan satu perubahan. Periksa payload request lewat Network dan buktikan efeknya di **Response**, **Detail**, atau artefak UI. Payload yang benar saja belum membuktikan opsi bekerja.

| ID | Kontrol dan percobaan | Bukti kelulusan |
| --- | --- | --- |
| FORM-01 | Uji **Pemilik resource** dan **Public URL** kosong, malformed, lalu HTTPS valid. Klik ganda **Start job**. Isi nilai berbeda di tiap tab dan pindah bolak-balik. Uji submit gagal lalu koreksi. | Validasi jelas dan input dapat diperbaiki. Submit berhasil hanya membuat satu job dengan URL, operasi, dan pemilik yang dipilih. Draft tiap tab terpisah. Setelah sukses, opsi tab yang dikirim kembali ke default dan URL tetap tersedia. |
| FORM-02 | Mulai tanpa format tambahan. Uji **HTML**, **Raw HTML**, **Links**, **Images**, **Attributes**, dan **Metadata** dengan konten pembanding yang diketahui. | Markdown selalu tersedia. Cocokkan markup, URL tautan, URL gambar, nilai atribut, dan metadata dengan target melalui hasil atau artefak yang tersedia. Periksa Raw HTML terhadap markup sumber dan HTML terhadap hasil olahan, memakai target yang menunjukkan perbedaan. |
| FORM-03 | Aktifkan **Screenshot** lalu **Full page screenshot** pada job terpisah dengan halaman yang lebih tinggi dari viewport. Coba aktifkan keduanya sekaligus. | Tangkapan viewport dan halaman penuh menunjukkan cakupan berbeda. Kombinasi keduanya divalidasi sebelum job terbentuk. |
| FORM-04 | Toggle **Only main content** pada halaman dengan penanda konten dan navigasi. Tambah dan hapus **Include selectors** serta **Exclude selectors**. Uji 50/51 selector dan panjang 120/121 karakter. | Markup pembanding menunjukkan bagian yang dipertahankan atau dibuang. Selector yang dihapus tidak lagi diterapkan dan batas berlebih ditolak. |
| FORM-05 | Uji **Wait (ms)** dengan 0, 10000, -1, 10001, dan pecahan. Pada target dengan penanda yang muncul setelah satu detik, bandingkan Wait 0 dan 2000. Uji **Timeout (ms)** dengan 1000, 30000, 999, 30001, dan pecahan. Bandingkan timeout 1000 dan 10000 pada target yang merespons setelah tiga detik. | Nilai batas diterima, nilai di luar batas dan pecahan ditolak. Penanda tertunda terlihat dengan Wait yang cukup. Timeout rendah memberi kegagalan yang relevan dan timeout lebih tinggi memungkinkan hasil. Gunakan isi serta status hasil karena durasi total UI juga mencakup antrean. |
| FORM-06 | Toggle **Mobile emulation** pada target dengan penanda desktop/mobile atau screenshot responsif. Toggle **Block ads** pada target dengan resource iklan uji yang diketahui terdeteksi oleh pemblokir. | Penanda atau screenshot berubah sesuai viewport. Resource iklan uji muncul ketika pemblokir mati dan diblokir ketika aktif. |
| FORM-07 | Tambah dan hapus pasangan **Attribute selector** dan **Attribute name**, misalnya `article img` / `src` pada halaman dengan gambar produk. Coba pasangan tidak lengkap, 20/21 baris, dan baris terisi tanpa mencentang format **Attributes**. | Pasangan tidak lengkap tidak masuk daftar. Batas berlebih dan format yang belum aktif memunculkan validasi. Job valid memberi nilai atribut yang benar dan tidak memakai pasangan yang dihapus. |
| FORM-08 | Di **Crawl**, uji **Include paths**, **Exclude paths**, **Maximum path depth**, **Maximum discovery depth**, **Page limit**, **Sitemap** Include/Skip/Only, **Ignore query parameters**, **Allowed subdomains**, dan opsi Scrape di dalam Crawl. Coba depth di luar 0–10, limit di luar 1–1000, path tanpa awalan /, dan subdomain melewati batas. Pakai limit kecil untuk job pembanding. | Hasil mencerminkan prefix, kedalaman, limit, sitemap, perlakuan terhadap varian query, dan cakupan host. Opsi Scrape memengaruhi isi atau artefak hasil Crawl. Input tidak valid memberi umpan balik yang dapat ditindaklanjuti. |
| FORM-09 | Di **Map**, uji **Search terms**, **Sitemap** Include/Skip/Only, **Include subdomains**, **Page limit**, dan **Timeout**. Coba pencarian 200/201 karakter, limit di luar 1–5000, dan timeout di luar 1000–30000 ms. Pakai limit kecil untuk job pembanding. | Penemuan berubah sesuai filter, sumber sitemap, subdomain, dan limit. Timeout rendah pada target lambat memberi status yang sesuai. Nilai tidak valid memberi umpan balik pada kontrol yang relevan. |

Untuk pembanding lanjutan, gunakan target QA berizin yang dapat dijangkau Firecrawl. Siapkan halaman dengan penanda navigasi dan konten, elemen bergambar dengan atribut yang diketahui, halaman tinggi dan responsif, penanda yang muncul setelah jeda, respons awal yang sengaja lambat, dan resource iklan uji. Untuk discovery, siapkan satu URL yang hanya ada di sitemap, satu yang hanya ditautkan, dua tautan dengan query berbeda pada path sama, rantai tautan bertingkat, dan satu subdomain terkontrol. Catat URL dan penanda aktual sebelum menguji. Jika target belum tersedia, tandai pemeriksaan efek terkait `BLOCKED` dan lanjutkan validasi formulir serta kasus pembanding yang bisa dijalankan.

Pemeriksaan statis menemukan worker Platform memanggil `/v2/scrape` dengan format Markdown. Prioritaskan pengujian pembanding untuk format tambahan, Crawl, dan Map. Gunakan hasil job nyata untuk memastikan jalur yang berjalan dan menentukan opsi mana yang gagal.

## Temuan dan uji ulang

Untuk temuan yang dapat direproduksi, simpan langkah, job ID, bukti sebelum perbaikan, dan ekspektasi. Periksa jalur dari formulir sampai worker dan penyajian hasil untuk menemukan sumbernya. Perbaiki penyebab di kode, jalankan pemeriksaan terfokus, lalu klik ulang skenario yang gagal dan satu alur terkait di browser. Tandai `FIXED-VERIFIED` setelah efeknya terlihat. Jika sesi, worker, tunnel, atau target menjadi penghalang, rekam penyebab dan langkah terakhir di jurnal lalu teruskan skenario lain.

Akhiri sesi dengan hasil per skenario dan per opsi, perubahan kode, bukti uji ulang, blocker, dan status data QA. Untuk item uji yang sempat dipublikasikan, lakukan **Unpublish** dan konfirmasi status akhirnya di UI.
