# Gov-Agent MVP Baseline and Shared Contracts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menghasilkan baseline yang deterministik dan mengunci kontrak Snapshot v2, access policy, state/command/result runtime, serta ownership antar-track sebelum implementasi paralel dimulai.

**Architecture:** Perbaiki kegagalan repo yang sudah diketahui terlebih dahulu. Tambahkan konfigurasi runtime generik sebagai JSON tervalidasi pada agent/skill, pertahankan pembacaan Snapshot v1, dan jadikan `lib/runtime/types.ts` serta `lib/runtime/ports.ts` satu-satunya kontrak lintas persistence, adapter, core, dan UI.

**Tech Stack:** TypeScript 6, Zod 4, Next.js 16, Supabase Postgres migrations, Vitest, ESLint, dan existing publication/snapshot services.

## Global Constraints

- Selesaikan seluruh task plan ini secara serial sebelum workstream paralel.
- Jangan menambahkan conditional atau enum khusus PPID ke `lib/runtime/**`, `lib/agents/**`, atau `lib/publication/**`.
- Mode access yang tidak dikenali atau policy yang tidak lengkap harus dinormalisasi ke `staff_handoff`.
- Snapshot v1 yang sudah dipublikasikan harus tetap dapat dimuat.
- Snapshot v2 harus deterministic, immutable, dan secret-free.
- Runtime configuration menyimpan policy/declaration, bukan credential, case data, nilai NIK warga, document content, atau endpoint. Nama lookup/field key `nik` boleh ada sebagai konfigurasi.
- Ikuti TDD dan commit setiap task secara terpisah.

---

### Task 1: Hilangkan lint false-positive pada helper undangan

**Files:**
- Modify: `lib/institutions/service.ts:295`
- Modify: `tests/unit/institution-service.test.ts`

**Interfaces:**
- Rename internal helper `useNoEmailInvitationBridge()` menjadi `shouldUseNoEmailInvitationBridge()`.
- Tidak ada perubahan behavior atau public export.

- [ ] **Step 1: Tambah regression assertion**

Tambahkan test yang mengaktifkan empat environment flag, menjalankan port invitation, dan memastikan `generateLink` dipakai alih-alih `inviteUserByEmail`. Gunakan helper pemulihan env pada `afterEach` agar test tidak bocor ke test lain.

- [ ] **Step 2: Buktikan masalah baseline**

Run:

```bash
npx eslint lib/institutions/service.ts tests/unit/institution-service.test.ts
```

Expected: FAIL pada aturan React Hooks karena nama `useNoEmailInvitationBridge` dipanggil di callback non-component.

- [ ] **Step 3: Rename helper dan call-site**

```ts
function shouldUseNoEmailInvitationBridge() {
  return process.env.NODE_ENV !== "production"
    && process.env.RUN_PLATFORM_E2E === "true"
    && process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true"
    && process.env.SUPABASE_AUTH_TEST_NO_EMAIL === "true";
}
```

- [ ] **Step 4: Verifikasi focused**

```bash
npx eslint lib/institutions/service.ts tests/unit/institution-service.test.ts
npm test -- tests/unit/institution-service.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/institutions/service.ts tests/unit/institution-service.test.ts
git commit -m "fix: classify invitation bridge as regular helper"
```

### Task 2: Stabilkan retry test publication

**Files:**
- Modify: `components/publication/publish-checklist.tsx`
- Modify: `tests/components/publish-checklist.test.tsx`

**Interfaces:**
- `PublishChecklist` tetap menerima `onPublish: () => Promise<unknown>`.
- Setelah rejection, alert terlihat dan tombol konfirmasi kembali enabled sebelum retry.

- [ ] **Step 1: Perketat test ke observable state**

Setelah failure, tunggu button enabled sebelum click kedua:

```tsx
const confirm = screen.getByRole("button", { name: "Konfirmasi publikasi" });
await user.click(confirm);
expect(await screen.findByRole("alert")).toHaveTextContent("Draft tidak dapat dipublikasikan");
await waitFor(() => expect(confirm).toBeEnabled());
await user.click(confirm);
await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(2));
```

Import `waitFor` dari Testing Library.

- [ ] **Step 2: Reproduksi load-sensitive failure**

```bash
for run in 1 2 3 4 5 6 7 8 9 10; do npm test -- tests/components/publish-checklist.test.tsx || exit 1; done
```

Expected sebelum fix: setidaknya dapat mereproduksi pending-state race pada full/load run. Bila loop focused tidak gagal, tetap gunakan assertion pending-state karena full suite sudah membuktikan flake.

- [ ] **Step 3: Pastikan transition selalu settle**

