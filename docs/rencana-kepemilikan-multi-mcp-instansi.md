# Rencana implementasi kepemilikan dan publikasi banyak MCP per instansi

**Status** · Rencana implementasi, 14 Desember 2026. Semua kotak tugas di bawah adalah pekerjaan yang perlu diverifikasi saat implementasi.

## Keputusan produk

- Satu instansi boleh memiliki banyak koneksi MCP. Setiap koneksi instansi punya tepat satu pemilik dan muncul di daftar MCP pemiliknya sejak disimpan, termasuk ketika belum dipublikasikan atau sedang bermasalah.
- Admin instansi dapat langsung memublikasikan dan menarik publikasi miliknya. Tidak ada antrean persetujuan, peninjau platform, atau izin tambahan dari instansi lain.
- Instansi B tidak bisa melihat konfigurasi, menguji, memasang, atau menjalankan MCP milik A. Tidak ada fitur berbagi, pemberian akses lintas instansi, atau pengalihan lewat alias platform.
- Admin platform tetap dapat mengelola seluruh koneksi melalui portal platform dan mendaftarkan MCP atas nama instansi. Identitas pembuat dicatat terpisah dari pemilik.

**Asumsi desain.** Publikasi dilakukan dengan tombol **Publikasikan** setelah discovery berhasil. Discovery sendiri tidak langsung membuka layanan ke warga. Percakapan warga umum tetap bisa menemukan layanan publik dari berbagai instansi. Saat warga memilih layanan, hanya operasi milik koneksi layanan itu yang tersedia. Percakapan dalam konteks instansi hanya bisa menggunakan MCP instansi tersebut. MCP utilitas milik platform tetap terpisah dan tidak menjadi cara untuk mengakses MCP instansi.

**Contoh hasil di lingkungan uji**

| Pemilik  | Koneksi                 | Terlihat di daftar admin | Layanan tersedia bagi warga   |
| -------- | ----------------------- | ------------------------ | ----------------------------- |
| PPID     | PPID                    | PPID dan platform        | Setelah publikasi             |
| Dukcapil | Dukcapil                | Dukcapil dan platform    | Setelah publikasi             |
| Dukcapil | Antrean (fixture kedua) | Dukcapil dan platform    | Dapat dipublikasikan terpisah |
| DPMPTSP  | DPMPTSP                 | DPMPTSP dan platform     | Setelah publikasi             |

Fixture kedua hanya untuk pembuktian. Tidak perlu memecah server yang melayani 12 layanan saat ini.

## Titik awal yang sudah diperiksa di repo

| Area        | Temuan dan konsekuensi                                                                                                                                                                                                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database    | `0001-baseline.sql` sudah memiliki `owner_scope`, `institution_id`, indeks unik per instansi pada `lower(name)`, dan trigger `mcp_connections_owner_immutable`. Pertahankan relasi 1:N dan larangan pindah pemilik lewat edit biasa.                                                                                                         |
| Registrasi  | [Seed saat ini](../scripts/seed-mcp-connections.mjs) menggunakan portal platform tanpa `institutionId`, hanya memeriksa 100 entri pertama dan mencocokkan nama. [Bootstrap](../systems/platform/api/src/bootstrap/run-bootstrap.ts) dapat membuat `PPID Adapter` atas nama instansi. Periksa data aktual sebelum menyimpulkan ada duplikasi. |
| Pengelolaan | [Controller MCP](../systems/platform/api/src/mcp/mcp.controller.ts) dan [form koneksi](../systems/platform/web/components/mcp/connection-form.tsx) sudah membedakan portal platform dan workspace. Gunakan kembali alur ini.                                                                                                                 |
| Discovery   | `replace_mcp_discovery_v2` di `0009` mengaktifkan kembali item hasil discovery. Dua koneksi satu instansi dapat menghasilkan `qualified_name` yang sama karena formatnya hanya slug dan nama tool.                                                                                                                                           |
| Percakapan  | [Pencarian skill](../systems/platform/api/src/conversations/agent/skill-runtime.ts), SQL penawaran di `0011`, dan [pemuatan MCP](../systems/platform/api/src/conversations/agent/agent-mcp.ts) mengecek cakupan di tempat berbeda. Percakapan global dapat memuat banyak koneksi sebelum pembatasan tool.                                    |

