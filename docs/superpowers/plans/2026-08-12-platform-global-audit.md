# Platform Global Audit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `/platform/audit` as a Platform-wide audit explorer with owner filtering while preserving the verified institution-only scope of workspace audit pages.

**Architecture:** Reuse the existing audit service, filters, table, metadata sheet, empty states, and cursor pagination. Add a separate server-side Platform reader backed by the administrative Supabase client, normalize owner filters with the existing `ResourceOwnerFilter` contract, and resolve institution names server-side. Wire the new reader into a Platform route and pass an explicit Platform mode to shared audit presentation components; workspace calls continue through the existing tenant reader and never render owner controls.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Supabase JS, Base UI/shadcn primitives, Tailwind utility classes, Vitest, Playwright.

## Global Constraints

- `/platform/audit` requires a verified enabled `platform_admin` before any cross-owner query.
- `/workspace/[institutionSlug]/audit` derives its only `institution_id` from the verified active institution-admin membership.
- Browser owner IDs, hidden fields, route slugs, and query filters are never authorization context.
- Platform-owned events use `institution_id IS NULL`; institution-owned events use an exact validated institution ID.
- Unknown owner filter values normalize to the safe all-owner Platform view and never become raw PostgREST expressions.
- Audit metadata passes through the existing recursive sanitizer; credentials, prompts, transcripts, document content, endpoints, and raw errors never reach the UI.
- Use `systems/platform/web/atlassian.design.md` through the existing `management-theme` tokens and shared primitives: white canvas, `#101214` ink, `#dddee1` hairlines, `#1868db` action/link blue, 20px content cards, pill buttons/chips, and accessible text states.
- Do not add an audit schema migration, alter audit creation/retention, or broaden workspace RLS policies.
- Run commands from `systems/platform/web`; use `apply_patch` for source edits and follow red-green-refactor for each behavior.

## File Map

- Modify `systems/platform/web/lib/audit/service.ts` to expose the Platform reader, owner option contract, owner normalization, Platform query, and optional owner labels on audit items.
- Create `systems/platform/web/tests/unit/platform-audit.test.ts` for Platform authorization, owner normalization, owner labels, query dependencies, and workspace-scope regressions.
- Modify `systems/platform/web/components/admin/resource-owner-filter.tsx` to support audit-specific labels without changing existing collection defaults.
- Modify `systems/platform/web/components/audit/audit-filters.tsx`, `audit-active-filters.tsx`, `audit-table.tsx`, and `audit-workspace.tsx` to support explicit Platform mode while keeping workspace markup unchanged by default.
- Modify `systems/platform/web/tests/components/audit-table.test.tsx` and create `systems/platform/web/tests/components/audit-workspace.test.tsx` for Platform-only owner controls, owner labels, active chips, mobile cards, and workspace omission.
- Create `systems/platform/web/app/(management)/platform/audit/page.tsx` as the authenticated Platform route.
- Modify `systems/platform/web/components/admin/admin-shell.tsx`, `components/admin/breadcrumbs.tsx`, and `tests/components/admin-shell.test.tsx` for navigation and breadcrumb coverage.
- Extend `systems/platform/web/tests/integration/audit-access.test.ts` only if a concrete authenticated Platform read assertion can run with the existing fixture; otherwise keep the existing tenant RLS proof unchanged and cover Platform scope through the injected service tests.
- Add or update `systems/platform/web/tests/e2e/management-accessibility.spec.ts` and `management-visual.spec.ts` only for the new route’s authenticated accessibility, responsive, and visual checks.

---

### Task 1: Define and implement the server-side Platform audit reader

**Files:**
- Modify: `systems/platform/web/lib/audit/service.ts`
- Create: `systems/platform/web/tests/unit/platform-audit.test.ts`
- Modify: `systems/platform/web/tests/unit/audit-sanitize.test.ts`

