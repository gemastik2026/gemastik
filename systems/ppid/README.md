# PPID

Portal Layanan PPID Kabupaten Bojonegoro — permohonan informasi publik, keberatan
informasi, arsip data permohonan, dan server MCP untuk integrasi Gov-Agent.

Seluruh backend PPID berjalan sebagai dua aplikasi NestJS dengan PostgreSQL
mandiri. Tidak ada akun, endpoint, role, atau kredensial Supabase yang
dibutuhkan. Database dan lampiran privat disimpan pada volume Compose PPID.

## Komponen

| Komponen   | Teknologi           | Port container | Akses publik                                          |
| ---------- | ------------------- | -------------: | ----------------------------------------------------- |
| PostgreSQL | PostgreSQL 17       |           5432 | jaringan privat PPID                                  |
| API        | NestJS 11           |           8000 | jaringan privat PPID                                  |
| Web portal | Vite/React          |           8080 | ingress PPID                                          |
| MCP server | NestJS 11 + MCP SDK |           8001 | ingress PPID `/mcp`; port host hanya saat development |

## Mulai cepat

```bash
cp systems/ppid/.env.example systems/ppid/.env
# isi SECRET_KEY, PPID_POSTGRES_PASSWORD, PPID_INTEGRATION_TOKEN,
# PPID_MCP_ACCESS_TOKEN, FIRST_ADMIN_PASSWORD, dan CORS_ORIGINS

npm run dev:ppid
```

Perintah tersebut menjalankan PostgreSQL PPID, migrasi TypeORM, bootstrap admin
pertama, API, portal, dan MCP server. Untuk mode produksi:

```bash
npm run up:ppid
```

### Instalasi baru dari volume kosong

1. Salin `.env.example` menjadi `.env` dan isi nilai acak yang kuat.
2. Jalankan `npm run up:ppid`.
3. Compose membuat volume PostgreSQL dan upload baru, menjalankan
   `run-migrations.js`, lalu `run-bootstrap.js`, lalu API dan MCP.
4. Login admin pertama dengan `FIRST_ADMIN_USERNAME` dan
   `FIRST_ADMIN_PASSWORD`.
5. Periksa `http://localhost:8001/readyz` melalui jaringan privat MCP atau
   ingress PPID.

Menjalankan ulang migrasi dan bootstrap aman: migrasi yang sudah diterapkan
dilewati, dan bootstrap tidak mengubah akun yang sudah ada.

## URL penting

| Layanan           | URL                                |
| ----------------- | ---------------------------------- |
| API health        | `http://localhost:8000/api/health` |
| Portal web (dev)  | `http://localhost:5173`            |
| Portal web (prod) | `http://localhost:8080`            |
| MCP server (dev)  | `http://localhost:8001`            |
| MCP readiness     | `http://localhost:8001/readyz`     |
| PostgreSQL (dev)  | `127.0.0.1:5433`                   |

## Arsitektur

```text
HTTPS /mcp (PPID_MCP_ACCESS_TOKEN)
  -> ppid-mcp-server (NestJS, port 8001)
  -> private /integration/v1/* (PPID_INTEGRATION_TOKEN)
  -> ppid-api (NestJS, port 8000)
  -> ppid-db (PostgreSQL, schema ppid)
  -> ppid_uploads (volume privat)
```

- `ppid-api` adalah satu-satunya pemilik kredensial database dan direktori upload.
- `ppid-mcp-server` tidak menerima kredensial database; ia hanya memanggil
  `/integration/v1` lewat HTTP menggunakan token integrasi.
- Portal React tetap memakai kontrak HTTP `/api/...` yang sama.

## Database dan migrasi

Semua objek domain berada di schema `ppid`. TypeORM berjalan dengan
`synchronize: false`; tabel `ppid_migrations` mencatat migrasi yang sudah
diterapkan. Migrasi awal ada di
`systems/ppid/api/src/database/sql/0001-baseline.sql`.

Compose menjalankan migrasi otomatis sebelum API. Untuk one-shot:

```bash
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env \
  run --rm ppid-api node systems/ppid/api/dist/database/run-migrations.js
```

Bootstrap admin (idempoten):

```bash
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env \
  run --rm ppid-api node systems/ppid/api/dist/bootstrap/run-bootstrap.js
```

Untuk pengembangan langsung di host:

```bash
npm run migration:run --workspace @gemastik/ppid-api
npm run bootstrap --workspace @gemastik/ppid-api
```

### Reset database development

Database PPID sekarang mandiri, sehingga reset cukup menghapus volume proyek
Compose. Jangan lakukan pada produksi.

```bash
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env down -v
```

## Integration API

Integration API tersedia di bawah `/integration/v1/` dan tidak diekspos oleh
ingress portal. Akses memerlukan:

```
Authorization: Bearer <PPID_INTEGRATION_TOKEN>
```

Token harus minimal 32 karakter dan hanya dibagikan ke `ppid-mcp-server`.
Rate limit memakai `PPID_INTEGRATION_RATE_PER_MINUTE` dan
`PPID_INTEGRATION_BURST`.

Operasi idempoten mewajibkan header `Idempotency-Key`. Permintaan ulang dengan
payload dan lampiran identik mengembalikan `200` dengan status `duplicate`;
payload berbeda mengembalikan `409 IDEMPOTENCY_CONFLICT`. Ledger idempotensi
disimpan di `ppid.integration_idempotency`.

Kontrak: `systems/ppid/contracts/ppid-integration-v1.json`.

## MCP server

