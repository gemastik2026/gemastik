# Firecrawl Administration UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Knowledge → Web Scraping with Configurations, Runs, and Results tabs, a bounded configuration wizard, run progress/cancellation, candidate previews/diffs, and persistent bulk moderation progress.

**Architecture:** Server components load tenant-scoped view models from typed query services; server actions derive actor/institution from the route slug and never trust browser scope. Client components own only form/selection interaction, receive opaque row IDs, and refresh durable operation state after navigation or reload.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, React Hook Form 7, Zod 4, shadcn/ui, Tailwind CSS 4, Testing Library, Playwright.

## Global Constraints

- The UI label is exactly `Knowledge → Web Scraping`.
- The three tabs are exactly `Configurations`, `Runs`, and `Results`.
- The wizard supports Scrape, Batch scrape, Map, and Crawl and shows a server-derived review summary before creation.
- Browser input cannot select institution IDs, workspace keys, object keys, raw Firecrawl options, or hidden agent IDs.
- Results filters include New, Changed, Ready for review, Failed, Kept, Discarded, media type, configuration, run, and domain.
- Preview may show normalized content, signed artifact links, safe metadata, processing state, and active-revision diff; it never shows graph internals, prompts, secrets, or workspace identifiers.
- Bulk selection is resolved on the server when the operation is created and progress survives reload.
- Desktop/mobile, keyboard, focus, loading, empty, filtered-empty, error, and partial-failure states are covered.

---

### Task 1: Add navigation, query schemas, and view models

**Files:**
- Modify: `systems/platform/web/components/admin/admin-shell.tsx`
- Modify: `systems/platform/web/components/admin/breadcrumbs.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-navigation.tsx`
- Create: `systems/platform/web/lib/web-scraping/queries.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-queries.test.ts`
- Modify: `systems/platform/web/tests/components/admin-shell.test.tsx`

**Interfaces:**
- Consumes: Plan 00 tables.
- Produces:
  - `parseConfigurationQuery`
  - `parseRunQuery`
  - `parseResultQuery`
  - cursor-paged configuration/run/result view models.

- [ ] **Step 1: Write failing navigation/query tests**

Add to `admin-shell.test.tsx`:

```typescript
it("exposes Web Scraping below the Knowledge area", () => {
  navigation.pathname = "/workspace/ppid/knowledge/web-scraping";
  render(<AdminShell
    scope="workspace"
    actor={{ name: "Admin", email: "admin@example.go.id" }}
    institution={{ slug: "ppid", name: "PPID" }}
  ><h1>Web Scraping</h1></AdminShell>);
  expect(screen.getByRole("link", { name: "Knowledge" })).toHaveAttribute(
    "aria-current", "page",
  );
});
```

Create `web-scrape-queries.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { parseResultQuery } from "@/lib/web-scraping/queries";

describe("web scrape result query", () => {
  it("accepts approved filters and drops unknown values", () => {
    expect(parseResultQuery({
      state: "ready_for_review",
      change: "changed",
      media: "application/pdf",
      domain: "ppid.bojonegorokab.go.id",
    })).toMatchObject({
      state: "ready_for_review",
      change: "changed",
      mediaType: "application/pdf",
      domain: "ppid.bojonegorokab.go.id",
      limit: 25,
    });
    expect(parseResultQuery({ state: "processing_internal" }).state).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/admin-shell.test.tsx \
  tests/unit/web-scrape-queries.test.ts
```

Expected: query module missing.

- [ ] **Step 3: Add nested knowledge navigation**

Keep `Knowledge` as the sidebar parent route. Create `knowledge-navigation.tsx`:

```tsx
import Link from "next/link";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";

export function KnowledgeNavigation({
  institutionSlug,
  active,
}: {
  institutionSlug: string;
  active: "sources" | "web-scraping";
}) {
  const base = `/workspace/${institutionSlug}/knowledge`;
  return <Tabs value={active}>
    <TabsList aria-label="Navigasi Knowledge">
      <TabsTab value="sources" render={<Link href={base} />}>Sources</TabsTab>
      <TabsTab
        value="web-scraping"
        render={<Link href={`${base}/web-scraping`} />}
      >Web Scraping</TabsTab>
    </TabsList>
  </Tabs>;
}
```

