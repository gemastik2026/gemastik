# PPID Full-Width Content Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the PPID admin shell's fixed 1280px cap so collection cards fill the available main area with responsive gutters after the sidebar is collapsed.

**Architecture:** Keep `SidebarInset` and page-level collection components unchanged. Make the shared header and outlet wrappers in `LayoutSidebar` fluid by retaining `w-full`/`flex-1`/`min-w-0` and removing only `max-w-[1280px]`; this keeps breadcrumb and card edges aligned while leaving sidebar state management untouched.

**Tech Stack:** React 19, React Router, Vite, Tailwind CSS v4, Vitest, Testing Library, TypeScript.

## Global Constraints

- The main content wrapper has no `max-w-[1280px]` cap on desktop.
- The queue card fills the available main area with `px-4 md:px-6` shell gutters.
- The header breadcrumb uses the same horizontal alignment as the queue card.
- Mobile layout retains the existing fluid width and 16px gutter.
- Do not change sidebar state management, persistence, API requests, table columns, search, pagination, or workflow actions.
- Do not add dependencies or change PPID design tokens.

---

### Task 1: Make the PPID admin shell fluid

**Files:**
- Modify: `systems/ppid/web/src/layouts/LayoutSidebar.tsx:27-40`
- Test: `systems/ppid/web/tests/admin-components.test.tsx:330-338`

**Interfaces:**
- Consumes: Existing `SidebarInset`, `SidebarProvider`, breadcrumb, and outlet composition.
- Produces: A shared admin shell whose header and outlet wrappers use all available width and retain responsive gutters.

- [ ] **Step 1: Write the failing layout contract test**

Update the existing shell test so it verifies the outlet wrapper keeps `min-w-0`, `flex-1`, `px-4`, and `md:px-6`, and explicitly does not have `max-w-[1280px]`. Add the same no-cap assertion for the header's inner wrapper so both shell surfaces stay aligned.

```tsx
it("uses the full available shell width with responsive gutters", () => {
  renderAdminLayout()

  const contentWrapper = screen.getByText("Isi halaman").parentElement
  expect(contentWrapper).toHaveClass("min-w-0", "flex-1", "px-4", "md:px-6")
  expect(contentWrapper).not.toHaveClass("max-w-[1280px]")

  const headerWrapper = screen.getByRole("banner").firstElementChild
  expect(headerWrapper).toHaveClass("w-full", "px-4", "md:px-6")
  expect(headerWrapper).not.toHaveClass("max-w-[1280px]")
})
```

- [ ] **Step 2: Run the focused test and verify the expected failure**

Run:

```bash
npm run test --workspace @gemastik/ppid-web -- tests/admin-components.test.tsx
```

Expected: the updated contract fails because the current header and outlet wrappers still contain `max-w-[1280px]`.

- [ ] **Step 3: Implement the minimal shell change**

In `LayoutSidebar.tsx`:

- Change the header inner wrapper from `mx-auto flex h-14 w-full max-w-[1280px] items-center gap-2 px-4 md:px-6` to `flex h-14 w-full items-center gap-2 px-4 md:px-6`.
- Change the outlet child wrapper from `min-w-0 flex-1 max-w-[1280px] px-4 md:px-6` to `min-w-0 flex-1 px-4 md:px-6`.
- Leave `SidebarInset`, `SidebarProvider`, breadcrumb logic, and outlet composition unchanged.

- [ ] **Step 4: Run the focused test and verify it passes**

Run:

```bash
npm run test --workspace @gemastik/ppid-web -- tests/admin-components.test.tsx
```

Expected: the focused component suite passes, including the full-width shell contract.

- [ ] **Step 5: Run package verification**

Run each command from the repository root:

```bash
npm run lint --workspace @gemastik/ppid-web
npm run typecheck --workspace @gemastik/ppid-web
npm run test --workspace @gemastik/ppid-web
npm run build --workspace @gemastik/ppid-web
```

Expected: all commands exit with status 0 and report no relevant errors.

- [ ] **Step 6: Verify the rendered route**

Start the PPID Vite app on an available local port, open `/admin/permohonan/antrian` in Chromium using the regular Playwright fallback because the Browser plugin is not available, and check:

1. The page is not blank and shows `Antrian Permohonan`.
2. The header and card use the same left/right gutter.
3. The card reaches the available main content width at desktop size after toggling the sidebar closed.
4. The mobile viewport remains fluid without unintended horizontal overflow.
5. There are no relevant console errors or framework error overlays.

- [ ] **Step 7: Review the diff and commit the implementation**

Run:

```bash
git diff --check
git status --short
git diff -- systems/ppid/web/src/layouts/LayoutSidebar.tsx systems/ppid/web/tests/admin-components.test.tsx
```

Then commit only the implementation files:

```bash
git add systems/ppid/web/src/layouts/LayoutSidebar.tsx systems/ppid/web/tests/admin-components.test.tsx
git commit -m "fix: make PPID admin content full width"
```
