# Audit Desktop Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent the shared desktop management content area from overflowing past the viewport, fixing the clipped workspace audit page.

**Architecture:** Keep the existing `SidebarProvider` layout and table overflow behavior. Add the missing `min-w-0` flex constraint to the shared `SidebarInset` primitive, then lock the class contract with a focused component test and verify the rendered audit route in Playwright.

**Tech Stack:** Next.js 16, React 19, TypeScript, Tailwind CSS v4, Vitest, Playwright.

## Global Constraints

- Keep the fix limited to the shared sidebar layout primitive and its regression coverage.
- Do not alter audit queries, filter semantics, sidebar width, table columns, or responsive card behavior.
- Work only in the isolated worktree branch `fix/audit-desktop-layout`.
- Do not add dependencies.

---

### Task 1: Lock the flex sizing contract with a failing test

**Files:**
- Create: `systems/platform/web/tests/components/sidebar.test.tsx`
- Test: `systems/platform/web/tests/components/sidebar.test.tsx`

**Interfaces:**
- Consumes: `SidebarInset` from `@/components/ui/sidebar`.
- Produces: A focused regression assertion that the rendered inset includes `min-w-0`.

- [ ] **Step 1: Write the failing test**

```tsx
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SidebarInset } from "@/components/ui/sidebar";

describe("SidebarInset", () => {
  it("allows the desktop flex item to shrink beside the sidebar", () => {
    const { getByRole } = render(<SidebarInset aria-label="Management content">Content</SidebarInset>);

    expect(getByRole("main")).toHaveClass("min-w-0");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/sidebar.test.tsx`

Expected: FAIL because the current `SidebarInset` class list does not include `min-w-0`.

- [ ] **Step 3: Commit the failing test**

```bash
git add systems/platform/web/tests/components/sidebar.test.tsx
git commit -m "test: cover sidebar inset shrink behavior"
```

### Task 2: Apply the minimal layout fix

**Files:**
- Modify: `systems/platform/web/components/ui/sidebar.tsx:306-318`

**Interfaces:**
- Consumes: The existing `SidebarInset` component API and class composition.
- Produces: A `main[data-slot="sidebar-inset"]` flex item that can shrink to the remaining viewport width.

- [ ] **Step 1: Add the missing flex constraint**

Update the `SidebarInset` class list by adding `min-w-0`:

```tsx
className={cn(
  "relative flex min-w-0 w-full flex-1 flex-col bg-background md:peer-data-[variant=inset]:m-2",
  "md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2",
  className
)}
```

- [ ] **Step 2: Run the focused test**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/sidebar.test.tsx`

Expected: PASS with 1 test passing.

- [ ] **Step 3: Run lint and typecheck for the web workspace**

Run: `npm run lint --workspace @gemastik/platform-web && npm run typecheck --workspace @gemastik/platform-web`

Expected: Both commands exit 0 with no new errors.

### Task 3: Verify the rendered audit page

**Files:**
- No committed files.

**Interfaces:**
- Consumes: The local platform web server at `http://127.0.0.1:3000` and the authenticated development account.
- Produces: Fresh desktop screenshot and measurements proving the horizontal overflow is gone.

- [ ] **Step 1: Authenticate and open the target route**

Use Playwright with a 1440x1000 viewport, authenticate through `/login`, then navigate to `/workspace/pemkab-bojonegoro/audit`.

- [ ] **Step 2: Assert rendered layout and interaction health**

Check all of the following:

```ts
expect(await page.title()).toContain("Pemkab Bojonegoro");
await expect(page.getByRole("heading", { name: "Audit aktivitas" })).toBeVisible();
expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1440);
await expect(page.getByRole("button", { name: /Menu akun/ })).toBeVisible();
await expect(page.getByRole("columnheader", { name: "Detail" })).toBeVisible();
```

Also collect console errors and a viewport screenshot. The target interaction is opening one visible `Lihat metadata …` button and verifying the metadata sheet title appears.

- [ ] **Step 3: Run the relevant automated checks**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/sidebar.test.tsx`

Expected: PASS.

- [ ] **Step 4: Review the diff and commit the implementation**

```bash
git diff --check
git status --short
git add systems/platform/web/components/ui/sidebar.tsx systems/platform/web/tests/components/sidebar.test.tsx
git commit -m "fix: prevent management content horizontal overflow"
```
