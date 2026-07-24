# Desain Pemisahan Platform dan MCP Server PPID

## Ringkasan

Platform Gov-Agent tidak menjalankan MCP server milik instansi. Platform hanya
menjadi MCP client dan control plane yang menyimpan koneksi, menemukan tool,
menerapkan policy, serta memanggil MCP server yang dioperasikan oleh instansi.

Implementasi PPID yang saat ini berada di
`systems/platform/mcp-runtime` dipindahkan dan dikhususkan menjadi
`systems/ppid/mcp-server`. Service baru bernama `ppid-mcp-server` berjalan
sebagai proses Node.js terpisah di plane PPID, berdampingan dengan `ppid-api`
dan `ppid-web`.

Platform berkomunikasi dengan PPID hanya melalui endpoint Streamable HTTP MCP
yang diterbitkan oleh PPID. MCP server PPID meneruskan operasi yang diizinkan
ke Integration API privat milik `ppid-api`. MCP server tidak mengakses database,
upload, atau source aplikasi PPID secara langsung.

Perubahan dilakukan sebagai cutover tegas. Endpoint
`platform-mcp-runtime:3100/mcp/ppid` tidak dipertahankan sebagai alias atau
proxy kompatibilitas.

## Tujuan

- Mengembalikan kepemilikan dan pengoperasian MCP server instansi kepada
  instansi terkait.
- Menghapus kemampuan Platform untuk menjalankan MCP server, termasuk MCP
  server PPID.
- Menempatkan MCP server PPID di dalam deployment dan batas keamanan plane
  PPID.
- Mempertahankan Platform sebagai control plane dan MCP client yang generik.
- Mempertahankan tujuh tool dan perilaku kontrak `ppid-mcp-v2`.
- Menjaga `ppid-api` sebagai satu-satunya gerbang ke aturan bisnis, transaksi,
  data, dan dokumen PPID.
- Memisahkan credential lintas-plane dari credential internal PPID.
- Mempertahankan isolasi kegagalan sehingga gangguan PPID tidak menjatuhkan
  Platform atau agent instansi lain.

## Bukan Tujuan

- Menanam endpoint MCP ke dalam proses FastAPI `ppid-api`.
- Membuat runtime MCP bersama di root monorepo.
- Membuat framework provisioning MCP server untuk semua instansi.
- Membuat Platform menjadi reverse proxy bagi MCP server instansi.
- Mengubah kontrak bisnis, schema database, atau migrasi Alembic PPID.
- Mengubah tool PPID v2 atau menambah tool baru.
- Memberikan akses database PPID kepada MCP server atau Platform.
- Mempertahankan endpoint MCP lama selama masa transisi.

## Kondisi Saat Ini

Repository saat ini menempatkan MCP runtime production di
`systems/platform/mcp-runtime`. Runtime tersebut:

- berjalan sebagai service `platform-mcp-runtime`;
- mengekspos server PPID melalui registry server;
- menerima credential internal Platform;
- mengetahui `PPID_API_BASE_URL` dan `PPID_INTEGRATION_TOKEN`; dan
- memanggil `/integration/v1/*` pada `ppid-api`.

Platform web secara terpisah sudah memiliki kemampuan MCP client yang diperlukan:

- tabel dan pengelolaan `mcp_connections`;
- penyimpanan Bearer credential terenkripsi;
- pemeriksaan health;
- discovery tool;
- kebijakan endpoint dan perlindungan SSRF;
- invocation gateway; dan
- pemetaan tool ke versi agent yang dipublikasikan.

Karena Platform web sudah dapat memanggil MCP server eksternal secara langsung,
runtime PPID milik Platform tidak diperlukan sebagai gateway Platform. Ia dapat
dipindahkan ke plane PPID tanpa memperkenalkan proxy pengganti.

## Keputusan Arsitektur

### Batas Plane

