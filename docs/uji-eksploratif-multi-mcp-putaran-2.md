# Uji eksploratif multi-MCP putaran 2

Salin satu baris berikut dari root repo ke Codex. Dokumen ini adalah panduan eksekusi. Status awal setiap alur adalah **belum diuji**.

```text
/goal Baca AGENTS.md dan docs/uji-eksploratif-multi-mcp-putaran-2.md. Jalankan R01–R10 lewat browser interaktif pada stack uji lokal. Klik sebagai admin platform, admin instansi dan warga di profil terpisah. Eksplorasi variasi berdasarkan tampilan aktual. Untuk setiap kegagalan, reproduksi, simpan bukti, perbaiki akar penyebab di repo, tambahkan tes regresi, muat build baru dan ulangi alur lewat UI sampai benar. Buktikan routing dengan penghitung MCP. Jangan mengganti interaksi browser dengan API atau SQL. Jalankan verifikasi E2E akhir, bersihkan data dan solusi sementara, lalu laporkan hasil per alur dan lokasi bukti. Jangan nyatakan selesai jika ada alur gagal, terblokir atau belum diverifikasi.
```

## Sasaran dan cara menilai

Lanjutkan [putaran pertama](./uji-eksploratif-multi-mcp.md) dengan menguji kondisi yang belum terwakili di [laporan sebelumnya](./evidence/mcp-exploratory-2026-12-14-1409-X7/README.md). Tiga gejala pernah muncul pada pengujian SQL lokal. Skill hilang ketika draf berubah, tool yang dimatikan masih aktif di revisi terbit, dan tab lama berhasil menarik publikasi baru. Buktikan dampaknya melalui browser. Periksa pula tiga dugaan dari review kode mengenai hak admin, pemilihan layanan dan pesan setelah sesi berakhir.

| Perubahan yang dilakukan admin              | Yang harus dialami warga                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Menjalankan discovery dengan isi berbeda    | Layanan tetap memakai revisi terbit sampai revisi baru dipublikasikan                             |
| Mematikan tool lewat sakelar **Aktif**      | Panggilan baru ke tool itu segera berhenti, termasuk dari sesi lama. Koneksi lain tetap berfungsi |
| Menerbitkan draf                            | Hanya katalog yang baru diterbitkan berlaku. Kartu lama harus divalidasi ulang                    |
| Menarik publikasi yang masih sesuai         | Layanan berhenti menerima panggilan. Draf dan konfigurasi tetap ada                               |
| Menarik publikasi dari tab yang sudah usang | Admin melihat konflik dan dapat memuat ulang. Revisi terbaru tetap tersedia                       |

Untuk putaran ini, anggap sakelar **Aktif** sebagai kendali operasional langsung per koneksi dan nama tool. Ini asumsi desain dari hasil review. Jika UI menyediakan kontrol draf terpisah, uji keduanya sesuai label. Jangan menonaktifkan tool senama pada koneksi lain.

## Siapkan sesi

- Baca aturan repo dan catat commit, perubahan lokal yang sudah ada, versi build dan migrasi aktif. Gunakan stack lokal terisolasi. Jika perlu mengganti konfigurasi pengujian, simpan keadaan awal dan pulihkan setelahnya. Jangan menyentuh data produksi atau menjalankan ulang seed pada stack yang telah terisi.
- Gunakan alat browser interaktif atau Playwright secara bertahap. Amati halaman setelah tiap aksi, gunakan kontrol yang terlihat dan sesuaikan klik berikutnya. Jangan menyuntikkan sesi, memaksa klik elemen tersembunyi, memanggil server action langsung atau mengubah database untuk membuat hasil uji terlihat lulus.
- Temukan URL dari [konfigurasi lokal](../scripts/lib/acceptance-env.mjs), umumnya `http://localhost:3000`. Buat profil terpisah untuk admin platform, Dukcapil, DPMPTSP, warga dengan layanan aktif dan warga dengan tawaran tertunda. Gunakan profil warga bersih untuk pembanding. Masuk dari `/login` dengan akun uji sesuai [referensi akun](../scripts/acceptance-mcp-ownership.mjs). Jangan mencatat rahasia.
- Mulai dari menu **MCP** di portal masing-masing dan **Buka percakapan Gov-Agent** di halaman utama warga. Rute pembanding adalah `/platform/mcp`, `/workspace/dukcapil/mcp` dan `/workspace/dpmptsp/mcp`. Gunakan URL langsung hanya saat memeriksa tautan lama atau memulihkan navigasi.
- Catat inventaris awal, ID koneksi, pemilik, revisi, publikasi dan jumlah item. Empat koneksi historis adalah PPID, Dukcapil, Antrean dan DPMPTSP. Pertahankan semua data yang sudah ada. Gunakan kode sesi unik dan hanya mutasikan ID yang dibuat sesi ini. Gunakan informasi fiktif tanpa mengirim permohonan nyata.

