# Agentic MCP-Owned Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove deterministic conversation patches from the information-request flow, make MCP the runtime business-schema authority, and verify an agentic PPID submission through a real ticket.

**Architecture:** The live prompt and institutional skill describe canonical field semantics, document formats, and an MCP validation/retry loop. The runtime submit wrapper preserves only tool ownership, effect, idempotency, attachment, consent, review, and confirmation safeguards; it forwards business arguments unchanged to MCP. MCP validation errors are bounded and returned to the running agent as recoverable feedback, while uncertain mutations still hand off.

**Tech Stack:** TypeScript, Next.js platform web, OpenAI Agents SDK, Zod (tool transport schemas), MCP SDK, Vitest, Playwright, PPID MCP server.

## Global Constraints

- No natural-language alias dictionary, field normalizer, numbered-list parser, or semantic attachment inference may remain in the request flow.
- MCP owns required fields, enums, formats, patterns, length bounds, and other business-schema validation at runtime.
- Platform safety gates for consent, review, confirmation, attachments, ownership, effect classification, and idempotency remain deterministic.
- The first application response must state required/optional documents and familiar formats from live document policy.
- MCP validation failures are recoverable; transport failures after mutation dispatch are unknown and must not be retried automatically.
- Tests must exercise behavior and must be observed failing before implementation changes.

---

## Task 1: Remove deterministic conversation interpretation paths

**Files:**
- Delete: `systems/platform/web/lib/gov-agent/ordered-field-extraction.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`
- Delete: `systems/platform/web/tests/unit/gov-agent-ordered-field-extraction.test.ts`

**Interfaces:**
- `shouldForceKnowledgeSearch(text: string): boolean` remains the routing boundary and no longer imports a numbered-input detector.
- `runGovAgentTurn(...)` always sends citizen messages through the Agents SDK model path; it no longer calls `extractOrderedMutationArguments`, `inferOrderedMutationArguments`, `inferAttachmentAssignments`, or `applyDeterministicMutationGate`.

- [ ] **Step 1: Write the failing tests**

Add a turn-runner regression test whose scripted model receives a numbered citizen message and emits a tool call; assert the scripted model was invoked and the gate prompt comes from the SDK tool interruption. Add an agent-factory test asserting a numbered message is classified by ordinary request routing rather than a special parser branch. Remove tests whose only contract is the deleted extractor.

```ts
it("routes numbered citizen data through the agent model", async () => {
  const result = await runTurn({
    turn: { type: "message", text: "1. Budi 2. data", attachmentIds: [] },
    script: [{ kind: "text", text: "Saya akan memproses data yang Anda berikan." }],
  });
  expect(result.publicState).toBe("active");
  expect(result.messages.some((message) => message.content.includes("Saya akan memproses"))).toBe(true);
  expect(result.events.some((event) => event.type === "prompt")).toBe(true);
});
```

- [ ] **Step 2: Run the focused tests and verify they fail for the old deterministic branch**

Run:

```bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-ordered-field-extraction.test.ts
```

Expected: the new model-path assertion fails because the current turn runner intercepts numbered input before invoking the model, and the deleted-extractor test is removed from the invocation after the test edit.

- [ ] **Step 3: Delete the bypass and restore ordinary model flow**

Remove the ordered-extraction import and helper, the attachment-assignment helper used only by that bypass, `applyDeterministicMutationGate`, and the `deterministicHandled` branch. Keep normal attachment manifest/model routing intact. Remove the ordered-input special case from `shouldForceKnowledgeSearch`.

- [ ] **Step 4: Run focused tests and verify green**

Run the command from Step 2 without the deleted test file. Expected: all focused tests pass and the model request count proves numbered input no longer bypasses the agent.

- [ ] **Step 5: Commit the isolated removal**

```bash
git add systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/lib/gov-agent/ordered-field-extraction.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts systems/platform/web/tests/unit/gov-agent-ordered-field-extraction.test.ts
git commit -m "refactor(agent): remove deterministic conversation bypass"
```

