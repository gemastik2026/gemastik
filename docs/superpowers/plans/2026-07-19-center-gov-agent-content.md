# Center Gov-Agent Content Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Vertically center the Gov-Agent welcome and topic content, place the character counter below the input at the right edge, and remove the security footer.

**Architecture:** Add an intro wrapper around the welcome and topic sections and expose conversation state on the dialog body. CSS lets this wrapper fill and center within the initial-state body, then restores intrinsic sizing when messages need the remaining flex space. The composer keeps its behavior while reserving space for a right-aligned counter.

**Tech Stack:** Next.js 16, React 19, TypeScript, CSS, Vitest, Testing Library, Playwright

## Global Constraints

- Keep the dialog centered and its header and composer visible.
- The dialog body must not become vertically scrollable.
- Conversation history remains the only internally scrollable region.
- Desktop, 1366 × 768, and 390 × 844 layouts must continue to fit.
- Do not change topic content, colors, mascot artwork, response logic, focus behavior, or keyboard controls.
- Remove “Percakapan aman dan data Anda dilindungi.” and its lock icon entirely.

---

### Task 1: Add the centered-content structure and remove the footer

**Files:**
- Modify: `tests/gov-agent-ui.test.tsx`
- Modify: `components/gov-agent-dialog.tsx`

**Interfaces:**
- Consumes: `messages: ChatMessage[]` and `isTyping: boolean` from `GovAgentDialogProps`.
- Produces: `.gov-agent-dialog__intro` and `.gov-agent-dialog__body--conversation`; removes `.gov-agent-dialog__footer`.

- [ ] **Step 1: Write the failing structural test**

Add inside `describe("Gov-Agent UI", ...)`:

```tsx
it("groups the initial content and omits the security footer", async () => {
  const user = userEvent.setup();
  renderAgent();
  await user.click(
    screen.getByRole("button", { name: /ceritakan kebutuhan/i }),
  );

  const dialog = screen.getByRole("dialog", { name: /gov-agent/i });
  const body = dialog.querySelector(".gov-agent-dialog__body");
  const intro = dialog.querySelector(".gov-agent-dialog__intro");

  expect(intro).toContainElement(
    screen.getByRole("heading", { name: "Halo!" }).closest("section"),
  );
  expect(intro).toContainElement(
    screen.getByRole("heading", { name: /coba tanyakan tentang/i }).closest("section"),
  );
  expect(body).not.toHaveClass("gov-agent-dialog__body--conversation");
  expect(screen.queryByText(/percakapan aman dan data anda dilindungi/i))
    .not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /persyaratan ktp/i }));
  expect(body).toHaveClass("gov-agent-dialog__body--conversation");
});
```

- [ ] **Step 2: Verify the new test fails**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx -t "groups the initial content"
```

Expected: FAIL because the wrapper and state class do not exist and the footer is still rendered.

- [ ] **Step 3: Implement the structural change**

In `components/gov-agent-dialog.tsx`, remove `LockKeyhole` from the import and add:

```tsx
const hasConversation = messages.length > 0 || isTyping;
```

Expose state on the body:

```tsx
<div
  className={`gov-agent-dialog__body${
    hasConversation ? " gov-agent-dialog__body--conversation" : ""
  }`}
