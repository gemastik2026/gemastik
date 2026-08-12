# Platform and Institution Summary Visual Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with verification checkpoints.

**Goal:** Make Platform and institution summary pages share the institution visual language and render correctly scoped recent activity, including Platform-wide owner labels.

**Architecture:** Introduce presentation-only summary primitives for metric cards and recent activity, plus a small shared data contract in `lib/management`. Extend the Platform dashboard service with an independently loaded, server-authorized activity feed; keep workspace activity membership-scoped and normalize it into the shared contract. Replace the Platform dark callout and both pages’ duplicated card/list markup with the shared primitives.

**Tech Stack:** Next.js 16, React 19, TypeScript, Tailwind CSS v4 utility classes, lucide-react, Supabase server/admin clients, Vitest, Testing Library.

## Global Constraints

- The institution summary is the visual reference for both summary pages.
- The dark **Pusat kendali Platform** panel is removed and is not replaced by another dark callout.
- Platform activity contains the latest eight events across Platform (`institution_id = null`) and every institution; workspace activity remains scoped to the verified current institution.
- Platform rows show `Platform`, the canonical institution name, or `Instansi tidak tersedia`; workspace rows omit owner labels.
- Activity ordering is `created_at` descending, then `id` descending.
- No audit schema, audit creation, runtime composition, authorization boundary, or sensitive metadata exposure changes.
- Empty activity and unavailable activity are distinct localized states.
- Layouts remain responsive, accessible, and free of horizontal scrolling.

---

### Task 1: Add shared summary contracts and presentation primitives

**Files:**
- Create: `systems/platform/web/lib/management/summary.ts`
- Create: `systems/platform/web/components/admin/summary-metric-card.tsx`
- Create: `systems/platform/web/components/admin/recent-activity.tsx`
- Test: `systems/platform/web/tests/components/summary-components.test.tsx`

**Interfaces:**
- `SummaryActivityItem`: `{ id: number; action: string; objectType: string; result: string; createdAt: string; ownerLabel?: string }`.
- `SummaryActivityState`: `{ status: "loaded"; items: SummaryActivityItem[] } | { status: "unavailable" }`.
- `SummaryMetricCard({ title, icon, values })` accepts `Array<[string, number | null]>` and displays `—` for null.
- `RecentActivity({ activity, showOwner })` renders the shared heading/list, status badge, Indonesian `Asia/Jakarta` timestamps, owner labels when requested, and distinct empty/unavailable states.

- [ ] **Step 1: Write failing component tests**

```tsx
it("renders shared metric values and an em dash for unavailable counts", () => {
  render(<SummaryMetricCard title="MCP" icon={PlugZap} values={[["Sehat", 2], ["Tidak pasti", null]]} />);
  expect(screen.getByText("Sehat")).toBeInTheDocument();
  expect(screen.getByText("2")).toBeInTheDocument();
  expect(screen.getByText("—")).toBeInTheDocument();
});

it("renders owner labels for Platform activity and a distinct empty state", () => {
  render(<RecentActivity showOwner activity={{ status: "loaded", items: [{ id: 1, action: "knowledge.published", objectType: "knowledge_source", result: "success", createdAt: "2026-08-12T07:13:57.000Z", ownerLabel: "PPID" }] }} />);
  expect(screen.getByText("PPID")).toBeInTheDocument();
  expect(screen.getByText(/12 Agu 2026/)).toBeInTheDocument();
  const { unmount } = render(<RecentActivity activity={{ status: "loaded", items: [] }} />);
  expect(screen.getByText("Belum ada aktivitas terbaru.")).toBeInTheDocument();
  unmount();
});

it("does not render an owner label for workspace activity", () => {
  render(<RecentActivity activity={{ status: "loaded", items: [{ id: 2, action: "agent.updated", objectType: "agent", result: "success", createdAt: "2026-08-12T07:13:57.000Z", ownerLabel: "PPID" }] }} />);
  expect(screen.queryByText("PPID")).not.toBeInTheDocument();
});

it("renders unavailable activity separately from empty activity", () => {
  render(<RecentActivity activity={{ status: "unavailable" }} />);
  expect(screen.getByText("Aktivitas terbaru tidak dapat dimuat.")).toBeInTheDocument();
  expect(screen.queryByText("Belum ada aktivitas terbaru.")).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run the focused component test to verify it fails**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/summary-components.test.tsx`

Expected: FAIL because the shared contract and components do not exist yet.

- [ ] **Step 3: Implement the shared contract and components**

