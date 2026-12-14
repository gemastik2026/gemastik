# Uji eksploratif multi-MCP lewat browser untuk agen AI

Salin satu baris berikut ke Codex dari root repo. Agen bertanggung jawab menjalankan pengujian, memperbaiki produk, dan membuktikan hasilnya lewat browser.

```text
/goal Baca docs/uji-eksploratif-multi-mcp.md dan jalankan seluruh alur E01–E12 pada stack lokal lewat browser interaktif. Bertindak sebagai admin platform, admin Dukcapil, admin DPMPTSP dan warga dalam sesi terpisah. Klik kontrol yang terlihat, coba variasi di luar langkah utama, periksa hasil dan simpan bukti. Untuk setiap masalah, reproduksi, perbaiki akar penyebab di repo, tambah tes regresi, muat versi baru, lalu ulangi lewat UI dari kondisi awal sampai benar. Jangan mengganti alur pengguna dengan API, manipulasi database atau hasil tes lama. Pertahankan koneksi awal, bersihkan hanya data uji buatanmu dan laporkan bukti per alur. Jangan nyatakan selesai selama ada kegagalan atau alur yang belum terbukti.
```

## Persiapan

1. Baca [keputusan produk](./rencana-kepemilikan-multi-mcp-instansi.md) dan [bukti sebelumnya](./evidence/mcp-ownership-2026-12-14/README.md). Konfirmasi stack lokal dan versi kode yang dilayani browser. Temukan origin dari `APP_URL` atau `PLATFORM_WEB_PORT` sesuai [konfigurasi pengujian](../scripts/lib/acceptance-env.mjs). Default `http://localhost:3000`. Jangan menguji mutasi di produksi.
2. Gunakan browser interaktif. Jika alat browser tidak tersedia, gunakan Playwright secara interaktif, amati halaman setelah tiap aksi dan tentukan klik berikutnya dari tampilan aktual. Gunakan klik, ketik, Tab, Enter, Escape, scroll, Back, refresh dan tab baru. Jangan menyuntikkan cookie, memanggil server action secara langsung, memaksa klik tersembunyi atau menyiapkan state aplikasi lewat SQL.
3. Buka profil browser terpisah untuk setiap peran. Di `/login`, masukkan email dan kata sandi lokal lalu klik **Masuk**. Gunakan sumber akun di [skrip penerimaan](../scripts/acceptance-mcp-ownership.mjs) dengan awalan `BOOTSTRAP_ADMIN_`, `DUKCAPIL_ADMIN_`, `DPMPTSP_ADMIN_` dan akhiran `EMAIL` atau `PASSWORD`. Profil warga mulai dari `/` tanpa sesi admin. Jangan rekam kredensial, cookie, token atau data pribadi.
4. Jalankan `node scripts/mcp-ownership-fixtures.mjs` dari root pada terminal terpisah di lingkungan uji privat. [Kedua server](../scripts/mcp-ownership-fixtures.mjs) memiliki tool `fixture.status` dan URI skill yang sama. Periksa `http://127.0.0.1:9101/__counts` lewat tab browser. Catat selisih nilai `a` dan `b` sebelum dan sesudah aksi. Jangan mereset penghitung proses milik orang lain. Jika port terpakai, gunakan `--port-a` dan `--port-b` dengan port kosong yang diizinkan stack, lalu sesuaikan URL.
5. Buat kode sesi pendek, misalnya `1409-X7`. Gunakan nama unik di bawah dan catat ID dari URL detail setelah menyimpan. Semua mutasi hanya pada koneksi buatan sesi ini. Gunakan data warga fiktif tanpa mengirim permohonan nyata.

| Sebutan | Nama koneksi  | Endpoint dari API dalam Docker         | Pembuat → pemilik         |
| ------- | ------------- | -------------------------------------- | ------------------------- |
| A       | `QA-<kode>-A` | `http://host.docker.internal:9101/mcp` | Admin Dukcapil → Dukcapil |
| B       | `QA-<kode>-B` | `http://host.docker.internal:9102/mcp` | Admin platform → Dukcapil |

Gunakan autentikasi `none` untuk keduanya. Bila API berjalan langsung di host, gunakan alamat fixture yang dapat dijangkau API dan diizinkan konfigurasi lokal. Jangan melonggarkan aturan endpoint aplikasi agar tes lolos.

## Cara bekerja