**Interfaces:**
- `AuditListItem` gains `ownerLabel?: string`; existing workspace callers continue receiving `undefined`.
- Export `type AuditOwnerOption = { value: string; label: string }` for institution options. The `platform` sentinel is rendered by the filter component and is not included in this institution-only list.
- Export `type PlatformAuditData = { page: CursorPage<AuditListItem>; ownerFilter: ResourceOwnerFilter; ownerOptions: AuditOwnerOption[] }`.
- Export `type PlatformAuditReaderDependencies = { authorize: (actor: VerifiedActor) => void; loadOwnerOptions: () => Promise<AuditOwnerOption[]>; query: (filters: ParsedFilters & { ownerFilter: ResourceOwnerFilter }) => Promise<CursorPage<AuditListItem>> }`.
- Export `createPlatformAuditReader(dependencies: PlatformAuditReaderDependencies)` returning `(actor: VerifiedActor, input: Record<string, string | string[] | undefined>) => Promise<PlatformAuditData>`.
- Export `listPlatformAuditEvents` using `authorizePlatform`, `loadPlatformAuditOwnerOptions`, and `queryPlatformAudit` defaults.
- Export `normalizePlatformAuditOwnerFilter(filter: ResourceOwnerFilter, options: AuditOwnerOption[]): ResourceOwnerFilter`; preserve `{ kind: "all" }` and `{ kind: "platform" }`, keep an institution filter only when its ID is present in `options`, and normalize an unknown institution ID to `{ kind: "all" }`.

- [ ] **Step 1: Write the failing service tests.** Add tests with a real `VerifiedActor` fixture and injected dependencies:

```ts
import type { VerifiedActor } from "@/lib/auth/types";

const institutionId = "00000000-0000-4000-8000-000000000010";
const platformActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};
const tenantActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000002",
  email: "tenant@example.test",
  displayName: "Tenant Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: "guard-institution",
    institutionSlug: "ppid",
    institutionName: "PPID",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

it("authorizes Platform before loading owners or querying events", async () => {
  const authorize = vi.fn(() => { throw new Error("forbidden"); });
  const loadOwnerOptions = vi.fn(async () => []);
  const query = vi.fn(async () => ({ items: [], previousCursor: null, nextCursor: null }));
  const reader = createPlatformAuditReader({ authorize, loadOwnerOptions, query });

  await expect(reader(platformActor, {})).rejects.toThrow("forbidden");
  expect(loadOwnerOptions).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it("passes all, Platform, and known institution owners to the query", async () => {
  const query = vi.fn(async () => ({ items: [], previousCursor: null, nextCursor: null }));
  const reader = createPlatformAuditReader({
    authorize: vi.fn(),
    loadOwnerOptions: async () => [{ value: institutionId, label: "PPID A" }],
    query,
  });

  await reader(platformActor, {});
  await reader(platformActor, { owner: "platform" });
  await reader(platformActor, { owner: institutionId });
  expect(query.mock.calls.map(([filters]) => filters.ownerFilter)).toEqual([
    { kind: "all" },
    { kind: "platform" },
    { kind: "institution", institutionId },
  ]);
});

it("normalizes malformed and unknown owner values to all owners", async () => {
  const query = vi.fn(async () => ({ items: [], previousCursor: null, nextCursor: null }));
  const reader = createPlatformAuditReader({
    authorize: vi.fn(),
    loadOwnerOptions: async () => [{ value: institutionId, label: "PPID A" }],
    query,
  });

  await reader(platformActor, { owner: "not-an-owner" });
  await reader(platformActor, { owner: "00000000-0000-4000-8000-000000000099" });
  expect(query.mock.calls.every(([filters]) => filters.ownerFilter.kind === "all")).toBe(true);
});

it("drops owner input before the workspace query contract", async () => {
  const query = vi.fn(async () => ({ items: [], previousCursor: null, nextCursor: null }));
  await createTenantAuditReader({ query })(tenantActor, "ppid", { owner: "platform" });
  expect(query).toHaveBeenCalledWith(expect.not.objectContaining({ owner: expect.anything(), ownerFilter: expect.anything() }));
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ institutionId: "guard-institution" }));
});
```

- [ ] **Step 2: Run the focused tests and confirm the expected red state.**

Run:

```bash
npm test -- --run tests/unit/platform-audit.test.ts tests/unit/audit-sanitize.test.ts
```

Expected: FAIL because the Platform reader, owner option type, and optional owner projection do not yet exist; existing tenant tests should continue to identify the current reader behavior rather than fail from a fixture typo.

- [ ] **Step 3: Implement the reader contract and normalization.** Export the types and factory above. Parse `input.owner` with the existing `parseResourceOwnerFilter`; load owner options after authorization; normalize unknown institution IDs against the loaded options; and pass the normalized `ownerFilter` to the query dependency. In `createTenantAuditReader`, destructure and discard the parsed owner filter before invoking the tenant query so owner input cannot enter the workspace query contract.

