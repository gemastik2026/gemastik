# Gemastik — Platform Pemerintahan & PPID Monorepo

Monorepo yang menyatukan Platform Layanan Publik berbasis AI (Gov-Agent),
portal layanan PPID, serta workspace admin internal Dukcapil dan DPMPTSP
Kabupaten Bojonegoro dalam satu workspace dengan kontrak integrasi yang
diverifikasi.

## Arsitektur

```text
Platform web
  -> encrypted mcp_connections URL + Bearer credential
  -> HTTPS /mcp owned by PPID
  -> ppid-mcp-server
  -> private /integration/v1/* with a different Bearer credential
  -> ppid-api domain services
  -> PPID database and private uploads
```

- Platform does not operate institution MCP servers.
- PPID publishes and operates its own MCP endpoint.
- Platform needs only the MCP URL and MCP credential.
- The PPID Integration API is private to the PPID plane.
- PPID remains the administrative source of truth.
- PPID MCP unavailability does not mean a record or request does not exist.

Platform dan PPID dapat dijalankan secara terpisah (standalone) atau bersamaan
(aggregate) melalui Compose. Dukcapil dan DPMPTSP mengikuti pola yang sama dan
memiliki API, database, workspace admin, serta MCP server masing-masing. Kanal
warga untuk dua instansi tersebut hanya MCP; web instansi tidak memuat portal
publik.

## Prasyarat

- Node.js 22+ dan npm 10+
- Python 3.13+
- Docker Compose 2.20+

## Quick Start

| Perintah | Keterangan |
|---|---|
| `npm run dev` | Aggregate development stack |
| `npm run dev:platform` | Platform only |
| `npm run dev:ppid` | PPID only |
| `npm run dev:dukcapil` | Dukcapil only |
| `npm run dev:dpmptsp` | DPMPTSP only |
| `npm run up` | Aggregate production |
| `npm run up:platform` | Platform production |
| `npm run up:ai-plane` | AI Plane production (dengan Firecrawl) |
| `npm run up:ppid` | PPID production |
| `npm run build` | Build all images |
| `npm run lint` | Lint all workspaces |
| `npm run typecheck` | Typecheck all workspaces |
| `npm test` | Run all tests |
| `npm run test:ppid-api` | PPID API tests only |
| `npm run verify` | Full verification suite |

## Workspace Structure

| Workspace | Package | Lokasi |
|---|---|---|---|
| Platform web app | `@gemastik/platform-web` | `systems/platform/web/` |
| PPID MCP server | `@gemastik/ppid-mcp-server` | `systems/ppid/mcp-server/` |
| PPID web portal | `@gemastik/ppid-web` | `systems/ppid/web/` |
| PPID API | (Python) | `systems/ppid/api/` |
| Dukcapil API/MCP/admin workspace | (Python/Node/React) | `systems/dukcapil/` |
| DPMPTSP API/MCP/admin workspace | (Python/Node/React) | `systems/dpmptsp/` |
| AI-plane Firecrawl module | (Docker) | `systems/ai-plane/compose.firecrawl.yml` |

## Service Ownership

| Service | Owner | Container port | Public exposure |
| --- | --- | ---: | --- |
| `platform-web` | Platform | 3000 | Platform ingress |
| `platform-scraping-worker` | Platform production | (host/worker profile) | — |
| `ppid-web` | PPID | 8080 | PPID TLS ingress |
| `ppid-api` | PPID | 8000 | private network only |
| `ppid-mcp-server` | PPID | 8001 | PPID ingress `/mcp`; host port only in development |
| `dukcapil-web` | Dukcapil admin workspace | 8080 | admin ingress only |
| `dukcapil-api` | Dukcapil | 8000 | private network only |
| `dukcapil-mcp-server` | Dukcapil | 8101 | Dukcapil ingress `/mcp`; host port only in development |
| `dpmptsp-web` | DPMPTSP admin workspace | 8080 | admin ingress only |
| `dpmptsp-api` | DPMPTSP | 8000 | private network only |
| `dpmptsp-mcp-server` | DPMPTSP | 8201 | DPMPTSP ingress `/mcp`; host port only in development |
| Firecrawl module (5 services) | AI Plane | 3002 (loopback only) | AI-server loopback; private Tailscale egress proxy |

