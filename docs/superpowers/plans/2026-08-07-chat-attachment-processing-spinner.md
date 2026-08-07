# Chat Attachment Processing Spinner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the attachment spinner visible until MinerU parsing reaches a terminal state, expose Retry for parser failures, and make disabled send buttons visibly grey.

**Architecture:** Reuse the existing `ClientAttachment.uploadStatus` and `contextStatus` state. `AttachmentCard` derives processing and retry presentation from those fields; the existing attachment polling and retry callbacks remain unchanged. CSS supplies the spinner animation and shared disabled button treatment for hero and dialog send controls.

**Tech Stack:** Next.js 16, React 19, TypeScript, lucide-react, Vitest, Testing Library, global CSS.

## Global Constraints

- No API, worker, parser, or attachment status contract changes.
- Only documents supported by the existing MinerU status flow receive context parsing; `contextStatus: unavailable` must not show a parsing spinner.
- Spinner is visible during `uploadStatus: pending | uploading | finalizing` or `uploadStatus: ready` with `contextStatus: pending`.
- Parser failure must stop the spinner and show Retry; existing send-readiness rules remain unchanged.
- Disabled send controls use a grey background, dark-grey icon, no shadow, and `not-allowed` cursor.
- Follow the TDD cycle: write a focused failing test, run it to observe the expected failure, implement the smallest change, then rerun the focused and related tests.

---

### Task 1: Add failing component coverage for processing, retry, and unsupported states

**Files:**
- Modify: `systems/platform/web/tests/components/gov-agent-attachments.test.tsx`
- Read: `systems/platform/web/components/gov-agent/attachment-card.tsx`
- Read: `systems/platform/web/components/gov-agent/types.ts`

**Interfaces:**
- Consumes: `AttachmentCard` and `ClientAttachment`.
- Produces: failing tests that require a status role for the processing spinner during finalization and parsing, a Retry button for parser failures, and no spinner for unavailable context.

- [ ] **Step 1: Import the real `AttachmentCard` and add a reusable attachment fixture.**

Add the component import and a helper beside the existing test fixtures:

```tsx
import { AttachmentCard } from "@/components/gov-agent/attachment-card";
import type { ClientAttachment } from "@/components/gov-agent/types";

function makeClientAttachment(
  overrides: Partial<ClientAttachment> = {},
): ClientAttachment {
  return {
    clientId: "client-card",
    file: new File(["file"], "proposal.pdf", { type: "application/pdf" }),
    uploadStatus: "ready",
    contextStatus: "ready",
    progress: 100,
    attachmentId: "00000000-0000-4000-8000-000000000201",
    uploadUrl: null,
    idempotencyKey: "00000000-0000-4000-8000-000000000202",
    error: null,
    ...overrides,
  };
}
```

- [ ] **Step 2: Write the failing finalization spinner test.**

Add this test to prove the old `Memproses…` text is replaced during transport finalization:

```tsx
it("renders a spinner instead of processing text during finalization", () => {
  render(
    <AttachmentCard
      attachment={makeClientAttachment({ uploadStatus: "finalizing" })}
      onCancel={vi.fn()}
      onDelete={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(screen.getByRole("status", { name: /memproses berkas/i })).toBeInTheDocument();
  expect(screen.queryByText("Memproses…")).not.toBeInTheDocument();
});
```

- [ ] **Step 3: Write the failing parser spinner test.**

Add this test to the attachment component suite:

```tsx
it("keeps the spinner visible while a ready document is still being parsed", () => {
  render(
    <AttachmentCard
      attachment={makeClientAttachment({ contextStatus: "pending" })}
      onCancel={vi.fn()}
      onDelete={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(screen.getByRole("status", { name: /memproses berkas/i })).toBeInTheDocument();
  expect(screen.queryByText("Memproses…")).not.toBeInTheDocument();
});
```

- [ ] **Step 4: Write the failing parser-retry test.**

Add this test:

```tsx
it("shows Retry when parsing a supported document fails", async () => {
  const user = userEvent.setup();
  const onRetry = vi.fn();

  render(
    <AttachmentCard
      attachment={makeClientAttachment({ contextStatus: "failed" })}
      onCancel={vi.fn()}
      onDelete={vi.fn()}
      onRetry={onRetry}
    />,
  );

  expect(screen.getByText("Gagal")).toBeInTheDocument();
  expect(screen.queryByRole("status", { name: /memproses berkas/i })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /coba lagi/i }));
  expect(onRetry).toHaveBeenCalledWith("client-card");
});
```

