# Gov-Agent MVP Hardening and Acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menutup isolation, privacy, failure, publication, rollback, reindex, human-decision, dan evidence gates sehingga status seluruh 16 AC dapat diaudit tanpa false-green.

**Architecture:** Security tests menyerang boundary runtime, tenant, MCP, dan PPID dengan marker sensitif yang mudah dicari. Acceptance harness menjalankan local, hosted Supabase, Ollama/worker, real PPID adapter, dan Playwright sebagai gate terpisah, menolak skipped tests, lalu menghasilkan satu evidence JSON/Markdown yang mengikat hasil pada SHA kedua repository.

**Tech Stack:** Supabase Postgres/RLS/advisors, Vitest JSON reporter, Playwright, Pytest, MCP Inspector-compatible transport, Docker, Node.js scripts, existing publication/rollback/knowledge worker services.

## Global Constraints

- Plan 00–03 selesai dan semua local slice gates hijau sebelum hardening.
- Tidak ada acceptance status `passed` berdasarkan keberadaan file, unit fixture reference adapter, atau skipped suite.
- NIK, credential, raw document, transcript, stored prompt, raw tool input/output, dan internal adapter response dilarang pada platform database/log/trace/audit/error/artifact.
- Runtime event metadata menggunakan allowlist/fail-closed sanitizer; management audit tetap terpisah.
- Admin PPID hanya dapat mengubah tenant sendiri; citizen runtime tidak menerima aktor/admin scope dari browser.
- Published active version saja yang dapat dipakai warga. Draft sandbox, publish, rollback, dan reindex tetap management capabilities terautentikasi.
- Rollback tidak menyalin atau mengubah data kasus PPID.
- MCP discovery warga tidak boleh menawarkan approve, reject, respond, status transition, atau document-private capabilities.
- Test PPID officer harus membuktikan keputusan hanya berubah melalui authenticated admin endpoint/service PPID.
- Supabase CLI 2.109.1 commands yang dipakai: `db lint --linked`, `db advisors --linked`, dan `migration list --linked`; jangan menebak flag.
- Semua fixture diberi UUID tag, mempunyai cleanup exact-ID, dan hanya dijalankan terhadap target development yang dikonfirmasi.

---

### Task 1: Harden sanitizers and prove no sensitive persistence

**Files:**
- Modify: `/home/faishal/gemastik/lib/audit/sanitize.ts:1-18`
- Modify: `/home/faishal/gemastik/lib/mcp/sanitize.ts:1-50`
- Modify: `/home/faishal/gemastik/lib/citizen-runtime/sanitize.ts`
- Modify: `/home/faishal/gemastik/tests/unit/audit-sanitize.test.ts`
- Modify: `/home/faishal/gemastik/tests/unit/mcp-sanitize.test.ts`
- Create: `/home/faishal/gemastik/tests/integration/citizen-privacy-audit.test.ts`
- Create: `/home/faishal/ppid/backend/tests/test_mcp_privacy.py`

**Interfaces:**
- Consumes: all event/log/trace producers from Plan 01–03.
- Produces: `assertNoSensitiveValue(value)` shared by audit/MCP/runtime sanitizers; it throws before persistence rather than silently retaining an unrecognized sensitive value.

- [ ] **Step 1: Tulis failing recursive marker tests**

```ts
const markers = {
  nik: "3173010101010001",
  bearer: "Bearer contract-secret-value",
  jwt: "eyJabcdefgh.ijklmnop.qrstuvwx",
  document: "%PDF-1.4 PRIVATE-MARKER",
  prompt: "SYSTEM-PROMPT-PRIVATE-MARKER",
  transcript: "TRANSCRIPT-PRIVATE-MARKER",
};

it.each(Object.entries(markers))("rejects %s at any depth", (_name, marker) => {
  expect(() => sanitizeRuntimeEvent({ safe: { nested: [marker] } })).toThrow("SENSITIVE_VALUE");
  expect(JSON.stringify(sanitizeTrace({ payload: { value: marker } }))).not.toContain(marker);
  expect(JSON.stringify(sanitizeAuditMetadata({ metadata: { value: marker } }))).not.toContain(marker);
});
```

Hosted privacy test drives status and create attempts with the NIK marker, then searches `audit_events`, `private.runtime_events`, `private.citizen_sessions.safe_state`, consent, and handoff rows by exact fixture IDs. Serialize only those rows and assert none of the markers occur. It also captures application logger output in process and asserts the same.

