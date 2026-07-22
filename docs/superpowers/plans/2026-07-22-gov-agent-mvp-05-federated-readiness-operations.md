# Gov-Agent MVP Federated Readiness and Operations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memperbaiki publication control plane agar hanya menegakkan technical readiness federatif, mendukung advisory warning acknowledgment, atomic readiness digest, compatible rollback, kill switch, runtime-event visibility yang aman, dan monitoring operasional.

**Architecture:** Pure readiness evaluator membaca Snapshot v1/v2 yang telah dinormalisasi dan current resource inventory. Ia menghasilkan blockers teknis dan warnings, tanpa pengetahuan PPID. Publication/rollback service menjalankan ulang evaluator, membangun versioned canonical readiness payload, lalu transaction RPC membandingkan optimistic lock serta current DB payload sebelum memindahkan active pointer dan menyimpan digest. Runtime kill switch dan event reader tetap tenant-scoped serta tidak mengubah data resmi adapter.

**Tech Stack:** TypeScript 6, Zod 4, Supabase Postgres/RPC/RLS, Next.js server actions, shadcn/ui, Vitest, Testing Library, dan hosted integration tests.

## Global Constraints

- Jangan memeriksa jumlah/nama skill, SOP, business-required field, status domain, isi keputusan, atau administrative eligibility.
- Tiga skill PPID tidak boleh muncul sebagai literal pada `lib/publication/**`, publication SQL, atau generic UI copy.
- Hard blocker hanya: schema/compatibility, tenant/reference integrity, secret-free snapshot, declared required resource availability, current discovery/health for required capabilities, mutation confirmation, access-policy/public-projection safety, institution-required current scenarios, dan optimistic lock.
- Optional resources/scenarios/retrieval coverage/stale health/fallback contact adalah warning dan tidak mengubah `canPublish`.
- Admin instansi publish/rollback sendiri tanpa platform approval.
- Warning acknowledgment diperlukan pada confirmation, tetapi warning tidak perlu diperbaiki untuk publish.
- Publish dan rollback harus re-check server-side; client checklist bukan authority.
- Rollback mengecek compatibility teknis terhadap current dependencies, bukan SOP/aturan bisnis.
- Kill switch tidak menghapus version, consent, case reference, runtime event, atau adapter case.
- Management audit dan runtime event tetap storage terpisah.
- UI baru mengikuti `atlassian.design.md` dan menampilkan status lewat icon + label + teks, bukan warna saja.

---

### Task 0: Expose federated runtime configuration in Agent Builder

**Files:**
- Create: `lib/agents/runtime-configuration.ts`
- Create: `components/agents/runtime-policy-section.tsx`
- Modify: `components/agents/agent-editor.tsx`
- Modify: `components/agents/skills-section.tsx`
- Modify: `components/agents/scenarios-section.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- Create: `tests/unit/agent-runtime-configuration.test.ts`
- Modify: `tests/components/agent-editor.test.tsx`

**Interfaces:**

```ts
export function deriveRuntimeResourceDeclarations(draft: AgentDraft): RuntimeResourceDeclaration[];
export function normalizeRuntimeConfiguration(draft: AgentDraft): AgentDraft;
```

Resource declarations are derived server-side from institution-controlled `required` toggles on agent/skill knowledge, mapped tools, and scenarios. The browser-provided `runtime.resources` value is never trusted independently.

Builder fields:

- per skill intent examples, output JSON schema, and human-handoff enable/reason;
- per operation access mode, lookup keys, field sensitivity, public projection, document visibility, consent purpose, adapter policy reference, and fallback;
- document intake mode/MIME/size policy;
- existing source/tool/scenario required toggles remain the institution declaration surface.

- [ ] **Step 1: Tulis RED derivation tests**

Cover required/optional source/tool/scenario derivation, stable ordering, duplicate removal, arbitrary operation/skill name, no PPID literals, safe default policy, and tampered browser `runtime.resources` overwritten from actual mappings.

- [ ] **Step 2: Tulis Agent Editor RED tests**

Cover add/edit/remove arbitrary access policy, select all generic access modes, sensitive field excluded from public projection, adapter-explicit document option, intent examples, output schema validation, handoff policy, and accessible labels/errors. Prove UI does not require three PPID skills.

- [ ] **Step 3: Run RED**

```bash
npm test -- tests/unit/agent-runtime-configuration.test.ts tests/components/agent-editor.test.tsx
```

- [ ] **Step 4: Implement structured editor and server normalization**

Before save, action replaces `runtime.resources` with `deriveRuntimeResourceDeclarations(parsed)`, then validates the normalized draft again. JSON output schema is parsed with a safe size/depth limit and never executed.

- [ ] **Step 5: Apply Atlassian form design**

Use Inter 400/500, 20px config cards, 3–4px fields, pill only for actions/chips, `#1868db` focus/primary, visible error association, and one primary “Simpan draft” action.

