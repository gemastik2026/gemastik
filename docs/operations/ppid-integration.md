# PPID Integration Guide

Panduan integrasi dengan PPID API melalui endpoint `/integration/v1/` yang
digunakan oleh `ppid-mcp-server` (dan dapat digunakan oleh sistem PPID plane
lain dengan izin).

## Integration API Overview

PPID menyediakan 8 endpoint integrasi:

| Method | Path | Purpose |
|---|---|---|
| POST | `/integration/v1/information-requests/validate` | Validasi draft permohonan |
| POST | `/integration/v1/information-requests` | Buat permohonan baru |
| POST | `/integration/v1/objections/validate` | Validasi draft keberatan |
| POST | `/integration/v1/objections` | Buat keberatan atas permohonan |
| POST | `/integration/v1/information-requests/lookup` | Cari status permohonan |
| POST | `/integration/v1/public-information/search` | Cari arsip informasi publik |
| POST | `/integration/v1/statistics` | Ringkasan statistik layanan |
| POST | `/integration/v1/information-requests/reconcile` | Rekonsiliasi idempotency |

Kontrak lengkap: `systems/ppid/contracts/ppid-integration-v1.json`

## MCP Topology

PPID publishes and operates its own MCP endpoint through `ppid-mcp-server`.

```text
Platform web
  -> encrypted mcp_connections (URL + Bearer credential)
  -> HTTPS /mcp owned by PPID
  -> ppid-mcp-server (port 8001)
  -> private /integration/v1/* (PPID_INTEGRATION_TOKEN)
  -> ppid-api (port 8000)
```

- The MCP server (`ppid-mcp-server`) runs in the PPID plane.
- It exposes tools on a single `/mcp` endpoint, authenticated with
  `PPID_MCP_ACCESS_TOKEN`.
- The MCP server calls `ppid-api` via `/integration/v1/*` using a
  **different** credential (`PPID_INTEGRATION_TOKEN`).
- Platform stores only the MCP URL and MCP credential. It never holds the
  Integration API token or database credentials.

| MCP tool | Integration API |
|---|---|
| `ppid.validate_information_request` | `POST /integration/v1/information-requests/validate` |
| `ppid.create_information_request` | `POST /integration/v1/information-requests` |
| `ppid.validate_objection` | `POST /integration/v1/objections/validate` |
| `ppid.create_objection` | `POST /integration/v1/objections` |
| `ppid.lookup_status` | `POST /integration/v1/information-requests/lookup` |
| `ppid.search_public_information` | `POST /integration/v1/public-information/search` |
| `ppid.get_service_statistics` | `POST /integration/v1/statistics` |
| `ppid.reconcile_information_request` | `POST /integration/v1/information-requests/reconcile` |

## Authentication

### MCP endpoint (platform-facing)

```
Authorization: Bearer <PPID_MCP_ACCESS_TOKEN>
```

The MCP server validates `PPID_MCP_ACCESS_TOKEN` and optionally
`PPID_MCP_ACCESS_TOKEN_NEXT` during credential rotation overlap.

### Integration API (internal PPID plane)

```
Authorization: Bearer <PPID_INTEGRATION_TOKEN>
```

Token diverifikasi melalui **constant-time comparison** (`secrets.compare_digest`)
oleh backend. Tanpa header yang valid, API mengembalikan HTTP 401.

Token dikonfigurasi di sisi PPID melalui environment variable
`PPID_INTEGRATION_TOKEN`. Token harus minimal 32 karakter, acak, dan sama
antara `ppid-api` dan `ppid-mcp-server`.

## Idempotency

Endpoint `POST /integration/v1/information-requests` dan
`POST /integration/v1/objections` memerlukan header `Idempotency-Key` — string
UUID (maksimal 36 karakter).

### Cara Kerja

1. Client mengirim permohonan atau keberatan dengan `Idempotency-Key: <UUID>`
2. Server menghitung SHA-256 hash dari body request
3. **Jika key belum pernah digunakan**: permohonan dibuat, ledger idempotency
   disimpan, HTTP 201 dikembalikan dengan `status: "submitted"`
4. **Jika key sudah pernah digunakan dengan hash yang sama**: HTTP 200
   dikembalikan dengan `status: "duplicate"` dan `ticket_number` yang sama
