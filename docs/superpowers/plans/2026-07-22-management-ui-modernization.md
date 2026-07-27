# Management UI Modernization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Modernize every existing Platform Admin and institution-workspace management route into one calm, operational, responsive, accessible management surface while preserving the current domain, tenancy, publication, rollback, knowledge, MCP, sandbox, audit, and citizen-portal boundaries.

**Architecture:** Keep the Next.js App Router modular monolith and its existing server guards/actions/services. Add a scoped management design system, shared shell/page patterns, and server-only query/view-model adapters that derive presentation data from guarded institution scope; client components own only URL navigation and uncommitted form state. Migrate route groups in vertical slices so each task leaves working, testable software and never introduces a second admin application or browser domain store.

**Tech Stack:** Next.js 16.2.10, React 19.2.7, TypeScript 6, Tailwind CSS 4.3.3, shadcn/base-nova with `@base-ui/react` 1.6.0, Supabase Postgres/Auth/Storage, Zod 4.4.3, React Hook Form 7.82.0, Vitest 4.1.10, Testing Library, Playwright 1.61.1, and `@axe-core/playwright` 4.12.1.

## Global Constraints

- Cakupan mencakup seluruh UI manajemen: Platform Admin dan Workspace Instansi; route portal warga `/` dan percakapan Gov-Agent berada di luar lingkup.
- Admin Instansi adalah persona desain utama; Platform Admin memakai fondasi visual yang sama dengan kepadatan lebih rendah.
- Arah visual adalah **tenang dan operasional**, evolusioner, design-system-first, dan management surface tetap light.
- Route, service, action, tenancy, knowledge ingestion, MCP, sandbox, publication, rollback, audit, health, optimistic locking, dan integration boundaries yang sudah berjalan harus dipertahankan.
- Perubahan server hanya boleh menambah projection, aggregation, search, filter, allowlisted sorting, cursor pagination, atau typed action result yang dibutuhkan UI; schema/domain contract hanya berubah setelah separate design dan explicit approval pada gate Task 6 atau Task 13.
- Browser tidak pernah menjadi sumber otorisasi untuk tenant ID, actor ID, role, atau permission; setiap adapter menerima scope dari server guard.
- Search, filter, selected agent, cursor, sandbox target/scenario, dan version comparison menggunakan URL sebagai sumber kebenaran dan memakai submit eksplisit.
- Mengubah search, filter, atau ordering menghapus cursor; berpindah halaman mempertahankan search, filter, dan ordering aktif.
- Default page size adalah 25 item untuk institution, agent, knowledge, dan MCP collection, serta 50 item untuk audit.
- Default ordering adalah nama ascending untuk institution dan MCP, `updated_at` descending untuk agent dan knowledge, serta `created_at` descending untuk audit; ID selalu menjadi stable tie-breaker.
- Skala target adalah operasional menengah: puluhan sumber/koneksi dan ribuan audit event; bulk edit, bulk publish, bulk delete, serta bulk action lintas-agent tidak termasuk fase ini.
- Multi-agent adalah kemampuan UI penuh pada Ringkasan, Agent, Sandbox, dan Versi tanpa menjadikan agent pertama sebagai proxy workspace.
- Agent builder tetap manual-save, mengirim draft lengkap dan `expectedLockVersion`, menyimpan reorder melalui `sortOrder`, dan memakai save-draft contract yang sama untuk delete item draft.
- Duplicate skill, field, atau scenario selalu membuat UUID baru untuk item dan seluruh child draft yang diduplikasi.
- Reorder selalu menyediakan tombol naik/turun; drag-and-drop hanya boleh menjadi enhancement.
- Local input harus tetap tersedia setelah validation failure, request failure, atau edit conflict; success hanya diumumkan setelah server mengonfirmasi commit.
- Mutation timeout atau outcome ambigu tetap `unknown`/“Tidak pasti”, tidak di-retry otomatis, dan meminta verifikasi sistem eksternal.
- Satu halaman atau tahap memiliki maksimal satu primary action biru; destructive action terpisah dan selalu memakai confirmation.
- `atlassian.design.md` adalah sumber kebenaran semantic role, shape, hierarchy, dan action discipline tanpa pixel-clone atau identitas merek Atlassian.
- Semantic colors adalah brand/action `#1868db`, hover/pressed `#1558bc`, brand boldest `#1c2b42`, ink `#101214`, ink subtle `#505258`, ink subtlest `#63666b`, canvas `#ffffff`, hairline `#dddee1`, input border `#b7b9be`, selected surface `#e9f2fe`, success `#22a06b`, warning `#c75300`, dan danger `#ae2e24`.
- Inter adalah satu-satunya management font: heading/display weight 500, body weight 400, dan strong body/label weight 500 hanya bila diperlukan.
- Button, chip, dan pill badge memakai full radius; content card `20px`; input dan engineered control `3–4px`; avatar circle; card tidak memakai pill radius.
- Form/detail desktop frame memakai `max-width: 1168px`; collection boleh melebar terkendali; desktop section rhythm 64px, sibling-card gap 24px, dan standard content padding 32px.
- Card biasa memakai white canvas dan hairline border tanpa decorative shadow; shadow hanya untuk overlay, Dialog, popover, Sheet, atau elemen benar-benar mengambang.
- Mobile `<768px`: navigation/filter menjadi Sheet, builder menjadi single-open accordion, table menjadi cards atau horizontal-safe view, dan touch target minimal `44px`.
- Tablet `768–1023px`: sidebar boleh off-canvas dan grid berkurang menjadi dua atau satu kolom.
- Desktop `>=1024px`: sidebar tetap, content frame terpusat, builder memakai section navigation, dan sandbox memakai split layout.
- Seluruh fitur memiliki mobile parity, keyboard alternative, visible focus, semantic landmarks/headings/breadcrumbs, text/icon status, reduced-motion support, dan tidak menyebabkan horizontal page overflow.
- Axe tidak boleh menemukan pelanggaran serious atau critical pada journey inti.
- Dark mode management, custom RBAC, tenancy changes, predictive analytics, autosave draft, microfrontend, dan browser domain state store tidak ditambahkan.
- Portal warga CSS/markup/test harus tetap lulus; seluruh CSS management tetap scoped melalui `.management-theme`/`body:has(.management-theme)`.
- Jangan mengubah atau stage perubahan user yang sudah ada pada `next-env.d.ts`.

---

## File Structure

### Shared contracts and design system

- `lib/management/query.ts` — URL scalar parsing, opaque stable cursor encoding/decoding, cursor-link preservation, and generic `CursorPage<T>` metadata.
- `lib/management/action-result.ts` — discriminated success/validation/conflict/blocked/unavailable/unknown UI outcomes with safe messages.
- `lib/management/status.ts` — centralized semantic status projection to label, tone, and icon name.
- `app/globals.css` — authoritative scoped management tokens, frames, control/card geometry, touch targets, and reduced-motion behavior; citizen styles remain unchanged.
- `components/ui/accordion.tsx`, `breadcrumb.tsx`, and `dropdown-menu.tsx` — pinned shadcn primitives needed by the management patterns.
- `components/admin/page-header.tsx`, `breadcrumbs.tsx`, `collection-toolbar.tsx`, `cursor-pagination.tsx`, `page-state.tsx`, `responsive-collection.tsx`, and `status-badge.tsx` — collection/detail/builder patterns with one-primary-action discipline.

### Shell and authenticated navigation

- `components/admin/admin-shell.tsx` — contextual icon navigation, active state, mobile Sheet, skip link, account menu, help, workspace switcher, truncation, and top bar.
- `components/admin/account-menu.tsx` — actor identity and logout action.
- `components/admin/workspace-switcher.tsx` — conditional active-membership switcher.
- `lib/auth/actions.ts` — existing auth actions plus server-confirmed logout.
- `app/(management)/platform/layout.tsx` and `app/(management)/workspace/[institutionSlug]/layout.tsx` — pass only verified actor/membership navigation metadata to the shared shell.

### Workspace view-models and domain UI

- `lib/workspace/overview.ts` and `components/admin/workspace-overview.tsx` — multi-agent aggregation, adaptive onboarding/operational mode, next-best action, status summaries, and safe recent activity.
- `lib/agents/queries.ts`, `components/agents/agent-collection.tsx`, and `components/agents/agent-editor.tsx` — paged agent collection and staged responsive builder.
- `lib/agents/draft-operations.ts`, `hooks/use-unsaved-changes.ts`, and `components/agents/draft-item-actions.tsx` — UUID-safe add/duplicate/delete/reorder, dirty-state protection, and conflict recovery.
- `lib/knowledge/queries.ts`, `components/knowledge/knowledge-collection.tsx`, `add-source-surface.tsx`, and `source-detail.tsx` — URL-backed collection, calm terminal-aware polling, and lifecycle timeline.
- `lib/mcp/queries.ts`, `components/mcp/mcp-collection.tsx`, `connection-detail-sections.tsx`, `tool-table.tsx`, and `tool-mapping-form.tsx` — URL-backed health collection, searchable tools, grouped mappings, mutation semantics, and recovery.
- `lib/sandbox/view-model.ts`, `components/sandbox/sandbox-console.tsx`, and trace components — URL-persistent agent/target/scenario selection, desktop split/mobile stack, sticky run action, and honest result hierarchy.
- `lib/publication/view-model.ts`, `components/publication/version-workspace.tsx`, `publish-checklist.tsx`, `version-table.tsx`, and `version-diff.tsx` — blocker deep-links, URL comparison, responsive history, readable semantic labels, and immutable rollback language.
- `components/audit/audit-workspace.tsx`, `audit-active-filters.tsx`, `audit-metadata-sheet.tsx`, `audit-filters.tsx`, and `audit-table.tsx` — compact desktop/mobile filter UI, removable URL chips, safe metadata Sheet, and bidirectional stable cursors.

### Platform Admin and verification

- `lib/institutions/queries.ts`, `lib/institutions/service.ts`, and platform route/components — server search/status/cursor collection, grouped institution detail, and responsive invitation/member views.
- `components/admin/health-overview.tsx` and `health-cards.tsx` — severity summary, explicit checked time, manual server refresh, recovery links, and isolated partial failure.
- `app/(management)/error.tsx`, `loading.tsx`, and `not-found.tsx` — safe management-level error/loading/not-found states without tenant existence disclosure.
- `tests/unit/management-*.test.ts` and existing domain unit suites — query, cursor, status, aggregation, next action, action outcome, and semantic diff contracts.
- `tests/components/management-*.test.tsx` and existing component suites — shell, patterns, URL controls, responsive representations, builder lifecycle, async states, and focus behavior.
- `tests/integration/management-collections.test.ts` — tenant scope and stable cursor behavior against the confirmed non-production Supabase target.
- `tests/e2e/agent-management.spec.ts` and `management-accessibility.spec.ts` — updated desktop/mobile Platform Admin and Admin Instansi journeys, axe, keyboard, overflow, logout, and citizen regression.
- `tests/e2e/management-visual.spec.ts` plus committed snapshots — deterministic representative management visual regression.
- `scripts/management-query-plans.sql` and `docs/superpowers/evidence/2026-07-22-management-query-plans.md` — representative database-plan review.
- `docs/superpowers/evidence/2026-07-22-management-ui-modernization-verification.md` — final command, design-coverage, accessibility, visual, and schema-review evidence.
- `docs/operations/agent-management-local.md` — operator commands, reviewed visual-baseline procedure, and modernized failure/recovery guidance.

### Task 1: Establish typed management query, cursor, action-result, and status contracts

**Files:**
- Create: `lib/management/query.ts`
- Create: `lib/management/action-result.ts`
- Create: `lib/management/status.ts`
- Create: `tests/unit/management-query.test.ts`
- Create: `tests/unit/management-action-result.test.ts`
- Create: `tests/unit/management-status.test.ts`

**Interfaces:**
- Consumes: guarded scalar `searchParams` records from App Router and existing domain error objects.
- Produces: `readSearchParam()`, `parseCursor()`, `validateCursor()`, `escapePostgrestLike()`, `quotePostgrestValue()`, `encodeCursor()`, `cursorPage()`, `hrefWithQuery()`, `CursorPage<T>`, `ManagementActionResult<T>`, `managementSuccess()`, `managementFailure()`, and `projectManagementStatus()` for every later task.

- [ ] **Step 1: Write failing query and cursor tests**

Create `tests/unit/management-query.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  cursorPage,
  encodeCursor,
  escapePostgrestLike,
  hrefWithQuery,
  parseCursor,
  quotePostgrestValue,
  readSearchParam,
  validateCursor,
} from "@/lib/management/query";

const rows = [
  { id: "00000000-0000-4000-8000-000000000001", updatedAt: "2026-07-22T03:00:00.000Z" },
  { id: "00000000-0000-4000-8000-000000000002", updatedAt: "2026-07-22T02:00:00.000Z" },
  { id: "00000000-0000-4000-8000-000000000003", updatedAt: "2026-07-22T01:00:00.000Z" },
];

describe("management query contract", () => {
  it("reads one scalar value and ignores duplicate query values", () => {
    expect(readSearchParam(" agent ")).toBe("agent");
    expect(readSearchParam(["draft", "published"])).toBe("draft");
    expect(readSearchParam(undefined)).toBeUndefined();
  });

  it("round-trips an opaque cursor and rejects malformed cursors", () => {
    const encoded = encodeCursor({ value: rows[1].updatedAt, id: rows[1].id, direction: "next" });
    expect(encoded).not.toContain(rows[1].updatedAt);
    expect(parseCursor(encoded)).toEqual({ value: rows[1].updatedAt, id: rows[1].id, direction: "next" });
    expect(() => parseCursor("not-a-cursor")).toThrow("Cursor tidak valid.");
  });

  it("builds bidirectional page cursors with a stable id tie-breaker", () => {
    const page = cursorPage({
      rows,
      limit: 2,
      incoming: null,
      cursorFor: (row) => ({ value: row.updatedAt, id: row.id }),
    });
    expect(page.items).toEqual(rows.slice(0, 2));
    expect(page.previousCursor).toBeNull();
    expect(parseCursor(page.nextCursor!)).toEqual({
      value: rows[1].updatedAt,
      id: rows[1].id,
      direction: "next",
    });
  });

  it("preserves filters while resetting or replacing the cursor", () => {
    expect(hrefWithQuery("/workspace/instansi/agent", {
      search: "layanan",
      status: "draft",
      cursor: "old",
    }, { status: "published", cursor: null })).toBe(
      "/workspace/instansi/agent?search=layanan&status=published",
    );
  });

  it("rejects a decoded cursor that does not match an adapter's order types", () => {
    const decoded = parseCursor(encodeCursor({ value: "created_at.gt.1900", id: "x,or(id.gt.0)", direction: "next" }));
    expect(validateCursor(decoded, { value: z.iso.datetime({ offset: true }), id: z.uuid() })).toBeNull();
  });

  it("quotes reserved PostgREST filter characters", () => {
    expect(quotePostgrestValue('Dinas, Kota (A) "Utama"')).toBe('"Dinas, Kota (A) \\"Utama\\""');
  });

  it("escapes user wildcard characters for literal contains-search", () => {
    expect(escapePostgrestLike("50%_\\selesai")).toBe("50\\%\\_\\\\selesai");
  });
});
```

- [ ] **Step 2: Run the query test to verify RED**

Run:

```bash
npm test -- tests/unit/management-query.test.ts
```

Expected: FAIL with `Failed to resolve import "@/lib/management/query"`.

- [ ] **Step 3: Implement the query and cursor contract**

Create `lib/management/query.ts`:

```ts
import { z } from "zod";

export type SearchParamValue = string | string[] | undefined;
export type CursorDirection = "next" | "previous";
export type StableCursor = { value: string; id: string; direction: CursorDirection };
export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
  previousCursor: string | null;
};

const cursorSchema = z.object({
  value: z.string().min(1).max(300),
  id: z.string().min(1).max(100),
  direction: z.enum(["next", "previous"]),
});

export function readSearchParam(value: SearchParamValue) {
  const scalar = Array.isArray(value) ? value[0] : value;
  const normalized = scalar?.trim();
  return normalized ? normalized : undefined;
}

export function encodeCursor(cursor: StableCursor) {
  const parsed = cursorSchema.parse(cursor);
  const bytes = new TextEncoder().encode(JSON.stringify(parsed));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function parseCursor(value: string | undefined): StableCursor | null {
  if (!value) return null;
  try {
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const decoded = JSON.parse(new TextDecoder().decode(bytes));
    return cursorSchema.parse(decoded);
  } catch {
    throw new Error("Cursor tidak valid.");
  }
}

export function validateCursor(
  cursor: StableCursor | null,
  schemas: { value: z.ZodType<string>; id: z.ZodType<string> },
): StableCursor | null {
  if (!cursor) return null;
  return schemas.value.safeParse(cursor.value).success && schemas.id.safeParse(cursor.id).success
    ? cursor
    : null;
}

export function quotePostgrestValue(value: string) {
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${escaped}"`;
}

export function escapePostgrestLike(value: string) {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export function cursorPage<T>({
  rows,
  limit,
  incoming,
  cursorFor,
}: {
  rows: T[];
  limit: number;
  incoming: StableCursor | null;
  cursorFor: (row: T) => { value: string; id: string };
}): CursorPage<T> {
  const hasMoreInQueryDirection = rows.length > limit;
  const sliced = rows.slice(0, limit);
  const items = incoming?.direction === "previous" ? [...sliced].reverse() : sliced;
  const first = items[0];
  const last = items.at(-1);
  const hasPrevious = incoming
    ? incoming.direction === "previous" ? hasMoreInQueryDirection : true
    : false;
  const hasNext = incoming
    ? incoming.direction === "next" ? hasMoreInQueryDirection : true
    : hasMoreInQueryDirection;
  return {
    items,
    previousCursor: hasPrevious && first
      ? encodeCursor({ ...cursorFor(first), direction: "previous" })
      : null,
    nextCursor: hasNext && last
      ? encodeCursor({ ...cursorFor(last), direction: "next" })
      : null,
  };
}

export function hrefWithQuery(
  pathname: string,
  current: Record<string, string | undefined>,
  patch: Record<string, string | null | undefined>,
) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...current, ...patch }).sort(([a], [b]) => a.localeCompare(b))) {
    if (value) query.set(key, value);
  }
  const serialized = query.toString();
  return serialized ? `${pathname}?${serialized}` : pathname;
}
```

- [ ] **Step 4: Run the query test to verify GREEN**

Run:

```bash
npm test -- tests/unit/management-query.test.ts
```

Expected: PASS with 7 tests.

- [ ] **Step 5: Write failing action-result and semantic-status tests**

Create `tests/unit/management-action-result.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { managementFailure, managementSuccess } from "@/lib/management/action-result";

describe("management action outcomes", () => {
  it("returns typed success data only after a confirmed operation", () => {
    expect(managementSuccess("Tersimpan.", { lockVersion: 4 })).toEqual({
      status: "success",
      message: "Tersimpan.",
      data: { lockVersion: 4 },
    });
  });

  it.each(["validation", "conflict", "blocked", "unavailable", "unknown"] as const)(
    "keeps %s distinct from success",
    (status) => {
      expect(managementFailure(status, "Operasi belum selesai.")).toEqual({
        status,
        message: "Operasi belum selesai.",
      });
    },
  );
});
```

Create `tests/unit/management-status.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { projectManagementStatus } from "@/lib/management/status";

describe("management status projection", () => {
  it.each([
    ["healthy", "Sehat", "success"],
    ["processing", "Diproses", "information"],
    ["failed", "Gagal", "danger"],
    ["blocked", "Terblokir", "warning"],
    ["unavailable", "Tidak tersedia", "danger"],
    ["unknown", "Tidak pasti", "warning"],
  ] as const)("projects %s to visible label %s and tone %s", (status, label, tone) => {
    expect(projectManagementStatus(status)).toMatchObject({ label, tone });
  });
});
```

- [ ] **Step 6: Run both tests to verify RED**

Run:

```bash
npm test -- tests/unit/management-action-result.test.ts tests/unit/management-status.test.ts
```

Expected: FAIL because both management modules are missing.

- [ ] **Step 7: Implement typed outcomes and status projection**

Create `lib/management/action-result.ts`:

```ts
export type ManagementFailureStatus =
  | "validation"
  | "conflict"
  | "blocked"
  | "unavailable"
  | "unknown";

export type ManagementActionResult<T = undefined> =
  | { status: "success"; message: string; data: T }
  | {
    status: ManagementFailureStatus;
    message: string;
    fieldErrors?: Record<string, string[]>;
    recoveryHref?: string;
  };

export function managementSuccess<T>(message: string, data: T): ManagementActionResult<T> {
  return { status: "success", message, data };
}

export function managementFailure(
  status: ManagementFailureStatus,
  message: string,
  details: Pick<Extract<ManagementActionResult, { status: ManagementFailureStatus }>, "fieldErrors" | "recoveryHref"> = {},
): ManagementActionResult<never> {
  return { status, message, ...details };
}
```

Create `lib/management/status.ts`:

```ts
export type ManagementStatusTone = "neutral" | "information" | "success" | "warning" | "danger";
export type ManagementStatusView = {
  label: string;
  tone: ManagementStatusTone;
  icon: "circle" | "info" | "check" | "warning" | "error";
};

const statuses: Record<string, ManagementStatusView> = {
  active: { label: "Aktif", tone: "success", icon: "check" },
  inactive: { label: "Nonaktif", tone: "neutral", icon: "circle" },
  pending: { label: "Menunggu", tone: "information", icon: "info" },
  processing: { label: "Diproses", tone: "information", icon: "info" },
  sending: { label: "Dikirim", tone: "information", icon: "info" },
  sent: { label: "Terkirim", tone: "success", icon: "check" },
  ready: { label: "Siap", tone: "success", icon: "check" },
  healthy: { label: "Sehat", tone: "success", icon: "check" },
  published: { label: "Dipublikasikan", tone: "success", icon: "check" },
  passed: { label: "Lulus", tone: "success", icon: "check" },
  success: { label: "Berhasil", tone: "success", icon: "check" },
  accepted: { label: "Diterima", tone: "success", icon: "check" },
  draft: { label: "Draft", tone: "neutral", icon: "circle" },
  archived: { label: "Arsip", tone: "neutral", icon: "circle" },
  expired: { label: "Kedaluwarsa", tone: "warning", icon: "warning" },
  revoked: { label: "Dicabut", tone: "warning", icon: "warning" },
  stale: { label: "Terlambat", tone: "warning", icon: "warning" },
  degraded: { label: "Terdegradasi", tone: "warning", icon: "warning" },
  blocked: { label: "Terblokir", tone: "warning", icon: "warning" },
  confirmation_required: { label: "Perlu konfirmasi", tone: "warning", icon: "warning" },
  model_missing: { label: "Model belum tersedia", tone: "warning", icon: "warning" },
  unknown: { label: "Tidak pasti", tone: "warning", icon: "warning" },
  unavailable: { label: "Tidak tersedia", tone: "danger", icon: "error" },
  unhealthy: { label: "Bermasalah", tone: "danger", icon: "error" },
  failing: { label: "Bermasalah", tone: "danger", icon: "error" },
  tunnel_unavailable: { label: "Tunnel tidak tersedia", tone: "danger", icon: "error" },
  ollama_unavailable: { label: "Layanan AI tidak tersedia", tone: "danger", icon: "error" },
  failed: { label: "Gagal", tone: "danger", icon: "error" },
  failure: { label: "Gagal", tone: "danger", icon: "error" },
};

export function projectManagementStatus(status: string): ManagementStatusView {
  return statuses[status] ?? { label: status, tone: "neutral", icon: "circle" };
}
```

- [ ] **Step 8: Run the focused contract suite**

Run:

```bash
npm test -- tests/unit/management-query.test.ts tests/unit/management-action-result.test.ts tests/unit/management-status.test.ts
```

Expected: PASS with 19 tests and no TypeScript diagnostics.

- [ ] **Step 9: Commit the shared contracts**

```bash
git add lib/management/query.ts lib/management/action-result.ts lib/management/status.ts tests/unit/management-query.test.ts tests/unit/management-action-result.test.ts tests/unit/management-status.test.ts
git commit -m "feat: add management UI contracts"
```

### Task 2: Lock the scoped visual contract and shared collection/detail/builder patterns

**Files:**
- Modify: `app/globals.css:1446-1725`
- Create through pinned shadcn CLI: `components/ui/accordion.tsx`, `components/ui/breadcrumb.tsx`, `components/ui/dropdown-menu.tsx`
- Modify: `components/admin/page-header.tsx:1-21`
- Modify: `components/admin/status-badge.tsx:1-35`
- Create: `components/admin/collection-toolbar.tsx`
- Create: `components/admin/cursor-pagination.tsx`
- Create: `components/admin/page-state.tsx`
- Create: `components/admin/responsive-collection.tsx`
- Create: `hooks/use-media-query.ts`
- Create: `app/(management)/error.tsx`
- Create: `app/(management)/loading.tsx`
- Create: `app/(management)/not-found.tsx`
- Modify: `tests/project-contract.test.ts:65-73`
- Create: `tests/components/management-patterns.test.tsx`

**Interfaces:**
- Consumes: Task 1 `projectManagementStatus()` and existing shadcn primitives.
- Produces: management semantic CSS variables, `PageHeader`, `StatusBadge`, `CollectionToolbar`, `CursorPagination`, `PageState`, `ResponsiveCollection`, and `useMediaQuery()`; all later route tasks compose these exports.

- [ ] **Step 1: Write failing visual-token and page-pattern tests**

Extend the existing management-token test in `tests/project-contract.test.ts` with exact assertions:

```ts
it("locks the complete management semantic token and geometry contract", () => {
  const stylesheet = readGlobalStyles();
  for (const declaration of [
    "--management-brand: #1868db;",
    "--management-brand-hover: #1558bc;",
    "--management-brand-boldest: #1c2b42;",
    "--management-ink: #101214;",
    "--management-ink-subtle: #505258;",
    "--management-ink-subtlest: #63666b;",
    "--management-canvas: #ffffff;",
    "--management-hairline: #dddee1;",
    "--management-input: #b7b9be;",
    "--management-selected: #e9f2fe;",
    "--management-success: #22a06b;",
    "--management-warning: #c75300;",
    "--management-danger: #ae2e24;",
    "--management-detail-width: 1168px;",
    "--management-card-radius: 20px;",
    "--management-control-radius: 4px;",
    "--management-section-rhythm: 64px;",
    "--management-card-gap: 24px;",
    "--management-content-padding: 32px;",
  ]) expect(stylesheet).toContain(declaration);
  expect(stylesheet).toContain("@media (max-width: 767px)");
  expect(stylesheet).toContain("min-height: 44px;");
  expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)");
});
```

Create `tests/components/management-patterns.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";