- [ ] **Step 6: Run GREEN**

```bash
npm test -- tests/unit/agent-runtime-configuration.test.ts tests/components/agent-editor.test.tsx tests/unit/agent-schema.test.ts
npm run typecheck
```

- [ ] **Step 7: Commit**

```bash
git add lib/agents/runtime-configuration.ts components/agents/runtime-policy-section.tsx components/agents/agent-editor.tsx components/agents/skills-section.tsx components/agents/scenarios-section.tsx app/'(management)'/workspace/'[institutionSlug]'/agent/actions.ts tests/unit/agent-runtime-configuration.test.ts tests/components/agent-editor.test.tsx
git commit -m "feat: configure federated agent runtime policies"
```

### Task 1: Refactor readiness evaluator menjadi blocker/warning generik

**Files:**
- Modify: `lib/publication/types.ts`
- Modify: `lib/publication/checks.ts`
- Create: `lib/publication/readiness-digest.ts`
- Modify: `tests/unit/publish-checks.test.ts`
- Create: `tests/unit/readiness-digest.test.ts`

**Interfaces:**

```ts
export type ReadinessSeverity = "blocker" | "warning";

export type ReadinessCheckCode =
  | "SNAPSHOT_SCHEMA_COMPATIBLE"
  | "TENANT_REFERENCES_VALID"
  | "SNAPSHOT_SECRET_FREE"
  | "DECLARED_REQUIRED_RESOURCES_READY"
  | "REQUIRED_CONNECTIONS_HEALTHY"
  | "MUTATIONS_REQUIRE_CONFIRMATION"
  | "ACCESS_POLICIES_SAFE"
  | "DECLARED_REQUIRED_SCENARIOS_PASSED"
  | "OPTIMISTIC_LOCK_CURRENT"
  | "OPTIONAL_RESOURCES_UNAVAILABLE"
  | "OPTIONAL_SCENARIOS_NOT_CURRENT"
  | "RETRIEVAL_COVERAGE_LOW"
  | "HEALTH_CHECK_STALE"
  | "OPTIONAL_FALLBACK_CONTACT_MISSING";

export type ReadinessCheck = {
  code: ReadinessCheckCode;
  severity: ReadinessSeverity;
  passed: boolean;
  message: string;
  objectIds: string[];
};

export type ReadinessReport = {
  blockers: ReadinessCheck[];
  warnings: ReadinessCheck[];
  canPublish: boolean;
  digest: string;
};

export function evaluateReadiness(context: ReadinessContext): ReadinessReport;
export function buildReadinessPayload(context: ReadinessContext): ReadinessPayloadV1;
export function canonicalizeReadinessPayload(payload: ReadinessPayloadV1): string;
export function buildReadinessDigest(context: ReadinessContext): string;
```