- [ ] **Step 4: Implement the default owner-options and Platform query functions.** `loadPlatformAuditOwnerOptions` must use `createAdminSupabase().from("institutions").select("id,name")`, map `{ value: id, label: name }`, and sort with `new Intl.Collator("id").compare`; any Supabase failure becomes the safe `Audit tidak dapat dimuat.` error. `queryPlatformAudit` must use the admin client and select only `id,institution_id,action,object_type,object_id,result,created_at,metadata,profiles(display_name,email)`, order by `created_at` descending then `id` descending, and limit to `filters.limit + 1`. Apply `.is("institution_id", null)` for Platform, `.eq("institution_id", id)` for an institution, and no owner predicate for all. Reuse the existing actor/date/action/object/result predicates, cursor expression, `cursorPage`, and metadata sanitizer. Resolve unique non-null event institution IDs with one `institutions.select("id,name").in("id", ids)` lookup; map null to `Platform`, known rows to their name, and missing rows to `Instansi tidak tersedia` without exposing the missing UUID. Query errors also become the same safe error.

- [ ] **Step 5: Add owner-label assertions and run the green cycle.** Extend `toAuditListItem` tests with a null-owner Platform label, a canonical institution label, an unresolved fallback, and sanitized metadata. Run:

```bash
npm test -- --run tests/unit/platform-audit.test.ts tests/unit/audit-sanitize.test.ts
npm run typecheck
```

Expected: PASS with no new type errors. Commit as `feat: add platform audit reader`.

### Task 2: Extend the shared audit presentation for Platform ownership

**Files:**
- Modify: `systems/platform/web/components/admin/resource-owner-filter.tsx`
- Modify: `systems/platform/web/components/audit/audit-filters.tsx`
- Modify: `systems/platform/web/components/audit/audit-active-filters.tsx`
- Modify: `systems/platform/web/components/audit/audit-table.tsx`
- Modify: `systems/platform/web/components/audit/audit-workspace.tsx`
- Modify: `systems/platform/web/tests/components/audit-table.test.tsx`
- Create: `systems/platform/web/tests/components/audit-workspace.test.tsx`

**Interfaces:**
- `ResourceOwnerFilter` accepts optional `label?: string` and `allLabel?: string`, defaulting to its current `Pemilik` and `Semua` copy for existing collections. Audit mode passes `label="Pemilik aktivitas"` and `allLabel="Semua pemilik"`.
- `AuditFilters` accepts `ownerOptions?: AuditOwnerOption[]` and includes the current `owner` in its values type. It renders `ResourceOwnerFilter` only when `ownerOptions` is provided.
- `AuditActiveFilters` accepts `valueLabels?: Record<string, string>` and uses `valueLabels[owner]` for the owner chip while preserving raw values for existing filters.
- `AuditTable` accepts `showOwner?: boolean`; when true it adds a `Pemilik` desktop column and a labeled owner row on mobile. It renders the existing action/object/result/metadata fields unchanged.
- `AuditWorkspace` accepts `scope: "platform" | "workspace"`, optional `ownerOptions`, and the current owner-bearing filter values. It passes `showOwner={scope === "platform"}` to the table and filter components; the default workspace path contains no owner control or owner cell.

- [ ] **Step 1: Write failing component tests.** Add one Platform render and one workspace render:

```tsx
const event = {
  id: 42,
  actorId: "00000000-0000-4000-8000-000000000010",
  actorName: "Admin PPID",
  actorEmail: "admin@example.go.id",
  action: "agent.updated",
  objectType: "agent",
  objectId: "agent-1",
  result: "success",
  createdAt: "2026-07-19T10:00:00.000Z",
  metadata: { status: "draft" },
};

it("renders the Platform owner filter, owner column, and owner label", () => {
  render(<AuditWorkspace
    scope="platform"
    filters={{ owner: institutionId }}
    ownerOptions={[{ value: institutionId, label: "PPID A" }]}
    events={[{ ...event, ownerLabel: "PPID A" }]}
    previousCursor={null}
    nextCursor={null}
    pathname="/platform/audit"
    current={{ owner: institutionId }}
  />);
  expect(screen.getByLabelText("Pemilik aktivitas")).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "Pemilik" })).toBeInTheDocument();
  expect(screen.getAllByText("PPID A").length).toBeGreaterThanOrEqual(2);
});

it("does not render Platform owner controls for workspace audit", () => {
  render(<AuditWorkspace
    scope="workspace"
    filters={{}}
    events={[event]}
    previousCursor={null}
    nextCursor={null}
    pathname="/workspace/ppid/audit"
    current={{}}
  />);
  expect(screen.queryByLabelText("Pemilik aktivitas")).not.toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Pemilik" })).not.toBeInTheDocument();
});
```