Render it on the existing knowledge page and all new Web Scraping pages. Extend breadcrumbs with fixed Indonesian labels while preserving the exact English product labels in tabs.

- [ ] **Step 4: Implement strict cursor queries**

Create `queries.ts` using the existing `readSearchParam`, `validateCursor`, `cursorPage`, `escapePostgrestLike`, and deterministic `(updated_at,id)` ordering. Export:

```typescript
export type ResultQuery = {
  search?: string;
  state?: "ready_for_review" | "failed" | "kept" | "discarded";
  change?: "new" | "changed";
  mediaType?: string;
  configId?: string;
  runId?: string;
  domain?: string;
  cursor: StableCursor | null;
  limit: 25;
};
```

Result rows derive `change` as `changed` when the item already has `active_scrape_revision_id` different from the candidate, otherwise `new`. Query only safe metadata fields; do not select candidate/serving workspace keys or storage keys into list view models.

- [ ] **Step 5: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/admin-shell.test.tsx \
  tests/unit/web-scrape-queries.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS.

```bash
git add systems/platform/web/components/admin/admin-shell.tsx \
  systems/platform/web/components/admin/breadcrumbs.tsx \
  systems/platform/web/components/knowledge/knowledge-navigation.tsx \
  systems/platform/web/lib/web-scraping/queries.ts \
  systems/platform/web/tests/unit/web-scrape-queries.test.ts \
  systems/platform/web/tests/components/admin-shell.test.tsx
git commit -m "feat(ui): add Web Scraping navigation and queries"
```

### Task 2: Build the configuration wizard and configuration list

**Files:**
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/configurations/new/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions.ts`
- Create: `systems/platform/web/components/web-scraping/scraping-tabs.tsx`
- Create: `systems/platform/web/components/web-scraping/configuration-list.tsx`
- Create: `systems/platform/web/components/web-scraping/configuration-wizard.tsx`
- Create: `systems/platform/web/tests/components/web-scrape-wizard.test.tsx`

**Interfaces:**
- Consumes: `ScrapeConfigInput`, agent options loaded server-side, and `WebScrapeRepository`.
- Produces: `createConfigurationAction`, `runConfigurationAction`, `setConfigurationStateAction`.

- [ ] **Step 1: Write the failing wizard journey**

Create `web-scrape-wizard.test.tsx`:

```typescript
it("requires bounds and shows a review before creation", async () => {
  const user = userEvent.setup();
  const submit = vi.fn(async () => ({ ok: true as const }));
  render(<ConfigurationWizard
    agents={[{ id: IDS.agent, name: "PPID Agent" }]}
    onSubmit={submit}
  />);
  await user.click(screen.getByRole("radio", { name: "Crawl" }));
  await user.type(screen.getByLabelText("Name"), "Berita PPID");
  await user.type(screen.getByLabelText("Seed URL"), "https://ppid.example.go.id/berita");
  await user.selectOptions(screen.getByLabelText("Target agent"), IDS.agent);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByText("An explicit collection bound is required.")).toBeInTheDocument();
  await user.type(screen.getByLabelText("Maximum pages"), "50");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.click(screen.getByRole("button", { name: "Review" }));
  expect(screen.getByRole("heading", { name: "Review configuration" })).toBeInTheDocument();
  expect(screen.getByText("Public pages only")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Create configuration" }));
  expect(submit).toHaveBeenCalledOnce();
});
```

Add separate tests for Batch scrape (2–100 explicit URLs), Map (no automatic processing copy), timezone/schedule minimum, safe selector rejection, and server error focus.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/web-scrape-wizard.test.tsx
```

Expected: component missing.

- [ ] **Step 3: Implement server actions with derived scope**

Create `actions.ts`:

