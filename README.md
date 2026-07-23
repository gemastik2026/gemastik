# Gemastik — Platform Pemerintahan & PPID Monorepo

Monorepo yang menyatukan Platform Layanan Publik berbasis AI (Gov-Agent) dan Portal
PPID Kabupaten Bojonegoro dalam satu workspace dengan kontrak integrasi yang
diverifikasi.

## Arsitektur

```text
                         ┌─────────────────────────┐
                         │    Gemastik Monorepo     │
                         └───────────┬─────────────┘
                                     │
              ┌──────────────────────┼──────────────────────┐
              │                      │                      │
   ┌──────────▼──────────┐ ┌────────▼────────┐ ┌───────────▼───────────┐
   │ systems/platform/   │ │  contracts/     │ │ systems/ppid/          │
   │                     │ │                 │ │                        │
   │ • web (Next.js)     │ │ • ppid-         │ │ • api (FastAPI)        │
   │ • mcp-runtime       │ │   integration   │ │ • web (Vite/React)     │
   │ • knowledge-worker  │ │ • ppid-mcp       │ │ • docs (artifacts)     │
   └─────────────────────┘ └─────────────────┘ └────────────────────────┘
```

Platform dan PPID dapat dijalankan secara terpisah (standalone) atau bersamaan
(aggregate) melalui Compose.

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
| `npm run up` | Aggregate production |
| `npm run up:platform` | Platform production |
| `npm run up:ppid` | PPID production |
| `npm run build` | Build all images |
| `npm run lint` | Lint all workspaces |
| `npm run typecheck` | Typecheck all workspaces |
| `npm test` | Run all tests |
| `npm run test:ppid-api` | PPID API tests only |
| `npm run verify` | Full verification suite |

## Workspace Structure

| Workspace | Package | Lokasi |
|---|---|---|
| Platform web app | `@gemastik/platform-web` | `systems/platform/web/` |
| MCP runtime | `@gemastik/platform-mcp-runtime` | `systems/platform/mcp-runtime/` |
| PPID web portal | `@gemastik/ppid-web` | `systems/ppid/web/` |
| PPID API | (Python) | `systems/ppid/api/` |

## Service Names

| Service | Port | Health |
|---|---|---|
| `platform-web` | 3000 | `/api/health` |
| `platform-mcp-runtime` | 3100 | `/healthz` |
| `platform-knowledge-worker` | — | Profile: `worker` |
| `ppid-api` | 8000 | `/api/health` |
| `ppid-web` | 8080 (prod) / 5173 (dev) | `/healthz` |

## Migration Ownership

- **Platform Supabase** → `systems/platform/web/supabase/migrations/`
- **PPID Alembic** → `systems/ppid/api/alembic/versions/`

PPID migration one-shot:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

## Security Statement

> MCP runtime never accesses PPID database directly. All PPID data flows through
> the integration API (`/integration/v1/*`) authenticated with a bearer token.

## Secret Ownership

| Secret | Platform | PPID |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | web | — |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | web | — |
| `SUPABASE_SECRET_KEY` | web, knowledge-worker | — |
| `APP_URL` | web, knowledge-worker | — |
| `PLATFORM_MCP_INTERNAL_TOKEN` | web, mcp-runtime | — |
| `MCP_RUNTIME_INTERNAL_TOKEN` | mcp-runtime | — |
| `POSTGRES_*` | — | ppid-api |
| `SECRET_KEY` | — | ppid-api |
| `PPID_INTEGRATION_TOKEN` | mcp-runtime | ppid-api |
| `DATABASE_MIGRATION_URL` | — | ppid-api (one-shot) |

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
```

Isi nilai sebenarnya pada setiap file `.env`.

## Documentation

- [Monorepo Compose Operations](docs/operations/monorepo-compose.md)
- [PPID Integration Guide](docs/operations/ppid-integration.md)
- [LlamaIndex Gov-Agent Operations](docs/operations/llamaindex-gov-agent.md)
- [PPID System](systems/ppid/README.md)
- [Platform System](systems/platform/README.md)

## Contracts

- `contracts/ppid-integration-v1.json` — PPID Integration API contract
- `contracts/ppid-mcp-v2.json` — PPID MCP Tool contract