- [ ] **Step 5: Write the failing unsupported-context test.**

Add this test:

```tsx
it("does not show a parsing spinner for an unsupported attachment", () => {
  render(
    <AttachmentCard
      attachment={makeClientAttachment({
        file: new File(["file"], "archive.zip", { type: "application/zip" }),
        contextStatus: "unavailable",
      })}
      onCancel={vi.fn()}
      onDelete={vi.fn()}
      onRetry={vi.fn()}
    />,
  );

  expect(screen.queryByRole("status", { name: /memproses berkas/i })).not.toBeInTheDocument();
  expect(screen.getByText("Siap")).toBeInTheDocument();
});
```

- [ ] **Step 6: Run the focused tests and verify they fail for the missing behavior.**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-attachments.test.tsx
```

Expected: FAIL in the four new tests because the current card renders text for `finalizing`, renders `Siap` for `ready + contextStatus: failed`, and does not render the required spinner/status role.

- [ ] **Step 7: Commit the red tests.**

```bash
git add systems/platform/web/tests/components/gov-agent-attachments.test.tsx
git commit -m "test: cover attachment parsing spinner states"
```

### Task 2: Render spinner through parser completion and expose parser Retry

**Files:**
- Modify: `systems/platform/web/components/gov-agent/attachment-card.tsx`
- Test: `systems/platform/web/tests/components/gov-agent-attachments.test.tsx`

**Interfaces:**
- Consumes: `ClientAttachment.uploadStatus`, `ClientAttachment.contextStatus`, and existing `onRetry` callback.
- Produces: a `role="status"` spinner labeled `Memproses berkas`, terminal failure presentation, and Retry for transport or parser failure.

- [ ] **Step 1: Add the spinner icon import and derive presentation flags.**

Update the lucide import to include `LoaderCircle`, then derive these booleans after the attachment destructuring:

```tsx
const isUploadProcessing = ["pending", "uploading", "finalizing"].includes(uploadStatus);
const isContextProcessing = uploadStatus === "ready" && contextStatus === "pending";
const isProcessing = isUploadProcessing || isContextProcessing;
const isContextFailure = contextStatus === "failed";
const canRetry = uploadStatus === "failed" || (uploadStatus === "ready" && isContextFailure);
```

Use the local `contextStatus` destructured from `attachment` so the decision stays based on the same snapshot rendered by the card.

- [ ] **Step 2: Replace the processing text and add terminal failure rendering.**

Replace the current `finalizing` text branch with:

```tsx
{isProcessing && (
  <span
    className="attachment-card__spinner"
    role="status"
    aria-label="Memproses berkas"
  >
    <LoaderCircle aria-hidden="true" size={16} />
  </span>
)}
{!isProcessing && uploadStatus === "ready" && !isContextFailure && (
  <span className="attachment-card__status-text attachment-card__status-text--ready">
    Siap
  </span>
)}
{!isProcessing && (uploadStatus === "failed" || isContextFailure) && (
  <span className="attachment-card__status-text attachment-card__status-text--failed">
    {error ?? "Gagal"}
  </span>
)}
```

This ensures a `ready + pending` parse continues spinning, while a parser failure stops spinning even though transport remains ready.

- [ ] **Step 3: Make the Retry action cover parser failure.**

Replace the action condition `uploadStatus === "failed"` with `canRetry` while preserving the existing upload cancel, ready delete, and retry callback wiring. The resulting action branches must be mutually exclusive so a parser failure shows Retry and delete without rendering a stale `Siap` status.

- [ ] **Step 4: Run the focused component tests and verify they pass.**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-attachments.test.tsx
```

Expected: PASS for the existing attachment tests and the four new state tests.

- [ ] **Step 5: Commit the component behavior.**

```bash
git add systems/platform/web/components/gov-agent/attachment-card.tsx systems/platform/web/tests/components/gov-agent-attachments.test.tsx
git commit -m "feat: keep attachment spinner through parsing"
```

### Task 3: Add spinner animation and stronger disabled send styling

**Files:**
- Modify: `systems/platform/web/app/globals.css`
- Verify: `systems/platform/web/tests/components/gov-agent-attachments.test.tsx` existing disabled-send coverage