```typescript
"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWebScrapeRepository } from "@/lib/web-scraping/repository";
import { scrapeConfigInputSchema } from "@/lib/web-scraping/schema";

export async function createConfigurationAction(
  institutionSlug: string,
  input: unknown,
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  if (membership.role !== "institution_admin") throw new Error("institution_admin required");
  const id = await createWebScrapeRepository().createConfig({
    actorId: actor.id,
    institutionId: membership.institutionId,
    config: scrapeConfigInputSchema.parse(input),
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/web-scraping`);
  return { ok: true as const, id };
}
```

Implement Run now/Pause/Edit/Disable actions with the same scope derivation and actor-aware RPCs. Edit requires expected `version` and increments it atomically; Disable cannot be reversed in the MVP.

- [ ] **Step 4: Implement the wizard**

Use one `react-hook-form` instance and four explicit screens:

1. operation/name/seed URLs/target agent;
2. domain/path policy;
3. page/depth/item/date/byte/media/noise limits and candidate retention days;
4. manual or scheduled policy and server-derived review.

The client sends only `ScrapeConfigInput`. The review request posts the candidate input to a server action that returns a sanitized projection; it does not echo secret fields or accept Firecrawl options.

- [ ] **Step 5: Implement list and page**

The configuration page shows operation, seed, target agent, schedule, allowlist, bounds, state, last run, next run, and Run now/Pause/Edit/Disable. Use `ResponsiveCollection`, cursor pagination, and `PageState`. Create `scraping-tabs.tsx` with links to:

```text
/knowledge/web-scraping
/knowledge/web-scraping/runs
/knowledge/web-scraping/results
```

- [ ] **Step 6: Run component/type gates and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/web-scrape-wizard.test.tsx
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
```

Expected: PASS.

```bash
git add 'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping' \
  systems/platform/web/components/web-scraping \
  systems/platform/web/tests/components/web-scrape-wizard.test.tsx
git commit -m "feat(ui): add scraping configuration wizard"
```

### Task 3: Add run list/detail, progress, cancellation, and child Map selection

**Files:**
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs/[runId]/page.tsx`
- Create: `systems/platform/web/components/web-scraping/run-list.tsx`
- Create: `systems/platform/web/components/web-scraping/run-detail.tsx`
- Create: `systems/platform/web/components/web-scraping/discovery-selection.tsx`
- Create: `systems/platform/web/tests/components/web-scrape-runs.test.tsx`

**Interfaces:**
- Consumes: immutable run/run-item view models.
- Produces: `cancelRunAction`, `retryRunItemAction`, and `scrapeSelectedDiscoveriesAction`.

- [ ] **Step 1: Write failing run UI tests**

Test that:

- progress exposes discovered/fetched/processed/unchanged/failed/kept/discarded;
- a newly terminal run renders one admin-facing completion summary from its
  durable counts and links to the run detail;
- safe failures show code and operator guidance, never content;
- Cancel requires confirmation and disables after terminal state;
- Map discoveries can be filtered/selected and create one batch-scrape child run;
- active runs refresh every 1.5 seconds and terminal runs stop polling.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/web-scrape-runs.test.tsx
```

Expected: components missing.

- [ ] **Step 3: Implement run actions**

`cancelRunAction` locks the institution-scoped run, requires an active state, sets `cancel_requested_at`, and revalidates list/detail. `retryRunItemAction` accepts only a retryable failed revision. `scrapeSelectedDiscoveriesAction` passes selected item IDs to a service that resolves allowed canonical URLs server-side, then calls `enqueueRun` with trigger `map_selection`, `parentRunId` equal to the completed Map run, and the server-resolved URLs; the RPC persists a `batch_scrape` operation child. Browser URLs are ignored.

- [ ] **Step 4: Implement responsive run views**

List columns/cards: configuration, trigger, state, progress, start/end, safe
failure. On initial render, show an accessible completion banner for the newest
terminal run whose ID is not in the session-scoped dismissed-ID set; the banner
uses only server-projected state/counts and links to detail. Dismissal is UI
state, while the run and audit row remain the durable summary. Detail uses a
progress bar plus exact counts and paginated run items. `DiscoverySelection`
owns checkbox state but posts only item UUIDs.

