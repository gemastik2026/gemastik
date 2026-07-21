# Gov-Agent MVP PPID Reference Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menjadikan PPID reference MCP Adapter sebagai sumber kebenaran data uji end-to-end untuk permohonan, keberatan, daftar publik, lookup nomor registrasi/NIK, status, timeline, dokumen publik, upload intent, idempotency, dan reconciliation.

**Architecture:** Seluruh status dan aturan bisnis PPID tetap di `adapters/ppid/**`. Repository file-backed v2 menyimpan data uji secara atomik dan mempunyai ledger mutasi. MCP tools mengembalikan outcome envelope eksplisit; platform hanya mengonsumsi capability secara generik dan tidak mengetahui enum/status PPID.

**Tech Stack:** Node.js 22, TypeScript 6, Zod 4, MCP TypeScript SDK v1.29, file-backed JSON reference store, Vitest, dan MCP contract tests.

## Global Constraints

- Kerjakan Task 1–5 paralel terhadap Plan 01/03 hanya pada `adapters/ppid/**` dan PPID tests.
- Task 6–7 menyentuh shared MCP files dan harus dijalankan koordinator setelah Runtime Core mencapai contract lock.
- Pertahankan tiga tool lama untuk compatibility; jangan mengubah nama tanpa migration path.
- Tidak ada PPID type, status, field, atau tool name yang ditambahkan ke shared runtime/publication schema.
- NIK dinormalisasi menjadi tepat 16 digit dan digunakan untuk exact lookup saja. Reference adapter boleh menyimpan `lookupNik` internal/sintetis sebagai source of truth, tetapi tidak pernah mengembalikan atau mencatat nilai itu; platform tidak menyimpannya.
- Hanya `PublicDocument` dengan literal `visibility: "public"` yang masuk public projection.
- Semua mutasi memakai composite idempotency `(operation, idempotencyKey)` dan normalized input checksum.
- Repeated identical mutation mengembalikan reference sama; key sama dengan input berbeda adalah definite failure `IDEMPOTENCY_CONFLICT`.
- Timeout setelah dispatch adalah `unknown`; jangan retry mutation otomatis.
- Jangan memakai file PDF untracked workspace sebagai fixture.

---

### Task 1: Definisikan schema domain dan public projection PPID

**Files:**
- Modify: `adapters/ppid/types.ts`
- Create: `adapters/ppid/schemas.ts`
- Create: `adapters/ppid/projection.ts`
- Create: `tests/unit/ppid-projection.test.ts`

**Interfaces:**

```ts
export type CaseType = "application" | "objection";
export type MutationOperation =
  | "application.create"
  | "objection.create"
  | "document_upload_intent.create"
  | "staged_document.complete";

export type CapabilityResult<T> =
  | { outcome: "success"; data: T }
  | { outcome: "failure"; error: { code: string; message: string; fieldErrors?: Array<{ field: string; message: string }> } }
  | { outcome: "action_required"; action: { code: "provide_fields" | "upload_document" | "staff_handoff"; message: string; details?: Record<string, unknown> } };

export type ApplicationDraft = {
  applicantName: string;
  email: string;
  informationRequested: string;
  purpose: string;
  deliveryFormat: "digital" | "physical";
};

export type ObjectionDraft = {
  applicationReference: string;
  reason: string;
  chronology: string;
  supportingDocumentReferences: string[];
};

export type PublicDocument = {
  reference: string;
  title: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  visibility: "public";
  downloadUrl: string;
};

export type PublicTimelineEntry = {
  reference: string;
  occurredAt: string;
  actor: { type: "applicant" | "ppid_staff" | "system"; label: string };
  label: string;
  description?: string;
  state: "complete" | "current";
  document?: PublicDocument;
};
```

Internal `TestApplication` may contain `lookupNik?: string` for synthetic seeded data or adapter-owned association. `ApplicationDraft` tool input does not contain NIK. `PublicCaseProjection` adalah discriminated union `caseType: "application" | "objection"` dan hanya memuat nomor registrasi, tanggal permohonan, nama pemohon, informasi/keberatan, tujuan, tanggal pengiriman, waktu layanan, keputusan, keterangan, status, next action, timeline, tanda bukti penerimaan, dan public documents.

- [ ] **Step 1: Tulis failing schema/projection tests**

Cover:

- projection memuat seluruh field publik yang disepakati;
- serialized projection tidak memiliki key `nik`, `email`, `draft`, `storageKey`, `uploadToken`, `stagedReference`;
- private/internal documents dibuang dengan membuat object baru, bukan shallow-spread;
- public timeline hanya dapat merujuk public document;
- status code/label/actor/next action tetap opaque adapter-owned;
- lookup schema menolak NIK 15/17 digit; application draft schema tidak meminta NIK.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/ppid-projection.test.ts
```

- [ ] **Step 3: Implement schemas dan pure projector**

Gunakan `.strict()` pada semua public output. `toPublicCaseProjection(internalCase, documents)` membangun allowlisted object field per field dan selalu mem-filter `document.visibility === "public"`.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/ppid-projection.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add adapters/ppid/types.ts adapters/ppid/schemas.ts adapters/ppid/projection.ts tests/unit/ppid-projection.test.ts
git commit -m "feat(ppid): define safe public case projection"
```

### Task 2: Upgrade repository ke schema v2 dan ledger mutasi

**Files:**
- Modify: `adapters/ppid/repository.ts`
- Modify: `tests/unit/ppid-repository.test.ts`

**Interfaces:**

```ts
export type AdapterDataV2 = {
  schemaVersion: 2;
  applications: TestApplication[];
  objections: TestObjection[];
  documents: AdapterDocument[];
  uploadIntents: UploadIntent[];
  mutations: MutationRecord[];
};

export type MutationRecord = {
  operation: MutationOperation;
  idempotencyKey: string;
  inputChecksum: string;
  state: "committed";
  resourceReference: string;
  committedAt: string;
};
```

Repository methods:

```ts
createApplication(draft, idempotencyKey): Promise<CreateApplicationResult>;
validateObjectionEligibility(applicationReference): Promise<EligibilityResult>;
createObjection(draft, idempotencyKey): Promise<CreateObjectionResult>;
listPublicCases(input): Promise<PublicCasePage>;
lookupPublicCases(input): Promise<PublicCaseProjection[]>;
getPublicCase(reference): Promise<PublicCaseProjection | null>;
createDocumentUploadIntent(input, idempotencyKey): Promise<CreateUploadIntentResult>;
completeStagedDocument(input, idempotencyKey): Promise<CompleteDocumentResult>;
getMutationStatus(operation, idempotencyKey): Promise<MutationStatus>;
```

- [ ] **Step 1: Tulis failing repository tests**

Cover schema v1 migration-in-memory, application/objection persistence, restart read, queued atomic writes, duplicate identical replay, cross-operation key reuse allowed, same-operation key conflict rejected, and invalid/corrupt file fail-closed.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/ppid-repository.test.ts
```

- [ ] **Step 3: Implement parser/migration dan composite ledger**

Normalize input sebelum checksum. Gunakan temporary file + `fsync` + rename seperti implementasi lama. Jangan menyimpan normalized lookup query di ledger karena read bukan mutation.

- [ ] **Step 4: Run GREEN dua kali**

```bash
npm test -- tests/unit/ppid-repository.test.ts
npm test -- tests/unit/ppid-repository.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add adapters/ppid/repository.ts tests/unit/ppid-repository.test.ts
git commit -m "feat(ppid): persist v2 cases and mutation ledger"
```

### Task 3: Tambahkan pagination, lookup aman, detail, dan timeline

**Files:**
- Modify: `adapters/ppid/repository.ts`
- Modify: `adapters/ppid/projection.ts`
- Modify: `tests/unit/ppid-repository.test.ts`
- Modify: `tests/unit/ppid-projection.test.ts`

**Interfaces:**

```ts
export type PublicCasePage = {
  items: PublicCaseProjection[];
  nextCursor: string | null;
};

export type PublicCaseLookup =
  | { type: "registration_number"; value: string }
  | { type: "nik"; value: string };
```

- Default page 20; max 50.
- Sort `createdAt DESC, reference DESC`.
- Cursor opaque base64url encoding pasangan terakhir dan diverifikasi terhadap schema/version.
- NIK lookup max 10 results dan exact normalized match.

- [ ] **Step 1: Tulis failing read tests**

Cover deterministic order, no duplicates between pages, limit 1/20/50, reject 0/51, malformed cursor `INVALID_CURSOR`, lookup registration exact, lookup NIK exact, max 10, no NIK echo pada hasil/error/serialized text, public receipt/timeline/documents, dan private document exclusion.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/ppid-repository.test.ts tests/unit/ppid-projection.test.ts
```

- [ ] **Step 3: Implement reads**

