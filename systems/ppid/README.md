# PPID

Portal Layanan PPID Kabupaten Bojonegoro — permohonan informasi publik, keberatan
informasi, dan arsip data permohonan.

## Components

| Component | Tech | Container port | Public exposure |
|---|---|---|---|
| API | FastAPI | 8000 | private network only |
| Web portal | Vite/React | 8080 | PPID TLS ingress |
| MCP server | Express/Node.js | 8001 | PPID ingress `/mcp`; host port only in development |

## Quick Start

```bash
# Dari root monorepo
npm run dev:ppid

# Atau langsung dengan Compose
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml \
  --env-file systems/ppid/.env up --build
```

## Key URLs

| Service | URL |
|---|---|
| API | `http://localhost:8000` (development) |
| API docs (dev) | `http://localhost:8000/docs` |
| API health | `http://localhost:8000/api/health` |
| MCP server | `http://localhost:8001` (development) |
| MCP readyz | `http://localhost:8001/readyz` |
| Web portal (dev) | `http://localhost:5173` |
| Web portal (prod) | `http://localhost:8080` |

## Environment

```bash
cp systems/ppid/.env.example systems/ppid/.env
```

Isi nilai PostgreSQL/Supabase, `SECRET_KEY`, `PPID_MCP_ACCESS_TOKEN`,
`PPID_INTEGRATION_TOKEN`, dan konfigurasi MCP lainnya pada file `.env`.

## Architecture

```text
HTTPS /mcp (with PPID_MCP_ACCESS_TOKEN)
  -> ppid-mcp-server (port 8001)
  -> private /integration/v1/* (with PPID_INTEGRATION_TOKEN)
  -> ppid-api (port 8000)
  -> PPID database and private uploads
```

PPID publishes and operates its own MCP endpoint. The PPID Integration API is
private to the PPID plane. The MCP server never receives database credentials.

## Migration

PPID menggunakan Alembic untuk migrasi database. Jalankan migration one-shot:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

## Integration API

PPID menyediakan integration API di bawah prefix `/integration/v1/` untuk
sistem internal PPID plane (seperti `ppid-mcp-server`). Akses memerlukan header:

```
Authorization: Bearer <PPID_INTEGRATION_TOKEN>
```

Token dikonfigurasi melalui variabel `PPID_INTEGRATION_TOKEN` di `.env`.

Detail integrasi: [PPID Integration Guide](../docs/operations/ppid-integration.md)

## MCP Tools

PPID menyediakan 7 MCP tool melalui `ppid-mcp-server`:

| MCP tool | Integration API |
|---|---|
| `ppid.validate_information_request` | `POST /integration/v1/information-requests/validate` |
| `ppid.create_information_request` | `POST /integration/v1/information-requests` |
| `ppid.create_objection` | `POST /integration/v1/objections` |
| `ppid.lookup_status` | `POST /integration/v1/information-requests/lookup` |
| `ppid.search_public_information` | `POST /integration/v1/public-information/search` |
| `ppid.get_service_statistics` | `POST /integration/v1/statistics` |
| `ppid.reconcile_information_request` | `POST /integration/v1/information-requests/reconcile` |

Kontrak MCP: `contracts/ppid-mcp-v2.json`

## Routes

### Publik
| Method | Path |
|---|---|
| POST | `/api/public/permohonan` |
| POST | `/api/public/permohonan/status` |
| POST | `/api/public/permohonan/hasil/{berkas_id}/download` |
| POST | `/api/public/keberatan` |
| GET | `/api/public/data-permohonan` |

### Integration
| Method | Path |
|---|---|
| POST | `/integration/v1/information-requests/validate` |
| POST | `/integration/v1/information-requests` |
| POST | `/integration/v1/objections` |
| POST | `/integration/v1/information-requests/lookup` |
| POST | `/integration/v1/public-information/search` |
| POST | `/integration/v1/statistics` |
| POST | `/integration/v1/information-requests/reconcile` |

The Integration API is not exposed by the PPID ingress. Only the PPID MCP
server and other internal PPID plane services can reach it.

### Admin
| Method | Path |
|---|---|
| POST | `/api/admin/login` |
| GET | `/api/admin/permohonan` |
| POST | `/api/admin/permohonan/{id}/approve` |
| POST | `/api/admin/permohonan/{id}/reject` |
| GET | `/api/admin/keberatan` |
| POST | `/api/admin/keberatan/{id}/respond` |

## Testing

```bash
# Dari root monorepo
npm run test:ppid-api

# Atau langsung
cd systems/ppid/api
pip install -r requirements-dev.txt
pytest
```
