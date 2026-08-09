# Gov-Agent Chat Gate and PPID Tool Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make PPID status, information-request, and objection flows work through the existing Gov-Agent chat without adding dedicated consent/review/confirmation controls.

**Architecture:** Keep the server-side gatekeeper authoritative. Expose read-only MCP tools by their discovered MCP names, hide platform-managed idempotency fields from model-facing submit schemas, and render gate prompts as ordinary assistant chat messages so citizens respond through the existing composer. Mutation dispatch will require locked documents only when the selected operation has required document policy.

**Tech Stack:** Next.js/React 19, TypeScript, Vitest, Playwright, OpenAI Agents SDK, MCP Streamable HTTP.

## Global Constraints

- Consent, review, and confirmation remain plain chat messages; no dedicated buttons, cards, or modal UI.
- `idempotency_key` is generated from the server-side confirmation boundary and is never collected from the citizen.
- KTP remains required for `ppid.create_information_request` according to the MCP document policy.
- Preserve unrelated worktree changes, including the existing untracked Tailscale plan.
- Follow red-green-refactor for each production behavior change.

---

### Task 1: Expose MCP read-only tools with their actual names

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts:327-335`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`

- [ ] **Step 1: Write the failing test**

Update the fixture's read-only tool so its `name` is `ppid.lookup_status` and its internal `runtimeName` is `ppid/ppid.lookup_status`; expect the MCP factory allowlist to contain `ppid.lookup_status`.

- [ ] **Step 2: Run the focused test and verify it fails**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-factory.test.ts
```

Expected: the allowlist still contains the qualified runtime name and the assertion fails.

- [ ] **Step 3: Implement the minimal fix**

Map the available read-only candidate to `candidate.name` in `agent-factory.ts`; leave mutation submit tools on their existing qualified runtime names.

- [ ] **Step 4: Run the focused test and verify it passes**

Run the same Vitest command and require a zero exit code.

### Task 2: Keep platform-managed idempotency out of citizen chat

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/skill-tools.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-skill-tools.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

- [ ] **Step 1: Write failing tests**

Add a submit-tool schema fixture with required `idempotency_key`; assert the compiled model-facing schema accepts the business fields without that key and does not expose the key in parsed output. Assert the compiled agent instructions explicitly say the platform creates the key after confirmation and the citizen must not provide it.

- [ ] **Step 2: Run focused tests and verify they fail**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-skill-tools.test.ts tests/unit/gov-agent-agent-instructions.test.ts
```

Expected: the schema still requires/exposes `idempotency_key`, and the generic instructions do not contain the server-generation rule.

- [ ] **Step 3: Implement the minimal fix**

Skip `idempotency_key` and `idempotencyKey` properties while compiling model-facing submit parameters, then add the explicit instruction. Keep `mutation-dispatch.ts` responsible for injecting the authoritative confirmation ID into the real MCP call.

- [ ] **Step 4: Run focused tests and verify they pass**

Run the same command and require all tests to pass.

### Task 3: Allow mutation dispatch for operations without documents

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/mutation-dispatch.ts:95-135`
- Test: `systems/platform/web/tests/unit/gov-agent-mutation-dispatch.test.ts`

- [ ] **Step 1: Write the failing test**

Add an objection-like mutation with no document policy and an empty prepared-attachment repository; mock a successful structured MCP response and assert dispatch returns `submitted` and calls MCP without attachment bytes.

- [ ] **Step 2: Run the focused test and verify it fails**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-mutation-dispatch.test.ts
```

Expected: the new case fails with `DOCUMENT_REVIEW_NOT_LOCKED`.

- [ ] **Step 3: Implement the minimal fix**

Resolve the mutation tool and its document policies before checking locked rows. Require a locked row only when a required document field exists; preserve checksum, policy-count, document loading, and KTP behavior for document-bearing operations.

- [ ] **Step 4: Run the focused test and verify it passes**

Run the same command and require both the existing document-required tests and the new no-document test to pass.

### Task 4: Render gate prompts as ordinary chat messages

**Files:**
- Modify: `systems/platform/web/components/gov-agent/dialog.tsx`
- Test: `systems/platform/web/tests/components/gov-agent-v2.test.tsx`

- [ ] **Step 1: Write failing component tests**

Render conversations with consent, review, and confirmation prompts; assert each prompt appears as assistant message text and no dedicated prompt action button is rendered. Keep the ordinary `Ketik pertanyaan Anda` composer available.

- [ ] **Step 2: Run the focused component test and verify it fails**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-v2.test.tsx
```

Expected: the prompt text is absent because the dialog currently only uses the prompt to decide conversation layout.

- [ ] **Step 3: Implement the minimal chat-only rendering**

Format each `PromptDescriptor` into safe plain-text Indonesian content and render it through the existing `Message` component. Do not add consent/review/confirmation buttons or a second input path; citizen replies continue through `onSend` as ordinary text.

- [ ] **Step 4: Run focused tests and verify they pass**

Run the same component command and require all tests to pass.

### Task 5: Full verification and browser E2E

**Files:**
- No production files; verification only.

- [ ] **Step 1: Run affected unit/component tests**

Run all four focused test commands together and require zero failures.

- [ ] **Step 2: Run lint and typecheck for the platform workspace**

Run:

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
```

- [ ] **Step 3: Rebuild/restart the running platform service if required**

Use the existing compose workflow without changing environment values, then verify `/api/health` and the PPID/MCP health endpoints.

- [ ] **Step 4: Re-run browser flows**

Exercise status by ticket, information request with synthetic data and KTP attachment, and objection with a valid synthetic parent request. Verify prompts appear as assistant chat text, replies such as `ya` advance each gate, status calls `ppid.lookup_status`, and successful submissions return PPID tickets.

- [ ] **Step 5: Inspect final worktree**

Run `git status --short` and ensure only intended implementation/test/plan changes are present; preserve unrelated user files.