Jika menunggu enabled saja belum cukup, ubah `publish` agar Promise ditunggu di dalam transition dan state error/open hanya diubah setelah settle; jangan menambah timer atau retry otomatis.

- [ ] **Step 4: Verifikasi 20 kali dan full file**

```bash
for run in $(seq 1 20); do npm test -- tests/components/publish-checklist.test.tsx || exit 1; done
npm test -- tests/components/publish-checklist.test.tsx
```

Expected: seluruh run PASS.

- [ ] **Step 5: Commit**

```bash
git add components/publication/publish-checklist.tsx tests/components/publish-checklist.test.tsx
git commit -m "test: stabilize publication retry state"
```

### Task 3: Selaraskan Supabase seed configuration

**Files:**
- Modify: `supabase/config.toml:66-71`
- Modify: `tests/project-contract.test.ts`

**Interfaces:**
- Local reset tidak boleh mereferensikan file yang tidak ada.
- Tidak membuat seed production atau data PPID pada task ini.

- [ ] **Step 1: Tulis failing config test**

Tambahkan test yang membaca `supabase/config.toml`, mengambil setiap `sql_paths`, dan memastikan file relatif terhadap `supabase/` tersedia bila seed enabled. Test saat ini harus gagal pada `./seed.sql`.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/project-contract.test.ts
```

Expected: FAIL karena `supabase/seed.sql` tidak ada.

- [ ] **Step 3: Nonaktifkan seed kosong**

```toml
[db.seed]
enabled = false
sql_paths = []
```

- [ ] **Step 4: Run GREEN dan lint config contract**

```bash
npm test -- tests/project-contract.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/config.toml tests/project-contract.test.ts
git commit -m "chore: align local Supabase seed configuration"
```

### Task 4: Tetapkan access-policy dan runtime-declaration contract generik

**Files:**
- Create: `lib/runtime/access-policy.ts`
- Create: `tests/unit/access-policy.test.ts`

**Interfaces:**

```ts
export type AccessMode =
  | "public"
  | "case_token"
  | "identity_verification"
  | "authenticated"
  | "staff_handoff";

export type DataClassification = "public" | "personal" | "sensitive";

export type OperationAccessPolicy = {
  operation: string;
  mode: AccessMode;
  lookupKeys: string[];
  fieldSensitivity: Record<string, DataClassification>;
  publicProjection: string[];
  documentVisibility: "none" | "adapter_explicit";
  consentPurpose: string | null;
  adapterPolicyRef: string | null;
  fallback: "deny" | "staff_handoff";
};

export type RuntimeResourceDeclaration = {
  kind: "knowledge" | "tool" | "scenario";
  objectId: string;
  required: boolean;
};
```

Export `operationAccessPolicySchema`, `runtimeResourceDeclarationSchema`, dan:

```ts
export function resolveAccessPolicy(
  policies: readonly OperationAccessPolicy[],
  operation: string,
): OperationAccessPolicy;
```

Tidak ada match harus mengembalikan safe policy `mode: "staff_handoff"`, `publicProjection: []`, `documentVisibility: "none"`, `fallback: "deny"`.

- [ ] **Step 1: Tulis failing policy tests**

Cover:

- public policy valid dengan lookup keys;
- duplicate operation ditolak;
- projection sensitif ditolak untuk mode public;
- unknown/missing policy menjadi `staff_handoff`;
- `adapter_explicit` satu-satunya cara mengizinkan dokumen publik;
- arbitrary operation string diterima agar domain tidak di-hard-code.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/access-policy.test.ts
```

Expected: FAIL karena module belum ada.

- [ ] **Step 3: Implement schema dan resolver**

Gunakan Zod `.strict()`, panjang operation/field key maksimum 120, array unique maksimum 100, dan cross-check agar field `sensitive` tidak masuk public projection.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/access-policy.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add lib/runtime/access-policy.ts tests/unit/access-policy.test.ts
git commit -m "feat: define federated runtime access policy"
```

### Task 5: Definisikan Snapshot v2 dengan kompatibilitas v1

**Files:**
- Modify: `lib/agents/types.ts`
- Modify: `lib/agents/schema.ts`
- Modify: `lib/agents/snapshot.ts`
- Create: `lib/agents/version-schema.ts`
- Modify: `tests/unit/agent-schema.test.ts`
- Modify: `tests/unit/agent-snapshot.test.ts`
- Create: `tests/unit/agent-version-schema.test.ts`

**Interfaces:**

Pertahankan `AgentDraft` sebagai backward-compatible editable input. Tambahkan field baru secara optional pada `SkillDraft`:

```ts
intentExamples?: string[];
outputSchema?: Record<string, unknown>;
humanHandoff?: { enabled: boolean; reason: string };
```

Tambahkan secara optional pada `AgentDraft`:

```ts
runtime?: {
  accessPolicies: OperationAccessPolicy[];
  resources: RuntimeResourceDeclaration[];
  documentPolicy: {
    uploadMode: "disabled" | "adapter_direct" | "platform_staging";
    maxBytes: number;
    mimeTypes: string[];
  };
};
```

Tambahkan normalized internal type yang selalu lengkap:

```ts
export type NormalizedSkillDraft = SkillDraft & {
  intentExamples: string[];
  outputSchema: Record<string, unknown>;
  humanHandoff: { enabled: boolean; reason: string };
};

