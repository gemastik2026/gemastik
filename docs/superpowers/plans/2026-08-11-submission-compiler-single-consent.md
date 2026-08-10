# Submission Compiler Loop and Single-Consent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce MCP-first validation for every current submission flow and replace the three-response mutation gate with one review-time consent that dispatches immediately.

**Architecture:** The PPID MCP server exposes side-effect-free partial validators and revalidates every mutation inside its handler before calling the upstream API. The Platform discovers each mutation's validator, runs it against the exact submit arguments before showing a single `review_consent` prompt, stores an argument fingerprint, locks attachments after consent, and resumes the submit tool only when the validated snapshot is unchanged.

**Tech Stack:** TypeScript, Zod 4, MCP TypeScript SDK, OpenAI Agents SDK, FastAPI/Pydantic, SQLModel, Vitest, pytest, Streamable HTTP.

## Global Constraints

- MCP owns institutional requiredness, enum membership, formats, patterns, lengths, cross-record checks, and mutation preflight; Platform does not duplicate those business rules.
- Every MCP tool uses `server.registerTool`, an explicit Zod input schema, an explicit description, structured output where applicable, and behavior annotations.
- Validator tools are read-only, idempotent, side-effect-free, and return bounded actionable diagnostics; mutation tools must preflight before upstream writes.
- New submissions show one `review_consent` prompt containing the exact data and attachments; acceptance atomically records consent, review, and execution authorization.
- A changed argument object, changed attachment snapshot, or stale validation fingerprint requires a new consent; an unchanged valid payload is dispatched without another question.
- Invalid MCP validation never opens the consent gate and never calls the upstream mutation API.
- Unknown mutation outcomes are never retried automatically and continue to hand off/reconcile.
- Existing persisted legacy consent/review/confirmation descriptors remain parseable; new turns never create review or confirmation prompts.
- Tests must be written and observed failing before production implementation for each behavior slice.

---

### Task 1: Replace the three-step gate with one review-consent prompt

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/lib/gov-agent/gatekeeper.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/components/gov-agent/dialog.tsx`
- Test: `systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`
- Test: `systems/platform/web/tests/components/gov-agent-dialog.test.tsx`

**Interfaces:**
- Add a `review_consent` `PromptDescriptor` containing `consentId`, `operation`, `reviewVersion`, review `fields`, and optional attachment summaries.
- Keep legacy `consent`, `review`, and `confirmation` descriptor schemas for snapshot parsing.
- `handleMutationInterruption` returns a `review_consent` prompt for a validated, complete mutation and returns `approve-and-resume` whenever all approval flags already match the unchanged payload.
- `transitionGate` accepts a `consent` turn for `review_consent` and atomically sets `consentRecorded`, `reviewAcknowledged`, and `confirmationAccepted`.
- `assertExecutionAuthorized` still requires all three checklist flags and the exact pending argument snapshot.

- [ ] **Step 1: Write the failing gate tests**

Add tests that call `handleMutationInterruption` with a complete live mutation and assert the first decision is `prompt` with `prompt.kind === "review_consent"`, full field values, and attachments. Assert that accepting the consent turn returns `approve-and-resume` and all three checklist flags are true. Add a test that a second interruption with the same arguments returns `approve-and-resume` without any prompt.

```ts
const first = handleMutationInterruption({
  gate: initialGateState(),
  live: mutationLive(),
  operation: "ppid.create_information_request",
  args: { nama_lengkap: "Budi", email: "budi@example.test" },
  linkedDocumentFieldKeys: [],
});

expect(first.decision.kind).toBe("prompt");
expect(first.decision.kind === "prompt" && first.decision.prompt.kind).toBe("review_consent");

const accepted = transitionGate({
  gate: first.gate,
  live: mutationLive(),
  turn: { type: "consent", consentId: first.gate.consentId!, accepted: true },
});