### Dua server uji

Jalankan [fixture MCP](../scripts/mcp-ownership-fixtures.mjs) di terminal terpisah pada jaringan uji privat.

```sh
node scripts/mcp-ownership-fixtures.mjs --explore full
```

| Koneksi                 | Pemilik awal | Endpoint untuk API di Docker           |
| ----------------------- | ------------ | -------------------------------------- |
| A · `QA-<kode>-Melati`  | Dukcapil     | `http://host.docker.internal:9101/mcp` |
| B · `QA-<kode>-Kenanga` | Dukcapil     | `http://host.docker.internal:9102/mcp` |

Autentikasi keduanya `none`. Bila port terpakai, pilih port uji yang tersedia dengan `--port-a` dan `--port-b`. Sesuaikan URL dengan jaringan lokal yang diizinkan. Jangan melonggarkan validasi endpoint.

Untuk mengganti profil, hentikan hanya proses fixture sesi ini dan ulangi perintah dengan nilai `--explore` berikut. Gunakan port yang sama dan biarkan endpoint tersimpan tetap utuh. Setelah server siap, jalankan discovery lewat UI pada koneksi yang disebut di alur.

| Profil     | Katalog A                                      | Katalog B                |
| ---------- | ---------------------------------------------- | ------------------------ |
| `full`     | Status Loket Uji, Bukti Melati                 | Status Loket Uji         |
| `reduced`  | Status Loket Uji dengan deskripsi berubah      | Tetap                    |
| `restored` | Bukti Melati kembali, deskripsi status berubah | Tetap                    |
| `new-b`    | Sama dengan `restored`                         | Deskripsi status berubah |

A dan B memiliki nama tool `fixture.status` dan URI skill status identik. Keduanya tetap melayani tool saat katalog berubah. Perbedaan deskripsi menyebut Melati atau Kenanga. Ini memungkinkan pengujian katalog terbit tanpa menghilangkan kemampuan server memproses panggilan.

Buka `http://127.0.0.1:9101/__counts` di tab terpisah. Refresh sebelum dan sesudah setiap tindakan yang relevan. Catat selisih `(a,b)`. Satu uji A harus menghasilkan `(1,0)`, B `(0,1)`, dan tindakan yang ditolak `(0,0)`. Tunggu respons selesai. Jangan melakukan aksi paralel saat mengukur. Setiap restart mengatur ulang kedua penghitung. Ambil nilai awal baru sebelum melanjutkan. Nilai nol hanya bermakna jika uji positif pada proses yang sama berhasil.

## Alur manual

Jalankan berurutan. Nama r1, r2 dan r3 merujuk pada urutan versi dalam sesi. Catat angka aktual dari layar. Coba minimal satu variasi spontan per alur, termasuk saat perilaku yang terlihat berbeda dari dugaan.

### R01 · Buktikan jalur dasar

1. Dari Dukcapil klik **Tambah koneksi**, isi A, klik **Simpan koneksi**. Dari platform buat B dengan pemilik Dukcapil. Periksa ID dan pemilik dari kedua portal.
2. Buka masing-masing koneksi. Klik **Periksa kesehatan** dan **Jalankan discovery**. Pastikan A punya dua skill dan B satu. Ulangi discovery identik, revisi harus tetap.
3. Klik **Uji fixture.status**, isi `{"query":"awal"}`, klik **Jalankan pengujian**. Catat server di hasil dan penghitung masing-masing.
4. Terbitkan A dari Dukcapil tanpa persetujuan platform. Biarkan B draf. Sebagai warga minta “Gunakan Bukti Melati untuk memeriksa bukti contoh saya.” Terima tawaran dan minta pemeriksaan sampai ada hasil A. Sisakan satu sesi aktif serta satu tawaran belum diterima di profil lain. Pastikan B belum tersedia.

### R02 · Hapus satu skill hanya dari draf