5. **Jika key sudah pernah digunakan dengan hash berbeda**: HTTP 409
   dengan detail `IDEMPOTENCY_CONFLICT` — ini mencegah pemakaian ulang
   idempotency key untuk data berbeda

### Rekonsiliasi Timeout

Jika client mengalami timeout saat mengirim permohonan, client dapat memanggil
`POST /integration/v1/information-requests/reconcile` dengan
`idempotency_key` yang sama untuk memeriksa apakah permohonan sudah tercatat:

```json
{
  "idempotency_key": "550e8400-e29b-41d4-a716-446655440000"
}
```

Response adalah status permohonan seperti hasil lookup. HTTP 404 berarti
idempotency key tidak ditemukan (belum diproses).

## NIK Safety

NIK (Nomor Induk Kependudukan) **tidak boleh** muncul di:

- URL atau path parameter
- Log aplikasi atau error messages
- Response body dari endpoint publik maupun integrasi
- Tracing atau monitoring spans

NIK hanya dikirim dalam request body, divalidasi format 16 digit, dan
disimpan terenkripsi di database. Response `safeStatus` **tidak**
menyertakan NIK.

## Rate Limiting

Integration API menerapkan rate limiting berbasis token (SHA-256 hash
dari header Authorization). Default:

- **Rate**: 60 request per menit
- **Burst**: 10 request tambahan

Dikonfigurasi via `PPID_INTEGRATION_RATE_PER_MINUTE`. Saat limit
terlampaui, API mengembalikan HTTP 429 dengan header `Retry-After`.

## Error Codes

| Status | Detail | Kondisi |
|---|---|---|
| 400 | `Idempotency-Key header is required` | Header idempotency tidak ada |
| 400 | `Idempotency-Key too long` | UUID > 36 karakter |
| 401 | `Unauthorized` | Token tidak ada atau tidak valid |
| 404 | `IDEMPOTENCY_NOT_FOUND` | Idempotency key tidak ditemukan saat reconcile |
| 409 | `IDEMPOTENCY_CONFLICT` | Key sama, hash request berbeda |
| 422 | (bervariasi) | Validasi field gagal |
| 429 | `Rate limit exceeded` | Rate limit terlampaui |
| 500 | `Integration not configured` | Token tidak dikonfigurasi di server |
| 500 | `Duplicate idempotency record missing permohonan` | Inkosistensi data |

## Request Size Limit

Semua body request integration API dibatasi maksimal 65536 bytes (64 KB)
sesuai kontrak.

## Validated Single-Consent Form Workflow

Sejak Task 17, mutasi form ditangani secara server-side tanpa bergantung pada
browser message (`__mutation_success__`/`__mutation_unknown__`).

### Flow

1. Setiap field baru atau perubahan field dikirim ke tool validator MCP yang bersifat read-only. Validator dapat mengembalikan field yang masih kurang atau feedback yang harus diperbaiki.
2. Setelah draft lengkap dan valid, agent menampilkan satu review summary prompt (menampilkan `operation` dan `reviewVersion`).
3. User menyetujui ringkasan → service memanggil `confirmAndDispatch` callback yang:
   a. Load attachment review links dari `agent_attachment_links`
   b. Lock review via `lock_attachment_review`
   c. Dispatch tiap attachment melalui MCP dispatcher
4. Berdasarkan hasil dispatch:
   - `submitted` → state `completed`, `mutationOutcome: "known"`
   - `handoff` → state `handoff`, `mutationOutcome: "unknown"`

### Review Version

Setiap kali review disimpan, review version diincrement. Version ini
disimpan di snapshot (`reviewVersion`) dan ditampilkan di prompt.

### Operation

Operation name berasal dari `documentPolicies[].operation` pada
published agent version snapshot. Operation ditampilkan di review summary dan
dikirim ke dispatcher setelah satu persetujuan. Sebelum setiap mutasi, MCP
memvalidasi ulang payload yang sama; jika tidak valid, mutasi tidak dijalankan.

## Contract Location

Kontrak integrasi disimpan sebagai JSON Schema:

```
systems/ppid/contracts/ppid-integration-v1.json
```

Kontrak MCP (tool definitions):

```
contracts/ppid-mcp-v2.json
```

Kode di `systems/ppid/api/app/api/integration.py`,
`systems/ppid/mcp-server/src/`, dan `systems/platform/web/` menggunakan
kontrak yang sama.