expect(accepted.transition.kind).toBe("approve-and-resume");
expect(accepted.gate.checklist).toEqual({
  fieldsComplete: true,
  consentRecorded: true,
  reviewAcknowledged: true,
  confirmationAccepted: true,
});
```

Update the runner scenario from consent → review → confirmation → dispatch to model-generated submit → review_consent → dispatch, and assert exactly one user affirmative is consumed. Add a dialog test asserting the rendered text includes the values and only says to reply once to authorize sending.

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-gatekeeper.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/components/gov-agent-dialog.test.tsx --run
```

Expected: the new prompt-kind assertion fails because the current code creates `consent`, then `review`, then `confirmation`; the runner still expects three affirmative turns.

- [ ] **Step 3: Implement the single prompt and compatible transitions**

Extract the current `reviewPrompt` field/attachment construction into a helper used by `reviewConsentPrompt`. Generate a consent ID and set `pendingPrompt` to the new descriptor. In `handleMutationInterruption`, when the pending arguments are unchanged and all checklist flags are already true, approve immediately; otherwise create only the new prompt. When arguments change after a previous consent, clear `consentRecorded`, `reviewAcknowledged`, `confirmationAccepted`, `consentId`, `confirmationId`, `validationFingerprint`, and `pendingPrompt`, increment `reviewVersion`, and request a fresh review-consent prompt.

In `transitionGate`, translate affirmative free-chat replies for `review_consent` into the existing consent turn. On accepted consent, set all three flags and return `approve-and-resume`; on rejection, return the existing cancellation message. Keep legacy `review` and `confirmation` branches parseable, but do not create them from new code. Update public-state mapping so `review_consent` is `awaiting_consent`.

In the dialog, render `review_consent` exactly like a summary with a single consent sentence. Keep old render branches only for persisted legacy snapshots.

- [ ] **Step 4: Run focused tests and commit the gate slice**

Run the command from Step 2. Expected: all focused gate/dialog tests pass, including direct approval after the first accepted summary. Commit:

```bash
git add systems/platform/web/lib/gov-agent/contracts.ts systems/platform/web/lib/gov-agent/gatekeeper.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/components/gov-agent/dialog.tsx systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts systems/platform/web/tests/components/gov-agent-dialog.test.tsx
git commit -m "feat(agent): collapse submission gate to one consent"
```

---

### Task 2: Add MCP partial validators and mutation preflight for PPID flows

**Files:**
- Modify: `systems/ppid/api/app/services/objections.py`
- Modify: `systems/ppid/api/app/api/integration.py`
- Modify: `systems/ppid/api/contracts/ppid-integration-v1.json`
- Modify: `systems/ppid/api/tests/test_contract_manifest.py`
- Modify: `systems/ppid/api/tests/test_integration_api.py`
- Modify: `systems/ppid/mcp-server/src/ppid/client.ts`
- Modify: `systems/ppid/mcp-server/src/ppid/server.ts`
- Modify: `systems/ppid/mcp-server/src/ppid/contracts.ts`
- Modify: `contracts/ppid-mcp-v2.json`
- Modify: `systems/ppid/mcp-server/tests/ppid/client.test.ts`
- Modify: `systems/ppid/mcp-server/tests/ppid/server.test.ts`
- Modify: `systems/ppid/mcp-server/tests/contract-manifest.test.ts`
- Modify: `systems/ppid/mcp-server/tests/fixtures/reference-ppid/tools.ts`

**Interfaces:**
- `ValidateOutput` becomes `{ valid: boolean; missing_fields: string[]; issues: Array<{ field: string; code: string; message: string }> }` with bounded values.
- `PpidClient.validateObjection(input, signal)` calls `POST /integration/v1/objections/validate`.
- `ppid.validate_information_request` and `ppid.validate_objection` accept known partial draft keys with unknown values, return missing/invalid diagnostics without side effects, and call the API validator when the draft is complete.
- `ppid.create_information_request` calls the information validator before `createWithDocuments`; `ppid.create_objection` calls the objection validator before `createObjection`.
- Mutation tools publish `_meta["gov.gemastik/validationTool"]` pointing to their validator.