## 1. Inventaris dan pengujian awal

- [ ] Jalankan inventaris baca-saja per lingkungan. Catat ID koneksi, nama, pemilik aktual, slug tujuan, sidik endpoint, revisi, jumlah tool dan skill aktif, serta referensi sesi, formulir, penawaran dan operasi tertunda. Jangan mengekspor token atau isi formulir.
- [ ] Siapkan pemetaan eksplisit untuk PPID, Dukcapil dan DPMPTSP dari konfigurasi lingkungan ke ID instansi aktif. Verifikasi akun admin dan keanggotaannya. Buat instansi dan akun uji yang belum ada melalui alur provisioning di stack terisolasi.
- [ ] Bedakan koneksi yang sudah benar, koneksi platform yang harus dipindah, utilitas platform asli, koneksi yang belum ada dan konflik. Periksa khusus `PPID Adapter` dan `PPID` dengan endpoint sama. Konflik harus dilaporkan tanpa menimpa salah satu koneksi.
- [ ] Rekam hasil 12 layanan awal dan tulis tes regresi untuk salah pemilik, dua koneksi dalam satu instansi, serta penolakan lintas instansi sebelum mengubah perilaku.

**Kriteria selesai** · Setiap koneksi lama memiliki keputusan dan ID tujuan yang bisa diperiksa. Tidak ada pemetaan berdasarkan kemiripan nama.

## 2. Model publikasi dan migrasi database

Lokasi kerja di [SQL platform](../systems/platform/api/src/database/sql/) dan [daftar migrasi](../systems/platform/api/src/database/migrations/migrations.ts). Tambahkan migrasi baru setelah `0016` tanpa menyunting riwayat migrasi.

- [ ] Tambahkan `published_revision` nullable, `published_at` dan `published_by` pada koneksi. Publikasi berlaku hanya jika revisi terbit sama dengan `discovery_revision` yang valid. Simpan riwayat tindakan dalam audit. Koneksi baru mulai sebagai draf. Kesehatan tetap menggunakan `status` yang sudah ada.
- [ ] Terapkan perubahan publikasi secara transaksional dengan kunci baris, verifikasi peran, pemilik, instansi aktif dan revisi yang dilihat admin. Tolak publikasi tanpa discovery valid. Permintaan berulang untuk keadaan yang sama aman diulang.
- [ ] Pisahkan pilihan admin untuk menonaktifkan tool atau skill dari hilangnya item saat discovery. Pertahankan pilihan itu berdasarkan ID koneksi dan nama tool atau URI skill. Item baru yang belum ditinjau tidak boleh otomatis masuk ke revisi publik.
- [ ] Gunakan pasangan `connection_id` dan identitas item untuk lookup, izin, cache dan dispatch. Audit pemakaian `qualified_name` dan perbarui pembentuknya saat discovery, migrasi dan perubahan slug jika dipakai sebagai pengenal unik. Pertahankan nama tool asli saat memanggil server.
- [ ] Tambahkan fungsi atau view bersama untuk menyaring koneksi yang boleh dipakai runtime. Gunakan kembali di pencarian, pembuatan dan penerimaan tawaran, pemuatan skill dan eksekusi. Pisahkan kebijakan ini dari akses pengelolaan draf.

| Peristiwa                                | Dampak                                                                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Simpan koneksi                           | Langsung muncul di daftar pemilik sebagai draf                                                                                                       |
| Discovery berhasil                       | Revisi baru siap dipublikasikan. Tampilkan peringatan sebelum mengganti revisi terbit. Jika isi efektif identik, pertahankan revisi dan publikasinya |
| Discovery gagal                          | Jangan menimpa katalog terakhir yang berhasil. Tampilkan gangguan kesehatan terpisah                                                                 |
| Publikasikan                             | Revisi langsung dapat digunakan sesuai skill dan tool aktif tanpa persetujuan platform                                                               |
| Tarik publikasi                          | Hentikan penawaran dan panggilan baru, termasuk dari sesi lama. Riwayat tetap tersedia                                                               |
| Ubah endpoint atau identitas autentikasi | Batalkan publikasi dan wajibkan discovery ulang sebelum penerbitan kembali                                                                           |
| Nonaktifkan instansi                     | Tolak seluruh pemakaian MCP instansi itu walaupun revisinya pernah terbit                                                                            |