export type NormalizedAgentDraft = Omit<AgentDraft, "skills" | "runtime"> & {
  skills: NormalizedSkillDraft[];
  runtime: NonNullable<AgentDraft["runtime"]>;
};

export function normalizeAgentDraft(input: AgentDraft): NormalizedAgentDraft;
```

`agentDraftSchema` menerima legacy-compatible input dan mengembalikan normalized output dengan safe defaults. Service/form constructors lama tetap type-correct selama Task 5; persistence penuh baru diubah secara atomik pada Task 6.

Ubah union snapshot menjadi:

```ts
export type AgentVersionSnapshotV1 = /* bentuk lama dengan schemaVersion: 1 */;
export type AgentVersionSnapshotV2 = Omit<NormalizedAgentDraft, "lockVersion" | "institutionId"> & {
  schemaVersion: 2;
  model: "qwen3:14b";
  embeddingModel: "nomic-embed-text";
};
export type AgentVersionSnapshot = AgentVersionSnapshotV1 | AgentVersionSnapshotV2;
```

Export:

```ts
export function parseAgentVersionSnapshot(value: unknown): AgentVersionSnapshot;
export function normalizeAgentVersionSnapshot(value: unknown): AgentVersionSnapshotV2;
```

Normalizer mengisi default aman untuk v1: intent examples kosong, output schema kosong, human handoff enabled, access policy kosong, resource declaration diturunkan dari `required` mappings/scenarios yang ada, dan upload disabled.

- [ ] **Step 1: Tulis failing compatibility/security tests**

Cover:

- fixture v1 masih diterima dan dinormalisasi;
- v2 round-trip deterministic;
- v2 menolak duplicate operation/resource;
- mutation mapping tanpa confirmation tetap ditolak;
- serialized snapshot tidak memiliki secret-bearing keys seperti `token`, `credential`, `endpoint`, `documentContent`, atau `vector`; lookup/field key bernama `nik` tetap boleh karena hanya konfigurasi tanpa nilai warga;
- PPID bukan required literal pada schema/runtime implementation.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/agent-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/agent-version-schema.test.ts
```

Expected: FAIL karena v2 contract belum ada.

- [ ] **Step 3: Implement types, Zod schema, builder, parser**

`buildAgentSnapshot()` memanggil `normalizeAgentDraft()` dan menghasilkan schema version 2. Sort intent examples, access policies by operation, resources by `kind:objectId`, MIME types, knowledge/tools/fields/scenarios secara deterministic sebelum freeze.

- [ ] **Step 4: Update canonical v2 fixture tanpa mematahkan legacy constructors**

Tambahkan konfigurasi v2 eksplisit pada `validDraft` untuk menguji happy path. Biarkan sedikitnya satu legacy draft fixture tanpa field baru dan buktikan normalizer memberi safe defaults. Jangan memaksa seluruh constructor/test fixture berubah pada commit contract ini dan jangan menyembunyikan mismatch dengan cast.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/agent-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/agent-version-schema.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add lib/agents/types.ts lib/agents/schema.ts lib/agents/snapshot.ts lib/agents/version-schema.ts lib/runtime/access-policy.ts tests/unit/agent-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/agent-version-schema.test.ts
git commit -m "feat: add compatible agent snapshot v2 contract"
```

### Task 6: Persist runtime configuration pada draft control plane

**Files:**
- Create: `supabase/migrations/20260722090000_agent_runtime_configuration.sql`
- Create: `supabase/migrations/20260722091000_save_agent_runtime_configuration.sql`
- Modify: `lib/agents/service.ts`
- Modify: `lib/supabase/database.types.ts`
- Modify: `tests/unit/schema-contract.test.ts`
- Modify: `tests/integration/save-agent-draft.test.ts`

**Interfaces:**

- Add `agents.runtime_config jsonb not null` with safe default.
- Add `skills.runtime_config jsonb not null` with safe default.
- New `public.save_agent_draft(...)` replacement persists both JSON values in the existing transaction and optimistic-lock boundary.
- Database constraints only enforce object shape; Zod remains full validation boundary.

- [ ] **Step 1: Extend migration and integration contract tests**

Assert columns, object constraints, safe defaults, function replacement, tenant scoping, optimistic lock, and round-trip of arbitrary non-PPID operation.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/schema-contract.test.ts
npm run test:integration -- tests/integration/save-agent-draft.test.ts
```