- [ ] **Step 1: Write failing API and MCP tests**

Add API tests for `POST /integration/v1/objections/validate`: a valid matching request returns `valid=true`, an unknown/mismatched parent returns a bounded issue without creating a row, and a duplicate objection returns invalid. Add a manifest test for the eighth operation.

Add MCP server tests that call the validators with one missing field and one malformed value. Assert the response is structured, bounded, and no upstream write occurs. Add mutation handler tests with a mocked validator returning invalid; assert `createWithDocuments`/`createObjection` is not called. Add metadata assertions for both mutation tools.

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```bash
pytest -q systems/ppid/api/tests/test_contract_manifest.py systems/ppid/api/tests/test_integration_api.py
npm run test --workspace @gemastik/ppid-mcp-server -- tests/ppid/client.test.ts tests/ppid/server.test.ts tests/contract-manifest.test.ts --run
```

Expected: the objection validation route/tool is absent, the new metadata is absent, and mutation handlers call the upstream client without a validation call.

- [ ] **Step 3: Implement the API validator**

Add `ObjectionService.validate(session, draft)` that checks the parent request exists, normalized name/email match the parent, and no objection already exists. Return the same validation result shape without writing. Add the authenticated, rate-limited `/objections/validate` route and register its request/response schema in `ppid-integration-v1.json`. Keep the existing create route unchanged except for sharing the same validation logic where practical.

- [ ] **Step 4: Implement MCP validator schemas and handlers**

Create strict known-key partial transport schemas for both validators with `z.unknown().optional()` values. Parse them with the full Zod business schema after checking completeness. Return `missing_fields` for incomplete drafts and `issues` for malformed fields; never throw raw Zod details. For complete information requests, call `client.validate`; for complete objections, call `client.validateObjection`. Register both validators with explicit descriptions, output schemas through the contract validator, and annotations `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }`.

Before each mutation client call, call its validator with the draft portion of the exact input. If the result is invalid, throw/return `PpidError("INVALID_INPUT", ...)` through the normal structured error path. Do not call the upstream create client after a failed preflight. Add validation-tool metadata to both mutation registrations.

- [ ] **Step 5: Update contracts, fixtures, and run tests**

Update the MCP contract tool list, validator input/output definitions, error/issue definitions, and integration contract operation count/definitions. Update reference fixtures and contract assertions. Run the commands from Step 2 plus:

```bash
npm run build --workspace @gemastik/ppid-mcp-server
npm run lint --workspace @gemastik/ppid-mcp-server
```

Commit the passing MCP/API slice:

```bash
git add systems/ppid/api systems/ppid/mcp-server contracts/ppid-mcp-v2.json
git commit -m "feat(ppid): enforce MCP validation before submissions"
```

---

### Task 3: Enforce validator-first submission in the Platform

**Files:**
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/lib/mcp/types.ts`
- Modify: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/lib/gov-agent/gatekeeper.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Test: `systems/platform/web/tests/unit/mcp-gateway.test.ts`
- Test: `systems/platform/web/tests/unit/mcp-service.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- `LiveGovAgent.tools[number].validationTool: string | null` is discovered from `gov.gemastik/validationTool` metadata.
- `TurnRunnerDeps.validateSubmission(input)` returns `{ status: "valid"; fingerprint: string }`, `{ status: "invalid"; message: string }`, or `{ status: "unavailable"; message: string }`.
- `GateState.validationFingerprint: string | null` persists the exact validated argument snapshot.
- `assertExecutionAuthorized` rejects if the current arguments do not match the stored validation fingerprint.
- `validateRuntimeMcpTool` calls the discovered read-only validator through the existing runtime MCP policy path and parses only bounded structured/tool feedback.

- [ ] **Step 1: Write failing platform tests**

Add a service test asserting runtime discovery preserves `validationTool`. Add a runner test with a scripted submit call and a validator dependency that returns invalid; assert no prompt event is emitted and the model receives `MCP_VALIDATION_ERROR`. Add a valid-validator test asserting the first prompt is `review_consent` and the dispatch is not reached until the consent answer. Add an authorization test that a missing/mismatched fingerprint throws `GATE_VALIDATION_REQUIRED`.

