# PPID

Portal Layanan PPID Kabupaten Bojonegoro — permohonan informasi publik, keberatan
informasi, dan arsip data permohonan.

## Components

| Component | Tech | Port (dev) | Port (prod) |
|---|---|---|---|
| API | FastAPI | 8000 | 8000 |
| Web portal | Vite/React | 5173 | 8080 |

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
| API | `http://localhost:8000` |
| API docs (dev) | `http://localhost:8000/docs` |
| API health | `http://localhost:8000/api/health` |
| Web portal (dev) | `http://localhost:5173` |
| Web portal (prod) | `http://localhost:8080` |

## Environment

```bash
cp systems/ppid/.env.example systems/ppid/.env
```

Isi nilai PostgreSQL/Supabase, `SECRET_KEY`, dan `PPID_INTEGRATION_TOKEN` pada
file `.env`.

## Migration

PPID menggunakan Alembic untuk migrasi database. Jalankan migration one-shot:

```bash
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.migrate.yml \
  --env-file systems/ppid/.env run ppid-api alembic upgrade head
```

## Integration API

PPID menyediakan integration API di bawah prefix `/integration/v1/` untuk sistem
eksternal (seperti MCP runtime Platform). Akses memerlukan header:

```
Authorization: Bearer <PPID_INTEGRATION_TOKEN>
```

Token dikonfigurasi melalui variabel `PPID_INTEGRATION_TOKEN` di `.env`.

Detail integrasi: [PPID Integration Guide](../docs/operations/ppid-integration.md)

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

Server MCP PPID menyatu dengan Platform di `systems/platform/mcp-runtime`.
Sistem PPID hanya mengekspos Integration API terautentikasi dan tidak
menjalankan server SSE/port MCP terpisah.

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
