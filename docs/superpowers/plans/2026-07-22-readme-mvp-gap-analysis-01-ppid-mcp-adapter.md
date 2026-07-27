# Plan 01: PPID MCP Adapter

**Deliverable:** Lookup tiket atau NIK pada domain PPID dan MCP Adapter nyata dengan proyeksi aman.

**AC cakupan:** AC-09–AC-12, dasar AC-16

**Gate:** G2 - adapter nyata ditemukan oleh MCP client Gov-Agent; lookup tiket max 1 item, lookup NIK max 10, tidak ada output NIK.

## Tasks

### T01.1: PPID MCP Server

Buat `/home/faishal/ppid/backend/app/mcp/` package dengan MCP server Python.

**Structure:**
- `app/mcp/__init__.py`
- `app/mcp/server.py` - MCP server setup with FastMCP
- `app/mcp/auth.py` - Origin-based auth & rate limiting
- `app/mcp/projection.py` - Output projection (ensure no NIK in responses)
- `app/mcp/tools.py` - Tool implementations calling PermohonanService

**Tools (4, matching contract manifest):**
1. `ppid.lookup_status` - lookup by ticket_number or NIK. Calls `PermohonanService.lookup_status()`. Max 1 for ticket, max 10 for NIK. No NIK in output.
2. `ppid.validate_information_request` - validasi draft tanpa menyimpan. Calls `PermohonanService.validate_draft()`.
3. `ppid.create_information_request` - buat permohonan dengan idempotency key. Calls `PermohonanService.create_permohonan()`.
4. `ppid.reconcile_information_request` - reconciliation read after timeout. Calls `PermohonanService.reconcile_permohonan()`.

**Response envelope:** `PpidToolEnvelope<T>` dari contract manifest (Plan 00.2).

**Error handling:**
- `PpidError` from service → map to error envelope
- Unexpected errors → `TEMPORARY_FAILURE`
- Rate limiting → `RATE_LIMITED`

**Dependencies:** MCP Python SDK (`mcp>=1.28.1`), FastAPI integration via `mcp[fastmcp]` or Starlette.

### T01.2: PPID MCP Tests

Buat `backend/tests/test_mcp_adapter.py`:
- Test server starts and exposes 4 tools
- Test lookup_status by ticket → 1 item, no NIK
- Test lookup_status by NIK → max 10 items, no NIK
- Test validate_information_request → missing fields list
- Test create_information_request → submitted + idempotency
- Test create_information_request → conflict
- Test reconcile → returns status
- Test auth/rejects unapproved origin
- Test rate limiting

### T01.3: Gov-Agent PPID MCP Connection

Di Gov-Agent, tambahkan konfigurasi koneksi MCP untuk PPID adapter:
- File atau script untuk register PPID MCP endpoint
- Pastikan MCP gateway `lib/mcp/gateway.ts` bisa memanggil tool PPID
- Gunakan `lib/integrations/ppid/contracts.ts` parser untuk type-safe call results

### T01.4: Gov-Agent PPID MCP Tests

Test integrasi yang memverifikasi:
- MCP client bisa discover tools PPID adapter
- callTool ke ppid.lookup_status mengembalikan envelope yang valid sesuai contracts.ts
- callTool ke ppid.validate_information_request mengembalikan valid/invalid

## Constraints
- MCP adapter tidak menduplikasi aturan bisnis (dipanggil dari service)
- Output tidak mengandung NIK
- Semua response menggunakan `PpidToolEnvelope` dari contract manifest
- Adapter bisa dijalankan standalone atau sebagai bagian dari FastAPI