MCP v2 menyediakan 8 tool:

| MCP tool                             | Integration API                                       |
| ------------------------------------ | ----------------------------------------------------- |
| `ppid.validate_information_request`  | `POST /integration/v1/information-requests/validate`  |
| `ppid.create_information_request`    | `POST /integration/v1/information-requests`           |
| `ppid.validate_objection`            | `POST /integration/v1/objections/validate`            |
| `ppid.create_objection`              | `POST /integration/v1/objections`                     |
| `ppid.lookup_status`                 | `POST /integration/v1/information-requests/lookup`    |
| `ppid.search_public_information`     | `POST /integration/v1/public-information/search`      |
| `ppid.get_service_statistics`        | `POST /integration/v1/statistics`                     |
| `ppid.reconcile_information_request` | `POST /integration/v1/information-requests/reconcile` |

Kontrak: `contracts/ppid-mcp-v2.json`.

MCP server memakai port `8001`, menyajikan `/mcp`, `/healthz`, dan `/readyz`.
Autentikasi Bearer, pembatasan Origin, rate limit per kredensial, serta rotasi
token aktif/next dipertahankan. Shutdown menunggu sesi yang sedang berjalan.

### Rotasi token MCP

1. Isi `PPID_MCP_ACCESS_TOKEN_NEXT` dengan token baru.
2. Deploy ulang `ppid-mcp-server`; token aktif dan next sama-sama diterima.
3. Ubah kredensial koneksi MCP di Platform.
4. Jalankan health dan discovery.
5. Pindahkan token baru ke `PPID_MCP_ACCESS_TOKEN` dan kosongkan
   `PPID_MCP_ACCESS_TOKEN_NEXT`.
6. Pastikan token lama mendapat `401`.

## Rute API

### Publik

| Method | Path                                                |
| ------ | --------------------------------------------------- |
| POST   | `/api/public/permohonan`                            |
| POST   | `/api/public/permohonan/status`                     |
| POST   | `/api/public/permohonan/hasil/{berkas_id}/download` |
| POST   | `/api/public/keberatan`                             |
| GET    | `/api/public/data-permohonan`                       |

### Admin

| Method | Path                                        |
| ------ | ------------------------------------------- |
| POST   | `/api/auth/login`                           |
| POST   | `/api/auth/logout`                          |
| GET    | `/api/auth/me`                              |
| GET    | `/api/admin/permohonan`                     |
| GET    | `/api/admin/permohonan/{id}`                |
| POST   | `/api/admin/permohonan/{id}/approve`        |
| POST   | `/api/admin/permohonan/{id}/reject`         |
| GET    | `/api/admin/berkas/{id}/download`           |
| GET    | `/api/admin/keberatan`                      |
| GET    | `/api/admin/keberatan/{id}`                 |
| POST   | `/api/admin/keberatan/{id}/respond`         |
| GET    | `/api/admin/keberatan/{id}/berkas/download` |
| GET    | `/api/admin/dashboard/summary`              |
| GET    | `/api/admin/dashboard/activity`             |
| GET    | `/api/admin/dashboard/recent`               |
| GET    | `/api/admin/dashboard/recent-objections`    |

Operasi admin memerlukan cookie HttpOnly `access_token` dan Origin yang
diizinkan. Unduhan KTP, ToR, hasil, dan lampiran keberatan selalu privat.

## Penyimpanan lampiran

- Lampiran permohonan: `UPLOAD_DIR/applications/<id>/`
- Lampiran keberatan: `UPLOAD_DIR/objections/<id>/`
- `storage_path` selalu relatif terhadap `UPLOAD_DIR`.
- Volume Compose `ppid_uploads` dipasang di `/app/uploads`.
- Tidak ada direktori upload yang disajikan sebagai static files.

## Pengujian dan verifikasi

```bash
# API dengan PostgreSQL nyata (Docker mulai otomatis bila perlu)
npm run test:ppid-api

# Portal React
npm run test --workspace @gemastik/ppid-web

# Kontrak integration v1 dan MCP v2
npm run test --workspace @gemastik/ppid-mcp-server

# Lintas layanan: klien MCP -> MCP NestJS -> API NestJS -> PostgreSQL
npm run test:ppid-cross-plane
```

Uji API mencakup pengajuan, pelacakan, persetujuan/penolakan, unduh hasil,
keberatan, arsip publik, dasbor, akses tanpa izin, validasi berkas, dan
permintaan integrasi berulang. Uji lintas layanan memverifikasi baris database
langsung setelah alur MCP.

Untuk menguji stack Compose lengkap dengan volume terisolasi, gunakan nama
proyek Compose tersendiri:

```bash
docker compose -p ppid-test-$(date +%s) \
  -f systems/ppid/compose.yml --env-file systems/ppid/.env up -d --build --wait
docker compose -p ppid-test-$(date +%s) \
  -f systems/ppid/compose.yml --env-file systems/ppid/.env down -v
```

Nama proyek berbeda menghasilkan volume `*_ppid_postgres_data` dan
`*_ppid_uploads` yang terpisah dari stack development/produksi.

Pemeriksaan statis:

```bash
npm run lint --workspace @gemastik/ppid-api
npm run typecheck --workspace @gemastik/ppid-api
npm run lint --workspace @gemastik/ppid-mcp-server
npm run typecheck --workspace @gemastik/ppid-mcp-server
npm run build --workspace @gemastik/ppid-api
npm run build --workspace @gemastik/ppid-mcp-server
npm run verify:compose
```
