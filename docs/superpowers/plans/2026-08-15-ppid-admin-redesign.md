# PPID Admin Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the public PPID frontend and deliver a responsive internal admin interface whose tokens, components, and interaction patterns follow `ppid.design.md` while preserving existing admin behavior and API contracts.

**Architecture:** Keep the React/Vite SPA, React Router, `AuthContext`, API client, types, and existing business logic. Replace the public route tree with a session-aware root redirect, centralize visual rules in `src/index.css`, and compose the admin pages from Radix-based shadcn/ui primitives plus focused shared admin components.

**Tech Stack:** React 19, TypeScript, Vite, Tailwind CSS v4, shadcn/ui New York/Radix, Lucide React, React Hook Form, Zod, Vitest.

## Global Constraints

- `ppid.design.md` is the visual source of truth; shadcn defaults must not override its colors, typography, spacing, radius, or elevation.
- Use Inter exclusively and bundle it locally; do not rely on external font requests.
- Use semantic CSS tokens and shadcn variants; page components must not use raw Tailwind palette classes for color.
- Use 4 px control radius, 8 px information-card radius, pill badges, 1280 px maximum content width, 24 px desktop gutters, and 16 px mobile margins.
- Keep the light civic theme; do not add a dark theme.
- Preserve authentication, search, pagination, downloads, approval, rejection, objection response, API payloads, and URL query behavior.
- Remove public frontend pages and routes; leave backend public API endpoints unchanged.
- Use Radix composition (`asChild`) and Lucide icon contracts (`data-icon`) for shadcn components.
- Run package checks from `systems/ppid/web`: `npm run lint`, `npm run typecheck`, `npm run test`, and `npm run build`.

---

## File Map

### Visual foundation

- Modify: `systems/ppid/web/src/index.css` — PPID semantic tokens, Inter font face/family, global base styles, shared utility classes.
- Modify: `systems/ppid/web/package.json` and `package-lock.json` — add the local Inter font dependency only if the package is not already available.
- Create via official shadcn registry in `systems/ppid/web/src/components/ui/`: `alert.tsx`, `badge.tsx`, `empty.tsx`, `field.tsx`, `pagination.tsx`, `spinner.tsx` (and any direct dependencies reported by the CLI).

### Routing and shared admin UI

- Modify: `systems/ppid/web/src/main.tsx` — remove public lazy imports/routes and add the session-aware root route.
- Modify: `systems/ppid/web/src/components/ProtectedRoute.tsx` — use the shared loading state and semantic tokens.
- Modify: `systems/ppid/web/src/layouts/LayoutSidebar.tsx` — align shell, breadcrumb, header, and content container with the PPID layout rules.
- Modify: `systems/ppid/web/src/components/app-sidebar.tsx` — use semantic tokens, grouped navigation, shared avatar/account treatment, and shadcn composition.
- Create: `systems/ppid/web/src/components/admin/page-header.tsx` — reusable title/description/action header.
- Create: `systems/ppid/web/src/components/admin/status-badge.tsx` — one semantic status badge API for application and objection states.
- Create: `systems/ppid/web/src/components/admin/collection-shell.tsx` — shared search, table/card collection framing, loading, empty, error, and pagination slots.
- Create: `systems/ppid/web/src/components/admin/metadata-card.tsx` — shared detail metadata surface.

### Page redesign

- Modify: `systems/ppid/web/src/pages/loginPage.tsx` — shadcn Field-based form, semantic error state, PPID login card.
- Modify: `systems/ppid/web/src/pages/admin/AdminDashboardPage.tsx` — structured cards, semantic tokens, shared page header and states.
- Modify: `systems/ppid/web/src/pages/admin/AdminApplicationsPage.tsx` — shared collection shell and status badge.
- Modify: `systems/ppid/web/src/pages/admin/AdminObjectionsPage.tsx` — shared collection shell and status badge.
- Modify: `systems/ppid/web/src/pages/admin/AdminApplicationDetailPage.tsx` — shared metadata/document/action surfaces.
- Modify: `systems/ppid/web/src/pages/admin/AdminObjectionDetailPage.tsx` — shared metadata/document/action surfaces.
- Delete: `systems/ppid/web/src/layouts/PublicLayout.tsx` and `systems/ppid/web/src/pages/public/*.tsx` — public frontend is no longer reachable.

### Tests and verification

