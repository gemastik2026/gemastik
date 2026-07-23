# Platform

Platform Layanan Publik berbasis AI dengan Gov-Agent concierge, agent management
workspace, dan MCP runtime.

## Components

| Component | Tech | Port |
|---|---|---|
| Web app | Next.js | 3000 |
| MCP runtime | Express | 3100 |
| Knowledge worker | Node.js | Profile: `worker` |

## Commands

| Perintah | Keterangan |
|---|---|
| `npm run dev` | Development (dari workspace root `systems/platform/web/`) |
| `npm run build` | Build production |
| `npm run lint` | Lint |
| `npm test` | Unit & integration tests |

## Run Standalone

```bash
# Dari root monorepo
npm run dev:platform

# Atau langsung dengan Compose
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml \
  --env-file systems/platform/.env up --build
```

## Key URLs

| Service | URL |
|---|---|
| Platform web | `http://localhost:3000` |
| MCP runtime | `http://localhost:3100` |
| Web health | `http://localhost:3000/api/health` |
| MCP health | `http://localhost:3100/healthz` |

## Environment

```bash
cp systems/platform/.env.example systems/platform/.env
```

Isi nilai Supabase URL, anon key, service role key, dan internal tokens pada
file `.env` yang telah disalin.

## Database

Platform menggunakan Supabase sebagai database. Migrasi dikelola di
`systems/platform/web/supabase/migrations/` dan diaplikasikan melalui
Supabase CLI.