**Kriteria selesai** · Dua koneksi dengan nama tool dan URI skill identik tidak saling memengaruhi. Perubahan kesehatan tidak mengubah keputusan penerbitan.

## 3. API pengelolaan dan registrasi otomatis

- [ ] Di `systems/platform/api/src/mcp/`, gunakan cakupan admin dari sesi dan slug workspace untuk semua mutasi. Tolak pemilik lain dalam payload. Portal platform harus menyatakan pilihan pemilik secara eksplisit. Perbarui pemanggil lama agar kelalaian mengirim ID tidak lagi menghasilkan MCP platform.
- [ ] Pertahankan rute `/workspaces/:slug/mcp` dan `/platform/mcp`. Tambahkan `PUT /connections/:id/publication` di kedua rute, dengan `published` dan `expectedDiscoveryRevision`. Kembalikan pemilik, revisi dan status publikasi terkini. Gunakan 403 untuk peran yang tidak berhak, 404 untuk objek di luar cakupan dan 409 untuk konflik revisi.
- [ ] Periksa daftar, detail, katalog, hitungan, editor agent, tes koneksi, tes tool, discovery, aktivasi, ubah dan hapus. Pastikan ID tool atau skill cocok dengan ID koneksi di URL. Batasi pengujian draf pada admin yang berhak. Pertahankan proteksi operasi transaksi dan audit.
- [ ] Lindungi endpoint MCP instansi yang terdaftar agar tidak dapat didaftarkan kembali oleh instansi lain atau sebagai alias platform. Gunakan pemetaan endpoint resmi dan kredensial per server. Tangani alias host internal dan eksternal yang diketahui. Jangan mengandalkan perbandingan string URL sebagai satu-satunya kontrol.
- [ ] Ubah seed menjadi daftar koneksi per slug. Resolusi slug melalui `/platform/institutions`, lalu kirim `institutionId` saat membuat koneksi. Cari berdasarkan pemilik dan identitas koneksi dengan paginasi lengkap. Verifikasi endpoint dan pemilik dari respons sebelum discovery. Hentikan jika pemilik tidak ditemukan, nonaktif atau ambigu.
- [ ] Selaraskan bootstrap dan seed agar satu endpoint PPID memakai satu ID kanonis. Seed ulang melewati konfigurasi identik tanpa membuat revisi baru. Pisahkan publikasi fixture uji secara eksplisit agar seed rutin tidak menerbitkan ulang koneksi yang sudah ditarik admin.

**Kriteria selesai** · Seed dua kali menghasilkan ID, revisi dan status publikasi yang sama. Koneksi kedua bisa ditambahkan tanpa mengganti koneksi pertama.

## 4. Isolasi runtime GovAgent

- [ ] Bedakan konteks warga global, workspace terverifikasi dan konteks tidak valid. Jangan mengubah kegagalan resolusi workspace menjadi akses global. Daftar global hanya memuat metadata layanan publik untuk pencarian.
- [ ] Di `skill-runtime.ts`, `create_agent_service_offer` dan `decide_agent_service_offer`, cocokkan pemilik, status publikasi, revisi aktif serta konteks percakapan. Tolak tawaran lama ketika salah satu syarat berubah.
- [ ] Di `agent-runtime.service.ts` dan `agent-mcp.ts`, ambil hanya koneksi dari skill aktif yang telah divalidasi. Izin eksekusi selalu memuat ID koneksi dan nama tool. Jangan mengirim kredensial atau daftar koneksi lain ke model. Jangan beralih ke tool senama di server lain saat terjadi kegagalan.
- [ ] Terapkan validasi yang sama di `conversations.service.ts`, `mcp-app-session.service.ts`, `form-drafts.service.ts`, pengiriman ulang, konfirmasi transaksi dan pekerjaan tertunda. Periksa ulang sebelum panggilan keluar. Jangan menjalankan ulang transaksi yang hasilnya belum diketahui.
- [ ] Ketika warga beralih layanan, tutup izin lama. Jangan teruskan formulir, lampiran, hasil tool atau konteks privat dari instansi A ke MCP B. Pertahankan integrasi pengetahuan di luar cakupan perubahan ini.
- [ ] Periksa kontrak AI Plane dan jejak panggilan pada uji lintas komponen. Pembatasan wajib ditegakkan oleh platform meski model meminta tool di luar izin.