- [ ] **Step 2: Implement shared sensitive-value detector**

```ts
// /home/faishal/gemastik/lib/citizen-runtime/sanitize.ts
const forbiddenKey = /nik|authorization|cookie|password|token|secret|credential|document|file|binary|base64|raw|payload|content|prompt|transcript/i;
const forbiddenValue = /(^|\D)\d{16}(\D|$)|\bbearer\s+|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\b|%PDF-|SYSTEM-PROMPT-|TRANSCRIPT-/i;

export function assertNoSensitiveValue(value: unknown): void {
  if (typeof value === "string" && forbiddenValue.test(value)) throw new Error("SENSITIVE_VALUE");
  if (Array.isArray(value)) return value.forEach(assertNoSensitiveValue);
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (forbiddenKey.test(key)) throw new Error("SENSITIVE_VALUE");
      assertNoSensitiveValue(nested);
    }
  }
}
```

`sanitizeAuditMetadata` may drop forbidden management keys for backward compatibility, but it must also redact any forbidden value under an innocuous key. Runtime event persistence remains fail-closed. MCP trace redacts/drops and enforces its existing 32 KiB limit.

- [ ] **Step 3: Add PPID no-log tests**

Trigger invalid NIK, invalid base64, database failure, idempotency conflict, and unauthorized bearer. Assert `caplog.text` plus response bodies do not include submitted NIK, base64 prefix, bearer, SQL parameter, storage path, or exception details. Configure FastMCP log level so tool arguments are not logged.

- [ ] **Step 4: Run GREEN and commit both repositories**

```bash
cd /home/faishal/ppid
./scripts/verify-isolated.sh
git add backend/tests/test_mcp_privacy.py backend/app/mcp
git commit -m "test: harden PPID MCP privacy boundaries"

cd /home/faishal/gemastik
npm test -- tests/unit/audit-sanitize.test.ts tests/unit/mcp-sanitize.test.ts tests/unit/citizen-runtime-sanitize.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/citizen-privacy-audit.test.ts
git add lib/audit/sanitize.ts lib/mcp/sanitize.ts lib/citizen-runtime/sanitize.ts tests/unit/audit-sanitize.test.ts tests/unit/mcp-sanitize.test.ts tests/integration/citizen-privacy-audit.test.ts
git commit -m "test: prove citizen data never enters platform traces"
```

### Task 2: Prove tenant, context, and citizen capability isolation

**Files:**
- Modify: `/home/faishal/gemastik/tests/integration/security-boundaries.test.ts`
- Create: `/home/faishal/gemastik/tests/integration/citizen-context-isolation.test.ts`
- Modify: `/home/faishal/gemastik/tests/unit/access-policy.test.ts`

**Interfaces:**
- Consumes: two hosted institutions, two published agents, two citizen capabilities, and private runtime RPCs.
- Produces: hosted evidence for AC-06, AC-13, AC-14 and regression evidence for access-policy safe defaults.

- [ ] **Step 1: Add cross-tenant negative tests**

Create institution A/PPID agent and institution B/unrelated agent with distinct knowledge markers/tools. Route session A to PPID and session B to the other agent. Assert:

```ts
expect(await loadWithCapability(sessionAToken, sessionBId)).toBeNull();
expect(await loadWithCapability(sessionBToken, sessionAId)).toBeNull();
expect(JSON.stringify(ppidTurn)).not.toContain(institutionBMarker);
expect(JSON.stringify(otherTurn)).not.toContain(institutionAMarker);
expect(await adminB.from("agents").update({ name: "forbidden" }).eq("id", agentAId)).toMatchObject({ data: [] });
```

Attempt to send browser `institutionId`, `agentId`, `versionId`, `skillId`, `toolName`, and `draftId` extras; strict route schema must return `400` before a port call. Declined consent must leave no handoff row and no target agent context.

- [ ] **Step 2: Test safe default and deactivation**

Unknown/missing operation policy resolves to `staff_handoff`/`deny`. After platform deactivates institution A, its admin writes fail and existing citizen capability can no longer load/use the published agent; PPID official records remain untouched.

- [ ] **Step 3: Run hosted gate without skips**

```bash
test "${SUPABASE_TEST_TARGET_CONFIRMED:-}" = true
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- \
  tests/integration/security-boundaries.test.ts \
  tests/integration/citizen-context-isolation.test.ts
```