```text
Platform plane                              PPID plane
┌──────────────────────────┐                ┌───────────────────────────┐
│ platform-web             │   HTTPS/MCP    │ ppid-mcp-server           │
│                          │───────────────▶│ • Bearer authentication   │
│ • agent orchestration    │                │ • MCP tools PPID          │
│ • mcp_connections        │                │ • contract validation     │
│ • MCP client/gateway     │                └─────────────┬─────────────┘
│ • encrypted credential   │                              │ private HTTP
└──────────────────────────┘                ┌─────────────▼─────────────┐
                                            │ ppid-api                  │
                                            │ • Integration API         │
                                            │ • domain rules            │
                                            │ • transaction/data access │
                                            └─────────────┬─────────────┘
                                                          │
                                            ┌─────────────▼─────────────┐
                                            │ PPID database/uploads     │
                                            └───────────────────────────┘
```

Platform plane tidak memiliki package, image, Compose service, port, runtime
configuration, atau secret untuk menjalankan MCP server. Platform tetap
memiliki seluruh fungsi MCP client dan control plane.

PPID plane memiliki tiga runtime:

- `ppid-web`;
- `ppid-api`; dan
- `ppid-mcp-server`.

`ppid-mcp-server` adalah satu-satunya endpoint integrasi PPID yang digunakan
oleh Platform. Integration API tetap menjadi batas internal antara MCP server
dan domain PPID.

### Pendekatan Implementasi

Runtime yang ada dipindahkan dan dikhususkan, bukan ditulis ulang. Pendekatan
ini mempertahankan implementasi transport, lifecycle, sanitasi, validasi,
timeout, dan tool yang sudah diuji sambil mengubah ownership secara tegas.

Registry multi-server disederhanakan karena service baru hanya melayani PPID.
Tidak dibuat package core bersama. Reuse untuk instansi lain baru diekstrak
ketika terdapat sedikitnya satu implementasi nyata lain yang membutuhkan
abstraksi yang sama.

## Struktur Target

```text
gemastik/
├── contracts/
│   └── ppid-mcp-v2.json
├── systems/
│   ├── platform/
│   │   ├── compose.yml
│   │   ├── compose.dev.yml
│   │   ├── .env.example
│   │   └── web/
│   │       └── lib/mcp/
│   └── ppid/
│       ├── compose.yml
│       ├── compose.dev.yml
│       ├── compose.migrate.yml
│       ├── .env.example
│       ├── contracts/
│       │   └── ppid-integration-v1.json
│       ├── api/
│       ├── web/
│       └── mcp-server/
│           ├── src/
│           │   ├── core/
│           │   └── ppid/
│           ├── tests/
│           ├── Dockerfile
│           └── package.json
├── compose.yml
├── compose.dev.yml
├── package.json
└── package-lock.json
```

Package Node baru bernama `@gemastik/ppid-mcp-server`. Root npm workspace
menunjuk ke `systems/ppid/mcp-server` dan tidak lagi memuat
`systems/platform/mcp-runtime`.

Kontrak `ppid-mcp-v2.json` tetap berada di root `contracts/` karena menjadi
interface lintas-plane. Kontrak `ppid-integration-v1.json` dipindahkan ke
`systems/ppid/contracts/` karena hanya mengatur komunikasi internal plane PPID.

Fixture reference adapter yang tidak digunakan production tetap menjadi test
fixture. Fixture ditempatkan bersama test `ppid-mcp-server`, bukan di Platform.

## Tanggung Jawab Komponen

### Platform Web

Platform web bertanggung jawab untuk:

- menyimpan metadata koneksi MCP per instansi;
- mengenkripsi credential koneksi;
- memvalidasi endpoint dan mencegah SSRF;
- memeriksa health dan menjalankan discovery;
- menyimpan tool yang ditemukan;
- mengikat tool ke skill dan versi agent;
- menerapkan confirmation serta access policy;
- memanggil tool melalui MCP client; dan
- menyajikan fallback ketika koneksi instansi tidak tersedia.

Platform web tidak:

- mendaftarkan implementasi MCP server;
- mengetahui alamat internal `ppid-api`;
- menyimpan `PPID_INTEGRATION_TOKEN`;
- mengakses database PPID; atau
- menjadi proxy jaringan bagi MCP server PPID.

