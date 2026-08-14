# Dukcapil and DPMPTSP Agentic Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Dukcapil and DPMPTSP complete real browser submissions through live Skills and MCP tools while preserving model-driven, agentic behavior.

**Architecture:** Correct the institution-to-API authentication contract, carry explicit service capability bindings from MCP discovery into persisted Skill runtime metadata, and compile the prompt from those bindings. Keep field interpretation and tool choice with the model; make only capability validation, schema transport, attachment policy, idempotency, and consent deterministic.

**Tech Stack:** TypeScript, Zod, Vitest, Supabase SQL migrations, MCP SDK, Next.js Gov-Agent runtime, Docker Compose, `playwright-cli`, Playwright browser fixtures.

## Global Constraints

- Do not add user-text intent routing, fixed service answers, literal alias maps, deterministic response branches, or institution-specific platform business validation.
- Business validation remains in the institution MCP/API; the platform only transports the discovered schema and enforces its existing safety gate and document policy.
- A ticket or status is reported only from an actual successful institution tool response.
- Every changed behavior gets a failing regression test before its implementation.
- Browser verification must use the live aggregate Docker stack at `http://localhost:3000` so the origin binding is valid.

---

## File Map

- `systems/dukcapil/mcp-server/src/institution/client.ts` and `systems/dpmptsp/mcp-server/src/institution/client.ts`: upstream integration headers.
- `systems/dukcapil/mcp-server/tests/client.test.ts` and `systems/dpmptsp/mcp-server/tests/client.test.ts`: fetch-level auth regressions.
- `systems/dukcapil/mcp-server/src/institution/server.ts` and `systems/dpmptsp/mcp-server/src/institution/server.ts`: explicit service capability metadata.
- `systems/platform/web/lib/mcp/gateway.ts`: preserve and sanitize capability metadata during discovery.
- `systems/platform/web/lib/agents/types.ts`, `systems/platform/web/lib/agents/schema.ts`, and `systems/platform/web/lib/agents/service.ts`: structured Skill runtime metadata.
- `systems/platform/web/lib/gov-agent/live-agent.ts`: load Skill metadata and expose tool capability metadata.
- `systems/platform/web/lib/gov-agent/operation-skill-resolver.ts`: explicit binding resolver.
- `systems/platform/web/lib/gov-agent/agent-instructions.ts`: per-Skill tool/document prompt contract.
- `systems/platform/web/lib/gov-agent/skill-tools.ts`: nested operation transport schema.
- `systems/platform/web/lib/gov-agent/mutation-dispatch.ts` and `systems/platform/web/lib/gov-agent/gatekeeper.ts`: schema-driven prepared-document injection and payload-aware review/gate behavior.
- `systems/platform/web/scripts/bootstrap-institution-mvp.ts` and `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`: persist explicit bindings for seeded Skills.
- `systems/platform/web/supabase/migrations/20260814130000_skill_runtime_capabilities.sql`: add the nullable structured metadata column without disturbing existing Skill package rows.
- `systems/platform/web/lib/supabase/database.types.ts`: reflect the migration for typed Supabase access.
- `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`, `gov-agent-gatekeeper.test.ts`, `gov-agent-mutation-dispatch.test.ts`, `gov-agent-skill-tools.test.ts`, `live-agent.test.ts`, and a new `gov-agent-operation-skill-resolver.test.ts`: focused runtime regressions.
- `systems/platform/web/tests/e2e/institution-agent-journeys.spec.ts`: durable browser acceptance for one synthetic service in each institution.
- `systems/platform/web/tests/fixtures/institution-document-fixtures.ts`: valid synthetic PDF fixture files/data for browser upload.

### Task 1: Lock the upstream authentication contract

**Files:**
- Modify: `systems/dukcapil/mcp-server/src/institution/client.ts:12`
- Modify: `systems/dpmptsp/mcp-server/src/institution/client.ts:7`
- Create: `systems/dukcapil/mcp-server/tests/client.test.ts`
- Create: `systems/dpmptsp/mcp-server/tests/client.test.ts`