Expected: every suite/test is executed; Vitest JSON report has `numPendingTests: 0` for these files.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/security-boundaries.test.ts tests/integration/citizen-context-isolation.test.ts tests/unit/access-policy.test.ts
git commit -m "test: prove tenant and citizen context isolation"
```

### Task 3: Build a real PPID acceptance fixture and prove publish/rollback/reindex

**Files:**
- Create: `/home/faishal/gemastik/scripts/bootstrap-ppid-mvp.ts`
- Create: `/home/faishal/gemastik/tests/unit/bootstrap-ppid-mvp.test.ts`
- Create: `/home/faishal/gemastik/tests/integration/ppid-publication-lifecycle.test.ts`
- Modify: `/home/faishal/gemastik/package.json`
- Modify: `/home/faishal/gemastik/docs/operations/agent-management-local.md`

**Interfaces:**
- Consumes: one confirmed development institution/admin, real PPID MCP URL/bearer, official PPID knowledge text/file, and management services.
- Produces: idempotent fixture containing PPID Agent; skills `Pelacakan Status` and `Permohonan Informasi`; exact field sensitivity; four mapped tools; required knowledge/scenarios; active Snapshot v2.

- [ ] **Step 1: Tulis failing fixture contract test**

```ts
expect(buildPpidMvpDraft(ids)).toMatchObject({
  name: "PPID Agent",
  skills: [
    expect.objectContaining({
      name: "Pelacakan Status",
      intentExamples: expect.arrayContaining(["Saya ingin mengecek status permohonan"]),
      fields: [expect.objectContaining({ fieldKey: "identifier" })],
    }),
    expect.objectContaining({
      name: "Permohonan Informasi",
      fields: expect.arrayContaining([
        expect.objectContaining({ fieldKey: "nik", fieldType: "text" }),
        expect.objectContaining({ fieldKey: "ktp", fieldType: "file" }),
      ]),
    }),
  ],
  runtime: expect.objectContaining({
    accessPolicies: expect.arrayContaining([
      expect.objectContaining({ operation: "ppid.lookup_status", lookupKeys: ["ticket_number", "nik"] }),
      expect.objectContaining({ operation: "ppid.create_information_request", fallback: "staff_handoff" }),
    ]),
  }),
});
```

- [ ] **Step 2: Implement idempotent fixture through management boundaries**

The script requires explicit `PPID_MVP_FIXTURE_CONFIRMED=true`, accepts institution slug and official source path, uses management service functions rather than raw table writes where available, saves bearer via encrypted MCP connection service, checks/discovers the real adapter, maps the four exact tools, creates fields/sensitivity/policies/scenarios, processes knowledge, runs required sandbox scenarios, and publishes. Re-running updates the fixture by stable names without creating a second agent/connection/source.

Do not include bearer, knowledge content, NIK, or source document in output. Print only fixture object IDs and version number.

- [ ] **Step 3: Add lifecycle integration test**

Test:

1. publish version 1 after required scenarios pass;
2. citizen runtime loads only version 1;
3. edit draft, reindex knowledge, and prove old ready revision remains active until new job completes;
4. publish version 2 and prove citizen loads version 2;
5. rollback active pointer to version 1 and prove citizen loads version 1 again;
6. status lookup before/after rollback returns the same PPID official record because rollback does not mutate PPID.

Reuse existing `publication.test.ts` and `knowledge-job.test.ts` helpers; do not duplicate publication SQL.

- [ ] **Step 4: Update runbook and run gate**

Replace reference-adapter acceptance language with:

```markdown
The TypeScript reference adapter remains a local contract fixture only. MVP
acceptance uses the FastAPI MCP Adapter in `/home/faishal/ppid`. Start or verify
it with `npm run test:ppid-adapter`; never cite the reference fixture as
cross-repository evidence.
```

Run fixture/lifecycle against the confirmed environment; assert no skipped tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/bootstrap-ppid-mvp.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/integration/ppid-publication-lifecycle.test.ts package.json package-lock.json docs/operations/agent-management-local.md
git commit -m "test: add the real PPID publication fixture"
```

### Task 4: Prove adapter failures, allowlists, rate limits, and officer-only decisions