Add an active-chip assertion that `owner=000...` displays `PPID A`, removes `owner`, and removes `cursor` from its link. Add an empty/filter-empty assertion to preserve the current Indonesian states.

- [ ] **Step 2: Run component tests to verify the red state.**

Run:

```bash
npm test -- --run tests/components/audit-table.test.tsx tests/components/audit-workspace.test.tsx
```

Expected: FAIL because the shared components do not accept Platform mode or render owner controls/cells.

- [ ] **Step 3: Implement optional owner presentation.** Thread `ownerOptions`, `showOwner`, and `valueLabels` through the existing composition. Keep `AuditTable`’s `aria-label="Audit aktivitas"`, metadata buttons, Indonesian date formatter, and mobile/desktop responsive split. Add `ownerLabel` as plain text and use the existing `StatusBadge`/management tokens; do not introduce local colors, shadows, custom font declarations, or new card radii.

- [ ] **Step 4: Update the owner filter control and active-chip labels.** Preserve all current collection callers by defaulting `ResourceOwnerFilter` to its existing labels. In audit mode render `Semua pemilik`, `Platform`, and the sorted institution options. Build the active chip display map from the option list plus `platform: "Platform"`; when removing a chip, use the existing `chipHref` behavior so the cursor is cleared.

- [ ] **Step 5: Run the green component cycle and inspect Atlassian rules.**

Run:

```bash
npm test -- --run tests/components/audit-table.test.tsx tests/components/audit-workspace.test.tsx
```

Expected: PASS, with workspace markup unchanged unless `scope="platform"` is supplied. Review the rendered class names against `atlassian.design.md`: management cards use hairline borders/20px radius, controls use the existing compact radius, buttons/chips remain pills, and no ad hoc hex or shadow is added. Commit as `feat: share platform owner audit presentation`.

### Task 3: Add the authenticated `/platform/audit` route and navigation

**Files:**
- Create: `systems/platform/web/app/(management)/platform/audit/page.tsx`
- Modify: `systems/platform/web/components/admin/admin-shell.tsx`
- Modify: `systems/platform/web/components/admin/breadcrumbs.tsx`
- Modify: `systems/platform/web/tests/components/admin-shell.test.tsx`
- Modify: `systems/platform/web/tests/e2e/management-accessibility.spec.ts`

**Interfaces:**
- The route accepts `searchParams: Promise<Record<string, string | string[] | undefined>>`, calls `requirePlatformAdmin()`, then calls `listPlatformAuditEvents(actor, raw)` before rendering.
- The route passes `scope="platform"`, `ownerOptions`, the page items/cursors, pathname `/platform/audit`, and a `current` map containing actor/action/object/result/start/end plus `owner` when the normalized filter is Platform or a known institution.
- `AdminShell`’s Platform navigation includes `{ label: "Audit", href: "/platform/audit", icon: ScrollText }`; its active-route matching marks only this route active.
- Platform breadcrumbs special-case `audit` to `{ href: "/platform/audit", label: "Audit" }` rather than treating it as an institution detail segment.

- [ ] **Step 1: Add failing route/navigation assertions.** Extend `tests/components/admin-shell.test.tsx` with `navigation.pathname = "/platform/audit"`, assert the Platform Audit link has `href="/platform/audit"` and `aria-current="page"`, then render a workspace audit pathname and assert its existing Audit link remains `/workspace/ppid/audit` while no `/platform/audit` link appears. Add a route contract test in `tests/unit/platform-audit-route.test.ts` that reads the page file and asserts it imports `requirePlatformAdmin`, `listPlatformAuditEvents`, and `AuditWorkspace` with `scope="platform"`.

- [ ] **Step 2: Run the focused tests and verify the red state.**

Run:

```bash
npm test -- --run tests/components/admin-shell.test.tsx tests/unit/platform-audit-route.test.ts
```

Expected: FAIL because the Platform navigation, breadcrumb branch, route file, and Platform audit composition are missing.

- [ ] **Step 3: Implement the route.** Build the current filter map from `parseAuditFilters(raw)` plus `ownerFilter` returned by `listPlatformAuditEvents`. Render:

```tsx
<div className="flex flex-col gap-6">
  <PageHeader title="Audit aktivitas" description="Riwayat baca-saja tindakan administratif di Platform dan seluruh instansi." />
  <AuditWorkspace
    scope="platform"
    filters={current}
    ownerOptions={result.ownerOptions}
    events={result.page.items}
    previousCursor={result.page.previousCursor}
    nextCursor={result.page.nextCursor}
    pathname="/platform/audit"
    current={current}
  />
</div>
```