**Interfaces:**
- Consumes: `InstitutionApiClient` public methods and the existing `InstitutionClient` contract.
- Produces: every request carries `X-Integration-Token: <configured token>` and does not use `Authorization` for the institution API.

- [ ] **Step 1: Write the failing fetch tests.**

In each new test file, stub `globalThis.fetch` with a `vi.fn` returning `new Response(JSON.stringify({ status: "ok" }), { status: 200, headers: { "content-type": "application/json" } })`, call `new InstitutionApiClient({ baseUrl: "http://institution.test", token: "token-value" }).ready(new AbortController().signal)`, and assert:

```ts
const [, request] = vi.mocked(fetch).mock.calls[0];
const headers = new Headers((request as RequestInit).headers);
expect(headers.get("X-Integration-Token")).toBe("token-value");
expect(headers.get("Authorization")).toBeNull();
```

Add one POST assertion that `Idempotency-Key` remains present for `submit` so the fix does not remove mutation safety metadata.

- [ ] **Step 2: Run the tests and verify they fail.**

Run:

```bash
npm run test --workspace @gemastik/dukcapil-mcp-server -- tests/client.test.ts
npm run test --workspace @gemastik/dpmptsp-mcp-server -- tests/client.test.ts
```

Expected: both fail because the current request has no `X-Integration-Token` header and has `Authorization` instead.

- [ ] **Step 3: Implement the minimal header change.**

Change only each client’s private header builder from `Authorization: Bearer ...` to `X-Integration-Token: this.#token`; keep `Content-Type`, `Accept`, optional idempotency, timeout, and error mapping unchanged.

- [ ] **Step 4: Run the focused tests and package typechecks.**

Run:

```bash
npm run test --workspace @gemastik/dukcapil-mcp-server -- tests/client.test.ts tests/server.test.ts
npm run test --workspace @gemastik/dpmptsp-mcp-server -- tests/client.test.ts tests/server.test.ts
npm run typecheck --workspace @gemastik/dukcapil-mcp-server
npm run typecheck --workspace @gemastik/dpmptsp-mcp-server
```

Expected: all selected tests pass and both typechecks exit 0.

- [ ] **Step 5: Commit the contract fix.**

```bash
git add systems/dukcapil/mcp-server systems/dpmptsp/mcp-server
git commit -m "fix: use institution integration token header"
```

### Task 2: Add explicit capability metadata to live Skills and MCP tools

**Files:**
- Modify: `systems/dukcapil/mcp-server/src/institution/server.ts`
- Modify: `systems/dpmptsp/mcp-server/src/institution/server.ts`
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/agents/types.ts`
- Modify: `systems/platform/web/lib/agents/schema.ts`
- Modify: `systems/platform/web/lib/agents/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Modify: `systems/platform/web/scripts/bootstrap-institution-mvp.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Create: `systems/platform/web/supabase/migrations/20260814130000_skill_runtime_capabilities.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Create: `systems/platform/web/tests/unit/gov-agent-operation-skill-resolver.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-gateway.test.ts`
- Modify: `systems/platform/web/tests/unit/live-agent.test.ts`

**Interfaces:**
- Consumes: discovered MCP `_meta`, bootstrap service definitions, and current published Skill rows.
- Produces: `SkillDraft.runtimeMetadata` and `LiveGovAgent.skills[].runtimeMetadata` with `serviceCode`, `requirementsTool`, `validationTool`, `submissionTool`, and `statusTool`; `LiveGovAgent.tools[]` exposes sanitized `serviceCode` and `operationRole` where supplied.

- [ ] **Step 1: Write failing metadata and resolver tests.**

Test that a discovered service tool retains:

```ts
expect(discovered.capabilityMetadata).toMatchObject({
  serviceCode: "birth_certificate",
  operationRole: "validation",
});
```