**Files:**
- Create: `/home/faishal/gemastik/tests/integration/ppid-failure-matrix.test.ts`
- Modify: `/home/faishal/gemastik/tests/contract/ppid-system-adapter.test.ts`
- Modify: `/home/faishal/ppid/backend/tests/test_mcp_adapter.py`
- Modify: `/home/faishal/ppid/backend/tests/test_admin_api.py`

**Interfaces:**
- Consumes: real PPID adapter plus fault-injecting MCP transport used only by tests.
- Produces: deterministic evidence for each mandatory failure behavior and AC-12/AC-16.

- [ ] **Step 1: Implement the failure table as parameterized tests**

```ts
it.each([
  ["invalid identifier", invalidIdentifier, "INVALID_INPUT", false],
  ["not found", missingTicket, null, false],
  ["rate limit", tooManyLookups, "RATE_LIMITED", true],
  ["adapter unavailable", connectionRefused, "STATUS_TEMPORARILY_UNAVAILABLE", true],
  ["lookup timeout", delayedLookup, "STATUS_TEMPORARILY_UNAVAILABLE", true],
  ["malformed output", malformedStructuredContent, "STATUS_RESPONSE_INVALID", false],
  ["mutation timeout", droppedMutationResponse, "MUTATION_RESULT_UNKNOWN", false],
  ["inconsistent reconciliation", contradictoryReceipt, "MUTATION_RESULT_UNKNOWN", false],
])("projects %s without success", async (_label, arrange, expectedCode, retryable) => {
  const view = await arrange();
  if (expectedCode) expect(view.error).toMatchObject({ code: expectedCode, retryable });
  expect(`${view.message} ${view.error?.message ?? ""}`).not.toMatch(/berhasil dibuat|berhasil diajukan/i);
});
```

Not-found must use the same generic copy for a missing ticket and missing NIK. NIK multiple-result output is exactly ten. Private document keys inserted into a fault response cause schema rejection and never reach the model/UI.

- [ ] **Step 2: Prove decision capability absence and officer path**

Contract test compares discovered names to the manifest exactly. An attempted `ppid.approve_information_request` call returns method/tool-not-found. Then PPID backend test authenticates an admin, approves through `/api/admin/permohonan/{id}/approve`, and asserts status becomes approved with `processed_by_user_id` set. No MCP code imports `app.api.admin` or admin service functions.

- [ ] **Step 3: Run GREEN and commit both repos**

```bash
cd /home/faishal/ppid
./scripts/verify-isolated.sh
git add backend/tests/test_mcp_adapter.py backend/tests/test_admin_api.py
git commit -m "test: prove PPID decisions remain officer-only"

cd /home/faishal/gemastik
npm run test:ppid-adapter
npm test -- tests/integration/ppid-failure-matrix.test.ts
git add tests/integration/ppid-failure-matrix.test.ts tests/contract/ppid-system-adapter.test.ts
git commit -m "test: cover PPID adapter failures and allowlists"
```

### Task 5: Add no-skip acceptance harness and auditable evidence

**Files:**
- Create: `/home/faishal/gemastik/scripts/verify-mvp.mjs`
- Create: `/home/faishal/gemastik/tests/acceptance/evidence-contract.test.ts`
- Modify: `/home/faishal/gemastik/tests/acceptance/traceability.test.ts`
- Modify: `/home/faishal/gemastik/docs/quality/gov-agent-mvp-acceptance.md`
- Create (generated by harness): `/home/faishal/gemastik/docs/quality/gov-agent-mvp-run.json`
- Modify: `/home/faishal/gemastik/vitest.config.ts`
- Create: `/home/faishal/gemastik/vitest.acceptance.config.ts`
- Modify: `/home/faishal/gemastik/package.json`

**Interfaces:**

```ts
type GateResult = {
  id: "gov_local" | "ppid_local" | "hosted" | "ollama" | "worker" | "adapter" | "e2e" | "advisors" | "acceptance";
  command: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  skippedTests: number;
};

type MvpRunEvidence = {
  generatedAt: string;
  govAgentImplementationSha: string;
  ppidSha: string;
  gates: GateResult[];
};
```

- [ ] **Step 1: Tulis failing evidence contract test**