Use the existing `Card`, `StatusBadge`, management border/radius classes, and `Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "medium", timeZone: "Asia/Jakarta" })`. Keep the shared components presentation-only; they must not query Supabase or derive owner scope.

- [ ] **Step 4: Run the focused component test to verify it passes**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/summary-components.test.tsx`

Expected: PASS.

### Task 2: Extend Platform dashboard data with cross-owner activity

**Files:**
- Modify: `systems/platform/web/lib/platform/dashboard.ts`
- Test: `systems/platform/web/tests/unit/platform-dashboard.test.ts`

**Interfaces:**
- `PlatformDashboardData.activity: SummaryActivityState` with Platform activity items carrying a required `ownerLabel`.
- `createPlatformDashboardService` accepts `loadActivity?: () => Promise<PlatformActivityRow[] | null>` for isolated tests; `null` maps to `{ status: "unavailable" }`.
- Default loader queries the latest eight safe audit columns, resolves unique non-null institution IDs in one bounded lookup, and maps unresolved IDs to `Instansi tidak tersedia`.

- [ ] **Step 1: Extend service tests with failing activity cases**

```ts
it("returns latest cross-owner activity with Platform and institution owner labels", async () => {
  const dashboard = createPlatformDashboardService({
    authorize: vi.fn(), count: async () => 0, now: () => new Date("2026-08-12T10:00:00.000Z"),
    loadActivity: async () => [
      { id: 2, institutionId: null, action: "platform.updated", objectType: "platform", result: "success", createdAt: "2026-08-12T09:00:00.000Z", ownerLabel: "Platform" },
      { id: 1, institutionId: "institution-a", action: "knowledge.published", objectType: "knowledge_source", result: "success", createdAt: "2026-08-12T08:00:00.000Z", ownerLabel: "PPID A" },
    ],
  });
  await expect(dashboard(actor)).resolves.toMatchObject({ activity: { status: "loaded", items: [{ ownerLabel: "Platform" }, { ownerLabel: "PPID A" }] } });
});

it("keeps metrics available when the Platform activity query is unavailable", async () => {
  const dashboard = createPlatformDashboardService({ authorize: vi.fn(), count: async () => 1, now: () => new Date(), loadActivity: async () => null });
  await expect(dashboard(actor)).resolves.toMatchObject({ institutions: { total: 1 }, activity: { status: "unavailable" } });
});
```

Update the existing aggregate expectation to include `{ activity: { status: "loaded", items: [] } }` and inject `loadActivity: async () => []` so the test never reaches Supabase.

- [ ] **Step 2: Run the Platform service tests to verify the new cases fail**

Run: `npm test --workspace @gemastik/platform-web -- tests/unit/platform-dashboard.test.ts`

Expected: FAIL because the dashboard data contract has no activity field and the loader dependency is not implemented.

- [ ] **Step 3: Implement the server-side activity loader and independent state**

Authorize before any query. Select only `id,institution_id,action,object_type,result,created_at`, order by `created_at` and `id` descending, limit to eight, collect unique institution IDs, load `id,name` for those IDs, and map null/unresolved owners safely. Catch activity and institution lookup failures to return `null`; do not include metadata, actor details, object IDs, URLs, or raw errors in the dashboard view model. Run the metric and activity promises independently so an activity failure does not erase metric counts.

- [ ] **Step 4: Run the Platform service tests to verify they pass**

Run: `npm test --workspace @gemastik/platform-web -- tests/unit/platform-dashboard.test.ts`

Expected: PASS.

### Task 3: Reuse shared cards and activity in the workspace summary

**Files:**
- Modify: `systems/platform/web/lib/workspace/overview.ts`
- Modify: `systems/platform/web/components/admin/workspace-overview.tsx`
- Modify: `systems/platform/web/tests/unit/workspace-summary.test.ts`
- Modify: `systems/platform/web/tests/components/workspace-overview.test.tsx`

**Interfaces:**
- `WorkspaceOverviewViewModel.activity` becomes `SummaryActivityItem[]` without metadata.
- Workspace data loading keeps the verified institution filter and selects only displayed audit columns.
- `WorkspaceOverview` uses `SummaryMetricCard` and `RecentActivity` with `showOwner={false}`.

- [ ] **Step 1: Add failing assertions for shared markup and metadata-free activity**

```tsx
expect(screen.getAllByTestId("summary-metric-card")).toHaveLength(3);
expect(screen.getByRole("heading", { name: "Aktivitas terbaru" })).toBeInTheDocument();
expect(screen.queryByText("PPID", { selector: "[data-owner-label]" })).not.toBeInTheDocument();
```

Add a service assertion that `view.activity[0]` equals only `{ id, action, objectType, result, createdAt }`, and keep the existing institution `.eq("institution_id", institutionId)` query assertion.

- [ ] **Step 2: Run the workspace tests to verify they fail**

Run: `npm test --workspace @gemastik/platform-web -- tests/unit/workspace-summary.test.ts tests/components/workspace-overview.test.tsx`

Expected: FAIL because the component still has a private CountCard and activity metadata is still carried.

- [ ] **Step 3: Implement workspace normalization and shared rendering**

Remove the local `CountCard`, remove `metadata` from the workspace summary audit select and view model, pass the three existing count groups to `SummaryMetricCard`, and render `RecentActivity` after the metric grid. Preserve onboarding, operational blockers, and `StatusBadge` behavior.

- [ ] **Step 4: Run the workspace tests to verify they pass**

Run: `npm test --workspace @gemastik/platform-web -- tests/unit/workspace-summary.test.ts tests/components/workspace-overview.test.tsx`

Expected: PASS.

### Task 4: Replace Platform’s visual layout and dark control panel

**Files:**
- Modify: `systems/platform/web/components/platform/platform-dashboard.tsx`
- Modify: `systems/platform/web/tests/unit/platform-dashboard.test.ts`
- Create or modify: `systems/platform/web/tests/components/platform-dashboard.test.tsx`

**Interfaces:**
- `PlatformDashboard` renders the existing header and four `SummaryMetricCard` instances followed by `RecentActivity showOwner`.
- No `Pusat kendali Platform`, `Kelola instansi`, or `Lihat kesehatan platform` callout is rendered on the summary route.

- [ ] **Step 1: Write failing Platform component assertions**

```tsx
render(<PlatformDashboard data={fixtureWithLoadedActivity} />);
expect(screen.getAllByTestId("summary-metric-card")).toHaveLength(4);
expect(screen.getByRole("heading", { name: "Aktivitas terbaru" })).toBeInTheDocument();
expect(screen.getByText("PPID A")).toBeInTheDocument();
expect(screen.queryByText("Pusat kendali Platform")).not.toBeInTheDocument();
```

- [ ] **Step 2: Run the Platform component test to verify it fails**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/platform-dashboard.test.tsx`

