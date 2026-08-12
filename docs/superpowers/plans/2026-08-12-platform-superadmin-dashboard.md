# Platform Superadmin Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `/platform` a cross-owner superadmin dashboard for institutions, Skills, MCP, and Knowledge while keeping `/workspace/[institutionSlug]` strictly institution-scoped.

**Architecture:** Preserve the existing trusted `ManagementActorContext` and owner-root authorization. Add one server-only owner-target resolver for Platform create requests, pass the resolved target through the existing Skill/MCP/Knowledge RPC pipelines, and keep workspace contexts derived only from active membership. Move the institution collection to `/platform/institutions`, add a server-side dashboard aggregate, and reuse existing owner-aware collection components.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Supabase RPC/Postgres migrations, shadcn/Base UI, Vitest, Playwright.

## Global Constraints

- `/platform` requires an enabled `platform_admin`; `/workspace/[institutionSlug]` requires an active `institution_admin` membership.
- Browser owner IDs, hidden fields, route slugs, and query filters are never authorization context.
- Platform resources use `{ owner_scope: "platform", institution_id: null }`; institution resources use `{ owner_scope: "institution", institution_id: <active institution> }`.
- Workspace collections never show Platform resources or owner selectors.
- Inactive institutions are unavailable for new Platform-owned-to-institution creates, duplication targets, and publication.
- Dashboard responses contain only safe counts/statuses/links; never credentials, endpoints, Knowledge content, URLs, prompts, or raw external errors.
- Follow `systems/platform/web/atlassian.design.md`: white canvas, `#101214` ink, `#dddee1` hairlines, `#1868db` action/link blue, 20px cards, pill buttons/chips, accessible text states.
- Run tests from `systems/platform/web` with the workspace scripts; use `apply_patch` for source edits.

## File Map

- Create `systems/platform/web/lib/resources/owner-target.ts` for validated Platform owner requests and active-institution resolution.
- Create `systems/platform/web/lib/platform/dashboard.ts` and `systems/platform/web/components/admin/platform-overview.tsx` for safe dashboard aggregation and rendering.
- Create `systems/platform/web/app/(management)/platform/institutions/page.tsx` by moving the current institution collection page behavior.
- Modify `systems/platform/web/app/(management)/platform/page.tsx`, `components/admin/admin-shell.tsx`, and breadcrumbs/tests for the new information architecture.
- Modify Skill, MCP, Knowledge create adapters and owner-selector UI; add a migration under `systems/platform/web/supabase/migrations/` for cross-owner Platform create context.
- Add focused unit/component/integration tests under `systems/platform/web/tests/unit`, `tests/components`, and `tests/integration`.

### Task 1: Add the owner-target resolver and regression tests

**Files:**
- Create: `systems/platform/web/lib/resources/owner-target.ts`
- Test: `systems/platform/web/tests/unit/owner-target.test.ts`

**Interfaces:**
- Produces `type PlatformOwnerRequest = { kind: "platform" } | { kind: "institution"; institutionId: string }`.
- Produces `resolvePlatformOwnerTarget(actor: VerifiedActor, request: unknown): Promise<ResourceScope>`.
- The function returns Platform scope for `{ kind: "platform" }`, reloads an institution for an institution request, rejects malformed/missing/inactive rows, and returns the canonical institution ID/slug.

- [ ] **Step 1: Write failing tests** for Platform scope, active institution scope, malformed IDs, missing institutions, and inactive institutions. Use a dependency-injected institution loader so tests exercise real validation without Supabase network calls.
- [ ] **Step 2: Run `npm test -- --run tests/unit/owner-target.test.ts`** from `systems/platform/web`; confirm failures name the missing resolver.
- [ ] **Step 3: Implement the resolver** with Zod input parsing, `authorizePlatform(actor)`, a `loadInstitution` dependency defaulting to the admin Supabase client, and stable errors `PLATFORM_OWNER_INVALID` / `PLATFORM_OWNER_INACTIVE`.
- [ ] **Step 4: Re-run the focused test and then `npm run typecheck`**; keep the resolver server-only and never accept a browser-provided slug.
- [ ] **Step 5: Commit** `feat: add trusted platform owner target resolution`.