```ts
it("accepts passed AC only when every required gate ran without skips", () => {
  const evidencePath = process.env.MVP_EVIDENCE_PATH ?? "docs/quality/gov-agent-mvp-run.json";
  const evidence = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
  expect(evidence.govAgentImplementationSha).toMatch(/^[0-9a-f]{40}$/);
  expect(evidence.ppidSha).toMatch(/^[0-9a-f]{40}$/);
  const evidenceCommit = execFileSync(
    "git",
    ["log", "-1", "--format=%H", "--", "docs/quality/gov-agent-mvp-run.json"],
    { encoding: "utf8" },
  ).trim();
  const expectedGovAgentSha = process.env.MVP_EXPECTED_GOV_AGENT_SHA ?? execFileSync(
    "git",
    ["rev-parse", `${evidenceCommit}^`],
    { encoding: "utf8" },
  ).trim();
  expect(evidence.govAgentImplementationSha).toBe(expectedGovAgentSha);
  expect(evidence.ppidSha).toBe(execFileSync(
    "git",
    ["-C", process.env.PPID_REPO_PATH ?? "/home/faishal/ppid", "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim());
  for (const gate of evidence.gates) {
    expect(gate.status).toBe("passed");
    expect(gate.skippedTests).toBe(0);
  }
  for (const row of parseMatrix().filter((row) => row.status === "passed")) {
    expect(row.owner).not.toBe("");
    expect(row.testIds).not.toEqual([]);
    expect(row.requiredGates.every((id) => evidence.gates.some((gate) => gate.id === id && gate.status === "passed"))).toBe(true);
  }
});
```

Import `execFileSync` from `node:child_process`, along with the existing `fs` import. Change `parseMatrix()` to read `process.env.MVP_MATRIX_PATH ?? "docs/quality/gov-agent-mvp-acceptance.md"`. The harness passes both pending paths plus `MVP_EXPECTED_GOV_AGENT_SHA`; once committed, the default calculation binds evidence to the parent implementation commit of the commit that last changed the evidence file, and the PPID revision must still equal its checked-out `HEAD`.

- [ ] **Step 2: Implement fail-fast harness**

Keep evidence-dependent tests out of the ordinary `npm test` gate so the harness has no circular dependency:

```ts
// vitest.config.ts — add to the existing test configuration
import { configDefaults, defineConfig } from "vitest/config";

test: {
  // retain the existing environment/globals/setup/include values
  exclude: [...configDefaults.exclude, "tests/acceptance/**"],
},
```

```ts
// vitest.acceptance.config.ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    include: ["tests/acceptance/**/*.test.ts"],
  },
});
```

Add `"test:acceptance": "vitest run --config vitest.acceptance.config.ts"` to `package.json`.

`verify-mvp.mjs` must:

1. require `MVP_ACCEPTANCE_CONFIRMED=true`, `SUPABASE_TEST_TARGET_CONFIRMED=true`, PPID paths/credentials, Ollama contract flag, worker flag, and Playwright flags before running anything;
2. require clean tracked and untracked state in both isolated implementation worktrees before a new evidence run, then obtain both SHA with `git -C <path> rev-parse HEAD`;
3. run each command with `spawnSync`, inherited environment, and no secret interpolation in displayed command labels;
4. request Vitest/Playwright JSON output, parse pending/skipped count, and fail a required gate if it is nonzero;
5. run these exact pre-evidence gates:

```text
npm run verify
/home/faishal/ppid/scripts/verify-isolated.sh
npm run test:ppid-adapter
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
RUN_OLLAMA_CONTRACT=true npm test -- tests/contract/ollama.test.ts
RUN_KNOWLEDGE_WORKER_CONTRACT=true SUPABASE_TEST_TARGET_CONFIRMED=true npm test -- tests/contract/knowledge-worker.test.ts
RUN_PLATFORM_E2E=true RUN_PLATFORM_E2E_CLEANUP=true SUPABASE_AUTH_TEST_NO_EMAIL=true SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:e2e
npx supabase db lint --linked --schema public,private --level error --fail-on error
npx supabase db advisors --linked --type all --level warn --fail-on warn
npx supabase migration list --linked
```

6. after all pre-evidence gates pass, write candidate evidence to `.data/gov-agent-mvp-run.pending.json`, render `.data/gov-agent-mvp-acceptance.pending.md` by changing a row to `passed` only when all of its required gates passed, store the current Gov-Agent commit as `govAgentImplementationSha`, and include an `acceptance` gate candidate with `status="passed"` and `skippedTests=0`;
7. run `npm run test:acceptance` through `spawnSync` with `MVP_EXPECTED_GOV_AGENT_SHA`, `MVP_EVIDENCE_PATH`, and `MVP_MATRIX_PATH` in `env`, never interpolated into a shell command;
8. atomically rename both candidates to `docs/quality/gov-agent-mvp-run.json` and `docs/quality/gov-agent-mvp-acceptance.md` only when the acceptance command exits `0`; otherwise delete only the two pending files, preserve the previous final artifacts, and exit nonzero.