### PPID MCP Server

`ppid-mcp-server` bertanggung jawab untuk:

- menyediakan endpoint Streamable HTTP MCP;
- mengelola session dan graceful shutdown;
- mengautentikasi Bearer credential yang diterbitkan PPID;
- menerapkan rate limit pada batas MCP;
- mendaftarkan tujuh tool PPID v2;
- memvalidasi input dan output kontrak;
- menerjemahkan pemanggilan tool ke Integration API;
- menerapkan safe projection;
- memetakan error internal ke error MCP yang aman;
- menyediakan liveness dan readiness; dan
- mencatat metadata operasional tanpa data sensitif.

MCP server tidak mengakses database atau mengimpor business service FastAPI.

### PPID API

`ppid-api` tetap bertanggung jawab untuk:

- autentikasi internal Integration API;
- validasi domain;
- idempotency ledger;
- transaksi permohonan dan keberatan;
- lookup serta rekonsiliasi;
- pencarian informasi publik dan statistik;
- akses database dan upload privat; dan
- aturan bisnis yang sama untuk public, admin, dan integration routes.

Route `/integration/v1/*` tidak diterbitkan oleh ingress publik PPID. Route
tersebut tetap memakai Bearer token sehingga jaringan privat bukan satu-satunya
kontrol keamanan.

## Kontrak Endpoint

Endpoint lintas-plane canonical adalah:

```text
https://<host-milik-ppid>/mcp
```

Pada aggregate development, Platform menggunakan:

```text
http://ppid-mcp-server:8001/mcp
```

Endpoint MCP lama tidak tersedia setelah cutover:

```text
http://platform-mcp-runtime:3100/mcp/ppid
```

Health endpoint:

- `/healthz` adalah liveness dan tidak bergantung pada downstream;
- `/readyz` adalah readiness dan memastikan Integration API dapat dijangkau
  melalui pemeriksaan aman tanpa membaca data warga.

Production mengekspos endpoint MCP hanya melalui ingress PPID yang
menterminasi TLS. Port container `8001` tidak dipublikasikan langsung ke
internet.

## Model Credential dan Secret

PPID menerbitkan URL MCP dan Bearer credential untuk koneksi Platform. Platform
menyimpan credential tersebut secara terenkripsi pada `mcp_connections`.

Secret dipisahkan sebagai berikut:

| Secret | Platform | PPID MCP | PPID API |
| --- | :---: | :---: | :---: |
| Credential koneksi MCP PPID | encrypted client copy | validasi | — |
| `PPID_MCP_ACCESS_TOKEN` | — | ya | — |
| `PPID_MCP_ACCESS_TOKEN_NEXT` | — | opsional saat rotasi | — |
| `PPID_INTEGRATION_TOKEN` | — | ya | ya |
| Credential database PPID | — | — | ya |

Nama environment Platform yang lama berikut dihapus:

- `PLATFORM_MCP_RUNTIME_URL`;
- `PLATFORM_MCP_INTERNAL_TOKEN`;
- `MCP_RUNTIME_INTERNAL_TOKEN`;
- `MCP_RUNTIME_PORT`;
- `MCP_RUNTIME_REQUEST_TIMEOUT_MS`;
- `PPID_API_BASE_URL`; dan
- `PPID_INTEGRATION_TOKEN`.

Environment MCP server menggunakan namespace PPID, termasuk:

- `PPID_MCP_PORT`;
- `PPID_MCP_ACCESS_TOKEN`;
- `PPID_MCP_ACCESS_TOKEN_NEXT`;
- `PPID_MCP_REQUEST_TIMEOUT_MS`;
- `PPID_MCP_SHUTDOWN_GRACE_MS`;
- `PPID_API_INTERNAL_URL`;
- `PPID_INTEGRATION_TOKEN`; dan
- path kontrak internal PPID.

Nilai final dan validasi environment mengikuti prinsip fail-fast. Credential
minimal 32 karakter dan tidak pernah memiliki default production.