```ts
const validateSubmission = vi.fn().mockResolvedValue({
  status: "invalid",
  message: "Field email tidak valid",
});
const boundary = await runTurn({
  script: [{ kind: "tool_call", tool: "submit_ppid_create_information_request", arguments: draft }],
  depsOverrides: { validateSubmission },
});

expect(validateSubmission).toHaveBeenCalledWith({
  operation: "ppid.create_information_request",
  arguments: draft,
});
expect(boundary.events.some((event) => event.type === "prompt")).toBe(false);
```

Add gateway tests for structured validation results with `isError`, and service tests asserting unknown/unavailable validator results never become valid.

- [ ] **Step 2: Run focused tests and verify RED**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/mcp-gateway.test.ts tests/unit/mcp-service.test.ts tests/unit/gov-agent-gatekeeper.test.ts tests/unit/gov-agent-turn-runner.test.ts --run
```

Expected: the live tool has no validation metadata, the runner opens the gate without a deterministic preflight, and the gate has no fingerprint field.

- [ ] **Step 3: Preserve validator metadata during discovery**

In `discoverTools`, extract only a bounded string validator tool name from `_meta["gov.gemastik/validationTool"]` into safe capability metadata. Map it into `LiveGovAgent.tools`. If a mutation lacks a validator capability, the runtime preflight returns `unavailable` and the mutation is rejected before consent; do not silently fall back to an unvalidated write.

- [ ] **Step 4: Add runtime validator invocation and fingerprinting**

Implement `validateRuntimeMcpTool` using `callRuntimeMcpToolForServerParsing` with `mutation: false`, `confirmed: false`, and no idempotency key. Parse `structuredContent` or bounded JSON text. Treat `data.valid === true` as valid; turn `data.valid === false`, `validationFeedback`, and safe `isError` content into invalid diagnostics; treat transport/auth/unknown responses as unavailable. Compute a deterministic fingerprint from sorted JSON object keys and the exact argument values.

Add `validationFingerprint` to the gate schema and initial state. Set it only after the preflight returns valid. Clear it whenever arguments or attachments change. Require it in `assertExecutionAuthorized` and compare it with a fresh fingerprint of the dispatch arguments.

- [ ] **Step 5: Put preflight before the gate and preserve direct dispatch**

Make `validateSubmission` a required turn dependency and wire it in `GovAgentServiceImpl` by resolving the mutation tool's `validationTool`. In the interruption loop, call it before `handleMutationInterruption`. On invalid/unavailable, reject the SDK interruption with a bounded agent-facing message and continue the model loop; do not emit a consent prompt or dispatch. On valid, pass the fingerprint into the gate and then show `review_consent`.

After accepted consent, lock attachments, resume the SDK interruption, and let `createDispatchMutationFn` call the MCP mutation. The MCP handler performs its own preflight again. Reset the consent checklist if attachment locking fails. Update every test/evaluation dependency constructor with a valid no-op preflight for read-only cases and an explicit validator result for mutation cases.

- [ ] **Step 6: Run platform tests and commit**

Run the focused command from Step 2, then:

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
```

Commit:

```bash
git add systems/platform/web/lib/mcp systems/platform/web/lib/gov-agent systems/platform/web/tests/unit
git commit -m "feat(agent): enforce validator-first mutation approval"
```

---

### Task 4: Update agent instructions, bootstrap skill, and integration expectations

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Modify: `docs/operations/ppid-integration.md`
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`
- Modify: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-agents-sdk.test.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts`

**Interfaces:**
- Prompt text says validators run after every new field/draft change, invalid feedback loops back to the agent, and one validated summary consent immediately authorizes sending.
- Bootstrap data/tool references include both validator tools and remove “review and confirmation” language.
- Integration expectations assert no third affirmative response and that validation feedback is recoverable before consent.