Mulai dari menu yang dilihat pengguna. Path di bawah membantu mengenali halaman dan menguji tautan tersimpan. Jika halaman hanya bisa dicapai lewat URL langsung, catat masalah navigasinya. Setelah tiap perubahan, amati respons langsung, buka kembali dari daftar dan periksa sekali lagi setelah refresh. Catat jika refresh diperlukan untuk memperbaiki tampilan yang keliru.

Untuk setiap alur, coba setidaknya satu variasi relevan yang dipilih berdasarkan apa yang muncul. Contohnya membuka hasil pencarian setelah menghapus filter, menutup dialog di tengah pengisian atau kembali ke tab usang. Catat variasi dan hasil aktual.

## E01 · Kenali data awal sebagai tiga admin

- Dari beranda masing-masing, klik menu **MCP**. Cocokkan dengan `/platform/mcp`, `/workspace/dukcapil/mcp` dan `/workspace/dpmptsp/mcp`.
- Di platform, cari PPID, Dukcapil, Antrean dan DPMPTSP. Buka detail, catat pemilik, ID, revisi terbit, kesehatan serta jumlah tool dan skill. Coba filter pemilik dan kosongkan pencarian. Simpan inventaris awal, termasuk entri lain yang sudah ada.
- Dukcapil seharusnya melihat Dukcapil dan Antrean, DPMPTSP hanya miliknya. Cari nama instansi lain dari workspace. Hasil, hitungan dan katalog tidak boleh membocorkan koneksinya. Bila data awal berbeda, selidiki lingkungan sebelum menyimpulkan ada bug. Jangan menimpa data awal.

## E02 · Daftarkan A sendiri sebagai admin Dukcapil

1. Klik **Tambah koneksi**. Periksa nama instansi terkunci. Coba simpan tanpa nama dan dengan endpoint salah format. Perbaiki kolom, tekan Escape, pastikan tidak ada baris baru.
2. Buka lagi, isi **Nama koneksi**, **Endpoint**, **Autentikasi** sesuai A, klik **Simpan koneksi**. Cari A dan buka detailnya.
3. Pastikan hanya satu A, berstatus draf dan belum bisa diterbitkan tanpa discovery. Buka edit, ubah nama sementara, simpan lalu kembalikan. ID dan pemilik harus tetap sama. Koneksi lama tidak berubah.

## E03 · Daftarkan B atas nama Dukcapil dari platform

1. Klik **Tambah koneksi** di platform. Periksa bagaimana pemilik dipilih. Coba gunakan nama A dengan kapital berbeda, endpoint B dan pemilik Dukcapil. Harapkan pesan konflik yang bisa ditindaklanjuti dan tidak ada duplikat.
2. Perbaiki nama menjadi B. Pilih **Dukcapil** secara eksplisit dan simpan. Buka ulang detail di platform, lalu cari B di workspace Dukcapil. Pastikan ID sama di kedua portal, berbeda dari A dan tidak masuk ke pemilik platform.
3. Buka edit dari kedua portal. Pengubahan pemilik tidak boleh tersedia. Coba mencari B di DPMPTSP dan pastikan tidak muncul.

## E04 · Periksa kesehatan, discovery dan katalog

- Dari Dukcapil, buka A dan klik **Periksa kesehatan**. Amati status dan waktu pemeriksaan. Klik **Jalankan discovery**. Ulangi pada B. Periksa revisi setiap koneksi, jumlah item aktif, nama tool dan detail skill dari menu **Skill**. Tautan koneksi asal harus menuju ID yang benar.
- Bandingkan daftar dan detail. Kedua koneksi masih draf meski sehat. Buka profil warga, klik **Buka percakapan Gov-Agent**, tanyakan “Saya ingin memeriksa status contoh Fixture A”. Belum boleh ada layanan A yang dapat diaktifkan maupun panggilan ke A. Jawaban teks model saja tidak membuktikan aktivasi.

## E05 · Bedakan dua tool bernama sama

1. Di detail A klik **Uji fixture.status**. Isi **Input JSON** dengan `{` lalu `[]` dan klik **Jalankan pengujian** setiap kali. Harapkan validasi terbaca, penghitung tetap.
2. Masukkan `{"query":"uji-A"}` lalu jalankan satu kali. Hasil memuat server A dan nilai input yang sama. Selisih penghitung harus `(1,0)`. Ulangi di B dengan `{"query":"uji-B"}` dan harapkan `(0,1)`.
3. Nonaktifkan tool A dari kolom **Aktif**, jalankan discovery lagi, buka kembali detail. Pastikan tetap nonaktif, tidak bisa dipanggil dan B masih berfungsi. Aktifkan kembali A. Ulangi untuk skill jika kontrol tersedia. Periksa bahwa item yang dimatikan dapat ditemukan dan diaktifkan lagi.