## Migration Ownership

- **Platform NestJS + PostgreSQL** → `systems/platform/api/src/database/migrations/` (TypeORM migrations)
- **PPID Alembic** → `systems/ppid/api/alembic/versions/` (dedicated `ppid` schema, including `alembic_version`)

PPID migration one-shot:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

## Security Boundary

Platform holds one encrypted MCP credential per institution. No database
credential, no Integration API token, no upload storage access.

PPID holds every other credential including the Integration API token, database
credentials, encryption keys, and upload storage. The `ppid-mcp-server` receives
only the Integration API token (to call `ppid-api`) and never receives database
credentials.

Dukcapil and DPMPTSP apply the same boundary: their MCP server receives only
their institution Integration API token, while the Platform stores only the
institution MCP bearer credential.

PPID database objects live in the dedicated `ppid` schema of the shared
Supabase project, separate from Platform tables in `public`. The `ppid_app`
runtime role holds privileges only inside the `ppid` schema
(`search_path=ppid`, no GRANTs in `public`), so PPID tables are invisible to
the Supabase Data API and unreachable through Platform credentials.

## Secret Ownership

| Secret | Platform | PPID |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | web | — |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | web | — |
| `SUPABASE_SECRET_KEY` | web, knowledge-worker | — |
| `APP_URL` | web, knowledge-worker | — |
| `POSTGRES_*` | — | ppid-api only |
| `SECRET_KEY` | — | ppid-api |
| `PPID_INTEGRATION_TOKEN` | — | ppid-api, ppid-mcp-server |
| `PPID_MCP_ACCESS_TOKEN` | web (credential value) | ppid-mcp-server |
| `PPID_MCP_ACCESS_TOKEN_NEXT` | — | ppid-mcp-server |
| `DATABASE_MIGRATION_URL` | — | ppid-api (one-shot) |

Database credentials (`POSTGRES_*`, `DATABASE_*`) appear only on `ppid-api`.

## PPID MCP Access Token

Two distinct credentials control PPID MCP access:

| Credential | Purpose | Owner |
|---|---|---|
| `PPID_MCP_ACCESS_TOKEN` | Platform-to-PPID MCP authentication | Platform web stores encrypted; PPID MCP server validates |
| `PPID_INTEGRATION_TOKEN` | PPID MCP server-to-PPID API authentication | PPID MCP server and PPID API share |

### Active/Next Overlap Rotation

1. set the new value in `PPID_MCP_ACCESS_TOKEN_NEXT`;
2. redeploy PPID MCP and verify both credentials;
3. update the encrypted Platform connection credential;
4. run health and discovery;
5. promote the new credential to `PPID_MCP_ACCESS_TOKEN`;
6. clear `PPID_MCP_ACCESS_TOKEN_NEXT`; and
7. verify the old credential receives 401.

## Bootstrap

### Aggregate development

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env exec \
  -e PPID_MVP_FIXTURE_CONFIRMED=true \
  -e PPID_ADAPTER_ENDPOINT=http://ppid-mcp-server:8001/mcp \
  -e PPID_ADAPTER_BEARER_TOKEN \
  platform-web \
  npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  ppid /usr/src/app/systems/platform/web/README.md
```

The command updates an existing `PPID Adapter`, invalidates stale discovery/mappings,
checks health, discovers all eight tools at a new revision, rebuilds mappings, runs
required scenarios, and republishes.

### Dukcapil or DPMPTSP bootstrap

The institution bootstrap discovers the nine qualified tools from the selected
institution MCP, verifies the catalog, and only then publishes three
institution-scoped Skills. It never accepts database or Integration API
credentials from the Platform.

```bash
npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- \
  dukcapil systems/dukcapil/README.md
npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- \
  dpmptsp systems/dpmptsp/README.md
```

Set `DUKCAPIL_ADAPTER_*` or `DPMPTSP_ADAPTER_*` in the Platform environment;
the bearer token must be at least 32 characters. The service brief path can be
any approved Markdown source owned by the institution.

### Deployed PPID endpoint

```bash
npm run bootstrap:ppid-mvp --workspace @gemastik/platform-web -- \
  ppid https://<host-milik-ppid>/mcp