Do not read owner scope from a client component or use `createServerSupabase` for the cross-owner event query; the service owns that boundary.

- [ ] **Step 4: Wire the shell and breadcrumbs.** Add `ScrollText` to Platform navigation, keep the existing workspace Audit entry, and add a breadcrumb branch for `/platform/audit`. Do not add an institution selector to either shell.

- [ ] **Step 5: Run tests and typecheck.**

Run:

```bash
npm test -- --run tests/components/admin-shell.test.tsx tests/unit/platform-audit-route.test.ts tests/components/audit-table.test.tsx tests/components/audit-workspace.test.tsx
npm run typecheck
```

Expected: PASS. Commit as `feat: add platform audit route`.

### Task 4: Verify security boundaries and responsive Atlassian presentation

**Files:**
- Modify: `systems/platform/web/tests/integration/audit-access.test.ts` only if the existing configured Supabase fixture can create a Platform-owned audit row and authenticate a Platform admin.
- Modify: `systems/platform/web/tests/e2e/management-accessibility.spec.ts`
- Modify: `systems/platform/web/tests/e2e/management-visual.spec.ts`
- Create: `systems/platform/web/tests/e2e/platform-audit.spec.ts` only if a focused authenticated spec is clearer than extending the existing management specs.

**Interfaces:**
- Integration coverage must prove tenant A cannot read tenant B’s audit row through the authenticated client, preserving the existing `institution_id` RLS assertion.
- Browser coverage uses the existing `platform-fixture` helpers and skips only when `platformE2EEnabled()` is false. It must exercise `/platform/audit` as a Platform admin and one `/workspace/<slug>/audit` route as a tenant admin.

- [ ] **Step 1: Add failing security/browser assertions before changing fixtures.** Add assertions that Platform sees the `Pemilik aktivitas` control and `Pemilik` table header, workspace does not, `Platform` appears for a null-owner row, and a long institution name does not make `document.documentElement.scrollWidth` exceed `window.innerWidth` at desktop width. Keep the existing axe route list entry for `/platform/audit` and add the route to the visual smoke list if the fixture can render it deterministically.

- [ ] **Step 2: Run targeted tests with the available environment.**

Run:

```bash
npm test -- --run tests/integration/audit-access.test.ts
npm run test:e2e -- tests/e2e/management-accessibility.spec.ts --grep "/platform/audit"
```

Expected: the tenant integration remains green; new browser assertions may be skipped when `RUN_PLATFORM_E2E` is not enabled and otherwise fail until the route/component wiring is complete.

- [ ] **Step 3: Seed only safe audit fixtures when required.** Use the existing fixture admin client to insert rows containing action/object/result and non-sensitive metadata, record cleanup IDs, and remove them in the fixture teardown. Include one `institution_id = null` row, one institution-owned row, and one second-institution row. Never insert credentials, prompts, transcripts, document bodies, endpoints, or raw tokens into the fixture.

- [ ] **Step 4: Verify desktop/mobile layout and visual contract.** At a 1440px desktop viewport and a 390px mobile viewport, confirm the Platform owner select, table/card owner labels, active filter chip, metadata sheet, pagination links, keyboard focus, and no document-level horizontal overflow. Check that the page uses white surfaces, hairline separators, 20px cards, compact controls, pill actions/chips, Inter/system management typography, and semantic status text from `atlassian.design.md`.

- [ ] **Step 5: Run the full verification suite.**

Run:

```bash
npm test
npm run lint
npm run typecheck
npm run build
git diff --check
```

Expected: all commands pass; no raw sensitive audit field appears in the Platform route/components; workspace audit tests still prove institution-derived scope. Commit any isolated test-only fixture correction as `test: verify platform global audit`.

## Plan Self-Review

- Spec coverage: service authorization, all/Platform/institution filters, canonical owner labels, unresolved fallback, stable cursor pagination, workspace scope, shared UI, Atlassian visual rules, accessibility, security, and verification are covered by Tasks 1–4.
- Placeholder scan: every implementation step names concrete files, interfaces, commands, expected results, and safe failure behavior.
- Type consistency: `PlatformAuditData.ownerFilter` uses the existing `ResourceOwnerFilter`; `AuditWorkspace` consumes `AuditOwnerOption[]`; `AuditListItem.ownerLabel` is optional so existing workspace and summary consumers remain valid.
- Scope check: no schema, audit-production, retention, or unrelated management redesign work is included.