## Task 2: Make the gate and submit wrapper business-schema agnostic

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/gatekeeper.ts`
- Modify: `systems/platform/web/lib/gov-agent/skill-tools.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-skill-tools.test.ts`

**Interfaces:**
- `handleMutationInterruption(...)` keeps its return type and attachment/safety behavior but stores raw `args` unchanged.
- `compileSubmitParameters(...)` returns a model-facing object schema with property names and transport-level JSON types only; it does not encode enum, required, email, pattern, min/max, or numeric business constraints.
- `SubmitTool.execute(args)` forwards exactly the received business fields to `dispatch` after `assertExecutionAuthorized`.

- [ ] **Step 1: Write failing tests for raw forwarding and MCP-owned validation**

Replace normalization assertions with behavior assertions:

```ts
it("keeps a natural value unchanged until MCP receives it", () => {
  const result = handleMutationInterruption({
    gate: interruptionGate(), live: liveWithoutDocs(), operation: "ppid_submit_request",
    args: { cara_memperoleh: "baca", email: "email" }, linkedDocumentFieldKeys: [],
  });
  expect(result.gate.pendingArguments).toEqual({ cara_memperoleh: "baca", email: "email" });
  expect(result.decision.kind).toBe("prompt");
});

it("does not enforce MCP enum or email constraints in the submit schema", () => {
  const base = live();
  const schema = compileSubmitParameters(base, base.tools[0]!);
  expect(schema.safeParse({ cara_memperoleh: "baca", email: "email" }).success).toBe(true);
});
```

Add an execute test with a dispatch spy and assert the exact raw object, including `baca`, is passed unchanged.

- [ ] **Step 2: Run the focused tests and verify they fail**

```bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/gov-agent-gatekeeper.test.ts tests/unit/gov-agent-skill-tools.test.ts
```

Expected: current normalization changes `baca` or rejects it, and the current Zod schema rejects invalid email/enum values.

- [ ] **Step 3: Remove business validation and normalization**

Delete `EMAIL_PATTERN`, `SELECT_ALIASES`, `normalizedChoice`, `selectValueVariants`, `normalizeSelectValue`, `normalizeFieldValues`, and `validateFieldValues`. In `handleMutationInterruption`, check only that the matching operation exists, required attachment policy is satisfied, and the raw argument object can be reviewed; set `pendingArguments = args`.

In `skill-tools.ts`, compile each exposed property with its primitive JSON transport type without business refinements; make business properties optional so missing/invalid values reach the MCP validator. Continue excluding platform-managed idempotency and document fields. Remove the normalization call from `execute`.

- [ ] **Step 4: Add argument-change safety invalidation and verify green**

Before accepting a new argument object for an already-consented gate, compare stable key/value content against `gate.pendingArguments`. If the reviewed arguments differ, clear `reviewAcknowledged`, `confirmationAccepted`, `pendingPrompt`, and `confirmationId`, increment `reviewVersion`, and retain `consentRecorded`. Test that a corrected MCP retry requires a fresh review and confirmation.

Run the focused tests again. Expected: all pass, including raw forwarding and changed-argument safety.

- [ ] **Step 5: Commit the isolated gate/schema change**

```bash
git add systems/platform/web/lib/gov-agent/gatekeeper.ts systems/platform/web/lib/gov-agent/skill-tools.ts systems/platform/web/tests/unit/gov-agent-gatekeeper.test.ts systems/platform/web/tests/unit/gov-agent-skill-tools.test.ts
git commit -m "refactor(agent): delegate business validation to MCP"
```

## Task 3: Propagate recoverable MCP validation feedback

**Files:**
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/mutation-dispatch.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts` if a public retry event code is needed
- Test: `systems/platform/web/tests/unit/mcp-service.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- `McpCallResult` carries a bounded `validationFeedback` string only for MCP `InvalidParams`/structured input-validation rejection.
- `MutationDispatchResult.outcome` becomes `"submitted" | "validation_failed" | "handoff"`; validation failures include a safe agent-facing message.
- `RunControl.mutationOutcome` tracks `"submitted" | "validation_failed" | "handoff" | null`; validation failure does not terminally hand off.

- [ ] **Step 1: Write failing tests for MCP feedback classification**

Add a gateway fixture for an `McpError` with `ErrorCode.InvalidParams` and assert the bounded feedback is retained, while a generic transport exception remains `unknown` for mutations. Add mutation-dispatch tests for a structured `{ success: false, error: { code: "VALIDATION_ERROR", message: "..." } }` result and assert `validation_failed` with the actionable message.

```ts
it("returns MCP input validation feedback as recoverable", async () => {
  mockedCall.mockResolvedValue({ status: "error", error: "Field cara_memperoleh must be one of: melihat_membaca, mendengarkan, salinan", retryable: false, validationFeedback: "Field cara_memperoleh must be one of: melihat_membaca, mendengarkan, salinan" });
  const repo = repoWithLocked([
    { attachmentId: "att-1", fieldKey: "ktp", lockedChecksum: "a".repeat(64), checksum: "a".repeat(64) },
  ]);
  const dispatch = createDispatchMutationFn(repo, {
    loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
  });
  const result = await dispatch({
    conversationId: "conv-1", live: live(), operation: "ppid_submit_request",
    arguments: { cara_memperoleh: "baca" }, confirmationId: "conf-1", reviewVersion: 1,
  });
  expect(result).toEqual(expect.objectContaining({ outcome: "validation_failed" }));
  expect(result.message).toContain("cara_memperoleh");
});
```

- [ ] **Step 2: Run tests and verify the old generic handoff fails the new expectations**

```bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/mcp-service.test.ts tests/unit/gov-agent-mutation-dispatch.test.ts tests/unit/gov-agent-turn-runner.test.ts
```

Expected: current gateway drops the validation detail and current dispatcher maps every non-success result to generic handoff.

- [ ] **Step 3: Preserve safe MCP validation feedback**

In `gateway.ts`, classify `McpError` with `ErrorCode.InvalidParams` and tool results with `isError`/structured validation envelopes. Bound messages to 500 characters, remove stack traces and credentials, and return `validationFeedback`. Keep generic failures redacted and preserve `unknown` for a mutation after dispatch when no validation classification exists.

In the runtime MCP service path, remove only the pre-dispatch business-schema rejection (`validateToolArguments`) for agent runtime calls; keep discovery schema compilation, admin/workspace authorization, effect checks, ownership, active-state, confirmation, and idempotency checks. The MCP server receives the raw arguments and remains the validator.

- [ ] **Step 4: Return validation errors to the model loop**

Update mutation dispatch to return `validation_failed` and the safe feedback. Ensure `buildSubmitTools` returns that message as the function-tool result. Remove any manual direct-dispatch path left from Task 1 so the Agents SDK can continue the run after a validation failure. The turn runner must not emit terminal handoff for `validation_failed`; it should allow the model to call the validator or submit tool again. Keep `handoff` behavior for unknown outcomes.

- [ ] **Step 5: Verify retry behavior and commit**

Use a scripted model sequence: first canonical-invalid submit, then corrected submit, then text. Assert two MCP dispatch attempts, first `validation_failed`, a renewed review/confirmation after argument change, and final `submitted` outcome.

```bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/mcp-service.test.ts tests/unit/gov-agent-mutation-dispatch.test.ts tests/unit/gov-agent-turn-runner.test.ts
git add systems/platform/web/lib/mcp/gateway.ts systems/platform/web/lib/mcp/service.ts systems/platform/web/lib/gov-agent/mutation-dispatch.ts systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/lib/gov-agent/contracts.ts systems/platform/web/tests/unit/mcp-service.test.ts systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
git commit -m "feat(agent): retry recoverable MCP validation feedback"
```

## Task 4: Make prompts and institutional skills reusable and format-aware

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`
- Test: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`

**Interfaces:**
- `compileGovAgentInstructions(live: LiveGovAgent): string` emits generic semantic-option, MCP-validation-loop, ambiguity, and document-format instructions.
- `buildPpidMvpBootstrap(...)` emits PPID skill references that call the validator before the gate and do not contain alias tables or parser instructions.

- [ ] **Step 1: Write failing prompt/skill behavior tests**

Use non-PPID field keys and labels in the live fixture. Assert the compiled prompt contains canonical option values, instructs semantic interpretation and ambiguity questions, says to use a validator and retry MCP feedback, and requires formats on the first application response. Assert it does not contain PPID-specific `baca` alias mapping. Assert bootstrap references name `ppid.validate_information_request` before `ppid.create_information_request` and contain no deterministic parser/alias text.

- [ ] **Step 2: Run prompt tests and verify the new expectations fail**

```bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/gov-agent-agent-instructions.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/unit/gov-agent-agent-factory.test.ts
```

- [ ] **Step 3: Implement generic prompt and skill guidance**

Replace PPID-specific natural-choice lines with field-agnostic instructions derived from `describeField`. Add instructions for validator-first flow, bounded MCP feedback, representation-only correction, ambiguity questions, and first-response document formats. Render MIME values in the prompt as policy facts while instructing the model to express them as familiar citizen-facing formats. Update PPID flow/data references to make the validator → attachment preparation → safety gate → mutation order explicit.

- [ ] **Step 4: Verify focused prompt/bootstrap tests and commit**

```bash
npm test --workspace @gemastik/platform-web -- --run tests/unit/gov-agent-agent-instructions.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/unit/gov-agent-agent-factory.test.ts
git add systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts
git commit -m "feat(agent): teach reusable MCP validation workflow"
```

## Task 5: Full verification and live PPID acceptance

**Files:**
- Modify only if a verification regression reveals an implementation defect: relevant files from Tasks 1–4.
- Test/fixture: existing platform and PPID integration fixtures; add no production quick patch.
- Evidence: `docs/superpowers/evidence/2026-08-10-agentic-mcp-owned-validation-verification.md`

**Interfaces:**
- The live conversation API and PPID MCP server remain the acceptance boundary.
- Evidence records commands, counts, observed first response, MCP arguments, and the returned ticket number without persisting personal document bytes.

- [ ] **Step 1: Run platform focused and full tests**

```bash
npm test --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm run test --workspace @gemastik/ppid-mcp-server
```

Expected: exit code 0 for each command; record exact test counts and any warnings.

- [ ] **Step 2: Start the local runtime and inspect health**

Use the repository's documented platform/PPID compose commands and health endpoints. Confirm the platform web app, PPID MCP server, database, and required model are healthy before submitting a request.

- [ ] **Step 3: Execute live end-to-end conversation**

Through the existing Playwright acceptance harness, start a new conversation with `aku ingin buat permohonan informasi`. Capture the first assistant message and verify it says KTP wajib, ToR opsional, KTP PDF/JPEG/PNG, and ToR PDF/DOCX in natural wording. Upload a valid KTP fixture and send the ten citizen values with `baca` as the acquisition phrase. Capture MCP validation calls and verify the agent, not Platform code, produces `melihat_membaca`. Complete consent, review, and confirmation, then capture the exact ticket number from `ppid.create_information_request`.

- [ ] **Step 4: Verify persisted status without exposing sensitive data**

Call the status tool with the returned ticket and the supplied NIK through the harness. Assert the status response references the same ticket and the stored request uses the canonical acquisition value. Do not print KTP bytes or repeat NIK in user-facing evidence.

- [ ] **Step 5: Write evidence and perform the requirement audit**

Create the evidence file with command exit codes, focused test results, live response excerpts limited to formats/status/ticket, MCP call sequence, and a checklist mapping every acceptance criterion in the design spec to evidence. Run:

```bash
rg -n "SELECT_ALIASES|selectValueVariants|normalizeSelectValue|normalizeFieldValues|ordered-field-extraction|inferOrderedMutationArguments|applyDeterministicMutationGate" systems/platform/web/lib systems/platform/web/tests
git diff --check
git status --short
```

Expected: no production request-flow references to removed deterministic constructs, no whitespace errors, and only the intended evidence/docs changes remaining.

- [ ] **Step 6: Commit evidence and final verified changes**

```bash
git add docs/superpowers/evidence/2026-08-10-agentic-mcp-owned-validation-verification.md
git commit -m "test(ppid): verify agentic MCP validation flow"
```
