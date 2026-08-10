# PPID Information Request Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with verification checkpoints. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the PPID information-request flow complete reliably when the citizen supplies all fields in one message, while preserving the required KTP/TOR document policy and preventing a pre-submission Agents SDK tool error from becoming the misleading “MUTATION_UNKNOWN / start a new conversation” message.

**Architecture:** Keep the existing conversational agent, approval gate, attachment orchestration, and MCP mutation boundary. Make the attachment tool contract stable for every turn, make the prompt accurately describe whether a turn has an attachment catalog, and replay persisted retryable failures instead of treating every non-completed turn as an unknown mutation. Keep the mutation boundary and existing conservative behavior for running/unknown turns unchanged.

**Tech Stack:** TypeScript, Next.js, `@openai/agents`, Zod, Vitest, Playwright, Supabase-backed Gov-Agent repository, Docker Compose runtime.

## Global Constraints

- Follow red-green-refactor for every behavior change: add the smallest regression test, run it and observe the expected failure, implement the minimal fix, then rerun the focused and related suites.
- Do not log or print citizen PII, attachment bytes, secrets, environment variables, or raw model prompts. Use synthetic IDs and values in tests and sanitized diagnostics only.
- Preserve the existing approval sequence: field collection → optional draft validation → attachment preparation when applicable → `submit_*` gate → explicit consent/review/confirmation → dispatch → ticket confirmation.
- `MUTATION_UNKNOWN` remains the only safe response when a turn is still running, a mutation may already have started, or the idempotency key conflicts with a different request.
- Do not weaken attachment scope checks, readiness checks, document-policy validation, or the MCP operation allowlist.
- Use `apply_patch` for source and test edits. Do not rewrite unrelated user changes.
- Work in `/home/faishal/gemastik` on the current branch because the user explicitly requested direct implementation in the shared workspace and the running Docker stack is mounted from this checkout.

## Task 1: Establish a clean implementation baseline

**Files:** no source changes.

- [ ] Confirm the current branch/worktree state and that the design commit is present.
- [ ] Run the focused baseline tests for the two primary modules:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-service.test.ts
```

- [ ] Record any pre-existing failures without changing them. If the focused suite is green, continue to Task 2.

## Task 2: Register attachment tools on every turn without enabling unsafe access

**Files:**

- Modify `systems/platform/web/lib/gov-agent/agent-factory.ts`.
- Modify `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`.

**Red:**

- [ ] Replace the existing test that expects neither attachment tool when `attachments: []` with an assertion that the agent always exposes both `read_turn_attachments` and `prepare_mcp_attachments`.
- [ ] Add a test that invoking `read_turn_attachments` with no available attachment returns a safe “no attachment available” result and does not invoke `deps.readAttachments`.
- [ ] Add a test that invoking `prepare_mcp_attachments` with no available attachment returns a safe “attachment cannot be prepared” result and does not invoke `deps.prepareAttachments`.
- [ ] Add a test that a valid ready attachment still reaches `deps.readAttachments` and a valid policy assignment still reaches `deps.prepareAttachments`; this protects the existing behavior while the registry becomes stable.
- [ ] Run the factory test file and confirm the old no-tool expectation fails for the intended reason.

**Green:**

- [ ] Remove the `availableAttachments.length > 0` condition around construction of the two attachment tools. Construct them unconditionally and keep them in `platformTools` for every turn.
- [ ] Before calling `deps.readAttachments`, reject requests whose IDs are not in `availableAttachmentById` with a fixed safe response. Continue returning `UNREADABLE_ATTACHMENT_MESSAGE` for known failed/unavailable attachments and pass only known readable IDs to the dependency.
- [ ] Before calling `deps.prepareAttachments`, reject an empty catalog or assignment IDs absent from `availableAttachmentById` with a fixed safe response. Continue using the existing dependency and review-version update for valid assignments.
- [ ] Preserve the existing operation guidance generated from live document policies and the existing attachment output/citation behavior.
- [ ] Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-factory.test.ts
```

and confirm all factory tests pass.

## Task 3: Make attachment instructions capability-aware

**Files:**

- Modify `systems/platform/web/lib/gov-agent/agent-factory.ts` and, if needed for wording reuse, `systems/platform/web/lib/gov-agent/agent-instructions.ts`.
- Modify `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts` and/or `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`.

**Red:**

- [ ] Add a no-attachment test asserting that the built agent instructions explicitly state that this turn has no attachment catalog and must not call `prepare_mcp_attachments` or invent an attachment ID.
- [ ] Add an attachment-catalog test asserting that the instructions continue to describe the manifest/default attachment routing and that preparation is conditional on an exact live document-policy field.
- [ ] Run the focused instruction/factory tests and confirm the new assertions fail before the guidance is added.

