# Plan 03: Gov-Agent Information Request Mutation

**Deliverable:** RAG tersitasi, progressive collection, review, confirmation, dan create/reconcile melalui PPID.

**AC cakupan:** AC-03–AC-10, AC-12

**Gate:** G4 - Mutation: permohonan hanya dibuat setelah review dan confirmation; duplicate confirmation dengan idempotency key sama tidak membuat record kedua; timeout menjalankan read reconciliation.

## Tasks

### T03.1: Progressive Field Collection Flow

Update `lib/citizen-runtime/orchestrator.ts` to support the full state machine:

**States:**
1. `discovering` → AI detects PPID information request intent
2. `collecting` → collect fields one by one:
   - Fields: nama_lengkap, nik, alamat, pekerjaan, no_telpon, email, rincian_informasi, tujuan_penggunaan, cara_memperoleh, cara_mendapatkan_salinan
   - Each field validated via `ppid.validate_information_request` MCP tool
   - Show field prompt for each missing field
   - NIK is transient (never persisted in runtime store)
3. `reviewing` → show all collected fields as review prompt
   - User can edit individual fields (review.edit command)
4. `confirmation_pending` → show summary with confirmation prompt
5. `executing` → call `ppid.create_information_request` with idempotency key
   - If timeout → call `ppid.reconcile_information_request`
6. `case_created` → show ticket_number to citizen
7. `failed` → show error, don't claim success

**Idempotency key:** Generated server-side via `crypto.randomUUID()` before calling create. Stored in runtime store mapped to the current session.

### T03.2: Orchestrator Update Tests

Update `tests/unit/citizen-orchestrator.test.ts`:
1. Test progressive collection cycle
2. Test review with field editing
3. Test confirmation creates request
4. Test idempotency (duplicate confirmation)
5. Test timeout → reconciliation flow
6. Test NIK never in stored state

### T03.3: RAG Citations for Procedural Answers

When answering procedural questions (AC-03, AC-04):
- Use `retrieveScoped` port for RAG retrieval
- Include citations in the result
- If retrieval returns insufficient results, don't make procedural claims (AC-05)
- Already partially covered by existing retrieval tests (AC-03, AC-05, AC-06 passing)

### T03.4: Components Update

Update `components/gov-agent/prompt.tsx` if needed:
- Review prompt shows editable fields
- Confirmation prompt shows summary with confirm/cancel
- Field prompt shows validation errors

### Constraints
- NIK never persisted in runtime store, transcripts, logs, or audit
- Mutation requires review + explicit confirmation
- Idempotency prevents duplicate submissions
- Timeout → reconciliation, never auto-retry on unknown
- Only adapter-allowed data projected to citizen