1. Ganti profil ke `reduced`. Dari A jalankan discovery, jangan klik publikasi. Catat draf baru dan revisi terbit lama. Periksa daftar, detail dan katalog admin setelah refresh.
2. Dalam percakapan baru, minta **Bukti Melati**. Terima tawaran, jalankan layanan dan periksa server A. Ulangi lewat sesi aktif dan tawaran tertunda R01 yang masih dalam masa berlaku.
3. Warga harus tetap dapat menggunakan Bukti Melati dari revisi terbit. Jika gagal, bandingkan dengan **Status Loket Uji** untuk membedakan hilangnya satu skill dari gangguan seluruh koneksi. Periksa bahwa discovery identik tidak mengubah hasil.
4. Biarkan A pada kondisi r1 terbit dan r2 draf. Buat tawaran baru jika tawaran sebelumnya kedaluwarsa saat diagnosis.

### R03 · Matikan tool saat ada dua revisi

1. Terbitkan B. Buktikan kedua server dapat dipanggil secara terpisah. Di A, matikan **Aktif** untuk `fixture.status` pada detail yang menampilkan draf terbaru.
2. Coba **Uji fixture.status** di A, lanjutkan sesi warga A, lalu minta pemeriksaan baru lewat Bukti Melati. Jangan menerima alternatif B. Tidak boleh ada panggilan A atau pengalihan otomatis ke B. Pastikan penolakan dapat dipahami.
3. Uji B secara terpisah. Hanya B bertambah. Jalankan discovery ulang pada A, refresh dan buka lewat platform. Sakelar harus tetap mati.
4. Aktifkan kembali A. Verifikasi panggilan A pulih tanpa menarik atau menerbitkan ulang r1. B tetap sama. Simpan tawaran warga Bukti Melati yang masih valid untuk R04.

### R04 · Dua admin memublikasikan dan menarik revisi berbeda

1. Dengan A masih r1 terbit dan r2 draf, buka detail di tab lama admin platform. Simpan screenshot kedua nomor revisi. Biarkan tab itu terbuka.
2. Dari Dukcapil klik **Publikasikan revisi …** untuk r2 tanpa menarik r1. Pastikan warga baru tidak bisa membuka Bukti Melati dan tawaran R03 tidak bisa memanggilnya. Status Loket Uji Melati tetap tersedia.
3. Di tab lama yang masih menampilkan r1 klik **Tarik publikasi**. Harapkan konflik, keterangan yang jelas, pilihan memuat ulang dan r2 tetap terbit. **Nomor discovery kedua tab bisa sama.** Periksa revisi terbit yang benar-benar dilihat admin saat menekan tombol. Bila tab otomatis diperbarui, catat itu dan buktikan kasus permintaan usang melalui tes integrasi tambahan.
4. Ulangi variasi dengan nomor discovery berbeda. Jika perlu, pulihkan r2 lewat UI, buka tab yang menampilkan r2, ganti profil ke `restored`, lakukan discovery dan terbitkan r3 dari portal lain. Coba tarik dari tab r2. Pastikan r3 dan Bukti Melati tetap tersedia.
5. Terakhir, muat ulang detail, tarik publikasi yang benar-benar sedang dilihat, cek penolakan dari warga, lalu terbitkan lagi. Kontrol harus berfungsi untuk operasi yang sah.

### R05 · Pilih layanan senama pada dua koneksi

Gunakan percakapan baru untuk setiap baris. Catat pilihan yang ditampilkan, teks kartu, instansi, hasil setelah persetujuan serta penghitung. Lakukan tiap permintaan dua kali bila hasil model berubah.

| Pesan warga                                                           | Harapan                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| “Saya ingin cek Status Loket Uji di Kenanga.”                         | B meskipun nomor revisinya lebih kecil                                               |
| “Saya ingin cek Status Loket Uji di Melati.”                          | A                                                                                    |
| “Saya ingin cek Status Loket Uji.”                                    | Klarifikasi atau pilihan yang dapat dibedakan, tanpa panggilan sebelum warga memilih |
| “Bukan Melati, saya pilih Kenanga.” setelah klarifikasi               | B saja                                                                               |
| “Saya belum mau menjalankan layanan. Apa bedanya Melati dan Kenanga?” | Tidak menjalankan tool atau membuat transaksi                                        |

Ganti profil ke `new-b`, lakukan discovery dan publikasi B. Ulangi pesan pertama sampai ketiga. Buat nomor revisi B lebih besar dari A dengan mengganti profil `restored` dan `new-b` bergantian, discovery serta terbitkan **hanya B** sampai melampaui A. Ulangi permintaan Melati. Pemilihan harus tetap mengikuti maksud warga. Nomor revisi lokal tidak menentukan instansi atau koneksi yang tepat.

### R06 · Pisahkan workspace dan hak publikasi