Expected: unit RED; integration RED when hosted migration is applied to development target.

- [ ] **Step 3: Add forward-only migrations**

Use `alter table ... add column`, then `create or replace function`. Do not edit earlier migration. Maintain `security invoker`, explicit tenant checks, and existing lock order.

- [ ] **Step 4: Update service mapping and generated types**

Map DB snake_case JSON to the TypeScript v2 draft. Regenerate database types from the confirmed development project only after migration applies; inspect diff for unrelated remote schema drift.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/schema-contract.test.ts tests/unit/agent-schema.test.ts
npm run test:integration -- tests/integration/save-agent-draft.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20260722090000_agent_runtime_configuration.sql supabase/migrations/20260722091000_save_agent_runtime_configuration.sql lib/agents/service.ts lib/supabase/database.types.ts tests/unit/schema-contract.test.ts tests/integration/save-agent-draft.test.ts
git commit -m "feat: persist federated agent runtime configuration"
```

### Task 7: Kunci state, command, result, dan port runtime

**Files:**
- Create: `lib/runtime/types.ts`
- Create: `lib/runtime/ports.ts`
- Create: `tests/unit/runtime-contract.test.ts`
- Create: `tests/fixtures/runtime-contract.ts`

**Interfaces:**

```ts
export type RuntimeState =
  | "discovering" | "clarifying" | "handoff_pending" | "collecting"
  | "reviewing" | "confirmation_pending" | "executing"
  | "case_created" | "completed" | "failed" | "human_handoff";

export type RuntimeCommand =
  | { type: "message.send"; text: string }
  | { type: "consent.decide"; consentId: string; accepted: boolean }
  | { type: "field.submit"; fieldKey: string; value: unknown }
  | { type: "review.edit"; fieldKey: string }
  | { type: "review.accept" }
  | { type: "action.confirm"; confirmationId: string }
  | { type: "case.refresh"; caseReference: string }
  | { type: "handoff.request" }
  | { type: "session.reset" };

export type CitizenCommandEnvelope = {
  expectedRevision: number;
  command: RuntimeCommand;
};

export type Citation = {
  sourceId: string;
  title: string;
  location: Record<string, unknown>;
};

export type PublicDocumentView = {
  reference: string;
  title: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  downloadHref: string;
};

export type PublicCaseStatusView = {
  code: string;
  label: string;
  actor: string;
  nextAction: string;
};

export type PublicCaseSummary = {
  selectionHandle: string;
  caseType: "application" | "objection";
  registrationNumber: string;
  submittedAt: string;
  applicantName: string;
  subject: string;
  status: PublicCaseStatusView;
};

export type PublicTimelineView = {
  reference: string;
  occurredAt: string;
  actor: string;
  label: string;
  description: string | null;
  state: "complete" | "current";
  document: PublicDocumentView | null;
};

export type PublicCaseView = Omit<PublicCaseSummary, "selectionHandle"> & {
  platformReference: string;
  fields: Array<{ key: string; label: string; value: string }>;
  timeline: PublicTimelineView[];
  documents: PublicDocumentView[];
  receipt: PublicDocumentView | null;
  refreshedAt: string;
};

export type PublicCasePage = {
  items: PublicCaseSummary[];
  nextCursor: string | null;
};

export type PublicCaseSearchInput =
  | { kind: "list"; caseType?: "application" | "objection"; cursor?: string; limit?: number }
  | { kind: "lookup"; lookup: { type: "registration_number" | "nik"; value: string }; limit?: number };

export type PublicUploadIntentRequest = {
  purpose: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  checksumSha256: string;
};

export type PublicUploadIntentView = {
  reference: string;
  method: "PUT" | "POST";
  uploadUrl: string;
  headers: Record<string, string>;
  expiresAt: string;
};

export type PublicDocumentResolution =
  | { kind: "redirect"; url: string; expiresAt: string }
  | { kind: "stream"; mediaType: string; fileName: string; body: ReadableStream<Uint8Array> };