describe("management page patterns", () => {
  it("renders one named page heading and one primary action slot", () => {
    render(<PageHeader title="Agent & Skill" description="Kelola agent." action={<button>Buat agent</button>} />);
    expect(screen.getByRole("heading", { level: 1, name: "Agent & Skill" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Buat agent" })).toHaveLength(1);
  });

  it("submits search explicitly and keeps filters inside one toolbar", () => {
    render(<CollectionToolbar search="layanan" searchLabel="Cari agent" filters={<select aria-label="Status"><option>Draft</option></select>} />);
    expect(screen.getByRole("search")).toHaveAttribute("method", "get");
    expect(screen.getByLabelText("Cari agent")).toHaveValue("layanan");
    expect(screen.getAllByRole("button", { name: "Terapkan" })).toHaveLength(1);
  });

  it("exposes desktop and mobile representations with one accessible label", () => {
    render(<ResponsiveCollection label="Daftar agent" table={<table><tbody><tr><td>Desktop</td></tr></tbody></table>} cards={<article>Mobile</article>} />);
    expect(screen.getByLabelText("Daftar agent")).toBeInTheDocument();
    expect(screen.getByText("Desktop")).toBeInTheDocument();
    expect(screen.getByText("Mobile")).toBeInTheDocument();
  });

  it("shows text and icon semantics instead of color alone", () => {
    render(<StatusBadge status="unknown" />);
    expect(screen.getByText("Tidak pasti")).toBeInTheDocument();
    expect(screen.getByTestId("status-icon")).toHaveAttribute("aria-hidden", "true");
  });

  it("renders bidirectional cursor links and distinct empty/error states", () => {
    render(<>
      <CursorPagination previousHref="?cursor=prev" nextHref="?cursor=next" />
      <PageState kind="filtered-empty" title="Tidak ada hasil" description="Ubah filter untuk melihat item lain." />
    </>);
    expect(screen.getByRole("link", { name: "Halaman sebelumnya" })).toHaveAttribute("href", "?cursor=prev");
    expect(screen.getByRole("link", { name: "Halaman berikutnya" })).toHaveAttribute("href", "?cursor=next");
    expect(screen.getByRole("status")).toHaveTextContent("Tidak ada hasil");
  });
});
```

- [ ] **Step 2: Run the visual and pattern tests to verify RED**

Run:

```bash
npm test -- tests/project-contract.test.ts tests/components/management-patterns.test.tsx
```

Expected: FAIL because the complete tokens and shared pattern components do not exist.

- [ ] **Step 3: Generate only the pinned accessible primitives required by the spec**

Run exactly:

```bash
npx shadcn@4.13.1 add accordion breadcrumb dropdown-menu --yes
```

Expected: three components are created under `components/ui/`; `package.json` receives no unreviewed version-range changes because the required Base UI packages are already installed.

- [ ] **Step 4: Replace the management tokens and final scoped rules with the authoritative contract**

Make two edits in `app/globals.css`, not one contiguous deletion: replace the existing `.management-theme, body:has(.management-theme)` variable block at the start of the management section with the first block below; leave the intervening portal inheritance rule, `@theme inline`, `.dark`, and `@layer base` conditional reset byte-for-byte; then replace the final standalone `.management-theme` rule through its reduced-motion media query with the remaining rules below.

```css
.management-theme,
body:has(.management-theme) {
  --background: #ffffff;
  --foreground: #101214;
  --card: #ffffff;
  --card-foreground: #101214;
  --popover: #ffffff;
  --popover-foreground: #101214;
  --primary: #1868db;
  --primary-foreground: #ffffff;
  --secondary: #f1f2f4;
  --secondary-foreground: #101214;
  --muted: #f1f2f4;
  --muted-foreground: #505258;
  --accent: #e9f2fe;
  --accent-foreground: #101214;
  --destructive: #ae2e24;
  --border: #dddee1;
  --input: #b7b9be;
  --ring: #1868db;
  --sidebar: #f7f8f9;
  --sidebar-foreground: #101214;
  --sidebar-primary: #1868db;
  --sidebar-primary-foreground: #ffffff;
  --sidebar-accent: #e9f2fe;
  --sidebar-accent-foreground: #101214;
  --sidebar-border: #dddee1;
  --sidebar-ring: #1868db;
  color: var(--foreground);
  font-family: var(--font-inter), Inter, sans-serif;
}

.management-theme {
  --management-brand: #1868db;
  --management-brand-hover: #1558bc;
  --management-brand-boldest: #1c2b42;
  --management-ink: #101214;
  --management-ink-subtle: #505258;
  --management-ink-subtlest: #63666b;
  --management-canvas: #ffffff;
  --management-hairline: #dddee1;
  --management-input: #b7b9be;
  --management-selected: #e9f2fe;
  --management-success: #22a06b;
  --management-warning: #c75300;
  --management-danger: #ae2e24;
  --management-detail-width: 1168px;
  --management-card-radius: 20px;
  --management-control-radius: 4px;
  --management-section-rhythm: 64px;
  --management-card-gap: 24px;
  --management-content-padding: 32px;
  min-height: 100dvh;
  color: var(--management-ink);
  background: var(--management-canvas);
  font-weight: 400;
}

.management-theme h1,
.management-theme h2,
.management-theme h3,
.management-theme h4,
.management-theme h5,
.management-theme h6 {
  color: var(--management-brand-boldest);
  font-weight: 500;
}

.management-theme :where(strong, label) { font-weight: 500; }

.management-theme :focus-visible {
  outline: 3px solid color-mix(in srgb, var(--management-brand) 35%, transparent);
  outline-offset: 2px;
}

.management-skip-link {
  position: fixed;
  z-index: 100;
  inset: 8px auto auto 8px;
  transform: translateY(-160%);
  border-radius: 999px;
  padding: 10px 16px;
  color: #ffffff;
  background: var(--management-brand);
}

.management-skip-link:focus { transform: translateY(0); }

.management-canvas {
  width: 100%;
  max-width: 1440px;
  margin-inline: auto;
  padding: var(--management-content-padding);
}

.management-frame { width: min(100%, var(--management-detail-width)); margin-inline: auto; }
.management-frame--wide { width: 100%; }
.management-section-flow { display: flex; flex-direction: column; gap: var(--management-section-rhythm); }
.management-card-grid { display: grid; gap: var(--management-card-gap); }
.management-sticky-action { bottom: 0; padding-bottom: max(16px, env(safe-area-inset-bottom)); }

.management-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 0;
}

.management-page-header p {
  max-width: 72ch;
  margin-top: 8px;
  color: var(--management-ink-subtle);
}

.management-mobile-header {
  display: none;
  min-height: 56px;
  align-items: center;
  gap: 12px;
  border-bottom: 1px solid var(--management-hairline);
  padding-inline: 16px;
}

.management-theme [data-slot="card"] {
  --card-spacing: var(--management-content-padding);
  border: 1px solid var(--management-hairline);
  border-radius: var(--management-card-radius);
  box-shadow: none;
}

.management-theme [data-slot="card"][data-size="sm"] { --card-spacing: 16px; }

.management-theme [data-slot="button"],
body:has(.management-theme) > :where([data-base-ui-portal], [data-sonner-toaster]) [data-slot="button"] {
  border-radius: 9999px;
}

.management-theme :where(input, textarea, [data-slot="select-trigger"]),
body:has(.management-theme) > :where([data-base-ui-portal], [data-sonner-toaster]) :where(input, textarea, [data-slot="select-trigger"]) {
  border-color: var(--management-input);
  border-radius: var(--management-control-radius);
}

.management-status[data-tone="success"] { color: var(--management-success); }
.management-status[data-tone="warning"] { color: var(--management-warning); }
.management-status[data-tone="danger"] { color: var(--management-danger); }
.management-status[data-tone="information"] { color: var(--management-brand); }

.management-responsive-table { display: block; }
.management-responsive-cards { display: none; }

@media (max-width: 1023px) {
  .management-canvas { padding: 24px; }
  .management-section-flow { gap: 48px; }
}

@media (max-width: 767px) {
  .management-mobile-header { display: flex; }
  .management-canvas { padding: 20px 16px 96px; }
  .management-section-flow { gap: 40px; }
  .management-theme [data-slot="card"] { --card-spacing: 20px; }
  .management-theme [data-slot="card"][data-size="sm"] { --card-spacing: 16px; }
  .management-page-header { flex-direction: column; }
  .management-responsive-table { display: none; }
  .management-responsive-cards { display: grid; gap: 16px; }
  .management-theme :where(button, a, input, textarea, [data-slot="select-trigger"]) { min-height: 44px; }
}

@media (prefers-reduced-motion: reduce) {
  .management-theme *,
  .management-theme *::before,
  .management-theme *::after {
    scroll-behavior: auto !important;
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }
}
```

Keep the existing portal inheritance, `@theme inline`, `.dark`, and `body:has(.management-theme)` conditional reset rules exactly scoped and between those two edits; do not move them to global Preflight.

- [ ] **Step 5: Verify shared primitives remain citizen-safe**

Run:

```bash
git diff --exit-code -- components/ui/button.tsx components/ui/card.tsx
```

Expected: exit 0. Management button/card geometry is supplied by the scoped selectors from Step 4, so shared primitive geometry and auth/citizen consumers remain unchanged.

- [ ] **Step 6: Implement the shared page patterns**

Replace `components/admin/page-header.tsx` with:

```tsx
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  action,
  status,
  wide = false,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  status?: ReactNode;
  wide?: boolean;
}) {
  return <header className={cn("management-page-header management-frame", wide && "management-frame--wide")}>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl leading-tight md:text-3xl">{title}</h1>
        {status}
      </div>
      <p>{description}</p>
    </div>
    {action ? <div className="shrink-0">{action}</div> : null}
  </header>;
}
```

Replace `components/admin/status-badge.tsx` with:

```tsx
import { CheckCircle2, Circle, CircleAlert, CircleHelp, Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { projectManagementStatus } from "@/lib/management/status";

const icons = { circle: Circle, info: Info, check: CheckCircle2, warning: CircleAlert, error: CircleHelp } as const;

export function StatusBadge({ status }: { status: string }) {
  const view = projectManagementStatus(status);
  const Icon = icons[view.icon];
  return <Badge variant="outline" className="management-status gap-1.5 rounded-full" data-tone={view.tone}>
    <Icon data-testid="status-icon" aria-hidden="true" className="size-3.5" />
    {view.label}
  </Badge>;
}
```

Create `components/admin/collection-toolbar.tsx`:

```tsx
import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function CollectionToolbar({
  search,
  searchLabel,
  filters,
  hidden,
}: {
  search?: string;
  searchLabel: string;
  filters?: ReactNode;
  hidden?: Record<string, string>;
}) {
  return <form role="search" method="get" className="management-frame--wide flex flex-col gap-3 rounded-[20px] border border-border p-4 lg:flex-row lg:items-end">
    {Object.entries(hidden ?? {}).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm font-medium">
      {searchLabel}
      <span className="relative">
        <Search aria-hidden="true" className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input name="search" defaultValue={search} className="pl-9" />
      </span>
    </label>
    {filters}
    <Button type="submit" variant="outline">Terapkan</Button>
  </form>;
}
```

Create `components/admin/cursor-pagination.tsx`:

```tsx
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export function CursorPagination({ previousHref, nextHref }: { previousHref: string | null; nextHref: string | null }) {
  if (!previousHref && !nextHref) return null;
  return <nav aria-label="Navigasi halaman" className="flex items-center justify-between gap-3">
    {previousHref
      ? <Button variant="outline" render={<Link href={previousHref} />}><ChevronLeft aria-hidden="true" />Halaman sebelumnya</Button>
      : <span />}
    {nextHref
      ? <Button variant="outline" render={<Link href={nextHref} />}>Halaman berikutnya<ChevronRight aria-hidden="true" /></Button>
      : <span />}
  </nav>;
}
```

Create `components/admin/responsive-collection.tsx`:

```tsx
import type { ReactNode } from "react";

export function ResponsiveCollection({ label, table, cards }: { label: string; table: ReactNode; cards: ReactNode }) {
  return <section aria-label={label} className="management-frame--wide min-w-0">
    <div className="management-responsive-table overflow-x-auto">{table}</div>
    <div className="management-responsive-cards">{cards}</div>
  </section>;
}
```

Create `components/admin/page-state.tsx`:

```tsx
import type { ReactNode } from "react";
import { AlertCircle, Inbox, SearchX } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export function PageState({ kind, title, description, action }: {
  kind: "empty" | "filtered-empty" | "error";
  title: string;
  description: string;
  action?: ReactNode;
}) {
  if (kind === "error") return <Alert role="alert" variant="destructive">
    <AlertCircle aria-hidden="true" />
    <AlertTitle>{title}</AlertTitle>
    <AlertDescription>{description}</AlertDescription>
    {action}
  </Alert>;
  const Icon = kind === "filtered-empty" ? SearchX : Inbox;
  return <Empty role="status" className="border border-dashed border-border py-12">
    <EmptyHeader>
      <EmptyMedia variant="icon"><Icon aria-hidden="true" /></EmptyMedia>
      <EmptyTitle>{title}</EmptyTitle>
      <EmptyDescription>{description}</EmptyDescription>
    </EmptyHeader>
    {action ? <EmptyContent>{action}</EmptyContent> : null}
  </Empty>;
}
```

Create `hooks/use-media-query.ts` for every responsive Dialog/Sheet composition:

```ts
"use client";

import { useEffect, useState } from "react";

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}
```

- [ ] **Step 7: Add safe management-level loading, error, and not-found boundaries**

Create `app/(management)/loading.tsx`:

```tsx
import { Skeleton } from "@/components/ui/skeleton";

export default function ManagementLoading() {
  return <div role="status" aria-label="Memuat halaman" className="management-frame flex flex-col gap-6">
    <Skeleton className="h-9 w-64" />
    <Skeleton className="h-24 w-full rounded-[20px]" />
    <Skeleton className="h-72 w-full rounded-[20px]" />
  </div>;
}
```

Create `app/(management)/error.tsx`:

```tsx
"use client";

import { Button } from "@/components/ui/button";
import { PageState } from "@/components/admin/page-state";

export default function ManagementError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageState
    kind="error"
    title="Halaman tidak dapat dimuat"
    description="Data yang terakhir berhasil dimuat tidak diubah. Coba muat ulang; jika masalah berlanjut, periksa status layanan."
    action={<Button type="button" variant="outline" onClick={reset}>Coba lagi</Button>}
  />;
}
```

Create `app/(management)/not-found.tsx`:

```tsx
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PageState } from "@/components/admin/page-state";

export default function ManagementNotFound() {
  return <PageState
    kind="empty"
    title="Halaman tidak ditemukan"
    description="Objek tidak tersedia atau Anda tidak memiliki akses. Tidak ada detail tenant yang ditampilkan."
    action={<Button variant="outline" render={<Link href="/login" />}>Kembali ke akses akun</Button>}
  />;
}
```

- [ ] **Step 8: Run focused pattern tests and typecheck**

Run:

```bash
npm test -- tests/project-contract.test.ts tests/components/management-patterns.test.tsx
npm run typecheck
```

Expected: both commands PASS; the citizen CSS contract remains green and no generated primitive leaks global Preflight.

- [ ] **Step 9: Commit the visual foundation**

```bash
git add app/globals.css app/'(management)'/error.tsx app/'(management)'/loading.tsx app/'(management)'/not-found.tsx components/ui/accordion.tsx components/ui/breadcrumb.tsx components/ui/dropdown-menu.tsx components/admin/page-header.tsx components/admin/status-badge.tsx components/admin/collection-toolbar.tsx components/admin/cursor-pagination.tsx components/admin/page-state.tsx components/admin/responsive-collection.tsx hooks/use-media-query.ts tests/project-contract.test.ts tests/components/management-patterns.test.tsx package.json package-lock.json
git commit -m "feat: add management design system patterns"
```

### Task 3: Modernize the authenticated shell, navigation, breadcrumbs, workspace switching, help, and logout

**Files:**
- Modify: `lib/auth/actions.ts:1-83`
- Create: `components/admin/account-menu.tsx`
- Create: `components/admin/breadcrumbs.tsx`
- Create: `components/admin/workspace-switcher.tsx`
- Modify: `components/admin/admin-shell.tsx:1-101`
- Modify: `app/(management)/platform/layout.tsx:1-14`
- Modify: `app/(management)/workspace/[institutionSlug]/layout.tsx:1-23`
- Modify: `tests/components/admin-shell.test.tsx:1-95`
- Create: `tests/unit/auth-logout.test.ts`

**Interfaces:**
- Consumes: `VerifiedActor`, `VerifiedMembership`, Task 2 breadcrumb/dropdown/sidebar primitives, and the existing `createServerSupabase()` session boundary.
- Produces: `logout()`, `WorkspaceOption`, and `AdminShell({ scope, actor, institution?, workspaces?, children })`; later route pages rely on this shell for active navigation, breadcrumbs, main landmark, mobile focus restoration, and account actions.

- [ ] **Step 1: Write failing logout and shell behavior tests**

Create `tests/unit/auth-logout.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn().mockResolvedValue({ auth: { signOut: mocks.signOut } }),
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { logout } from "@/lib/auth/actions";

