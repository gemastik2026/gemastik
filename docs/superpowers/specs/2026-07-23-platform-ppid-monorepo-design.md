# Desain Monorepo Platform dan Sistem PPID

## Ringkasan

Repository `/home/faishal/gemastik` akan menjadi monorepo untuk dua sistem yang tetap memiliki batas kepemilikan dan deployment terpisah:

- **Platform Gov-Agent**, yang menyediakan control plane, pengalaman warga, dan runtime MCP terkelola; dan
- **Sistem PPID**, yang menyediakan portal React/Vite, API FastAPI, proses operasional, dan data administratif PPID.

Nama dan lokasi root repository tetap `gemastik`. Repository PPID yang saat ini bersarang di `ppid/.git` dimasukkan sebagai snapshot kondisi terbaru tanpa membawa riwayat Git lamanya. Platform dan PPID tidak berbagi source aplikasi. Integrasi production terjadi melalui MCP server yang dijalankan oleh platform dan meneruskan operasi yang diizinkan ke API resmi PPID.

Setiap sistem mempunyai Compose mandiri untuk development atau deployment independen. Compose root menggabungkan keduanya agar seluruh stack dapat dijalankan bersama.

## Tujuan

- Membentuk satu repository yang rapi tanpa mengaburkan batas antara platform dan PPID.
- Mempertahankan kemampuan platform, PPID web, dan PPID API untuk dibangun dan di-deploy secara independen.
- Menyediakan Dockerfile development dan production untuk setiap runtime.
- Menyediakan Compose mandiri per sistem dan Compose agregat di root.
- Menjadikan MCP runtime sebagai komponen production milik platform.
- Menghubungkan MCP PPID ke data PPID nyata melalui API PPID, bukan repository JSON lokal.
- Menyatukan dependency Node dalam npm workspaces dan satu lockfile root.
- Mempertahankan ownership database, migrasi, secret, dan data masing-masing sistem.

## Bukan Tujuan

- Membangun UI atau alur lengkap MCP Builder.
- Mengekstrak komponen UI atau business logic menjadi package bersama.
- Menggabungkan database platform dan PPID.
- Memindahkan schema PPID dari Alembic ke Supabase CLI.
- Mengubah platform menjadi sumber kebenaran administratif PPID.
- Membawa riwayat commit repository PPID lama ke repository utama.
- Mengubah Ollama atau layanan AI eksternal menjadi bagian dari stack Docker ini.

## Kondisi Awal

Repository utama saat ini adalah aplikasi Next.js platform di root. Source PPID berada di `ppid/` sebagai repository Git terpisah dan belum dilacak oleh repository utama. PPID terdiri dari frontend React/Vite di `ppid/frontend/my-app` dan backend FastAPI/Alembic di `ppid/backend`.

Platform memiliki adapter MCP PPID referensi di `adapters/ppid`. Adapter ini menggunakan file JSON lokal sehingga sesuai untuk test, tetapi bukan integrasi production dengan sistem PPID. Platform juga memiliki worker knowledge yang dijalankan sebagai proses tersendiri dari source platform.

## Struktur Target

```text
gemastik/
├── systems/
│   ├── platform/
│   │   ├── compose.yml
│   │   ├── compose.dev.yml
│   │   ├── .env.example
│   │   ├── web/
│   │   │   ├── app/
│   │   │   ├── components/
│   │   │   ├── lib/
│   │   │   ├── worker/
│   │   │   ├── supabase/
│   │   │   ├── tests/
│   │   │   ├── Dockerfile
│   │   │   └── package.json
│   │   └── mcp-runtime/
│   │       ├── src/core/
│   │       ├── src/servers/ppid/
│   │       ├── tests/
│   │       ├── Dockerfile
│   │       └── package.json
│   └── ppid/
│       ├── compose.yml
│       ├── compose.dev.yml
│       ├── .env.example
│       ├── web/
│       │   ├── src/
│       │   ├── Dockerfile
│       │   └── package.json
│       ├── api/
│       │   ├── app/
│       │   ├── alembic/
│       │   ├── tests/
│       │   ├── Dockerfile
│       │   └── requirements.txt
│       └── docs/
├── contracts/
├── docs/
├── scripts/
├── compose.yml
├── compose.dev.yml
├── package.json
├── package-lock.json
├── .env.example
└── README.md
```

