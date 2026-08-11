# MCP Ticket Propagation to the AI Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ensure a successful PPID MCP mutation passes its authoritative ticket number through the AI agent and into the final citizen-facing assistant message.

**Architecture:** Keep the PPID MCP response as the source of truth. Extend the internal mutation result with the safely extracted ticket, store that result in the existing agent run control, and let the submit tool expose the result to the model. At finalization, use the MCP-derived message as a deterministic fallback whenever model prose omits the exact ticket or claims success for an unconfirmed handoff.

**Tech Stack:** TypeScript, Next.js, OpenAI Agents SDK, Zod, Vitest, PPID MCP structured envelopes.

## Global Constraints

- Do not change the PPID MCP output contract or upstream PPID API.
- Never generate or infer a ticket number in the platform or model; only use a bounded value extracted from MCP.
- A successful citizen-facing response must contain the exact MCP ticket number.
- A successful MCP envelope without a usable ticket must not become a known/submitted result.
- Preserve existing validation, single-consent, attachment-locking, idempotency, and unknown-mutation behavior.
- Preserve the AI-agent flow: MCP result → submit tool result → agent response → citizen.
- Do not store submitted arguments, NIK, document bytes, or other citizen PII in ticket propagation state.
- Follow red-green-refactor: write each regression test, run it and observe the expected failure, implement the smallest fix, then rerun focused tests.
- Use `apply_patch` for source and test edits and make focused commits after independently testable tasks.

---

## File map

- `systems/platform/web/lib/gov-agent/mutation-dispatch.ts`: Extract and validate the MCP ticket and return it as structured mutation state.
- `systems/platform/web/lib/gov-agent/agent-factory.ts`: Pass the complete safe mutation result from the submit tool into `RunControl` while returning the tool message to the model.
- `systems/platform/web/lib/gov-agent/turn-runner.ts`: Choose a final assistant message that cannot omit an authoritative submitted ticket or contradict a handoff result.
- `systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts`: Cover structured ticket extraction and missing-ticket handoff behavior.
- `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`: Cover model omission of the ticket and safe handoff finalization.
- `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`: Update `RunControl` fixtures and verify submit execution records the dispatch result.

## Task 1: Return the authoritative ticket from mutation dispatch

**Files:**

- Modify: `systems/platform/web/lib/gov-agent/mutation-dispatch.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts`

**Interfaces:**

- `MutationDispatchResult` gains `ticketNumber?: string`.
- A submitted result has `outcome: "submitted"`, a bounded `ticketNumber`, and a message containing that exact value.
- A success envelope without a usable ticket returns `outcome: "handoff"` and a safe message; it must not return `outcome: "submitted"`.

- [ ] **Step 1: Add the failing dispatch assertions**

In the existing successful structured-envelope test, add:

```ts
expect(result).toMatchObject({
  outcome: "submitted",
  ticketNumber: "T-123",
});
expect(result.message).toContain("T-123");
```

In the no-document mutation test, add `ticketNumber: "K-123"` to the expected object. Add a regression test with a successful envelope that has no ticket:

```ts
it("hands off when MCP success has no usable ticket number", async () => {
  mockedCall.mockResolvedValue({
    status: "success",
    result: { structuredContent: { success: true, data: {} } },
    retryable: false,
  });

  const dispatch = createDispatchMutationFn(repoWithLocked([
    { attachmentId: "att-1", fieldKey: "ktp", lockedChecksum: "a".repeat(64), checksum: "a".repeat(64) },
  ]), {
    loadAttachmentDocuments: loadAttachmentDocumentsOverride([{ bytes: new Uint8Array([1, 2]) }]),
  });

  const result = await dispatch({
    conversationId: "conv-1",
    live: live(),
    operation: "ppid_submit_request",
    arguments: { nik: "3201234567890001" },
    confirmationId: "conf-1",
    reviewVersion: 1,
  });

  expect(result.outcome).toBe("handoff");
  expect(result.message).not.toContain("Nomor tiket:");
});
```