describe("management logout", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ends the Supabase session before redirecting to login", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    await logout();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledWith("/login?logout=success");
    expect(mocks.signOut.mock.invocationCallOrder[0]).toBeLessThan(mocks.redirect.mock.invocationCallOrder[0]);
  });

  it("does not claim logout success when sign-out fails", async () => {
    mocks.signOut.mockResolvedValue({ error: new Error("failed") });
    await expect(logout()).rejects.toThrow("Sesi tidak dapat diakhiri.");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
```

At the top of `tests/components/admin-shell.test.tsx`, mock the active path and logout action:

```tsx
const navigation = vi.hoisted(() => ({ pathname: "/platform/health" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/auth/actions", () => ({ logout: vi.fn() }));
```

Replace the first two shell tests with these contracts and keep the existing main-landmark/mobile-focus-restoration tests:

```tsx
it("marks only the current route and keeps platform navigation tenant-free", () => {
  render(<AdminShell
    scope="platform"
    actor={{ name: "Admin Platform", email: "platform@example.go.id" }}
  ><h1>Kesehatan</h1></AdminShell>);
  expect(screen.getByRole("link", { name: "Kesehatan" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Instansi" })).not.toHaveAttribute("aria-current");
  expect(screen.queryByRole("link", { name: "Knowledge" })).not.toBeInTheDocument();
});

it("shows breadcrumbs, help, account, logout, and a skip link", async () => {
  const user = userEvent.setup();
  render(<AdminShell
    scope="platform"
    actor={{ name: "Admin Platform", email: "platform@example.go.id" }}
  ><h1>Kesehatan</h1></AdminShell>);
  expect(screen.getByRole("link", { name: "Lewati ke konten utama" })).toHaveAttribute("href", "#management-content");
  expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Kesehatan");
  await user.click(screen.getByRole("button", { name: "Bantuan" }));
  expect(screen.getByRole("dialog", { name: "Bantuan manajemen" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Menu akun Admin Platform" }));
  expect(screen.getByText("platform@example.go.id")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Keluar" })).toBeInTheDocument();
});

it("shows a workspace switcher only for multiple active memberships", () => {
  navigation.pathname = "/workspace/ppid/knowledge";
  const workspaces = [
    { slug: "ppid", name: "PPID Kabupaten Bojonegoro" },
    { slug: "dinkes", name: "Dinas Kesehatan" },
  ];
  const { rerender } = render(<AdminShell
    scope="workspace"
    actor={{ name: "Admin", email: "admin@example.go.id" }}
    institution={workspaces[0]}
    workspaces={workspaces}
  ><h1>Knowledge</h1></AdminShell>);
  expect(screen.getByRole("combobox", { name: "Pilih workspace" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Knowledge" })).toHaveAttribute("aria-current", "page");

  rerender(<AdminShell
    scope="workspace"
    actor={{ name: "Admin", email: "admin@example.go.id" }}
    institution={workspaces[0]}
    workspaces={[workspaces[0]]}
  ><h1>Knowledge</h1></AdminShell>);
  expect(screen.queryByRole("combobox", { name: "Pilih workspace" })).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run the logout and shell tests to verify RED**

Run:

```bash
npm test -- tests/unit/auth-logout.test.ts tests/components/admin-shell.test.tsx
```

Expected: FAIL because `logout()` and the new `AdminShell` prop/behavior contract do not exist.

- [ ] **Step 3: Add server-confirmed logout**

Append to `lib/auth/actions.ts`:

```ts
export async function logout() {
  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error("Sesi tidak dapat diakhiri.");
  redirect("/login?logout=success");
}
```

- [ ] **Step 4: Implement account, breadcrumb, and workspace controls**

Create `components/admin/account-menu.tsx`:

```tsx
"use client";

import { LogOut, UserRound } from "lucide-react";
import { logout } from "@/lib/auth/actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function AccountMenu({ actor }: { actor: { name: string; email: string } }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" aria-label={`Menu akun ${actor.name}`} />}>
      <span className="grid size-8 place-items-center rounded-full bg-accent text-primary"><UserRound aria-hidden="true" /></span>
      <span className="hidden max-w-48 truncate text-left lg:block">{actor.name}</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72">
      <DropdownMenuLabel className="min-w-0">
        <span className="block truncate">{actor.name}</span>
        <span className="block truncate text-xs font-normal text-muted-foreground">{actor.email}</span>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <form action={logout}>
        <Button type="submit" variant="ghost" className="w-full justify-start"><LogOut aria-hidden="true" />Keluar</Button>
      </form>
    </DropdownMenuContent>
  </DropdownMenu>;
}
```

Create `components/admin/workspace-switcher.tsx`:

```tsx
"use client";

import { useRouter } from "next/navigation";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type WorkspaceOption = { slug: string; name: string };

export function WorkspaceSwitcher({ currentSlug, workspaces }: { currentSlug: string; workspaces: WorkspaceOption[] }) {
  const router = useRouter();
  if (workspaces.length < 2) return null;
  return <Select
    items={workspaces.map(({ slug, name }) => ({ value: slug, label: name }))}
    value={currentSlug}
    onValueChange={(slug) => { if (typeof slug === "string") router.push(`/workspace/${slug}`); }}
  >
    <SelectTrigger aria-label="Pilih workspace" className="w-full"><SelectValue /></SelectTrigger>
    <SelectContent><SelectGroup>{workspaces.map((workspace) => <SelectItem key={workspace.slug} value={workspace.slug}>{workspace.name}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
```

Create `components/admin/breadcrumbs.tsx`:

```tsx
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

const routeLabels: Record<string, string> = {
  platform: "Instansi",
  health: "Kesehatan",
  institutions: "Instansi",
  workspace: "Workspace",
  agent: "Agent & Skill",
  knowledge: "Knowledge",
  mcp: "Integrasi MCP",
  sandbox: "Sandbox",
  versions: "Versi",
  audit: "Audit",
};

export function ManagementBreadcrumbs({ institution }: { institution?: { slug: string; name: string } }) {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments[0] === "workspace" && institution
    ? [
        { href: `/workspace/${institution.slug}`, label: institution.name },
        ...segments.slice(2).map((segment, index) => ({
          href: `/workspace/${institution.slug}/${segments.slice(2, index + 3).join("/")}`,
          label: /^[0-9a-f-]{36}$/i.test(segment) ? "Detail" : routeLabels[segment] ?? decodeURIComponent(segment),
        })),
      ]
    : segments[0] === "platform"
      ? [
          { href: "/platform", label: "Instansi" },
          ...segments.slice(1).filter((segment) => segment !== "institutions").map((segment) => ({
            href: segment === "health" ? "/platform/health" : `/platform/institutions/${segment}`,
            label: /^[0-9a-f-]{36}$/i.test(segment) ? "Detail instansi" : routeLabels[segment] ?? decodeURIComponent(segment),
          })),
        ]
      : [];
  return <Breadcrumb aria-label="Breadcrumb">
    <BreadcrumbList>{crumbs.map((crumb, index) => {
      const current = index === crumbs.length - 1;
      return <span className="contents" key={crumb.href}>
        <BreadcrumbItem>{current
          ? <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
          : <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>}
        </BreadcrumbItem>
        {!current ? <BreadcrumbSeparator /> : null}
      </span>;
    })}</BreadcrumbList>
  </Breadcrumb>;
}
```

- [ ] **Step 5: Replace the shell with active contextual navigation and accessible top bar**

Replace `components/admin/admin-shell.tsx` with a client component using this exact prop and navigation contract; keep the existing Sidebar imports and add the imports shown here:

```tsx
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, ReactNode } from "react";
import {
  Activity, Bot, Boxes, CircleHelp, Database, FlaskConical,
  HeartPulse, Home, Landmark, PlugZap, ScrollText,
} from "lucide-react";
import { AccountMenu } from "@/components/admin/account-menu";
import { ManagementBreadcrumbs } from "@/components/admin/breadcrumbs";
import { WorkspaceSwitcher, type WorkspaceOption } from "@/components/admin/workspace-switcher";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent,
  SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton,
  SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";

type NavigationItem = { label: string; href: string; icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }> };
type AdminShellProps = {
  scope: "platform" | "workspace";
  actor: { name: string; email: string };
  institution?: WorkspaceOption;
  workspaces?: WorkspaceOption[];
  children: ReactNode;
};

function navigation(scope: AdminShellProps["scope"], slug?: string): NavigationItem[] {
  if (scope === "platform") return [
    { label: "Instansi", href: "/platform", icon: Landmark },
    { label: "Kesehatan", href: "/platform/health", icon: HeartPulse },
  ];
  const base = `/workspace/${slug}`;
  return [
    { label: "Ringkasan", href: base, icon: Home },
    { label: "Agent & Skill", href: `${base}/agent`, icon: Bot },
    { label: "Knowledge", href: `${base}/knowledge`, icon: Database },
    { label: "Integrasi MCP", href: `${base}/mcp`, icon: PlugZap },
    { label: "Sandbox", href: `${base}/sandbox`, icon: FlaskConical },
    { label: "Versi", href: `${base}/versions`, icon: Boxes },
    { label: "Audit", href: `${base}/audit`, icon: ScrollText },
  ];
}

function ShellLink({ item, active }: { item: NavigationItem; active: boolean }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const Icon = item.icon;
  return <SidebarMenuItem>
    <SidebarMenuButton isActive={active} render={<Link href={item.href} aria-current={active ? "page" : undefined} onClick={() => { if (isMobile) setOpenMobile(false); }} />}>
      <Icon aria-hidden="true" />
      <span>{item.label}</span>
    </SidebarMenuButton>
  </SidebarMenuItem>;
}

export function AdminShell({ scope, actor, institution, workspaces = [], children }: AdminShellProps) {
  if (scope === "workspace" && !institution) throw new Error("Metadata instansi wajib untuk workspace.");
  const pathname = usePathname();
  const items = navigation(scope, institution?.slug);
  const activeHref = items
    .filter((item) => pathname === item.href || (item.href !== `/workspace/${institution?.slug}` && pathname.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return <div className="management-theme">
    <a className="management-skip-link" href="#management-content">Lewati ke konten utama</a>
    <SidebarProvider>
      <Sidebar collapsible="offcanvas">
        <SidebarHeader className="gap-4 border-b border-sidebar-border p-4">
          <Link href={scope === "platform" ? "/platform" : `/workspace/${institution!.slug}`} className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"><Activity aria-hidden="true" /></span>
            <span className="min-w-0"><strong className="block truncate">Gov-Agent</strong><span className="block truncate text-xs text-muted-foreground">{scope === "platform" ? "Platform" : institution!.name}</span></span>
          </Link>
          {scope === "workspace" ? <WorkspaceSwitcher currentSlug={institution!.slug} workspaces={workspaces} /> : null}
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Manajemen</SidebarGroupLabel>
            <SidebarGroupContent><nav aria-label={scope === "platform" ? "Navigasi platform" : "Navigasi workspace"}><SidebarMenu>
              {items.map((item) => <ShellLink key={item.href} item={item} active={item.href === activeHref} />)}
            </SidebarMenu></nav></SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="border-t border-sidebar-border p-4"><span className="truncate text-sm">{actor.name}</span></SidebarFooter>
      </Sidebar>
      <SidebarInset id="management-content" tabIndex={-1}>
        <header className="flex min-h-16 items-center gap-3 border-b border-border px-4 md:px-8">
          <SidebarTrigger aria-label="Buka navigasi" />
          <div className="min-w-0 flex-1"><ManagementBreadcrumbs institution={institution} /></div>
          <Dialog>
            <DialogTrigger render={<Button variant="ghost" aria-label="Bantuan" />}><CircleHelp aria-hidden="true" /><span className="hidden md:inline">Bantuan</span></DialogTrigger>
            <DialogContent><DialogHeader><DialogTitle>Bantuan manajemen</DialogTitle><DialogDescription>Gunakan navigasi kontekstual untuk berpindah area. Status gagal dan tidak pasti selalu menyertakan tindakan recovery; hubungi Platform Admin jika akses workspace terblokir.</DialogDescription></DialogHeader></DialogContent>
          </Dialog>
          <AccountMenu actor={actor} />
        </header>
        <div className="management-canvas">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  </div>;
}
```

- [ ] **Step 6: Pass only verified navigation metadata from layouts**

Replace the `AdminShell` calls in both layouts with:

```tsx
// app/(management)/platform/layout.tsx
<AdminShell
  scope="platform"
  actor={{ name: actor.displayName ?? actor.email, email: actor.email }}
>
  {children}
</AdminShell>
```

```tsx
// app/(management)/workspace/[institutionSlug]/layout.tsx
<AdminShell
  scope="workspace"
  actor={{ name: actor.displayName ?? actor.email, email: actor.email }}
  institution={{ slug: membership.institutionSlug, name: membership.institutionName }}
  workspaces={actor.memberships
    .filter((item) => item.institutionStatus === "active" && item.membershipStatus === "active")
    .map((item) => ({ slug: item.institutionSlug, name: item.institutionName }))}
>
  {children}
</AdminShell>
```

- [ ] **Step 7: Run shell, auth, accessibility-adjacent component tests and lint**

Run:

```bash
npm test -- tests/unit/auth-logout.test.ts tests/unit/auth-access.test.ts tests/components/admin-shell.test.tsx
npm run lint
npm run typecheck
```

Expected: all commands PASS; the shell has one `main`, the mobile Sheet restores focus, active navigation uses `aria-current="page"`, and platform navigation contains no tenant configuration links.

- [ ] **Step 8: Commit the authenticated shell**

```bash
git add lib/auth/actions.ts components/admin/account-menu.tsx components/admin/breadcrumbs.tsx components/admin/workspace-switcher.tsx components/admin/admin-shell.tsx app/'(management)'/platform/layout.tsx app/'(management)'/workspace/'[institutionSlug]'/layout.tsx tests/components/admin-shell.test.tsx tests/unit/auth-logout.test.ts
git commit -m "feat: modernize management shell navigation"
```

### Task 4: Replace the first-agent dashboard with an adaptive multi-agent workspace overview

**Files:**
- Create: `lib/workspace/overview.ts`
- Modify: `lib/workspace/readiness.ts:1-37`
- Create: `components/admin/workspace-overview.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/page.tsx:1-56`
- Replace: `tests/unit/workspace-summary.test.ts`
- Modify: `tests/components/onboarding-checklist.test.tsx`

**Interfaces:**
- Consumes: guarded `institutionId`, `institutionSlug`, the existing scenario-readiness rules, safe audit metadata, and semantic page/status primitives.
- Produces: `WorkspaceOverviewViewModel`, `buildWorkspaceOverview(input)`, `getWorkspaceOverview(input)`, and `WorkspaceOverview`; Agent/Knowledge/MCP/Sandbox/Versions links are complete scoped URLs.

- [ ] **Step 1: Write failing multi-agent aggregation and next-action tests**

Replace `tests/unit/workspace-summary.test.ts` with:

```ts
import { describe, expect, it } from "vitest";
import { buildWorkspaceOverview } from "@/lib/workspace/overview";

const base = {
  institutionName: "PPID Bojonegoro",
  institutionSlug: "ppid-bojonegoro",
  knowledge: [
    { status: "ready" as const },
    { status: "processing" as const },
    { status: "failed" as const },
  ],
  connections: [
    { status: "healthy" as const },
    { status: "unhealthy" as const },
    { status: "unknown" as const },
  ],
  activity: [{ id: 1, action: "agent.updated", objectType: "agent", result: "success", createdAt: "2026-07-22T03:00:00.000Z", metadata: { status: "draft" } }],
};

describe("adaptive workspace overview", () => {
  it("uses onboarding mode and one next-best action when no active version exists", () => {
    const view = buildWorkspaceOverview({
      ...base,
      connections: [{ status: "healthy" as const }],
      agents: [{
        id: "00000000-0000-4000-8000-000000000101",
        name: "Agent PPID",
        status: "draft" as const,
        activeVersionId: null,
        activeVersionNumber: null,
        identityComplete: true,
        activeSkillCount: 1,
        requiredScenariosReady: true,
      }],
    });
    expect(view.mode).toBe("onboarding");
    expect(view.nextAction).toEqual({
      label: "Publikasikan agent pertama",
      href: "/workspace/ppid-bojonegoro/versions?agentId=00000000-0000-4000-8000-000000000101",
    });
    expect(view.progress).toEqual({ completed: 4, total: 5 });
  });

  it("aggregates every agent instead of using the first agent as a proxy", () => {
    const view = buildWorkspaceOverview({
      ...base,
      agents: [
        { id: "a", name: "Agent awal", status: "draft" as const, activeVersionId: null, activeVersionNumber: null, identityComplete: false, activeSkillCount: 0, requiredScenariosReady: false },
        { id: "b", name: "Agent aktif", status: "published" as const, activeVersionId: "v2", activeVersionNumber: 2, identityComplete: true, activeSkillCount: 2, requiredScenariosReady: true },
        { id: "c", name: "Agent lain", status: "published" as const, activeVersionId: "v4", activeVersionNumber: 4, identityComplete: true, activeSkillCount: 1, requiredScenariosReady: true },
      ],
    });
    expect(view.mode).toBe("operational");
    expect(view.agentCounts).toEqual({ draft: 1, published: 2 });
    expect(view.activeVersions).toEqual([
      { agentId: "b", agentName: "Agent aktif", versionNumber: 2 },
      { agentId: "c", agentName: "Agent lain", versionNumber: 4 },
    ]);
    expect(view.knowledgeCounts).toEqual({ ready: 1, processing: 1, failed: 1 });
    expect(view.connectionCounts).toEqual({ healthy: 1, degraded: 1, unknown: 1 });
  });

  it("never invents percentages and deep-links the earliest real blocker", () => {
    const view = buildWorkspaceOverview({ ...base, agents: [] });
    expect(view.progress).toEqual({ completed: 1, total: 5 });
    expect(view.nextAction).toEqual({ label: "Buat agent pertama", href: "/workspace/ppid-bojonegoro/agent" });
    expect(JSON.stringify(view)).not.toContain("percent");
  });
});
```

- [ ] **Step 2: Run the aggregation tests to verify RED**

Run:

```bash
npm test -- tests/unit/workspace-summary.test.ts
```

Expected: FAIL because `lib/workspace/overview.ts` does not exist.

- [ ] **Step 3: Implement the pure adaptive view-model**

Create the types and pure projection at the top of `lib/workspace/overview.ts`:

```ts
import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { sanitizeAuditMetadata } from "@/lib/audit/sanitize";
import { areRequiredScenariosReady } from "./readiness";

type OverviewAgent = {
  id: string;
  name: string;
  status: "draft" | "published";
  activeVersionId: string | null;
  activeVersionNumber: number | null;
  identityComplete: boolean;
  activeSkillCount: number;
  requiredScenariosReady: boolean;
};

type OverviewInput = {
  institutionName: string;
  institutionSlug: string;
  agents: OverviewAgent[];
  knowledge: Array<{ status: "pending" | "processing" | "ready" | "failed" }>;
  connections: Array<{ status: "healthy" | "unhealthy" | "unknown" }>;
  activity: Array<{
    id: number;
    action: string;
    objectType: string;
    result: string;
    createdAt: string;
    metadata: Record<string, unknown>;
  }>;
};

export type WorkspaceOverviewViewModel = {
  institutionName: string;
  mode: "onboarding" | "operational";
  progress: { completed: number; total: number };
  nextAction: { label: string; href: string } | null;
  blockers: Array<{ label: string; href: string }>;
  agentCounts: { draft: number; published: number };
  knowledgeCounts: { ready: number; processing: number; failed: number };
  connectionCounts: { healthy: number; degraded: number; unknown: number };
  activeVersions: Array<{ agentId: string; agentName: string; versionNumber: number }>;
  activity: OverviewInput["activity"];
};

function countBy<T extends string>(values: T[]) {
  return values.reduce<Record<string, number>>((counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }), {});
}

export function buildWorkspaceOverview(input: OverviewInput): WorkspaceOverviewViewModel {
  const base = `/workspace/${input.institutionSlug}`;
  const unconfiguredAgent = input.agents.find((agent) => !agent.identityComplete || agent.activeSkillCount === 0);
  const scenarioBlockedAgent = input.agents.find((agent) => !agent.requiredScenariosReady);
  const unpublishedAgent = input.agents.find((agent) => agent.activeVersionId === null);
  const configured = input.agents.length > 0 && !unconfiguredAgent;
  const knowledgeReady = input.knowledge.some((source) => source.status === "ready");
  const mcpHealthy = input.connections.length > 0 && input.connections.every((connection) => connection.status === "healthy");
  const scenariosReady = input.agents.length > 0 && input.agents.every((agent) => agent.requiredScenariosReady);
  const published = input.agents.some((agent) => agent.activeVersionId !== null);
  const prerequisites = [configured, knowledgeReady, mcpHealthy, scenariosReady, published];
  const blockers = [
    ...(!input.agents.length ? [{ label: "Belum ada agent", href: `${base}/agent` }] : []),
    ...(unconfiguredAgent ? [{ label: `${unconfiguredAgent.name} belum lengkap`, href: `${base}/agent/${unconfiguredAgent.id}` }] : []),
    ...(!knowledgeReady ? [{ label: "Belum ada knowledge siap", href: `${base}/knowledge` }] : []),
    ...(!mcpHealthy ? [{ label: "Koneksi MCP belum seluruhnya sehat", href: `${base}/mcp` }] : []),
    ...(scenarioBlockedAgent ? [{ label: `Skenario wajib ${scenarioBlockedAgent.name} perlu dijalankan`, href: `${base}/sandbox?agentId=${scenarioBlockedAgent.id}&target=draft` }] : []),
    ...(!published && unpublishedAgent ? [{ label: "Belum ada versi aktif", href: `${base}/versions?agentId=${unpublishedAgent.id}` }] : []),
  ];
  const nextAction = !input.agents.length
    ? { label: "Buat agent pertama", href: `${base}/agent` }
    : unconfiguredAgent
      ? { label: `Lengkapi ${unconfiguredAgent.name}`, href: `${base}/agent/${unconfiguredAgent.id}` }
      : !knowledgeReady
        ? { label: "Tambahkan knowledge resmi", href: `${base}/knowledge` }
        : !mcpHealthy
          ? { label: "Pulihkan integrasi MCP", href: `${base}/mcp` }
          : scenarioBlockedAgent
            ? { label: `Jalankan skenario ${scenarioBlockedAgent.name}`, href: `${base}/sandbox?agentId=${scenarioBlockedAgent.id}&target=draft` }
            : !published && unpublishedAgent
              ? { label: "Publikasikan agent pertama", href: `${base}/versions?agentId=${unpublishedAgent.id}` }
              : blockers[0] ? { label: blockers[0].label, href: blockers[0].href } : null;
  const agentCounts = countBy(input.agents.map((agent) => agent.status));
  const knowledgeCounts = countBy(input.knowledge.map((source) => source.status));
  const connectionCounts = countBy(input.connections.map((connection) => connection.status === "unhealthy" ? "degraded" : connection.status));
  return {
    institutionName: input.institutionName,
    mode: published ? "operational" : "onboarding",
    progress: { completed: prerequisites.filter(Boolean).length, total: prerequisites.length },
    nextAction,
    blockers,
    agentCounts: { draft: agentCounts.draft ?? 0, published: agentCounts.published ?? 0 },
    knowledgeCounts: { ready: knowledgeCounts.ready ?? 0, processing: (knowledgeCounts.pending ?? 0) + (knowledgeCounts.processing ?? 0), failed: knowledgeCounts.failed ?? 0 },
    connectionCounts: { healthy: connectionCounts.healthy ?? 0, degraded: connectionCounts.degraded ?? 0, unknown: connectionCounts.unknown ?? 0 },
    activeVersions: input.agents.flatMap((agent) => agent.activeVersionId && agent.activeVersionNumber !== null
      ? [{ agentId: agent.id, agentName: agent.name, versionNumber: agent.activeVersionNumber }]
      : []),
    activity: input.activity,
  };
}
```

- [ ] **Step 4: Run the pure projection tests to verify GREEN**

Run:

```bash
npm test -- tests/unit/workspace-summary.test.ts
```

Expected: PASS with 3 tests.

- [ ] **Step 5: Implement the guarded server adapter without first-agent limits**

Append this adapter to `lib/workspace/overview.ts`:

```ts
export async function getWorkspaceOverview({
  institutionId,
  institutionName,
  institutionSlug,
}: {
  institutionId: string;
  institutionName: string;
  institutionSlug: string;
}) {
  const supabase = createAdminSupabase();
  const [agentsResult, skillsResult, knowledgeResult, connectionsResult, scenariosResult, versionsResult, activityResult] = await Promise.all([
    supabase.from("agents").select("id,name,status,description,instructions,fallback_message,active_version_id,updated_at").eq("institution_id", institutionId).order("updated_at", { ascending: false }),
    supabase.from("skills").select("id,agent_id,is_active").eq("institution_id", institutionId),
    supabase.from("knowledge_sources").select("status").eq("institution_id", institutionId).eq("is_active", true),
    supabase.from("mcp_connections").select("status").eq("institution_id", institutionId),
    supabase.from("agent_test_scenarios").select("id,agent_id,is_required,last_run_id,sandbox_runs!agent_test_scenarios_last_run_fk(id,scenario_id,agent_id,status,target,created_at)").eq("institution_id", institutionId).eq("is_required", true),
    supabase.from("agent_versions").select("id,agent_id,version_number").eq("institution_id", institutionId),
    supabase.from("audit_events").select("id,action,object_type,result,created_at,metadata").eq("institution_id", institutionId).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(8),
  ]);
  const failure = [agentsResult, skillsResult, knowledgeResult, connectionsResult, scenariosResult, versionsResult, activityResult]
    .find((result) => result.error)?.error;
  if (failure) throw new Error("Ringkasan workspace tidak dapat dimuat.");
  const versions = new Map((versionsResult.data ?? []).map((version) => [version.id, version]));
  const skills = skillsResult.data ?? [];
  const scenarios = scenariosResult.data ?? [];
  const agents = (agentsResult.data ?? []).map((agent) => {
    const required = scenarios.filter((scenario) => scenario.agent_id === agent.id).map((scenario) => ({
      id: scenario.id,
      agentId: scenario.agent_id,
      required: scenario.is_required,
      lastRunId: scenario.last_run_id,
      run: scenario.sandbox_runs ? {
        id: scenario.sandbox_runs.id,
        scenarioId: scenario.sandbox_runs.scenario_id,
        agentId: scenario.sandbox_runs.agent_id,
        status: scenario.sandbox_runs.status,
        target: scenario.sandbox_runs.target,
        createdAt: scenario.sandbox_runs.created_at,
      } : null,
    }));
    const activeVersion = agent.active_version_id ? versions.get(agent.active_version_id) : undefined;
    return {
      id: agent.id,
      name: agent.name,
      status: agent.status,
      activeVersionId: agent.active_version_id,
      activeVersionNumber: activeVersion?.agent_id === agent.id ? activeVersion.version_number : null,
      identityComplete: [agent.name, agent.description, agent.instructions, agent.fallback_message].every((value) => value.trim().length > 0),
      activeSkillCount: skills.filter((skill) => skill.agent_id === agent.id && skill.is_active).length,
      requiredScenariosReady: areRequiredScenariosReady({ id: agent.id, updatedAt: agent.updated_at }, required),
    };
  });
  return buildWorkspaceOverview({
    institutionName,
    institutionSlug,
    agents,
    knowledge: knowledgeResult.data ?? [],
    connections: connectionsResult.data ?? [],
    activity: (activityResult.data ?? []).map((event) => ({
      id: event.id,
      action: event.action,
      objectType: event.object_type,
      result: event.result,
      createdAt: event.created_at,
      metadata: sanitizeAuditMetadata((event.metadata ?? {}) as Record<string, unknown>),
    })),
  });
}
```

- [ ] **Step 6: Build separate onboarding and operational compositions**

Create `components/admin/workspace-overview.tsx`:

```tsx
import Link from "next/link";
import { AlertTriangle, ArrowRight, Bot, Database, PlugZap } from "lucide-react";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { WorkspaceOverviewViewModel } from "@/lib/workspace/overview";

function CountCard({ title, values, icon: Icon }: { title: string; values: Array<[string, number]>; icon: typeof Bot }) {
  return <Card><CardHeader><CardTitle className="flex items-center gap-2"><Icon aria-hidden="true" />{title}</CardTitle></CardHeader><CardContent><dl className="grid grid-cols-2 gap-3">{values.map(([label, count]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="text-xl font-medium">{count}</dd></div>)}</dl></CardContent></Card>;
}

export function WorkspaceOverview({ view }: { view: WorkspaceOverviewViewModel }) {
  return <div className="management-frame--wide management-section-flow">
    {view.mode === "onboarding" ? <section aria-labelledby="onboarding-title" className="management-frame flex flex-col gap-4">
      <div><p className="text-sm text-muted-foreground">Selamat datang di {view.institutionName}</p><h2 id="onboarding-title" className="text-2xl">Siapkan operasi pertama</h2></div>
      <p>{view.progress.completed} dari {view.progress.total} prasyarat nyata telah selesai. Tidak ada persentase estimasi.</p>
      {view.nextAction ? <Button className="self-start" render={<Link href={view.nextAction.href} />}>{view.nextAction.label}<ArrowRight aria-hidden="true" /></Button> : null}
      <ul className="grid gap-2">{view.blockers.map((blocker) => <li key={blocker.href}><Link className="flex items-center gap-2 text-primary hover:underline" href={blocker.href}><AlertTriangle aria-hidden="true" className="size-4" />{blocker.label}</Link></li>)}</ul>
    </section> : <section aria-labelledby="operations-title" className="management-frame flex flex-col gap-4">
      <div><p className="text-sm text-muted-foreground">{view.institutionName}</p><h2 id="operations-title" className="text-2xl">Pusat operasi</h2></div>
      {view.blockers.length ? <div className="rounded-[20px] border border-border p-4"><strong>Perlu tindakan</strong><ul className="mt-2 grid gap-2">{view.blockers.map((blocker) => <li key={blocker.href}><Link className="text-primary hover:underline" href={blocker.href}>{blocker.label}</Link></li>)}</ul></div> : <StatusBadge status="healthy" />}
    </section>}
    <section aria-label="Ringkasan status" className="management-card-grid md:grid-cols-2 xl:grid-cols-3">
      <CountCard title="Agent" icon={Bot} values={[["Draft", view.agentCounts.draft], ["Dipublikasikan", view.agentCounts.published]]} />
      <CountCard title="Knowledge" icon={Database} values={[["Siap", view.knowledgeCounts.ready], ["Diproses", view.knowledgeCounts.processing], ["Gagal", view.knowledgeCounts.failed]]} />
      <CountCard title="MCP" icon={PlugZap} values={[["Sehat", view.connectionCounts.healthy], ["Terdegradasi", view.connectionCounts.degraded], ["Tidak pasti", view.connectionCounts.unknown]]} />
    </section>
    <section aria-labelledby="active-versions-title" className="management-frame"><h2 id="active-versions-title" className="text-xl">Versi aktif per agent</h2><div className="mt-4 grid gap-3">{view.activeVersions.map((version) => <Card key={version.agentId} size="sm"><CardHeader><CardTitle>{version.agentName}</CardTitle><CardDescription>Versi {version.versionNumber}</CardDescription></CardHeader></Card>)}</div></section>
    <section aria-labelledby="activity-title" className="management-frame"><h2 id="activity-title" className="text-xl">Aktivitas terbaru</h2><ol className="mt-4 grid gap-3">{view.activity.map((event) => <li key={event.id} className="rounded-[20px] border border-border p-4"><div className="flex flex-wrap items-center gap-2"><strong>{event.action}</strong><StatusBadge status={event.result} /></div><p className="text-sm text-muted-foreground">{event.objectType} · <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString("id-ID")}</time></p></li>)}</ol></section>
  </div>;
}
```

- [ ] **Step 7: Replace the dashboard route with the guarded adapter**

Replace `app/(management)/workspace/[institutionSlug]/page.tsx` with:

```tsx
import { PageHeader } from "@/components/admin/page-header";
import { WorkspaceOverview } from "@/components/admin/workspace-overview";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getWorkspaceOverview } from "@/lib/workspace/overview";

export default async function WorkspaceSummaryPage({ params }: { params: Promise<{ institutionSlug: string }> }) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const view = await getWorkspaceOverview({
    institutionId: membership.institutionId,
    institutionName: membership.institutionName,
    institutionSlug,
  });
  return <div className="flex flex-col gap-6">
    <PageHeader wide title="Ringkasan workspace" description="Prasyarat nyata, status seluruh agent, dan tindakan berikutnya untuk operasi harian." />
    <WorkspaceOverview view={view} />
  </div>;
}
```

- [ ] **Step 8: Run overview tests and ensure the old first-agent query is gone**

Run:

```bash
npm test -- tests/unit/workspace-summary.test.ts tests/components/onboarding-checklist.test.tsx
rg -n "limit\(1\)\.maybeSingle|agent pertama" app/'(management)'/workspace/'[institutionSlug]'/page.tsx lib/workspace/overview.ts
npm run typecheck
```

Expected: tests and typecheck PASS; `rg` returns no matches.

- [ ] **Step 9: Commit the adaptive overview**

```bash
git add lib/workspace/overview.ts lib/workspace/readiness.ts components/admin/workspace-overview.tsx app/'(management)'/workspace/'[institutionSlug]'/page.tsx tests/unit/workspace-summary.test.ts tests/components/onboarding-checklist.test.tsx
git commit -m "feat: add adaptive multi-agent overview"
```

### Task 5: Add the server-searched, filtered, responsive, cursor-paged agent collection

**Files:**
- Create: `lib/agents/queries.ts`
- Create: `components/agents/agent-collection.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/agent/page.tsx:1-18`
- Create: `tests/unit/agent-query.test.ts`
- Create: `tests/components/agent-collection.test.tsx`

**Interfaces:**
- Consumes: Task 1 `StableCursor`/`CursorPage`, guarded `institutionId`, existing `createAgentAction`, and Task 2 collection patterns.
- Produces: `AgentCollectionQuery`, `AgentCollectionItem`, `parseAgentCollectionQuery()`, and `getAgentCollection()` with default size 25 and stable `(updated_at DESC, id DESC)` ordering.

- [ ] **Step 1: Write failing query and responsive collection tests**

Create `tests/unit/agent-query.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { parseAgentCollectionQuery } from "@/lib/agents/queries";

describe("agent collection query", () => {
  it("normalizes URL search/status and fixes the page size at 25", () => {
    expect(parseAgentCollectionQuery({ search: "  layanan  ", status: "published" })).toEqual({
      search: "layanan",
      status: "published",
      cursor: null,
      limit: 25,
    });
  });

  it("normalizes non-allowlisted status and malformed cursors to the first page", () => {
    expect(parseAgentCollectionQuery({ status: "deleted", cursor: "bad" })).toEqual({
      search: undefined,
      status: undefined,
      cursor: null,
      limit: 25,
    });
  });
});
```

Create `tests/components/agent-collection.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentCollection } from "@/components/agents/agent-collection";

const item = {
  id: "00000000-0000-4000-8000-000000000201",
  name: "Agent PPID",
  description: "Melayani informasi publik.",
  status: "published" as const,
  activeVersionNumber: 3,
  updatedAt: "2026-07-22T03:00:00.000Z",
};

describe("AgentCollection", () => {
  it("renders equivalent desktop and mobile data with one editor destination", () => {
    render(<AgentCollection institutionSlug="ppid" items={[item]} />);
    expect(screen.getAllByText("Agent PPID")).toHaveLength(2);
    expect(screen.getAllByText("Versi aktif 3")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Buka Agent PPID" })).toHaveLength(2);
    for (const link of screen.getAllByRole("link", { name: "Buka Agent PPID" })) {
      expect(link).toHaveAttribute("href", `/workspace/ppid/agent/${item.id}`);
    }
  });
});
```

- [ ] **Step 2: Run the focused tests to verify RED**

Run:

```bash
npm test -- tests/unit/agent-query.test.ts tests/components/agent-collection.test.tsx
```

Expected: FAIL because the query adapter and collection component are missing.

- [ ] **Step 3: Implement URL parsing and stable server pagination**

Create `lib/agents/queries.ts`:

```ts
import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { cursorPage, escapePostgrestLike, parseCursor, quotePostgrestValue, readSearchParam, validateCursor, type CursorPage, type SearchParamValue } from "@/lib/management/query";

export type AgentCollectionItem = {
  id: string;
  name: string;
  description: string;
  status: "draft" | "published";
  activeVersionNumber: number | null;
  updatedAt: string;
};

export type AgentCollectionQuery = {
  search?: string;
  status?: "draft" | "published";
  cursor: ReturnType<typeof parseCursor>;
  limit: 25;
};

export function parseAgentCollectionQuery(input: Record<string, SearchParamValue>): AgentCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "draft" || statusValue === "published" ? statusValue : undefined;
  let cursor: ReturnType<typeof parseCursor> = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input.cursor)), {
      value: z.iso.datetime({ offset: true }),
      id: z.uuid(),
    });
  } catch { cursor = null; }
  return { search, status, cursor, limit: 25 };
}

export async function getAgentCollection(
  institutionId: string,
  query: AgentCollectionQuery,
): Promise<CursorPage<AgentCollectionItem>> {
  const supabase = createAdminSupabase();
  const backwards = query.cursor?.direction === "previous";
  let request = supabase.from("agents")
    .select("id,name,description,status,active_version_id,updated_at")
    .eq("institution_id", z.uuid().parse(institutionId))
    .order("updated_at", { ascending: backwards })
    .order("id", { ascending: backwards })
    .limit(query.limit + 1);
  if (query.search) {
    const pattern = quotePostgrestValue(`%${escapePostgrestLike(query.search)}%`);
    request = request.or(`name.ilike.${pattern},description.ilike.${pattern}`);
  }
  if (query.status) request = request.eq("status", query.status);
  if (query.cursor) {
    const operator = backwards ? "gt" : "lt";
    const value = quotePostgrestValue(query.cursor.value);
    request = request.or(`updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${query.cursor.id})`);
  }
  const { data, error } = await request;
  if (error) throw new Error("Daftar agent tidak dapat dimuat.");
  const activeVersionIds = data.flatMap((agent) => agent.active_version_id ? [agent.active_version_id] : []);
  const versionsResult = activeVersionIds.length
    ? await supabase.from("agent_versions").select("id,agent_id,version_number").eq("institution_id", institutionId).in("id", activeVersionIds)
    : { data: [], error: null };
  if (versionsResult.error) throw new Error("Ringkasan versi agent tidak dapat dimuat.");
  const versions = new Map((versionsResult.data ?? []).map((version) => [version.id, version]));
  return cursorPage({
    rows: data.map((agent) => {
      const active = agent.active_version_id ? versions.get(agent.active_version_id) : undefined;
      return {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        status: agent.status,
        activeVersionNumber: active?.agent_id === agent.id ? active.version_number : null,
        updatedAt: agent.updated_at,
      };
    }),
    limit: query.limit,
    incoming: query.cursor,
    cursorFor: (agent) => ({ value: agent.updatedAt, id: agent.id }),
  });
}
```

- [ ] **Step 4: Implement the responsive agent collection**

Create `components/agents/agent-collection.tsx`:

```tsx
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AgentCollectionItem } from "@/lib/agents/queries";

function versionLabel(item: AgentCollectionItem) {
  return item.activeVersionNumber === null ? "Belum ada versi aktif" : `Versi aktif ${item.activeVersionNumber}`;
}

export function AgentCollection({ institutionSlug, items }: { institutionSlug: string; items: AgentCollectionItem[] }) {
  const href = (id: string) => `/workspace/${institutionSlug}/agent/${id}`;
  return <ResponsiveCollection
    label="Daftar agent"
    table={<Table><TableHeader><TableRow><TableHead>Agent</TableHead><TableHead>Status</TableHead><TableHead>Versi</TableHead><TableHead>Diperbarui</TableHead><TableHead className="text-right">Tindakan</TableHead></TableRow></TableHeader><TableBody>{items.map((item) => <TableRow key={item.id}><TableCell><strong>{item.name}</strong><span className="block max-w-xl text-sm text-muted-foreground">{item.description || "Belum ada deskripsi."}</span></TableCell><TableCell><StatusBadge status={item.status} /></TableCell><TableCell>{versionLabel(item)}</TableCell><TableCell><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString("id-ID")}</time></TableCell><TableCell className="text-right"><Button variant="outline" render={<Link aria-label={`Buka ${item.name}`} href={href(item.id)} />}>Buka editor<ArrowRight aria-hidden="true" /></Button></TableCell></TableRow>)}</TableBody></Table>}
    cards={items.map((item) => <Card key={item.id}><CardHeader><CardTitle>{item.name}</CardTitle><CardDescription>{item.description || "Belum ada deskripsi."}</CardDescription></CardHeader><CardContent className="flex flex-col gap-3"><StatusBadge status={item.status} /><p>{versionLabel(item)}</p><time className="text-sm text-muted-foreground" dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString("id-ID")}</time><Button variant="outline" render={<Link aria-label={`Buka ${item.name}`} href={href(item.id)} />}>Buka editor<ArrowRight aria-hidden="true" /></Button></CardContent></Card>)}
  />;
}
```

- [ ] **Step 5: Replace the agent collection route with URL-backed controls**

Replace `app/(management)/workspace/[institutionSlug]/agent/page.tsx` with:

```tsx
import { createAgentAction } from "./actions";
import { AgentCollection } from "@/components/agents/agent-collection";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getAgentCollection, parseAgentCollectionQuery } from "@/lib/agents/queries";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { hrefWithQuery } from "@/lib/management/query";

export default async function AgentListPage({ params, searchParams }: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionSlug }, raw] = await Promise.all([params, searchParams]);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const query = parseAgentCollectionQuery(raw);
  const page = await getAgentCollection(membership.institutionId, query);
  const pathname = `/workspace/${institutionSlug}/agent`;
  const current = { search: query.search, status: query.status };
  return <div className="flex flex-col gap-6">
    <PageHeader wide title="Agent & Skill" description="Kelola setiap agent, versi aktif, keahlian, sumber, dan skenario uji." action={<form action={createAgentAction.bind(null, institutionSlug)}><Button type="submit">Buat agent</Button></form>} />
    <CollectionToolbar search={query.search} searchLabel="Cari nama atau deskripsi agent" filters={<Field><FieldLabel htmlFor="agent-status">Status</FieldLabel><Select name="status" defaultValue={query.status ?? "all"}><SelectTrigger id="agent-status"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">Semua status</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="published">Dipublikasikan</SelectItem></SelectGroup></SelectContent></Select></Field>} />
    {page.items.length
      ? <AgentCollection institutionSlug={institutionSlug} items={page.items} />
      : <PageState kind={query.search || query.status ? "filtered-empty" : "empty"} title={query.search || query.status ? "Tidak ada agent yang cocok" : "Belum ada agent"} description={query.search || query.status ? "Ubah search atau status untuk melihat agent lain." : "Buat agent untuk mulai menyusun konfigurasi layanan."} />}
    <CursorPagination
      previousHref={page.previousCursor ? hrefWithQuery(pathname, current, { cursor: page.previousCursor }) : null}
      nextHref={page.nextCursor ? hrefWithQuery(pathname, current, { cursor: page.nextCursor }) : null}
    />
  </div>;
}
```

- [ ] **Step 6: Run focused tests and query contract checks**

Run:

```bash
npm test -- tests/unit/agent-query.test.ts tests/components/agent-collection.test.tsx
npm run typecheck
npm run lint
```

Expected: all commands PASS; search/filter are server-applied, the URL contains no actor/institution IDs, and both representations expose the same fields/actions.

- [ ] **Step 7: Commit the agent collection slice**

```bash
git add lib/agents/queries.ts components/agents/agent-collection.tsx app/'(management)'/workspace/'[institutionSlug]'/agent/page.tsx tests/unit/agent-query.test.ts tests/components/agent-collection.test.tsx
git commit -m "feat: modernize agent collection"
```

### Task 6: Rebuild the agent editor as a staged builder with complete draft item lifecycle and conflict recovery

**Schema review gate:** The current database has `sort_order` for skills and fields but not `agent_test_scenarios`. Persisted scenario reorder cannot be implemented honestly through the current contract. Before applying the migration in Step 5, review the exact one-column/RPC delta in that step as the separate schema design required by the source spec; do not apply it to any Supabase target until the confirmed non-production project and this delta are explicitly approved.

**Files:**
- Create and approve before schema/domain edits: `docs/superpowers/specs/2026-07-22-agent-scenario-ordering-design.md`
- Create after schema review: `supabase/migrations/20260722090000_agent_scenario_sort_order.sql`
- Regenerate after schema review: `lib/supabase/database.types.ts`
- Modify: `lib/agents/types.ts:28-40`
- Modify: `lib/agents/schema.ts:103-119`
- Modify: `lib/agents/service.ts:139-201`
- Modify after schema review: `lib/agents/version-schema.ts`
- Modify after schema review: `lib/agents/snapshot.ts`
- Modify after schema review: `lib/publication/service.ts`
- Create: `lib/agents/draft-operations.ts`
- Create: `hooks/use-unsaved-changes.ts`
- Create: `components/agents/draft-item-actions.tsx`
- Modify: `components/agents/agent-editor.tsx:1-70`
- Modify: `components/agents/identity-section.tsx:1-55`
- Modify: `components/agents/skills-section.tsx:1-222`
- Modify: `components/agents/knowledge-tools-section.tsx:1-25`
- Modify: `components/agents/scenarios-section.tsx:1-38`
- Modify: `app/(management)/workspace/[institutionSlug]/agent/actions.ts:1-53`
- Modify: `app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx:1-23`
- Modify: `tests/unit/agent-schema.test.ts:16-57`
- Modify: `tests/unit/agent-version-schema.test.ts`
- Modify: `tests/unit/agent-snapshot.test.ts`
- Modify: `tests/unit/publish-checks.test.ts`
- Modify: `tests/unit/version-diff.test.ts`
- Create: `tests/unit/agent-draft-operations.test.ts`
- Replace: `tests/components/agent-editor.test.tsx`
- Modify: `tests/integration/save-agent-draft.test.ts:13-35`
- Modify: `tests/integration/publication.test.ts`
- Modify: `tests/integration/sandbox-review-regressions.test.ts`

**Interfaces:**
- Consumes: `AgentDraft`, Task 1 `ManagementActionResult`, existing atomic `save_agent_draft`, Task 2 Accordion, and ready knowledge/tool options from `getAgentEditorData()`.
- Produces after the explicit schema/domain review gate: `TestScenarioDraft.sortOrder`, backward-compatible `AgentVersionSnapshotV3`, UUID-safe draft operation helpers, `useUnsavedChanges(isDirty)`, `DraftItemActions`, `loadLatestAgentAction()`, and `AgentEditor({ initialDraft, sources, tools, onSave, onReload })`.

- [ ] **Mandatory gate: Design and approve scenario-order persistence before Step 1**

Use `superpowers:brainstorming` to create `docs/superpowers/specs/2026-07-22-agent-scenario-ordering-design.md`. The design must decide and document all of these exact points: database backfill/order/index; atomic RPC compatibility; `AgentVersionSnapshotV3` with legacy V1/V2 normalization; sandbox draft/active ordering; rollback compatibility; deployment/rollback order; local migration proof; and why UI-only ordering cannot satisfy persistence. Obtain explicit review approval. If approval chooses a different contract, update Task 6's types, migration, tests, and every Task 9/10 consumer before continuing. Do not edit schema, RPC, or snapshot domain contracts while this gate is open.

```bash
git add docs/superpowers/specs/2026-07-22-agent-scenario-ordering-design.md
git commit -m "docs: design persisted scenario ordering"
```

Expected: the design is committed and its review decision explicitly authorizes or revises the delta below. A pending/rejected decision stops Task 6 without blocking Tasks 7, 8, 11, or 12.

- [ ] **Step 1: Write failing UUID, duplicate, delete, and reorder unit tests**

Create `tests/unit/agent-draft-operations.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  createField,
  createScenario,
  createSkill,
  duplicateField,
  duplicateScenario,
  duplicateSkill,
  moveFields,
  moveScenarios,
  moveSkills,
} from "@/lib/agents/draft-operations";
import { validDraft } from "./agent-schema.test";

describe("agent draft item lifecycle", () => {
  it("adds valid skill, field, and scenario drafts with fresh UUIDs", () => {
    const skill = createSkill(2);
    const field = createField(3);
    const scenario = createScenario(4);
    expect(new Set([skill.id, field.id, scenario.id]).size).toBe(3);
    expect(skill).toMatchObject({ name: "Keahlian baru", sortOrder: 2, fields: [] });
    expect(field).toMatchObject({ fieldKey: "field_baru", label: "Field baru", sortOrder: 3 });
    expect(scenario).toMatchObject({ name: "Skenario baru", sortOrder: 4, assertions: { expectedStatus: "passed" } });
  });

  it("duplicates a skill and every child field with fresh UUIDs", () => {
    const copy = duplicateSkill(validDraft.skills[0], 2);
    expect(copy).toMatchObject({ name: "Layanan PPID (salinan)", sortOrder: 2 });
    expect(copy.id).not.toBe(validDraft.skills[0].id);
    expect(copy.fields[0].id).not.toBe(validDraft.skills[0].fields[0].id);
    expect(copy.knowledge).toEqual(validDraft.skills[0].knowledge);
    expect(copy.tools).toEqual(validDraft.skills[0].tools);
  });

  it("duplicates fields and scenarios without reusing draft IDs", () => {
    expect(duplicateField(validDraft.skills[0].fields[0], 3)).toMatchObject({ label: "Nama lengkap (salinan)", sortOrder: 3 });
    const scenario = duplicateScenario(validDraft.scenarios[0], 2);
    expect(scenario.id).not.toBe(validDraft.scenarios[0].id);
    expect(scenario).toMatchObject({ name: "Permintaan informasi (salinan)", sortOrder: 2 });
  });

  it("moves items and rewrites contiguous sortOrder values", () => {
    const skillA = validDraft.skills[0];
    const skillB = duplicateSkill(skillA, 2);
    expect(moveSkills([skillA, skillB], 1, 0).map((item) => [item.name, item.sortOrder])).toEqual([
      ["Layanan PPID (salinan)", 1],
      ["Layanan PPID", 2],
    ]);
    expect(moveFields([skillA.fields[0], duplicateField(skillA.fields[0], 2)], 0, 1).map((item) => item.sortOrder)).toEqual([1, 2]);
    expect(moveScenarios([validDraft.scenarios[0], duplicateScenario(validDraft.scenarios[0], 2)], 1, 0).map((item) => item.sortOrder)).toEqual([1, 2]);
  });
});
```

- [ ] **Step 2: Run draft operation tests to verify RED**

Run:

```bash
npm test -- tests/unit/agent-draft-operations.test.ts
```

Expected: FAIL because the operation module and scenario `sortOrder` do not exist.

- [ ] **Step 3: Add scenario order to the typed draft and implement UUID-safe operations**

Add `sortOrder: number` after `required` in `TestScenarioDraft` (`lib/agents/types.ts`) and add this field to the scenario schema in `lib/agents/schema.ts`:

```ts
sortOrder: z.number().int().min(0).max(10_000),
```

Update every draft/current-snapshot scenario fixture/default to include `sortOrder`, beginning with `validDraft`:

```ts
sortOrder: 1,
```

Apply that property to scenario literals in `tests/unit/agent-schema.test.ts`, `tests/unit/agent-version-schema.test.ts` current-version fixtures, `tests/unit/agent-snapshot.test.ts`, `tests/unit/publish-checks.test.ts`, `tests/unit/version-diff.test.ts`, `tests/unit/sandbox-production.test.ts`, `tests/contract/sandbox.test.ts`, `tests/integration/save-agent-draft.test.ts`, `tests/integration/publication.test.ts`, and `tests/integration/sandbox-review-regressions.test.ts`. Keep legacy V1/V2 snapshot fixtures without the property so backward-compatibility tests remain meaningful.

Create `lib/agents/draft-operations.ts`:

```ts
import type { SkillDraft, SkillFieldDraft, TestScenarioDraft } from "./types";

function freshId() {
  return crypto.randomUUID();
}

function move<T>(items: T[], from: number, to: number) {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return [...items];
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function createField(sortOrder: number): SkillFieldDraft {
  return { id: freshId(), fieldKey: "field_baru", label: "Field baru", fieldType: "text", required: false, sortOrder, validation: {} };
}

export function createSkill(sortOrder: number): SkillDraft {
  return { id: freshId(), name: "Keahlian baru", description: "", instructions: "", active: true, sortOrder, fields: [], knowledge: [], tools: [] };
}

export function createScenario(sortOrder: number): TestScenarioDraft {
  return {
    id: freshId(), name: "Skenario baru", input: "Masukkan pertanyaan uji.", required: false, sortOrder,
    assertions: { citationRequired: false, allowedToolIds: [], deniedToolIds: [], expectedStatus: "passed" },
  };
}

export function duplicateField(field: SkillFieldDraft, sortOrder: number): SkillFieldDraft {
  const id = freshId();
  const suffix = id.replaceAll("-", "").slice(0, 8);
  return {
    ...structuredClone(field),
    id,
    label: `${field.label.slice(0, 190)} (salinan)`,
    fieldKey: `${field.fieldKey.slice(0, 102)}_salinan_${suffix}`,
    sortOrder,
  };
}

export function duplicateSkill(skill: SkillDraft, sortOrder: number): SkillDraft {
  return {
    ...structuredClone(skill),
    id: freshId(),
    name: `${skill.name.slice(0, 110)} (salinan)`,
    sortOrder,
    fields: skill.fields.map((field, index) => duplicateField(field, index + 1)),
  };
}

export function duplicateScenario(scenario: TestScenarioDraft, sortOrder: number): TestScenarioDraft {
  return {
    ...structuredClone(scenario),
    id: freshId(),
    name: `${scenario.name.slice(0, 190)} (salinan)`,
    sortOrder,
  };
}

export function moveSkills(items: SkillDraft[], from: number, to: number) {
  return move(items, from, to).map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

export function moveFields(items: SkillFieldDraft[], from: number, to: number) {
  return move(items, from, to).map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

export function moveScenarios(items: TestScenarioDraft[], from: number, to: number) {
  return move(items, from, to).map((item, index) => ({ ...item, sortOrder: index + 1 }));
}

export function fieldHasConfiguration(field: SkillFieldDraft) {
  return field.fieldKey !== "field_baru"
    || field.label !== "Field baru"
    || field.fieldType !== "text"
    || field.required
    || Object.keys(field.validation).length > 0;
}

export function skillHasConfiguration(skill: SkillDraft) {
  return skill.name !== "Keahlian baru"
    || Boolean(skill.description || skill.instructions || skill.fields.length || skill.knowledge.length || skill.tools.length);
}

export function scenarioHasConfiguration(scenario: TestScenarioDraft) {
  return scenario.name !== "Skenario baru"
    || scenario.input !== "Masukkan pertanyaan uji."
    || scenario.required
    || scenario.assertions.citationRequired
    || Boolean(scenario.assertions.expectedSkillId)
    || scenario.assertions.allowedToolIds.length > 0
    || scenario.assertions.deniedToolIds.length > 0;
}
```

- [ ] **Step 4: Run draft operation tests to verify GREEN**

Run:

```bash
npm test -- tests/unit/agent-draft-operations.test.ts tests/unit/agent-schema.test.ts
```

Expected: PASS after all scenario fixtures include `sortOrder`.

- [ ] **Step 5: Implement the approved database and snapshot compatibility delta**

After the schema review gate is approved, create `supabase/migrations/20260722090000_agent_scenario_sort_order.sql` with:

```sql
alter table public.agent_test_scenarios
  add column sort_order integer;

with ranked as (
  select id,
    row_number() over (partition by institution_id, agent_id order by created_at, id)::integer as next_sort_order
  from public.agent_test_scenarios
)
update public.agent_test_scenarios as scenario
set sort_order = ranked.next_sort_order
from ranked
where ranked.id = scenario.id;

alter table public.agent_test_scenarios
  alter column sort_order set not null,
  alter column sort_order set default 0,
  add constraint agent_test_scenarios_sort_order_check check (sort_order between 0 and 10000);

create index agent_test_scenarios_agent_sort_idx
  on public.agent_test_scenarios (institution_id, agent_id, sort_order, id);
```

In the same migration, copy the current `public.save_agent_draft(uuid, uuid, integer, jsonb)` function body from `supabase/migrations/20260719064356_save_agent_draft.sql` unchanged except for this exact scenario loop replacement:

```sql
  for scenario_draft in
    select value
    from jsonb_array_elements(draft -> 'scenarios')
  loop
    insert into public.agent_test_scenarios (
      id, institution_id, agent_id, name, input, is_required, sort_order, assertions
    ) values (
      (scenario_draft ->> 'id')::uuid,
      target_institution_id,
      target_agent_id,
      scenario_draft ->> 'name',
      scenario_draft ->> 'input',
      (scenario_draft ->> 'required')::boolean,
      (scenario_draft ->> 'sortOrder')::integer,
      scenario_draft -> 'assertions'
    );
  end loop;
```

Keep the existing `security definer`, membership/profile checks, edit lock, delete/replace semantics, audit insert, ownership, grants, and revokes byte-for-byte.

Implement the approved snapshot compatibility in `lib/agents/types.ts`, `lib/agents/version-schema.ts`, and `lib/agents/snapshot.ts` with these exact public contracts:

```ts
export type LegacyTestScenarioSnapshot = Omit<TestScenarioDraft, "sortOrder">;
export type AgentVersionSnapshotV1 = Omit<AgentDraft, "lockVersion" | "institutionId" | "runtime" | "scenarios"> & {
  schemaVersion: 1;
  model: "qwen3:14b";
  embeddingModel: "nomic-embed-text";
  scenarios: LegacyTestScenarioSnapshot[];
};
export type AgentVersionSnapshotV2 = Omit<AgentVersionSnapshotV1, "schemaVersion" | "skills"> & {
  schemaVersion: 2;
  skills: NormalizedSkillDraft[];
  runtime: NonNullable<AgentDraft["runtime"]>;
};
export type AgentVersionSnapshotV3 = Omit<AgentVersionSnapshotV2, "schemaVersion" | "scenarios"> & {
  schemaVersion: 3;
  scenarios: TestScenarioDraft[];
};
export type AgentVersionSnapshot = AgentVersionSnapshotV1 | AgentVersionSnapshotV2 | AgentVersionSnapshotV3;
```

Add `snapshotScenarioSchemaV3 = snapshotScenarioSchema.extend({ sortOrder: z.number().int().min(0).max(10_000) })`, add a `schemaVersion: 3` member to the discriminated union, and make `normalizeAgentVersionSnapshot()` return V3. Normalize legacy V1/V2 scenarios with `sortOrder: index + 1`; return valid V3 unchanged. Make `sortSnapshotData()` and `buildAgentSnapshot()` return V3, set `schemaVersion: 3`, and sort scenarios by `sortOrder` then `id`. In `lib/publication/service.ts`, select `sort_order`, order scenarios by `sort_order,id`, and map the field into the publication draft before checks/snapshot construction.

Apply only to the confirmed disposable local target, then regenerate types locally:

```bash
npx supabase db reset --local
npx supabase gen types typescript --local > /tmp/management-database.types.ts
cp /tmp/management-database.types.ts lib/supabase/database.types.ts
```

Expected: the migration applies only to the disposable local project; generated `agent_test_scenarios.Row/Insert/Update` types contain `sort_order: number`; legacy V1/V2 snapshots normalize to V3; and new snapshots retain scenario order. Applying the approved migration to any linked remote environment is a separate deployment action outside this implementation plan.

- [ ] **Step 6: Load and sort scenarios through the new persisted field**

Change the scenarios query in `getAgentEditorData()` to:

```ts
const scenariosPromise = agentId
  ? supabase.from("agent_test_scenarios")
    .select("id,name,input,is_required,sort_order,assertions")
    .eq("agent_id", agentId)
    .eq("institution_id", targetInstitutionId)
    .order("sort_order")
    .order("id")
  : Promise.resolve({ data: [], error: null });
```

Map it into the draft with:

```ts
scenarios: scenariosResult.data.map((scenario) => ({
  id: scenario.id,
  name: scenario.name,
  input: scenario.input,
  required: scenario.is_required,
  sortOrder: scenario.sort_order,
  assertions: scenario.assertions,
})),
```

- [ ] **Step 7: Write failing builder behavior tests**

Replace `tests/components/agent-editor.test.tsx` with focused tests covering existing structured editing plus these required behaviors:

```tsx
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentEditor } from "@/components/agents/agent-editor";
import { validDraft } from "../unit/agent-schema.test";

const sources = [{ id: "00000000-0000-4000-8000-000000000014", title: "FAQ PPID", status: "ready" }];
const tools = [{ id: "00000000-0000-4000-8000-000000000015", name: "Cari layanan", connectionName: "Layanan publik", active: true }];
const draft = () => structuredClone(validDraft);

describe("AgentEditor staged builder", () => {
  it("adds, duplicates, reorders, and confirms deletion of configured skills, fields, and scenarios", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    await user.click(screen.getByRole("button", { name: "Duplikasi keahlian Layanan PPID" }));
    expect(screen.getByLabelText("Nama keahlian 2")).toHaveValue("Layanan PPID (salinan)");
    await user.click(screen.getByRole("button", { name: "Naikkan keahlian Layanan PPID (salinan)" }));
    expect(screen.getByLabelText("Nama keahlian 1")).toHaveValue("Layanan PPID (salinan)");
    await user.click(screen.getByRole("button", { name: "Hapus field Nama lengkap" }));
    expect(screen.getByRole("alertdialog", { name: "Hapus field Nama lengkap?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Konfirmasi hapus" }));
    await user.click(screen.getByRole("button", { name: "Skenario" }));
    await user.click(screen.getByRole("button", { name: "Duplikasi skenario Permintaan informasi" }));
    expect(screen.getByLabelText("Nama skenario 2")).toHaveValue("Permintaan informasi (salinan)");
  });

  it("announces dirty/saving/saved states and warns before leaving", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: { status: "success"; message: string; data: { lockVersion: number } }) => void;
    const onSave = vi.fn(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={onSave} onReload={vi.fn()} />);
    await user.type(screen.getByLabelText("Nama agent"), " baru");
    expect(screen.getByRole("status")).toHaveTextContent("Belum disimpan");
    const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    expect(screen.getByRole("status")).toHaveTextContent("Menyimpan");
    resolveSave({ status: "success", message: "Draft tersimpan.", data: { lockVersion: 4 } });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tersimpan"));
  });

  it("focuses the error summary and links to the first invalid field", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.clear(screen.getByLabelText("Nama agent"));
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    const summary = await screen.findByRole("alert", { name: "Periksa input draft" });
    expect(summary).toHaveFocus();
    await user.click(screen.getByRole("button", { name: /Nama agent/ }));
    expect(screen.getByLabelText("Nama agent")).toHaveFocus();
  });

  it("keeps local values, blocks save, and consciously rebases after conflict", async () => {
    const user = userEvent.setup();
    const latest = { ...draft(), name: "Versi server", lockVersion: 4 };
    const onSave = vi.fn().mockResolvedValue({ status: "conflict", message: "Draft telah berubah." });
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={onSave} onReload={vi.fn().mockResolvedValue(latest)} />);
    await user.clear(screen.getByLabelText("Nama agent"));
    await user.type(screen.getByLabelText("Nama agent"), "Perubahan lokal");
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Draft telah berubah");
    expect(screen.getByLabelText("Nama agent")).toHaveValue("Perubahan lokal");
    expect(screen.getByRole("button", { name: "Simpan draft" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
    await user.click(await screen.findByRole("button", { name: "Terapkan ulang perubahan lokal" }));
    expect(screen.getByLabelText("Nama agent")).toHaveValue("Perubahan lokal");
    expect(screen.getByRole("button", { name: "Simpan draft" })).toBeEnabled();
  });

  it("shows locked models as metadata rather than read-only inputs", () => {
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByText("qwen3:14b")).toBeInTheDocument();
    expect(screen.getByText("nomic-embed-text")).toBeInTheDocument();
    expect(screen.queryByLabelText(/model.*terkunci/i)).not.toBeInTheDocument();
  });

  it("keeps mutation confirmation explicit while preserving complete draft submission", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ status: "success", message: "Draft tersimpan.", data: { lockVersion: 4 } });
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={onSave} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Tool ini melakukan perubahan" }));
    expect(screen.getByText("Tool yang melakukan perubahan wajib memerlukan konfirmasi.")).toBeInTheDocument();
  });
});
```

- [ ] **Step 8: Run builder tests to verify RED**

Run:

```bash
npm test -- tests/components/agent-editor.test.tsx
```

Expected: FAIL on missing lifecycle controls, dirty states, error summary, conflict rebase, and `onReload`.

- [ ] **Step 9: Implement reusable unsaved-change and item-action controls**

Create `hooks/use-unsaved-changes.ts`:

```ts
"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export function useUnsavedChanges(isDirty: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!isDirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const click = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement) || target.target === "_blank" || target.origin !== window.location.origin) return;
      event.preventDefault();
      if (window.confirm("Perubahan draft belum disimpan. Tinggalkan halaman?")) {
        router.push(`${target.pathname}${target.search}${target.hash}`);
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [isDirty, router]);
}
```

Create `components/agents/draft-item-actions.tsx`:

```tsx
"use client";

import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useState } from "react";

export function DraftItemActions({ kind, label, first, last, configured, onUp, onDown, onDuplicate, onDelete }: {
  kind: "keahlian" | "field" | "skenario";
  label: string;
  first: boolean;
  last: boolean;
  configured: boolean;
  onUp: () => void;
  onDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const remove = () => configured ? setConfirming(true) : onDelete();
  return <div className="flex flex-wrap gap-2" aria-label={`Tindakan ${kind} ${label}`}>
    <Button type="button" size="icon" variant="outline" aria-label={`Naikkan ${kind} ${label}`} disabled={first} onClick={onUp}><ArrowUp aria-hidden="true" /></Button>
    <Button type="button" size="icon" variant="outline" aria-label={`Turunkan ${kind} ${label}`} disabled={last} onClick={onDown}><ArrowDown aria-hidden="true" /></Button>
    <Button type="button" variant="outline" aria-label={`Duplikasi ${kind} ${label}`} onClick={onDuplicate}><Copy aria-hidden="true" />Duplikasi</Button>
    <Button type="button" variant="destructive" aria-label={`Hapus ${kind} ${label}`} onClick={remove}><Trash2 aria-hidden="true" />Hapus</Button>
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{`Hapus ${kind} ${label}?`}</AlertDialogTitle><AlertDialogDescription>Item ini berisi konfigurasi draft. Penghapusan baru tersimpan setelah tombol Simpan draft dijalankan.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Batal</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { onDelete(); setConfirming(false); }}>Konfirmasi hapus</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </div>;
}
```

- [ ] **Step 10: Add typed save/reload server actions**

Replace `saveAgentAction()` and add `loadLatestAgentAction()` in `app/(management)/workspace/[institutionSlug]/agent/actions.ts`:

```ts
export async function saveAgentAction(
  institutionSlug: string,
  draft: AgentDraft,
  expectedLockVersion: number,
): Promise<ManagementActionResult<{ lockVersion: number }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = agentDraftSchema.safeParse({ ...draft, institutionId: membership.institutionId });
  if (!parsed.success) {
    return managementFailure("validation", "Periksa input draft sebelum menyimpan.", {
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    });
  }
  try {
    const result = await saveAgentDraft({
      actorId: actor.id,
      institutionId: membership.institutionId,
      draft: parsed.data,
      expectedLockVersion,
    });
    revalidatePath(`/workspace/${institutionSlug}/agent/${parsed.data.id}`);
    revalidatePath(`/workspace/${institutionSlug}/agent`);
    return managementSuccess("Draft tersimpan.", result);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EDIT_CONFLICT") {
      return managementFailure("conflict", "Draft telah berubah. Muat versi terbaru sebelum memilih perubahan yang dipakai.");
    }
    return managementFailure("unavailable", "Draft tidak dapat disimpan. Input lokal tetap tersedia.");
  }
}

export async function loadLatestAgentAction(institutionSlug: string, agentId: string) {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const data = await getAgentEditorData(membership.institutionId, z.uuid().parse(agentId));
  if (!data.draft) throw new Error("Agent tidak ditemukan di instansi ini.");
  return data.draft;
}
```

Add imports for `z`, `getAgentEditorData`, `ManagementActionResult`, `managementFailure`, and `managementSuccess`. The browser still supplies no actor or institution authority.

- [ ] **Step 11: Restructure the editor and section components**

Implement these exact interaction rules while retaining all existing typed identity/skill/field/mapping/scenario inputs except raw numeric order controls; order is represented by DOM order and changed only through accessible move actions:

1. `IdentitySection` renders locked models as this metadata block, deleting both read-only `<Input>` controls:

```tsx
<dl className="grid gap-3 rounded-[20px] border border-border p-4 sm:grid-cols-2">
  <div><dt className="text-sm text-muted-foreground">Model percakapan</dt><dd>qwen3:14b</dd></div>
  <div><dt className="text-sm text-muted-foreground">Model embedding</dt><dd>nomic-embed-text</dd></div>
</dl>
```

2. `SkillsSection` removes the editable `Urutan keahlian`/field-order number inputs and uses `useFieldArray({ name: "skills" })` methods `append` and `replace`. Add calls `append(createSkill(skills.length + 1))`. For each skill it renders `DraftItemActions`; `onUp/onDown` call `replace(moveSkills(form.getValues("skills"), index, index ± 1))`. Duplicate creates `next = [...form.getValues("skills")]`, splices `duplicateSkill(skill, 0)` at `index + 1`, then calls `replace(next.map((item, nextIndex) => ({ ...item, sortOrder: nextIndex + 1 })))`; delete filters out `index`, resequences the result, and calls `replace()`. Never allow delete when only one skill remains because `agentDraftSchema` requires one skill.

3. Each nested field uses the same pattern with `createField(fields.length + 1)`, `moveFields()`, `duplicateField()`, and `fieldHasConfiguration()`; duplicate and delete always resequence the full nested array to contiguous one-based `sortOrder` values before `replace()`.

4. `ScenariosSection` adds with `createScenario(scenarios.length + 1)`, then uses `moveScenarios()`/`duplicateScenario()`/`scenarioHasConfiguration()`/`remove()`; duplicate and delete resequence the full array before `replace()`. It labels every control with its one-based item number, including `aria-label={`Nama skenario ${index + 1}`}`.

5. `KnowledgeToolsSection` and the per-skill mapping lists add an in-memory text input labelled `Cari knowledge`/`Cari tool`; they filter option rendering by normalized title/name/connection name but never remove already-selected mappings from form state.

Replace `components/agents/agent-editor.tsx` with the following orchestration; the four section components remain responsible only for their focused fields:

```tsx
"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRef, useState, useTransition } from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { AlertCircleIcon, Check, Circle, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { agentDraftSchema } from "@/lib/agents/schema";
import type { AgentDraft } from "@/lib/agents/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { IdentitySection } from "./identity-section";
import { KnowledgeToolsSection } from "./knowledge-tools-section";
import { ScenariosSection } from "./scenarios-section";
import { SkillsSection } from "./skills-section";

type Source = { id: string; title: string; status: string };
type Tool = { id: string; name: string; connectionName: string; active: boolean };
type SectionId = "identity" | "skills" | "mappings" | "scenarios";
const sections: Array<{ id: SectionId; label: string }> = [
  { id: "identity", label: "Identitas" },
  { id: "skills", label: "Skill dan fields" },
  { id: "mappings", label: "Knowledge dan tools" },
  { id: "scenarios", label: "Skenario" },
];

function firstError(errors: FieldErrors<AgentDraft>) {
  if (errors.name) return { path: "name" as const, label: "Nama agent" };
  if (errors.description) return { path: "description" as const, label: "Deskripsi" };
  if (errors.instructions) return { path: "instructions" as const, label: "Instruksi agent" };
  if (errors.fallbackMessage) return { path: "fallbackMessage" as const, label: "Pesan fallback" };
  if (errors.skills) return { path: "skills.0.name" as const, label: "Skill dan fields" };
  if (errors.scenarios) return { path: "scenarios.0.name" as const, label: "Skenario" };
  return null;
}

export function AgentEditor({ initialDraft, sources, tools, onSave, onReload }: {
  initialDraft: AgentDraft;
  sources: Source[];
  tools: Tool[];
  onSave: (draft: AgentDraft, expectedLockVersion: number) => Promise<ManagementActionResult<{ lockVersion: number }>>;
  onReload: () => Promise<AgentDraft>;
}) {
  const form = useForm<AgentDraft>({ resolver: zodResolver(agentDraftSchema), defaultValues: initialDraft, mode: "onSubmit" });
  const [section, setSection] = useState<SectionId>("identity");
  const [outcome, setOutcome] = useState<ManagementActionResult<{ lockVersion: number }> | null>(null);
  const [conflict, setConflict] = useState<{ local: AgentDraft; latest: AgentDraft | null } | null>(null);
  const [pending, startTransition] = useTransition();
  const summaryRef = useRef<HTMLDivElement>(null);
  const desktop = useMediaQuery("(min-width: 1024px)");
  useUnsavedChanges(form.formState.isDirty);
  const invalid = (errors: FieldErrors<AgentDraft>) => {
    setOutcome({ status: "validation", message: "Periksa input draft sebelum menyimpan." });
    requestAnimationFrame(() => summaryRef.current?.focus());
    void errors;
  };
  const submit = (draft: AgentDraft) => startTransition(async () => {
    setOutcome(null);
    const result = await onSave(draft, draft.lockVersion);
    setOutcome(result);
    if (result.status === "success") {
      form.reset({ ...draft, lockVersion: result.data.lockVersion });
      setConflict(null);
    } else if (result.status === "conflict") {
      setConflict({ local: form.getValues(), latest: null });
    }
  });
  const content = {
    identity: <IdentitySection form={form} />,
    skills: <SkillsSection form={form} sources={sources} tools={tools} />,
    mappings: <KnowledgeToolsSection form={form} sources={sources} />,
    scenarios: <ScenariosSection form={form} />,
  };
  const error = firstError(form.formState.errors);
  return <form noValidate onSubmit={form.handleSubmit(submit, invalid)} className="management-frame--wide flex flex-col gap-6">
    {outcome && outcome.status !== "success" ? <Alert ref={summaryRef} tabIndex={-1} role="alert" aria-label="Periksa input draft" variant="destructive"><AlertCircleIcon /><AlertTitle>{outcome.status === "conflict" ? "Konflik penyimpanan" : "Draft belum tersimpan"}</AlertTitle><AlertDescription>{outcome.message}</AlertDescription>{error ? <Button type="button" variant="outline" onClick={() => form.setFocus(error.path)}>{error.label}</Button> : null}{conflict && !conflict.latest ? <Button type="button" variant="outline" onClick={() => startTransition(async () => setConflict({ ...conflict, latest: await onReload() }))}>Muat versi terbaru</Button> : null}{conflict?.latest ? <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => { form.reset(conflict.latest!); setConflict(null); setOutcome(null); }}>Gunakan versi server</Button><Button type="button" onClick={() => { form.reset({ ...conflict.local, lockVersion: conflict.latest!.lockVersion }, { keepDefaultValues: true }); setConflict(null); setOutcome(null); }}>Terapkan ulang perubahan lokal</Button></div> : null}</Alert> : null}
    {desktop ? <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]"><nav aria-label="Bagian editor" className="sticky top-24 self-start"><ul className="grid gap-2">{sections.map((item) => <li key={item.id}><Button type="button" className="w-full justify-start" variant={section === item.id ? "secondary" : "ghost"} onClick={() => setSection(item.id)}>{item.label}</Button></li>)}</ul></nav><section aria-label={sections.find((item) => item.id === section)!.label}>{content[section]}</section></div> : <Accordion value={[section]} onValueChange={(value) => { const next = value[0] as SectionId | undefined; if (next) setSection(next); }}><>{sections.map((item) => <AccordionItem key={item.id} value={item.id}><AccordionTrigger>{item.label}</AccordionTrigger><AccordionContent>{content[item.id]}</AccordionContent></AccordionItem>)}</></Accordion>}
    <div className="management-sticky-action sticky z-10 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background/95 pt-4 backdrop-blur">
      <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm">{pending ? <><LoaderCircle aria-hidden="true" className="animate-spin" />Menyimpan</> : form.formState.isDirty ? <><Circle aria-hidden="true" />Belum disimpan</> : <><Check aria-hidden="true" />Tersimpan</>}</p>
      <Button disabled={pending || Boolean(conflict)} type="submit">Simpan draft</Button>
    </div>
  </form>;
}
```

- [ ] **Step 12: Bind conflict reload on the editor route**

Update the `<AgentEditor>` call in `app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx` to:

```tsx
<AgentEditor
  initialDraft={data.draft}
  sources={data.sources}
  tools={data.tools}
  onSave={saveAgentAction.bind(null, institutionSlug)}
  onReload={loadLatestAgentAction.bind(null, institutionSlug, agentId)}
/>
```

Import `loadLatestAgentAction` beside `saveAgentAction`.

- [ ] **Step 13: Verify builder behavior, atomic persistence, and the schema contract**

Run:

```bash
npm test -- tests/unit/agent-draft-operations.test.ts tests/unit/agent-schema.test.ts tests/unit/optimistic-lock.test.ts tests/components/agent-editor.test.tsx
npm test -- tests/unit/agent-version-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/publish-checks.test.ts tests/unit/version-diff.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/save-agent-draft.test.ts tests/integration/publication.test.ts tests/integration/sandbox-review-regressions.test.ts
npm run typecheck
npm run lint
```

Expected: all commands PASS; integration saves/reloads skill, field, and scenario order; V1/V2 snapshots still normalize; V3 publish/rollback/sandbox paths retain order; stale locks return conflict; and no local form value is cleared by a failed save.

- [ ] **Step 14: Commit the builder slice**

```bash
git add supabase/migrations/20260722090000_agent_scenario_sort_order.sql lib/supabase/database.types.ts lib/agents/types.ts lib/agents/schema.ts lib/agents/service.ts lib/agents/version-schema.ts lib/agents/snapshot.ts lib/publication/service.ts lib/agents/draft-operations.ts hooks/use-unsaved-changes.ts components/agents/draft-item-actions.tsx components/agents/agent-editor.tsx components/agents/identity-section.tsx components/agents/skills-section.tsx components/agents/knowledge-tools-section.tsx components/agents/scenarios-section.tsx app/'(management)'/workspace/'[institutionSlug]'/agent/actions.ts app/'(management)'/workspace/'[institutionSlug]'/agent/'[agentId]'/page.tsx tests/unit/agent-schema.test.ts tests/unit/agent-version-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/publish-checks.test.ts tests/unit/version-diff.test.ts tests/unit/agent-draft-operations.test.ts tests/components/agent-editor.test.tsx tests/integration/save-agent-draft.test.ts tests/integration/publication.test.ts tests/integration/sandbox-review-regressions.test.ts
git commit -m "feat: modernize agent builder lifecycle"
```

### Task 7: Modernize knowledge collection, ingestion, polling, and detail history

**Files:**
- Create: `lib/knowledge/queries.ts`
- Create: `components/knowledge/knowledge-collection.tsx`
- Create: `components/knowledge/add-source-surface.tsx`
- Create: `tests/unit/knowledge-queries.test.ts`
- Create: `tests/components/knowledge-collection.test.tsx`
- Modify: `lib/knowledge/types.ts`
- Modify: `lib/knowledge/service.ts:228-270`
- Modify: `components/knowledge/source-table.tsx`
- Modify: `components/knowledge/source-detail.tsx`
- Modify: `components/knowledge/add-source-form.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/knowledge/page.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx`
- Modify: `tests/unit/knowledge-service.test.ts`
- Modify: `tests/integration/knowledge-job.test.ts`

**Interfaces:**
- Consumes: the existing source creation, reindex, replace, delete, worker, and tenant-isolation contracts unchanged.
- Produces: a 25-row URL-driven collection ordered by `updated_at DESC, id DESC`; a single responsive add-source surface; terminal-aware polling; a source detail timeline; and typed action outcomes.

- [ ] **Step 1: Write failing query-contract tests**

Create `tests/unit/knowledge-queries.test.ts` with a fake query port rather than mocking Supabase chaining:

```ts
import { describe, expect, it } from "vitest";
import { parseKnowledgeCollectionQuery, queryKnowledgeCollection } from "@/lib/knowledge/queries";

describe("knowledge collection query", () => {
  it("normalizes URL filters and fixes the page size at 25", () => {
    expect(parseKnowledgeCollectionQuery({ search: "  SOP ", type: "file", status: "ready", limit: "99" })).toEqual({
      search: "SOP",
      type: "file",
      status: "ready",
      cursor: null,
      limit: 25,
    });
    expect(parseKnowledgeCollectionQuery({ type: "other", status: "other", cursor: "broken" })).toMatchObject({
      type: undefined,
      status: undefined,
      cursor: null,
    });
  });

  it("passes tenant scope, stable order, and filters to the port", async () => {
    const calls: unknown[] = [];
    await queryKnowledgeCollection({
      institutionId: "00000000-0000-4000-8000-000000000001",
      query: { search: "anggaran", type: "url", status: "processing", cursor: null, limit: 25 },
      port: { list: async (input) => { calls.push(input); return []; } },
    });
    expect(calls).toEqual([expect.objectContaining({
      institutionId: "00000000-0000-4000-8000-000000000001",
      order: [{ column: "updated_at", ascending: false }, { column: "id", ascending: false }],
      limit: 26,
    })]);
  });
});
```

- [ ] **Step 2: Run the query test to verify RED**

Run:

```bash
npm test -- tests/unit/knowledge-queries.test.ts
```

Expected: FAIL because `lib/knowledge/queries.ts` does not exist.

- [ ] **Step 3: Add the collection query adapter**

Create `lib/knowledge/queries.ts`. Export these exact public types and functions:

```ts
import type { CursorPage, StableCursor } from "@/lib/management/query";
import type { KnowledgeProcessingStatus, KnowledgeSourceKind, KnowledgeSourceListItem } from "./types";

export type KnowledgeCollectionQuery = {
  search?: string;
  type?: KnowledgeSourceKind;
  status?: KnowledgeProcessingStatus;
  cursor: StableCursor | null;
  limit: 25;
};

export type KnowledgeCollectionPage = CursorPage<KnowledgeSourceListItem> & {
  hasActiveJobs: boolean;
  filtered: boolean;
  statusCounts: Record<KnowledgeProcessingStatus, number>;
};

export function parseKnowledgeCollectionQuery(
  input: Record<string, string | string[] | undefined>,
): KnowledgeCollectionQuery;

export async function getKnowledgeCollection(
  institutionId: string,
  input: Record<string, string | string[] | undefined>,
): Promise<KnowledgeCollectionPage>;
```

Implement `queryKnowledgeCollection()` as the dependency-injected core used by the test and `getKnowledgeCollection()` as its production Supabase adapter. Apply `.eq("institution_id", institutionId)` before any user-controlled filter. Build title contains-search by wrapping `%` + `escapePostgrestLike(search)` + `%` with `quotePostgrestValue()`. Validate decoded cursor values with `z.iso.datetime({ offset: true })` and `z.uuid()`, and wrap the timestamp with `quotePostgrestValue()` in the PostgREST `or` expression. Fetch `limit + 1`; use `lt/or` for a next cursor and the inverse order plus `gt/or` for a previous cursor; then pass rows through `cursorPage()`. In `Promise.all`, issue four tenant-scoped `.select("id", { head: true, count: "exact" })` queries filtered by `is_active=true` and one of the four statuses; project null counts to zero and do not derive the summary from the current page. The only accepted type values are `file`, `text`, and `url`; the only accepted status values are `pending`, `processing`, `ready`, and `failed`. Catch an invalid opaque cursor and normalize it to `null` so malformed URLs render the first page rather than a 500.

After converting `knowledge/page.tsx`, run `rg "getKnowledgeSources"`; when only its declaration remains, delete the unpaged `getKnowledgeSources()` export from `lib/knowledge/service.ts` and its obsolete unit assertions.

- [ ] **Step 4: Add revision/job history to the source detail contract**

Extend `KnowledgeSourceDetail` in `lib/knowledge/types.ts`:

```ts
export type KnowledgeTimelineItem = {
  id: string;
  kind: "revision" | "job";
  revisionNumber: number;
  status: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

export type KnowledgeSourceDetail = KnowledgeSourceListItem & {
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  isActive: boolean;
  timeline: KnowledgeTimelineItem[];
};
```

Change `getKnowledgeSourceDetail(institutionId, sourceId)` to return `Promise<KnowledgeSourceDetail | null>`, parse both UUIDs, use `maybeSingle()`, and return `null` only for an absent tenant-scoped source. Load revisions and their jobs with explicit `institution_id` and `source_id` filters, sort every timeline entry by `created_at DESC` with `id DESC` as the tie-breaker, and never include chunk text, embeddings, raw file bodies, or signed URLs. Update the existing service tests with one revision and one job and assert that only safe metadata enters `timeline`.

- [ ] **Step 5: Implement the responsive collection and add-source surface**

Create `components/knowledge/add-source-surface.tsx` as a client component. Use `useMediaQuery("(min-width: 768px)")` from Task 2 to render the same `AddSourceForm` in a `Dialog` on desktop and a bottom `Sheet` on mobile. Keep one page-level primary trigger labelled `Tambah sumber`; keep the form's internal submit button as the form action, not a second page action. Close the surface only when `onSubmit` returns `status: "success"`; retain inputs and display the returned message for every other outcome.

Create `components/knowledge/knowledge-collection.tsx` with this public contract:

```ts
export type KnowledgeCollectionProps = {
  page: KnowledgeCollectionPage;
  institutionSlug: string;
  query: { search?: string; type?: string; status?: string };
};
```

Export `function KnowledgeCollection(props: KnowledgeCollectionProps)` and destructure `page`, `institutionSlug`, and `query` at the top of the final function body.

Render four compact status-summary values from `page.statusCounts`, then `CollectionToolbar`, the existing table at `md` and above, and `ResponsiveCollection` cards below `md`. Preserve search/type/status in both cursor links. Use Task 2 `PageState` with `kind={page.filtered ? "filtered-empty" : "empty"}` so an empty database recommends `Tambah sumber`, while no matches recommends clearing filters. When `page.hasActiveJobs` is true, run `router.refresh()` every 5 seconds; clear the interval as soon as all tenant sources are terminal according to refreshed `statusCounts.pending + statusCounts.processing === 0` and on unmount. Show `Pembaruan status otomatis aktif` in a polite live region; do not animate the whole table.

Move polling out of `SourceTable`; make `SourceTable` a deterministic renderer only. It must expose title, type, revision, update time, semantic status, and a detail link without horizontal overflow.

- [ ] **Step 6: Write the collection polling and responsive rendering tests**

Create `tests/components/knowledge-collection.test.tsx`:

```tsx
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KnowledgeCollection } from "@/components/knowledge/knowledge-collection";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

describe("KnowledgeCollection", () => {
  beforeEach(() => { refresh.mockReset(); vi.useFakeTimers(); });

  it("polls active work and stops after terminal data is rendered", () => {
    const props = { institutionSlug: "instansi-a", query: {}, page: {
      items: [{ id: "source-1", title: "SOP", kind: "file" as const, status: "processing" as const, revisionNumber: 1, updatedAt: "2026-07-22T00:00:00Z" }],
      nextCursor: null, previousCursor: null, hasActiveJobs: true, filtered: false,
      statusCounts: { pending: 0, processing: 1, ready: 0, failed: 0 },
    } };
    const view = render(<KnowledgeCollection {...props} />);
    act(() => vi.advanceTimersByTime(5_000));
    expect(refresh).toHaveBeenCalledOnce();
    view.rerender(<KnowledgeCollection {...props} page={{ ...props.page, items: [{ ...props.page.items[0], status: "ready" }], hasActiveJobs: false, statusCounts: { pending: 0, processing: 0, ready: 1, failed: 0 } }} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("renders an honest filtered-empty message", () => {
    render(<KnowledgeCollection institutionSlug="instansi-a" query={{ search: "x" }} page={{ items: [], nextCursor: null, previousCursor: null, hasActiveJobs: false, filtered: true, statusCounts: { pending: 0, processing: 0, ready: 0, failed: 0 } }} />);
    expect(screen.getByText("Tidak ada sumber yang cocok")).toBeVisible();
  });
});
```

Add `afterEach(() => vi.useRealTimers())`, and add an `md`/mobile semantic rendering assertion using the existing `matchMedia` test helper.

- [ ] **Step 7: Convert knowledge actions to typed outcomes**

Change all four functions in `app/(management)/workspace/[institutionSlug]/knowledge/actions.ts` to return `Promise<ManagementActionResult<...>>`. Map schema/file validation to `validation`, missing or inactive records to `blocked`, upstream/storage failures to `unavailable`, and ambiguous completion to `unknown`. Call `revalidatePath()` only after a confirmed successful write. Keep all authorization, MIME, size, URL-policy, storage cleanup, and audit behavior in the existing services unchanged.

Update `AddSourceForm` and `SourceDetail` prop types to consume these results. Pass the scoped knowledge collection URL through a `collectionHref` string prop; after a confirmed delete result with `status: "success"`, call `router.replace(collectionHref)` and do not render a success state on the deleted detail URL. Destructive deletion must retain the existing confirmation and additionally name the source in the prompt. Replacement and reindex must show progress, failure, and success independently; never label an accepted background job as indexed—use `Pemrosesan dimulai`.

- [ ] **Step 8: Compose the collection and detail routes**

In `knowledge/page.tsx`, await `params` and `searchParams` together, authorize first, call `getKnowledgeCollection(membership.institutionId, rawQuery)`, and render:

```tsx
<PageHeader
  title="Sumber pengetahuan"
  description="Kelola sumber privat dan pantau pemrosesan pengetahuan agent."
  action={<AddSourceSurface onSubmit={addSourceAction.bind(null, institutionSlug)} />}
/>
<KnowledgeCollection
  page={page}
  institutionSlug={institutionSlug}
  query={{ search: parsed.search, type: parsed.type, status: parsed.status }}
/>
```

In `[sourceId]/page.tsx`, validate `sourceId` with `z.uuid()`, call `notFound()` for invalid or tenant-mismatched identifiers, wrap content in `management-frame--detail`, add a breadcrumb back to the knowledge collection through the shell contract, and render metadata, current processing status, safe error/recovery action, and the new timeline in separate sections. Do not add a second `Tambah sumber` action on detail.

- [ ] **Step 9: Verify knowledge behavior**

Run:

```bash
npm test -- tests/unit/knowledge-queries.test.ts tests/unit/knowledge-service.test.ts tests/components/knowledge-collection.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/knowledge-job.test.ts
npm run typecheck
npm run lint
```

Expected: all commands PASS; a 26th row produces a cursor, tenant filtering precedes collection filters, active jobs poll, terminal jobs stop polling, and detail history contains safe metadata only.

- [ ] **Step 10: Commit the knowledge slice**

```bash
git add lib/knowledge/queries.ts lib/knowledge/types.ts lib/knowledge/service.ts components/knowledge/knowledge-collection.tsx components/knowledge/add-source-surface.tsx components/knowledge/source-table.tsx components/knowledge/source-detail.tsx components/knowledge/add-source-form.tsx app/'(management)'/workspace/'[institutionSlug]'/knowledge tests/unit/knowledge-queries.test.ts tests/unit/knowledge-service.test.ts tests/components/knowledge-collection.test.tsx tests/integration/knowledge-job.test.ts
git commit -m "feat: modernize knowledge management"
```

### Task 8: Modernize MCP collection, connection detail, discovery, and mapping scale

**Files:**
- Create: `lib/mcp/queries.ts`
- Create: `components/mcp/mcp-collection.tsx`
- Create: `components/mcp/connection-detail-sections.tsx`
- Create: `tests/unit/mcp-queries.test.ts`
- Create: `tests/components/mcp-detail.test.tsx`
- Modify: `lib/mcp/service.ts:63-188`
- Modify: `components/mcp/connection-table.tsx`
- Modify: `components/mcp/connection-form.tsx`
- Modify: `components/mcp/tool-table.tsx`
- Modify: `components/mcp/tool-mapping-form.tsx`
- Modify: `components/mcp/test-tool-dialog.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/mcp/actions.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/mcp/page.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/mcp/[connectionId]/page.tsx`
- Modify: `tests/unit/mcp-admin-service.test.ts`
- Modify: `tests/unit/mcp-actions.test.ts`
- Modify: `tests/components/mcp-connection-table.test.tsx`

**Interfaces:**
- Consumes: existing encrypted/write-only credential handling, endpoint policy, health, discovery, mapping authorization, explicit mutation confirmation, and unknown-result semantics unchanged.
- Produces: a 25-row name-sorted URL collection, scalable detail filters, grouped mapping UI, typed outcomes, and an honest action/result hierarchy.

- [ ] **Step 1: Write failing MCP query tests**

Create `tests/unit/mcp-queries.test.ts` and cover these exact cases:

```ts
expect(parseMcpCollectionQuery({ search: " pembayaran ", health: "healthy" })).toEqual({
  search: "pembayaran", health: "healthy", cursor: null, limit: 25,
});
expect(parseMcpCollectionQuery({ health: "offline", cursor: "broken" })).toMatchObject({
  health: undefined, cursor: null,
});
```

Use the same dependency-injected port pattern as Task 7 to assert `institution_id` scope, escaped name search, optional health equality, `name ASC, id ASC`, `limit: 26`, and next/previous cursor inversion.

- [ ] **Step 2: Run the MCP query test to verify RED**

Run:

```bash
npm test -- tests/unit/mcp-queries.test.ts
```

Expected: FAIL because `lib/mcp/queries.ts` does not exist.

- [ ] **Step 3: Implement the MCP collection adapter**

Create `lib/mcp/queries.ts` with:

```ts
export type McpCollectionQuery = {
  search?: string;
  health?: "unknown" | "healthy" | "unhealthy";
  cursor: StableCursor | null;
  limit: 25;
};

export type McpCollectionPage = CursorPage<McpConnectionListItem> & { filtered: boolean };

export function parseMcpCollectionQuery(
  input: Record<string, string | string[] | undefined>,
): McpCollectionQuery;

export async function getMcpConnectionPage(
  institutionId: string,
  input: Record<string, string | string[] | undefined>,
): Promise<McpCollectionPage>;
```

Use `name` as the cursor value and `id` as the tie-breaker. Build name contains-search by wrapping `%` + `escapePostgrestLike(search)` + `%` with `quotePostgrestValue()`. Validate the decoded name with `z.string().min(1).max(200)` and ID with `z.uuid()`, then pass the name through `quotePostgrestValue()` in cursor predicates so commas, parentheses, quotes, and backslashes cannot change filter syntax. Keep `getMcpConnections()` temporarily as a compatibility wrapper only for callers outside the route, implemented as an unfiltered projection from the new query port; remove it after `rg "getMcpConnections"` returns no remaining callers after route conversion.

- [ ] **Step 4: Add scalable detail filtering without changing MCP domain behavior**

Extend `getMcpConnectionDetail()` with an optional read model argument:

```ts
export type McpDetailQuery = { toolSearch?: string; skillId?: string };

export async function getMcpConnectionDetail(
  institutionId: string,
  connectionId: string,
  query: McpDetailQuery = {},
): Promise<McpConnectionDetail | null>;
```

Filter active tools by escaped `toolSearch` across name and description. Load all tenant-scoped skills for the selector, but when `skillId` is a valid member of that result, restrict the rendered mapping groups to that skill. Ignore malformed or foreign `skillId` instead of using it in a query. Preserve discovery revision, inactive-tool exclusion, write-only credential state, mapping flags, and tenant checks exactly.

- [ ] **Step 5: Build the MCP collection and sectioned detail**

Create `components/mcp/mcp-collection.tsx` around `CollectionToolbar`, `ResponsiveCollection`, and `CursorPagination`. Desktop rows and mobile cards must show connection name, hostname-safe endpoint display, semantic health, discovery revision, last checked time, and detail action. The toolbar fields are `search` and `health`; submitting either resets `cursor`.

Create `components/mcp/connection-detail-sections.tsx` with this contract:

```ts
export type ConnectionDetailSectionsProps = {
  detail: McpConnectionDetail;
  institutionSlug: string;
  toolSearch?: string;
  selectedSkillId?: string;
  actions: {
    saveConnection: (input: ConnectionFormInput) => ReturnType<typeof saveConnectionAction>;
    checkHealth: () => ReturnType<typeof healthCheckAction>;
    discover: () => ReturnType<typeof discoverToolsAction>;
    saveMappings: (mappings: ToolMappingInput[]) => ReturnType<typeof saveToolMappingsAction>;
    testTool: (input: TestToolInput) => ReturnType<typeof testToolAction>;
  };
};
```

Export `function ConnectionDetailSections(props: ConnectionDetailSectionsProps)` and destructure its values at the top of the final function body.

Render, in order: overview/health summary; connection actions; collapsed edit credentials section; searchable tool inventory; mapping groups by agent then skill; and test history/result surface. For `healthy`, make `Jalankan discovery` the one primary action and health check secondary. For `unknown`/`unhealthy`, make `Periksa kesehatan` the one primary recovery action and disable discovery/test with the safe health reason; never expose two blue actions. Keep mutation flags and confirmation beside each mapped tool, not in a distant footer. `ToolMappingForm` must expose searchable skill selection, filter tools by name, keep unsaved mapping state while filters change, and require an explicit checked confirmation before submitting any mapping with `isMutation: true`. `TestToolDialog` must keep the existing second confirmation for the actual mutation call and must render `unknown` separately from `success` and `error`.

- [ ] **Step 6: Write focused detail behavior tests**

Create `tests/components/mcp-detail.test.tsx` to assert:

```tsx
expect(screen.getByText("Kredensial tersimpan")).toBeVisible();
expect(screen.queryByDisplayValue(/bearer/i)).not.toBeInTheDocument();
expect(screen.getByRole("button", { name: "Periksa kesehatan" })).toBeEnabled();
expect(screen.getByRole("button", { name: "Jalankan discovery" })).toBeDisabled();
expect(screen.getByText("Hasil belum dapat dipastikan")).toBeVisible();
```

Also assert that filtering to one skill does not erase unchecked/checked mappings, a mutation mapping cannot save without confirmation, and an unhealthy reason is visible as text plus icon—not color alone. Extend `tests/components/mcp-connection-table.test.tsx` for mobile cards and the no-horizontal-overflow class contract.

- [ ] **Step 7: Convert MCP actions to typed outcomes**

Return `ManagementActionResult` from all five MCP actions. Preserve their current input schemas and error mapping, with these presentation statuses:

- invalid form, endpoint, schema, or tool arguments -> `validation`;
- unmapped/inactive tool or missing mutation confirmation -> `blocked`;
- transport/DNS/health/discovery failure with confirmed failure -> `unavailable`;
- ambiguous MCP call completion -> `unknown`;
- confirmed save/check/discovery/call -> `success` with the existing safe result payload.

Do not return decrypted credentials, raw authorization headers, unsafe trace values, or tenant identifiers. Revalidate only the scoped list/detail paths after success.

- [ ] **Step 8: Compose MCP routes with URL state**

Update `mcp/page.tsx` to authorize, parse `searchParams`, call `getMcpConnectionPage()`, and place the existing add-connection dialog in the page header as the only collection-level primary action. Update `[connectionId]/page.tsx` to accept `toolSearch` and `skillId`, validate the UUID before data access, and delegate to `ConnectionDetailSections`. Preserve `notFound()` for missing or cross-tenant connection IDs. Add a back breadcrumb; do not duplicate the add action on detail.

- [ ] **Step 9: Verify MCP behavior and security regressions**

Run:

```bash
npm test -- tests/unit/mcp-queries.test.ts tests/unit/mcp-admin-service.test.ts tests/unit/mcp-actions.test.ts tests/components/mcp-connection-table.test.tsx tests/components/mcp-detail.test.tsx
npm test -- tests/unit/mcp-crypto.test.ts tests/unit/mcp-endpoint-policy.test.ts tests/unit/mcp-policy.test.ts tests/unit/mcp-sanitize.test.ts tests/unit/mcp-gateway.test.ts
npm run typecheck
npm run lint
```

Expected: all commands PASS; credentials remain write-only, SSRF/timeout policy is unchanged, mutation confirmation has two explicit gates, and `unknown` is never projected as success.

- [ ] **Step 10: Commit the MCP slice**

```bash
git add lib/mcp/queries.ts lib/mcp/service.ts components/mcp app/'(management)'/workspace/'[institutionSlug]'/mcp tests/unit/mcp-queries.test.ts tests/unit/mcp-admin-service.test.ts tests/unit/mcp-actions.test.ts tests/components/mcp-connection-table.test.tsx tests/components/mcp-detail.test.tsx
git commit -m "feat: modernize MCP management"
```

### Task 9: Make the sandbox URL-addressable with responsive run and trace panes

**Files:**
- Create: `lib/sandbox/view-model.ts`
- Create: `tests/unit/sandbox-view-model.test.ts`
- Modify: `components/sandbox/sandbox-console.tsx`
- Modify: `components/sandbox/run-result.tsx`
- Modify: `components/sandbox/retrieval-trace.tsx`
- Modify: `components/sandbox/tool-trace.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/sandbox/page.tsx`
- Modify: `tests/components/sandbox-console.test.tsx`
- Modify: `tests/unit/sandbox-actions.test.ts`

**Interfaces:**
- Consumes: existing sandbox draft/active execution, scenario snapshots, retrieval/tool traces, mutation confirmation, persistence, and action contracts unchanged.
- Produces: validated URL state for `agentId`, `target`, and `scenarioId`; a desktop split/mobile stack; and inspectable, honest result/trace states.

- [ ] **Step 1: Write failing URL-state tests**

Create `tests/unit/sandbox-view-model.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveSandboxSelection, sandboxSelectionHref } from "@/lib/sandbox/view-model";

const agents = [{
  id: "agent-a", name: "Agent A", activeVersionId: "version-a",
  scenarios: [{ id: "draft-scenario", name: "Draft", input: "draft" }],
  activeVersionScenarios: [{ id: "active-scenario", name: "Active", input: "active" }],
}];

describe("sandbox URL state", () => {
  it("accepts only an agent and scenario belonging to the selected target", () => {
    expect(resolveSandboxSelection(agents, { agentId: "agent-a", target: "active_version", scenarioId: "active-scenario" })).toMatchObject({
      agentId: "agent-a", target: "active_version", scenarioId: "active-scenario",
    });
    expect(resolveSandboxSelection(agents, { agentId: "agent-a", target: "active_version", scenarioId: "draft-scenario" }).scenarioId).toBeUndefined();
  });

  it("preserves all context in a shareable href", () => {
    expect(sandboxSelectionHref("instansi-a", { agentId: "agent-a", target: "draft", scenarioId: "draft-scenario" })).toBe(
      "/workspace/instansi-a/sandbox?agentId=agent-a&scenarioId=draft-scenario&target=draft",
    );
  });
});
```

- [ ] **Step 2: Run the view-model test to verify RED**

Run:

```bash
npm test -- tests/unit/sandbox-view-model.test.ts
```

Expected: FAIL because the view-model module does not exist.

- [ ] **Step 3: Implement validated sandbox URL state**

Create `lib/sandbox/view-model.ts` with pure `resolveSandboxSelection()` and `sandboxSelectionHref()` functions. Resolve a requested agent only within the already tenant-scoped `SandboxAgentOption[]`; otherwise use the first name-sorted agent. Accept only `draft` or `active_version`; fall back to `draft` when no active version exists. Resolve scenarios from `scenarios` for draft and `activeVersionScenarios` for `active_version`. A foreign, mismatched, or absent scenario becomes `undefined` and must not be looked up independently.

- [ ] **Step 4: Bind route data to the resolved URL selection**

Update `sandbox/page.tsx` to accept `searchParams: Promise<Record<string, string | string[] | undefined>>`. Keep all current tenant filters. Replace the direct `agentDraftSchema.parse()` of active snapshots with `normalizeAgentVersionSnapshot(version.snapshot)` from Task 6, then project its already-normalized V1/V2/V3 scenarios. Order agents by `name ASC, id ASC`, draft scenarios by `sort_order ASC, id ASC`, and normalized active-version scenarios by `sortOrder ASC, id ASC`; then call `resolveSandboxSelection(agents, rawQuery)`. Pass `initialSelection` and `institutionSlug` to `SandboxConsole`.

The selected query does not change which tenant data is loaded, only which member of the already-authorized result is shown. Do not query an arbitrary `agentId` from the URL.

- [ ] **Step 5: Refactor the console into a responsive split**

Change `SandboxConsoleProps` to include:

```ts
type SandboxSelection = { agentId: string; target: SandboxTarget; scenarioId?: string };

type SandboxConsoleProps = {
  agents: SandboxAgentOption[];
  institutionSlug: string;
  initialSelection: SandboxSelection;
  onRun: (input: RunSandboxActionInput) => Promise<SandboxRunResult>;
  onConfirm: (input: ConfirmSandboxMutationActionInput) => Promise<SandboxRunResult>;
};
```

Use local state for prompt edits and run progress, but call `router.replace(sandboxSelectionHref(...), { scroll: false })` whenever agent, target, or saved scenario changes. Use a native `fieldset`/`legend` for draft-versus-active selection. Render desktop as `lg:grid-cols-[minmax(20rem,0.8fr)_minmax(0,1.2fr)]`; configuration is sticky within the left pane at desktop, while mobile stacks configuration, run action, result, and traces in that order. Keep the run action in Task 2's `management-sticky-action` bar on narrow screens so `safe-area-inset-bottom` is honored and focused fields are not covered.

The output pane must always distinguish `idle`, `running`, `success`, `error`, and `unknown`. Disable repeated run only while the action is pending. An unknown mutation result shows verification guidance and never offers a blind retry. Keep the current explicit confirmation dialog and idempotency key path.

- [ ] **Step 6: Improve trace scanability without inventing telemetry**

In `RunResult`, `RetrievalTrace`, and `ToolTrace`:

- retain the existing accessible Tabs and exact labels `Hasil`, `Knowledge`, `Tools`, and `Checks` on every breakpoint;
- show answer/result first, then status and duration metadata;
- keep real `latencyMs`, citations, assertion checks, and `error.subsystem`/safe code/message visible in their existing result sections;
- use collapsible trace rows with text labels and semantic icons;
- show retrieval source title, location, and score only when present;
- show tool name, sanitized input/result, confirmation state, and error/unknown state;
- render `Trace tidak tersedia untuk eksekusi ini` when arrays are empty;
- preserve JSON formatting with `overflow-wrap:anywhere` and bounded `<pre>` regions rather than page-level horizontal scroll.

Do not derive confidence, latency, token counts, or causal links that are absent from `SandboxRunResult`.

- [ ] **Step 7: Extend component tests for URL and state integrity**

Update `tests/components/sandbox-console.test.tsx` to mock `useRouter().replace` and assert:

```tsx
expect(replace).toHaveBeenCalledWith(
  "/workspace/instansi-a/sandbox?agentId=agent-b&target=draft",
  { scroll: false },
);
expect(screen.getByText("Hasil belum dapat dipastikan")).toBeVisible();
expect(screen.getByText("Trace tidak tersedia untuk eksekusi ini")).toBeVisible();
```

Retain the existing tests for draft/active payloads, scenario prompt population, mutation confirmation, and pending-action suppression. Add keyboard-only agent/target/scenario/run navigation and a narrow-viewport no-overflow assertion.

- [ ] **Step 8: Verify sandbox behavior and regressions**

Run:

```bash
npm test -- tests/unit/sandbox-view-model.test.ts tests/components/sandbox-console.test.tsx tests/unit/sandbox-actions.test.ts
npm test -- tests/unit/sandbox-orchestrator.test.ts tests/unit/sandbox-pending-persistence.test.ts tests/unit/sandbox-production.test.ts tests/unit/sandbox-assertions.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/sandbox-review-regressions.test.ts
npm run typecheck
npm run lint
```

Expected: all commands PASS; URL state cannot cross tenant/agent/target boundaries, traces remain sanitized, draft and active remain distinct, and mutation unknown-state behavior is unchanged.

- [ ] **Step 9: Commit the sandbox slice**

```bash
git add lib/sandbox/view-model.ts components/sandbox app/'(management)'/workspace/'[institutionSlug]'/sandbox/page.tsx tests/unit/sandbox-view-model.test.ts tests/components/sandbox-console.test.tsx tests/unit/sandbox-actions.test.ts tests/integration/sandbox-review-regressions.test.ts
git commit -m "feat: modernize sandbox workflow"
```

### Task 10: Make version selection, comparison, blockers, and rollback operationally clear

**Files:**
- Create: `lib/publication/view-model.ts`
- Create: `components/publication/version-workspace.tsx`
- Create: `tests/unit/publication-view-model.test.ts`
- Create: `tests/components/version-workspace.test.tsx`
- Modify: `lib/publication/diff.ts`
- Modify: `components/publication/publish-checklist.tsx`
- Modify: `components/publication/version-table.tsx`
- Modify: `components/publication/version-diff.tsx`
- Modify: `components/publication/rollback-dialog.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/versions/actions.ts`
- Modify: `app/(management)/workspace/[institutionSlug]/versions/page.tsx`
- Modify: `tests/unit/version-diff.test.ts`

**Interfaces:**
- Consumes: immutable snapshot, publish-check, publish, rollback, active-version, and semantic diff contracts unchanged.
- Produces: validated URL state for `agentId`, `from`, and `to`; actionable blocker links; readable semantic labels; and responsive history/comparison surfaces.

- [ ] **Step 1: Write failing publication view-model tests**

Create `tests/unit/publication-view-model.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { labelDiffPath, publicationBlockerHref, resolveVersionSelection } from "@/lib/publication/view-model";

describe("publication presentation model", () => {
  it("accepts only versions that belong to the selected agent", () => {
    const versions = [{ id: "v2", number: 2 }, { id: "v1", number: 1 }];
    expect(resolveVersionSelection(versions, { from: "v1", to: "v2" })).toEqual({ from: "v1", to: "v2" });
    expect(resolveVersionSelection(versions, { from: "foreign", to: "v2" })).toEqual({ from: "v1", to: "v2" });
  });

  it("labels known semantic paths and preserves an honest fallback", () => {
    expect(labelDiffPath("skills[0].instructions")).toBe("Skill 1 · Instruksi");
    expect(labelDiffPath("fallbackMessage")).toBe("Identitas · Pesan fallback");
    expect(labelDiffPath("custom.path")).toBe("custom.path");
  });

  it("maps blockers to the route where an admin can recover", () => {
    expect(publicationBlockerHref("instansi-a", "agent-a", "REQUIRED_KNOWLEDGE_READY")).toBe("/workspace/instansi-a/knowledge?status=failed");
    expect(publicationBlockerHref("instansi-a", "agent-a", "REQUIRED_SCENARIOS_PASSED")).toBe("/workspace/instansi-a/sandbox?agentId=agent-a&target=draft");
  });
});
```

- [ ] **Step 2: Run the view-model test to verify RED**

Run:

```bash
npm test -- tests/unit/publication-view-model.test.ts
```

Expected: FAIL because `lib/publication/view-model.ts` does not exist.

- [ ] **Step 3: Implement the presentation-only publication model**

Create `lib/publication/view-model.ts`. Keep route knowledge out of `lib/publication/service.ts`. Export pure functions `resolveVersionSelection()`, `labelDiffPath()`, `publicationBlockerHref()`, and `versionComparisonHref()`. The fallback comparison is the two newest versions sorted by `number DESC`; with one version, both ends use that version; with none, both are `undefined`. Validate `from` and `to` only against the selected agent's `state.versions`. In `lib/publication/diff.ts`, add `sortOrder` to `scenarioKeys` so an approved Task 6 scenario reorder is represented in the immutable V3 diff.

Map every current publish-check code found in `lib/publication/checks.ts` to one of the existing recovery routes: builder identity/skills, knowledge, MCP detail/list, or sandbox. Add a compile-time exhaustiveness test by typing the map with the exported check-code union. Do not add routes or codes to the domain service.

```ts
const blockerPaths: Record<PublishCheckCode, (slug: string, agentId: string) => string> = {
  IDENTITY_COMPLETE: (slug, agentId) => `/workspace/${slug}/agent/${agentId}`,
  ACTIVE_SKILL: (slug, agentId) => `/workspace/${slug}/agent/${agentId}`,
  FIELD_RULES: (slug, agentId) => `/workspace/${slug}/agent/${agentId}`,
  REQUIRED_KNOWLEDGE_READY: (slug) => `/workspace/${slug}/knowledge?status=failed`,
  REQUIRED_TOOLS_READY: (slug) => `/workspace/${slug}/mcp`,
  MCP_HEALTHY: (slug) => `/workspace/${slug}/mcp?health=unhealthy`,
  REQUIRED_SCENARIOS_PASSED: (slug, agentId) => `/workspace/${slug}/sandbox?agentId=${agentId}&target=draft`,
};

export function publicationBlockerHref(slug: string, agentId: string, code: PublishCheckCode) {
  return blockerPaths[code](slug, agentId);
}
```

- [ ] **Step 4: Build the responsive version workspace**

Create `components/publication/version-workspace.tsx` with server-provided state and bound actions. It must render:

- one agent selector that navigates with `agentId` and clears `from`/`to`;
- a publication readiness summary and blocker list with deep links;
- responsive version history (table at `md`, cards below it);
- two URL-backed comparison selectors whose change links preserve `agentId`;
- semantic diff groups for identity, skills, knowledge mappings, MCP mappings, scenarios, and model configuration;
- immutable metadata already present in `PublishedVersion`: version number, publisher, published time, and active badge;
- rollback confirmation naming both source and destination version, with progress/result messaging.

Use `labelDiffPath()` as the primary row label and show the raw path as subdued supporting metadata for every row; unrecognized paths use the raw value for both label and metadata without inventing a domain name. Render added/removed/changed as visible labels plus icons, and use `<del>`/`<ins>` semantics for changed scalar values. Long JSON values must wrap inside the card.

- [ ] **Step 5: Convert publish and rollback actions to typed outcomes**

Update `versions/actions.ts` to return `ManagementActionResult`. A failed publish checklist returns `blocked` and the first recovery link from `publicationBlockerHref`; stale lock/active-version races return `conflict`; ambiguous write completion returns `unknown`; successful publish or rollback returns `success` with `{ activeVersionId }`. Preserve the service's transaction, immutable snapshot, audit, and rollback semantics. Revalidate the versions and dashboard paths only after confirmed success.

- [ ] **Step 6: Compose the URL-driven route**

Change the route search-param type to `{ agentId?: string | string[]; from?: string | string[]; to?: string | string[] }`. Select an agent only from `editor.agents`; fetch publication state for that agent; resolve version selection from that returned state; and pass the normalized view model to `VersionWorkspace`. Do not fetch version IDs directly from URL values. Retain the honest no-agent empty state with a builder recovery link.

- [ ] **Step 7: Add component and semantic-diff tests**

In `tests/components/version-workspace.test.tsx`, cover blocker deep links, URL comparison links, mobile history cards, active-version labeling, rollback confirmation copy, pending-state suppression, conflict messaging, and `unknown` not being rendered as success. Extend `tests/unit/version-diff.test.ts` with nested arrays, additions, removals, changed scalars, stable ordering, and the label projection map.

- [ ] **Step 8: Verify publication behavior**

Run:

```bash
npm test -- tests/unit/publication-view-model.test.ts tests/unit/version-diff.test.ts tests/components/version-workspace.test.tsx tests/unit/publish-checks.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/publication.test.ts
npm run typecheck
npm run lint
```

Expected: all commands PASS; comparison context is shareable, blockers lead to real recovery surfaces, snapshots remain immutable, and rollback only moves the active pointer.

- [ ] **Step 9: Commit the publication slice**

```bash
git add lib/publication/view-model.ts lib/publication/diff.ts components/publication app/'(management)'/workspace/'[institutionSlug]'/versions tests/unit/publication-view-model.test.ts tests/unit/version-diff.test.ts tests/components/version-workspace.test.tsx
git commit -m "feat: modernize publication management"
```

### Task 11: Modernize audit filtering, cursor navigation, and safe event inspection

**Files:**
- Create: `components/audit/audit-workspace.tsx`
- Create: `components/audit/audit-active-filters.tsx`
- Create: `components/audit/audit-metadata-sheet.tsx`
- Create: `tests/components/audit-workspace.test.tsx`
- Modify: `lib/audit/service.ts:48-141`
- Modify: `components/audit/audit-filters.tsx`
- Modify: `components/audit/audit-table.tsx`
- Modify: `app/(management)/workspace/[institutionSlug]/audit/page.tsx`
- Modify: `tests/unit/audit-sanitize.test.ts`
- Modify: `tests/components/audit-table.test.tsx`
- Modify: `tests/integration/citizen-privacy-audit.test.ts`

**Interfaces:**
- Consumes: existing append-only audit events, actor/workspace authorization, metadata sanitization, and 50-row page limit unchanged.
- Produces: opaque bidirectional cursors ordered by `created_at DESC, id DESC`; URL-backed desktop/mobile filters; removable active chips; and a readable safe-metadata inspector.

- [ ] **Step 1: Write failing opaque-cursor and filter tests**

Extend `tests/unit/audit-sanitize.test.ts` to replace the raw `timestamp|id` expectation with:

```ts
const cursor = encodeCursor({ value: "2026-07-22T10:00:00.000Z", id: "42", direction: "next" });
expect(parseAuditFilters({
  actor: "00000000-0000-4000-8000-000000000001",
  action: "agent.publish",
  object: "agent",
  result: "success",
  start: "2026-07-01T00:00:00.000Z",
  end: "2026-07-22T23:59:59.999Z",
  cursor,
  limit: "100",
})).toMatchObject({ cursor: parseCursor(cursor), limit: 50 });
expect(parseAuditFilters({ cursor: "broken", actor: "not-a-uuid" })).toMatchObject({
  actor: undefined,
  cursor: null,
});
```

Add port assertions that next navigation uses descending `created_at/id`, previous navigation reverses the database order then restores display order, and the query always scopes `institution_id` before filters.

- [ ] **Step 2: Run the audit unit test to verify RED**

Run:

```bash
npm test -- tests/unit/audit-sanitize.test.ts
```

Expected: FAIL because audit filters still expose a raw string cursor, accept a caller-supplied limit, and throw on malformed input.

- [ ] **Step 3: Reuse the shared cursor contract in the audit reader**

In `lib/audit/service.ts`:

- make `limit` a literal `50` and ignore any URL `limit`;
- normalize malformed actors, dates, ranges, and cursors to `undefined`/`null` instead of throwing;
- reject `start > end` by clearing both dates;
- change the query result to `CursorPage<AuditListItem>`;
- validate decoded cursor values with `z.iso.datetime({ offset: true })` and `z.string().regex(/^\d+$/)`, quote the timestamp with `quotePostgrestValue()`, and fetch 51 rows ordered by `created_at` and numeric `id` with direction-aware predicates;
- encode both cursors with `encodeCursor()` and return rows through `cursorPage()`;
- preserve `sanitizeAuditMetadata()` and profile fallback behavior exactly.

The cursor remains opaque presentation state; it must never be stored in audit metadata or passed to `appendAuditEvent()`.

- [ ] **Step 4: Build the responsive filter workspace**

Create `components/audit/audit-workspace.tsx` as the single composition point for filters, active chips, collection, and cursor navigation. Render `AuditFilters` inline at `lg` and inside a right-side `Sheet` below `lg`, using `useMediaQuery()` so duplicate focusable form controls never exist simultaneously. The filter form uses GET with fields `actor`, `action`, `object`, `result`, `start`, and `end`; it omits cursor on submit.

Create `components/audit/audit-active-filters.tsx`. Each chip has visible label/value and an accessible remove link created with `hrefWithQuery()` that preserves other filters and clears `cursor`. Add one `Bersihkan semua` link. Distinguish:

- zero events with no filters: `Belum ada aktivitas administratif`;
- zero events with filters: `Tidak ada aktivitas yang cocok` plus clear-filters recovery;
- unavailable query: route error boundary, never a false empty state.

Create `components/audit/audit-metadata-sheet.tsx` with a `Lihat metadata` trigger and a right-side `Sheet`. Its title names the event action/object, its description names the timestamp/actor, and its body renders already-sanitized scalar metadata as a definition list plus bounded formatted JSON for nested values. It receives `Pick<AuditListItem, "action" | "objectType" | "objectId" | "createdAt" | "actorName" | "actorEmail" | "metadata">`; it never receives raw database rows.

Update `AuditTable` to render table rows at `md` and cards below it. Each row/card shows time, actor display plus email/UUID fallback, action, object type/id, result badge, and `AuditMetadataSheet`. Do not make object IDs look navigable unless a verified route mapping exists.

- [ ] **Step 5: Write audit component tests**

Create `tests/components/audit-workspace.test.tsx` to assert GET form names, mobile filter-Sheet behavior, active-chip removal links, cursor filter preservation, and unfiltered-empty versus filtered-empty copy. Extend `tests/components/audit-table.test.tsx` with keyboard opening/closing/focus restoration for the metadata Sheet, redacted sensitive metadata, long-value wrapping, semantic status text/icons, and mobile-card assertions.

- [ ] **Step 6: Compose the audit route**

Update `audit/page.tsx` to authorize and load data before projecting UI state. Pass normalized filter strings, `rows`, `previousCursor`, and `nextCursor` to `AuditWorkspace`. Generate pagination links from normalized filters, not raw query data, so duplicate/malformed parameters do not survive. Keep the page description explicit that data is read-only and tenant-scoped.

- [ ] **Step 7: Verify audit safety and behavior**

Run:

```bash
npm test -- tests/unit/audit-sanitize.test.ts tests/components/audit-table.test.tsx tests/components/audit-workspace.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/citizen-privacy-audit.test.ts
npm run typecheck
npm run lint
```

Expected: all commands PASS; pages contain at most 50 rows in stable order, cursor links preserve filters, actor/workspace authorization is unchanged, and secrets/raw citizen content never appear in event metadata.

- [ ] **Step 8: Commit the audit slice**

```bash
git add lib/audit/service.ts components/audit app/'(management)'/workspace/'[institutionSlug]'/audit/page.tsx tests/unit/audit-sanitize.test.ts tests/components/audit-table.test.tsx tests/components/audit-workspace.test.tsx tests/integration/citizen-privacy-audit.test.ts
git commit -m "feat: modernize audit management"
```

### Task 12: Modernize platform institution operations and partial health reporting

**Files:**
- Create: `lib/institutions/queries.ts`
- Create: `components/institutions/institution-collection.tsx`
- Create: `components/admin/health-overview.tsx`
- Create: `tests/unit/institution-queries.test.ts`
- Create: `tests/components/institution-collection.test.tsx`
- Create: `tests/components/health-overview.test.tsx`
- Modify: `lib/institutions/service.ts:406-470`
- Modify: `lib/health/types.ts`
- Modify: `lib/health/service.ts`
- Modify: `components/institutions/institution-table.tsx`
- Modify: `components/institutions/institution-form.tsx`
- Modify: `components/institutions/invitation-form.tsx`
- Modify: `components/institutions/member-table.tsx`
- Modify: `components/admin/health-cards.tsx`
- Modify: `app/(management)/platform/actions.ts`
- Modify: `app/(management)/platform/page.tsx`
- Modify: `app/(management)/platform/institutions/[institutionId]/page.tsx`
- Modify: `app/(management)/platform/health/page.tsx`
- Modify: `tests/unit/institution-service.test.ts`
- Modify: `tests/unit/institution-production-port.test.ts`
- Modify: `tests/unit/health-service.test.ts`
- Modify: `tests/components/institution-form.test.tsx`

**Interfaces:**
- Consumes: platform-admin-only guards, institution lifecycle, invitation/member controls, tenant-data non-disclosure, and partial `Promise.allSettled` health behavior unchanged.
- Produces: a 25-row URL collection ordered by `name ASC, id ASC`; clearer institution detail groups; a manual health refresh; and severity/recovery summaries that never leak tenant details.

- [ ] **Step 1: Write failing institution query tests**

Create `tests/unit/institution-queries.test.ts` with the same port seam as Tasks 7 and 8. Cover:

```ts
expect(parsePlatformInstitutionQuery({ search: "  dinas ", status: "active" })).toEqual({
  search: "dinas", status: "active", cursor: null, limit: 25,
});
expect(parsePlatformInstitutionQuery({ status: "deleted", cursor: "broken" })).toMatchObject({
  status: undefined, cursor: null,
});
```

Assert escaped case-insensitive matching against name and slug, optional `active`/`inactive` status, `name ASC, id ASC`, `limit: 26`, and direction-aware cursors. This is platform-wide by design, so assert that only the platform-admin route invokes it; do not add an `institution_id` predicate to the platform collection.

- [ ] **Step 2: Run the institution query test to verify RED**

Run:

```bash
npm test -- tests/unit/institution-queries.test.ts
```

Expected: FAIL because `lib/institutions/queries.ts` does not exist.

- [ ] **Step 3: Implement the platform institution query adapter**

Create `lib/institutions/queries.ts`:

```ts
export type PlatformInstitutionQuery = {
  search?: string;
  status?: "active" | "inactive";
  cursor: StableCursor | null;
  limit: 25;
};

export type PlatformInstitutionPage = CursorPage<PlatformInstitutionListItem> & { filtered: boolean };

export function parsePlatformInstitutionQuery(
  input: Record<string, string | string[] | undefined>,
): PlatformInstitutionQuery;

export async function getPlatformInstitutionPage(
  input: Record<string, string | string[] | undefined>,
): Promise<PlatformInstitutionPage>;
```

Build the name/slug contains-search by wrapping `%` + `escapePostgrestLike(search)` + `%` with `quotePostgrestValue()`. Validate the decoded cursor name with `z.string().min(1).max(200)` and ID with `z.uuid()`, quoting the name with `quotePostgrestValue()` in cursor predicates. Move collection query mechanics out of `listPlatformInstitutions()` and remove that function after `rg "listPlatformInstitutions"` confirms route migration has no remaining caller. Keep lifecycle mutations and detail fetching in `lib/institutions/service.ts`.

- [ ] **Step 4: Build the institution collection**

Create `components/institutions/institution-collection.tsx` using `CollectionToolbar`, `ResponsiveCollection`, and `CursorPagination`. Desktop rows/mobile cards show name, slug, semantic status, deactivation state, and a detail action. Search/status changes clear cursor. Empty database and filtered-empty copy must differ.

Keep `Buat instansi` as the one collection primary action. Use the desktop dialog/mobile sheet pattern around `InstitutionForm`; close only on typed success and retain input on any other result.

- [ ] **Step 5: Recompose institution detail by operational concern**

In `[institutionId]/page.tsx`, validate UUID before lookup, preserve `notFound()` for absent records, and use `management-frame--detail`. Render:

1. identity/status summary with slug and UUID copy affordances;
2. lifecycle action with explicit institution-name confirmation;
3. admin-member collection and status controls;
4. pending invitation collection;
5. invitation form as the section's one primary action.

Use responsive cards below `md` for member and invitation tables. Disable or hide actions exactly as existing service authorization requires; do not infer permissions from presentation state. Keep invitation tokens/links absent from UI and action results.

- [ ] **Step 6: Convert platform actions to typed outcomes**

Replace the local `ActionResult` in `platform/actions.ts` with `ManagementActionResult`. Map form/schema issues to `validation`, duplicate/stale lifecycle state to `conflict`, policy or last-admin constraints to `blocked`, confirmed dependency failures to `unavailable`, and success to `success`. Keep `requirePlatformAdmin()` inside each server action and revalidate only after success. Update institution/member/invitation form prop contracts and tests accordingly.

- [ ] **Step 7: Write the health summary contract and component tests**

Add these projections to `lib/health/types.ts` without changing the underlying service check payloads:

```ts
export type PlatformHealthSeverity = "healthy" | "attention" | "critical";
export type PlatformHealthSummary = {
  severity: PlatformHealthSeverity;
  headline: string;
  affected: Array<"supabase" | "ai" | "knowledgeWorker" | "mcp">;
};
```

Export a pure `summarizePlatformHealth(health)` from `lib/health/service.ts`. `critical` means Supabase `unavailable`, AI `tunnel_unavailable`/`ollama_unavailable`, or knowledge worker `failing`; `attention` means AI `model_missing`, knowledge worker `stale`, or MCP `degraded`/`unknown`; otherwise `healthy`. A subsystem rejection represented by the existing partial loader must remain visible as unavailable/unknown and must not blank successful cards.
Import `PlatformHealthSeverity` and `PlatformHealthSummary` beside `PlatformHealth` from `./types`.

```ts
export function summarizePlatformHealth(health: PlatformHealth): PlatformHealthSummary {
  const affected: PlatformHealthSummary["affected"] = [];
  if (health.supabase.status !== "healthy") affected.push("supabase");
  if (health.ai.status !== "healthy") affected.push("ai");
  if (health.knowledgeWorker.status !== "healthy") affected.push("knowledgeWorker");
  if (health.mcp.status !== "healthy") affected.push("mcp");
  const critical = health.supabase.status === "unavailable"
    || health.ai.status === "tunnel_unavailable"
    || health.ai.status === "ollama_unavailable"
    || health.knowledgeWorker.status === "failing";
  const attention = health.ai.status === "model_missing"
    || health.knowledgeWorker.status === "stale"
    || health.mcp.status === "degraded"
    || health.mcp.status === "unknown";
  const severity: PlatformHealthSeverity = critical ? "critical" : attention ? "attention" : "healthy";
  return {
    severity,
    headline: severity === "critical"
      ? "Layanan penting memerlukan pemulihan"
      : severity === "attention"
        ? "Sebagian layanan memerlukan perhatian"
        : "Seluruh pemeriksaan utama sehat",
    affected,
  };
}
```

Create `tests/components/health-overview.test.tsx` to assert summary severity, per-card status text/icon, checked time, partial data after one rejection, accessible recovery links, and a `Perbarui status` button that invokes `router.refresh()` with pending feedback.

- [ ] **Step 8: Implement and compose the platform health overview**

Create `components/admin/health-overview.tsx` as a client wrapper for `HealthCards`. Render the severity summary first, manual refresh as the page's one primary action, then subsystem cards ordered by severity. Provide concrete recovery copy and existing internal management links where a route exists; use non-link instructions otherwise. Never show tenant names, endpoints, job payloads, model prompts, credentials, or raw exception messages.

Keep `getPlatformHealth(actor)` server-side in `platform/health/page.tsx`, pass the result and `summarizePlatformHealth()` output to `HealthOverview`, and retain `requirePlatformAdmin()` before loading health.

- [ ] **Step 9: Compose the platform collection route**

Update `platform/page.tsx` to accept raw `searchParams`, rely on the platform layout guard, call `getPlatformInstitutionPage()`, and render `InstitutionCollection`. Ensure platform nav shows active state for both institution and health routes and never presents a workspace switcher as a tenant-data selector.

- [ ] **Step 10: Verify platform behavior**

Run:

```bash
npm test -- tests/unit/institution-queries.test.ts tests/unit/institution-service.test.ts tests/unit/institution-production-port.test.ts tests/unit/health-service.test.ts
npm test -- tests/components/institution-form.test.tsx tests/components/institution-collection.test.tsx tests/components/health-overview.test.tsx
npm run typecheck
npm run lint
```

Expected: all commands PASS; collection pages hold at 25 rows, platform-only authorization remains server-enforced, partial health is visible, and no tenant-specific or secret data appears on health cards.

- [ ] **Step 11: Commit the platform slice**

```bash
git add lib/institutions/queries.ts lib/institutions/service.ts lib/health components/institutions components/admin/health-cards.tsx components/admin/health-overview.tsx app/'(management)'/platform tests/unit/institution-queries.test.ts tests/unit/institution-service.test.ts tests/unit/institution-production-port.test.ts tests/unit/health-service.test.ts tests/components/institution-form.test.tsx tests/components/institution-collection.test.tsx tests/components/health-overview.test.tsx
git commit -m "feat: modernize platform operations"
```

### Task 13: Validate tenant scope, pagination stability, and representative query plans

**Files:**
- Create: `tests/integration/management-collections.test.ts`
- Create: `scripts/management-query-plans.sql`
- Create: `docs/superpowers/evidence/2026-07-22-management-query-plans.md`
- Create only if query-plan evidence fails acceptance: `docs/superpowers/specs/2026-07-22-management-collection-indexes-design.md`
- Create only after a separate approved database design, if evidence requires it: `supabase/migrations/20260722120000_management_collection_indexes.sql`

**Interfaces:**
- Consumes: the query adapters from Tasks 5, 7, 8, 11, and 12 and the existing local Supabase integration harness.
- Produces: database-backed proof that tenant collections do not leak, ordering/cursors remain stable at ties, requested page sizes hold, and representative filters have reviewed query plans.

- [ ] **Step 1: Write the failing collection integration suite**

Create `tests/integration/management-collections.test.ts`. Use the repository's existing confirmed-test-target guard, fixture helpers, and cleanup style. Seed two institutions and enough same-sort-value rows to cross every page boundary. Cover:

```ts
it.each([
  ["agents", 25],
  ["knowledge", 25],
  ["mcp", 25],
  ["audit", 50],
] as const)("keeps %s tenant-scoped and cursor-stable at %i rows", async (collection, limit) => {
  // Insert limit + 2 rows for tenant A and a sentinel row for tenant B.
  // Request page one, follow next, then follow previous.
  // Assert no duplicate, no missing A row, no B sentinel, and exact stable order.
});

it("aggregates every tenant agent without using the first row as the workspace proxy", async () => {
  const view = await getWorkspaceOverview({
    institutionId: institutionAId,
    institutionName: "Instansi A",
    institutionSlug: "instansi-a",
  });
  expect(view.agentCounts).toEqual({ draft: 1, published: 2 });
  expect(view.activeVersions.map((item) => item.agentName)).toEqual(["Agent aktif A", "Agent aktif B"]);
  expect(JSON.stringify(view)).not.toContain("Sentinel tenant B");
});
```

Seed the named draft/published/active-version rows used by the overview assertion as part of tenant A's fixture, while the sentinel agent belongs to tenant B. Add platform-institution coverage separately because it is intentionally global and platform-admin-only: assert 25 rows, `name ASC, id ASC`, search across escaped name/slug values, active/inactive filtering, next and previous cursors, and denial through a non-platform actor route. For tenant collections, assert `%`, `_`, `\\`, commas, and parentheses cannot alter the PostgREST filter expression or broaden results.

- [ ] **Step 2: Run the integration suite to verify RED**

Run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/management-collections.test.ts
```

Expected: FAIL until all collection adapters and stable cursors from the earlier tasks are implemented.

- [ ] **Step 3: Make the adapters pass the database-backed contract**

Fix only projection/query-adapter defects surfaced by this suite. Do not weaken assertions, increase limits, load all rows and paginate in memory, or move tenant filtering to JavaScript. Keep the required ordering exactly:

| Collection | Order | Page size |
|---|---|---:|
| Workspace agents | `updated_at DESC, id DESC` | 25 |
| Knowledge sources | `updated_at DESC, id DESC` | 25 |
| MCP connections | `name ASC, id ASC` | 25 |
| Tenant audit | `created_at DESC, id DESC` | 50 |
| Platform institutions | `name ASC, id ASC` | 25 |

Run the focused unit tests for the adapter being changed after each fix, then rerun the integration suite until GREEN.

- [ ] **Step 4: Add the representative query-plan script**

Create `scripts/management-query-plans.sql`. Wrap the script in `BEGIN; ... ROLLBACK;`, create fixture rows only inside that transaction, run `ANALYZE` on the five relevant tables, then issue `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)` for these exact shapes:

```sql
-- agents: tenant + search + status, ordered updated_at/id, LIMIT 26
-- knowledge_sources: tenant + title search + kind + status, ordered updated_at/id, LIMIT 26
-- mcp_connections: tenant + name search + health, ordered name/id, LIMIT 26
-- audit_events: tenant + actor/action/object/result/date range, ordered created_at/id, LIMIT 51
-- institutions: name-or-slug search + status, ordered name/id, LIMIT 26
```

Use deterministic UUID prefixes reserved for the script, `generate_series(1, 10000)` representative rows per high-volume collection, and transaction-local cleanup through `ROLLBACK`. Use the real column names confirmed from `lib/supabase/database.types.ts` and migrations; do not guess status-column names. Include both first-page and cursor-page variants. The script must not change schema or persist data.

- [ ] **Step 5: Run and review query plans**

Against the confirmed disposable local Supabase target, run:

```bash
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f scripts/management-query-plans.sql
supabase db lint --local --level warning
```

Read every plan for row estimate quality, sort strategy, tenant predicate, filter selectivity, buffers, and execution time. Create `docs/superpowers/evidence/2026-07-22-management-query-plans.md` with a compact table containing query shape, observed scan/index, sort, rows, execution time, conclusion, and the command/date/environment. Acceptance for this UI change is: no unbounded result, correct predicate/order, and no material regression at the seeded scale.

If a plan fails that acceptance threshold, stop before adding an index. Use `superpowers:brainstorming` to write `docs/superpowers/specs/2026-07-22-management-collection-indexes-design.md` covering the proposed index, write/storage cost, tenancy impact, rollback, and measured before/after plan; obtain explicit review approval; then add `supabase/migrations/20260722120000_management_collection_indexes.sql` in its own task/commit. This gate is required by the design's “schema changes only when necessary” rule and is independent of the already identified scenario-order persistence gate in Task 6.

- [ ] **Step 6: Run the complete data-contract verification**

Run:

```bash
npm test -- tests/unit/management-query.test.ts tests/unit/agent-query.test.ts tests/unit/knowledge-queries.test.ts tests/unit/mcp-queries.test.ts tests/unit/audit-sanitize.test.ts tests/unit/institution-queries.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/management-collections.test.ts
npm run typecheck
```

Expected: PASS; the evidence document records an accepted plan for every collection shape or execution pauses at the separate index-design gate.

- [ ] **Step 7: Commit query verification artifacts**

```bash
git add tests/integration/management-collections.test.ts scripts/management-query-plans.sql docs/superpowers/evidence/2026-07-22-management-query-plans.md
git commit -m "test: verify management collection queries"
```

Do not include an index migration in this commit.

### Task 14: Add management accessibility, responsive, journey, and visual-regression coverage

**Files:**
- Create: `tests/e2e/management-accessibility.spec.ts`
- Create: `tests/e2e/management-visual.spec.ts`
- Create after reviewed baseline capture: `tests/e2e/management-visual.spec.ts-snapshots/*.png`
- Create: `lib/health/e2e-fixture.ts`
- Create: `tests/unit/health-e2e-fixture.test.ts`
- Modify: `tests/e2e/agent-management.spec.ts`
- Modify: `tests/e2e/helpers/platform-fixture.ts`
- Modify: `playwright.config.ts`
- Modify: `package.json`
- Modify: collection/detail components from Tasks 4-12 only to add stable visual masking/test hooks where required

**Interfaces:**
- Consumes: existing platform/workspace fixtures, desktop/mobile Playwright projects, axe helper, all management routes, and current end-to-end domain workflows.
- Produces: Admin Instansi primary journeys, platform journeys, keyboard/mobile parity, zero serious/critical axe findings, overflow checks, and reviewed visual baselines.

- [ ] **Step 1: Expand deterministic management fixtures**

Extend `tests/e2e/helpers/platform-fixture.ts` with deterministic factories for:

- two workspace agents with distinct draft/published/readiness state;
- 27 knowledge sources spanning file/text/url and all processing states;
- 27 MCP connections spanning healthy/unhealthy/unknown, with searchable tools and mappings;
- at least 52 safe audit events with tied timestamps and varied filter values;
- 27 platform institutions with active/inactive status;
- safe database metadata states needed by the workspace/platform journeys.

Use fixed UUIDs, names, timestamps, and safe metadata. Preserve fixture cleanup and test-target confirmation. Do not add credentials, citizen content, real endpoints, or production identifiers.

Create `lib/health/e2e-fixture.ts` as the only deterministic health seam:

```ts
import type { PlatformHealth } from "./types";

type FixtureState = "healthy" | "partial" | "critical";

export function getE2ePlatformHealthFixture(): PlatformHealth | null {
  if (process.env.NODE_ENV === "production"
    || process.env.RUN_PLATFORM_E2E !== "true"
    || process.env.SUPABASE_TEST_TARGET_CONFIRMED !== "true") return null;
  const rawState = process.env.MANAGEMENT_E2E_HEALTH_STATE;
  if (rawState !== "healthy" && rawState !== "partial" && rawState !== "critical") return null;
  const state: FixtureState = rawState;
  const checkedAt = "2026-07-22T10:00:00.000+07:00";
  if (state === "healthy") return {
    checkedAt,
    supabase: { status: "healthy", latencyMs: 12 },
    ai: { status: "healthy", models: ["qwen3:14b", "nomic-embed-text"] },
    knowledgeWorker: { status: "healthy", lastJobAt: checkedAt, counts: { ready: 12 } },
    mcp: { status: "healthy", counts: { healthy: 4, unhealthy: 0, unknown: 0 } },
  };
  if (state === "partial") return {
    checkedAt,
    supabase: { status: "healthy", latencyMs: 18 },
    ai: { status: "model_missing", missingModels: ["nomic-embed-text"], models: ["qwen3:14b"] },
    knowledgeWorker: { status: "stale", lastJobAt: "2026-07-22T02:00:00.000+07:00", counts: { pending: 3 } },
    mcp: { status: "degraded", counts: { healthy: 3, unhealthy: 1, unknown: 0 } },
  };
  return {
    checkedAt,
    supabase: { status: "unavailable", latencyMs: 3000, code: "CHECK_FAILED" },
    ai: { status: "ollama_unavailable", message: "Layanan AI tidak tersedia." },
    knowledgeWorker: { status: "failing", lastJobAt: null, counts: { failed: 2 } },
    mcp: { status: "unknown", counts: {} },
  };
}
```

In `platform/health/page.tsx`, keep `requirePlatformAdmin()` first, then use `getE2ePlatformHealthFixture() ?? await getPlatformHealth(actor)`. In `tests/unit/health-e2e-fixture.test.ts`, assert production always returns `null`, missing confirmation or an invalid state returns `null`, and each confirmed non-production state returns only the fixed global metadata above. Set `MANAGEMENT_E2E_HEALTH_STATE=partial` in Playwright's `webServer.command`; component/unit tests cover healthy and critical states without changing the server process.

Run:

```bash
npm test -- tests/unit/health-e2e-fixture.test.ts tests/unit/health-service.test.ts
```

Expected: PASS; the test fixture is unreachable in production or without both E2E confirmation flags.

- [ ] **Step 2: Extend the Admin Instansi primary journey**

Update `tests/e2e/agent-management.spec.ts` so the existing desktop and mobile projects cover, in one authenticated workspace flow:

1. shell active navigation, workspace switcher, breadcrumb, account menu, and help destination;
2. multi-agent dashboard cards and next-action navigation;
3. agent search/status/cursor and create/edit entry;
4. builder add, duplicate, reorder, delete, dirty warning, validation focus, save, and conflict recovery;
5. knowledge search/type/status/cursor, responsive add-source surface, polling-to-terminal, and detail timeline;
6. MCP search/health/cursor, detail discovery, tool search, mapping scale, mutation confirmation, and unknown test result;
7. sandbox URL selection, draft/active/scenario run, result, and traces;
8. versions agent/compare URL, blocker deep link, semantic diff, publish, and rollback confirmation;
9. audit filters, active chips, next/previous cursor, and safe metadata disclosure;
10. logout returning to `/login` and protected-route rejection afterward.

Keep existing domain assertions instead of replacing them with screenshot-only checks. Use roles/labels rather than CSS selectors. Add `expectNoHorizontalOverflow(page)` after every major mobile surface and retain fixture cleanup in `finally`.

- [ ] **Step 3: Add the platform-admin journey**

In the same E2E file, add a platform-admin flow covering institution search/status/cursors, create institution, detail metadata, invitation, member status, institution lifecycle confirmation, health manual refresh, and partial-health visibility. Assert platform admins cannot enter tenant detail routes through shell affordances and that no tenant-specific health values are rendered.

- [ ] **Step 4: Add explicit accessibility and keyboard coverage**

Create `tests/e2e/management-accessibility.spec.ts`. Parameterize representative routes for both Playwright projects:

```ts
const representativeRoutes = [
  "dashboard", "agent-collection", "agent-builder", "knowledge-collection", "knowledge-detail",
  "mcp-collection", "mcp-detail", "sandbox", "versions", "audit", "platform-institutions",
  "platform-institution-detail", "platform-health",
] as const;
```

For each seeded route, run the existing axe helper and fail on `critical` or `serious` violations. Add focused keyboard paths for skip link; sidebar/mobile nav; menu/dialog/sheet open, trap, Escape, and focus restoration; collection filters; builder section navigation/accordion and item reorder; confirmation dialogs; comparison controls; audit metadata disclosure; and sticky actions. Assert one `<main>`, one page `<h1>`, named landmarks, visible focus, accessible names for icon buttons, text/icon status equivalence, and no focus under the sticky mobile action bar.

- [ ] **Step 5: Add deterministic visual-regression cases**

Create `tests/e2e/management-visual.spec.ts` with `expect(page).toHaveScreenshot()` for these minimum pairs:

| Surface | Desktop | Mobile |
|---|---:|---:|
| Workspace onboarding dashboard | yes | yes |
| Workspace operational dashboard | yes | yes |
| Agent collection + filtered empty | yes | yes |
| Agent builder + validation/conflict state | yes | yes |
| Knowledge collection + processing state | yes | yes |
| Knowledge detail + failed/recovery state | yes | yes |
| MCP collection + mixed health | yes | yes |
| MCP detail + unhealthy/unknown state | yes | yes |
| Sandbox result + trace | yes | yes |
| Version comparison | yes | yes |
| Audit filtered collection | yes | yes |
| Platform institution collection/detail | yes | yes |
| Platform health partial state | yes | yes |

Set `animations: "disabled"`, wait for fonts and stable fixture data, and mark date/time nodes `data-testid="management-dynamic-time"`. Mark only externally generated sandbox answer/retrieval excerpt/tool-result bodies—not their labels, status, latency, citation metadata, trace structure, or errors—with `data-testid="management-dynamic-output"`. Mask those two hook sets in visual assertions; fixed fixture UUIDs and health latency need no mask. Do not mask layout, status, errors, focus, navigation, or domain labels. Use `maxDiffPixelRatio: 0.01` and project-specific baseline names. Capture baselines only after manual review at 1440×1000 and 390×844.

- [ ] **Step 6: Add scripts and deterministic browser settings**

Add to `package.json`:

```json
"test:e2e:management": "playwright test tests/e2e/agent-management.spec.ts tests/e2e/management-accessibility.spec.ts",
"test:e2e:visual": "playwright test tests/e2e/management-visual.spec.ts"
```

In `playwright.config.ts`, keep the existing projects/server and add a fixed `locale: "id-ID"`, `timezoneId: "Asia/Jakarta"`, `colorScheme: "light"`, and reduced motion. Set screenshot comparison options at the visual assertion, not globally for unrelated suites.

- [ ] **Step 7: Run journeys and accessibility before recording baselines**

Run:

```bash
npm run test:e2e:management
```

Expected: PASS in desktop and mobile projects; no serious/critical axe violation, no horizontal page overflow, no keyboard trap, and every primary journey completes against deterministic data.

- [ ] **Step 8: Capture and review visual baselines**

Run:

```bash
npx playwright test tests/e2e/management-visual.spec.ts --update-snapshots
npm run test:e2e:visual
```

Review every generated PNG before staging. Reject baselines containing clipped content, unintended horizontal scroll, hidden focus, overlapping sticky actions, duplicate controls, non-semantic status reliance, loading residue, or fixture instability. Rerun without `--update-snapshots`; expected: PASS for both projects.

- [ ] **Step 9: Commit management experience coverage**

```bash
git add lib/health/e2e-fixture.ts app/'(management)'/platform/health/page.tsx tests/unit/health-e2e-fixture.test.ts tests/e2e/agent-management.spec.ts tests/e2e/management-accessibility.spec.ts tests/e2e/management-visual.spec.ts tests/e2e/management-visual.spec.ts-snapshots tests/e2e/helpers/platform-fixture.ts playwright.config.ts package.json
git commit -m "test: cover modern management experience"
```

### Task 15: Run final gates, review the implementation against the design, and document evidence

**Files:**
- Create: `docs/superpowers/evidence/2026-07-22-management-ui-modernization-verification.md`
- Modify: `docs/operations/agent-management-local.md`
- Modify only when a gate exposes a real defect: files already listed in Tasks 1-14

**Interfaces:**
- Consumes: the completed management implementation and every existing citizen/management regression suite.
- Produces: a reproducible final verification record and a clean, reviewable management-only change set.

- [ ] **Step 1: Run focused management unit/component/contract tests**

Run:

```bash
npm test -- tests/unit/management-query.test.ts tests/unit/management-action-result.test.ts tests/unit/management-status.test.ts tests/unit/agent-query.test.ts tests/unit/agent-draft-operations.test.ts tests/unit/knowledge-queries.test.ts tests/unit/mcp-queries.test.ts tests/unit/sandbox-view-model.test.ts tests/unit/publication-view-model.test.ts tests/unit/audit-sanitize.test.ts tests/unit/institution-queries.test.ts tests/unit/health-service.test.ts tests/unit/health-e2e-fixture.test.ts
npm test -- tests/components/admin-shell.test.tsx tests/components/management-patterns.test.tsx tests/components/agent-editor.test.tsx tests/components/knowledge-collection.test.tsx tests/components/mcp-detail.test.tsx tests/components/sandbox-console.test.tsx tests/components/version-workspace.test.tsx tests/components/audit-workspace.test.tsx tests/components/institution-collection.test.tsx tests/components/health-overview.test.tsx
```

Expected: PASS with no skipped management test and no unhandled React update warning.

- [ ] **Step 2: Run the full static and unit gates**

Run:

```bash
npm run typecheck
npm run lint
npm test
```

Expected: all commands exit 0. Fix product code or tests at the source of any failure; do not suppress type, lint, accessibility, or hydration diagnostics.

- [ ] **Step 3: Run all integration gates against the confirmed disposable target**

Run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration
```

Expected: PASS, including tenant isolation, optimistic locking, scenario ordering, ingestion lifecycle, MCP safety, sandbox regressions, publication/rollback, audit privacy, and collection cursors.

- [ ] **Step 4: Run citizen-facing regression gates**

Run:

```bash
npm test -- tests/unit/citizen-orchestrator.test.ts tests/unit/citizen-runtime-sanitize.test.ts tests/components/gov-agent-v2.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/citizen-context-isolation.test.ts tests/integration/citizen-conversation-flow.test.ts tests/integration/citizen-privacy-audit.test.ts tests/integration/ppid-failure-matrix.test.ts tests/integration/ppid-publication-lifecycle.test.ts
npx playwright test tests/e2e/gov-agent.spec.ts
```

Expected: PASS; the management modernization does not change public-chat layout, behavior, privacy, or publication consumption.

- [ ] **Step 5: Run all browser and visual gates**

Run:

```bash
npm run test:e2e
npm run test:e2e:visual
```

Expected: PASS for both desktop and mobile projects with reviewed baselines unchanged.

- [ ] **Step 6: Run the production build**

Run:

```bash
npm run build
```

Expected: exit 0 with no server/client boundary, prerender, route, hydration, or asset error.

- [ ] **Step 7: Review design coverage and change scope**

Run:

```bash
git diff --check
git status --short
git diff --stat
git diff -- app/'(management)' components/admin components/agents components/knowledge components/mcp components/sandbox components/publication components/audit components/institutions lib/management lib/agents lib/knowledge lib/mcp lib/sandbox lib/publication lib/audit lib/institutions lib/health tests
```

Review the diff against every section of `docs/superpowers/specs/2026-07-22-management-ui-modernization-design.md`. Confirm exact semantic colors, widths/rhythm/radii, one-primary-action hierarchy, shell/navigation, multi-agent dashboard, every route state, URL/search/filter/cursor behavior, required page sizes/orders, builder lifecycle, mobile parity, reduced motion, accessibility, partial/unknown honesty, and preservation of domain/security contracts.

The pre-existing `next-env.d.ts` modification is user-owned and must remain unstaged unless the user separately asks to include it. Any other unrelated dirty file remains untouched.

- [ ] **Step 8: Update the operator runbook for the modernized surface**

In `docs/operations/agent-management-local.md`, keep every existing secret/target/cleanup warning and add these exact commands to the verification matrix:

```bash
npm run test:e2e:management
npm run test:e2e:visual
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -v ON_ERROR_STOP=1 -f scripts/management-query-plans.sql
```

Document that `--update-snapshots` is a reviewed baseline operation, never a routine way to make a failure pass. Extend failure classification with: builder validation/conflict and conscious rebase; knowledge pending/processing/failed and terminal polling; MCP unhealthy versus unknown mutation outcome; sandbox unknown outcome without automatic retry; partial platform health; and cursor/filter recovery by clearing a malformed URL cursor. Link the scenario-order design, query-plan evidence, and final verification evidence using repository-relative paths. Do not add credentials, hosted URLs, fixture IDs, or raw external output.

- [ ] **Step 9: Record reproducible verification evidence**

Create `docs/superpowers/evidence/2026-07-22-management-ui-modernization-verification.md` with:

```md
# Management UI Modernization Verification — 2026-07-22

## Environment
- Record the exact output of `git rev-parse HEAD`.
- Record the exact output of `node --version && npm --version`.
- Browser projects: desktop-chromium, mobile-chromium
- Database: confirmed disposable local Supabase target

## Gates
| Gate | Command | Result | Notes |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS |  |
| Lint | `npm run lint` | PASS |  |
| Unit/component | `npm test` | PASS | Record Vitest's exact file/test totals. |
| Integration | `SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration` | PASS | Record Vitest's exact file/test totals. |
| Management E2E/a11y | `npm run test:e2e:management` | PASS | desktop + mobile |
| Visual | `npm run test:e2e:visual` | PASS | reviewed baselines |
| Citizen regression | Unit citizen suites, privacy/publication integrations, and `tests/e2e/gov-agent.spec.ts` from Step 4 | PASS |  |
| Build | `npm run build` | PASS |  |

## Design review
- Foundation and shell: Tasks 1–3; management pattern, shell, logout, responsive-nav, and focus tests.
- Workspace workflows: Tasks 4–11; dashboard, agent, builder, knowledge, MCP, sandbox, version, and audit focused/E2E tests.
- Platform workflows: Task 12; institution and partial-health focused/E2E tests.
- Scale and query behavior: Task 13; collection integration suite and query-plan evidence.
- Accessibility, mobile, and visual parity: Task 14; axe, keyboard, overflow, and screenshot suites in both projects.
- Citizen boundary: Task 15 Step 4; citizen unit, integration, and browser regressions.

## Approved schema evidence
- Scenario order: link `docs/superpowers/specs/2026-07-22-agent-scenario-ordering-design.md`, its recorded approval decision, and `20260722090000_agent_scenario_sort_order.sql`.
- Collection indexes: link the Task 13 query-plan conclusion; when an index was approved, also link its separate design and `20260722120000_management_collection_indexes.sql`.
```

Fill the recorded-output sentences and notes only from current command output. Do not mark a gate PASS without that evidence.

- [ ] **Step 10: Re-run checks affected by evidence-time fixes**

If Steps 1-7 required any code/test change, rerun the smallest affected focused suite plus `npm run typecheck`, `npm run lint`, the relevant desktop/mobile E2E route, and `npm run build`. Update the evidence document only from the final run.

- [ ] **Step 11: Commit the runbook and final verification evidence**

```bash
git add docs/operations/agent-management-local.md docs/superpowers/evidence/2026-07-22-management-ui-modernization-verification.md
git commit -m "docs: record management modernization verification"
```

- [ ] **Step 12: Inspect the final branch without mutating user work**

Run:

```bash
git status --short
git log --oneline --decorate -15
```

Expected: implementation/evidence commits are present; no modernization file is unstaged; pre-existing unrelated user changes such as `next-env.d.ts` remain exactly as found.