```

## Failure Behavior

- Platform `/api/health` remains live when PPID stops.
- The PPID connection becomes unhealthy and the citizen-facing response says the
  service is temporarily unavailable.
- Other institutions and agents continue operating.
- After PPID returns, health and discovery recover without restarting Platform.
- Unknown mutations are reconciled and never automatically resubmitted.

## Deployment Modes

### Standalone Platform

```bash
npm run dev:platform
# atau
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env up --build
```

### Standalone PPID

```bash
npm run dev:ppid
# atau
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env up --build
```

### Aggregate (Platform + PPID)

```bash
npm run dev
# atau
docker compose -f compose.yml -f compose.dev.yml --env-file .env up --build
```

## Environment Setup

```bash
cp .env.example .env
cp systems/platform/.env.example systems/platform/.env
cp systems/ppid/.env.example systems/ppid/.env
cp systems/dukcapil/.env.example systems/dukcapil/.env
cp systems/dpmptsp/.env.example systems/dpmptsp/.env
cp systems/ai-plane/.env.example systems/ai-plane/.env
```

Isi nilai sebenarnya pada setiap file `.env`.

## AI Plane (mandiri)

AI Plane dapat dijalankan secara mandiri tanpa Platform, PPID, Dukcapil, atau
DPMPTSP. Berkas `systems/ai-plane/compose.yml` sudah menyertakan modul Firecrawl,
sehingga satu perintah menjalankan layanan AI Plane dan Firecrawl saja.

### Persiapan host

Prasyarat yang harus disediakan host:

- GPU NVIDIA yang dikonfigurasi sebagai perangkat `1`; layanan `ai-inference`
  memakai `device_ids: ["1"]`.
- Model lokal yang sudah tersedia di bawah `${AI_PLANE_HOME}/data/models/`,
  termasuk snapshot `bge-reranker-v2-m3` dan pipeline MinerU sesuai
  `systems/ai-plane/models.lock.json`.
- Ollama yang berjalan dan dapat dijangkau dari container melalui
  `AI_PLANE_OLLAMA_URL`.

Salin env contoh, lalu isi nilai khusus host:

```bash
cp systems/ai-plane/.env.example systems/ai-plane/.env
```

| Variabel | Keterangan |
|---|---|
| `AI_PLANE_HOME` | Direktori data absolut di host (mis. `/srv/ai-plane`) yang dapat ditulis oleh `AI_PLANE_UID`/`AI_PLANE_GID`; menyimpan model, index slot, dan data Firecrawl. |
| `AI_PLANE_RELEASE_SHA` | Commit rilis 40 karakter; dipakai sebagai tag image dan argumen build. |
| `AI_PLANE_UID` / `AI_PLANE_GID` | UID dan GID host yang menjalankan container; isi dengan output `id -u` dan `id -g`. |
| `AI_PLANE_INDEX_SLOT` | Slot index aktif, mis. `default`. |
| `AI_PLANE_OLLAMA_URL` | Endpoint Ollama yang dapat dijangkau container, default `http://host.docker.internal:11434`. |
| `AI_PLANE_SERVICE_TOKEN` | Token layanan minimal 32 karakter acak. |
| `AI_PLANE_SIGNING_SECRET` | Kunci penandatanganan base64 dari 32 byte acak. |
| `POSTGRES_PASSWORD` | Kata sandi PostgreSQL LightRAG yang panjang dan acak. |
| `FIRECRAWL_POSTGRES_PASSWORD` | Kata sandi PostgreSQL Firecrawl, minimal 32 karakter acak. |
| `FIRECRAWL_BULL_AUTH_KEY` | Secret acak 32 karakter yang berbeda dari kata sandi. |

### Menjalankan dan memverifikasi

```bash
npm run up:ai-plane
```

Perintah tersebut setara dengan:

```bash
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env up -d --build
```

Pastikan hanya layanan AI Plane dan Firecrawl yang dipilih:

```bash
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env config --services
```

Hasil yang diharapkan: `ai-inference`, `lightrag-adapter`, `lightrag-postgres`,
`mineru-api`, `firecrawl-api`, `firecrawl-playwright`, `firecrawl-postgres`,
`firecrawl-rabbitmq`, dan `firecrawl-redis`. Layanan Platform, PPID, Dukcapil,
dan DPMPTSP tidak ikut dijalankan.