- [ ] **Step 2: Run the dispatch tests and verify the expected failure**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-mutation-dispatch.test.ts
```

Expected: the suite fails because the dispatch result has no `ticketNumber`, the exact expected object lacks the new field, and a success envelope without a ticket is still classified as submitted.

- [ ] **Step 3: Implement the minimal dispatcher change**

In `mutation-dispatch.ts`:

1. Add `ticketNumber?: string` to `MutationDispatchResult`.
2. Normalize the value in `safeReference` with `trim()`, reject empty/over-limit/control-character values, and continue reading both the top-level and `data` envelope records.
3. Replace the successful return with this shape when a reference exists:

```ts
return {
  outcome: "submitted",
  ticketNumber: reference,
  message: `Pengajuan berhasil dikirim ke sistem instansi. Nomor tiket: ${reference}.`,
};
```

4. When the envelope is successful but `safeReference` returns `null`, return:

```ts
return {
  outcome: "handoff",
  message: "Sistem instansi mengembalikan hasil tanpa nomor tiket. Status pengajuan belum dapat dipastikan dan percakapan diteruskan ke petugas.",
};
```

Do not change validation-failure or unknown-result branches.

- [ ] **Step 4: Run the dispatch tests and verify they pass**

Run the same focused Vitest command. Expected: all mutation-dispatch tests pass, including the exact ticket field and missing-ticket handoff regression.

- [ ] **Step 5: Commit the independently testable dispatcher change**

```bash
git add systems/platform/web/lib/gov-agent/mutation-dispatch.ts systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts
git commit -m "fix(agent): preserve PPID ticket from MCP mutation"
```

## Task 2: Carry the result through the AI agent and guarantee the final ticket message

**Files:**

- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**

- `RunControl` gains `mutationResult: MutationDispatchResult | null`.
- The submit-tool dispatch callback sets both `control.mutationOutcome` and `control.mutationResult` before returning the result message to the model.
- The turn runner uses a successful `ticketNumber` as the authoritative fallback and uses a handoff result message when mutation status is not known.

- [ ] **Step 1: Add a failing turn-runner regression for model ticket omission**

Add a test in `describe("runGovAgentTurn — submission journey")` that uses a dispatch result containing `ticketNumber: "T-1"` while the resumed model emits generic prose:

```ts
it("keeps the MCP ticket when the model omits it from final prose", async () => {
  const first = await runTurn({
    turn: { type: "message", text: "ajukan", attachmentIds: [] },
    script: [submitCall],
  });

  const second = await runTurn({
    turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
    gateState: first.gateState,
    runState: first.runState,
    script: [{ kind: "text", text: "Permohonan berhasil diproses." }],
    depsOverrides: {
      dispatch: vi.fn(async () => ({
        outcome: "submitted" as const,
        ticketNumber: "T-1",
        message: "Pengajuan berhasil dikirim ke sistem instansi. Nomor tiket: T-1.",
      })),
    },
  });

  expect(second.publicState).toBe("completed");
  expect(second.messages.at(-1)?.content).toContain("T-1");
});
```

Add a handoff regression with a dispatch result of `{ outcome: "handoff", message: "Nomor tiket belum tersedia; diteruskan ke petugas." }` and model text claiming generic success. Assert the final assistant message contains the handoff message and does not contain a ticket confirmation.

Update the shared `deps` helper and existing submitted dispatch fixtures to include `ticketNumber: "T-1"` so their successful result matches the new contract. Add `mutationResult: null` to `RunControl` fixtures in this test file and the agent-factory test file.

- [ ] **Step 2: Run the turn-runner tests and verify the expected failure**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-turn-runner.test.ts
```

Expected: the new omission test fails because the current final assistant message is the generic model prose, and the handoff test fails if the model's generic success text is still persisted.

- [ ] **Step 3: Implement result propagation in the agent factory**

Import `MutationDispatchResult` as a type in `agent-factory.ts`, add the `mutationResult` field to `RunControl`, initialize it to `null` in the turn runner's control object, and update the submit-tool callback:

```ts
dispatch: async (dispatchInput) => {
  const result = await deps.dispatch(dispatchInput);
  control.mutationOutcome = result.outcome;
  control.mutationResult = result;
  return result;
},
```

Keep the returned result object/message unchanged from the model's perspective: the AI agent must still receive the MCP-derived ticket as the submit tool output.

- [ ] **Step 4: Implement deterministic final-message anchoring in the turn runner**

Add a small local helper near `newMessage`:

```ts
function finalMutationMessage(
  result: RunControl["mutationResult"],
  modelText: string,
): string {
  if (!result) return modelText;
  if (result.outcome === "handoff") return result.message;
  if (result.outcome === "submitted" && result.ticketNumber) {
    return modelText.includes(result.ticketNumber) ? modelText : result.message;
  }
  return modelText;
}
```

Use it when building `assistantText`, after the existing knowledge-answer precedence:

```ts
const modelText = typeof lastFinalOutput === "string" ? lastFinalOutput : "";
const assistantText = control.knowledgeAnswer?.text
  || finalMutationMessage(control.mutationResult, modelText);
```

This preserves model prose when it contains the exact MCP ticket, replaces omission with the canonical MCP-derived message, and prevents generic model success prose from overriding a handoff outcome. Do not alter the state/event transitions for `submitted`, `handoff`, or `validation_failed`.

- [ ] **Step 5: Run focused agent tests and verify they pass**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-agent-factory.test.ts
```

Expected: all existing submission/gate tests and the new ticket/handoff regressions pass.

- [ ] **Step 6: Commit the agent propagation change**

```bash
git add systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
git commit -m "fix(agent): deliver MCP ticket in final response"
```

## Task 3: Verify the complete focused behavior and repository hygiene

**Files:**

- No source changes expected. If verification finds a concrete regression, add its smallest failing test to the responsible file before making a fix.

- [ ] **Step 1: Run all related platform unit tests**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-mutation-dispatch.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-skill-tools.test.ts
```

Expected: all related suites pass with no new warnings or unhandled errors.

- [ ] **Step 2: Run platform typecheck and lint**

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
```

Expected: typecheck passes; lint has no new errors. Record any pre-existing warnings separately.

- [ ] **Step 3: Run relevant PPID integration tests**

```bash
npm run test:integration --workspace @gemastik/platform-web -- tests/integration/gov-agent-agents-sdk.test.ts
npm run test:real --workspace @gemastik/ppid-mcp-server -- tests/integration/real-ppid-api.test.ts
```

Expected: local environment-gated suites either pass or report their documented skip condition; no test may claim a ticket without a fixture-provided MCP ticket.

- [ ] **Step 4: Inspect the final diff and repository state**

```bash
git diff --check HEAD~2..HEAD
git status --short --branch
git log -3 --oneline
```

Confirm that only the approved spec, plan, dispatcher, agent runner, and focused tests changed; no PII, raw document bytes, secrets, or generated `.next` artifacts are staged.

- [ ] **Step 5: Commit any verification-only documentation update, if needed**

If verification only records a result in an existing plan checklist, use:

```bash
git add docs/superpowers/plans/2026-08-11-mcp-ticket-agent-propagation.md
git commit -m "docs: record ticket propagation verification"
```

Do not create a commit when no documentation update is needed.

