# Platform Gov-Agent

[Gemastik](../../README.md) · [API Platform](api/README.md) · [Panduan pengujian](docs/testing.md)

Platform menyediakan percakapan warga berbasis OpenAI Agents SDK, pengelolaan
instansi, Knowledge, dan katalog Skill MCP. Admin Platform dan instansi dapat
menelusuri hasil discovery yang tersimpan. Pemilik layanan mengelola panduan
dan referensi Skill di server MCP masing-masing.

## Arsitektur

```mermaid
flowchart LR
  web[Next.js] --> api[API NestJS]
  api --> db[(PostgreSQL)]
  api --> storage[SeaweedFS S3]
  api --> mcp[MCP instansi]
  api --> ai[AI Plane]
  workers[Worker] --> db
  workers --> storage
  workers --> ai
```

| Komponen                     | Peran                                                                     |
| ---------------------------- | ------------------------------------------------------------------------- |
| `platform-web`               | Antarmuka warga dan admin pada port 3000, meneruskan `/api/*` ke API      |
| `platform-api`               | Autentikasi, percakapan, koneksi MCP, dan pengelolaan data pada port 4000 |
| `platform-knowledge-worker`  | Pemrosesan dokumen dan publikasi Knowledge                                |
| `platform-attachment-worker` | Pemrosesan lampiran percakapan                                            |
| `platform-scraping-worker`   | Menjalankan Scrape Jobs melalui Firecrawl                                 |

## Mulai cepat