Test that a Skill with `runtimeMetadata.validationTool === "dukcapil.validate_birth_certificate"` resolves for both the local discovered name and its qualified runtime name, while a Skill with matching field names but no binding returns `null`.

Test that a nested `{ payload, documents }` schema without binding does not resolve by overlap. This is the regression that prevents the old false association.

- [ ] **Step 2: Run the new tests and verify they fail.**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-operation-skill-resolver.test.ts tests/unit/mcp-gateway.test.ts tests/unit/live-agent.test.ts
```

Expected: metadata is absent and the resolver either returns `null` or incorrectly uses schema overlap.

- [ ] **Step 3: Add the structured Skill metadata contract.**

Define one shared type with optional fields for ordinary Skills:

```ts
export type SkillRuntimeMetadata = {
  serviceCode?: string;
  requirementsTool?: string;
  validationTool?: string;
  submissionTool?: string;
  statusTool?: string;
};
```

Add `runtimeMetadata?: SkillRuntimeMetadata` to `SkillDraft`, normalized Skill snapshots, the draft Zod schema, editor load mapping, and the Supabase `skills` row type. The SQL migration must add `runtime_metadata jsonb not null default '{}'::jsonb` with an object check. Do not alter existing package files or delete existing rows.

- [ ] **Step 4: Publish capability metadata from institution MCP tools.**

For each service-specific validate/submit tool, add `_meta` keys:

```ts
{
  "gov.gemastik/serviceCode": service.code,
  "gov.gemastik/operationRole": "validation" // or "submission"
}
```

Preserve the existing validation-tool and document-policy metadata. Extend the generic discovery sanitizer to allow only bounded string values for these keys and expose them as `serviceCode` and `operationRole`; do not forward arbitrary `_meta` values.

- [ ] **Step 5: Load and persist the explicit binding.**

Select `runtime_metadata` in `loadLiveGovAgent`, validate its shape at the trust boundary, and attach it to the corresponding Skill. In both bootstrap scripts construct bindings from the already-discovered canonical tool catalog, then update the published Skill row’s `runtime_metadata` after package publication. The postcondition must assert every seeded service Skill has a complete binding and each bound operation points to an available tool on the same connection.

- [ ] **Step 6: Replace heuristic Skill resolution.**

Rewrite `resolveSkillForOperation(live, operation)` to compare the operation against the explicit runtime metadata fields after normalizing the local tool name and qualified runtime name. Remove root-schema overlap as a resolver input. Keep the return value `null` for unbound operations so the gate and submit wrapper fail closed.

- [ ] **Step 7: Run focused tests, database typecheck, and commit.**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-operation-skill-resolver.test.ts tests/unit/mcp-gateway.test.ts tests/unit/live-agent.test.ts tests/integration/multi-institution-agent.test.ts
npm run typecheck --workspace @gemastik/platform-web
git diff --check
```

Expected: explicit bindings resolve, unbound nested schemas do not, and the platform typecheck exits 0.

```bash
git add systems/platform/web
git commit -m "feat: bind institution skills to discovered capabilities"
```

### Task 3: Compile an isolated, live-backed Skill prompt

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts` only if a tool description needs the bound operation name.
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts` if factory assertions change.

**Interfaces:**
- Consumes: explicit Skill runtime metadata, live document policies, and live tool descriptions.
- Produces: a prompt that tells the model which exact tools serve each Skill and requires live requirements before citizen-facing requirements.

- [ ] **Step 1: Add failing prompt assertions.**

Build a live fixture containing both an Akta Kelahiran Skill and a Rekomendasi Penelitian Skill, each with distinct fields and document policies. Assert the compiled prompt contains each Skill’s exact requirements/validator/submit/status tool names and exact document field keys. Assert it contains the rules “call requirements before presenting requirements” and “do not use requirements from another Skill”. Assert an unbound Skill does not receive a guessed operation.