When `MVP_VERIFY_EXISTING_EVIDENCE=true`, require the checked-out Gov-Agent `HEAD` to be the commit that last changed `gov-agent-mvp-run.json`, verify `govAgentImplementationSha` equals its parent, rerun the same gates, and run `test:acceptance` against the committed files without rewriting either artifact. This mode is for Task 6 and prevents an infinite self-referential evidence-commit loop.

Add `"verify:mvp": "node --env-file-if-exists=.env.local scripts/verify-mvp.mjs"`. Keep credentials only in the ignored `.env.local`; the command below supplies non-secret confirmation flags explicitly.

- [ ] **Step 3: Replace matrix with evidence-aware columns**

Write this complete matrix with initial `not_run` statuses. The harness owns later status changes; test IDs are literal prefixes in the named test cases, not file-existence aliases.

```markdown
| ID | Criterion | Owner | Test IDs | Required gates | Status |
| --- | --- | --- | --- | --- | --- |
| AC-01 | Kalimat bebas dirutekan ke PPID Agent | Gov-Agent runtime | `RT-ROUTE-01`, `E2E-PPID-01` | `gov_local,hosted,adapter,e2e` | not_run |
| AC-02 | PPID Agent memilih skill yang tepat | Gov-Agent runtime | `RT-SKILL-01`, `E2E-PPID-01` | `gov_local,hosted,e2e` | not_run |
| AC-03 | Jawaban prosedural menggunakan RAG PPID | Gov-Agent retrieval | `RT-RAG-01`, `E2E-PPID-02` | `gov_local,hosted,worker,e2e` | not_run |
| AC-04 | Jawaban prosedural menampilkan sumber | Gov-Agent projection | `RT-CITATION-01`, `UI-CITATION-01`, `E2E-PPID-02` | `gov_local,hosted,worker,e2e` | not_run |
| AC-05 | Runtime tidak membuat klaim tanpa evidence | Gov-Agent runtime | `RT-RAG-02`, `E2E-NO-EVIDENCE-01` | `gov_local,hosted,worker,e2e` | not_run |
| AC-06 | Knowledge instansi lain tidak bocor | Gov-Agent retrieval | `SEC-RAG-01` | `gov_local,hosted` | not_run |
| AC-07 | Data dikumpulkan dan divalidasi bertahap | Gov-Agent runtime/UI | `RT-FIELD-01`, `UI-FIELD-01` | `gov_local,e2e` | not_run |
| AC-08 | Review dan konfirmasi mendahului pengajuan | Gov-Agent runtime/UI | `RT-CONFIRM-01`, `UI-CONFIRM-01` | `gov_local,e2e` | not_run |
| AC-09 | Permohonan dibuat melalui MCP sistem PPID nyata | PPID adapter | `MCP-CREATE-01`, `INT-CREATE-01` | `ppid_local,adapter,e2e` | not_run |
| AC-10 | Nomor permohonan berasal dari respons PPID | Cross-repository | `INT-TICKET-01`, `E2E-PPID-02` | `ppid_local,adapter,e2e` | not_run |
| AC-11 | Status terbaru diambil melalui MCP | Cross-repository | `MCP-STATUS-01`, `INT-STATUS-01`, `E2E-PPID-01` | `ppid_local,adapter,e2e` | not_run |
| AC-12 | Kegagalan tidak diproyeksikan sebagai sukses | Gov-Agent runtime | `RT-FAILURE-01`, `MCP-FAILURE-01` | `gov_local,adapter,e2e` | not_run |
| AC-13 | Konteks agent lain hanya dibuka setelah consent | Gov-Agent runtime | `RT-CONSENT-01`, `DB-HANDOFF-01` | `gov_local,hosted,e2e` | not_run |
| AC-14 | Admin PPID tidak dapat mengubah tenant lain | Gov-Agent access control | `SEC-TENANT-01` | `gov_local,hosted,advisors` | not_run |
| AC-15 | Test, publish, rollback, dan reindex terbukti | Gov-Agent control plane | `MGMT-LIFECYCLE-01`, `ACC-GATE-01` | `gov_local,hosted,ollama,worker,e2e,advisors` | not_run |
| AC-16 | Keputusan administratif tetap milik petugas | PPID officer boundary | `MCP-CAPABILITY-01`, `PPID-OFFICER-01` | `ppid_local,adapter,e2e` | not_run |
```