Expected: FAIL because the Platform page still uses its private MetricCard and dark control panel.

- [ ] **Step 3: Implement the shared Platform layout**

Remove `ArrowRight`, `Button`, `Link`, and the private `MetricCard`. Use the shared metric cards with the agreed label/value pairs, retain the generated timestamp, and render the shared activity section. Use the workspace white bordered surfaces and existing responsive grid classes.

- [ ] **Step 4: Run the affected component and service tests**

Run: `npm test --workspace @gemastik/platform-web -- tests/components/summary-components.test.tsx tests/components/platform-dashboard.test.tsx tests/components/workspace-overview.test.tsx tests/unit/platform-dashboard.test.ts tests/unit/workspace-summary.test.ts`

Expected: PASS.

### Task 5: Run project verification and commit the implementation

**Files:**
- Modify: any implementation/test files from Tasks 1–4 only.

- [ ] **Step 1: Run lint and typecheck**

Run: `npm run lint --workspace @gemastik/platform-web` and `npm run typecheck --workspace @gemastik/platform-web`

Expected: PASS with no new diagnostics.

- [ ] **Step 2: Run the full unit/component suite**

Run: `npm test --workspace @gemastik/platform-web`

Expected: PASS.

- [ ] **Step 3: Run the production build**

Run: `npm run build --workspace @gemastik/platform-web`

Expected: PASS; if the environment blocks package/network access, report that exact external blocker rather than changing dependencies.

- [ ] **Step 4: Inspect the diff and verify no sensitive fields leaked**

Run: `git diff --check`, `git diff --stat`, and `rg -n 'metadata|object_id|endpoint|credential' systems/platform/web/components/admin/recent-activity.tsx systems/platform/web/components/platform/platform-dashboard.tsx systems/platform/web/components/admin/workspace-overview.tsx`

Expected: no sensitive audit fields are selected or rendered by the summary components.

- [ ] **Step 5: Commit the implementation**

```bash
git add systems/platform/web/lib/management/summary.ts systems/platform/web/components/admin/summary-metric-card.tsx systems/platform/web/components/admin/recent-activity.tsx systems/platform/web/lib/platform/dashboard.ts systems/platform/web/lib/workspace/overview.ts systems/platform/web/components/admin/workspace-overview.tsx systems/platform/web/components/platform/platform-dashboard.tsx systems/platform/web/tests
git commit -m "feat: align platform and workspace summaries"
```