Decode cursor dalam `try/catch`, validasi Zod, dan jangan masukkan raw cursor atau lookup value ke error message. Semua read mengembalikan public projector output.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/ppid-repository.test.ts tests/unit/ppid-projection.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add adapters/ppid/repository.ts adapters/ppid/projection.ts tests/unit/ppid-repository.test.ts tests/unit/ppid-projection.test.ts
git commit -m "feat(ppid): add safe public case discovery"
```

### Task 4: Daftarkan tools permohonan, keberatan, dan public reads

**Files:**
- Modify: `adapters/ppid/tools.ts`
- Modify: `tests/contract/ppid-adapter.test.ts`

**Interfaces:**

Pertahankan:

1. `validate_application_draft`
2. `create_test_application`
3. `get_test_application_status`

Tambahkan:

4. `validate_objection_eligibility`
5. `create_test_objection`
6. `list_public_cases`
7. `lookup_public_cases`
8. `get_public_case`

Mutations memiliki annotation `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`. Reads memakai `readOnlyHint: true`. Semua tool memiliki input dan output schema, dan memakai `CapabilityResult<T>`.

- [ ] **Step 1: Extend contract test hingga RED**

Test discovery exact 8 tools pada tahap ini, tool schemas, application replay/conflict, objection ineligible/eligible/create/replay/conflict, pagination, registration/NIK lookup no-echo, case detail/timeline, and not-found definite outcome.

- [ ] **Step 2: Run RED dengan adapter lokal**

```bash
npm test -- tests/contract/ppid-adapter.test.ts
```

- [ ] **Step 3: Register tools dengan typed result envelope**

Business rejection dan idempotency conflict adalah `outcome: "failure"`. Gunakan `McpError` hanya untuk invalid protocol/schema atau internal adapter failure.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/contract/ppid-adapter.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add adapters/ppid/tools.ts tests/contract/ppid-adapter.test.ts
git commit -m "feat(ppid): expose application objection and public case tools"
```

### Task 5: Tambahkan upload intent, completion acknowledgment, dan reconciliation

**Files:**
- Modify: `adapters/ppid/schemas.ts`
- Modify: `adapters/ppid/repository.ts`
- Modify: `adapters/ppid/tools.ts`
- Modify: `adapters/ppid/server.ts`
- Modify: `tests/unit/ppid-repository.test.ts`
- Modify: `tests/contract/ppid-adapter.test.ts`

**Interfaces:**

Tambahkan tiga tools sehingga total 11:

9. `create_document_upload_intent({ purpose, fileName, mediaType, sizeBytes, checksumSha256, idempotencyKey })`
10. `complete_staged_document({ uploadIntentReference, stagedDocumentReference, checksumSha256, idempotencyKey })`
11. `get_mutation_status({ operation, idempotencyKey })`

`get_mutation_status` menghasilkan:

```ts
CapabilityResult<
  | { state: "committed"; operation: MutationOperation; resourceReference: string; committedAt: string }
  | { state: "not_found"; operation: MutationOperation; checkedAt: string }
>
```

- [ ] **Step 1: Tulis failing upload/reconciliation tests**