- [ ] **Step 1: Write failing instruction and integration assertions**

Assert the compiled prompt contains “validasi MCP setiap perubahan draft”, “satu consent pada ringkasan”, and “langsung kirim setelah consent”. Assert it does not instruct the agent to request separate review and confirmation. Assert the bootstrap exposes the objection validator and orders validators before mutations. Update the scripted SDK scenario to send one consent and expect a submitted outcome.

- [ ] **Step 2: Run tests and verify RED**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/integration/gov-agent-agents-sdk.test.ts tests/integration/gov-agent-attachment-orchestration.test.ts --run
```

Expected: current instructions still contain three-stage gate wording and the bootstrap lacks an objection validator.

- [ ] **Step 3: Update copy and references**

Replace the three-stage gate wording with the compiler loop and one summary consent. State that the Platform opens the consent prompt only after MCP preflight and that the same payload is automatically dispatched after acceptance. Add the new validator to the PPID tool catalog and operations documentation.

- [ ] **Step 4: Run focused tests and commit**

Run the command from Step 2 and commit:

```bash
git add systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/scripts/bootstrap-ppid-mvp.ts docs/operations/ppid-integration.md systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts systems/platform/web/tests/integration/gov-agent-agents-sdk.test.ts systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts
git commit -m "docs(agent): teach MCP compiler loop and single consent"
```

---

### Task 5: Full verification and acceptance evidence

**Files:**
- Create: `docs/superpowers/evidence/2026-08-11-submission-compiler-single-consent-verification.md`
- Modify only if a test exposes an implementation defect in Tasks 1–4.

- [ ] **Step 1: Run complete automated verification**

```bash
npm run test --workspaces --if-present
npm run typecheck --workspaces --if-present
npm run lint --workspaces --if-present
pytest -q systems/ppid/api/tests
npm run build --workspace @gemastik/ppid-mcp-server
```

Record exit codes and test counts. A failure is fixed before proceeding; no success claim is made from a partial run.

- [ ] **Step 2: Run contract and repository checks**

```bash
npm run verify:layout
npm run verify:ppid-mcp-cutover
git diff --check
rg -n "confirmationPrompt|awaiting_confirmation|Balas.*konfirmasi|review.*dan.*konfirmasi" systems/platform/web/lib/gov-agent systems/platform/web/scripts/bootstrap-ppid-mvp.ts docs/operations/ppid-integration.md
```

The search may find legacy parser branches retained only for snapshot compatibility; confirm no new flow creates them and document any intentional compatibility references.

- [ ] **Step 3: Run the MCP server through its existing integration harness**

Use the repository's PPID MCP integration fixture to call the information validator, objection validator, and both mutation tools. Verify invalid drafts return structured diagnostics and the mock upstream create endpoint is not called until validation succeeds. Verify a successful mutation returns the real ticket/reference from the fixture.

- [ ] **Step 4: Run the Gov Agent acceptance flow**

Through the existing platform acceptance harness, start an information request, provide a corrected/incorrect field, verify MCP validation feedback arrives before any consent prompt, correct it, observe one summary consent, reply once, and verify the mutation tool runs automatically until a submitted/duplicate ticket is returned. Confirm no third “ya” prompt appears. Repeat the gate assertion for objection flow.

- [ ] **Step 5: Write evidence and final audit**

Record commands, counts, MCP call order, prompt kinds, consent count, final status, and ticket/reference without storing document bytes or exposing full NIK values. Confirm:

- no invalid payload reaches an upstream mutation;
- validator metadata exists for every current mutation;
- one accepted summary consent reaches dispatch;
- unchanged valid payloads do not ask again;
- changed payloads/attachments require fresh consent;
- unknown outcomes still hand off;
- MCP contracts and output schemas pass.

Commit evidence:

```bash
git add docs/superpowers/evidence/2026-08-11-submission-compiler-single-consent-verification.md
git commit -m "test(agent): verify submission compiler loop"
```