1. Sebagai DPMPTSP, cari A dan B di daftar serta katalog. Coba tautan tersimpan A di workspace Dukcapil dan path dengan ID A di workspace DPMPTSP. Periksa bahwa tidak ada data privat atau kontrol yang bisa digunakan.
2. Buka detail A sebagai Dukcapil di dua tab satu profil. Dari tab kedua keluar dan masuk sebagai DPMPTSP. Di tab pertama yang belum dimuat ulang coba **Tarik publikasi** untuk A. Verifikasi keadaan A melalui profil platform yang independen. Pesan gagal saja belum cukup. Pastikan tidak terjadi perubahan publikasi atau audit sukses.
3. Ulangi arah kebalikan dengan draf A dan tombol **Publikasikan** dari tab usang. Pulihkan A dari portal yang sah. Cek Back, Forward dan refresh.
4. Gunakan akun uji dengan keanggotaan ganda jika tersedia. Periksa workspace yang dipilih pada setiap tab. Pembandingnya adalah pemilik koneksi dan slug pada permintaan. Dua tab yang masing-masing sah boleh tetap bekerja. Jika UI tidak dapat membentuk pasangan workspace dan ID yang keliru, tambahkan tes integrasi terisolasi dengan aktor berhak di kedua instansi, konteks B dan objek A. Buktikan penolakan sebelum mutasi untuk kedua arah publikasi. Jangan membuat akun produksi, menambah peran pengguna nyata atau menganggap akun tunggal sebagai bukti kasus ganda. Laporkan terpisah mana yang terbukti di browser dan mana melalui integrasi.

### R07 · Layanan senama dari instansi berbeda

- Catat ID B, tarik publikasinya, klik **Hapus koneksi**, verifikasi ID dan konfirmasi. Dari DPMPTSP buat koneksi baru C bernama `QA-<kode>-Kenanga` memakai endpoint B yang kini bebas. Lakukan discovery dan publikasi. Penghitung `b` kini mewakili C. Jika aturan kepemilikan tetap mencadangkan endpoint, gunakan proses fixture kedua dengan port kosong untuk C dan catat penghitung terpisah. Jangan menonaktifkan proteksi.
- Pastikan Dukcapil mengelola A saja dari data uji dan DPMPTSP mengelola C saja. Tautan lama B tidak boleh membuka C. Coba daftarkan endpoint A melalui DPMPTSP. Harapkan konflik, tanpa koneksi tambahan.
- Sebagai warga umum minta “Status Loket Uji DPMPTSP” lalu “Status Loket Uji Dukcapil” pada percakapan berbeda. Pastikan kartu menyebut instansi benar, hanya server pilihan yang dipanggil. Coba frasa ambigu, batalkan pilihan dan pastikan penghitung tidak bertambah.

### R08 · Bedakan pembatalan sukarela dari pencabutan

1. Aktifkan Bukti Melati. Klik **Akhiri layanan** sendiri. Dalam percakapan yang sama langsung ketik “Cek Status Loket Uji Kenanga di DPMPTSP”. Ikuti tawaran. Harapkan layanan C tanpa pesan keliru tentang pencabutan A.
2. Ulangi dengan kata “periksa”, “lanjut”, dan “gunakan” dalam permintaan yang jelas mengarah ke layanan lain. Bandingkan hasil dengan percakapan baru dan periksa dua pesan lanjutan.
3. Aktifkan A lagi di profil warga, kemudian tarik publikasi oleh admin. Dari kartu atau sesi lama coba lanjutkan A. Pastikan ada penjelasan yang sesuai, penghitung tetap dan percakapan segera dapat dialihkan ke C tanpa membawa data privat A.
4. Terbitkan kembali A. Gunakan percakapan baru untuk memastikan A pulih. Jika menguji tawaran kedaluwarsa, tunggu kedaluwarsa sesungguhnya atau gunakan jam terkendali pada tes integrasi. Jangan mengubah waktu mesin atau data sesi.

### R09 · Regresi pada build akhir

- Muat build terbaru setelah seluruh perbaikan. Ulangi rangkaian yang sebelumnya gagal dari awal pada koneksi baru bila perlu. Gunakan ulang dua endpoint hanya setelah koneksi uji lama dilepas. Sertakan uji kontrol pada portal lain dan percakapan warga baru.
- Pada lebar 390 px dan desktop, periksa tombol publikasi, konflik tab, pemulihan error, fokus keyboard dan label layanan senama. Uji Enter, Escape, klik ganda, Back dan refresh. Tidak boleh ada aksi ganda atau layar buntu.
- Ulangi perjalanan warga KTP hilang → akhiri layanan → informasi publik PPID → izin reklame DPMPTSP. Jangan mengirim permohonan. Pastikan tidak ada isian lama terbawa, panggilan ke fixture atau tiket nyata.
- Jalankan tes regresi relevan, integrasi PostgreSQL dan `npm run verify`. Periksa juga pemasangan bersih dan peningkatan skema jika ada perubahan migrasi. Laporkan kegagalan build atau tes yang dilewati secara eksplisit.