Cover accepted MIME/size/checksum policy, rejected extension/MIME/oversize, identical retry, conflicting retry, completion acknowledgment, mismatched checksum, expired intent, mutation committed/not_found, and documents remaining private until adapter explicitly changes visibility.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/ppid-repository.test.ts tests/contract/ppid-adapter.test.ts
```

- [ ] **Step 3: Implement adapter-owned upload policy**

Reference adapter boleh menghasilkan development-only upload URL/token, tetapi secret tidak boleh masuk log atau public projection. Completion result wajib memuat `acknowledged: true` agar platform dapat menghapus staged object segera.

- [ ] **Step 4: Add generic reconciliation metadata pada discovery**

Mutation tool metadata menyatakan `reconciliationTool: "get_mutation_status"` dan `operation` secara declarative. Platform tidak boleh memilih tool lewat name switch.

- [ ] **Step 5: Run GREEN dan verify discovery 11 tools**

```bash
npm test -- tests/unit/ppid-repository.test.ts tests/contract/ppid-adapter.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add adapters/ppid tests/unit/ppid-repository.test.ts tests/contract/ppid-adapter.test.ts
git commit -m "feat(ppid): add document intake and mutation reconciliation"
```

### Task 6: Integrasikan outcome taxonomy ke MCP gateway secara generik

**Execution boundary:** Koordinator menjalankan task ini setelah Plan 03 Task state/orchestrator contract stabil. Jangan dijalankan bersamaan dengan edit MCP oleh track runtime.

**Files:**
- Modify: `lib/mcp/types.ts`
- Modify: `lib/mcp/gateway.ts`
- Modify: `lib/mcp/service.ts`
- Modify: `lib/mcp/policy.ts`
- Modify: `lib/mcp/sanitize.ts`
- Modify: `lib/sandbox/types.ts`
- Modify: `lib/sandbox/orchestrator.ts`
- Modify: `components/mcp/test-tool-dialog.tsx`
- Modify: `tests/unit/mcp-gateway.test.ts`
- Modify: `tests/unit/mcp-service.test.ts`
- Modify: `tests/unit/mcp-policy.test.ts`
- Modify: `tests/unit/mcp-sanitize.test.ts`
- Modify: `tests/unit/sandbox-orchestrator.test.ts`
- Create: `tests/components/test-tool-dialog.test.tsx`

**Interfaces:**

```ts
export type McpSafeFieldError = { field: string; message: string };
export type McpSafeFailure = {
  code: string;
  message: string;
  fieldErrors?: McpSafeFieldError[];
};
export type McpSafeAction = {
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

export type McpCallResult =
  | { status: "success"; result: unknown; retryable: false }
  | { status: "failure"; error: McpSafeFailure; retryable: boolean }
  | { status: "action_required"; result: unknown; action: McpSafeAction; retryable: false }
  | { status: "unknown"; retryable: false; reconciliation?: { toolName: string; input: Record<string, unknown> }; verificationHint: string };
```

Gateway allowlists failure/action fields, caps `fieldErrors` at 50, field keys at 120 chars, messages at 500 chars, action detail depth/size, and discards unknown/raw keys. This preserves progressive field correction without exposing arbitrary adapter payloads.

- [ ] **Step 1: Tulis RED tests untuk setiap outcome**

Cover success, definite failure with bounded field errors, action required with bounded safe details, malformed/oversized failure details, protocol error, pre-dispatch network failure, post-dispatch mutation timeout unknown, generic reconciliation metadata, confirmation/idempotency enforcement, dan sanitize only at trace boundary.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/mcp-gateway.test.ts tests/unit/mcp-service.test.ts tests/unit/mcp-policy.test.ts tests/unit/mcp-sanitize.test.ts
```

- [ ] **Step 3: Implement generic envelope mapping**

Jangan memeriksa nama tool, field PPID, atau status PPID. Pertahankan raw tool result server-only untuk runtime; buat `sanitizedResult` hanya ketika disimpan/render sebagai trace. Jangan jalankan `sanitizeTrace` pada value yang akan dipakai adapter workflow.

- [ ] **Step 4: Update all exhaustiveness consumers**

Ubah sandbox/UI dari status `error` ke `failure`, dan render `action_required`/`unknown` sebagai non-success.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/mcp-gateway.test.ts tests/unit/mcp-service.test.ts tests/unit/mcp-policy.test.ts tests/unit/mcp-sanitize.test.ts tests/unit/sandbox-orchestrator.test.ts tests/components/test-tool-dialog.test.tsx
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add lib/mcp/types.ts lib/mcp/gateway.ts lib/mcp/service.ts lib/mcp/policy.ts lib/mcp/sanitize.ts lib/sandbox/types.ts lib/sandbox/orchestrator.ts components/mcp/test-tool-dialog.tsx tests/unit/mcp-gateway.test.ts tests/unit/mcp-service.test.ts tests/unit/mcp-policy.test.ts tests/unit/mcp-sanitize.test.ts tests/unit/sandbox-orchestrator.test.ts tests/components/test-tool-dialog.test.tsx
git commit -m "feat(mcp): support explicit capability outcomes"
```

### Task 7: Join adapter ke sandbox, fixtures, dan runbook

**Files:**
- Modify: `tests/contract/sandbox.test.ts`
- Modify: `tests/e2e/agent-management.spec.ts`
- Modify: `docs/operations/agent-management-local.md`
- Modify: `tests/fixtures/runtime-contract.ts`

- [ ] **Step 1: Hapus assertion tool count/names lama yang salah**

Test adapter PPID boleh memeriksa exact 11 capabilities; shared sandbox hanya memeriksa mapped capability yang dideklarasikan fixture, bukan seluruh PPID catalog.

- [ ] **Step 2: Tambah mapping fixture untuk tiga skill PPID**

Fixture memetakan required/optional resources per skill tanpa mengubah platform check global.

- [ ] **Step 3: Jalankan contract gates**

```bash
npm test -- tests/contract/ppid-adapter.test.ts tests/contract/sandbox.test.ts
npm test -- tests/unit/mcp-gateway.test.ts tests/unit/mcp-service.test.ts
npm run typecheck
npm run lint
```

- [ ] **Step 4: Commit**

```bash
git add tests/contract/sandbox.test.ts tests/e2e/agent-management.spec.ts docs/operations/agent-management-local.md tests/fixtures/runtime-contract.ts
git commit -m "test(ppid): join expanded adapter capabilities"
```