**Interfaces:**
- Consumes: `.attachment-card__spinner`, `.agent-entry__send:disabled`, and `.gov-agent-composer__send:disabled` class names from the components.
- Produces: a visible rotating spinner and a consistent, unmistakably disabled grey send control.

- [ ] **Step 1: Run the existing disabled-send behavior test before styling.**

The existing component suite already renders the dialog with a pending attachment and checks the disabled contract:

```tsx
it("disables the dialog send button while attachment parsing is pending", async () => {
  const user = userEvent.setup();
  renderDialog({
    attachments: [makeClientAttachment({
      clientId: "client-pending-style",
      attachmentId: "00000000-0000-4000-8000-000000000203",
      contextStatus: "pending",
    })],
  });

  await user.type(screen.getByRole("textbox"), "tes");
  expect(screen.getByRole("button", { name: /kirim pesan/i })).toBeDisabled();
});
```

- [ ] **Step 2: Run the focused test and verify the contract is green before CSS changes.**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-attachments.test.tsx
```

Expected: PASS, confirming the existing `disabled` attribute is retained before styling changes. Exact color values are verified by the stylesheet diff and rendered browser inspection, because JSDOM does not apply the global stylesheet consistently.

- [ ] **Step 3: Add the spinner class and keyframes.**

Near the attachment status styles, add:

```css
.attachment-card__spinner {
  display: inline-grid;
  place-items: center;
  color: #8194b3;
  animation: attachment-card-spin 800ms linear infinite;
}

@keyframes attachment-card-spin {
  to {
    transform: rotate(360deg);
  }
}
```

Inside the existing reduced-motion media query, disable the continuous animation:

```css
.attachment-card__spinner {
  animation: none;
}
```

- [ ] **Step 4: Replace the soft-blue disabled send rules with the shared grey treatment.**

Update both disabled selectors to use the same values:

```css
.agent-entry__send:disabled,
.gov-agent-composer__send:disabled {
  opacity: 1;
  color: #697586;
  background: #d8dee8;
  box-shadow: none;
  cursor: not-allowed;
}
```

Keep the enabled hover rules unchanged so only the disabled appearance changes.

- [ ] **Step 5: Run the component tests and lint the changed stylesheet.**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/components/gov-agent-attachments.test.tsx
npm run lint --workspace @gemastik/platform-web
```

Expected: both commands exit 0.

- [ ] **Step 6: Commit the visual treatment.**

```bash
git add systems/platform/web/app/globals.css
git commit -m "style: clarify disabled attachment composer"
```

### Task 4: Verify the complete change

**Files:**
- Read: `docs/superpowers/specs/2026-08-07-chat-attachment-processing-spinner-design.md`
- Verify: `systems/platform/web/components/gov-agent/attachment-card.tsx`
- Verify: `systems/platform/web/app/globals.css`
- Verify: `systems/platform/web/tests/components/gov-agent-attachments.test.tsx`

**Interfaces:**
- Consumes: the completed component, CSS, and tests from Tasks 1–3.
- Produces: fresh evidence that the feature, type system, lint, and build remain healthy.

- [ ] **Step 1: Run readiness and attachment client unit tests.**

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-attachment-readiness.test.ts tests/unit/gov-agent-attachment-client.test.ts
```

Expected: PASS with no changed readiness or polling regressions.

- [ ] **Step 2: Run the complete platform-web test suite.**

```bash
npm run test --workspace @gemastik/platform-web
```

Expected: exit 0. If an unrelated baseline failure appears, capture its exact test and output instead of attributing it to this feature.

- [ ] **Step 3: Run typecheck and lint.**

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
```

Expected: both commands exit 0 with no TypeScript or ESLint errors.

- [ ] **Step 4: Run the production build.**

```bash
npm run build --workspace @gemastik/platform-web
```

Expected: exit 0 and a successful Next.js production build.

- [ ] **Step 5: Inspect the final diff and verify each requirement.**

```bash
git status --short
git diff HEAD~3 --check
git log -4 --oneline
```

Confirm the final diff contains only the approved spec, plan, card behavior, CSS, and focused tests; confirm no API or worker files changed. If the commit count differs because a test/style change was folded into an earlier commit, inspect the full diff rather than relying on `HEAD~3` alone.

- [ ] **Step 6: Report evidence and remaining limitations.**

Report the exact test, lint, typecheck, and build results. State explicitly whether browser-level visual inspection was available; do not claim a visual result without inspecting the rendered page.