Setelah stack berjalan, periksa kesehatan layanan dengan env file yang sama:

```bash
docker compose -f systems/ai-plane/compose.yml --env-file systems/ai-plane/.env ps
```

`lightrag-adapter` hanya membuka port loopback `127.0.0.1:9621` dan
`firecrawl-api` hanya `127.0.0.1:3002`; layanan lain tidak mengekspos port host.

## Private AI-plane connectivity

The aggregate platform uses `ai-plane-tunnel` as a private Tailscale egress
proxy. The application-facing URLs remain unchanged:
`http://ai-plane-tunnel:19621`, `http://ai-plane-tunnel:3002`, and
`http://ai-plane-tunnel:11434`.

```text
platform services -> ai-plane-tunnel (Tailscale egress proxy)
                 -> shared AI-server Tailscale FQDN
                 -> private Serve TCP 19621/3002/11434
                 -> AI-server loopback 9621/3002/11434
```

The owner prepares the AI server through the existing operator-only SSH
configuration:

```bash
scripts/ai-plane-tailscale install
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml logs -f tailscale'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'
```

Share only this Tailscale node. Grant the collaborator's actual email only
TCP `19621`, `3002`, and `11434`; exclude `22` and add no tag, subnet route,
exit-node, SSH, or Funnel capability.

On a collaborator checkout, run the commands from the monorepo root:

```bash
cd /path/to/gemastik
cp .env.example .env
# Set AI_SERVER_TAILSCALE_FQDN to the shared node's .ts.net FQDN.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env
# Complete the printed browser login and accept the machine share.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env

# Local development: build the development images before starting the client.
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d --build --wait

# Open http://localhost:3000 (use localhost, not 127.0.0.1).
curl -fsS http://localhost:3000/api/health
curl -fsS http://localhost:8000/api/health
curl -fsS http://localhost:8001/readyz
```

For a production deployment, use the production Compose file only with the
production HTTPS/origin configuration:

```bash
docker compose -f compose.yml --env-file .env up -d --build --wait
```

Missing authentication, a revoked share, or a missing Grant leaves
`ai-plane-tunnel` unhealthy. There is no public, Cloudflare, or credential
fallback. Restarts and recreates may reuse the named state volume; rollback
must stop the Tailscale service without deleting that volume.

## Documentation

- [Monorepo Compose Operations](docs/operations/monorepo-compose.md)
- [PPID Integration Guide](docs/operations/ppid-integration.md)
- [LightRAG AI Plane Operations](docs/operations/lightrag-ai-plane.md)
- [Firecrawl Admin Scraping](docs/operations/firecrawl-admin-scraping.md)
- [Tailscale AI-plane Connectivity Acceptance](docs/quality/tailscale-ai-plane-connectivity-acceptance.md)
- [Firecrawl Acceptance Evidence](docs/quality/firecrawl-admin-scraping-acceptance.md)
- [PPID System](systems/ppid/README.md)
- [Platform System](systems/platform/README.md)

### Firecrawl Architecture

- **Platform production** owns `platform-scraping-worker` — the control-plane side that enqueues, leases, and monitors scrape runs. Platform does **not** run Firecrawl itself.
- **AI plane** owns and operates the five-service Firecrawl module (`systems/ai-plane/compose.firecrawl.yml`): API server, Playwright service, Redis, RabbitMQ, and Postgres. Only the AI-server loopback port 3002 is published.
- **Aggregate/standalone development** uses the private Tailscale egress proxy (`ai-plane-tunnel`) to reach the AI-server Firecrawl instance.
- **`systems/platform/scripts/firecrawl-e2e`** is the only local Firecrawl startup script — it starts an isolated Firecrawl stack for E2E tests.
- **Gov-Agent and existing active knowledge** remain available during Firecrawl outages. The control plane detects Firecrawl unavailability, retries with bounded backoff, and never loses run state stored in PostgreSQL.

## Contracts

- `contracts/ppid-integration-v1.json` — PPID Integration API contract (moved to `systems/ppid/contracts/`)
- `contracts/ppid-mcp-v2.json` — PPID MCP Tool contract