Prefix or rename the corresponding test cases from Plan 01–04 with these exact IDs. `traceability.test.ts` validates the exact AC-01..AC-16 sequence, the complete ID set above, nonempty owner/test IDs, known gate names, status in `passed|failed|not_run`, and the evidence rule. Remove the old `existing|planned` statuses and the rule that `passed` means only referenced file paths exist.

- [ ] **Step 4: Commit the harness and initial not-run matrix**

```bash
git add scripts/verify-mvp.mjs tests/acceptance/evidence-contract.test.ts tests/acceptance/traceability.test.ts docs/quality/gov-agent-mvp-acceptance.md vitest.config.ts vitest.acceptance.config.ts package.json package-lock.json
git commit -m "test: add auditable MVP acceptance harness"
git status --short
```

Expected: the implementation worktree is clean. Run evidence only from this committed SHA; do not include `gov-agent-mvp-run.json` in this commit.

- [ ] **Step 5: Run complete acceptance once on one pair of SHAs**

```bash
MVP_ACCEPTANCE_CONFIRMED=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
RUN_OLLAMA_CONTRACT=true \
RUN_KNOWLEDGE_WORKER_CONTRACT=true \
RUN_PLATFORM_E2E=true \
RUN_PLATFORM_E2E_CLEANUP=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
PPID_REPO_PATH=/home/faishal/ppid \
npm run verify:mvp
```

Expected: the harness's own `test:acceptance` gate passes, no test is skipped, evidence contains two 40-character SHAs, and every AC is `passed`. If any external gate cannot run, leave its AC rows `not_run` and do not create final passing evidence.

- [ ] **Step 6: Commit generated evidence only**

```bash
git add docs/quality/gov-agent-mvp-acceptance.md docs/quality/gov-agent-mvp-run.json
git commit -m "test: record auditable Gov-Agent MVP acceptance"
```

### Task 6: Final fresh-checkout verification

**Files:**
- Modify only if verification exposes a defect: the exact owning file and its direct test; do not bundle cleanup refactors.

**Interfaces:**
- Consumes: committed SHAs/evidence from Task 5.
- Produces: reproducible release candidate or an explicit failed/not-run gate; never a partial success claim.

- [ ] **Step 1: Verify both worktrees are understood**

```bash
git -C /home/faishal/gemastik status --short
git -C /home/faishal/ppid status --short
git -C /home/faishal/gemastik rev-parse HEAD
git -C /home/faishal/ppid rev-parse HEAD
```

Preserve unrelated user changes. `govAgentImplementationSha` must equal the parent of the commit that last changed the final evidence file; `ppidSha` must equal the checked-out PPID commit. Later code changes require a new harness run and a new evidence commit.

- [ ] **Step 2: Re-run no-skip harness from clean processes**

```bash
MVP_ACCEPTANCE_CONFIRMED=true \
MVP_VERIFY_EXISTING_EVIDENCE=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
RUN_OLLAMA_CONTRACT=true \
RUN_KNOWLEDGE_WORKER_CONTRACT=true \
RUN_PLATFORM_E2E=true \
RUN_PLATFORM_E2E_CLEANUP=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
PPID_REPO_PATH=/home/faishal/ppid \
npm run verify:mvp
npm run test:acceptance
```

- [ ] **Step 3: Inspect artifacts for forbidden values**

```bash
rg -n "3173010101010001|PRIVATE-MARKER|Bearer contract-secret|SYSTEM-PROMPT|TRANSCRIPT" \
  docs/quality test-results playwright-report .data/runtime 2>/dev/null
```

Expected: no match. Delete only generated test artifacts that are explicitly safe to remove; do not delete user files or broad directories.

- [ ] **Step 4: Record final result**

If all commands pass, record the already committed evidence commit as the release candidate; do not rewrite timestamps or SHA. If a required external gate is unavailable or fails, preserve the historical evidence, report the failing command ID for the current verification, and stop without claiming current MVP completion.
