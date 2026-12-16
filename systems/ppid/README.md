# PPID Kabupaten Bojonegoro

[Gemastik](../../README.md) · [Portal web](web/README.md) · [Artefak desain](docs/artefak/README.md) · [Skenario BDD](docs/bdd/README.md)

Portal PPID melayani permohonan informasi publik, keberatan, dan arsip
permohonan. Warga juga dapat mengakses layanan melalui Gov-Agent.

## Arsitektur

```mermaid
flowchart LR
  platform[Platform] -->|HTTPS /mcp| mcp[ppid-mcp-server]
  mcp -->|/integration/v1| api[ppid-api]
  portal[ppid-web] -->|/api| api
  api --> db[(PostgreSQL)]
  api --> uploads[Volume privat]
```

- `ppid-api` adalah layanan aplikasi yang mengakses database dan direktori unggahan.
- `ppid-mcp-server` tidak menerima kredensial database. Layanan ini memanggil
  `/integration/v1` lewat HTTP menggunakan token integrasi.
- Portal React tetap memakai kontrak HTTP `/api/...` yang sama.

## Komponen

| Komponen   | Teknologi           | Port container | Akses publik                                            |
| ---------- | ------------------- | -------------: | ------------------------------------------------------- |
| PostgreSQL | PostgreSQL 17       |           5432 | jaringan privat PPID                                    |
| API        | NestJS 11           |           8000 | jaringan privat PPID                                    |
| Web portal | Vite/React          |           8080 | ingress PPID                                            |
| MCP server | NestJS 11 + MCP SDK |           8001 | ingress PPID `/mcp` (port host hanya saat pengembangan) |

## Mulai cepat

Untuk pengembangan mandiri, salin [.env.example](.env.example) ke
`systems/ppid/.env` jika belum ada. Isi konfigurasi di bawah, lalu jalankan
dari root repositori.

```sh
npm run dev:ppid
```

