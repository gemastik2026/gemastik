# Require Explicit Instructions for Chat Attachments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent attachment-only turns from being sent with an implicit document-reading prompt, while preserving explicit text-plus-attachment submissions.

**Architecture:** Keep the behavior in the existing `GovAgentDialog` composer. The composer will require non-empty trimmed text before enabling submission, and `submitDraft` will forward only the user's text with ready attachment IDs. No provider, API, storage, worker, or model changes are needed.

**Tech Stack:** React 19, TypeScript, Vitest, Testing Library, npm workspaces.

## Global Constraints

- Use the existing `GovAgentDialog` and component test patterns; do not introduce a new abstraction for this one gate.
- The message sent for an explicit instruction is the trimmed user text; never synthesize `Tolong baca dan jelaskan dokumen yang saya lampirkan.`.
- A ready attachment alone must not enable the Send button or call `onSend`.
- Existing upload readiness remains unchanged: non-ready uploads and `contextStatus: "pending"` block sending, while terminal context failures remain sendable when the upload is ready.
- Follow TDD: the new regression test must fail against the current implementation before production code is changed.
- Keep Node.js `>=22 <23` and npm `>=10 <11`; do not add dependencies.

---

### Task 1: Add the failing composer regression coverage

**Files:**
- Modify: `systems/platform/web/tests/components/gov-agent-v2.test.tsx:521-555`

**Interfaces:**
- Consumes: `GovAgentDialog` with a ready `ClientAttachment`, `onSend`, and Testing Library `userEvent`.
- Produces: component coverage that expresses the explicit-instruction contract for the implementation task.

- [ ] **Step 1: Replace the fallback-prompt test with a failing attachment-only test**

Change the existing `can send a ready document through the ordinary composer without typed text` test to assert that the ready attachment does not make the composer sendable:

```tsx
it("does not send a ready document without an explicit instruction", async () => {
  const user = userEvent.setup();
  const onSend = vi.fn();
  render(
    <GovAgentDialog
      state={makeState({
        conversation: makeConversation(),
      })}
      onClose={noop}
      onSend={onSend}
      attachments={[
        {
          clientId: "client-1",
          file: new File(["document"], "dokumen.pdf", {
            type: "application/pdf",
          }),
          uploadStatus: "ready",
          contextStatus: "ready",
          progress: 100,
          attachmentId: "00000000-0000-4000-8000-000000000099",
          uploadUrl: null,
          idempotencyKey: "00000000-0000-4000-8000-000000000098",
          error: null,
        },
      ]}
    />,
  );

  const sendButton = screen.getByRole("button", { name: "Kirim pesan" });
  expect(sendButton).toBeDisabled();
  await user.click(sendButton);

  expect(onSend).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Add the explicit text regression case**

Immediately after the attachment-only test, add a test proving that a typed instruction still sends with the ready attachment:

```tsx
it("sends explicit text with a ready document", async () => {
  const user = userEvent.setup();
  const onSend = vi.fn();
  render(
    <GovAgentDialog
      state={makeState({ conversation: makeConversation() })}
      onClose={noop}
      onSend={onSend}
      attachments={[
        {
          clientId: "client-2",
          file: new File(["document"], "dokumen.pdf", {
            type: "application/pdf",
          }),
          uploadStatus: "ready",
          contextStatus: "ready",
          progress: 100,
          attachmentId: "00000000-0000-4000-8000-000000000100",
          uploadUrl: null,
          idempotencyKey: "00000000-0000-4000-8000-000000000101",
          error: null,
        },
      ]}
    />,
  );

  await user.type(screen.getByRole("textbox", { name: "Ketik pertanyaan Anda" }), "  Ringkas dokumen ini  ");
  await user.click(screen.getByRole("button", { name: "Kirim pesan" }));

  expect(onSend).toHaveBeenCalledWith(
    "Ringkas dokumen ini",
    ["00000000-0000-4000-8000-000000000100"],
  );
});
```

- [ ] **Step 3: Run the focused test file and verify the regression is red**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-v2.test.tsx
```

Expected: FAIL because the current `canSend` expression enables the button for a ready attachment and `submitDraft` still supplies the fallback sentence.

- [ ] **Step 4: Commit the failing test contract**

```bash
git add systems/platform/web/tests/components/gov-agent-v2.test.tsx
git commit -m "test: require explicit attachment instructions"
```

### Task 2: Implement the minimal composer behavior

**Files:**
- Modify: `systems/platform/web/components/gov-agent/dialog.tsx:132-182`

**Interfaces:**
- Consumes: `draft`, `readyAttachmentIds`, existing attachment blocking state, and `onSend`.
- Produces: a composer that requires explicit text and sends no implicit prompt.

- [ ] **Step 1: Require non-empty text in `canSend`**

Replace the attachment-only alternative in the `canSend` expression:

```tsx
const canSend =
  draft.trim().length > 0 &&
  state.status !== "streaming" &&
  !hasBlockingAttachment;
```

Keep `readyAttachmentIds` available for the submitted payload; it should no longer independently enable the button.

- [ ] **Step 2: Remove the implicit prompt from `submitDraft`**

Use the trimmed draft directly and keep a defensive empty guard:

```tsx
function submitDraft() {
  if (!canSend) return;
  const message = draft.trim();
  if (!message) return;
  onSend(message, readyAttachmentIds);
  setDraft("");
}
```

- [ ] **Step 3: Run the focused tests and verify green**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-v2.test.tsx
```

Expected: PASS, including the new attachment-only and explicit-text cases.

- [ ] **Step 4: Confirm the fallback sentence is gone from the composer**

Run:

```bash
rg -n -F "Tolong baca dan jelaskan dokumen yang saya lampirkan." systems/platform/web/components/gov-agent/dialog.tsx systems/platform/web/tests/components/gov-agent-v2.test.tsx
```

Expected: no matches.

- [ ] **Step 5: Commit the implementation**

```bash
git add systems/platform/web/components/gov-agent/dialog.tsx systems/platform/web/tests/components/gov-agent-v2.test.tsx
git commit -m "fix(gov-agent): require explicit attachment instructions"
```

### Task 3: Run relevant platform verification

**Files:**
- No additional files; verification covers the implementation from Tasks 1–2.

**Interfaces:**
- Consumes: the committed composer change and its component regression tests.
- Produces: verified test, lint, and typecheck results for the platform web workspace.

- [ ] **Step 1: Run the attachment-related component tests**

```bash
npm run test --workspace @gemastik/platform-web -- \
  tests/components/gov-agent-v2.test.tsx \
  tests/components/gov-agent-attachments.test.tsx \
  tests/gov-agent-ui.test.tsx
```

Expected: PASS with no failed tests.

- [ ] **Step 2: Run the platform typecheck**

```bash
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS with no TypeScript errors.

- [ ] **Step 3: Run the platform lint**

```bash
npm run lint --workspace @gemastik/platform-web
```

Expected: PASS with no lint errors or warnings introduced by the change.

- [ ] **Step 4: Review the final diff and status**

```bash
git diff HEAD~1 --check
git status --short --branch
```

Expected: the final implementation commit contains only the focused composer/test change, and the worktree is clean aside from unrelated pre-existing changes (if any).
