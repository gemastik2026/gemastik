# Rencana kesiapan skill MCP instansi untuk Gov-Agent

**Status** · Rencana implementasi, 12 Desember 2026

## Hasil yang dituju

- **B · Asisten pelayanan.** Warga dapat bertanya, menyiapkan pengajuan dengan bahasa sehari-hari, memperbaiki data, mengirim setelah memeriksa draf, dan melacak hasilnya. Setiap layanan harus lulus secara mandiri.
- **C · Petugas pelayanan virtual lintas instansi.** Warga dapat menceritakan beberapa kebutuhan sekaligus. Gov-Agent menyusun pilihan layanan, meminta warga menentukan urutan, lalu mendampingi satu layanan pada satu waktu dalam percakapan yang sama.

Target awal mencakup **8 skill pengajuan dan 4 skill baca** pada tiga server MCP. Gunakan [katalog MCP](rencana-katalog-skill-mcp.md), [registry per percakapan](rencana-registry-skill-pelayanan.md), dan [alur persetujuan](rencana-integrasi-mcp-instansi.md) yang sudah ada. MCP instansi tetap menjadi sumber panduan. AI Plane mengatur pencarian, pilihan layanan, izin, dan progres percakapan.

## Titik awal dan risiko

Saat ini PPID menyediakan dua skill. Dukcapil dan DPMPTSP masing-masing menggabungkan tiga pengajuan dalam `layanan-warga`. [Pencarian](../systems/platform/api/src/conversations/agent/skill-runtime.ts) mencocokkan potongan teks pada nama dan deskripsi. Kata “reklame” yang hanya muncul di instruksi tidak membantu warga menemukan layanan sebelum aktivasi.

[Laporan 11 Desember](laporan-acceptance-criteria-mcp-instansi.md) mencatat 20 pemeriksaan lulus pada commit `dcdf457`. [Skrip acceptance](../scripts/acceptance-mcp-instansi.mjs) menyiapkan draf lewat `seedDraft`. Pertahankan tes terfokus itu untuk memeriksa transaksi. Tambahkan pengujian percakapan dari pesan pertama untuk membuktikan pencarian, pemilihan, pengumpulan data, dan pemanggilan tool oleh model pada versi terbaru.

## Katalog sasaran

Nama di bawah adalah identitas layanan yang diusulkan. Pertahankan URI PPID yang sudah berlaku. Untuk skill baru gunakan pola `skill://<instansi>/<layanan>/SKILL.md`. Tampilkan nama layanan yang mudah dibaca warga beserta instansinya.

| Instansi | Layanan                  | Contoh pesan warga                           | Perilaku yang harus terbukti                                                                                                                      |
| -------- | ------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dukcapil | `ktp-elektronik`         | “KTP saya hilang”                            | Pilih `e_ktp`, bedakan baru, hilang, dan perubahan data.                                                                                          |
| Dukcapil | `akta-kelahiran`         | “Anak saya baru lahir”                       | Pilih `birth_certificate`, perjelas pemilik identitas dan bedakan tiga dokumen wajib.                                                             |
| Dukcapil | `pindah-domisili`        | “Mau pindah ke kabupaten lain”               | Pilih `migration`, bedakan alamat asal dan tujuan serta cek cakupan perpindahan.                                                                  |
| Dukcapil | `status-dukcapil`        | “Sudah sampai mana pengajuan KTP saya?”      | Gunakan `dukcapil.get_application_status` tanpa membuat draf pengajuan baru.                                                                      |
| DPMPTSP  | `rekomendasi-penelitian` | “Butuh surat buat KKN”                       | Pilih `research_clearance`, periksa periode kegiatan, surat pengantar, dan proposal.                                                              |
| DPMPTSP  | `izin-reklame`           | “Mau pasang papan iklan”                     | Pilih `advertisement_permit`, bedakan desain reklame dan foto lokasi.                                                                             |
| DPMPTSP  | `izin-tenaga-kesehatan`  | “Saya bidan mau mengurus izin praktik”       | Pilih `health_worker_permit`, petakan profesi dan jelaskan tahap eksternal sesuai respons instansi. Tiket hanya membuktikan penerimaan pengajuan. |
| DPMPTSP  | `status-dpmptsp`         | “Cek izin reklame saya”                      | Gunakan `dpmptsp.get_application_status` dan jelaskan status yang dikembalikan.                                                                   |
| PPID     | `permohonan-informasi`   | “Mau minta salinan laporan anggaran”         | Bedakan pencarian arsip dan permohonan resmi. Tampilkan KTP serta TOR bila dipilih.                                                               |
| PPID     | `keberatan-informasi`    | “Permintaan informasi saya tidak ditanggapi” | Periksa nomor permohonan, konfirmasi jenis keberatan, uji dengan dan tanpa lampiran.                                                              |
| PPID     | `informasi-publik`       | “Ada arsip laporan anggaran?”                | Gunakan `ppid.search_public_information` atau `ppid.get_service_statistics`. Jika arsip kosong, tawarkan permohonan jika relevan.                 |
| PPID     | `status-ppid`            | “Cek nomor keberatan saya”                   | Gunakan `ppid.lookup_status` dan bedakan permohonan induk dengan keberatan.                                                                       |

