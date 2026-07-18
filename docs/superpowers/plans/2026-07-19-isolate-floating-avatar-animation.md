# Isolate Floating Avatar Animation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the floating Gov-Agent crop identical before and after the chat overlay changes state.

**Architecture:** Assign the floating image a dedicated class and move it to a uniquely named keyframe animation. The new selector has higher specificity than the former generic image rule, so stale CSS chunks cannot redefine the animation or override the crop.

**Tech Stack:** Next.js 16, React 19, CSS, Vitest, React Testing Library.

## Global Constraints

- Preserve `/images/gov-agent-mascot.png`, all button dimensions, tooltip and click behavior, crop values, and `3s ease-in-out infinite` timing.
- Do not alter the dialog mascot, chat behavior, or copy.
- Do not use the shared `mascot-float` animation for the floating mascot.

---

### Task 1: Namespace the Floating Animation

**Files:**

- Modify: `tests/gov-agent-ui.test.tsx`
- Modify: `tests/project-contract.test.ts`
- Modify: `components/floating-agent.tsx`
- Modify: `app/globals.css`

**Interfaces:**

- Consumes: `FloatingAgent`'s existing image and `.floating-agent__button` viewport.
- Produces: `floating-agent__mascot` and `floating-agent-mascot-float`, used only by the floating trigger.

- [ ] **Step 1: Write the failing contracts**

Add this assertion after locating `floatingTrigger` in the existing UI test:

```tsx
expect(floatingTrigger.querySelector("img")).toHaveClass(
  "floating-agent__mascot",
);
```

Add this test to `tests/project-contract.test.ts`:

```ts
it("namespaces the floating mascot animation", () => {
  const stylesheet = fs.readFileSync(
    path.join(process.cwd(), "app/globals.css"),
    "utf8",
  );

  expect(stylesheet).toContain(
    ".floating-agent__button .floating-agent__mascot",
  );
  expect(stylesheet).toContain(
    "animation: floating-agent-mascot-float 3s ease-in-out infinite;",
  );
  expect(stylesheet).toContain("@keyframes floating-agent-mascot-float");
});
```

- [ ] **Step 2: Run focused tests and verify RED**

Run `npm test -- tests/gov-agent-ui.test.tsx tests/project-contract.test.ts -t "consistent mascot trigger|namespaces the floating mascot"`.

Expected: FAIL because the image has no dedicated class and CSS still uses `mascot-float`.

- [ ] **Step 3: Implement the isolated selector and keyframes**

Add `className="floating-agent__mascot"` to the image. Replace the generic selector and animation name with:

```css
.floating-agent__button .floating-agent__mascot {
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center top;
  transform-origin: top center;
  transform: translateY(-5px) scale(1.6);
  animation: floating-agent-mascot-float 3s ease-in-out infinite;
}

@keyframes floating-agent-mascot-float {
  0%, 100% { transform: translateY(-5px) scale(1.6); }
  50% { transform: translateY(-7px) scale(1.6); }
}
```

- [ ] **Step 4: Verify GREEN and browser lifecycle**

Run the focused tests, then `npm test`. In a fresh browser context, capture the floating trigger before and after opening/closing the dialog; both mounts must compute `floating-agent-mascot-float` and retain the same crop.

- [ ] **Step 5: Run final checks and commit**

Run `npm run lint`, `npm run build`, and `git diff --check`. Commit `components/floating-agent.tsx`, `app/globals.css`, `tests/gov-agent-ui.test.tsx`, and `tests/project-contract.test.ts` with `fix: isolate floating mascot animation`.

## Self-Review

- Tests fail against the old shared keyframes and pass only after the dedicated class and keyframes exist.
- No asset, dialog, size, interaction, or copy changes are included.