**Kriteria selesai** · Permintaan terlarang menghasilkan nol panggilan ke server tujuan, termasuk melalui kartu lama, formulir dan sesi percakapan yang masih terbuka.

## 5. Antarmuka admin

- [ ] Perbarui [komponen MCP](../systems/platform/web/components/mcp/) dan query terkait. Daftar workspace menampilkan seluruh koneksi milik instansi, jumlah tool dan skill per koneksi, kesehatan, publikasi dan waktu pemeriksaan terakhir. Pertahankan pencarian dan paginasi.
- [ ] Tampilkan pemilik terkunci di workspace. Pada portal platform, wajibkan pilihan instansi atau platform saat membuat koneksi dan sediakan filter pemilik. Pemilik tidak bisa diubah lewat formulir edit.
- [ ] Sediakan alur **Tambah MCP → Simpan → Uji koneksi → Discovery → Publikasikan**. Tampilkan ringkasan revisi dan dampak discovery ulang. Beri tindakan **Tarik publikasi** tanpa menghapus konfigurasi. Tidak ada tombol atau status menunggu persetujuan.
- [ ] Segarkan daftar, detail, katalog dan hitungan setelah mutasi. Kunci cache berdasarkan portal, instansi dan ID koneksi. Tampilkan pesan yang jelas jika koneksi gagal, nama bentrok atau revisi berubah di tab lain.

**Kriteria selesai** · Admin Dukcapil bisa memublikasikan koneksi kedua dari browser dan melihatnya tersedia bagi warga tanpa login admin platform.

## 6. Pemindahan data lama dan rilis

1. Uji migrasi dan pemulihan pada salinan data yang disamarkan. Buat laporan simulasi berisi ID sumber, pemilik lama dan baru, konflik, dependensi, dan keputusan publikasi. Simpan cadangan terbatas akses beserta pemetaan balik.
2. Siapkan migrasi data satu kali menggunakan daftar ID terverifikasi. Kunci tabel selama perubahan kepemilikan, batasi pengecualian trigger immutable pada transaksi migrasi, pulihkan trigger sebelum commit dan uji bahwa edit biasa tetap ditolak. Jangan menyediakan endpoint pindah pemilik.
3. Pertahankan ID koneksi, kredensial terenkripsi, ID tool dan skill, referensi serta audit historis. Hitung ulang nama yang bergantung pada pemilik. Bila ada duplikat dengan dependensi, selesaikan pemetaan dependensi dahulu. Jangan menghapus atau menggabungkan otomatis.
4. Pertahankan publikasi hanya untuk revisi lama yang terverifikasi memang melayani warga dan cocok dengan pemilik tujuan. Sisanya menjadi draf. Batalkan tawaran dan akses sesi yang tidak lagi sah. Catat operasi yang sedang berjalan untuk rekonsiliasi.
5. Pada jendela rilis, hentikan sementara mutasi dan dispatch MCP, terapkan skema serta pemetaan, pasang API dan web yang kompatibel, bersihkan cache dan jalankan uji singkat sebelum membuka trafik. Hindari campuran instance lama yang mengabaikan status publikasi.
6. Pantau jumlah koneksi per pemilik, kesalahan otorisasi, perubahan publikasi, kegagalan discovery dan keberhasilan layanan. Bila ada akses lintas instansi, salah pemilik, transaksi ganda atau kehilangan referensi, hentikan dispatch terdampak. Pulihkan pemetaan dan versi aplikasi yang kompatibel dari cadangan teruji sebelum membuka kembali. Jangan memutar ulang transaksi eksternal.

