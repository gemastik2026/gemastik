# Landing Chat Icon Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Match the landing-page chat attachment and send icons to the approved reference while preserving existing behavior and accessibility.

**Architecture:** Keep the existing semantic buttons and Lucide icons in `components/hero.tsx`; update only the landing chat control styles in the shared global stylesheet. Add a focused component test for accessible control names and CSS hooks before the style change.

**Tech Stack:** Next.js, React, TypeScript, Lucide React, Vitest, Testing Library, global CSS.

## Global Constraints

- Do not change attachment or submit behavior.
- Keep `Paperclip` and `ArrowRight` as the icon components.
- Preserve disabled, hover, keyboard, and focus states.
- Follow the existing `agent-entry__*` class naming convention.

---

### Task 1: Lock the landing control contract with a component test

**Files:**
- Test: `systems/platform/web/tests/gov-agent-ui.test.tsx`

**Interfaces:**
- Consumes: `Hero` component and its existing callback/ref props.
- Produces: regression coverage for the attachment and send button labels/classes.

- [ ] **Step 1: Write the failing test**

Add a focused test that renders `Hero` with no-op callbacks and asserts:

```tsx
expect(screen.getByRole("button", { name: "Lampirkan berkas" })).toHaveClass("agent-entry__attachment");
expect(screen.getByRole("button", { name: "Kirim pertanyaan" })).toHaveClass("agent-entry__send");
```

- [ ] **Step 2: Run the focused test to verify it fails if the contract is absent**

Run: `npm test --workspace @gemastik/platform-web -- tests/gov-agent-ui.test.tsx`

Expected: the new assertion fails if the target class or accessible name is removed, confirming the test protects the intended controls.

- [ ] **Step 3: Keep the existing component contract unchanged**

Do not alter `hero.tsx`; it already exposes both classes and accessible names required by the test.

- [ ] **Step 4: Run the focused test to verify it passes**

Run: `npm test --workspace @gemastik/platform-web -- tests/gov-agent-ui.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit the regression test**

```bash
git add systems/platform/web/tests/gov-agent-ui.test.tsx
git commit -m "test: cover landing chat control semantics"
```

### Task 2: Apply the approved visual treatment

**Files:**
- Modify: `systems/platform/web/app/globals.css:291-329`

**Interfaces:**
- Consumes: existing `agent-entry__attachment` and `agent-entry__send` hooks from `Hero`.
- Produces: circular attachment and send controls matching the reference.

- [ ] **Step 1: Update attachment styles**

Set the attachment button to a white background, light-blue border, blue icon, circular dimensions, centered content, and a visible hover/focus state without changing its existing positioning.

- [ ] **Step 2: Update send styles**

Set the send button to a solid blue circular control with a pale-yellow arrow; preserve the disabled opacity/cursor behavior and keep the arrow centered.

- [ ] **Step 3: Run focused component coverage**

Run: `npm test --workspace @gemastik/platform-web -- tests/gov-agent-ui.test.tsx`

Expected: PASS with the new styles in place.

- [ ] **Step 4: Run platform checks**

Run: `npm run lint --workspace @gemastik/platform-web && npm run typecheck --workspace @gemastik/platform-web && npm test --workspace @gemastik/platform-web`

Expected: all commands exit 0.

- [ ] **Step 5: Review the final diff**

Run: `git diff --check && git diff -- systems/platform/web/app/globals.css systems/platform/web/tests/gov-agent-ui.test.tsx`

Expected: only the scoped icon styling and regression test changes are present.

- [ ] **Step 6: Commit the visual update**

```bash
git add systems/platform/web/app/globals.css
git commit -m "fix: align landing chat icons with reference"
```