- [ ] **Step 5: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/web-scrape-runs.test.tsx
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS.

```bash
git add 'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs' \
  systems/platform/web/components/web-scraping/run-list.tsx \
  systems/platform/web/components/web-scraping/run-detail.tsx \
  systems/platform/web/components/web-scraping/discovery-selection.tsx \
  systems/platform/web/tests/components/web-scrape-runs.test.tsx
git commit -m "feat(ui): add scraping run monitoring"
```

### Task 4: Add results, preview/diff, and persistent bulk progress

**Files:**
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/results/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/results/[revisionId]/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/artifacts/[revisionId]/[kind]/route.ts`
- Create: `systems/platform/web/components/web-scraping/result-list.tsx`
- Create: `systems/platform/web/components/web-scraping/result-preview.tsx`
- Create: `systems/platform/web/components/web-scraping/bulk-toolbar.tsx`
- Create: `systems/platform/web/components/web-scraping/bulk-progress.tsx`
- Create: `systems/platform/web/tests/components/web-scrape-results.test.tsx`
- Create: `systems/platform/web/tests/unit/web-scrape-artifact-route.test.ts`

**Interfaces:**
- Consumes: filtered result query, candidate detail, immutable bulk operation.
- Produces: `startBulkAction` and authorized 60-second artifact redirects.

- [ ] **Step 1: Write failing result interaction tests**

Test:

```typescript
expect(screen.getByRole("tab", { name: "Results" })).toHaveAttribute("aria-selected", "true");
expect(screen.getByText("Changed")).toBeInTheDocument();
expect(screen.getByText("Ready for review")).toBeInTheDocument();
expect(screen.queryByText(/workspace|prompt|graph/i)).not.toBeInTheDocument();
```

Select two candidates, choose Keep, confirm the immutable count, and assert `startBulkAction` receives revision UUIDs plus one UUID idempotency key. Rerender from a durable operation view model and assert per-item success/failure remains visible.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/web-scrape-results.test.tsx \
  tests/unit/web-scrape-artifact-route.test.ts
```

Expected: missing components/routes.

- [ ] **Step 3: Implement safe artifact routes**

The route derives institution/actor from slug, loads the revision by `(id,institution_id)`, chooses only `original`, `normalized`, or `derivative`, signs the server-selected storage key for 60 seconds, and returns a redirect. It never accepts a storage key from path/query and returns 404 for cross-tenant rows.

- [ ] **Step 4: Implement result list and preview**

List includes approved filters, select-all for the current page only, change label, state, media, domain, configuration, run, and timestamps. Preview renders:

- sanitized normalized Markdown as text, not executable HTML;
- safe metadata allowlist: title, canonical/final URL, locale, publication date, media/byte size;
- original/normalized/derivative links through the route;
- processing/review state;
- a line diff against the active scrape revision using `lib/publication/diff.ts`.

- [ ] **Step 5: Implement bulk creation/progress**

`startBulkAction` derives actor/institution, parses unique UUIDs (1–5000), and calls `createBulkOperation`. `BulkProgress` polls while pending/processing, groups success/failure by item, links back to candidates, and never retries implicitly.

- [ ] **Step 6: Run UI gates and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/components/web-scrape-results.test.tsx \
  tests/unit/web-scrape-artifact-route.test.ts
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
```

Expected: PASS.

```bash
git add 'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/results' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/artifacts' \
  systems/platform/web/components/web-scraping/result-list.tsx \
  systems/platform/web/components/web-scraping/result-preview.tsx \
  systems/platform/web/components/web-scraping/bulk-toolbar.tsx \
  systems/platform/web/components/web-scraping/bulk-progress.tsx \
  systems/platform/web/tests/components/web-scrape-results.test.tsx \
  systems/platform/web/tests/unit/web-scrape-artifact-route.test.ts
git commit -m "feat(ui): add candidate review and bulk progress"
```