### Task 2: Permit Platform-admin cross-owner create context in Postgres and adapters

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260812120000_platform_owner_create_context.sql`
- Modify: `systems/platform/web/lib/skills/repository.ts`, `systems/platform/web/lib/skills/service.ts`, `systems/platform/web/lib/mcp/service.ts`, `systems/platform/web/lib/knowledge/context.ts`
- Tests: `systems/platform/web/tests/unit/management-context.test.ts`, `tests/unit/mcp-service.test.ts`, `tests/unit/knowledge-context.test.ts`, `tests/integration/migration-contract.test.ts`

**Interfaces:**
- The migration replaces `private.resolve_management_owner(uuid,text,uuid,text)` so `p_portal = 'platform'` accepts either null context (Platform owner) or an active institution ID/slug when the actor is an enabled Platform admin. Workspace validation remains unchanged.
- Skill commit sends target institution context only when creating a new institution-owned Skill; existing edits continue loading ownership from the Skill row.
- MCP `saveConnection` accepts `targetScope?: ResourceScope` for create only and maps it to the RPC context; updates ignore it and authorize persisted ownership.
- Knowledge Platform create contexts may carry a target institution ID/slug while retaining `portal: "platform"`; read/detail contexts remain Platform-null.

- [ ] **Step 1: Add migration-contract tests first** asserting the migration contains the active-institution check, Platform-admin check, null Platform path, and unchanged workspace membership guard. Add unit tests for Skill/MCP/Knowledge context mapping.
- [ ] **Step 2: Run the focused tests** and confirm they fail against the old migration/adapter behavior.
- [ ] **Step 3: Write the migration** with `create or replace function`, preserving the function signature and grants. For a non-null Platform target, require `p_actor_id` to be an enabled `platform_admin`, require matching active institution ID/slug, then load/create the institution Knowledge space. Keep the null Platform branch exactly fail-closed.
- [ ] **Step 4: Update adapters** to pass the target institution ID/slug only for trusted Platform create operations. Use `scopeColumns`/`ResourceScope` rather than duplicating owner rules.
- [ ] **Step 5: Run focused unit tests, migration-contract tests, and `npm run typecheck`**; fix all type mismatches before proceeding.
- [ ] **Step 6: Commit** `feat: support platform admin owner-scoped creates`.

### Task 3: Move institution management and build the Platform dashboard

**Files:**
- Create: `systems/platform/web/app/(management)/platform/institutions/page.tsx`
- Create: `systems/platform/web/lib/platform/dashboard.ts`
- Create: `systems/platform/web/components/admin/platform-overview.tsx`
- Modify: `systems/platform/web/app/(management)/platform/page.tsx`, `systems/platform/web/app/(management)/platform/actions.ts`, `systems/platform/web/components/admin/admin-shell.tsx`, `systems/platform/web/components/admin/breadcrumbs.tsx`
- Tests: `systems/platform/web/tests/unit/platform-dashboard.test.ts`, `tests/components/platform-overview.test.tsx`, `tests/components/admin-shell.test.tsx`, `tests/e2e/management-accessibility.spec.ts`

**Interfaces:**
- `getPlatformDashboard(): Promise<PlatformDashboardView>` performs four safe count queries plus health/attention checks using `Promise.allSettled`; each panel returns `{ status: "ready" | "unavailable"; ... }`.
- `PlatformOverview` renders summary cards for Instansi, Skills, MCP, Knowledge and an attention list with safe links.

- [ ] **Step 1: Write failing dashboard model/component tests** for all cards, partial unavailable state, safe links, and no sensitive strings; add shell navigation expectations for Ringkasan, Instansi, Skills, Knowledge, MCP, Kesehatan.
- [ ] **Step 2: Run the focused tests** and confirm the old `/platform` page and shell fail the new expectations.
- [ ] **Step 3: Move the current institution query/form/collection JSX** into `/platform/institutions/page.tsx`; update create/status/logo action revalidation to include `/platform/institutions` while preserving detail routes.
- [ ] **Step 4: Implement `getPlatformDashboard`** with server-only admin queries: institution totals, Skills (`archived_at`/publication), MCP (`status`), Knowledge sources by active space/status, and `getPlatformHealth`/safe attention categories. Catch each query independently and return localized unavailable states.
- [ ] **Step 5: Implement `PlatformOverview`** with Atlassian tokens through existing management utility classes, four responsive cards, attention links, visible status text/icons, and no chart/secret payload.
- [ ] **Step 6: Replace `/platform/page.tsx` with the overview**, update shell links and breadcrumbs, and update internal links/tests from the old institution index to `/platform/institutions`.
- [ ] **Step 7: Run component/unit tests plus the management accessibility E2E subset**; commit `feat: add platform overview and institution index`.

### Task 4: Add Platform owner selection to Skills

**Files:**
- Create: `systems/platform/web/components/skill-studio/platform-owner-select.tsx`
- Modify: `systems/platform/web/lib/skills/types.ts`, `systems/platform/web/lib/skills/editor-state.ts`, `systems/platform/web/components/skill-studio/skill-studio.tsx`, `systems/platform/web/app/(management)/platform/skills/page.tsx`, `systems/platform/web/app/(management)/platform/skills/new/page.tsx`, `systems/platform/web/app/(management)/platform/skills/actions.ts`, `systems/platform/web/lib/skills/service.ts`
- Tests: `systems/platform/web/tests/unit/skill-scope-service.test.ts`, `tests/components/platform-skills-page.test.ts`, `tests/components/skill-studio.test.tsx`

**Interfaces:**
- New `SkillStudioState.ownerRequest?: PlatformOwnerRequest` is present only on Platform create state and is ignored for edit state.
- `SkillStudio` accepts optional `ownerOptions` and renders the selector only when `initialState.skillId === null`; its save callback sends the owner request as part of the state.
- `saveSkillStudioAction` validates the request with `resolvePlatformOwnerTarget`, constructs `{ management, targetScope, agentId }`, and never trusts a client slug.

- [ ] **Step 1: Write failing tests** for selector visibility only on Platform create, request serialization, active-owner resolution, and workspace/Platform edit omission.
- [ ] **Step 2: Run focused tests** and confirm the current state/component has no owner field.
- [ ] **Step 3: Add the optional state field and selector** using existing Field/Select primitives; default to Platform and label inactive institutions in option data but omit them from create choices.
- [ ] **Step 4: Load `getSkillOwnerFilterOptions` on the new Platform Skill page**, convert options to selector data, and pass them to `SkillStudio`/Creator wrapper where manual save is available.
- [ ] **Step 5: Update Platform save action and Skill service creation context** to preserve a trusted institution `targetScope`; keep existing edit/lifecycle authorization based on persisted target owner.
- [ ] **Step 6: Run focused tests and typecheck**; commit `feat: choose skill owner from platform studio`.

### Task 5: Add Platform owner selection to MCP

**Files:**
- Modify: `systems/platform/web/components/mcp/connection-form.tsx`, `systems/platform/web/app/(management)/platform/mcp/page.tsx`, `systems/platform/web/app/(management)/platform/mcp/actions.ts`, `systems/platform/web/lib/mcp/action-service.ts`, `systems/platform/web/lib/mcp/service.ts`
- Tests: `systems/platform/web/tests/components/mcp-connection-form.test.tsx`, `tests/unit/mcp-service.test.ts`

**Interfaces:**
- `ConnectionFormInput` gains `owner?: PlatformOwnerRequest`; the form renders owner selection only for new Platform connections.
- `saveConnectionAction` accepts and validates the owner request, resolves it with Task 1, and passes `targetScope` to `saveConnection`.
- Workspace forms/actions never receive or render owner data.

- [ ] **Step 1: Add failing component/service tests** for owner selector visibility, active institution payload, and rejection of inactive/malformed owner requests.
- [ ] **Step 2: Run focused tests** and verify the old form has no owner selector.
- [ ] **Step 3: Add the optional selector** and pass server-loaded active institution options from the Platform MCP page; keep update forms owner-free.
- [ ] **Step 4: Parse owner requests in the Platform action**, resolve the target, and pass it through `saveConnection` to `managementCreateContext` for create RPCs.
- [ ] **Step 5: Run focused tests, typecheck, and existing MCP tests**; commit `feat: choose mcp owner from platform`.

### Task 6: Add Platform owner selection to Knowledge and scraping creates

**Files:**
- Modify: `systems/platform/web/app/(management)/platform/knowledge/page.tsx`, `systems/platform/web/app/(management)/platform/knowledge/actions.ts`, `systems/platform/web/components/knowledge/add-source-surface.tsx`, `systems/platform/web/components/knowledge/add-source-form.tsx`, `systems/platform/web/app/(management)/platform/knowledge/web-scraping/page.tsx`, and the concrete create adapter files in `systems/platform/web/lib/web-scraping/` that currently construct `create_web_scrape_job` arguments
- Tests: `systems/platform/web/tests/components/add-source-form.test.tsx`, `tests/unit/knowledge-context.test.ts`, `tests/integration/web-scrape-control-plane.test.ts`

**Interfaces:**
- Platform add-source input carries `owner?: PlatformOwnerRequest`; workspace add-source input does not.
- Platform action builds `createPlatformKnowledgeContext(actor, targetScope)` after resolving the request; workspace action continues using the membership-derived context.
- Platform scrape creation carries the same trusted target through `create_web_scrape_job`; collection filters remain owner-aware.

- [ ] **Step 1: Write failing tests** for owner selector visibility in Platform add-source, workspace omission, target context mapping, and scrape create owner propagation.
- [ ] **Step 2: Run focused tests** and confirm current Platform creates always use the Platform space.
- [ ] **Step 3: Add the selector to the reusable add-source surface behind an optional `ownerOptions` prop**, preserving file/text validation and user input on errors.
- [ ] **Step 4: Update Platform actions and context creation** to resolve and pass the trusted target; leave review/edit/publication actions on the generic Platform context so persisted owner authorization still controls them.
- [ ] **Step 5: Update scrape create adapter/RPC context mapping**, add inactive-target rejection, and ensure collection/detail revalidation uses the actual space owner.
- [ ] **Step 6: Run focused Knowledge/scraping tests, typecheck, and lint**; commit `feat: choose knowledge owner from platform`.

### Task 7: Enforce inactive-owner UI states and workspace isolation regressions

**Files:**
- Modify: `systems/platform/web/components/agents/skill-collection.tsx`, `systems/platform/web/components/mcp/mcp-collection.tsx`, `systems/platform/web/components/knowledge/knowledge-item-collection.tsx`, `systems/platform/web/components/admin/resource-owner-label.tsx`
- Tests: `systems/platform/web/tests/components/skill-collection.test.tsx`, `tests/components/mcp-connection-table.test.tsx`, `tests/components/knowledge-items.test.tsx`, `tests/security/owner-scoped-management.test.ts`

**Interfaces:**
- Inactive owner labels remain visible to Platform admins. Publish/create controls for inactive targets are disabled where the component owns those controls; server actions remain authoritative.
- Workspace list/query regressions prove owner filter manipulation cannot widen scope.

- [ ] **Step 1: Add failing tests** for inactive labels, no Platform resource in workspace collections, and manipulated owner query/ID rejection.
- [ ] **Step 2: Run focused tests** and confirm the old UI/security gaps.
- [ ] **Step 3: Implement minimal disabled/label states** and preserve recovery actions (unpublish/archive/delete) for superadmin-owned inactive rows.
- [ ] **Step 4: Add/extend security tests** through the existing trusted management/query seams; do not weaken database/RPC guards.
- [ ] **Step 5: Run focused component/security suites**; commit `fix: harden inactive owner and workspace boundaries`.

### Task 8: Full verification and browser QA

**Files:**
- Modify only test fixtures/snapshots or documentation if verification exposes a concrete mismatch.
- Tests: affected unit/component/integration/E2E suites.

- [ ] **Step 1: Run `npm test --workspace @gemastik/platform-web`** and fix only failures caused by this feature.
- [ ] **Step 2: Run `npm run lint --workspace @gemastik/platform-web` and `npm run typecheck --workspace @gemastik/platform-web`**.
- [ ] **Step 3: Run the affected integration/security suites with the configured Supabase environment**; verify Platform A/B ownership and inactive institution cases.
- [ ] **Step 4: Run the management accessibility and owner-scoped E2E specs on desktop/mobile; inspect browser console and responsive card/sidebar layout.
- [ ] **Step 5: Run `npm run build --workspace @gemastik/platform-web` and repository layout checks.
- [ ] **Step 6: Review `git diff --check`, `git status`, and the acceptance criteria; commit any test-only fixes separately.