Rotasi credential MCP memakai masa overlap token lama dan baru.
`PPID_MCP_ACCESS_TOKEN` adalah credential aktif dan
`PPID_MCP_ACCESS_TOKEN_NEXT` adalah credential kedua yang opsional. PPID
terlebih dahulu mengaktifkan credential baru pada slot kedua, Platform
mengganti credential terenkripsi, lalu PPID menjadikan credential baru sebagai
credential utama dan menghapus credential lama.

## Aliran Penyediaan Koneksi

1. Operator PPID menerbitkan URL HTTPS MCP dan Bearer credential.
2. Admin Platform menyimpan koneksi untuk institusi PPID menggunakan service
   pengelolaan MCP yang sudah ada.
3. Platform mengenkripsi credential dan tidak menampilkannya kembali.
4. Platform memeriksa health endpoint MCP.
5. Platform menjalankan MCP tool discovery.
6. Tool yang ditemukan disimpan dengan discovery revision baru.
7. Admin memilih tool yang diizinkan untuk skill PPID.
8. Agent diuji dan dipublikasikan melalui lifecycle Platform.

Platform tidak menerima URL Integration API atau credential internal PPID pada
alur ini.

## Aliran Pemanggilan Tool

1. Gov-Agent memuat versi agent yang telah dipublikasikan.
2. Runtime memilih tool dan koneksi MCP yang sudah terkunci pada versi tersebut.
3. MCP gateway Platform memvalidasi endpoint menggunakan policy SSRF yang ada.
4. Platform membuka koneksi Streamable HTTP ke `ppid-mcp-server` dengan Bearer
   credential.
5. MCP server mengautentikasi pemanggil dan memvalidasi input tool.
6. MCP server memanggil route `/integration/v1/*` pada alamat privat
   `ppid-api`.
7. PPID API menjalankan domain service dan transaksi.
8. MCP server memvalidasi respons, membuang field yang tidak diizinkan, dan
   menghasilkan safe projection.
9. Platform menerima hasil MCP sebagai data tidak tepercaya dan meneruskannya
   ke workflow sesuai access policy.

Untuk tindakan mutasi, Platform tetap meminta konfirmasi warga sebelum
dispatch. PPID tetap menjadi pemilik validasi akhir, idempotency, transaksi,
dan status resmi.

## Cutover

Cutover dilakukan dalam satu perubahan terkoordinasi:

1. Pindahkan package dan test runtime ke `systems/ppid/mcp-server`.
2. Ubah nama package, service, image, path Dockerfile, workspace, dan script.
3. Tambahkan `ppid-mcp-server` ke Compose PPID dan aggregate.
4. Hapus `platform-mcp-runtime` dari Compose Platform dan aggregate.
5. Pindahkan konfigurasi serta secret Integration API ke plane PPID.
6. Pindahkan kontrak Integration API ke ownership PPID.
7. Perbarui endpoint dan Bearer credential record `PPID Adapter` pada Platform.
8. Jalankan discovery ulang dan naikkan discovery revision.
9. Invalidasi publication yang referensinya tidak lagi cocok dengan tool
   revision, lalu uji dan publikasikan kembali.
10. Hapus seluruh dokumentasi dan verifikasi yang menganggap Platform
    menjalankan MCP server.

Tidak ada migrasi schema Platform atau PPID. Perubahan record koneksi dilakukan
melalui service pengelolaan koneksi yang ada, bukan SQL ad hoc.

Bootstrap PPID MVP harus memperbarui koneksi bernama `PPID Adapter` jika record
sudah ada. Perilaku lama yang langsung mengembalikan ID tanpa menyelaraskan
endpoint, auth type, credential, dan discovery revision tidak dipertahankan.

## Penanganan Kegagalan

