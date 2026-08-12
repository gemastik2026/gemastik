# Workspace Single-Institution Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the institution/workspace selector from the workspace shell while retaining server-enforced institution scope and Platform Admin cross-institution access.

**Architecture:** The workspace layout will pass only the verified current institution identity to `AdminShell`. `AdminShell` will render that identity read-only and will no longer expose a navigation control or receive a list of memberships. Existing route-level authorization and trusted resource management contexts remain unchanged.

**Tech Stack:** Next.js 16, React 19, TypeScript, Vitest, Testing Library, ESLint.

## Global Constraints

- Institution Admins can manage only the active institution membership verified for the requested workspace.
- Platform Admin cross-institution management remains available through `/platform`.
- Workspace URLs remain `/workspace/[institutionSlug]`.
- Resource ownership continues to derive from trusted server-side management context, not browser-submitted institution identifiers.
- No database schema, membership model, or lifecycle semantics change.

---

### Task 1: Add the selector-removal regression test

**Files:**
- Modify: `systems/platform/web/tests/components/admin-shell.test.tsx:96-115`

**Interfaces:**
- Consumes: existing `AdminShell` props and the current `WorkspaceSwitcher` behavior.
- Produces: a failing component test proving a workspace with multiple memberships has no `Pilih workspace` combobox.

- [ ] **Step 1: Write the failing test**

Change the existing multi-membership test from expecting a combobox to expecting its absence while still passing the two-workspace fixture:

```tsx
it("does not render an institution selector in the workspace shell", () => {
  navigation.pathname = "/workspace/ppid/knowledge";
  const workspaces = [
    { slug: "ppid", name: "PPID Kabupaten Bojonegoro" },
    { slug: "dinkes", name: "Dinas Kesehatan" },
  ];

  render(<AdminShell
    scope="workspace"
    actor={{ name: "Admin", email: "admin@example.go.id" }}
    institution={workspaces[0]}
    workspaces={workspaces}
  ><h1>Knowledge</h1></AdminShell>);

  expect(screen.queryByRole("combobox", { name: "Pilih workspace" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "Knowledge" })[0]).toHaveAttribute(
    "href",
    "/workspace/ppid/knowledge",
  );
});
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run:

```bash
npm test -- --run tests/components/admin-shell.test.tsx
```

Expected: FAIL because the current `AdminShell` still renders `WorkspaceSwitcher` for multiple `workspaces`.

### Task 2: Remove selector plumbing from the workspace shell

**Files:**
- Modify: `systems/platform/web/components/admin/admin-shell.tsx:16-34,75-86`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/layout.tsx:1-27`
- Delete: `systems/platform/web/components/admin/workspace-switcher.tsx`
- Modify: `systems/platform/web/tests/components/admin-shell.test.tsx:96-115`

**Interfaces:**
- Consumes: `AdminShell` current institution metadata from the workspace layout.
- Produces: `AdminShell` with no `workspaces` prop and no selector component; all workspace links still use `institution.slug`.

- [ ] **Step 1: Remove the `WorkspaceSwitcher` import and prop**

In `admin-shell.tsx`, delete the `WorkspaceSwitcher` import, delete `workspaces?: WorkspaceOption[]` from `AdminShellProps`, and remove the `workspaces` parameter from `AdminShell`.

- [ ] **Step 2: Keep only read-only institution identity in the sidebar**

Retain the existing institution logo/name link and remove the conditional selector render. The workspace sidebar must contain no `Pilih workspace` control.

- [ ] **Step 3: Stop passing membership lists from the workspace layout**

In `app/(management)/workspace/[institutionSlug]/layout.tsx`, pass `scope`, `actor`, and the current `institution` only. Remove the `workspaces={actor.memberships...}` expression; keep `requireInstitutionAdmin(institutionSlug)` unchanged.

- [ ] **Step 4: Delete the now-unused selector component**

Delete `components/admin/workspace-switcher.tsx` after confirming `rg -n "WorkspaceSwitcher|Pilih workspace|workspaces=" systems/platform/web` has no production references.

- [ ] **Step 5: Align the component test with the public prop contract**

Remove `workspaces={workspaces}` and the unused multi-membership fixture from the regression test now that `AdminShell` no longer accepts a workspace list. Keep assertions for selector absence, current institution identity, and current-slug navigation.

- [ ] **Step 6: Run the focused component test to verify it passes**

Run:

```bash
npm test -- --run tests/components/admin-shell.test.tsx
```

Expected: PASS with all AdminShell tests green and no selector rendered.

### Task 3: Verify tenant authorization and static contracts

**Files:**
- Test only: `systems/platform/web/tests/unit/auth-access.test.ts`
- Test only: `systems/platform/web/tests/unit/management-context.test.ts` (if present)

**Interfaces:**
- Consumes: unchanged `authorizeWorkspace`, `authorizeInstitutionAdmin`, and management-context contracts.
- Produces: evidence that removing navigation does not alter server-side tenant boundaries.

- [ ] **Step 1: Run authorization regression tests**

Run:

```bash
npm test -- --run tests/unit/auth-access.test.ts tests/unit/management-context.test.ts
```

Expected: PASS; active institution admins remain authorized only for their membership slug, while another slug and non-admin roles remain blocked.

- [ ] **Step 2: Scan for stale selector references**

Run:

```bash
rg -n "WorkspaceSwitcher|Pilih workspace|workspaces=" systems/platform/web/app systems/platform/web/components systems/platform/web/lib systems/platform/web/tests
```

Expected: no workspace-shell selector references remain. Any unrelated `workspaces` data term must be reviewed and left only if it is not selector plumbing.

- [ ] **Step 3: Run typecheck and lint**

Run:

```bash
npm run typecheck
npm run lint
```

Expected: both commands exit 0 with no TypeScript or ESLint errors.

### Task 4: Run the relevant web test suite and commit the implementation

**Files:**
- Verify: all modified files from Tasks 1-3.

**Interfaces:**
- Consumes: the selector-free shell and unchanged authorization services.
- Produces: a verified commit that implements the approved design.

- [ ] **Step 1: Run the complete component and authorization subset**

Run:

```bash
npm test -- --run tests/components/admin-shell.test.tsx tests/unit/auth-access.test.ts tests/unit/management-context.test.ts
```

Expected: PASS with zero failures. If `management-context.test.ts` does not exist, omit that path and run the other two suites.

- [ ] **Step 2: Review the diff and repository state**

Run:

```bash
git diff --check
git status --short
git diff -- systems/platform/web/components/admin/admin-shell.tsx systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/layout.tsx systems/platform/web/tests/components/admin-shell.test.tsx
```

Expected: only the approved selector removal, test updates, deleted component, and implementation plan are present; no unrelated files are changed.

- [ ] **Step 3: Commit the implementation**

Run:

```bash
git add systems/platform/web/components/admin/admin-shell.tsx systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/layout.tsx systems/platform/web/components/admin/workspace-switcher.tsx systems/platform/web/tests/components/admin-shell.test.tsx docs/superpowers/plans/2026-08-12-workspace-single-institution-management.md
git commit -m "feat: scope workspace management to current institution"
```

Expected: a new commit containing only the approved workspace shell and test changes.