## Tahap 1 · Siapkan pencarian dan pembatasan akses

- [ ] Isi nama dan deskripsi publik dengan maksud warga, sinonim, dan pembeda antara mengajukan dan mengecek status. Uji frasa, singkatan, dan variasi ejaan. Tambahkan pencocokan per kata dan urutkan berdasarkan relevansi sebelum membatasi hasil. Pertahankan cakupan instansi dan proyeksi metadata publik.
- [ ] Jika hasil ambigu, tanyakan satu pembeda. Contoh “urus surat penelitian” dapat berarti meminta data publik atau mengurus rekomendasi kegiatan. Jika tidak ada layanan yang sesuai, jelaskan batas cakupan tanpa mengarang layanan.
- [ ] Ikat validator dan tool pengiriman ke URI skill yang sama melalui `gov.gemastik/skillUri`. Batasi tool status, arsip, dan statistik ke skill baca terkait. Tentukan penggunaan bersama `list_services` dan `get_requirements` secara eksplisit. Periksa tool tanpa URI karena runtime dapat menganggapnya sebagai tool bersama.
- [ ] Uji akses aktual melalui [loader MCP](../systems/platform/api/src/conversations/agent/agent-mcp.ts) dan [runtime agen](../systems/platform/api/src/conversations/agent/agent-runtime.service.ts). Sebelum aktivasi, model hanya memperoleh metadata layanan publik. Setelah aktivasi, tolak resource atau operasi di luar izin meskipun namanya masih ada dalam riwayat. Pengiriman dan rekonsiliasi hanya dijalankan platform.

**Selesai ketika** pencarian “KTP hilang” menemukan KTP Elektronik, “cek KTP saya sudah jadi belum” menemukan status Dukcapil, dan aktivasi salah satunya tidak membuka operasi khusus yang lain.

## Tahap 2 · Buktikan standar B dengan KTP Elektronik

Gunakan [katalog API Dukcapil](../systems/dukcapil/api/src/integration/catalog.ts) sebagai acuan. Implementasikan satu skill lengkap di [MCP Dukcapil](../systems/dukcapil/mcp-server/src/institution/skill.ts) lebih dahulu dalam lingkungan uji. Terapkan pola yang terbukti ke layanan lain sebelum mengganti katalog lama.

- [ ] Sediakan `SKILL.md` untuk peran, pemicu, batas layanan, pertanyaan klarifikasi, pemetaan jawaban, urutan tool, dan pemulihan. Muat rincian persyaratan, contoh, serta penanganan kesalahan lewat `references/` sesuai kebutuhan. Pastikan discovery, katalog admin, dan `read_skill_resource` menyajikan versi yang sama.
- [ ] Turunkan label, pilihan nilai, format, batas ukuran, dan kewajiban dokumen dari definisi API atau periksa kesetaraannya dengan tes kontrak. Untuk biaya, jangka waktu, atau syarat yang belum tersedia, nyatakan keterbatasan sumber.
- [ ] Pisahkan pertanyaan informasi dari niat mengajukan. Terima beberapa jawaban sekaligus, tanyakan hanya yang masih kurang, dan konfirmasi bila ada konflik. Validasi data sebelum meminta unggahan. Bedakan kesalahan isian dari dokumen yang belum dipilih.
- [ ] Tampilkan isian dalam bahasa warga saat review. Minta persetujuan berbagi hanya untuk berkas terpilih. Edit data atau penggantian berkas membatalkan review lama. Validasi ulang dan perbarui izin jika berkas berubah.
- [ ] Kirim hanya lewat tombol konfirmasi yang sah. Tampilkan bukti dari instansi. Jika respons terputus, periksa hasil dengan kunci idempotensi yang sama bila didukung. Jika belum dapat dipastikan, tampilkan status belum pasti dan cegah pengiriman ganda.