Compose menjalankan database, migrasi, bootstrap admin, API, portal, dan
server MCP. Buka [portal](http://localhost:5173) lalu periksa
[health API](http://localhost:8000/api/health) dan
[kesiapan MCP](http://localhost:8001/readyz). PostgreSQL pengembangan memakai
port host 5433 secara bawaan.

## Konfigurasi

| Variabel                                                           | Pemakaian                                                  |
| ------------------------------------------------------------------ | ---------------------------------------------------------- |
| `PPID_POSTGRES_USER`, `PPID_POSTGRES_PASSWORD`, `PPID_POSTGRES_DB` | PostgreSQL privat dan koneksi API                          |
| `SECRET_KEY`, `CORS_ORIGINS`                                       | Kunci sesi dan origin yang diizinkan                       |
| `FIRST_ADMIN_USERNAME`, `FIRST_ADMIN_PASSWORD`                     | Akun admin pertama, bootstrap mempertahankan akun yang ada |
| `PPID_MCP_ACCESS_TOKEN`                                            | Akses klien Platform ke MCP                                |
| `PPID_INTEGRATION_TOKEN`                                           | Akses privat dari MCP ke API                               |

Gunakan nilai acak yang berbeda, minimal 32 karakter untuk `SECRET_KEY`
dan masing-masing token.

## Integration API

Integration API tersedia di bawah `/integration/v1/` dan tidak diekspos oleh
ingress portal. Sertakan header berikut.

```
Authorization: Bearer <PPID_INTEGRATION_TOKEN>
```

Token harus minimal 32 karakter dan hanya dibagikan ke `ppid-mcp-server`.
Rate limit memakai `PPID_INTEGRATION_RATE_PER_MINUTE` dan
`PPID_INTEGRATION_BURST`.

Operasi idempoten mewajibkan header `Idempotency-Key`. Permintaan ulang dengan
payload dan lampiran identik mengembalikan `200` dengan status `duplicate`.
Payload berbeda mengembalikan `409 IDEMPOTENCY_CONFLICT`. Ledger idempotensi
disimpan di `ppid.integration_idempotency`.

Lihat [kontrak Integration API](contracts/ppid-integration-v1.json).

## MCP server

Server PPID menyediakan tiga skill, yaitu **Permohonan Informasi**,
**Keberatan Informasi**, dan **Status PPID**, serta sembilan tool MCP.
Tiga tool membuka tampilan [MCP Apps](../../packages/mcp-apps/README.md),
yaitu `ppid.open_information_form`, `ppid.open_objection_form`, dan
`ppid.open_status`. Enam tool MCP lainnya terhubung ke Integration API.
Pencarian dokumen yang sudah dipublikasikan tidak lagi menjadi layanan chat
tersendiri; pertanyaan dokumen memakai alur pengetahuan platform. Integrasi
pendataan arsip dan statistik tetap tersedia sebagai endpoint API internal,
bukan sebagai tool MCP.

| MCP tool                             | Integration API                                       |
| ------------------------------------ | ----------------------------------------------------- |
| `ppid.validate_information_request`  | `POST /integration/v1/information-requests/validate`  |
| `ppid.create_information_request`    | `POST /integration/v1/information-requests`           |
| `ppid.validate_objection`            | `POST /integration/v1/objections/validate`            |
| `ppid.create_objection`              | `POST /integration/v1/objections`                     |
| `ppid.lookup_status`                 | `POST /integration/v1/information-requests/lookup`    |
| `ppid.reconcile_information_request` | `POST /integration/v1/information-requests/reconcile` |

Endpoint Integration API yang tetap tersedia untuk kebutuhan internal dan
portal, meskipun bukan tool MCP:

| Endpoint internal                                | Kegunaan                                     |
| ------------------------------------------------ | -------------------------------------------- |
| `POST /integration/v1/public-information/search` | Pencarian catatan permohonan yang diputuskan |
| `POST /integration/v1/statistics`                | Statistik agregat layanan PPID               |

Klien membaca skema dan metadata melalui `tools/list`. Skema Zod di
[server.ts](mcp-server/src/ppid/server.ts) juga dipakai untuk memvalidasi hasil
operasi sebelum dikirim ke klien.

MCP server memakai port `8001`, menyajikan `/mcp`, `/healthz`, dan `/readyz`.
Autentikasi Bearer, pembatasan Origin, rate limit per kredensial, serta rotasi
token aktif/next dipertahankan. Shutdown menunggu sesi yang sedang berjalan.

### Rotasi token MCP

1. Isi `PPID_MCP_ACCESS_TOKEN_NEXT` dengan token baru.
2. Deploy ulang `ppid-mcp-server` agar token aktif dan next sama-sama diterima.
3. Ubah kredensial koneksi MCP di Platform.
4. Jalankan health dan discovery.
5. Pindahkan token baru ke `PPID_MCP_ACCESS_TOKEN` dan kosongkan
   `PPID_MCP_ACCESS_TOKEN_NEXT`.
6. Deploy ulang dan pastikan token lama mendapat `401`.

## Database dan migrasi

Semua objek domain berada di schema `ppid`. TypeORM berjalan dengan
`synchronize: false`. Tabel `ppid_migrations` mencatat migrasi yang sudah
diterapkan. Migrasi awal ada di
[baseline SQL](api/src/database/sql/0001-baseline.sql).

Compose menjalankan migrasi otomatis sebelum API. Untuk menjalankannya secara terpisah, gunakan perintah ini.

```bash
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env run --rm ppid-api node systems/ppid/api/dist/database/run-migrations.js
```

Bootstrap admin dapat dijalankan berulang kali.

```bash
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env run --rm ppid-api node systems/ppid/api/dist/bootstrap/run-bootstrap.js
```

Jika menjalankan API di host, atur koneksi database dan kredensial admin terlebih dahulu.

```bash
npm run migration:run --workspace @gemastik/ppid-api
npm run bootstrap --workspace @gemastik/ppid-api
```

## Penyimpanan lampiran

- Lampiran permohonan di `UPLOAD_DIR/applications/<id>/`
- Lampiran keberatan di `UPLOAD_DIR/objections/<id>/`
- `storage_path` selalu relatif terhadap `UPLOAD_DIR`.
- Volume Compose `ppid_uploads` dipasang di `/app/uploads`.
- Tidak ada direktori upload yang disajikan sebagai static files.

## Pengujian dan verifikasi

Siapkan [dependensi dan MCP Apps](../../CONTRIBUTING.md) terlebih dahulu.

```bash
# API dengan PostgreSQL nyata (Docker mulai otomatis bila perlu)
npm run test:ppid-api

# Portal React
npm run test --workspace @gemastik/ppid-web

# Kontrak integrasi dan skema tool MCP
npm run test --workspace @gemastik/ppid-mcp-server

# Lintas layanan: klien MCP -> MCP NestJS -> API NestJS -> PostgreSQL
npm run test:ppid-cross-plane
```

Uji API mencakup pengajuan, pelacakan, persetujuan/penolakan, unduh hasil,
keberatan, pencarian arsip dan statistik melalui endpoint Integration API
internal, dasbor, akses tanpa izin, validasi berkas, dan permintaan integrasi
berulang. Uji lintas layanan menguji pengajuan melalui MCP hingga API dengan
PostgreSQL nyata. Test MCP memeriksa tiga skill, sembilan tool, resource yang
tersisa, serta penolakan tool dan URI layanan Informasi Publik yang dihapus.

Untuk menguji stack Compose dari volume kosong, gunakan `npm run test:ppid-compose`.
[Skrip uji](../../scripts/test-ppid-compose.mjs) membuat proyek sementara dengan
port terpisah dan membersihkan volume uji setelah selesai.

## Produksi

Siapkan secret khusus produksi dan origin HTTPS. Jalankan dari root repositori.

```sh
npm run up:ppid
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env ps
```

Periksa portal melalui ingress (port web bawaan 8080) dan login admin awal.
Periksa `/readyz` dari jaringan privat MCP pada port 8001. Publikasikan `/mcp`
melalui ingress HTTPS. Batasi API integrasi, database, dan volume unggahan
pada jaringan atau layanan privat. Cadangkan database dan unggahan bersama-sama.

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
