# Plan 00: Baseline PPID Executable + Contract Manifest

**Deliverable:** Baseline PPID yang executable, README selaras, dan manifest kontrak lintas-repo yang identik.

**AC cakupan:** Fondasi semua AC (G0, G1)

## Tasks

### T00.1: PPID Domain Service Layer

Buat `/home/faishal/ppid/backend/app/services/permohonan.py` sebagai satu-satunya domain service untuk validasi, lookup, dan pembuatan permohonan. REST dan MCP wajib memanggil service ini.

**Design:**
- Gunakan SQLModel Session seperti existing code
- Service methods: `validate_draft`, `lookup_status`, `create_permohonan`, `reconcile_permohonan`
- `lookup_status` menerima ticket_number ATAU NIK (dari NIK, return max 10)
- Output tidak boleh mengandung NIK
- Gunakan error taxonomy dari roadmap: INVALID_INPUT, RATE_LIMITED, POLICY_DENIED, IDEMPOTENCY_CONFLICT, TEMPORARY_FAILURE
- Mutation (create) memerlukan idempotency key buatan server
- Mutation timeout (simulated, pakai timeout exception) menghasilkan unknown, tidak diulang otomatis

### T00.2: Contract Manifest

Buat `contracts/ppid-mcp-v1.json` di kedua repository (PPID dan Gov-Agent), identik byte-for-byte.

**4 tools:**
- `ppid.lookup_status` - lookup by ticket_number or NIK
- `ppid.validate_information_request` - validasi draft tanpa menyimpan
- `ppid.create_information_request` - buat permohonan dengan idempotency key
- `ppid.reconcile_information_request` - reconciliation read after timeout

**Response envelope:**
```json
{ "ok": true, "data": { ... } }
{ "ok": false, "error": { "code": "...", "message": "...", "retryable": false } }
```

### T00.3: Gov-Agent Contract Parser

Buat `/home/faishal/gemastik/lib/integrations/ppid/contracts.ts`:
- PpidToolEnvelope generic type
- Zod schemas per tool response
- Parser functions
- Identik dengan manifest v1

### T00.4: README Alignment

Update `/home/faishal/gemastik/README.md`:
- Hapus janji Case View Gov-Agent
- Hapus reference adapter sebagai evidence MVP
- Fallback menunjuk `/cek-status` milik PPID

### T00.5: PPID Refactor REST to Use Service

Update `api/public.py` di PPID untuk memanggil `services/permohonan.py` daripada inline logic.

### T00.6: Tests

- PPID: unit test untuk service `permohonan.py`
- Gov-Agent: test untuk `contracts.ts` parser
- G0 verification

## Integration Gates

- G0: PPID backend test, PPID frontend lint/build, `npm run verify` Gov-Agent
- G1: kedua salinan `contracts/ppid-mcp-v1.json` identik byte-for-byte

## Constraints

- Service layer TIDAK mengimpor FastAPI
- Output TIDAK mengandung NIK
- Mutation selalu require review + confirmation + idempotency key
- Service layer adalah satu-satunya tempat logika bisnis permohonan