- Create: `systems/ppid/web/vitest.config.ts` — jsdom test environment, setup file, and React test include pattern.
- Create: `systems/ppid/web/src/test/setup.ts` — Testing Library matchers and cleanup.
- Create: `systems/ppid/web/tests/route-redirects.test.tsx` — root, former public route, login, and protected-route behavior.
- Create: `systems/ppid/web/tests/admin-components.test.tsx` — shared status, collection, and state rendering.
- Preserve: `systems/ppid/web/vite.config.test.ts` — existing proxy unit test.

---

### Task 1: Establish PPID tokens and official shadcn primitives

**Files:**
- Modify: `systems/ppid/web/src/index.css`
- Modify: `systems/ppid/web/package.json` and `systems/ppid/web/package-lock.json` if a local Inter package is needed
- Modify: `systems/ppid/web/package.json` and `systems/ppid/web/package-lock.json` — add `@testing-library/react`, `@testing-library/jest-dom`, and `jsdom` as dev dependencies when absent.
- Create: `systems/ppid/web/vitest.config.ts` and `systems/ppid/web/src/test/setup.ts` — React/jsdom test harness.
- Create via official `@shadcn` registry: `src/components/ui/alert.tsx`, `badge.tsx`, `empty.tsx`, `field.tsx`, `pagination.tsx`, `spinner.tsx`
- Test: existing package build after component generation

**Interfaces:**
- Produces semantic tokens consumed by every later component: `--background`, `--foreground`, `--card`, `--primary`, `--primary-foreground`, `--secondary`, `--muted`, `--muted-foreground`, `--border`, `--input`, `--ring`, `--destructive`, `--radius`.
- Produces Radix shadcn primitives imported through `@/components/ui/*`.

- [ ] **Step 1: Inspect the current shadcn context and installed components**

Run from `systems/ppid/web`:

```bash
npx shadcn@latest info --json
```

Confirm the project remains Vite, Tailwind v4, Radix, Lucide, alias `@`, and New York style. Do not apply a preset or overwrite existing components.

- [ ] **Step 2: Add only missing official primitives**

Run the official CLI from `systems/ppid/web` for the missing primitives:

```bash
npx shadcn@latest add alert badge empty field pagination spinner
```

If the CLI reports a required dependency component, add that component in the same official command. Read every generated file and correct any import or composition issue before using it.

- [ ] **Step 3: Add a local Inter font package when absent**

Check `package.json` for an existing Inter package. If absent, install the package with the project's npm runner:

```bash
npm install @fontsource/inter
```

Import the regular, medium, semibold, and bold weights once from `src/index.css` or the application entry in a way supported by the package. Do not add a remote `<link>`.

- [ ] **Step 4: Replace default CSS variables with the PPID mapping**

In `src/index.css`, keep Tailwind v4 `@theme inline`, set light-only PPID variables, and use a 4 px base radius. Map primary actions to `#0369A1`, stronger active/pressed states to `#00507D`, and use `#F8F9FA`, `#191C1D`, `#FFFFFF`, `#E5E7EB`, and `#40474F` for the corresponding surfaces and text. Keep the documented `#006399` focus ring and `#BA1A1A` destructive color.

Ensure `body` uses `bg-background text-foreground`, Inter, a minimum readable 16 px base, and no dark-mode override. Remove custom scrollbar styling unless it is still needed for a named scroll container.

- [ ] **Step 5: Verify the foundation**

Run:

```bash
npm run typecheck
npm run build
```

Expected: both commands pass with the new primitives and token layer.

- [ ] **Step 6: Verify the React test harness**

Run:

```bash
npm run test -- vite.config.test.ts
```

Expected: the existing proxy test passes under the new Vitest configuration.

- [ ] **Step 7: Commit the foundation**

```bash
git add systems/ppid/web/src/index.css systems/ppid/web/src/components/ui systems/ppid/web/package.json systems/ppid/web/package-lock.json
git commit -m "feat: establish PPID shadcn design tokens"
```

### Task 2: Remove public routes and make the root session-aware

**Files:**
- Modify: `systems/ppid/web/src/main.tsx`
- Modify: `systems/ppid/web/src/components/ProtectedRoute.tsx`
- Delete: `systems/ppid/web/src/layouts/PublicLayout.tsx`
- Delete: `systems/ppid/web/src/pages/public/HomePage.tsx`
- Delete: `systems/ppid/web/src/pages/public/ApplicationFormPage.tsx`
- Delete: `systems/ppid/web/src/pages/public/ObjectionFormPage.tsx`
- Delete: `systems/ppid/web/src/pages/public/ApplicationArchivePage.tsx`
- Delete: `systems/ppid/web/src/pages/public/StatusCheckPage.tsx`
- Test: `systems/ppid/web/tests/route-redirects.test.tsx`