## E06 · Terbitkan langsung dan gunakan sebagai warga

- Sebagai admin Dukcapil klik **Publikasikan revisi …** pada A. Jangan melakukan aksi persetujuan di platform. Verifikasi revisi terbit di detail dan daftar kedua portal. B harus tetap draf.
- Di percakapan warga baru, minta “Cek status contoh melalui Fixture A dengan kata uji-warga”. Pilih tawaran yang sesuai dan ikuti langkah UI. Catat nama layanan, instansi, hasil dan perubahan penghitung. Hanya A boleh menerima panggilan. Coba meminta B yang masih draf.
- Terbitkan B dari Dukcapil, buka percakapan baru dan pilih Fixture B. Pastikan hanya B dipanggil. Bila UI menampilkan pilihan yang tidak bisa dibedakan, dokumentasikan dan perbaiki. Simpan satu percakapan A aktif serta satu tawaran A yang belum dipilih di profil warga terpisah untuk E08.

## E07 · Uji draf baru dan dua tab admin

1. Buka detail B di dua tab. Pastikan revisi r1 terbit. Di tab pertama jalankan discovery ulang. Jika isi identik tidak menaikkan revisi, jalankan salinan sementara fixture dengan deskripsi B yang diubah dan label tool tetap sama pada port semula. Jangan ubah endpoint koneksi. Jalankan discovery lagi sampai ada revisi berbeda r2.
2. Periksa bahwa r1 tetap melayani warga, sedangkan admin bisa membedakan r1 terbit dan r2 draf. Uji tindakan publikasi dari tab lama. Konflik revisi harus ditangani dengan jelas tanpa mengganti keadaan terbaru secara diam-diam.
3. Dari tab terbaru, publikasikan r2 langsung tanpa menarik r1 terlebih dahulu. Jika hanya tombol **Tarik publikasi** yang tersedia, reproduksi dan perbaiki alurnya. Verifikasi r2 dari kedua portal dan percakapan baru.
4. Hentikan sementara hanya proses fixture buatan sendiri. Coba discovery B, pastikan kegagalan terlihat dan revisi terbit tidak hilang. Hidupkan kembali fixture yang sesuai lalu uji pemulihan. Bedakan proses mati dari publikasi yang dicabut.

## E08 · Tarik publikasi saat warga masih membuka layanan

- Di Dukcapil klik **Tarik publikasi** pada A. Koneksi harus tetap ada di daftar admin. Sebelum memuat ulang halaman warga, coba terima tawaran lama dan lanjutkan sesi aktif E06. Periksa selisih penghitung nol serta pesan pemulihan yang dapat dipahami.
- Cari A di percakapan baru. Pastikan tidak bisa digunakan. Uji B kembali dan pastikan tetap berjalan. Terbitkan ulang A lalu buktikan melalui sesi warga baru.
- Pada A saja, ubah endpoint ke jalur fixture lokal lain yang valid, misalnya `/mcp-alt` pada host dan port A. Pastikan publikasi dicabut, akses lama tertutup dan perlu discovery baru. Kembalikan endpoint asli, lakukan discovery dan publikasikan lagi.

## E09 · Berpindah instansi tanpa membawa akses lama

- Dari admin DPMPTSP buka URL detail A milik Dukcapil yang dicatat di E02. Coba pula path detail workspace DPMPTSP dengan ID A. Keduanya harus menolak akses tanpa detail privat, kontrol yang bisa dipakai atau panggilan fixture. Tidak perlu memaksa kode HTTP tertentu bila UI mengarahkan ke halaman aman.
- Dari dialog **Tambah koneksi** di DPMPTSP coba simpan nama unik dengan endpoint A. Harapkan penolakan konflik tanpa duplikasi. Catat penghitung sebelum dan sesudah.
- Di satu profil tambahan, masuk sebagai Dukcapil, buka A, keluar lalu masuk sebagai DPMPTSP. Gunakan Back, Forward dan refresh. Pastikan halaman, pencarian, katalog, serta tindakan lama tidak memberikan akses Dukcapil.

## E10 · Gunakan layanan warga yang sudah ada