- [ ] **Step 2: Run the prompt tests and verify they fail.**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts
```

Expected: current prompt has fields but lacks bound operation/document sections, and the cross-Skill guard is absent.

- [ ] **Step 3: Implement the prompt change.**

For every Skill with complete metadata, render a compact “Capability layanan ini” block using the exact operation identifiers and the matching submit tool’s live document policy. Require the agent to call the bound requirements tool first and to use only that result when presenting requirements. Keep the generic language natural-language/agentic and leave normal workflow `toolChoice` as `auto`.

- [ ] **Step 4: Run prompt, factory, and existing PPID regressions.**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/integration/live-agent-runtime.test.ts
```

Expected: all pass without introducing a forced workflow tool choice.

- [ ] **Step 5: Commit the prompt change.**

```bash
git add systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts
git commit -m "fix: scope gov-agent prompts to live capabilities"
```

### Task 4: Make nested payloads and prepared documents transport generically

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/skill-tools.ts`
- Modify: `systems/platform/web/lib/gov-agent/mutation-dispatch.ts`
- Modify: `systems/platform/web/lib/gov-agent/gatekeeper.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-skill-tools.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts`

**Interfaces:**
- Consumes: explicit operation binding, root MCP JSON schema, prepared attachment records, and the existing GateState.
- Produces: submit wrapper arguments shaped as the discovered schema; prepared attachments are inserted into either direct document properties or a generic `documents` envelope without institution branches.

- [ ] **Step 1: Write failing nested-schema tests.**

Assert `buildSubmitTools` emits a submit tool for an explicitly bound institution mutation whose schema properties are `payload`, `documents`, and `idempotency_key`. Assert the generated Zod parameters accept `{ payload: { applicant_name: "Budi" } }` and do not expose `idempotency_key` as a model-controlled parameter.

Add a dispatch test with a root document-array schema and one locked prepared PDF; assert the MCP input contains:

```ts
documents: [{
  field_key: "proposal",
  filename: "proposal.pdf",
  mime_type: "application/pdf",
  size_bytes: 3,
}]
```

Add a gate review test asserting `payload.applicant_name` is displayed as the Skill’s `Nama pemohon` field rather than `[object Object]` under `payload`.

- [ ] **Step 2: Run these tests and verify they fail.**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-skill-tools.test.ts tests/unit/gov-agent-mutation-dispatch.test.ts tests/unit/gov-agent-gatekeeper.test.ts
```

Expected: the current resolver drops the submit tool, attachment injection targets nonexistent root field names, and review summary displays transport keys.

- [ ] **Step 3: Implement schema-driven transport.**

Keep `payload` as a record transport type because the institution validator owns its business schema. Skip platform-managed idempotency. In dispatch, inspect the root `documents.items.properties`; when it contains the institution document metadata keys, append metadata entries for locked attachments. Otherwise retain the existing direct field encoder. Never branch on `dukcapil`, `dpmptsp`, or a service code.

In review summary, unwrap a record-valued `payload`, omit transport-only `documents` and idempotency keys, and use the resolved Skill fields for labels/order.

- [ ] **Step 4: Run focused tests plus the complete Gov-Agent unit set.**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-skill-tools.test.ts tests/unit/gov-agent-mutation-dispatch.test.ts tests/unit/gov-agent-gatekeeper.test.ts tests/unit/gov-agent-turn-runner.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: all pass and the typecheck exits 0.

- [ ] **Step 5: Commit the transport change.**

```bash
git add systems/platform/web/lib/gov-agent/skill-tools.ts systems/platform/web/lib/gov-agent/mutation-dispatch.ts systems/platform/web/lib/gov-agent/gatekeeper.ts systems/platform/web/tests/unit/gov-agent-skill-tools.test.ts systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts
git commit -m "fix: transport nested institution submissions"
```

### Task 5: Add and execute live browser acceptance

**Files:**
- Create: `systems/platform/web/tests/fixtures/institution-document-fixtures.ts`
- Create: `systems/platform/web/tests/e2e/institution-agent-journeys.spec.ts`
- Modify: `systems/platform/web/tests/integration/multi-institution-agent.test.ts`