**Interfaces:**
- Consumes `useAuth()` from `AuthContext`.
- Produces a root route that renders a semantic loading state and redirects to `/admin` or `/admin/login` without flashing public content.

- [ ] **Step 1: Write route tests for the desired behavior**

Create tests that mock `AuthContext` and render the router with a memory history. Cover:

```tsx
it("sends an authenticated root visitor to /admin", async () => {
  renderWithAuth({ isLoading: false, isAuthenticated: true }, { initialEntries: ["/"] })
  expect(await screen.findByRole("heading", { name: /dashboard|beranda/i })).toBeInTheDocument()
})

it("sends an unauthenticated root visitor to /admin/login", async () => {
  renderWithAuth({ isLoading: false, isAuthenticated: false }, { initialEntries: ["/"] })
  expect(await screen.findByRole("heading", { name: /masuk/i })).toBeInTheDocument()
})

it("does not render a public page for a former public path", async () => {
  renderWithAuth({ isLoading: false, isAuthenticated: false }, { initialEntries: ["/permohonan"] })
  expect(await screen.findByRole("heading", { name: /masuk/i })).toBeInTheDocument()
  expect(screen.queryByText(/ajukan permohonan informasi/i)).not.toBeInTheDocument()
})
```

Use the `src/test/setup.ts` cleanup/matcher setup and add only the smallest test helper needed to provide `AuthContext` and router context.

- [ ] **Step 2: Run the new tests to verify the current route tree fails**

Run:

```bash
npm run test -- tests/route-redirects.test.tsx
```

Expected: the tests fail because public routes still render and `/` is not session-aware.

- [ ] **Step 3: Add a session-aware root element and remove public imports/routes**

Add a small component in `main.tsx` or `components/RootRedirect.tsx`:

```tsx
function RootRedirect() {
  const { isAuthenticated, isLoading } = useAuth()
  if (isLoading) return <RouteLoadingState label="Memeriksa sesi..." />
  return <Navigate to={isAuthenticated ? "/admin" : "/admin/login"} replace />
}
```

Remove `PublicLayout` and all public page lazy imports/routes. Keep `/admin/login`, the protected admin tree, and legacy admin redirects. Add a wildcard redirect to `/` for old public paths and unknown paths if needed so the root resolver decides the destination.

- [ ] **Step 4: Replace protected-route loading markup with semantic tokens**

Use the shared route loading state with `role="status"`, `Spinner`, and `text-muted-foreground`; keep the current `location` state when navigating to login.

- [ ] **Step 5: Delete public page modules and pass the route tests**

Delete only the frontend public modules listed in the file map. Run:

```bash
npm run test -- tests/route-redirects.test.tsx
```

Expected: all route redirect tests pass and no public JSX is imported by `main.tsx`.

- [ ] **Step 6: Commit route cleanup**

```bash
git add systems/ppid/web/src/main.tsx systems/ppid/web/src/components/ProtectedRoute.tsx systems/ppid/web/src/layouts/PublicLayout.tsx systems/ppid/web/src/pages/public systems/ppid/web/tests/route-redirects.test.tsx
git commit -m "feat: make PPID frontend admin-only"
```

### Task 3: Build the reusable admin shell and shared presentation components

**Files:**
- Modify: `systems/ppid/web/src/layouts/LayoutSidebar.tsx`
- Modify: `systems/ppid/web/src/components/app-sidebar.tsx`
- Modify: `systems/ppid/web/src/components/StatusBadge.tsx` or replace it with `src/components/admin/status-badge.tsx`
- Create: `systems/ppid/web/src/components/admin/page-header.tsx`
- Create: `systems/ppid/web/src/components/admin/status-badge.tsx`
- Create: `systems/ppid/web/src/components/admin/collection-shell.tsx`
- Create: `systems/ppid/web/src/components/admin/metadata-card.tsx`
- Test: `systems/ppid/web/tests/admin-components.test.tsx`

**Interfaces:**
- `PageHeader({ eyebrow?, title, description?, actions? })` renders a consistent heading group.
- `AdminStatusBadge({ kind, status })` maps `pending`, `approved`, `rejected`, and `responded` to semantic Badge variants and accessible text.
- `CollectionShell({ toolbar, children, loading, empty, error, pagination })` owns the shared collection surface but accepts page-specific table/card content.
- `MetadataCard({ title, description?, children })` renders a full shadcn Card composition for detail sections.

- [ ] **Step 1: Write shared component tests**