`contracts/` berisi spesifikasi integrasi lintas-sistem. Kontrak bukan shared runtime library dan tidak memberi izin kepada satu sistem untuk mengimpor source sistem lain. Dokumentasi lintas-sistem tetap di `docs/`, sedangkan artefak khusus PPID dipindahkan ke `systems/ppid/docs/`.

Script root hanya menangani orkestrasi atau verifikasi lintas-sistem. Script yang hanya berlaku bagi satu sistem berada di dalam folder sistem tersebut.

## Kepemilikan dan Dependensi

### Platform

Platform memiliki:

- aplikasi Next.js dan control plane;
- citizen runtime, RAG, publication, audit, dan manajemen agent;
- worker knowledge;
- MCP runtime dan server PPID yang dikelola platform;
- schema serta migrasi Supabase platform; dan
- konfigurasi koneksi dari MCP runtime ke API PPID.

Platform tidak memiliki schema, credential database, atau data administratif PPID.

### PPID

PPID memiliki:

- portal publik dan dashboard admin;
- REST API dan integration API;
- domain service serta aturan bisnis PPID;
- Alembic migrations;
- data, upload privat, tiket, status, keputusan, dan dokumen; serta
- autentikasi petugas dan autentikasi service-to-service untuk integrasi.

PPID tidak mengimpor source platform dan tidak menjalankan MCP server.

## Model Workspace

Root `package.json` menggunakan npm workspaces untuk package Node berikut:

```json
{
  "workspaces": [
    "systems/platform/web",
    "systems/platform/mcp-runtime",
    "systems/ppid/web"
  ]
}
```

Seluruh dependency Node dikunci dalam satu `package-lock.json` root. Lockfile yang saat ini berada di platform dan PPID web digantikan oleh lockfile workspace tersebut. Backend FastAPI tetap dikelola melalui `requirements.txt` dan `requirements-dev.txt`; ia bukan npm workspace.

Docker build untuk package Node menggunakan `gemastik` sebagai build context agar dapat mengakses manifest dan lockfile root. `.dockerignore` root mengecualikan `.git`, cache, output build, environment lokal, data runtime, dan dependency host.

## Topologi Runtime

Runtime utama terdiri dari:

- `platform-web` untuk Next.js;
- `platform-mcp-runtime` untuk server MCP terkelola;
- `ppid-web` untuk React/Vite pada development dan Nginx/static runtime pada production; dan
- `ppid-api` untuk FastAPI.

Worker knowledge platform tetap menjadi proses terpisah dan dapat dijalankan sebagai service `platform-knowledge-worker` dari image/source platform web. Ia adalah service pendukung dalam batas sistem platform, bukan sistem atau npm workspace baru.

Aliran integrasi utama adalah:

```text
Warga
  -> Platform Web
  -> Platform MCP Runtime
  -> PPID Integration API
  -> PPID Domain Service
  -> PostgreSQL/Supabase PPID
```

MCP runtime tidak mengakses database PPID secara langsung. PPID API tetap menjadi satu-satunya sumber tiket, status, keputusan, timeline, dan dokumen PPID.

## Docker dan Compose

### Dockerfile

Setiap runtime memiliki Dockerfile multi-stage dengan target development dan production. Target development menyediakan hot reload dan dependency development. Target production hanya membawa artifact serta dependency yang dibutuhkan saat runtime, berjalan sebagai user non-root jika image dasarnya mendukung, dan memiliki health check yang tidak membuka data sensitif.

Worker knowledge menggunakan image platform web dengan command yang berbeda agar tidak menjalankan dua proses jangka panjang di satu container.

### Compose Platform

`systems/platform/compose.yml` dapat menjalankan platform secara mandiri dan setidaknya mendefinisikan:

- `platform-web`;
- `platform-mcp-runtime`; dan
- `platform-knowledge-worker` sebagai service pendukung yang dapat diaktifkan sesuai kebutuhan deployment.

