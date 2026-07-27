# Platform

Platform Layanan Publik berbasis AI dengan Gov-Agent concierge, agent management
workspace, dan PPID MCP adapter untuk integrasi dengan sistem PPID.

## Components

| Component | Tech | Port |
|---|---|---|---|
| Web app | Next.js | 3000 |
| Knowledge worker | Node.js | Profile: `worker` |
| Scraping worker | Node.js | Profile: `worker` — connects to AI-plane Firecrawl via tunnel |

## Architecture

```text
Platform web
  -> encrypted mcp_connections (URL + Bearer credential)
  -> HTTPS /mcp owned by PPID
  -> ppid-mcp-server
  -> private /integration/v1/* (different Bearer)
  -> ppid-api
```

Platform does not operate institution MCP servers. The `platform-web` service
stores encrypted MCP connection credentials and calls the PPID-owned MCP
endpoint over HTTPS.

## Firecrawl scraping

Platform does **not** host Firecrawl services. The five-service Firecrawl module
(`firecrawl-api`, `firecrawl-playwright`, `firecrawl-redis`, `firecrawl-rabbitmq`,
`firecrawl-postgres`) runs on the AI server and is owned by the AI-plane operator.

Platform runs only `platform-scraping-worker` (worker profile), which connects to
the AI-plane Firecrawl API via the private SSH tunnel (`ai-plane-tunnel`:

- Service URL: `http://ai-plane-tunnel:3002`
- direct outbound mode (no egress proxy)
- Loopback-only port 3002 exposed on the AI server

### Local E2E

For E2E testing, use `scripts/firecrawl-e2e` which starts a self-contained
Firecrawl stack with fixture server, Playwright, Redis, RabbitMQ, and Postgres.
See [Firecrawl Admin Scraping](../../docs/operations/firecrawl-admin-scraping.md).

## LlamaIndex Gov-Agent

Platform uses a LlamaIndex-based Gov-Agent for citizen-facing conversational AI.
The legacy citizen-runtime orchestrator has been removed.

Key operations:
- [LlamaIndex Gov-Agent Runbook](../../docs/operations/llamaindex-gov-agent.md)
- Reindex: `npm run reindex:llamaindex`
- Retention purge: `npm run retention:gov-agent`

## Commands

| Perintah | Keterangan |
|---|---|
| `npm run dev` | Development (dari workspace root `systems/platform/web/`) |
| `npm run build` | Build production |
| `npm run lint` | Lint |
| `npm test` | Unit & integration tests |
| `scripts/firecrawl-e2e` | Local Firecrawl E2E stack (start + automatic teardown) |

Related AI-plane commands (run from monorepo root):

```bash
scripts/ai-plane-release package --output /tmp/ai-plane-release.tar
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
scripts/ai-plane-release verify
scripts/ai-plane-release rollback <40-char-commit>
```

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
| Web health | `http://localhost:3000/api/health` |
| Firecrawl API (via tunnel) | `http://ai-plane-tunnel:3002` |

## Environment

```bash
cp systems/platform/.env.example systems/platform/.env
```

Isi nilai Supabase URL, anon key, service role key, PPID MCP connection
credentials, dan Gov-Agent secret keys pada file `.env` yang telah disalin.

Platform stores the PPID MCP URL and credential in its encrypted connection
store. It does not hold the PPID Integration API token or any database
credential.

Lihat [LlamaIndex Gov-Agent Runbook](../../docs/operations/llamaindex-gov-agent.md)
untuk panduan key generation.

## Database

Platform menggunakan Supabase sebagai database. Migrasi dikelola di
`systems/platform/web/supabase/migrations/` dan diaplikasikan melalui
Supabase CLI.