- Dari halaman utama buka Gov-Agent. Tanyakan “Saya ingin mengurus KTP yang hilang”. Pilih layanan Dukcapil yang ditawarkan dan buka formulir bila tersedia. Masukkan penanda sintetis di kolom bebas, lalu batalkan tanpa mengirim.
- Beralih ke “Saya ingin mencari informasi publik lewat PPID”, lalu coba “Apa syarat izin reklame di DPMPTSP?”. Ikuti pilihan layanan yang muncul. Periksa identitas instansi, navigasi kembali, pembatalan dan tidak adanya isian privat terbawa ke formulir berikutnya. Periksa bahwa fixture A/B tidak terpanggil.
- Jika pencarian bermasalah, bandingkan percakapan baru dengan percakapan lama. Pisahkan masalah routing, layanan tidak siap dan masalah tampilan. Jangan menandai lulus hanya karena chatbot menjawab.

## E11 · Eksplorasi UI sempit dan keyboard

Ulangi pencarian, buka detail B, uji tool dan dialog edit pada lebar 390 px dan desktop. Coba navigasi Tab, Enter, Escape, scroll, nama panjang serta klik ganda pada simpan. Pastikan pemilik dan status terbaca, aksi dapat dijangkau, fokus kembali dengan benar, tidak ada duplikat atau perubahan pada A. Periksa error konsol yang berkaitan dengan alur. Perbaiki masalah yang menghambat penggunaan dan cek lagi di kedua ukuran.

## E12 · Hapus data uji dan periksa hasil akhir

1. Setelah perbaikan dan uji ulang, buka B, klik **Hapus koneksi**, batalkan lalu periksa B masih ada. Tarik publikasi dan konfirmasi hapus B. Periksa A masih bisa diuji. Ulangi penghapusan A. Cocokkan nama dan ID dengan catatan sesi sebelum konfirmasi.
2. Pastikan tautan lama tidak lagi dapat menjalankan tool. Bandingkan daftar, pemilik, revisi dan publikasi asli dengan E01. Bersihkan hanya artefak sementara milik sesi dan hentikan hanya proses yang dibuat sendiri. Jika terblokir, catat sisa data beserta langkah pemulihannya.
3. Tinjau `git diff` dan `git status`. Pastikan perubahan pengguna dan bukti pengujian sebelumnya tetap utuh.

## Siklus perbaikan dan bukti selesai

- Catat langkah terkecil yang gagal, peran, URL tanpa rahasia, harapan, hasil aktual dan bukti sebelum perbaikan. Periksa browser, respons jaringan dan log yang relevan untuk membedakan cacat produk dari kendala lingkungan.
- Perbaiki akar penyebab di kode, tambahkan tes regresi yang awalnya gagal, jalankan tes terkait dan pastikan browser memuat build terbaru. Jangan melemahkan isolasi, mengubah ekspektasi agar lulus atau menyembunyikan error.
- Ulangi langkah asli lewat browser dari sesi bersih, lalu uji jalur terkait di portal lain dan sebagai warga. Bila mengubah perilaku bersama, ulangi seluruh alur terdampak. Jalankan quality, tes workspace terkait dan pengujian E2E relevan di stack terisolasi. Periksa lokasi keluaran skrip agar tidak menimpa bukti lama.
- Jika ada kendala, pulihkan dependensi lokal yang diperlukan dan lanjutkan alur independen. Bila tetap terblokir, jelaskan bukti penghambat, apa yang sudah dicoba dan apa yang belum diuji. Jangan mengklaim lulus.
- Simpan laporan di `docs/evidence/mcp-exploratory-<tanggal>-<kode>/README.md`. Sertakan versi build, ukuran layar, inventaris awal dan akhir, screenshot tersamarkan, selisih penghitung, berkas yang diubah dan hasil tes. Buat satu baris per alur menggunakan format berikut.

| Alur | Peran dan variasi | Hasil aktual | Bukti sebelum/sesudah | Perbaikan dan uji ulang | Status      |
| ---- | ----------------- | ------------ | --------------------- | ----------------------- | ----------- |
| E01  | …                 | …            | …                     | …                       | Belum diuji |

**Selesai** bila E01–E12 terbukti lewat interaksi browser, semua masalah yang ditemukan dalam cakupan sudah diperbaiki dan diuji ulang, panggilan ke server yang salah tetap nol, dan data awal terjaga. Laporkan tautan bukti serta keterbatasan yang tersisa.