**Percakapan acuan**

| Pesan atau tindakan warga         | Respons yang diharapkan                                                                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “KTP saya hilang, syaratnya apa?” | Tawarkan KTP Elektronik Dukcapil. Setelah aktivasi, jelaskan KK wajib dan surat pendukung opsional sesuai katalog. Belum ada permintaan NIK atau unggahan. |
| “Lanjut, saya mau ajukan”         | Petakan alasan ke `lost`. Kumpulkan nama, NIK, nomor KK, dan alamat yang belum tersedia.                                                                   |
| “Nomor KK yang tadi keliru”       | Perbaiki nomor KK saja. Pertahankan isian valid lainnya dan validasi ulang.                                                                                |
| “Pakai foto kedua”                | Cocokkan berkas dengan lampiran percakapan. Bila ambigu, minta pilihan. Tampilkan nama berkas dan penerima sebelum berbagi.                                |
| Ketik “ya” saat review            | Tidak ada transaksi. Tampilkan cara kembali ke review yang sah.                                                                                            |
| Konfirmasi lewat kartu baru       | Tepat satu transaksi, nomor tiket sesuai hasil instansi. Tawarkan pelacakan bila diminta.                                                                  |

**Selesai ketika** skenario baru, hilang, dan perubahan data lulus lewat chat dari percakapan kosong. Simpan contoh percakapan yang sudah disamarkan sebagai acuan regresi.

## Tahap 3 · Lengkapi katalog dan migrasikan sesi

- [ ] **Dukcapil dan DPMPTSP.** Terapkan pola KTP pada lima pengajuan lainnya dan dua skill status. Sinkronkan [definisi DPMPTSP](../systems/dpmptsp/api/src/applications/domain.ts) dengan [MCP DPMPTSP](../systems/dpmptsp/mcp-server/src/institution/skill.ts). Isi metadata review kedua instansi dengan label dan urutan isian yang sesuai.
- [ ] **PPID.** Lengkapi [panduan dan referensi](../systems/ppid/mcp-server/src/ppid/skill.ts) berdasarkan [kontrak tool](../systems/ppid/mcp-server/src/ppid/server.ts). Selaraskan TOR opsional dengan review. Uji keberatan tanpa berkas agar tetap mencapai review. Pastikan rekonsiliasi keberatan tidak mengambil bukti permohonan induk.
- [ ] **Skill baca.** Utamakan nomor tiket untuk pelacakan. Periksa otorisasi dan pembatasan hasil sebelum mendukung pencarian berdasarkan NIK. Tangani hasil kosong, lebih dari satu hasil, akses ditolak, dan gangguan instansi. Pastikan tidak ada tool pengiriman yang dapat dipakai.
- [ ] **Peralihan.** Petakan draf `layanan-warga` berdasarkan koneksi dan kode layanan atau nama tool yang terverifikasi. Jika ambigu, pertahankan draf dan minta warga memilih ulang. Kedaluwarsakan tawaran serta kartu lama, minta aktivasi baru, lalu validasi ulang. Pertahankan riwayat dan bukti transaksi.
- [ ] Perbarui tes yang mengharuskan dua entri bernama `layanan-warga`. Pindahkan pengujian nama identik pada dua koneksi ke data uji khusus. Uji discovery ulang, penarikan skill lama, perubahan referensi, dan kegagalan sinkronisasi.

**Selesai ketika** ketiga koneksi menampilkan 12 skill sasaran tanpa duplikat lama, admin instansi hanya melihat cakupannya, dan tidak ada kartu sebelum migrasi yang dapat mengirim ulang transaksi.

## Tahap 4 · Bangun kemampuan C di tingkat percakapan

Gunakan [registry layanan](../systems/platform/api/src/conversations/agent/service-registry.service.ts) untuk mempertahankan paling banyak satu skill aktif dan satu tawaran tertunda. Daftar kebutuhan warga dapat memuat beberapa layanan. Setiap item tetap memerlukan pilihan warga sebelum memperoleh akses.