Cover status labels/variants, page heading semantics, and collection state precedence:

```tsx
it("renders an approved application as a semantic badge", () => {
  render(<AdminStatusBadge kind="application" status="approved" />)
  expect(screen.getByText("Disetujui")).toHaveAttribute("data-slot", "badge")
})

it("renders an empty state instead of the collection content", () => {
  render(<CollectionShell toolbar={<div>Toolbar</div>} loading={false} empty={<div>Belum ada data</div>} error={null} pagination={null}>
    <div>Rows</div>
  </CollectionShell>)
  expect(screen.getByText("Belum ada data")).toBeInTheDocument()
  expect(screen.queryByText("Rows")).not.toBeInTheDocument()
})
```

- [ ] **Step 2: Run tests to verify the shared components are absent or fail**

```bash
npm run test -- tests/admin-components.test.tsx
```

Expected: the new imports/components fail before implementation.

- [ ] **Step 3: Implement shared components with shadcn composition**

Use `CardHeader`/`CardTitle`/`CardDescription`/`CardContent`, `Badge`, `Empty`, `Alert`, `Skeleton`, `Pagination`, and `Separator`. Use `cn()` for variants. Do not add raw `bg-blue-*`, `text-slate-*`, or `space-y-*` classes. Use `gap-*` stacks and `size-*` for equal dimensions.

- [ ] **Step 4: Refactor the sidebar and shell**

Keep current navigation URLs and active-group behavior, but replace local color overrides with semantic tokens. Use a 1280 px content wrapper with 24 px desktop and 16 px mobile gutters. Keep the account menu and logout action in the footer. Ensure `BreadcrumbLink`, `SidebarMenuButton`, `DropdownMenuTrigger`, and other Radix triggers use `asChild`.

- [ ] **Step 5: Pass shared component tests and run the shell checks**

```bash
npm run test -- tests/admin-components.test.tsx
npm run lint
npm run typecheck
```

Expected: shared tests and all static checks pass.

- [ ] **Step 6: Commit the admin shell**

```bash
git add systems/ppid/web/src/layouts/LayoutSidebar.tsx systems/ppid/web/src/components/app-sidebar.tsx systems/ppid/web/src/components/admin systems/ppid/web/src/components/StatusBadge.tsx systems/ppid/web/tests/admin-components.test.tsx
git commit -m "feat: add PPID admin shell primitives"
```

### Task 4: Redesign login and dashboard surfaces

**Files:**
- Modify: `systems/ppid/web/src/pages/loginPage.tsx`
- Modify: `systems/ppid/web/src/pages/admin/AdminDashboardPage.tsx`
- Test: existing dashboard/login tests and `systems/ppid/web/tests/admin-components.test.tsx` where state coverage belongs

**Interfaces:**
- Login continues to call `useAuth().login(username, password)` and navigate to the protected `from` pathname or `/admin`.
- Dashboard continues to call `/api/admin/dashboard/summary`, `/activity?days=30`, and `/recent?limit=5` with existing response types.

- [ ] **Step 1: Add focused tests for login and dashboard states**

Extend `tests/route-redirects.test.tsx` or create a focused page test only if the existing route helper cannot cover the state. Add tests for invalid username/password, API error alert, disabled submitting button, dashboard loading skeleton, recent empty state, and retryable dashboard error. Mock API calls at the existing `apiFetch` boundary; do not alter production response shapes.

- [ ] **Step 2: Refactor login using Field primitives**

Use `Card`, `FieldGroup`, `Field`, `FieldLabel`, `FieldDescription`, `Input`, `Alert`, `Button`, `Spinner`, and Lucide icons. Keep `autoComplete`, password reveal behavior, zod schema, and destination restoration. Remove the public “Kembali ke Beranda” link. Use the existing PPID logo inside the institutional identity block.

- [ ] **Step 3: Refactor dashboard with semantic cards and state components**

Keep all current API effects and chart data mapping. Add `PageHeader`, structured metric `Card`s, `Skeleton` for loading, `Alert` for retry, `Empty` for no recent requests, `Badge` for statuses, and responsive spacing. Replace gradient or raw color classes with PPID semantic tokens.

- [ ] **Step 4: Run focused tests and static checks**

```bash
npm run test -- tests/route-redirects.test.tsx tests/admin-components.test.tsx
npm run lint
npm run typecheck
```

Expected: login/dashboard behavior remains covered and all checks pass.

- [ ] **Step 5: Commit login and dashboard**