>
```

Immediately before the current `<section className="gov-agent-welcome" ...>` opening tag, insert:

```tsx
<div className="gov-agent-dialog__intro">
```

Immediately after the current closing `</section>` for `.gov-agent-topics`, insert:

```tsx
</div>
```

Replace the current conversation opening condition:

```tsx
{messages.length > 0 || isTyping ? (
```

with:

```tsx
{hasConversation ? (
```

Delete this complete footer element after the body:

```tsx
<footer className="gov-agent-dialog__footer">
  <LockKeyhole aria-hidden="true" size={14} />
  <span>Percakapan aman dan data Anda dilindungi.</span>
</footer>
```

- [ ] **Step 4: Verify component behavior passes**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx
```

Expected: all tests in the file PASS.

- [ ] **Step 5: Commit the structural change**

```bash
git add tests/gov-agent-ui.test.tsx components/gov-agent-dialog.tsx
git commit -m "feat: structure centered Gov-Agent content"
```

---

### Task 2: Center the intro and correct counter placement

**Files:**
- Modify: `tests/e2e/gov-agent.spec.ts`
- Modify: `app/globals.css`

**Interfaces:**
- Consumes: `.gov-agent-dialog__intro` and `.gov-agent-dialog__body--conversation` from Task 1.
- Produces: centered initial intro, intrinsic conversation-state intro, and a below-field, right-aligned counter.

- [ ] **Step 1: Write failing visual-placement assertions**

In `expectInitialOverlayFits`, replace the footer visibility assertion with:

```ts
await expect(page.locator(".gov-agent-dialog__footer")).toHaveCount(0);
await expect(page.getByText(/percakapan aman dan data anda dilindungi/i))
  .toHaveCount(0);

const centering = await page.locator(".gov-agent-dialog__body").evaluate((body) => {
  const welcome = body.querySelector<HTMLElement>(".gov-agent-welcome");
  const topics = body.querySelector<HTMLElement>(".gov-agent-topics");
  const composer = body.querySelector<HTMLElement>(".gov-agent-composer");
  if (!welcome || !topics || !composer) throw new Error("Overlay regions missing");
  const style = getComputedStyle(body);
  const bodyBox = body.getBoundingClientRect();
  const welcomeBox = welcome.getBoundingClientRect();
  const topicsBox = topics.getBoundingClientRect();
  const composerBox = composer.getBoundingClientRect();
  return {
    above: welcomeBox.top - bodyBox.top - Number.parseFloat(style.paddingTop),
    below: composerBox.top - topicsBox.bottom,
  };
});
expect(Math.abs(centering.above - centering.below)).toBeLessThanOrEqual(2);

const counter = await page.locator(".gov-agent-composer__count").evaluate((node) => {
  const field = node.closest<HTMLElement>(".gov-agent-composer__field");
  if (!field) throw new Error("Composer field missing");
  const countBox = node.getBoundingClientRect();
  const fieldBox = field.getBoundingClientRect();
  return {
    isBelow: countBox.top >= fieldBox.bottom,
    rightDelta: Math.abs(countBox.right - fieldBox.right),
  };
});
expect(counter.isBelow).toBe(true);
expect(counter.rightDelta).toBeLessThanOrEqual(1);
```

Replace the later conversation footer visibility assertion with `await expect(page.locator(".gov-agent-dialog__footer")).toHaveCount(0);`.

- [ ] **Step 2: Verify the desktop browser test fails**

Run:

```bash
npx playwright test tests/e2e/gov-agent.spec.ts --project=desktop-chromium
```

Expected: FAIL because the intro is not centered and the counter is left-aligned.

- [ ] **Step 3: Implement the CSS layout**

After `.gov-agent-dialog__body`, add:

```css
.gov-agent-dialog__intro {
  min-height: 0;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.gov-agent-dialog__body--conversation .gov-agent-dialog__intro {
  flex: 0 0 auto;
}
```

Update the existing rules:

```css
.gov-agent-composer {
  position: static;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 4px 0 22px;
  margin-top: 0;
  background: white;
}

.gov-agent-composer__count {
  position: absolute;
  right: 0;
  bottom: -18px;
  color: #8194b3;
  font-size: 0.69rem;
}
```

Delete every `.gov-agent-dialog__footer` rule. Keep compact composer overrides, but use at least `20px` bottom padding so the counter is reserved inside the body. Remove obsolete `left` declarations from counter overrides.

- [ ] **Step 4: Verify every supported browser viewport**

Run:

```bash
npx playwright test tests/e2e/gov-agent.spec.ts
```

Expected: all Gov-Agent Playwright tests PASS for desktop and mobile projects.

- [ ] **Step 5: Run focused tests and lint**

Run:

```bash
npm test -- tests/gov-agent-ui.test.tsx
npm run lint
```

Expected: tests pass and ESLint exits with no errors.

- [ ] **Step 6: Commit the visual layout**

```bash
git add tests/e2e/gov-agent.spec.ts app/globals.css
git commit -m "fix: center Gov-Agent overlay content"
```

---

### Task 3: Verify the complete application contract

**Files:**
- Test only; no planned source changes.

**Interfaces:**
- Consumes: completed dialog structure and CSS from Tasks 1–2.
- Produces: final regression evidence.

- [ ] **Step 1: Run all unit and component tests**

Run `npm test`.

Expected: all Vitest suites PASS.

- [ ] **Step 2: Run all browser tests**

Run `npx playwright test`.

Expected: all Playwright projects PASS.

- [ ] **Step 3: Run the production build**

Run `npm run build`.

Expected: Next.js completes with exit code 0.

- [ ] **Step 4: Inspect the final diff**

Run:

```bash
git diff --check HEAD~2..HEAD
git status --short
```

Expected: no diff-check errors and only the user's pre-existing unrelated changes remain uncommitted.