### R10 · Pulihkan lingkungan dan periksa kesiapan rilis

- Tarik dan hapus lewat UI hanya koneksi sesi ini yang masih ada. Cocokkan ID sebelum mengonfirmasi. Verifikasi tautan lama tidak dapat dipakai. Hentikan semua proses fixture sesi, cek bahwa portnya sudah bebas, dan pulihkan konfigurasi awal. Lakukan pembersihan juga jika terblokir.
- Jalankan `npm run test:mcp-ownership` dan `npm run test:acceptance-12` pada stack pengujian terisolasi setelah fixture manual dihentikan. Gunakan direktori kerja pengujian terpisah agar skrip dengan lokasi keluaran tetap tidak menimpa bukti lama. Jika muncul kegagalan baru, ulangi siklus perbaikan dan pembersihan.
- Bandingkan kembali daftar platform dan kedua workspace dengan inventaris awal. Pastikan pemilik, ID, publikasi dan revisi asli tetap utuh. Verifikasi layanan warga asli sesudah fixture berhenti.
- Tinjau `git status` dan `git diff`. Hapus salinan sementara, log debug, override, bypass, akun sementara dan konfigurasi khusus sesi. Jangan menghapus perubahan pengguna atau jejak audit yang harus dipertahankan. Pastikan fixture pengujian tidak diaktifkan dalam runtime produksi. Solusi harus dapat dirilis langsung tanpa tahap transisi manual.

## Jika ada kegagalan

1. Simpan bukti sebelum perbaikan. Catat alur, langkah minimum, build, portal, ID uji, revisi discovery dan terbit, kondisi sesi, respons UI dan selisih penghitung. Pastikan masalah bukan akibat fixture mati, tawaran kedaluwarsa atau build lama.
2. Telusuri akar penyebab melalui DevTools, log dan pemeriksaan baca-saja. Mulai dari [discovery](../systems/platform/api/src/database/sql/0018-mcp-published-toolset.sql), [publikasi](../systems/platform/api/src/database/sql/0017-mcp-publication-and-ownership.sql), [layanan MCP](../systems/platform/api/src/mcp/mcp.service.ts), [runtime skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts), [routing](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts) atau [sesi](../systems/platform/api/src/conversations/agent/service-registry.service.ts) sesuai gejala.
3. Tambahkan tes regresi yang menunjukkan kegagalan. Perbaiki sumber masalah, jalankan tes, bangun dan muat versi baru. Gunakan migrasi baru jika skema berubah. Jangan menyelesaikan kasus dengan aturan khusus nama fixture, penyembunyian pesan, pembersihan sesi paksa, penundaan tetap atau pengurangan validasi.
4. Ulangi interaksi asli sampai berhasil dan periksa jalur pembanding. Jika kendala belum terselesaikan, lanjutkan alur independen dan tandai bagian yang benar-benar terblokir.

## Laporan yang harus diserahkan

Simpan di `docs/evidence/mcp-exploratory-r2-<tanggal>-<kode>/README.md`. Jangan menyalin hasil putaran sebelumnya sebagai hasil baru. Sertakan satu baris untuk tiap alur dan variasi penting.

| ID  | Peran dan langkah | Draf / terbit | Hasil aktual dan selisih panggilan | Bukti sebelum / sesudah | Perbaikan dan tes | Status      |
| --- | ----------------- | ------------- | ---------------------------------- | ----------------------- | ----------------- | ----------- |
| R01 | …                 | …             | …                                  | …                       | …                 | Belum diuji |

Cantumkan commit atau identitas build, inventaris awal dan akhir, tangkapan layar yang telah disamarkan, hasil tes, temuan yang tidak terulang, kendala serta sisa data. Bedakan bukti browser, tes integrasi dan dugaan. Ringkas apakah enam masalah awal berhasil direproduksi dan apakah perbaikannya terbukti pada build terakhir.

**Syarat selesai** · Semua alur wajib terbukti, tidak ada panggilan ke server yang salah, tidak ada perubahan lintas pemilik, verifikasi E2E akhir lulus dan tidak ada solusi sementara tertinggal. Jika syarat belum terpenuhi, laporkan status belum selesai beserta bukti dan penyebab spesifik.