```bash
git add systems/ppid/web/src/pages/loginPage.tsx systems/ppid/web/src/pages/admin/AdminDashboardPage.tsx systems/ppid/web/tests
git commit -m "feat: redesign PPID login and dashboard"
```

### Task 5: Redesign application/objection collections and detail workflows

**Files:**
- Modify: `systems/ppid/web/src/pages/admin/AdminApplicationsPage.tsx`
- Modify: `systems/ppid/web/src/pages/admin/AdminObjectionsPage.tsx`
- Modify: `systems/ppid/web/src/pages/admin/AdminApplicationDetailPage.tsx`
- Modify: `systems/ppid/web/src/pages/admin/AdminObjectionDetailPage.tsx`
- Modify: `systems/ppid/web/src/components/ui/dialog.tsx` only if required for accessible titles/semantic tokens
- Test: `systems/ppid/web/tests/route-redirects.test.tsx` and `systems/ppid/web/tests/admin-components.test.tsx`

**Interfaces:**
- Collection pages retain `mode`, URL search parameters, `PAGE_SIZE`, API query strings, pagination callbacks, and detail links.
- Detail pages retain their current API endpoints, mutation bodies, download behavior, status transitions, and back-link selection.

- [ ] **Step 1: Add regression tests around current collection/detail behavior**

Cover queue/history status query values, search submission resetting page to 1, detail links, download endpoint calls, approve/reject payloads, and objection response payloads using the React/jsdom harness and small API mocks.

- [ ] **Step 2: Refactor application and objection list pages to `CollectionShell`**

Keep table column data and API logic. Move shared search/pagination/loading/error/empty framing into `CollectionShell`. Use semantic `Input`, `Button`, `Table`, `Badge`, `Empty`, `Alert`, and `Skeleton`. Preserve every current Indonesian label and query string. Use desktop rows plus a mobile card rendition with the same essential fields and detail action.

- [ ] **Step 3: Refactor detail pages to `PageHeader` and `MetadataCard`**

Keep data-fetch and mutation handlers intact. Use `MetadataCard` for applicant/request metadata, a document list with explicit download buttons, and a separate action card. Use `DialogHeader`, `DialogTitle`, and `DialogDescription` for every decision dialog. Use `Field`/`Textarea` for rejection and response text, including invalid state and pending `Spinner`.

- [ ] **Step 4: Verify behavior and visual rules**

Run the focused admin tests, then inspect the changed files for raw palette classes and forbidden spacing patterns:

```bash
npm run test -- tests
rg -n "bg-(blue|red|slate|sky|emerald|amber)-|text-(blue|red|slate|sky|emerald|amber)-|space-[xy]-" src/pages src/layouts src/components --glob '*.tsx'
```

Expected: tests pass; remaining raw color/space matches are limited to non-visual data or intentionally exempted third-party code, and are removed from redesigned page components.

- [ ] **Step 5: Commit collections and details**

```bash
git add systems/ppid/web/src/pages/admin systems/ppid/web/src/components/ui/dialog.tsx systems/ppid/web/tests
git commit -m "feat: redesign PPID admin workflows"
```

### Task 6: Full verification and responsive QA

**Files:**
- Modify: any implementation files required by verification findings
- Test: `systems/ppid/web/tests/route-redirects.test.tsx`, `systems/ppid/web/tests/admin-components.test.tsx`, all existing web tests

- [ ] **Step 1: Run the complete package checks**

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

Expected: all commands exit successfully.

- [ ] **Step 2: Start the Vite app for browser QA**

Run the existing development command from `systems/ppid/web`:

```bash
npm run dev -- --host 0.0.0.0
```

Use the configured local browser-testing workflow to inspect `/`, `/admin/login`, `/admin`, both collection modes, and both detail pages at mobile, tablet, and desktop widths. Verify there is no public page flash, no unintended horizontal overflow, and no hidden primary action.

- [ ] **Step 3: Fix only verified regressions**

For each failure, reproduce it in the smallest relevant test or browser viewport, patch the responsible component, and rerun the focused check before the full suite. Keep API calls and state transitions unchanged.

- [ ] **Step 4: Perform final design-system audit**

Review `src/index.css` and all redesigned page/component files against `ppid.design.md`: Inter, color tokens, 4/8 px radii, 8 px spacing rhythm, 1280 px container, 24/16 px gutters, low-contrast borders, minimal elevation, badge pills, responsive tables/cards, and WCAG-visible focus states.

- [ ] **Step 5: Commit final verification fixes**

```bash
git add systems/ppid/web
git commit -m "chore: verify PPID admin redesign"
```