Ketika platform di-deploy tanpa PPID lokal, base URL PPID berasal dari environment dan menunjuk ke deployment PPID yang dapat dijangkau secara aman.

### Compose PPID

`systems/ppid/compose.yml` dapat menjalankan PPID secara mandiri dan mendefinisikan:

- `ppid-web`;
- `ppid-api`; dan
- named volume untuk upload privat PPID.

PPID web meneruskan `/api` ke PPID API. PostgreSQL/Supabase tetap eksternal dan tidak dibuat sebagai container baru.

### Compose Root

`compose.yml` root menggabungkan definisi platform dan PPID menjadi satu Compose project. Seluruh service menggunakan network privat yang sama. Dalam mode gabungan, MCP runtime menggunakan nama service internal `ppid-api` sebagai tujuan.

File `compose.dev.yml` menyediakan override hot reload, bind mount, target development, dan konfigurasi port lokal. File `compose.dev.yml` di masing-masing sistem menyediakan kemampuan development independen yang setara.

Perintah yang didukung:

```bash
# Platform mandiri
docker compose \
  -f systems/platform/compose.yml \
  --env-file systems/platform/.env \
  up -d --build

# PPID mandiri
docker compose \
  -f systems/ppid/compose.yml \
  --env-file systems/ppid/.env \
  up -d --build

# Seluruh sistem
docker compose -f compose.yml --env-file .env up -d --build

# Seluruh sistem dengan hot reload
docker compose \
  -f compose.yml \
  -f compose.dev.yml \
  --env-file .env \
  up --build
```

Compose root bertindak sebagai agregator. Ia tidak menjadi alasan bagi Compose sistem untuk bergantung pada path atau secret sistem lain saat dijalankan mandiri.

## Perintah Root

Root menyediakan shortcut yang konsisten:

```text
npm run dev             # seluruh stack development
npm run dev:platform    # platform development
npm run dev:ppid        # PPID development
npm run up              # seluruh stack production target
npm run up:platform     # platform production target
npm run up:ppid         # PPID production target
npm run build           # build seluruh image
npm run lint            # lint seluruh workspace yang mendukung lint
npm run test            # test seluruh sistem
npm run verify          # lint, typecheck, test, build, dan validasi Compose
```

Perintah package-specific tetap dapat dijalankan dengan npm workspace. Test backend dijalankan melalui environment Python terisolasi atau container PPID API.

## MCP Runtime Platform

MCP runtime adalah komponen production dalam batas sistem platform, tetapi dipisahkan dari proses Next.js. Pemisahan ini mencegah kegagalan adapter menjatuhkan control plane, memungkinkan pembatasan resource, dan menyediakan jalur scaling tersendiri.

Runtime menyediakan core untuk:

- lifecycle server dan session;
- Streamable HTTP transport;
- autentikasi pemanggil internal;
- registry server berdasarkan slug;
- timeout dan cancellation;
- health dan readiness;
- sanitasi log;
- graceful shutdown; dan
- validasi input/output kontrak.

Server PPID menjadi implementasi pertama di registry, misalnya pada endpoint `/mcp/ppid`. Struktur registry disiapkan agar MCP Builder mendatang dapat mempublikasikan konfigurasi server tanpa menggabungkan runtime ke aplikasi Next.js. Penyimpanan model builder, UI builder, dan provisioning dinamis tidak dikerjakan dalam scope ini.

## PPID Integration API

PPID API menyediakan endpoint internal untuk operasi Gov-Agent. Endpoint ini tidak menggandakan aturan bisnis. Public REST, admin REST, dan integration API menggunakan domain service yang sama untuk validasi serta transaksi.

Operasi minimum mendukung:

- validasi draft permohonan;
- pembuatan permohonan dengan idempotency key;
- lookup status dengan identifier yang diizinkan kontrak; dan
- rekonsiliasi setelah hasil mutasi tidak diketahui.

Endpoint integration dilindungi autentikasi service-to-service, rate limit, dan allowlist operasi. Secret integrasi tidak dikirim ke browser dan tidak menggunakan Supabase `service_role`. Pada production, komunikasi lintas host menggunakan TLS dan credential yang dapat dirotasi.