## 7. Matriks penerimaan dan bukti

Gunakan dua admin instansi berbeda, admin platform, anggota biasa, warga dan fixture dua server dengan tool senama. Jalankan skenario melalui API dan browser, lalu cocokkan hasil dengan audit serta penghitung panggilan pada server uji.

| ID  | Skenario                                                       | Hasil wajib                                                                                       |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A01 | Instalasi baru dan seed dua kali                               | Tiga pemilik benar, tanpa duplikasi PPID atau perubahan revisi yang tidak perlu                   |
| A02 | Migrasi data lama dan simulasi konflik                         | ID serta dependensi utuh, konflik gagal aman, trigger kembali aktif                               |
| A03 | Admin platform membuat MCP untuk A, admin A menambah MCP kedua | Keduanya terlihat di A dan platform, tidak di B                                                   |
| A04 | Nama sama beda instansi, nama beda kapital pada instansi sama  | Kasus pertama berhasil untuk endpoint berbeda, kedua ditolak                                      |
| A05 | Draf, publikasi langsung, penarikan, publikasi ulang           | Daftar admin tetap lengkap, visibilitas warga mengikuti revisi terbit tanpa persetujuan           |
| A06 | B memakai ID koneksi, tool, skill, URL atau kartu A            | Akses ditolak tanpa bocoran metadata privat atau panggilan ke A                                   |
| A07 | Dua MCP A memakai nama tool dan URI sama                       | Hanya server terpilih dipanggil. Menonaktifkan satu tidak memengaruhi lainnya                     |
| A08 | Discovery gagal, perubahan revisi dan dua tab admin            | Revisi gagal tidak mengganti katalog. Publikasi revisi lama ditolak. Item nonaktif tetap nonaktif |
| A09 | Tarik publikasi atau nonaktifkan instansi di tengah sesi       | Tawaran, formulir, MCP App dan konfirmasi lama tidak dapat memicu operasi baru                    |
| A10 | Warga global berpindah dari layanan A ke B                     | Layanan B dapat dipilih tanpa akses ke tool atau data privat A                                    |
| A11 | Anggota biasa, akun multi-instansi, pergantian workspace       | Tidak ada eskalasi peran, kebocoran cache atau akses karena konteks kosong                        |
| A12 | Regresi layanan dan pemulihan                                  | Seluruh 12 layanan awal lulus, satu server gagal tidak menjatuhkan lainnya, pemulihan terbukti    |

### Eksekusi pengujian

- [ ] Tambah unit test API, pengujian fungsi SQL pada PostgreSQL, tes komponen web dan skrip penerimaan baru `scripts/acceptance-mcp-ownership.mjs`. Daftarkan perintah baru `npm run test:mcp-ownership` di `package.json`. Ubah fixture lama yang mencari koneksi hanya dari nama.
- [ ] Jalankan `npm run verify`. Pada stack terisolasi yang sudah diprovisikan, jalankan `npm run seed:mcp-connections` dua kali, publikasi fixture, lalu `npm run test:mcp-ownership`, `npm run test:acceptance-12`, `npm run test:new-connection`, `npm run test:sdk2-lifecycle` dan `npm run test:instansi-cross-plane`.
- [ ] Simpan matriks lulus/gagal, perbandingan inventaris, tangkapan layar kedua workspace, audit publikasi, bukti nol panggilan terlarang dan hasil latihan pemulihan di `docs/evidence/mcp-ownership-<tanggal>/`. Samarkan identitas pribadi dan rahasia.

**Definisi selesai** · A01–A12 lulus pada instalasi baru dan jalur peningkatan yang relevan. Tidak ada MCP instansi yang tersisa sebagai alias platform, tidak ada akses lintas instansi, dan admin dapat menerbitkan koneksi kedua tanpa intervensi platform.