1. **Kenali kebutuhan.** Pisahkan maksud warga, cari kandidat dari katalog publik, lalu jelaskan layanan yang tersedia. Bedakan kebutuhan yang dinyatakan warga dari saran opsional. Jangan menyatakan urutan sebagai kewajiban tanpa sumber instansi.
2. **Sepakati urutan.** Tampilkan ringkasan singkat di chat. Warga dapat memilih, menunda, melewati, atau mengubah urutan. Tawarkan hanya layanan yang dipilih berikutnya.
3. **Simpan progres.** Kaitkan urutan, ID layanan, status langkah, serta referensi draf atau bukti dengan percakapan. Hindari penyalinan NIK, isi dokumen, dan data formulir ke daftar langkah. Bedakan “terkirim” dari “disetujui instansi”.
4. **Beralih dengan aman.** Jika tawaran ditolak, pertahankan layanan aktif. Jika diterima, batalkan akses dan kartu sebelumnya. Jangan meneruskan data pribadi atau berkas ke instansi berikutnya secara otomatis. Minta pilihan dan izin baru.
5. **Lanjutkan setelah jeda.** Pulihkan urutan dari server, periksa ketersediaan layanan dan revisinya, lalu validasi ulang draf yang dipilih. Jika satu instansi gagal merespons, izinkan warga melanjutkan kebutuhan lain tanpa kehilangan progres.

| Skenario uji C                                    | Hasil yang diharapkan                                                                                                                                                  |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Saya mau KKN dan butuh data anggaran desa”       | Tawarkan rekomendasi KKN DPMPTSP dan pencarian arsip PPID. Warga bebas memilih urutan. Jika arsip kosong, minta persetujuan sebelum beralih ke permohonan resmi.       |
| “Saya pindah kabupaten dan ingin ubah alamat KTP” | Kenali dua layanan Dukcapil. Klarifikasi kebutuhan, pisahkan draf, dan jangan menganggap perpindahan sudah disetujui.                                                  |
| “Anak saya baru lahir, sekalian urus KK”          | Tawarkan akta kelahiran. Jelaskan bahwa pengajuan KK tersendiri belum tersedia di katalog ini.                                                                         |
| KTP → izin reklame → kembali ke KTP               | Uji penolakan dan penerimaan perpindahan, muat ulang di tengah alur, lalu coba kartu KTP lama. Draf KTP dapat dilanjutkan dengan validasi baru dan kartu lama ditolak. |

## Tahap 5 · Verifikasi dan keputusan rilis

Jalankan tes kontrak dan runtime setiap kali skill berubah. Untuk penerimaan akhir, gunakan model yang berjalan di `ai-server` dengan koneksi instansi uji dan data sintetis. Mulai dari UI chat atau API publik percakapan. Jangan menyuntikkan draf, keputusan, atau hasil tool ke database untuk pengujian percakapan.

| Cakupan                   | Bukti kelulusan                                                                                                                                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12 skill                  | Setiap skill ditemukan dari minimal tiga variasi pesan warga. Uji juga kebutuhan ambigu, di luar cakupan, dan perbedaan antara pertanyaan syarat dan niat mengajukan.                                      |
| 8 pengajuan               | Masing-masing mencapai satu bukti yang cocok dengan catatan instansi. Uji data kurang, koreksi, dokumen tidak valid bila relevan, pembatalan, dan lanjut setelah muat ulang.                               |
| 4 skill baca              | Hasil cocok dengan respons tool. Hasil kosong dan kegagalan dijelaskan dengan benar. Nol transaksi pengajuan.                                                                                              |
| Persetujuan dan keandalan | Uji penolakan berbagi, pesan “ya”, kartu kedaluwarsa, klik ganda, dua tab, dan respons terputus. Nol pengiriman tanpa persetujuan, maksimal satu transaksi per konfirmasi sah, dan tidak ada bukti rekaan. |
| Lintas layanan            | Keempat skenario C lulus. Periksa log panggilan untuk memastikan tool, resource, dan lampiran hanya diakses sesuai pilihan aktif.                                                                          |

Simpan laporan di `docs/evidence/kesiapan-skill-mcp-<tanggal>/`. Catat commit, model, revisi discovery, pesan uji, hasil yang diharapkan dan aktual, ID operasi uji, jumlah transaksi, serta bukti yang sudah disamarkan. Catat kegagalan dan hasil uji ulang per layanan.

**Keputusan rilis.** Tandai setiap skill sebagai belum diuji, gagal, terblokir, atau lulus. Nyatakan B siap setelah seluruh baris katalog lulus sesuai jenisnya. Nyatakan C siap setelah B dan seluruh skenario lintas layanan lulus. Jika ditemukan kebocoran data, akses lintas layanan tanpa izin, transaksi ganda, atau bukti palsu, hentikan rilis terkait sampai perbaikan dan uji regresi selesai.