## Kontrak dan Proyeksi Data

Kontrak MCP PPID tetap berada di `contracts/`. Kontrak menentukan nama tool, input, output, error envelope, versi, field sensitif, serta batas ukuran. MCP runtime memvalidasi respons PPID sebelum data diberikan kepada agent.

NIK diperlakukan sebagai data transient. NIK tidak boleh ditulis ke transcript, trace, log, audit, URL, cache platform, atau respons MCP. Hanya proyeksi field yang dibutuhkan warga yang boleh keluar dari sistem PPID.

MCP runtime memperlakukan output PPID sebagai data tidak tepercaya, bukan instruksi model. Raw document dan credential tidak boleh masuk ke model atau log runtime.

## Penanganan Kegagalan

| Kondisi | Perilaku |
| --- | --- |
| Input tidak valid | Tolak sebelum operasi PPID dan kembalikan error kontraktual |
| Autentikasi service gagal | Tolak tanpa membocorkan detail credential |
| Data tidak ditemukan | Kembalikan hasil generik sesuai kontrak |
| PPID API tidak tersedia | Tandai gangguan sementara dan jangan menyatakan data tidak ada |
| Timeout pembacaan | Kembalikan kegagalan retryable tanpa mengubah state |
| Timeout mutasi | Kembalikan hasil `unknown`, jangan retry mutasi otomatis |
| Rekonsiliasi tidak konsisten | Hentikan otomatisasi dan arahkan ke petugas |
| Idempotency conflict | Tolak payload berbeda yang memakai key sama |
| Output tidak sesuai schema | Tolak output, catat metadata aman, dan gunakan fallback |
| MCP server gagal | Isolasi kegagalan dari platform web dan server MCP lain |

Graceful shutdown menutup session aktif dalam batas waktu yang ditentukan dan berhenti menerima operasi baru sebelum container dihentikan.

## Environment, Secret, dan Database

Platform dan PPID memiliki `.env.example` masing-masing. Nama environment diberi prefix atau nama yang cukup spesifik agar credential platform tidak tertukar dengan credential PPID. File `.env` aktual tetap diabaikan Git.

Compose root boleh menyediakan satu file environment agregat untuk development lokal, tetapi setiap nilai tetap dipetakan ke service pemiliknya. Deployment independen menggunakan secret store atau file environment sistem masing-masing.

Ownership database tidak berubah:

- migrasi Supabase platform berada di `systems/platform/web/supabase/`;
- Alembic PPID berada di `systems/ppid/api/alembic/`;
- MCP runtime tidak menerima credential database platform maupun PPID; dan
- role runtime PPID tetap memakai hak minimum yang diperlukan.

Pemindahan folder tidak membuat atau menjalankan migration database baru.

## Strategi Migrasi

### Fase 1: Struktur Monorepo

1. Catat baseline Git, test, build, dan Compose kedua repository.
2. Ambil snapshot PPID berdasarkan file yang dilacak oleh repository PPID saat ini.
3. Jangan masukkan `ppid/.git`, cache, virtual environment, build output, atau secret.
4. Pindahkan source platform ke `systems/platform/web` dan PPID ke `systems/ppid/web` serta `systems/ppid/api`.
5. Pindahkan artefak PPID ke `systems/ppid/docs` dan pertahankan dokumentasi lintas-sistem di root.
6. Bentuk npm workspaces dan hasilkan satu lockfile root.
7. Tambahkan Dockerfile, Compose mandiri, Compose agregat, environment example, dan command root.
8. Perbarui seluruh import, path test, script, dokumentasi, dan CI yang terdampak.
9. Pastikan perilaku aplikasi yang sudah ada tetap lulus sebelum productionisasi MCP.

Data lokal dan file environment yang diabaikan Git dipindahkan tanpa mencetak isinya. Artifact yang dapat dibuat ulang, seperti `node_modules`, `.next`, coverage, dan cache test, tidak dipindahkan.

### Fase 2: MCP Production Runtime

