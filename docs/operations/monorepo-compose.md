# Monorepo Compose Operations

Panduan operasional untuk menjalankan, melakukan health check, migrasi, backup,
dan troubleshooting seluruh layanan dalam monorepo Gemastik.

## Platform-web Creator runtime

Creator shell execution belongs to `platform-web`, not the AI-plane. The image
must contain Bubblewrap, the seccomp filter, and the fixed runtime toolchain.
The session registry is one-replica and process-local: no Creator workspace is
stored in a database or shared volume. An idle session expires after **30 menit**
and the sweeper runs setiap **lima menit**; restart loss is expected.
The only agent filesystem capability is `exec_shell`, with fixed command,
output, wall-time, file-count, and package-size limits.

```bash
curl -fsS http://localhost:3000/api/health
cd systems/platform/web
npm run verify:skill-creator
```

The old AI-plane Creator sandbox is not part of Compose. Do not add a service,
port, image, tunnel, or fixture for it. The platform-web Bubblewrap runtime is
the security boundary. For operational details and the safe rollback path,
see [Skill Creator session shell](skill-creator.md).

Fast rollback sets `SKILL_CREATOR_ENABLED=false` and redeploys platform-web;
manual editor continuity remains available.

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

### Firecrawl (AI-plane module)

Firecrawl scraping services run on the AI server, accessible through the
private Tailscale egress proxy. The aggregate service URLs remain
`http://ai-plane-tunnel:19621`, `http://ai-plane-tunnel:3002`, and
`http://ai-plane-tunnel:11434`.

```text
platform services -> ai-plane-tunnel (Tailscale egress proxy)
                 -> shared AI-server Tailscale FQDN
                 -> private Serve TCP 19621/3002/11434
                 -> AI-server loopback 9621/3002/11434
```

Owner setup and evidence use the operator-only SSH path:

```bash
scripts/ai-plane-tailscale install
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml logs -f tailscale'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'
```

Share only this node and Grant the collaborator's actual email TCP `19621`,
`3002`, and `11434`. Exclude `22`, tags, subnet routes, exit-node, SSH, and
Funnel capability. The operator SSH configuration remains outside aggregate
containers and collaborator checkouts.

Collaborator setup:

```bash
cd /path/to/gemastik
cp .env.example .env
# Set AI_SERVER_TAILSCALE_FQDN to the shared node's .ts.net FQDN.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env
# Complete the printed browser login and accept the machine share.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env

# Local development: rebuild so development targets are not replaced by stale images.
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d --build --wait

# Open http://localhost:3000 (use localhost, not 127.0.0.1).
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:8000/api/health
curl -fsS http://localhost:8001/readyz
```

For production, use the production Compose file only with production HTTPS and
origin settings:

```bash
docker compose -f compose.yml --env-file .env up -d --build --wait
```

Absent authentication, a revoked share, or a missing Grant leaves
`ai-plane-tunnel` unhealthy; there is no public or Cloudflare fallback. The
named Tailscale state volume must survive restarts, recreates, and rollback.

Aggregate health/recovery:

```bash
docker compose -f compose.yml --env-file .env restart ai-plane-tunnel
docker compose -f compose.yml --env-file .env ps ai-plane-tunnel

# Verify Firecrawl API via tunnel
curl http://ai-plane-tunnel:3002/
```

For local E2E testing (development only):

```bash
systems/platform/scripts/firecrawl-e2e
```

This starts an isolated Firecrawl stack with fixture server, Playwright, Redis,
RabbitMQ, and Postgres, runs the E2E suite, and tears everything down.

See [Firecrawl Admin Scraping](firecrawl-admin-scraping.md) for full operations.

## Health / Readiness URLs

| Service | URL | Method |
|---|---|---|
| `platform-web` | `http://localhost:3000/api/health` | GET |
| `ppid-api` | `http://localhost:8000/api/health` | GET |
| `ppid-web` | `http://localhost:8080/healthz` | GET |
| `ppid-mcp-server` | `http://localhost:8001/readyz` | GET |
| `ai-plane-tunnel` | `http://ai-plane-tunnel:3002/` (Firecrawl API health) | GET |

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

## PPID MCP Credential Rotation

Urutan rotasi kredensial MCP yang aman (menggunakan overlap window):

1. set the new value in `PPID_MCP_ACCESS_TOKEN_NEXT`;
2. redeploy PPID MCP and verify both credentials;
3. update the encrypted Platform connection credential;
4. run health and discovery;
5. promote the new credential to `PPID_MCP_ACCESS_TOKEN`;
6. clear `PPID_MCP_ACCESS_TOKEN_NEXT`; and
7. verify the old credential receives 401.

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
curl http://localhost:8001/readyz
```

### PPID API tidak bisa konek ke Supabase

- Periksa `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`
- Gunakan Shared Pooler (port 6543, session mode) untuk IPv4
- Gunakan direct connection untuk IPv6
- Jangan gunakan transaction mode (port 6543) untuk Alembic

### PPID MCP tidak bisa menjangkau PPID API

- Periksa `PPID_API_INTERNAL_URL` di environment `ppid-mcp-server` — harus `http://ppid-api:8000`
- Periksa `PPID_INTEGRATION_TOKEN` konsisten antara `ppid-mcp-server` dan `ppid-api`
- Pastikan kedua service berada di Docker network yang sama
