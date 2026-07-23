# Monorepo Compose Operations

Panduan operasional untuk menjalankan, melakukan health check, migrasi, backup,
dan troubleshooting seluruh layanan dalam monorepo Gemastik.

## Prerequisites

| Dependency | Minimum Version |
|---|---|
| Node.js | 22 |
| npm | 10 |
| Python | 3.13 |
| Docker | 24 |
| Docker Compose | 2.20 |

## Environment Setup

Setiap sistem memiliki file `.env.example`. Salin dan isi nilai sebenarnya:

```bash
cp .env.example .env
cp systems/platform/.env.example systems/platform/.env
cp systems/ppid/.env.example systems/ppid/.env
```

## Standalone Commands

### Platform Only

```bash
# Development
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env up --build

# Production
docker compose -f systems/platform/compose.yml \
  --env-file systems/platform/.env up -d --build
```

### PPID Only

```bash
# Development
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env up --build

# Production
docker compose -f systems/ppid/compose.yml \
  --env-file systems/ppid/.env up -d --build
```

### Knowledge Worker (Platform)

```bash
docker compose -f systems/platform/compose.yml \
  --env-file systems/platform/.env --profile worker up -d --build
```

## Aggregate Command

Menjalankan Platform dan PPID bersamaan:

```bash
# Development
docker compose -f compose.yml -f compose.dev.yml --env-file .env up --build

# Production
docker compose -f compose.yml --env-file .env up -d --build
```

File `compose.yml` root menggunakan `include` untuk merujuk Compose file setiap
sistem. File `.env` root harus memuat seluruh variabel yang dibutuhkan oleh
kedua sistem.

## Health / Readiness URLs

| Service | URL | Method |
|---|---|---|
| `platform-web` | `http://localhost:3000/api/health` | GET |
| `platform-mcp-runtime` | `http://localhost:3100/healthz` | GET |
| `ppid-api` | `http://localhost:8000/api/health` | GET |
| `ppid-web` | `http://localhost:8080/healthz` | GET |

Semua service mengembalikan HTTP 200 saat sehat. Interval healthcheck Compose
adalah 10 detik dengan timeout 5 detik dan 6 retry.

## Migration

### PPID Alembic (One-shot)

Migration PPID dijalankan melalui container one-shot dengan override Compose:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

Override `compose.migrate.yml` menyediakan `DATABASE_MIGRATION_URL` (owner
connection) untuk operasi DDL. Service `ppid-api` normal hanya menggunakan
role `ppid_app` dengan hak DML minimum.

### Platform Supabase

Migrasi Platform dikelola melalui Supabase CLI dan disimpan di
`systems/platform/web/supabase/migrations/`. Migrasi diaplikasikan ke project
Supabase melalui:

```bash
supabase db push     # development
supabase db push --linked  # linked production project
```

Atau melalui dashboard Supabase untuk managed deployments.

## Named Volume Backup / Restore

Volume `ppid_uploads` menyimpan KTP, ToR, hasil permohonan, dan berkas
pendukung keberatan.

### Backup

```bash
docker run --rm -v ppid_ppid_uploads:/data -v $(pwd)/backups:/backup \
  alpine tar czf /backup/ppid-uploads-$(date +%Y%m%d).tar.gz -C /data .
```

### Restore

```bash
docker run --rm -v ppid_ppid_uploads:/data -v $(pwd)/backups:/backup \
  alpine tar xzf /backup/ppid-uploads-YYYYMMDD.tar.gz -C /data
```

## TLS

Semua komunikasi antar service container-layer menggunakan HTTP polos di
dalam Docker network. Untuk deployment production, TLS harus diterminasi
oleh reverse proxy atau load balancer yang berada di depan port yang
diekspos. Internal container network tidak memerlukan TLS, tetapi
koneksi ke Supabase eksternal menggunakan TLS (`DATABASE_SSLMODE=require`).

## Credential Rotation

Urutan rotasi kredensial yang aman:

1. Buat credential baru di sistem target (Supabase project, dll.)
2. Perbarui file `.env` dengan credential baru **tanpa** menghapus yang lama
3. Restart service satu per satu:
   ```bash
   docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env up -d --no-deps ppid-api
   docker compose -f systems/platform/compose.yml --env-file systems/platform/.env up -d --no-deps platform-mcp-runtime
   ```
4. Verifikasi health semua service
5. Hapus credential lama dari sistem target
6. Hapus credential lama dari file `.env`

Lakukan rotasi secara terpisah untuk setiap sistem.

## Graceful Shutdown

Semua service menerima `SIGTERM` dengan grace period 30 detik. Service akan:

1. Berhenti menerima koneksi baru
2. Menyelesaikan request yang sedang berjalan
3. Menutup koneksi database
4. Exit

```bash
docker compose -f compose.yml --env-file .env stop
```

Untuk force kill setelah grace period habis:

```bash
docker compose -f compose.yml --env-file .env kill
```

## Rollback

Untuk kembali ke commit sebelum perubahan besar:

```bash
git log --oneline -10
git revert <commit> --no-edit
# atau
git reset --hard <pre-move-commit>
```

Setelah rollback kode, pastikan untuk:
- Menjalankan `docker compose build` ulang
- Memeriksa apakah migrasi database perlu di-rollback (Alembic `downgrade`)

## Troubleshooting

### Service tidak sehat setelah startup

```bash
# Periksa log
docker compose -f compose.yml --env-file .env logs -f

# Periksa status container
docker compose -f compose.yml --env-file .env ps

# Uji health endpoint langsung
curl http://localhost:8000/api/health
curl http://localhost:3000/api/health
curl http://localhost:3100/healthz
```

### PPID API tidak bisa konek ke Supabase

- Periksa `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`
- Gunakan Shared Pooler (port 6543, session mode) untuk IPv4
- Gunakan direct connection untuk IPv6
- Jangan gunakan transaction mode (port 6543) untuk Alembic

### MCP runtime tidak bisa menjangkau PPID API

- Periksa `PPID_API_BASE_URL` di environment platform — harus `http://ppid-api:8000`
- Periksa `PPID_INTEGRATION_TOKEN` konsisten antara platform dan PPID
- Pastikan kedua system berada di Docker network yang sama (aggregate Compose)
