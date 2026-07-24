# PPID Integration Guide

Panduan integrasi dengan PPID API melalui endpoint `/integration/v1/` yang
digunakan oleh MCP runtime Platform (dan dapat digunakan oleh sistem eksternal
lain dengan izin).

## Integration API Overview

PPID menyediakan 7 endpoint integrasi:

| Method | Path | Purpose |
|---|---|---|
| POST | `/integration/v1/information-requests/validate` | Validasi draft permohonan |
| POST | `/integration/v1/information-requests` | Buat permohonan baru |
| POST | `/integration/v1/objections` | Buat keberatan atas permohonan |
| POST | `/integration/v1/information-requests/lookup` | Cari status permohonan |
| POST | `/integration/v1/public-information/search` | Cari arsip informasi publik |
| POST | `/integration/v1/statistics` | Ringkasan statistik layanan |
| POST | `/integration/v1/information-requests/reconcile` | Rekonsiliasi idempotency |

Kontrak lengkap: `contracts/ppid-integration-v1.json`

## MCP Topology

PPID tidak menjalankan server MCP atau membuka port MCP tersendiri. Seluruh tool
PPID terdaftar pada `systems/platform/mcp-runtime` dan tersedia melalui transport
Streamable HTTP milik Platform. Runtime Platform memanggil endpoint
`/integration/v1/*` dengan bearer token; runtime tidak mengakses database PPID
secara langsung.

| MCP tool | Integration API |
|---|---|
| `ppid.validate_information_request` | `POST /integration/v1/information-requests/validate` |
| `ppid.create_information_request` | `POST /integration/v1/information-requests` |
| `ppid.create_objection` | `POST /integration/v1/objections` |
| `ppid.lookup_status` | `POST /integration/v1/information-requests/lookup` |
| `ppid.search_public_information` | `POST /integration/v1/public-information/search` |
| `ppid.get_service_statistics` | `POST /integration/v1/statistics` |
| `ppid.reconcile_information_request` | `POST /integration/v1/information-requests/reconcile` |

## Authentication

Seluruh endpoint diotentikasi dengan Bearer token:

```
Authorization: Bearer <PPID_INTEGRATION_TOKEN>
```

Token diverifikasi melalui **constant-time comparison** (`secrets.compare_digest`)
oleh backend. Tanpa header yang valid, API mengembalikan HTTP 401.

Token dikonfigurasi di sisi PPID melalui environment variable
`PPID_INTEGRATION_TOKEN`. Token harus minimal 32 karakter, acak, dan sama
antara PPID API dan client (MCP runtime).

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

## Contract Location

Kontrak integrasi disimpan sebagai JSON Schema:

```
contracts/ppid-integration-v1.json
```

Kontrak mendefinisikan seluruh operation, request schema, response schema,
error statuses, dan security scheme. Kode di `systems/ppid/api/app/api/integration.py`
dan `systems/platform/mcp-runtime/src/` menggunakan kontrak yang sama.