**Green:**

- [ ] Append a per-turn capability section after `compileGovAgentInstructions(live)` and before the optional forced-tool section. For an empty catalog, say that no attachment is available on this turn, attachment tools remain defensive platform capabilities only, and the agent must ask the citizen to upload the required document when the workflow needs one. For a non-empty catalog, state that the manifest is authoritative and list the available opaque IDs only if the existing prompt contract safely permits it.
- [ ] Keep the existing first-response document-policy instruction authoritative: KTP is required and TOR is optional only when that is what the live policy says, with live MIME formats translated to citizen-readable formats.
- [ ] Ensure the no-attachment guidance does not remove the tools from the registry; it only prevents speculative calls by the model.
- [ ] Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-agent-instructions.test.ts
```

## Task 4: Replay retryable pre-mutation failures accurately

**Files:**

- Modify `systems/platform/web/lib/gov-agent/service.ts`.
- Modify `systems/platform/web/tests/unit/gov-agent-service.test.ts`.

**Red:**

- [ ] Add a regression test for an existing persisted turn with `status: "failed"`, `finalState: "failed"`, and `safeErrorCode: "INTERNAL_ERROR"`; assert that retrying the same idempotent request streams `INTERNAL_ERROR` and not `MUTATION_UNKNOWN`.
- [ ] Add a regression test for a failed retryable dependency turn with `safeErrorCode: "OLLAMA_UNAVAILABLE"` or `"MCP_UNAVAILABLE"`; assert that the same safe code is replayed as retryable.
- [ ] Keep the existing running-turn and `idempotency_conflict` tests asserting `MUTATION_UNKNOWN`.
- [ ] Run the service test file and observe the new replay tests fail because all non-completed turns currently use `mutationUnknownStream()`.

**Green:**

- [ ] Pass the complete persisted turn shape, including `safeErrorCode`, into `handleExistingTurn`.
- [ ] Add a small private/public-stream helper that emits a persisted safe error code, `retryable` flag, and the existing failed `done` event with the persisted snapshot version when the code is one of the explicitly replayable pre-mutation/dependency errors.
- [ ] Treat `INTERNAL_ERROR`, `MCP_UNAVAILABLE`, `OLLAMA_UNAVAILABLE`, and `VERSION_CONFLICT` as replayable retryable failures only when persisted on a failed turn. Preserve non-replayable attachment/scope errors as their stored safe error and preserve the conservative `MUTATION_UNKNOWN` fallback for null, unknown, running, or mutation-unknown state.
- [ ] Do not infer success or retry a mutation from a failed/unknown row. Do not alter the repository transaction or dispatch boundary.
- [ ] Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-service.test.ts
```

and confirm the service suite passes.

## Task 5: Add a deterministic end-to-end regression around the failed PPID turn

**Files:**

- Modify `systems/platform/web/tests/integration/gov-agent-agents-sdk.test.ts` or the most specific existing Gov-Agent integration test after inspecting its harness.
- Modify `systems/platform/web/tests/e2e/gov-agent-ppid-attachments.spec.ts` only if a browser-level assertion can use the existing fixture without introducing model nondeterminism.

- [ ] First inspect the existing scripted-model and PPID lifecycle harnesses; reuse their deterministic model/MCP fixtures instead of adding a second fake protocol.
- [ ] Add a regression that builds a turn with no attachments, exercises the same model behavior that attempts `prepare_mcp_attachments` after collecting the request fields, and proves the turn does not fail with Agents SDK `Tool ... not found`.
- [ ] Assert that the request remains before mutation until the approval gate is completed, and that the final successful path emits a ticket/result only after the existing consent/review/confirmation sequence.
- [ ] If the current browser fixture can drive this deterministically, add a synthetic browser smoke assertion that the public UI does not show “Terjadi kesalahan pada pengajuan. Silakan mulai percakapan baru.” after the fixed flow. Do not use the citizen data from the reported conversation in test source or logs.
- [ ] Run the focused integration test and the targeted Playwright spec if added.

## Task 6: Verify runtime behavior and complete the branch

**Files:** no additional source changes unless verification identifies a concrete regression covered by a new test.

- [ ] Run focused unit and integration suites together.
- [ ] Run the platform typecheck, lint, and production build:

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
```

- [ ] With the existing local Docker stack, run the targeted browser smoke using synthetic data and inspect only sanitized logs. Confirm there is no new `Tool prepare_mcp_attachments not found` error.
- [ ] Run `git diff --check`, inspect the final diff for scope/PII/secrets, and verify all new tests are deterministic.
- [ ] Update this checklist as each task completes and commit implementation changes in focused commits.
- [ ] Before claiming completion, run the verification-before-completion checklist and report the exact commands/results, including any unrelated baseline failures.