1. Bentuk package `systems/platform/mcp-runtime` dari core adapter yang sudah ada.
2. Pertahankan fake atau fixture hanya di test.
3. Bentuk domain service PPID yang dipakai public, admin, dan integration API.
4. Tambahkan integration API serta autentikasi service-to-service.
5. Ganti repository JSON MCP dengan client PPID API.
6. Implementasikan validasi kontrak, sanitasi, timeout, idempotency, dan rekonsiliasi.
7. Aktifkan MCP runtime dalam Compose platform mandiri dan Compose root untuk development maupun production.
8. Jalankan contract test dan end-to-end test terhadap PPID API nyata dalam environment test terisolasi.

Fase 2 bergantung pada struktur Fase 1. MCP Builder lengkap menjadi proyek lanjutan setelah runtime ini stabil.

## Strategi Pengujian

### Baseline dan Regresi

- Test, lint, typecheck, dan build platform.
- Test, lint, dan build PPID web.
- Test FastAPI/Alembic PPID.
- Pembandingan route dan health endpoint sebelum serta setelah pemindahan.

### Docker dan Compose

- Validasi Compose platform mandiri.
- Validasi Compose PPID mandiri.
- Validasi Compose root dan development override.
- Build target development dan production seluruh runtime.
- Smoke test health/readiness seluruh container.
- Verifikasi shutdown dan restart tidak menghilangkan upload PPID.

### MCP dan Integrasi

- Autentikasi platform web ke MCP runtime.
- Autentikasi MCP runtime ke PPID API.
- Validasi input dan output semua tool.
- Pembuatan idempotent dan idempotency conflict.
- Lookup status sukses, tidak ditemukan, dan beberapa hasil bila diizinkan kontrak.
- PPID API tidak tersedia dan timeout pembacaan.
- Timeout mutasi, status `unknown`, serta rekonsiliasi.
- Output malformed atau memuat field sensitif.
- Sanitasi NIK, credential, raw payload, dan log.
- Isolasi kegagalan server PPID dari platform web.

### Pemeriksaan Repository

- Tidak ada nested `.git`.
- Tidak ada secret atau file environment aktual yang baru dilacak.
- Tidak ada lockfile Node bersarang.
- Tidak ada referensi aktif ke path lama `ppid/frontend/my-app`, `ppid/backend`, atau source platform di root.
- `git diff --check` lulus.

## Kriteria Penerimaan

Desain dianggap terimplementasi ketika:

1. root repository tetap `/home/faishal/gemastik` dan hanya memiliki satu `.git`;
2. platform dan PPID berada di bawah `systems/` dengan batas source yang jelas;
3. platform dan PPID dapat dibangun serta dijalankan secara independen melalui Compose masing-masing;
4. Compose root dapat menjalankan keduanya bersama;
5. seluruh runtime utama memiliki image development dan production yang berhasil dibangun;
6. satu npm lockfile root mencakup seluruh package Node;
7. PPID API tetap menjadi sumber kebenaran dan ownership migrasi tidak berubah;
8. MCP runtime platform berjalan pada development dan production;
9. MCP PPID menggunakan API PPID nyata, sedangkan fixture JSON hanya dipakai dalam test;
10. autentikasi, timeout, idempotency, rekonsiliasi, dan sanitasi lulus contract test;
11. baseline test kedua sistem tetap lulus; dan
12. dokumentasi root menjelaskan perintah mandiri serta agregat.

## Keputusan yang Dikunci

- Riwayat Git PPID tidak diimpor; hanya snapshot terbaru yang dimasukkan.
- Root repository tetap bernama `gemastik`.
- Struktur utama menggunakan `systems/platform` dan `systems/ppid`.
- Platform dan PPID tidak berbagi source aplikasi.
- Setiap sistem memiliki Compose mandiri, dan root memiliki Compose agregat.
- MCP server dijalankan dan dimiliki platform, tetapi dipisahkan dari proses web.
- MCP runtime berjalan pada development dan production.
- MCP runtime mengakses PPID melalui API, tidak melalui database langsung.
- PPID web dan PPID API tetap deployable secara independen.
- MCP Builder lengkap berada di luar scope desain ini.