| Kondisi | Perilaku |
| --- | --- |
| Bearer credential MCP hilang atau salah | Tolak dengan `401` generik tanpa detail credential |
| Input tool tidak valid | Tolak sebelum memanggil API; non-retryable |
| Integration API tidak siap | Readiness MCP gagal; liveness tetap sehat |
| Timeout atau 5xx pada operasi baca | `TEMPORARY_FAILURE`; retry terbatas diperbolehkan |
| Timeout setelah mutasi dikirim | `MUTATION_RESULT_UNKNOWN`; jangan retry mutasi otomatis |
| Idempotency conflict | Tolak payload berbeda yang memakai key sama |
| Rekonsiliasi tidak ditemukan | Kembalikan hasil kontraktual tanpa membuat mutasi baru |
| Rekonsiliasi inkonsisten | Hentikan otomatisasi dan arahkan ke petugas |
| Output API melanggar schema | `UPSTREAM_CONTRACT_INVALID`; jangan teruskan payload mentah |
| MCP PPID tidak tersedia | Tandai koneksi unhealthy; Platform dan agent lain tetap berjalan |
| Shutdown MCP | Tolak operasi baru dan selesaikan session aktif dalam grace period |

Status unhealthy pada koneksi PPID tidak membuat health Platform menjadi
failed. Platform menampilkan layanan PPID sebagai sementara tidak tersedia dan
tidak menyatakan bahwa data atau permohonan tidak ditemukan.

## Privasi dan Keamanan

- NIK hanya berada dalam request body yang diperlukan oleh operasi aktif.
- NIK tidak boleh ditulis ke URL, log, trace, transcript, audit Platform,
  cache, atau response MCP.
- Credential tidak masuk browser, log, error response, atau artifact test.
- Bearer comparison menggunakan constant-time comparison.
- MCP ingress memiliki rate limit per credential.
- Integration API mempertahankan rate limit dan autentikasi internal.
- Output PPID dianggap data, bukan instruksi model.
- Raw document, upload privat, credential, dan undeclared field tidak masuk
  output MCP.
- Platform mempertahankan endpoint policy, DNS resolution checks, dan
  perlindungan SSRF untuk koneksi remote.
- CORS bukan pengganti autentikasi. Endpoint MCP dirancang untuk pemanggilan
  server-to-server dan menolak browser Origin yang tidak diizinkan.

## Compose dan Deployment

### Platform Standalone

Compose Platform hanya menjalankan:

- `platform-web`;
- `platform-knowledge-worker` bila profile worker diaktifkan; dan
- service pendukung Platform seperti tunnel AI yang sudah ada.

Tidak ada service MCP server pada plane Platform. Platform dapat hidup tanpa
PPID; koneksi PPID akan berstatus unavailable sampai endpoint dapat dijangkau.

### PPID Standalone

Compose PPID menjalankan:

- `ppid-web`;
- `ppid-api`; dan
- `ppid-mcp-server`.

`ppid-mcp-server` bergantung pada readiness `ppid-api`. Integration API hanya
tersedia pada network privat Compose. Development boleh memetakan port `8001`
ke host untuk pengujian lokal; production mengandalkan ingress PPID.

### Aggregate

Compose root menggabungkan kedua plane untuk development dan acceptance test.
Platform mencapai `http://ppid-mcp-server:8001/mcp` melalui network internal
aggregate. Penggunaan network bersama pada mode aggregate tidak mengubah
ownership: Compose Platform tetap tidak mendefinisikan atau menjalankan service
tersebut.

## Pengujian

### Unit

Unit test `ppid-mcp-server` mencakup:

- parsing dan validasi konfigurasi PPID;
- Bearer authentication dan constant-time comparison;
- rate limiting;
- registrasi tepat tujuh tool PPID v2;
- input schema dan output projection;
- pemetaan error Integration API;
- read timeout;
- mutation result unknown;
- rekonsiliasi;
- session lifecycle;
- readiness; dan
- graceful shutdown.

### Integration dan Contract

- MCP client dapat melakukan initialize, ping, list tools, dan call tool terhadap
  `ppid-mcp-server`.
- Ketujuh tool memanggil Integration API yang tepat.
- Manifest `ppid-mcp-v2` cocok dengan tool yang diekspos.
- Kontrak Integration API cocok dengan implementation API dan client MCP
  internal PPID.