Untuk pengembangan mandiri, salin [.env.example](.env.example) ke
`systems/platform/.env` bila belum ada. Isi konfigurasi di bawah dan aktifkan
[tunnel SSH](../ai-plane/README.md#tunnel-ssh) di terminal terpisah.
Dari root repositori, jalankan perintah berikut.

```sh
npm run dev:platform
```

Buka [Platform](http://localhost:3000). Pastikan [health melalui web](http://localhost:3000/api/health)
dan [health API](http://localhost:4000/api/health) merespons HTTP 200.
Mode mandiri memerlukan koneksi ke server instansi yang dijalankan terpisah.

## Konfigurasi

| Kelompok           | Pengaturan                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Aplikasi           | `APP_URL`, `INTERNAL_API_TOKEN`, `GOV_AGENT_COOKIE_HASH_KEY`                                                                             |
| Database dan objek | `POSTGRES_*`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_PUBLIC_ENDPOINT`                                                      |
| Enkripsi           | `MCP_CREDENTIAL_KEY_BASE64` dan `GOV_AGENT_ATTACHMENT_KEY` memakai kunci terpisah, masing-masing 32 byte acak dalam Base64               |
| AI                 | `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_EMBEDDING_MODEL`, `LIGHTRAG_ADAPTER_URL`, `LIGHTRAG_SERVICE_TOKEN`, `LIGHTRAG_SIGNING_SECRET` |
| Admin awal         | `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `BOOTSTRAP_INSTITUTION_NAME`, `BOOTSTRAP_INSTITUTION_SLUG`, `BOOTSTRAP_AGENT_NAME`  |

Firecrawl berjalan di AI Plane. Worker scraping mengakses
`http://host.docker.internal:13002` melalui `FIRECRAWL_BASE_URL` di lingkungan lokal.
Firecrawl mengambil konten target secara langsung (direct outbound).

## Integrasi MCP

1. Masuk sebagai admin. Pilih atau buat instansi yang mengelola layanan.
2. Buat koneksi dengan URL `/mcp` dan Bearer token dari operator instansi.
   Untuk pengembangan gabungan, gunakan nama layanan Compose dari sisi API,
   misalnya `http://ppid-mcp-server:8001/mcp`. Gunakan HTTPS di produksi.
3. Periksa kesehatan koneksi dan jalankan discovery. Cocokkan daftar tool
   dengan [PPID](../ppid/README.md#mcp-server), [Dukcapil](../dukcapil/README.md),
   atau [DPMPTSP](../dpmptsp/README.md) dan periksa [katalog Skill](skills-exploratory-testing.md).

Kredensial koneksi dienkripsi oleh [layanan MCP](api/src/mcp/mcp.service.ts).
Simpan token Integration API dan kredensial database instansi di instansi terkait.
Jika status pengiriman belum pasti, rekonsiliasi operasi sebelum mengulangnya.
Setelah pemulihan koneksi, ulangi pemeriksaan kesehatan dan discovery.

## Penyimpanan dan migrasi

Compose menjalankan migrasi TypeORM, kemudian bootstrap idempoten sebelum API
melayani permintaan. Bootstrap menyiapkan admin, instansi, agen, dan ruang
Knowledge awal. Tambahkan instansi lain dari antarmuka pengelolaan.
Lihat [API dan penyimpanan](api/README.md) untuk menjalankan proses di host.

## Pengujian dan operasional

- [Pengujian Platform](docs/testing.md) mencakup tes workspace dan skenario browser.
- [Knowledge dan scraping](docs/knowledge.md) menjelaskan publikasi, konsistensi bacaan, dan penanganan gangguan.
- [Lampiran percakapan](docs/attachments.md) membahas enkripsi, pemrosesan, dan konfirmasi pengiriman.

## Produksi

Perintah `npm run up:platform` dan `npm run up` menggunakan tahap `production`
di [Dockerfile web](web/Dockerfile). Next.js menyimpan tujuan proxy
`http://platform-api:4000` saat build. Periksa `/api/health` melalui port web
untuk memastikan koneksi ke API. Untuk pengembangan dengan hot reload,
gunakan konfigurasi tambahan `compose.dev.yml`.

Gunakan HTTPS, batasi akses langsung ke API, ganti semua kredensial bawaan,
dan nonaktifkan `PLATFORM_MCP_AGGREGATE_DEV`. Pastikan worker menggunakan
kunci yang sama dengan API sesuai fungsinya. Hindari fixture dan akun QA.

## Kontrak MCP dan batas transaksi

- Kelas operasi dinyatakan oleh metadata kontrak. Nama tool dan anotasi MCP
  tidak menjadi dasar klasifikasi. Operasi `unknown` hanya menjadi status
  discovery dan tidak boleh dipublikasikan atau dieksekusi.
- Validasi kontrak dilakukan terhadap revisi terbit, termasuk referensi lintas
  tool pada koneksi yang sama. Tool yang gagal validasi tidak masuk katalog
  model. Tool validasi berkelas draft dan tool rekonsiliasi berkelas read dengan
  kontrak rekonsiliasi yang sesuai.
- Hanya operasi read yang terverifikasi tersedia secara langsung untuk model.
  Operasi draft dan transaksi memakai tool platform yang menjaga persetujuan,
  review, dan idempotensi. Model tidak mengirim berkas maupun kunci idempotensi.
- Izin tool berasal dari revisi yang dipublikasikan. Izin draft yang disimpan
  dalam katalog tidak dapat dipakai sampai publikasi berhasil. Discovery yang
  gagal mempertahankan katalog terbit terakhir.
- Dokumen persyaratan dan lampiran belum disetujui berada di luar konteks model.
  Aksi pembacaan tersendiri memerlukan persetujuan, pemeriksaan ulang dokumen
  setelah persetujuan, dan redaksi sesuai akses. Otorisasi ruang pengetahuan
  dihitung sebelum pemeringkatan relevansi.
- Pemilihan field menggunakan kontrak form, bukan heuristik nama tool. Draft
  sebelumnya boleh dilanjutkan apabila kontrak dan dokumen terkait tetap cocok
  dengan revisi terbit.

Implementasi utama berada pada
[service-contract](api/src/conversations/agent/service-contract.ts),
[agent-mcp](api/src/conversations/agent/agent-mcp.ts),
[skill-runtime](api/src/conversations/agent/skill-runtime.ts)
dan [agent-runtime](api/src/conversations/agent/agent-runtime.service.ts).

## Gateway, publikasi dan migrasi

- Kesalahan probe MCP memakai kode kesalahan yang dapat ditampilkan dengan
  aman. Pesan provider yang berpotensi memuat hostname internal atau detail
  kredensial tidak dikirim ke browser.
- Resource UI MCP dieksekusi melalui sandbox host. Akses resource dan tool
  mengikuti koneksi, skill, revisi dan grant sesi yang diterbitkan.
- Penawaran layanan menyimpan revisi, digest, versi aktivasi, dan identitas
  koneksi. Penerimaan memeriksa semua kondisi kembali. Penawaran yang kedaluwarsa,
  didahului perubahan sesi, atau berasal dari tool yang ditarik tidak dapat
  mengaktifkan sesi.
- Migrasi Platform dicatat dengan nama migrasi TypeORM. Penghapusan komentar
  SQL tidak mengubah nama, urutan, maupun token SQL yang dieksekusi. Aturan
  publikasi, rekonsiliasi, penawaran, dan konsolidasi endpoint tetap harus
  diuji pada instalasi baru dan salinan indeks lama.

## Modul NestJS

Token modul dibuat sebagai fungsi konstruktor biasa dengan nama yang sama
seperti modul sebelumnya. Metadata `Module` dipasang menggunakan API Nest.
Konstruktor diperiksa melalui `Reflect.construct`. Dengan demikian resolusi
provider, scope modul, impor, ekspor dan bootstrap tetap mengikuti kontrak Nest.
Middleware HTTP dipasang pada tahap bootstrap semula sehingga urutan parsing
cookie, JSON, URL-encoded dan CORS tetap konsisten.

## React dan tampilan MCP Apps

- Polling mengikat hasil pada identitas job dan halaman. Pergantian job atau
  unmount membatalkan pekerjaan sebelumnya. Respons terlambat tidak boleh
  menimpa hasil job saat ini.
- State pilihan dan tab hasil mengikuti identitas job dan artefak. Perubahan
  snapshot server memperbarui tampilan tanpa mengirim ulang operasi bisnis.
- Logo dinamis dan screenshot melalui API terautentikasi memakai komponen
  Next Image dengan konfigurasi per-instance `unoptimized`. Browser mengambil
  gambar melalui endpoint aslinya dengan cookie sesi.
- MCP Apps menggunakan listener event dari SDK host untuk menerima state dan
  hasil tool, kemudian melepaskan koneksi melalui lifecycle teardown.
  Bundle HTML dihasilkan dari source Vite. Pemeriksaan CI membuat ulang bundle
  dan membandingkannya dengan hasil Git.

## Dependensi dan rilis Python

Lockfile AI Plane dan MinerU dibuat ulang dengan `pip-compile --no-header
--no-annotate --generate-hashes --allow-unsafe`. Lockfile adapter juga memakai
`--extra=test --strip-extras`. Bagian penanda paket unsafe yang masih dicetak
oleh pip-tools dibuang oleh proses generasi. Versi dan hash dependensi yang
ada pada SHA awal dipertahankan.

Dockerfile yang memasang paket Debian memakai snapshot tanggal 17 Desember 2026.
Pilihan tersebut mengikat versi paket ke repositori yang tetap tersedia.
Paket PGDG versi historis diperoleh melalui repositori arsip resmi PostgreSQL.
Pembaruan snapshot dan paket merupakan perubahan dependensi yang perlu diuji
bersama pada image kandidat.