**Interfaces:**
- Consumes: running aggregate Docker services, the public Gov-Agent UI, the two seeded institution connections, and valid PDF fixtures.
- Produces: browser evidence for requirements, validation, consent, submission, ticket, and status for both institutions.

- [ ] **Step 1: Add a valid synthetic PDF fixture and acceptance assertions.**

Use a minimal valid PDF byte sequence already accepted by the attachment inspector. The test must upload only synthetic documents, send natural-language data, and assert no hard-coded assistant reply. Observe network requests for the bound validate and submit operations, and assert the final conversation contains a ticket matching the institution API prefix and a status value returned by the status tool.

- [ ] **Step 2: Run the new browser test before fixing any test-only issue.**

```bash
npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/institution-agent-journeys.spec.ts
```

Expected before the runtime/bootstrap changes are deployed: the test fails at the existing 401 or missing capability boundary. The failure must be recorded in the test output, not hidden with route mocks.

- [ ] **Step 3: Rebuild and reseed the live stack.**

Run from the repository root:

```bash
docker compose up -d --build dukcapil-api dukcapil-mcp-server dpmptsp-api dpmptsp-mcp-server platform-web
npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- dukcapil systems/dukcapil/README.md
npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- dpmptsp systems/dpmptsp/README.md
```

Use the repository’s configured service environment and verify both API logs no longer contain 401 responses for MCP validation calls. If the current bootstrap source paths differ, use the existing institution service brief files discovered by `rg --files systems | rg 'dukcapil|dpmptsp'`; do not inject fixture database rows or mock tool responses.

- [ ] **Step 4: Execute the interactive journeys with `playwright-cli`.**

Use `http://localhost:3000`, not `127.0.0.1`, and run each journey in a fresh session. For each institution:

1. open Gov-Agent;
2. request the named service in natural Indonesian;
3. assert the response names only that service’s live documents and required fields;
4. send synthetic citizen data;
5. upload the required valid PDFs through the UI;
6. let the model invoke validation and attachment preparation;
7. accept the one consent/review prompt;
8. assert a real ticket and then request status using the returned ticket/verification data;
9. inspect `console` and `requests` for errors and wrong-institution operations.

- [ ] **Step 5: Run durable test, focused suites, build, and final diff checks.**

```bash
npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/institution-agent-journeys.spec.ts
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-operation-skill-resolver.test.ts tests/unit/gov-agent-skill-tools.test.ts tests/unit/gov-agent-mutation-dispatch.test.ts tests/unit/gov-agent-gatekeeper.test.ts tests/integration/multi-institution-agent.test.ts tests/integration/live-agent-runtime.test.ts
npm run build --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
git diff --check
git status --short
```

Expected: browser acceptance exits 0 for both journeys, all selected tests pass, the production build and lint exit 0, and only intentional task files remain modified.

- [ ] **Step 6: Commit the browser acceptance coverage.**

```bash
git add systems/platform/web/tests/e2e/institution-agent-journeys.spec.ts systems/platform/web/tests/fixtures/institution-document-fixtures.ts systems/platform/web/tests/integration/multi-institution-agent.test.ts
git commit -m "test: verify institution agent journeys end to end"
```

## Completion Checklist

- [ ] Dukcapil client tests prove `X-Integration-Token` and no upstream bearer header.
- [ ] DPMPTSP client tests prove `X-Integration-Token` and no upstream bearer header.
- [ ] Live seeded Skills have explicit bindings and no schema-overlap resolution remains.
- [ ] Prompt sections include exact per-service operations and live document policies.
- [ ] Nested payload and document-array dispatch tests pass.
- [ ] Dukcapil browser journey reaches a real ticket and status.
- [ ] DPMPTSP browser journey reaches a real ticket and status.
- [ ] No browser console errors or wrong-institution tool calls are observed.
- [ ] Full fresh verification commands pass before reporting completion.