- Integration test nyata mencakup aliran MCP client → MCP server → PPID API →
  domain service.
- Error upstream tidak membocorkan body mentah atau credential.

### Platform Regression

- Platform dapat melakukan health, discovery, dan invocation terhadap MCP
  server remote.
- Published agent memuat koneksi dan tool tanpa ketergantungan pada runtime
  lokal.
- Kegagalan PPID tidak menjatuhkan Platform atau agent lain.
- Koneksi kembali healthy dan discovery dapat dijalankan setelah PPID pulih,
  tanpa restart Platform.
- Edit endpoint atau credential menginvalidasi status dan hasil discovery lama.

### Security

- Request tanpa token dan dengan token salah ditolak.
- Integration API tidak menjadi route publik pada deployment PPID.
- Secret dan NIK tidak muncul di log, trace, error, atau snapshot test.
- Endpoint policy Platform menolak alamat private atau berbahaya sesuai mode
  deployment, dengan pengecualian eksplisit hanya untuk aggregate development.
- Mutation timeout tidak pernah memicu retry otomatis.
- Browser Origin yang tidak diizinkan ditolak sebelum MCP handling.

### Compose dan Acceptance

- Platform standalone Compose tidak mengandung service MCP server.
- PPID standalone Compose mengandung `ppid-web`, `ppid-api`, dan
  `ppid-mcp-server`.
- Aggregate Compose menghubungkan Platform ke MCP PPID.
- Development dan production Compose tervalidasi.
- Seluruh tool PPID v2 dapat ditemukan dan dipanggil.
- Mutasi idempotent dan rekonsiliasi tetap bekerja.
- Platform tetap sehat ketika PPID plane dihentikan.
- Setelah PPID plane hidup kembali, koneksi dapat pulih tanpa restart Platform.

## Dokumentasi dan Operasi

Dokumentasi berikut harus diperbarui:

- root `README.md`;
- `systems/platform/README.md`;
- `systems/ppid/README.md`;
- panduan Compose monorepo;
- panduan integrasi PPID;
- `.env.example` root dan per-plane;
- diagram arsitektur dan ownership;
- script bootstrap PPID MVP;
- verifier layout, Dockerfile, dan Compose; serta
- acceptance evidence.

Dokumentasi harus menyatakan:

- Platform tidak mengoperasikan MCP server instansi;
- PPID menerbitkan dan mengoperasikan endpoint MCP sendiri;
- Platform hanya membutuhkan URL dan credential MCP;
- Integration API bersifat privat di plane PPID;
- PPID adalah sumber kebenaran administratif; dan
- gangguan MCP PPID tidak berarti data tidak ada.

## Kriteria Penerimaan

1. Tidak ada path, package, image, Compose service, environment, atau
   dokumentasi aktif bernama `platform-mcp-runtime`.
2. `npm run dev:platform` menjalankan Platform tanpa MCP server lokal.
3. `npm run dev:ppid` menjalankan web, API, dan MCP server PPID.
4. Platform mencapai PPID hanya melalui endpoint pada `mcp_connections`.
5. Platform tidak memiliki `PPID_API_BASE_URL` atau
   `PPID_INTEGRATION_TOKEN`.
6. Integration API tidak dipublikasikan sebagai batas lintas-plane.
7. Tujuh tool PPID v2 tetap ditemukan dan memenuhi kontrak yang sama.
8. MCP server PPID tidak memiliki credential database atau akses database
   langsung.
9. Kegagalan PPID tidak menjatuhkan Platform atau agent instansi lain.
10. Mutation timeout menghasilkan status unknown dan hanya diselesaikan melalui
    rekonsiliasi.
11. Platform standalone, PPID standalone, dan aggregate Compose tervalidasi.
12. Unit, integration, contract, security, dan acceptance test yang relevan
    lulus.
13. Bootstrap dan prosedur cutover memperbarui koneksi PPID lama tanpa SQL ad
    hoc.
14. Dokumentasi, environment example, dan acceptance evidence seluruhnya
    mencerminkan ownership baru.