`ReadinessPayloadV1` hanya memuat `schemaVersion: 1`, agent lock version, normalized snapshot/config schema version, required/optional declaration IDs, source active revisions/status, tool discovery revision/status, connection health timestamp/status, dan scenario last-run identity/status/time. Semua arrays disortir dengan comparator yang ditentukan, missing value menjadi JSON `null`, timestamps menjadi UTC ISO-8601, dan payload tidak memakai floating-point number. Canonical text mengikuti RFC 8785/JCS; digest adalah lowercase hex SHA-256 dari UTF-8 canonical text. Tidak memuat document content, endpoint, credential, prompt, case data, atau NIK.

- [ ] **Step 1: Tulis RED tests untuk federated boundary**

Cover:

- agent generik satu skill dapat lulus tanpa tiga skill PPID;
- nama skill/tool arbitrary tidak memengaruhi readiness;
- hanya declarations `required: true` menjadi blocker;
- optional missing menjadi warning dengan `canPublish: true`;
- required scenario berasal dari declaration/config, bukan global list;
- access policy missing menjadi safe staff handoff, unsafe public projection blocks;
- mutation without confirmation blocks;
- tenant mismatch/secret key blocks;
- canonical payload fixture memiliki exact expected text/digest, digest stable untuk order berbeda, dan berubah saat required dependency/status/lock berubah.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/publish-checks.test.ts tests/unit/readiness-digest.test.ts
```

- [ ] **Step 3: Implement evaluator dengan declaration resolver**

Normalize Snapshot v1 first. Existing `required` mapping/scenario flags become v1 declarations. Remove checks that assume domain workflow beyond technical schema.

- [ ] **Step 4: Add source guard test**

Test reads `lib/publication/**` and publication migration text, asserting no literals `permohonan informasi|keberatan informasi|pelacakan status|PPID` (case-insensitive).

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/publish-checks.test.ts tests/unit/readiness-digest.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add lib/publication/types.ts lib/publication/checks.ts lib/publication/readiness-digest.ts tests/unit/publish-checks.test.ts tests/unit/readiness-digest.test.ts
git commit -m "refactor: make publication readiness federated"
```

### Task 2: Add warning acknowledgment dan publication UI

**Files:**
- Modify: `components/publication/publish-checklist.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/versions/actions.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/versions/page.tsx`
- Modify: `tests/components/publish-checklist.test.tsx`
- Create: `tests/unit/publication-service.test.ts`

**Interfaces:**

```ts
export type WarningAcknowledgement = {
  readinessDigest: string;
  warningCodes: ReadinessCheckCode[];
};

publishAgentAction(institutionSlug, agentId, acknowledgement): Promise<...>;
```

- [ ] **Step 1: Tulis UI/action RED tests**

Cover blockers disable publish, warnings render under separate “Peringatan” heading, all warning codes must be acknowledged in dialog, `canPublish` remains true, acknowledgement binds current digest, changed digest rejects stale confirmation, and no platform-approval language.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/components/publish-checklist.test.tsx tests/unit/publication-service.test.ts
```

- [ ] **Step 3: Implement UI mengikuti Atlassian roles**

Use 20px content card, 1px `#dddee1`, 3–4px checkbox/input controls, primary `#1868db`, visible icon/label, one primary publish action. Warning acknowledgment is checkbox/list inside confirmation, not a second approval workflow.

- [ ] **Step 4: Implement server input validation**

Action re-authorizes institution admin and forwards only parsed current-digest acknowledgment. Service re-evaluates current report; stale/missing warning code throws `READINESS_CHANGED`.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/components/publish-checklist.test.tsx tests/unit/publication-service.test.ts tests/unit/publish-checks.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add components/publication/publish-checklist.tsx app/'(management)'/workspace/'[institutionSlug]'/versions/actions.ts app/'(management)'/workspace/'[institutionSlug]'/versions/page.tsx tests/components/publish-checklist.test.tsx tests/unit/publication-service.test.ts
git commit -m "feat: acknowledge advisory publication warnings"
```

### Task 3: Make publish transaction verify readiness digest atomically

**Files:**
- Create: `supabase/migrations/20260722100000_federated_publication_readiness.sql`
- Modify: `lib/publication/service.ts`
- Modify: `lib/supabase/database.types.ts` only in coordinator generation step
- Modify: `tests/integration/publication.test.ts`
- Modify: `tests/unit/schema-contract.test.ts`

**Interfaces:**

Add immutable version metadata:

```text
agent_versions.readiness_digest text not null
agent_versions.readiness_summary jsonb not null
```

Upgrade existing rows without firing the immutability trigger: add both columns with constant defaults (`readiness_digest = 'legacy-unverified'`, `readiness_summary = {"schemaVersion":0,"status":"legacy_unverified"}`), then drop the defaults after the catalog backfill. Never disable `agent_versions_reject_mutation`. Legacy versions must pass current rollback compatibility before activation; their legacy marker is not treated as a readiness pass.

Replace through a new forward migration:

```text
public.publish_agent_v2(
  actor_id uuid,
  target_institution_id uuid,
  target_agent_id uuid,
  expected_lock_version integer,
  snapshot jsonb,
  expected_readiness_payload jsonb,
  expected_readiness_canonical_text text,
  expected_readiness_digest text,
  warning_acknowledgements jsonb
) -> version_id, version_number
```

`private.agent_readiness_payload(target_institution_id, target_agent_id)` returns `ReadinessPayloadV1` JSONB with arrays explicitly ordered. Transaction locks agent, verifies active membership, lock version, technical SQL invariants, recomputes current DB payload, and compares JSONB equality with `expected_readiness_payload` (ordering-independent). It also parses `expected_readiness_canonical_text` back to the same JSONB and verifies `extensions.digest(convert_to(text,'UTF8'),'sha256')` equals `expected_readiness_digest`. Any mismatch rejects `READINESS_CHANGED`/`READINESS_DIGEST_INVALID`; otherwise it inserts immutable snapshot/readiness, moves active pointer, and appends audit with digest + acknowledged warning **codes only**. SQL never has to reimplement JCS, so JS/SQL formatting differences cannot create a false stale result.

- [ ] **Step 1: Write RED transaction tests**

Cover migration from a pre-existing immutable version row, legacy marker/backfill, exact TypeScript-vs-SQL readiness payload parity fixture, canonical text parsing/digest verification, concurrent edit, required source revision changed after checklist, connection discovery/health changed, required scenario rerun changed, optional warning acknowledgment, no acknowledgment payload values, snapshot secret key rejection recursively, arbitrary skill names, and atomic rollback on audit/version failure.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/schema-contract.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/publication.test.ts
```

- [ ] **Step 3: Add forward-only RPC/migration**

Remove PPID-independent but business-opinion checks from SQL; retain schema/reference/declared resource/confirmation/access safety. Do not modify historical publication migration.

- [ ] **Step 4: Update service**

`publish()` loads context, evaluates, validates acknowledgment, builds Snapshot v2, passes payload + canonical text + digest, and maps `READINESS_CHANGED` to safe retry message. Integration test asserts `buildReadinessPayload(context)` deep-equals `private.agent_readiness_payload(...)` for the same fixture before testing the transaction.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/publish-checks.test.ts tests/unit/schema-contract.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/publication.test.ts
npm run typecheck
```

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20260722100000_federated_publication_readiness.sql lib/publication/service.ts tests/integration/publication.test.ts tests/unit/schema-contract.test.ts
git commit -m "feat: bind publication to atomic readiness digest"
```

### Task 4: Enforce rollback compatibility

**Files:**
- Create: `lib/publication/compatibility.ts`
- Modify: `lib/publication/service.ts`
- Modify: `components/publication/rollback-dialog.tsx`
- Modify: `tests/components/publish-checklist.test.tsx`
- Create: `tests/unit/rollback-compatibility.test.ts`
- Create: `supabase/migrations/20260722101000_compatible_agent_rollback.sql`
- Modify: `tests/integration/publication.test.ts`

**Interfaces:**

```ts
export function evaluateRollbackCompatibility(input: {
  snapshot: unknown;
  currentResources: ReadinessResourceInventory;
}): { compatible: boolean; blockers: ReadinessCheck[]; digest: string };
```

Rollback checks snapshot schema compatibility, tenant references, secret-free, declared required knowledge/tool/discovery/connection, mutation confirmation, and access policy. It does not require old scenario reruns or evaluate SOP/business rules.

- [ ] **Step 1: Tulis RED compatibility tests**

Cover v1 normalization, available/missing required resource, optional missing allowed, stale discovery, unsafe old access policy, arbitrary domain, no required scenario rerun, and current active pointer unchanged when incompatible.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/rollback-compatibility.test.ts tests/components/publish-checklist.test.tsx
```

- [ ] **Step 3: Implement evaluator/UI**

Rollback dialog displays technical blockers before confirm. Server always reruns compatibility regardless of UI state.

- [ ] **Step 4: Add `rollback_agent_v2` transaction**

RPC accepts expected compatibility payload, its JCS canonical text, and digest with the same validation pattern as publish. Lock agent, revalidate target ownership/current dependency payload, move pointer, audit from/to version and digest. Never delete later versions.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/rollback-compatibility.test.ts tests/components/publish-checklist.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/publication.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add lib/publication/compatibility.ts lib/publication/service.ts components/publication/rollback-dialog.tsx tests/unit/rollback-compatibility.test.ts tests/components/publish-checklist.test.tsx supabase/migrations/20260722101000_compatible_agent_rollback.sql tests/integration/publication.test.ts
git commit -m "feat: guard rollback with technical compatibility"
```

### Task 5: Add institution/platform kill switch

**Files:**
- Create: `supabase/migrations/20260722102000_runtime_kill_switch.sql`
- Create: `lib/runtime/kill-switch.ts`
- Create: `components/publication/kill-switch-panel.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/versions/actions.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/versions/page.tsx`
- Modify: `app/(management)/platform/actions.ts`
- Create: `tests/unit/runtime-kill-switch.test.ts`
- Create: `tests/components/kill-switch-panel.test.tsx`
- Modify: `tests/integration/security-boundaries.test.ts`

**Interfaces:**

Add generic runtime availability columns:

- `agents.runtime_enabled boolean not null default true`;
- `mcp_connections.runtime_enabled boolean not null default true`;
- disabled reason code + timestamp, not sensitive narrative.

RPC permits institution admin to disable/enable own agent/connection and platform admin to disable for security/technical incident. Published registry and MCP call service deny disabled objects before network.

- [ ] **Step 1: Tulis RED authorization/runtime tests**

Cover institution own scope, cross-tenant denial, platform incident scope, citizen registry omission, in-flight call pre-dispatch denial, version/history unchanged, audit append, and adapter-revoked capability still fails regardless of platform flag.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-kill-switch.test.ts tests/components/kill-switch-panel.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/security-boundaries.test.ts
```

- [ ] **Step 3: Implement migration/service/UI**

UI uses destructive/secondary confirmation with explicit scope and recovery action. Kill switch is not publication approval.

- [ ] **Step 4: Run GREEN**

```bash
npm test -- tests/unit/runtime-kill-switch.test.ts tests/components/kill-switch-panel.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/security-boundaries.test.ts
npm run typecheck
```

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20260722102000_runtime_kill_switch.sql lib/runtime/kill-switch.ts components/publication/kill-switch-panel.tsx app/'(management)'/workspace/'[institutionSlug]'/versions/actions.ts app/'(management)'/workspace/'[institutionSlug]'/versions/page.tsx app/'(management)'/platform/actions.ts tests/unit/runtime-kill-switch.test.ts tests/components/kill-switch-panel.test.tsx tests/integration/security-boundaries.test.ts
git commit -m "feat: add federated runtime kill switches"
```

### Task 6: Add tenant-scoped runtime event explorer

**Files:**
- Create: `lib/runtime/events-reader.ts`
- Create: `app/(management)/workspace/[institutionSlug]/runtime/page.tsx`
- Create: `components/runtime/runtime-event-table.tsx`
- Create: `components/runtime/runtime-event-filters.tsx`
- Modify: `components/admin/admin-shell.tsx`
- Create: `tests/unit/runtime-events-reader.test.ts`
- Create: `tests/components/runtime-event-table.test.tsx`
- Modify: `tests/integration/runtime-data-security.test.ts`

**Interfaces:**

Event list exposes only ID, pseudonymous correlation, agent/version/skill IDs, generic event type/outcome/capability, latency, safe metadata, and timestamp. Cursor is `(created_at,id)`, default 50/max 100. No transcript, prompts, field values, tool IO, lookup values, emails, NIK, or documents.

- [ ] **Step 1: Tulis reader/UI RED tests**

Cover institution admin authorization, platform admin not implicitly tenant reader, tenant isolation, filters, cursor, sanitization defense-in-depth, empty state, status label/icon/text, and inaccessible forbidden fields.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/runtime-events-reader.test.ts tests/components/runtime-event-table.test.tsx
```

- [ ] **Step 3: Implement server-only reader**

Use verified membership before service-role RPC/query. Do not grant runtime table access to authenticated browser.

- [ ] **Step 4: Implement Atlassian-aligned table/filter page**

20px content card, hairline border, 3–4px inputs, textual state, mobile horizontal scroll only inside table region, one primary filter action.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/runtime-events-reader.test.ts tests/components/runtime-event-table.test.tsx tests/components/admin-shell.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/runtime-data-security.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add lib/runtime/events-reader.ts app/'(management)'/workspace/'[institutionSlug]'/runtime/page.tsx components/runtime/runtime-event-table.tsx components/runtime/runtime-event-filters.tsx components/admin/admin-shell.tsx tests/unit/runtime-events-reader.test.ts tests/components/runtime-event-table.test.tsx tests/integration/runtime-data-security.test.ts
git commit -m "feat: expose sanitized tenant runtime events"
```

### Task 7: Extend health monitoring dan runbook

**Files:**
- Modify: `lib/health/types.ts`
- Modify: `lib/health/service.ts`
- Modify: `components/admin/health-cards.tsx`
- Modify: `tests/unit/health-service.test.ts`
- Create: `docs/operations/gov-agent-runtime.md`

**Interfaces:**

Platform health adds aggregate, non-sensitive runtime signals: active/disabled agent count, expired session backlog count, cleanup last success/lag, runtime error/unknown counts by recent window, and staged cleanup backlog. No institution case details or lookup values.

- [ ] **Step 1: Tulis health RED tests**

Cover partial subsystem failure, stale cleanup, unknown spike as degraded, safe projection, and authorization remains platform-admin only.

- [ ] **Step 2: Run RED**

```bash
npm test -- tests/unit/health-service.test.ts
```

- [ ] **Step 3: Implement aggregate checks and UI**

Avoid unbounded scans; query indexed windows/counts. Status card uses icon+label+action and follows same design tokens.

- [ ] **Step 4: Write runbook**

Include startup order, adapter/AI/worker checks, kill switch decision tree, unknown mutation reconciliation, retention failure, alert thresholds, safe diagnostics, and recovery verification.

- [ ] **Step 5: Run GREEN**

```bash
npm test -- tests/unit/health-service.test.ts tests/components/admin-shell.test.tsx
npm run typecheck
npm run lint
```

- [ ] **Step 6: Commit**

```bash
git add lib/health/types.ts lib/health/service.ts components/admin/health-cards.tsx tests/unit/health-service.test.ts docs/operations/gov-agent-runtime.md
git commit -m "feat: monitor citizen runtime operations"
```