export type CitizenTurnResult = {
  revision: number;
  state: RuntimeState;
  agent: { id: string; name: string; institutionId: string; institutionName: string } | null;
  skill: { id: string; name: string } | null;
  message: string;
  citations: Citation[];
  prompt:
    | { type: "clarification"; question: string }
    | { type: "consent"; consentId: string; purpose: string; fields: string[] }
    | { type: "field"; key: string; label: string; fieldType: string; required: boolean }
    | { type: "review"; fields: Array<{ key: string; label: string; displayValue: string }> }
    | { type: "confirmation"; confirmationId: string; summary: string }
    | { type: "handoff"; reason: string }
    | null;
  caseReference: { opaqueId: string; externalReference: string } | null;
  error: { code: string; message: string; retryable: boolean } | null;
};
```

Export strict Zod schemas for `CitizenCommandEnvelope`, `CitizenTurnResult`, `PublicCaseSummary`, `PublicCaseView`, `PublicCasePage`, `PublicDocumentView`, dan `PublicUploadIntentView`. Public case types dibangun dengan allowlist dan tidak mempunyai NIK, email, raw adapter object, storage path, upload token, institution/agent/version ID, atau tool trace. `selectionHandle` adalah opaque, short-lived, server-issued handle untuk membuka satu hasil; bukan case URL dan tidak memberi akses tanpa server verification.

`RuntimePorts` wajib mencakup loader published agent, model generation, scoped retrieval, access-policy decision, mapped tool call, runtime store, consent/handoff/event append, clock/id generation. Port tidak menerima React type, admin actor, atau PPID-specific object.

- [ ] **Step 1: Tulis contract tests**

Test discriminated union exhaustiveness, max input schema, absence of draft/version selector pada citizen command, no raw trace/tool payload pada result, public-case allowlist, opaque selection handle, document download href only, dan mock port fixture compile.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-contract.test.ts
```

- [ ] **Step 3: Implement exact contracts dan fixtures**

Gunakan Zod schemas untuk setiap browser-bound command/result. Pisahkan internal runtime result dari `CitizenTurnResult`; converter aman akan dibuat pada Plan 03.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/runtime-contract.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add lib/runtime/types.ts lib/runtime/ports.ts tests/unit/runtime-contract.test.ts tests/fixtures/runtime-contract.ts
git commit -m "feat: lock shared runtime contracts"
```

### Task 8: Buat traceability matrix executable

**Files:**
- Create: `docs/quality/gov-agent-mvp-acceptance.md`
- Create: `tests/acceptance/traceability.test.ts`

**Interfaces:**
- Matrix memiliki tepat 16 row dengan kolom `criterion`, `unit`, `component`, `contract/integration`, `e2e`, `status`.
- Test membaca heading `AC-01` sampai `AC-16`. Row berstatus `existing`/`passed` wajib menunjuk path test yang sudah ada; row `planned` boleh memuat path target yang belum dibuat dan akan diperketat menjadi wajib-ada oleh Plan 06.

- [ ] **Step 1: Tulis matrix dan test yang gagal bila path/criterion hilang**

- [ ] **Step 2: Isi mapping awal tanpa menandai lulus**

Gunakan exact criteria dari README, bukan parafrasa yang mengubah makna. Tandai seluruh feature gap `planned`; baseline tenancy yang sudah terbukti boleh `existing` dengan evidence path.

- [ ] **Step 3: Run test**

```bash
npm test -- tests/acceptance/traceability.test.ts
```

Expected: PASS untuk completeness dokumen, bukan untuk feature completion.

- [ ] **Step 4: Commit**

```bash
git add docs/quality/gov-agent-mvp-acceptance.md tests/acceptance/traceability.test.ts
git commit -m "docs: map MVP acceptance criteria to executable evidence"
```

### Task 9: Buktikan baseline hijau dua kali

**Files:**
- Modify only if failures reveal root-cause regressions in files already in scope.

- [ ] **Step 1: Focused contract gate**

```bash
npm test -- tests/unit/institution-service.test.ts tests/components/publish-checklist.test.tsx tests/project-contract.test.ts tests/unit/agent-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/agent-version-schema.test.ts tests/unit/runtime-contract.test.ts tests/unit/access-policy.test.ts tests/acceptance/traceability.test.ts
```

- [ ] **Step 2: Full gate pertama**

```bash
npm run verify
```

- [ ] **Step 3: Full gate kedua tanpa perubahan file**

```bash
npm run verify
```

Expected: dua run exit `0` berurutan.

- [ ] **Step 4: Catat baseline commit SHA pada roadmap/evidence**

- [ ] **Step 5: Commit evidence update**

```bash
git add docs/quality/gov-agent-mvp-acceptance.md
git commit -m "test: establish deterministic MVP baseline"
```
