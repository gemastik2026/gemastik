# Unified Skill Studio and Live Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Agent-level draft/publication with one immediately live Agent per workspace, make Skill the complete authoring/publication lifecycle unit, and make active workspace Knowledge and MCP tools automatically available to runtime without authoring mappings.

**Architecture:** Keep the database-enforced singleton Agent and give Agent and each Skill independent optimistic-lock counters. Introduce Skill lifecycle and immutable-revision RPCs first, cut the UI and runtime over to live reads, and only then remove Knowledge-mapping dependencies. The unified Skill editor owns an entirely local working package until Save; imports and AI proposals mutate that local package only after explicit user acceptance. Runtime assembles a fresh workspace capability snapshot on every turn from the live Agent, published non-archived Skills, ready Knowledge, and active healthy MCP tools.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, Supabase/PostgreSQL 17, `@supabase/supabase-js`, Zod 4, shadcn/Base UI, Vitest, Testing Library, Playwright, pgTAP through Supabase CLI, `yauzl`, and `yazl`.

## Global Constraints

- Work only in `systems/platform/web`, its Supabase schema, and the directly related operations/acceptance documents.
- Do not delete or rewrite unrelated user changes. Inspect `git status --short` before every commit and stage only the files named in the current task.
- Use Node 22 and npm 10 as required by the root `package.json`.
- Keep exactly one Agent row per institution. A missing or duplicate Agent is a recoverable invariant error, never an invitation to create or choose an Agent client-side.
- `lock_version` is concurrency control only. Agent saves increment only the Agent lock; Skill changes increment only the affected Skill lock.
- Agent configuration is live immediately. New runtime code must neither read nor write `agent_versions`; existing Agent history rows remain immutable and readable for audit/forensics.
- A Skill has exactly two publication values, `published` and `unpublished`. Archive is represented only by `archived_at`.
- Never mutate a package revision or its files in place. Creating or saving a Skill creates a new immutable revision and atomically updates the active pointers.
- A published Skill remains published when saved, and its new active revision is immediately visible to the next runtime turn.
- Hard delete is allowed from every lifecycle state, deletes relational history in one transaction, removes the Skill from runtime immediately, and reports pending Storage cleanup honestly.
- Audit insertion is part of the same database transaction as every lifecycle mutation. Audit failure rolls the mutation back. Pass audit metadata as an object, never as `JSON.stringify(...)`.
- Keep import preview, AI proposals, file edits, and validation local. Do not write database rows or Storage objects until Save.
- Treat `.skill` and `.md` as plain UTF-8 text that becomes `SKILL.md`. Treat only `.zip` as an archive.
- Reject ZIP traversal, absolute/drive paths, symlinks, non-regular entries, duplicate canonical paths, more than 500 files, more than 20 path segments, archives larger than 20 MiB, and expanded packages larger than 100 MiB.
- Keep `SKILL.md` mandatory and undeletable. A single-text import replaces only `SKILL.md`; a ZIP import replaces the whole working package.
- The MCP reference panel is read-only and non-blocking. It does not grant execution permission or expose credentials.
- Preserve MCP tenant checks, encrypted credentials, input-schema validation, mutation confirmation, idempotency, and fail-closed mutation classification. Do not automatically retry a mutation after an ambiguous result.
- Keep access/document policy attached to the MCP tool as security configuration, never as an Agent/Skill availability mapping. Missing access policy resolves to `staff_handoff` plus `deny`; missing document policy grants no document access.
- Runtime must resolve its live resource set for each turn: the singleton Agent, published non-archived Skills at active revisions, every active/ready Knowledge source at a valid active revision, and every active MCP tool on an active connection. Unhealthy tools are unavailable, not silently omitted as healthy.
- Use server components and server redirects for initial resolution. Use client components only for interaction. Fetch independent server data with `Promise.all`.
- Use the existing shadcn/Base UI primitives (`AlertDialog`, `Accordion`, `Sheet`, `Tabs`, `Field`, `Badge`, `Table`) and preserve keyboard, focus, mobile, and axe accessibility.
- Confirm the exact non-production Supabase project reference through the Supabase connector before any hosted migration or hosted test. Never print project references, database URLs, service keys, encryption keys, credentials, or generated auth links.
- Create the three migrations with `npx supabase migration new unified_skill_lifecycle`, `npx supabase migration new live_agent_runtime`, and `npx supabase migration new remove_agent_resource_mappings`. Use explicit `--local` or `--linked` flags. Never run a destructive command against production.
- New public objects are not automatically exposed through the Data API. Explicitly grant only `service_role` access needed by server code, revoke `PUBLIC`, `anon`, and `authenticated` access to privileged RPCs, keep RLS enabled, and use `security definer set search_path = ''` only with explicit tenant/admin checks.
- At each hosted rollout gate run Supabase security and performance advisors and resolve every new privilege, RLS, function, view, and index finding.
- Tests must prove local-edit preservation after validation, conflict, database, Storage, audit, and AI failures.

---

## File Structure

### New files

- `systems/platform/web/lib/skills/lifecycle.ts` — Skill publication/archive filters, view models, and transition guards.
- `systems/platform/web/lib/skills/import.ts` — plain-text and ZIP inspection, normalized preview, and save-time import resolution.
- `systems/platform/web/lib/skills/mcp-reference.ts` — tenant-scoped read-only MCP reference query and DTO.
- `systems/platform/web/lib/gov-agent/live-agent.ts` — per-turn live workspace runtime loader.
- `systems/platform/web/components/skill-studio/mcp-reference-panel.tsx` — responsive read-only connection/tool reference.
- `systems/platform/web/components/skill-studio/skill-change-diff.tsx` — per-operation AI diff with accept/reject controls.
- `systems/platform/web/components/agents/skill-collection.tsx` — search/filter table and lifecycle menus.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/error.tsx` — retryable singleton-resolution error boundary.
- `systems/platform/web/scripts/drain-skill-cleanup-jobs.ts` — idempotent Storage cleanup worker used after hard delete.
- `systems/platform/web/supabase/tests/unified_skill_lifecycle.test.sql` — pgTAP lifecycle, immutability, audit, and tenant tests.
- `systems/platform/web/supabase/tests/live_agent_runtime.test.sql` — pgTAP Agent/conversation live-cutover tests.
- `systems/platform/web/supabase/tests/remove_agent_resource_mappings.test.sql` — pgTAP dependency-removal tests.
- `systems/platform/web/tests/unit/skill-lifecycle.test.ts` — pure lifecycle/filter contracts.
- `systems/platform/web/tests/unit/skill-import.test.ts` — `.skill`, `.md`, and secure ZIP contracts.
- `systems/platform/web/tests/unit/skill-service-lifecycle.test.ts` — service transaction/error contracts.
- `systems/platform/web/tests/unit/skill-mcp-reference.test.ts` — tenant-scoped active MCP metadata query.
- `systems/platform/web/tests/unit/live-agent.test.ts` — live resource assembly contracts.
- `systems/platform/web/tests/unit/workspace-agent-routing.test.ts` — server redirect and invariant error contracts.
- `systems/platform/web/tests/components/skill-collection.test.tsx` — collection behavior and destructive-dialog tests.
- `systems/platform/web/tests/components/mcp-reference-panel.test.tsx` — desktop/mobile/failure panel behavior.
- `systems/platform/web/tests/contract/knowledge-worker.test.ts` — workspace-wide Knowledge worker contract.
- `systems/platform/web/tests/integration/unified-skill-lifecycle.test.ts` — hosted RPC, audit, RLS, and cleanup integration.
- `systems/platform/web/tests/integration/live-agent-runtime.test.ts` — hosted per-turn resource visibility integration.
- `systems/platform/web/tests/integration/ppid-live-lifecycle.test.ts` — PPID fixture behavior without Agent publication/mappings.

The three SQL migration files below are generated during Tasks 2, 9, and 12. Use the timestamps emitted by `supabase migration new`; do not hand-invent or rename their timestamp prefixes:

- `systems/platform/web/supabase/migrations/*_unified_skill_lifecycle.sql`
- `systems/platform/web/supabase/migrations/*_live_agent_runtime.sql`
- `systems/platform/web/supabase/migrations/*_remove_agent_resource_mappings.sql`

### Modified files

- `systems/platform/web/lib/skills/types.ts`
- `systems/platform/web/lib/skills/schema.ts`
- `systems/platform/web/lib/skills/archive.ts`
- `systems/platform/web/lib/skills/validator.ts`
- `systems/platform/web/lib/skills/exporter.ts`
- `systems/platform/web/lib/skills/proposal.ts`
- `systems/platform/web/lib/skills/generator.ts`
- `systems/platform/web/lib/skills/repository.ts`
- `systems/platform/web/lib/skills/service.ts`
- `systems/platform/web/lib/skills/editor-state.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/download/route.ts`
- `systems/platform/web/components/skill-studio/skill-studio.tsx`
- `systems/platform/web/components/skill-studio/file-tree.tsx`
- `systems/platform/web/components/skill-studio/ai-panel.tsx`
- `systems/platform/web/components/skill-studio/upload-surface.tsx`
- `systems/platform/web/lib/agents/types.ts`
- `systems/platform/web/lib/agents/schema.ts`
- `systems/platform/web/lib/agents/service.ts`
- `systems/platform/web/lib/agents/workspace-agent.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- `systems/platform/web/components/agents/agent-editor.tsx`
- `systems/platform/web/components/agents/identity-section.tsx`
- `systems/platform/web/components/agents/scenarios-section.tsx`
- `systems/platform/web/components/admin/admin-shell.tsx`
- `systems/platform/web/components/admin/breadcrumbs.tsx`
- `systems/platform/web/lib/workspace/overview.ts`
- `systems/platform/web/components/admin/workspace-overview.tsx`
- `systems/platform/web/lib/gov-agent/contracts.ts`
- `systems/platform/web/lib/gov-agent/service.ts`
- `systems/platform/web/lib/gov-agent/repository.ts`
- `systems/platform/web/lib/gov-agent/workflow.ts`
- `systems/platform/web/lib/gov-agent/tools.ts`
- `systems/platform/web/lib/lightrag/information.ts`
- `systems/platform/web/lib/mcp/policy.ts`
- `systems/platform/web/lib/mcp/service.ts`
- `systems/platform/web/lib/sandbox/types.ts`
- `systems/platform/web/lib/sandbox/orchestrator.ts`
- `systems/platform/web/lib/sandbox/production.ts`
- `systems/platform/web/lib/sandbox/view-model.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/sandbox/actions.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/sandbox/page.tsx`
- `systems/platform/web/components/sandbox/sandbox-console.tsx`
- `systems/platform/web/worker/knowledge-worker.ts`
- `systems/platform/web/scripts/cleanup-skill-packages.ts`
- `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- `systems/platform/web/lib/supabase/database.types.ts`
- `systems/platform/web/tests/components/agent-editor.test.tsx`
- `systems/platform/web/tests/components/skill-studio.test.tsx`
- `systems/platform/web/tests/components/skill-ai-panel.test.tsx`
- `systems/platform/web/tests/components/skill-upload.test.tsx`
- `systems/platform/web/tests/components/admin-shell.test.tsx`
- `systems/platform/web/tests/unit/agent-schema.test.ts`
- `systems/platform/web/tests/unit/skill-package-validator.test.ts`
- `systems/platform/web/tests/unit/skill-exporter.test.ts`
- `systems/platform/web/tests/unit/skill-proposal.test.ts`
- `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- `systems/platform/web/tests/unit/gov-agent-confirmed-form.test.ts`
- `systems/platform/web/tests/unit/gov-agent-route-handlers.test.ts`
- `systems/platform/web/tests/unit/gov-agent-workflow.test.ts`
- `systems/platform/web/tests/unit/gov-agent-tools.test.ts`
- `systems/platform/web/tests/unit/mcp-policy.test.ts`
- `systems/platform/web/tests/unit/mcp-service.test.ts`
- `systems/platform/web/tests/unit/sandbox-view-model.test.ts`
- `systems/platform/web/tests/unit/sandbox-production.test.ts`
- `systems/platform/web/tests/unit/workspace-summary.test.ts`
- `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- `systems/platform/web/tests/unit/optimistic-lock.test.ts`
- `systems/platform/web/tests/integration/migration-contract.test.ts`
- `systems/platform/web/tests/unit/schema-contract.test.ts`
- `systems/platform/web/tests/integration/management-collections.test.ts`
- `systems/platform/web/tests/integration/attachment-purge.test.ts`
- `systems/platform/web/tests/integration/attachment-review.test.ts`
- `systems/platform/web/tests/integration/attachment-schema.test.ts`
- `systems/platform/web/tests/integration/gov-agent-http.test.ts`
- `systems/platform/web/tests/integration/gov-agent-repository.test.ts`
- `systems/platform/web/tests/integration/gov-agent-resume.test.ts`
- `systems/platform/web/tests/integration/gov-agent-schema.test.ts`
- `systems/platform/web/tests/integration/helpers/supabase.ts`
- `systems/platform/web/tests/integration/sandbox-review-regressions.test.ts`
- `systems/platform/web/tests/integration/security-boundaries.test.ts`
- `systems/platform/web/tests/integration/skill-package-security.test.ts`
- `systems/platform/web/tests/integration/skill-package-revisions.test.ts`
- `systems/platform/web/tests/integration/workspace-agent-invariant.test.ts`
- `systems/platform/web/tests/e2e/agent-management.spec.ts`
- `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`
- `systems/platform/web/tests/e2e/gov-agent.spec.ts`
- `systems/platform/web/tests/e2e/management-accessibility.spec.ts`
- `systems/platform/web/tests/e2e/management-visual.spec.ts`
- `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts`
- `docs/operations/agent-skill-studio.md`
- `docs/operations/agent-management-local.md`

### Deleted active-workflow files

- `systems/platform/web/components/agents/knowledge-tools-section.tsx`
- `systems/platform/web/components/agents/skills-section.tsx`
- `systems/platform/web/components/agents/draft-item-actions.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/redirect-agent.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/versions/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/versions/actions.ts`
- `systems/platform/web/components/publication/publish-checklist.tsx`
- `systems/platform/web/components/publication/rollback-dialog.tsx`
- `systems/platform/web/components/publication/version-diff.tsx`
- `systems/platform/web/components/publication/version-table.tsx`
- `systems/platform/web/components/publication/version-workspace.tsx`
- `systems/platform/web/lib/publication/checks.ts`
- `systems/platform/web/lib/publication/diff.ts`
- `systems/platform/web/lib/publication/service.ts`
- `systems/platform/web/lib/publication/types.ts`
- `systems/platform/web/lib/publication/view-model.ts`
- `systems/platform/web/lib/agents/snapshot.ts`
- `systems/platform/web/lib/agents/version-schema.ts`
- `systems/platform/web/lib/gov-agent/published-agent.ts`
- `systems/platform/web/tests/components/publish-checklist.test.tsx`
- `systems/platform/web/tests/unit/agent-snapshot.test.ts`
- `systems/platform/web/tests/unit/agent-version-schema.test.ts`
- `systems/platform/web/tests/unit/publication-view-model.test.ts`
- `systems/platform/web/tests/unit/publish-checks.test.ts`
- `systems/platform/web/tests/unit/version-diff.test.ts`
- `systems/platform/web/tests/unit/gov-agent-published-agent.test.ts`
- `systems/platform/web/tests/integration/publication.test.ts`
- `systems/platform/web/tests/integration/ppid-publication-lifecycle.test.ts`

Delete these only after `rg` proves no active import remains. Do not drop the legacy Agent history tables or their existing rows.

---

### Task 1: Establish the live Agent and Skill lifecycle domain contracts

**Files:**

- Create: `systems/platform/web/lib/skills/lifecycle.ts`
- Create: `systems/platform/web/tests/unit/skill-lifecycle.test.ts`
- Modify: `systems/platform/web/lib/skills/types.ts`
- Modify: `systems/platform/web/lib/skills/schema.ts`
- Modify: `systems/platform/web/lib/agents/types.ts`
- Modify: `systems/platform/web/lib/agents/schema.ts`
- Modify: `systems/platform/web/tests/unit/agent-schema.test.ts`

- [ ] **Step 1: Write failing lifecycle tests**

Add tests that prove archive is orthogonal to publication, duplicate always starts unpublished, published-save remains published, and list filters have exactly three user-facing values:

```ts
import { describe, expect, it } from "vitest";
import {
  nextLifecycleState,
  skillMatchesFilter,
  type SkillLifecycleState,
} from "@/lib/skills/lifecycle";

const published: SkillLifecycleState = {
  publicationStatus: "published",
  archivedAt: null,
};

describe("Skill lifecycle", () => {
  it("archives atomically as unpublished", () => {
    expect(nextLifecycleState(published, "archive")).toEqual({
      publicationStatus: "unpublished",
      archivedAt: expect.any(String),
    });
  });

  it("restores as unpublished", () => {
    expect(
      nextLifecycleState(
        { publicationStatus: "unpublished", archivedAt: "2026-07-26T00:00:00.000Z" },
        "restore",
      ),
    ).toEqual({ publicationStatus: "unpublished", archivedAt: null });
  });

  it.each([
    ["published", true],
    ["unpublished", false],
    ["archived", false],
  ] as const)("matches %s independently", (filter, expected) => {
    expect(skillMatchesFilter(published, filter)).toBe(expected);
  });
});
```

- [ ] **Step 2: Run the focused tests and confirm the new contract fails**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-lifecycle.test.ts tests/unit/agent-schema.test.ts
```

Expected: FAIL because the lifecycle module does not exist and the Agent schema still requires Skill/Knowledge mapping fields.

- [ ] **Step 3: Replace draft-centric types with independent live contracts**

Use these exact public shapes:

```ts
export type SkillPublicationStatus = "published" | "unpublished";
export type SkillCollectionFilter =
  | "all"
  | "published"
  | "unpublished"
  | "archived";

export type SkillLifecycleState = {
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
};

export type AgentLiveConfig = {
  id: string;
  institutionId: string;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  lockVersion: number;
  scenarios: AgentScenarioDraft[];
};

export type SkillSummary = {
  id: string;
  agentId: string;
  name: string;
  description: string;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  activePackageRevisionId: string;
  lockVersion: number;
  updatedAt: string;
};
```

Remove `skills`, `agentKnowledge`, `knowledge`, `tools`, `status`, and publication-version fields from the Agent save schema. Keep Skill fields inside the Skill package/service domain, not in `AgentLiveConfig`.

Implement lifecycle transitions as an exhaustive switch. Reject `publish` on archived Skills and `restore` on non-archived Skills with a typed `SkillLifecycleTransitionError`.

- [ ] **Step 4: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-lifecycle.test.ts tests/unit/agent-schema.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit the domain contract**

```bash
git add systems/platform/web/lib/skills/lifecycle.ts systems/platform/web/lib/skills/types.ts systems/platform/web/lib/skills/schema.ts systems/platform/web/lib/agents/types.ts systems/platform/web/lib/agents/schema.ts systems/platform/web/tests/unit/skill-lifecycle.test.ts systems/platform/web/tests/unit/agent-schema.test.ts
git commit -m "refactor(platform): define live agent and skill lifecycle contracts"
```

---

### Task 2: Add the atomic Skill lifecycle schema and RPC boundary

**Files:**

- Create through the CLI: `systems/platform/web/supabase/migrations/*_unified_skill_lifecycle.sql`
- Create: `systems/platform/web/supabase/tests/unified_skill_lifecycle.test.sql`
- Modify: `systems/platform/web/tests/integration/migration-contract.test.ts`
- Modify: `systems/platform/web/tests/unit/schema-contract.test.ts`

- [ ] **Step 1: Confirm the local CLI target and generate the migration**

From `systems/platform/web`, run:

```bash
npx supabase --version
npx supabase migration list --local
npx supabase migration new unified_skill_lifecycle
```

Expected: CLI `2.109.1`; the migration list explicitly targets the local stack or reports that it is stopped without exposing credentials; the migration command creates one timestamped file. Do not use `--linked` in this step.

- [ ] **Step 2: Write failing pgTAP and static migration contracts**

The tests must assert:

- `skills.publication_status` accepts only `published|unpublished`;
- existing `skills.package_id` and `skills.package_revision_id` remain the active pointers, while `skills.archived_at` and `skills.lock_version` are added;
- old `is_active=true` rows backfill to published, `false` rows to unpublished, and all backfilled `archived_at` values are null;
- `(agent_id, publication_status, archived_at)` has a runtime/list index;
- package revisions and file rows reject `UPDATE`;
- two saves with the same package checksum still create two immutable revisions;
- both active pointers are tenant/package consistent and reject dangling or cross-package IDs at commit;
- service-role-only RPCs enforce actor membership and institution ownership;
- create, save, publish, unpublish, archive, restore, duplicate-record creation, and hard delete each produce object-valued audit metadata;
- audit failure rolls back the domain mutation;
- a stale Skill lock fails without changing the active revision;
- hard delete cascades package rows and creates a cleanup job containing tenant-resolved object keys;
- direct privileged execution by `PUBLIC`, `anon`, or `authenticated` is denied.

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/integration/migration-contract.test.ts
```

Expected: FAIL because the migration and functions are not implemented.

- [ ] **Step 3: Implement the expand migration**

Define:

```sql
create type public.skill_publication_status as enum ('published', 'unpublished');

alter table public.skills
  add column publication_status public.skill_publication_status,
  add column archived_at timestamptz,
  add column lock_version integer not null default 1 check (lock_version > 0);

update public.skills
set publication_status =
  case when is_active then 'published' else 'unpublished' end;

alter table public.skills
  alter column publication_status set not null;

create index skills_institution_lifecycle_idx
  on public.skills (institution_id, publication_status, archived_at)
  include (agent_id, package_revision_id);

create index skills_agent_runtime_idx
  on public.skills (agent_id, publication_status)
  include (package_revision_id)
  where archived_at is null;
```

Treat the existing `skills.package_id` and `skills.package_revision_id` columns as the active package/revision pointers; do not create duplicate pointer columns. Add immutable `BEFORE UPDATE` triggers to `skill_package_revisions` and `skill_package_files`. The trigger must permit row deletion through an explicit hard-delete RPC but never permit an update.

Normalize the existing package schema before creating the RPCs:

1. drop the unique constraint on `(package_id, root_checksum)` so every explicit Save can create a revision even when bytes are unchanged;
2. replace the revision `source` check with `manual|ai|import|duplicate|evaluation|migration`;
3. add `unique (id, package_id, institution_id)` to `skill_package_revisions`;
4. recreate `skill_packages(skill_id, institution_id) -> skills(id, institution_id)` as `on delete cascade deferrable initially deferred`;
5. add a `skills(package_id, institution_id) -> skill_packages(id, institution_id)` pointer constraint as `on delete no action deferrable initially deferred`;
6. add a `skills(package_revision_id, package_id, institution_id) -> skill_package_revisions(id, package_id, institution_id)` pointer constraint as `on delete no action deferrable initially deferred`.

For creation, `commit_skill_revision` pre-generates the Skill, package, and revision UUIDs, inserts the non-null Skill pointers, then inserts the package and revision in the same deferred-constraint transaction. For edit, it locks and reuses the existing package and inserts only a new revision/files. This resolves the current non-null creation failure without weakening pointer integrity.

Create these exact RPC boundaries:

| RPC | Required inputs | Atomic result |
|---|---|---|
| `commit_skill_revision` | actor, institution, agent, nullable skill, expected Skill lock, normalized name/description, revision source, root checksum, JSON file manifest | Creates Skill if absent as unpublished, validates Agent ownership, inserts immutable revision/files, switches active pointers, preserves publication on edit, increments Skill lock, writes audit |
| `save_live_agent_config` | actor, institution, agent, expected Agent lock, live identity/instructions/fallback/scenarios | Updates live Agent configuration and replaces scenarios, increments Agent lock, writes audit, never writes Skills/mappings/history |
| `set_skill_publication` | actor, institution, skill, expected lock, target status | Rejects archived publish, changes status, increments lock, writes publish/unpublish audit |
| `archive_skill` | actor, institution, skill, expected lock | Sets status unpublished and `archived_at=clock_timestamp()`, increments lock, writes audit |
| `restore_skill` | actor, institution, skill, expected lock | Clears `archived_at`, leaves unpublished, increments lock, writes audit |
| `hard_delete_skill` | actor, institution, skill, expected lock | Locks row, writes minimum-content audit, inserts cleanup job with distinct tenant-owned keys, deletes Skill and package history, returns cleanup job ID and object keys |

Use `jsonb_build_object` for metadata. For a save, use:

```sql
jsonb_build_object(
  'skill_id', target_skill_id,
  'revision_id', created_revision_id,
  'publication_status', target_publication_status,
  'root_checksum', revision_root_checksum,
  'file_count', jsonb_array_length(file_manifest)
)
```

Normalize revision sources to `manual|ai|import|duplicate|evaluation|migration`. Emit these exact audit event names:

- `skill.created` for a first manual/AI package commit;
- `skill.saved` for an existing Skill revision;
- `skill.imported` when a committed revision includes an accepted import;
- `skill.duplicated`, with only source and new Skill identifiers;
- `skill.published` and `skill.unpublished`;
- `skill.archived` and `skill.restored`;
- `skill.hard_deleted`;
- `agent.saved` for live Agent configuration.

When an import creates a new Skill, write both `skill.created` and `skill.imported` in the same transaction. Any one audit insertion failure rolls back the entire mutation.

Hard-delete audit metadata must contain identifiers, prior status, revision count, and cleanup job ID; it must not contain file bodies, prompts, credentials, or package content.

Each function must:

1. resolve the actor's admin membership for `institution_id`;
2. lock the target Agent/Skill with `FOR UPDATE`;
3. validate tenant ownership and expected lock;
4. perform the domain mutation;
5. insert the audit row before returning;
6. fail the whole transaction on any audit error.

Add explicit service-role grants for tables used by server code, revoke broad grants from privileged RPCs, and grant execute only to `service_role`.

- [ ] **Step 4: Prove the migration locally**

Run:

```bash
npx supabase db reset --local
npx supabase test db --local
npx supabase db lint --local --level warning
npx supabase migration list --local
```

Expected: reset succeeds, pgTAP reports all tests passing, lint has no new errors, and the generated lifecycle migration is applied exactly once.

- [ ] **Step 5: Re-run the static migration contract**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/integration/migration-contract.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit the expand migration**

```bash
git add systems/platform/web/supabase/migrations/*_unified_skill_lifecycle.sql systems/platform/web/supabase/tests/unified_skill_lifecycle.test.sql systems/platform/web/tests/integration/migration-contract.test.ts
git commit -m "feat(platform): add atomic skill lifecycle schema"
```

---

### Task 3: Move Skill CRUD, lifecycle, audit, and cleanup behind the service

**Files:**

- Create: `systems/platform/web/tests/unit/skill-service-lifecycle.test.ts`
- Create: `systems/platform/web/tests/integration/unified-skill-lifecycle.test.ts`
- Create: `systems/platform/web/scripts/drain-skill-cleanup-jobs.ts`
- Modify: `systems/platform/web/lib/skills/repository.ts`
- Modify: `systems/platform/web/lib/skills/service.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- Modify: `systems/platform/web/scripts/cleanup-skill-packages.ts`
- Modify: `systems/platform/web/tests/integration/skill-package-revisions.test.ts`
- Modify: `systems/platform/web/tests/integration/skill-package-security.test.ts`

- [ ] **Step 1: Write failing service tests**

Cover:

- creation returns unpublished;
- a published save remains published and points to the new revision;
- duplicate loads the source package, rewrites frontmatter to a unique normalized name, and creates an unpublished Skill;
- publish/unpublish/archive/restore pass expected Skill lock, never Agent lock;
- hard delete calls the RPC first, then Storage removal;
- Storage cleanup failure returns `status: "unknown"` with the cleanup job ID and the Indonesian message `Skill telah dihapus dari runtime; pembersihan objek masih antre.`;
- database, audit, and Storage upload failures preserve the submitted working-package result;
- repository audit metadata is an object.

Use repository and Storage fakes; assert call order rather than mocking Supabase internals.

- [ ] **Step 2: Run the tests and confirm failure**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-service-lifecycle.test.ts
```

Expected: FAIL because current save/lifecycle code uses the Agent lock, hard delete directly deletes a row, and audit metadata is stringified.

- [ ] **Step 3: Implement the repository contract**

Expose methods with these signatures:

```ts
type SkillMutationContext = {
  actorId: string;
  institutionId: string;
  agentId: string;
};

type SkillMutationReceipt = {
  skillId: string;
  activePackageRevisionId: string;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  lockVersion: number;
};

type HardDeleteReceipt = {
  skillId: string;
  cleanupJobId: string;
  objectKeys: string[];
};
```

Delete `JSON.stringify(input.metadata)` from all audit calls, including failure and evaluation-promotion paths. Sanitize metadata as a plain JSON object before insertion.

Stop creating `skill_package_uploads` and `skill_package_upload_files`. The repository accepts the server-resolved file manifest, uploads only new object bytes, and sends the manifest directly to `commit_skill_revision`; unchanged stored files reuse validated tenant-owned keys. Change `cleanup-skill-packages.ts` to drain cleanup jobs only so it remains valid after the obsolete upload tables are removed in Task 12.

- [ ] **Step 4: Implement service transitions and honest cleanup**

Keep Storage writes before `commit_skill_revision`, track every newly uploaded key, and remove those new keys if the RPC fails. Never delete reused keys from an older revision.

Hard-delete ordering is:

1. call `hard_delete_skill`;
2. revalidate Agent and Skill collection routes immediately;
3. call Storage `remove` for the returned tenant-owned keys;
4. mark the cleanup job complete when every key is removed or already absent;
5. leave the job retryable and return `unknown` if Storage cannot confirm cleanup.

`drain-skill-cleanup-jobs.ts` must lease jobs, delete only stored keys from that job, treat absent objects as success, cap retries with sanitized errors, and never reconstruct keys from user input.

- [ ] **Step 5: Run unit tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-service-lifecycle.test.ts tests/unit/audit-sanitize.test.ts tests/unit/skill-cleanup.test.ts
```

Expected: PASS.

- [ ] **Step 6: Register the hosted integration gate**

Confirm the exact development project through the Supabase connector, then from `systems/platform/web` run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/unified-skill-lifecycle.test.ts tests/integration/skill-package-revisions.test.ts tests/integration/skill-package-security.test.ts
```

Do not execute this line before the expand migration is applied in Task 13. At that gate, expected: PASS for CRUD, stale locks, tenant isolation, audit rollback, published-save activation, and hard-delete cleanup. Never substitute a guessed project or production.

- [ ] **Step 7: Commit the service boundary**

```bash
git add systems/platform/web/lib/skills/repository.ts systems/platform/web/lib/skills/service.ts systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/\[agentId\]/skills/actions.ts systems/platform/web/scripts/cleanup-skill-packages.ts systems/platform/web/scripts/drain-skill-cleanup-jobs.ts systems/platform/web/tests/unit/skill-service-lifecycle.test.ts systems/platform/web/tests/integration/unified-skill-lifecycle.test.ts systems/platform/web/tests/integration/skill-package-revisions.test.ts systems/platform/web/tests/integration/skill-package-security.test.ts
git commit -m "feat(platform): implement skill lifecycle services"
```

---

### Task 4: Implement the local-only import, validation, and export contract

**Files:**

- Create: `systems/platform/web/lib/skills/import.ts`
- Create: `systems/platform/web/tests/unit/skill-import.test.ts`
- Modify: `systems/platform/web/lib/skills/types.ts`
- Modify: `systems/platform/web/lib/skills/schema.ts`
- Modify: `systems/platform/web/lib/skills/archive.ts`
- Modify: `systems/platform/web/lib/skills/validator.ts`
- Modify: `systems/platform/web/lib/skills/exporter.ts`
- Modify: `systems/platform/web/tests/unit/skill-package-validator.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-exporter.test.ts`

- [ ] **Step 1: Write the import/export matrix as failing tests**

The matrix must include:

| Input | Expected preview | Apply behavior |
|---|---|---|
| `guide.skill` plain UTF-8 | one normalized `SKILL.md` | replace only `SKILL.md` |
| `guide.md` plain UTF-8 | one normalized `SKILL.md` | replace only `SKILL.md` |
| `guide.zip` with root `SKILL.md` | full valid package | replace whole package |
| `guide.zip` with one wrapper directory | wrapper stripped once | replace whole package |
| `.skill` containing ZIP bytes | invalid UTF-8/text error | no local mutation |
| ZIP with two `SKILL.md` after normalization | validation error | no local mutation |
| ZIP traversal, absolute, drive, symlink, directory masquerading as file | security error | no local mutation |
| `.skill` export | `SKILL.md` bytes only | filename `<normalized-name>.skill` |
| `.zip` export | all package files | filename `<normalized-name>.zip` |

- [ ] **Step 2: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-import.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-exporter.test.ts
```

Expected: FAIL because `.skill` is currently treated as ZIP and export always returns ZIP.

- [ ] **Step 3: Implement explicit working-file origins**

Use:

```ts
export type SkillFileOrigin =
  | { kind: "stored"; fileId: string; checksum: string }
  | { kind: "inline" }
  | {
      kind: "import";
      importId: string;
      sourcePath: string;
      checksum: string;
    };

export type SkillWorkingFile = SkillPackageFile & {
  origin: SkillFileOrigin;
};

export type SkillImportPreview = {
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  validation: SkillPackageValidation;
  rootChecksum: string;
};
```

An edit to a text file changes its origin to `{ kind: "inline" }`. Existing unchanged binary files retain `stored`; ZIP files retain `import` until Save resolves them from the original uploaded `File`.

- [ ] **Step 4: Implement inspection and save-time resolution**

`inspectSkillImport(file)` must branch strictly on the lowercase filename extension:

- `.skill|.md`: decode with fatal UTF-8, normalize line endings to LF, validate size, and emit `kind: "entrypoint"`;
- `.zip`: parse with `yauzl`, normalize at most one shared wrapper, validate all security/limit rules, and emit `kind: "package"`;
- everything else: return a typed unsupported-format error.

At Save, submit `FormData` containing a JSON manifest and the original source file under `import:<importId>`. Server resolution must:

- verify every `stored` file belongs to the current tenant and active Skill revision;
- re-inspect each `import` source, find `sourcePath`, and verify its checksum and size;
- encode `inline` text as UTF-8;
- validate the fully resolved package before any Storage write.

This keeps the client payload bounded by the original 20 MiB archive plus text edits rather than the 100 MiB expanded package.

- [ ] **Step 5: Implement both export formats**

Expose:

```ts
export type SkillExportFormat = "skill" | "zip";

export function exportSkillPackage(
  name: string,
  files: SkillPackageFileContent[],
  format: SkillExportFormat,
): Promise<{ filename: string; contentType: string; bytes: Uint8Array }>;
```

For `skill`, return the exact normalized `SKILL.md` bytes with `text/markdown; charset=utf-8`. For `zip`, retain paths and binary bytes and use `application/zip`.

- [ ] **Step 6: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-import.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-exporter.test.ts
```

Expected: PASS.

- [ ] **Step 7: Commit the package contract**

```bash
git add systems/platform/web/lib/skills/import.ts systems/platform/web/lib/skills/types.ts systems/platform/web/lib/skills/schema.ts systems/platform/web/lib/skills/archive.ts systems/platform/web/lib/skills/validator.ts systems/platform/web/lib/skills/exporter.ts systems/platform/web/tests/unit/skill-import.test.ts systems/platform/web/tests/unit/skill-package-validator.test.ts systems/platform/web/tests/unit/skill-exporter.test.ts
git commit -m "feat(platform): define secure skill import and export"
```

---

### Task 5: Unify create, edit, AI co-authoring, import, validation, and Save

**Files:**

- Create: `systems/platform/web/components/skill-studio/skill-change-diff.tsx`
- Modify: `systems/platform/web/lib/skills/editor-state.ts`
- Modify: `systems/platform/web/lib/skills/proposal.ts`
- Modify: `systems/platform/web/lib/skills/generator.ts`
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`
- Modify: `systems/platform/web/components/skill-studio/file-tree.tsx`
- Modify: `systems/platform/web/components/skill-studio/ai-panel.tsx`
- Modify: `systems/platform/web/components/skill-studio/upload-surface.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/download/route.ts`
- Modify: `systems/platform/web/tests/components/skill-studio.test.tsx`
- Modify: `systems/platform/web/tests/components/skill-ai-panel.test.tsx`
- Modify: `systems/platform/web/tests/components/skill-upload.test.tsx`
- Modify: `systems/platform/web/tests/unit/skill-proposal.test.ts`

- [ ] **Step 1: Write failing reducer and component tests**

Prove:

- new and existing Skills render the same editor controls;
- AI is always present and there is no `mode=manual|ai` behavior;
- AI sees only allowed text files and cannot propose deleting `SKILL.md`;
- each proposed create/update/delete has a before/after diff and independent Accept/Reject;
- the working tree changes only on Accept;
- entrypoint import preserves companions;
- ZIP import replaces the whole tree only after preview confirmation;
- stale validation is cleared whenever content changes;
- validation, conflict, DB, Storage, audit, and AI failures leave the working tree dirty and intact;
- Save builds `FormData` with manifest plus original import files;
- successful Save replaces local origins with returned stored origins and updates the Skill lock;
- AI failure leaves manual edit/import/validate/Save enabled.

- [ ] **Step 2: Run focused tests and confirm failure**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/skill-studio.test.tsx tests/components/skill-ai-panel.test.tsx tests/components/skill-upload.test.tsx tests/unit/skill-proposal.test.ts
```

Expected: FAIL because edit does not expose AI, imports replace all files, and proposals are not individually applied.

- [ ] **Step 3: Replace creation modes with one reducer**

The reducer state must contain:

```ts
type SkillStudioState = {
  skillId: string | null;
  lockVersion: number | null;
  publicationStatus: SkillPublicationStatus;
  archivedAt: string | null;
  files: SkillWorkingFile[];
  selectedPath: string;
  validation: SkillPackageValidation | null;
  pendingProposal: SkillProposal | null;
  acceptedOperationIds: string[];
  rejectedOperationIds: string[];
  dirty: boolean;
};
```

Keep original imported `File` objects in `useRef(new Map<string, File>())`; do not put them in serializable reducer state. Remove `SkillCreationSource` and query-string mode parsing.

- [ ] **Step 4: Implement safe proposal diffs**

Normalize proposal operations to:

```ts
type SkillProposalOperation = {
  id: string;
  kind: "create" | "update" | "delete";
  path: string;
  before: string | null;
  after: string | null;
};
```

Reject proposal generation when a path is forbidden, binary, outside the allowed file set, or attempts to delete `SKILL.md`. Render each operation in `skill-change-diff.tsx` with its own Accept and Reject button. Applying one operation must re-check the current `before` text so a stale proposal cannot overwrite a later manual edit.

- [ ] **Step 5: Wire non-blocking transitions and avoid request waterfalls**

Load initial Skill package and MCP reference independently with `Promise.all` in the server page. Use `useTransition` for validate, Save, and AI requests. Import the editor and shadcn components directly; do not introduce barrel imports. Preserve unsaved state when the action result is `validation`, `conflict`, `unavailable`, or `unknown`.

On conflict, show Reload Server Version and Reapply Local Changes. Reload creates a new server baseline; reapply computes local text operations against the old baseline and asks for confirmation before applying them.

- [ ] **Step 6: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/skill-studio.test.tsx tests/components/skill-ai-panel.test.tsx tests/components/skill-upload.test.tsx tests/unit/skill-proposal.test.ts
```

Expected: PASS.

- [ ] **Step 7: Commit the unified editor**

```bash
git add systems/platform/web/lib/skills/editor-state.ts systems/platform/web/lib/skills/proposal.ts systems/platform/web/lib/skills/generator.ts systems/platform/web/components/skill-studio/skill-studio.tsx systems/platform/web/components/skill-studio/file-tree.tsx systems/platform/web/components/skill-studio/ai-panel.tsx systems/platform/web/components/skill-studio/upload-surface.tsx systems/platform/web/components/skill-studio/skill-change-diff.tsx systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/\[agentId\]/skills/new/page.tsx systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/\[agentId\]/skills/\[skillId\]/page.tsx systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/\[agentId\]/skills/\[skillId\]/download/route.ts systems/platform/web/tests/components/skill-studio.test.tsx systems/platform/web/tests/components/skill-ai-panel.test.tsx systems/platform/web/tests/components/skill-upload.test.tsx systems/platform/web/tests/unit/skill-proposal.test.ts
git commit -m "feat(platform): unify the skill studio editor"
```

---

### Task 6: Add the read-only responsive MCP reference

**Files:**

- Create: `systems/platform/web/lib/skills/mcp-reference.ts`
- Create: `systems/platform/web/components/skill-studio/mcp-reference-panel.tsx`
- Create: `systems/platform/web/tests/components/mcp-reference-panel.test.tsx`
- Create: `systems/platform/web/tests/unit/skill-mcp-reference.test.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`

- [ ] **Step 1: Write failing query and component tests**

Test that the panel:

- shows connection name and `healthy|unhealthy|unknown`;
- shows only active tools with name, description, and formatted input schema;
- has no checkbox, mapping control, credential, or Test Call action;
- renders as a collapsible `Accordion` at desktop width;
- opens in a `Sheet` drawer at mobile width;
- shows retry after load failure;
- never disables manual editing, validation, import, AI, or Save.

- [ ] **Step 2: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/mcp-reference-panel.test.tsx tests/unit/skill-mcp-reference.test.ts
```

Expected: FAIL because the query and panel do not exist.

- [ ] **Step 3: Implement the tenant-scoped DTO and query**

Use:

```ts
export type McpReferenceConnection = {
  id: string;
  name: string;
  health: "healthy" | "unhealthy" | "unknown";
  tools: Array<{
    id: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
};
```

Resolve membership before querying. Select only active connections/tools, never credential columns. Derive `health` from existing health timestamps/status with an explicit `unknown` fallback.

- [ ] **Step 4: Implement responsive presentation**

Use existing shadcn `Accordion` and `Sheet`, a shared body renderer, and one retry Server Action. Keep the server-provided initial result so hydration has useful content. Do not duplicate the tool tree for both viewport variants; render one body through the appropriate container.

- [ ] **Step 5: Run tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/mcp-reference-panel.test.tsx tests/components/skill-studio.test.tsx tests/unit/skill-mcp-reference.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit the reference panel**

```bash
git add systems/platform/web/lib/skills/mcp-reference.ts systems/platform/web/components/skill-studio/mcp-reference-panel.tsx systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/\[agentId\]/skills/actions.ts systems/platform/web/components/skill-studio/skill-studio.tsx systems/platform/web/tests/components/mcp-reference-panel.test.tsx systems/platform/web/tests/unit/skill-mcp-reference.test.ts
git commit -m "feat(platform): add read-only mcp skill reference"
```

---

### Task 7: Build the complete Skill collection and lifecycle UI

**Files:**

- Create: `systems/platform/web/components/agents/skill-collection.tsx`
- Create: `systems/platform/web/tests/components/skill-collection.test.tsx`
- Delete: `systems/platform/web/components/agents/skills-section.tsx`
- Delete: `systems/platform/web/components/agents/draft-item-actions.tsx`
- Modify: `systems/platform/web/lib/agents/service.ts`
- Modify: `systems/platform/web/components/agents/agent-editor.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- Modify: `systems/platform/web/tests/components/agent-editor.test.tsx`
- Modify: `systems/platform/web/tests/integration/management-collections.test.ts`

- [ ] **Step 1: Write failing collection tests**

Cover search, `all|published|unpublished|archived` filters, create/open, publish/unpublish, duplicate, archive/restore, and hard delete. Assert:

- archived rows do not appear in published/unpublished filters;
- hard delete is available for published rows without a forced unpublish;
- the dialog contains `Tindakan ini permanen`, `Histori paket Skill akan dihapus`, and for published Skills `Perubahan runtime berlaku langsung`;
- lifecycle conflicts preserve the open dialog and offer refresh;
- cleanup-pending hard delete removes the row but shows the pending-cleanup message;
- all controls have accessible names and keyboard focus returns to the trigger.

- [ ] **Step 2: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/skill-collection.test.tsx tests/components/agent-editor.test.tsx
```

Expected: FAIL because Skills are currently edited as an Agent form array.

- [ ] **Step 3: Separate collection reads from Agent configuration**

`getAgentEditorData` must return:

```ts
type AgentEditorData = {
  agent: AgentLiveConfig;
  skills: SkillSummary[];
};
```

Fetch the Agent and Skill collection independently in parallel after membership resolution. Do not fetch Knowledge sources, MCP mappings, package files, or Agent versions for the Agent page.

- [ ] **Step 4: Implement lifecycle actions and revalidation**

Each action validates IDs and expected Skill lock, calls the Skill service, and revalidates:

- `/workspace/${slug}/agent/${agentId}`;
- the edited Skill route when applicable;
- the public Gov-Agent cache tag for the institution if one remains after Task 10.

Return the repository's structured `ManagementActionResult`; do not collapse `unknown` cleanup into success.

- [ ] **Step 5: Implement the collection using shadcn primitives**

Use `Input`, `Tabs`, `Badge`, `Table`, dropdown menu, and `AlertDialog`. Keep search/filter derivation in `useMemo`, use stable Skill IDs as keys, and use `useTransition` per mutation. The **Buat Skill** link always points to `/skills/new` without a mode query.

- [ ] **Step 6: Run unit and hosted collection tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/skill-collection.test.tsx tests/components/agent-editor.test.tsx
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration -- tests/integration/management-collections.test.ts
```

Expected: component tests PASS. Defer the hosted line until Task 13 has applied the expand migrations to the confirmed development project.

- [ ] **Step 7: Commit the collection**

```bash
git add -A systems/platform/web/components/agents systems/platform/web/lib/agents/service.ts systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/actions.ts systems/platform/web/tests/components/skill-collection.test.tsx systems/platform/web/tests/components/agent-editor.test.tsx systems/platform/web/tests/integration/management-collections.test.ts
git commit -m "feat(platform): add complete skill collection lifecycle"
```

---

### Task 8: Make Agent configuration live and limit the page to three sections

**Files:**

- Delete: `systems/platform/web/components/agents/knowledge-tools-section.tsx`
- Modify: `systems/platform/web/lib/agents/service.ts`
- Modify: `systems/platform/web/lib/agents/workspace-agent.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- Modify: `systems/platform/web/components/agents/agent-editor.tsx`
- Modify: `systems/platform/web/components/agents/identity-section.tsx`
- Modify: `systems/platform/web/components/agents/scenarios-section.tsx`
- Modify: `systems/platform/web/tests/components/agent-editor.test.tsx`
- Modify: `systems/platform/web/tests/unit/optimistic-lock.test.ts`
- Modify: `systems/platform/web/tests/integration/save-agent-draft.test.ts`
- Modify: `systems/platform/web/tests/integration/workspace-agent-invariant.test.ts`
- Modify: `systems/platform/web/tests/integration/sandbox-review-regressions.test.ts`

- [ ] **Step 1: Write failing live-save tests**

Assert:

- the page has exactly **Identitas**, **Skills**, and **Skenario** sections;
- neither `Knowledge dan tools` nor Agent draft/publication language exists;
- Save sends only name, description, instructions, fallback, scenarios, and expected Agent lock;
- Save increments the Agent lock and applies immediately;
- Skill lifecycle changes do not change Agent lock;
- Agent save does not write Skills, Knowledge mappings, MCP mappings, or Agent versions;
- a stale Agent lock returns conflict and keeps local fields/scenarios.

- [ ] **Step 2: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/agent-editor.test.tsx
```

Expected: FAIL because the editor has four sections. The hosted RPC assertions are executed with the integration configuration in Step 5.

- [ ] **Step 3: Narrow the Agent save transaction**

Replace the active `save_agent_draft` call with the `save_live_agent_config` RPC added in Task 2. Its input contains only:

```ts
{
  actorId,
  institutionId,
  agentId,
  expectedLockVersion,
  name,
  description,
  instructions,
  fallbackMessage,
  scenarios,
}
```

The function locks the singleton Agent, validates the lock, updates configuration, replaces scenarios in deterministic sort order, increments `agents.lock_version`, and inserts one object-valued `agent.saved` audit event atomically. It never touches `skills`, `agent_knowledge_scopes`, or `agent_versions`.

- [ ] **Step 4: Render exactly three sections**

Keep Skill collection outside the Agent configuration form so a failed Agent save cannot overwrite Skill state. Rename action/result copy from draft to live configuration. Remove the Knowledge/tools component and its imports.

- [ ] **Step 5: Run tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/agent-editor.test.tsx
npm test --workspace @gemastik/platform-web -- tests/unit/optimistic-lock.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration --workspace @gemastik/platform-web -- tests/integration/save-agent-draft.test.ts tests/integration/workspace-agent-invariant.test.ts tests/integration/sandbox-review-regressions.test.ts
```

Expected: component/unit tests PASS. Defer the hosted line until Task 13 has applied the expand migrations to the confirmed development project. Keep the existing test filename in this change so external targeted-test commands do not break; its suite title must say `save_live_agent_config`.

- [ ] **Step 6: Commit live Agent authoring**

```bash
git add -A systems/platform/web/components/agents systems/platform/web/lib/agents/service.ts systems/platform/web/lib/agents/workspace-agent.ts systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/\[agentId\] systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent/actions.ts systems/platform/web/tests/components/agent-editor.test.tsx systems/platform/web/tests/unit/optimistic-lock.test.ts systems/platform/web/tests/integration/save-agent-draft.test.ts systems/platform/web/tests/integration/workspace-agent-invariant.test.ts systems/platform/web/tests/integration/sandbox-review-regressions.test.ts
git commit -m "refactor(platform): make singleton agent configuration live"
```

---

### Task 9: Replace client redirect and remove the Agent versions workflow

**Files:**

- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/error.tsx`
- Create: `systems/platform/web/tests/unit/workspace-agent-routing.test.ts`
- Delete: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/redirect-agent.tsx`
- Delete: `systems/platform/web/app/(management)/workspace/[institutionSlug]/versions/page.tsx`
- Delete: `systems/platform/web/app/(management)/workspace/[institutionSlug]/versions/actions.ts`
- Delete: the Agent version routes, `components/publication/*`, `lib/publication/*`, and their publication UI/unit/integration tests listed in **File Structure**
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx`
- Modify: `systems/platform/web/components/admin/admin-shell.tsx`
- Modify: `systems/platform/web/components/admin/breadcrumbs.tsx`
- Modify: `systems/platform/web/lib/workspace/overview.ts`
- Modify: `systems/platform/web/components/admin/workspace-overview.tsx`
- Modify: `systems/platform/web/tests/components/admin-shell.test.tsx`
- Modify: `systems/platform/web/tests/integration/security-boundaries.test.ts`

- [ ] **Step 1: Write failing routing/navigation tests**

Test:

- exactly one Agent produces a server redirect to its detail route;
- zero or multiple Agents throw `WorkspaceAgentInvariantError`;
- the segment error boundary renders an explanation and `Coba lagi`;
- Agent detail converts only true not-found to `notFound()` and lets invariant/service failures reach the error boundary;
- no Agent page renders `null` while awaiting a client action;
- the sidebar, breadcrumbs, and overview have no **Versi**, publish, rollback, draft count, or published Agent count;
- overview reports one live Agent plus published/unpublished/archived Skill counts.

- [ ] **Step 2: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/admin-shell.test.tsx tests/unit/workspace-summary.test.ts tests/unit/workspace-agent-routing.test.ts tests/components/agent-editor.test.tsx
```

Expected: FAIL because redirect is client-side and version navigation remains.

- [ ] **Step 3: Implement server resolution**

The entry page must be a server component:

```tsx
export default async function WorkspaceAgentPage({ params }: PageProps) {
  const { institutionSlug } = await params;
  const agent = await requireSingleWorkspaceAgent(institutionSlug);
  redirect(`/workspace/${institutionSlug}/agent/${agent.id}`);
}
```

Use `unstable_rethrow` or typed error checks so only genuine missing route resources become 404. The segment error boundary calls `reset()` and does not create an Agent.

- [ ] **Step 4: Remove active Agent history workflow**

Run:

```bash
rg -n "agent_versions|publish_agent|rollback_agent|PublishChecklist|version-schema|AgentSnapshot|/versions" systems/platform/web --glob '!supabase/migrations/**'
```

Remove the publication UI imports/routes/actions and their obsolete tests. Preserve SQL history tables and old rows. Keep `lib/gov-agent/published-agent.ts`, `lib/agents/snapshot.ts`, and `lib/agents/version-schema.ts` temporarily until Tasks 10–11 replace their remaining runtime/bootstrap consumers; this prevents an intermediate broken build. Update overview queries to count Skill lifecycle states, excluding archived Skills from published/unpublished counts.

Rewrite the old `publish_agent` security-boundary assertion to prove the legacy RPC is not executable while `save_live_agent_config` and Skill lifecycle RPCs remain service-role-only and tenant-scoped.

- [ ] **Step 5: Run focused and route tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/admin-shell.test.tsx tests/components/agent-editor.test.tsx tests/unit/workspace-summary.test.ts tests/unit/workspace-agent-routing.test.ts tests/unit/management-query.test.ts
```

Expected: PASS. `rg` may still find Agent-version reads only in the old runtime/bootstrap files explicitly deferred to Tasks 10–11; it must not find a version route, navigation item, page action, or publication component.

- [ ] **Step 6: Commit routing and navigation**

```bash
git add -A systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/agent systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/versions systems/platform/web/components/agents systems/platform/web/components/admin systems/platform/web/components/publication systems/platform/web/lib/agents systems/platform/web/lib/publication systems/platform/web/lib/workspace systems/platform/web/tests/components systems/platform/web/tests/unit systems/platform/web/tests/integration/publication.test.ts systems/platform/web/tests/integration/security-boundaries.test.ts
git commit -m "refactor(platform): remove agent publication workflow"
```

---

### Task 10: Cut conversations and runtime over to a per-turn live workspace snapshot

**Files:**

- Create through the CLI: `systems/platform/web/supabase/migrations/*_live_agent_runtime.sql`
- Create: `systems/platform/web/supabase/tests/live_agent_runtime.test.sql`
- Create: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Create: `systems/platform/web/tests/unit/live-agent.test.ts`
- Create: `systems/platform/web/tests/integration/live-agent-runtime.test.ts`
- Delete: `systems/platform/web/lib/gov-agent/published-agent.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/lib/gov-agent/repository.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/workflow.ts`
- Modify: `systems/platform/web/lib/lightrag/information.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-confirmed-form.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-route-handlers.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-workflow.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-tools.test.ts`
- Delete: `systems/platform/web/tests/unit/gov-agent-published-agent.test.ts`
- Modify: `systems/platform/web/tests/integration/attachment-purge.test.ts`
- Modify: `systems/platform/web/tests/integration/attachment-review.test.ts`
- Modify: `systems/platform/web/tests/integration/attachment-schema.test.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-http.test.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-repository.test.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-resume.test.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-schema.test.ts`
- Modify: `systems/platform/web/tests/integration/helpers/supabase.ts`
- Modify: `systems/platform/web/tests/e2e/gov-agent.spec.ts`

- [ ] **Step 1: Write failing live-loader tests**

The loader tests must prove:

- zero/multiple Agent rows fail closed;
- Agent status and `active_version_id` are ignored;
- only published, non-archived Skills are returned;
- each Skill loads its active revision and checksum-verified `SKILL.md`;
- a published Skill save is visible on the next loader call;
- all active/ready Knowledge sources with valid active revisions are present;
- all active tools on active connections are described, with unhealthy tools marked unavailable;
- no Agent version ID or authoring mapping is read;
- tenant crossing fails before Storage or MCP access.

- [ ] **Step 2: Generate the migration and write failing pgTAP**

From `systems/platform/web`:

```bash
npx supabase migration new live_agent_runtime
```

The SQL tests assert that legacy `agent_conversations.agent_version_id` values remain intact, new conversations may store null, resume no longer requires a version, and old Agent version tables remain immutable.

They also assert that platform-owned per-tool access policy exists independently of Agent versions, legacy active snapshot policies are backfilled by matching `operation` to the tenant-owned MCP tool name, and tools without a migrated policy receive the fail-closed policy:

```json
{
  "mode": "staff_handoff",
  "lookupKeys": [],
  "fieldSensitivity": {},
  "publicProjection": [],
  "documentVisibility": "none",
  "consentPurpose": null,
  "adapterPolicyRef": null,
  "fallback": "deny"
}
```

- [ ] **Step 3: Run the new contracts and confirm failure**

From `systems/platform/web`, run:

```bash
npx supabase db reset --local
npx supabase test db --local supabase/tests/live_agent_runtime.test.sql
npm test -- tests/unit/live-agent.test.ts
```

Expected: pgTAP FAIL because conversation version pinning remains, and Vitest FAIL because `live-agent.ts` does not exist.

- [ ] **Step 4: Implement the migration**

Make `agent_conversations.agent_version_id` nullable. Replace the active start/resume RPC signature so new conversations do not accept or write an Agent version ID. Preserve the column, foreign key where compatible with null, all old values, and history tables.

Revoke old publication/rollback RPC execution from runtime roles. Do not drop the history tables.

Create `mcp_tool_access_policies` with one tenant-owned policy JSON object per MCP tool, an object-type check, timestamps/updater, RLS, and service-role-only grants. Before `agents.active_version_id` is removed in Task 12:

1. read each singleton Agent's current version snapshot;
2. match `snapshot.runtime.accessPolicies[*].operation` to the tenant's MCP tool name;
3. validate and insert that policy for the tool;
4. insert the fail-closed policy above for every unmatched active tool;
5. backfill `mcp_document_policy_mappings` from legacy `snapshot.runtime.documentPolicies` only where a tool/operation row does not already exist.

The access/document policy tables are security configuration keyed to a tool. They do not select which Agent or Skill receives the tool.

- [ ] **Step 5: Implement the runtime DTO and loader**

Use:

```ts
export type LiveGovAgent = {
  institutionId: string;
  agentId: string;
  agentLockVersion: number;
  name: string;
  description: string;
  instructions: string;
  fallbackMessage: string;
  skills: Array<{
    id: string;
    name: string;
    description: string;
    instructions: string;
    fields: Record<string, unknown>;
    packageRevisionId: string;
  }>;
  knowledge: Array<{
    sourceId: string;
    revisionId: string;
    documentKey: string;
  }>;
  tools: Array<{
    id: string;
    connectionId: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    mutation: boolean;
    requiresConfirmation: boolean;
    accessPolicy: OperationAccessPolicy;
    documentPolicies: OperationDocumentPolicy[];
    available: boolean;
    unavailableReason: string | null;
  }>;
};
```

After resolving the singleton Agent, issue independent Skill, Knowledge, and MCP queries with `Promise.all`. Batch package file rows and Storage downloads; do not create one query per Skill. Verify checksums before parsing `SKILL.md`. Join each tool to its platform-owned access/document policies; validate them with the existing Zod policy schemas and fall back closed on missing/invalid policy. Default unknown MCP effects to `mutation=true` and `requiresConfirmation=true`.

- [ ] **Step 6: Resolve the snapshot on every turn**

Remove conversation pinning to Agent versions from the service, repository, HTTP/session fixtures, attachment fixtures, and workflow. `ConversationRecord` has no `agentVersionId`; inserts omit `agent_version_id`; reads tolerate legacy non-null values but do not project or compare them. The workflow loads `LiveGovAgent` after authorizing the conversation and before skill selection/retrieval/tool offering for every user turn. Do not cache the complete snapshot across turns. A request-local memo is allowed only to deduplicate calls within one turn.

- [ ] **Step 7: Run local and hosted tests**

Run:

```bash
npx supabase db reset --local
npx supabase test db --local
npm test --workspace @gemastik/platform-web -- tests/unit/live-agent.test.ts tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-tools.test.ts tests/unit/gov-agent-confirmed-form.test.ts tests/unit/gov-agent-route-handlers.test.ts tests/unit/gov-agent-workflow.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration --workspace @gemastik/platform-web -- tests/integration/live-agent-runtime.test.ts tests/integration/attachment-purge.test.ts tests/integration/attachment-review.test.ts tests/integration/attachment-schema.test.ts tests/integration/gov-agent-http.test.ts tests/integration/gov-agent-repository.test.ts tests/integration/gov-agent-resume.test.ts tests/integration/gov-agent-schema.test.ts
```

Expected: local pgTAP/unit tests pass. Defer the hosted line until Task 13 applies both expand migrations to the confirmed development target.

- [ ] **Step 8: Commit the runtime cutover**

```bash
git add -A systems/platform/web/supabase/migrations/*_live_agent_runtime.sql systems/platform/web/supabase/tests/live_agent_runtime.test.sql systems/platform/web/lib/gov-agent systems/platform/web/tests/unit/live-agent.test.ts systems/platform/web/tests/unit/gov-agent-published-agent.test.ts systems/platform/web/tests/unit/gov-agent-service.test.ts systems/platform/web/tests/unit/gov-agent-tools.test.ts systems/platform/web/tests/unit/gov-agent-confirmed-form.test.ts systems/platform/web/tests/unit/gov-agent-route-handlers.test.ts systems/platform/web/tests/unit/gov-agent-workflow.test.ts systems/platform/web/tests/integration/live-agent-runtime.test.ts systems/platform/web/tests/integration/attachment-purge.test.ts systems/platform/web/tests/integration/attachment-review.test.ts systems/platform/web/tests/integration/attachment-schema.test.ts systems/platform/web/tests/integration/gov-agent-http.test.ts systems/platform/web/tests/integration/gov-agent-repository.test.ts systems/platform/web/tests/integration/gov-agent-resume.test.ts systems/platform/web/tests/integration/gov-agent-schema.test.ts systems/platform/web/tests/integration/helpers/supabase.ts systems/platform/web/tests/e2e/gov-agent.spec.ts
git commit -m "feat(platform): load the live workspace agent each turn"
```

---

### Task 11: Make Knowledge and MCP workspace-wide and align sandbox execution

**Files:**

- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Modify: `systems/platform/web/lib/lightrag/information.ts`
- Modify: `systems/platform/web/lib/gov-agent/tools.ts`
- Modify: `systems/platform/web/lib/mcp/policy.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/lib/sandbox/types.ts`
- Modify: `systems/platform/web/lib/sandbox/orchestrator.ts`
- Modify: `systems/platform/web/lib/sandbox/production.ts`
- Modify: `systems/platform/web/lib/sandbox/view-model.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/sandbox/actions.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/sandbox/page.tsx`
- Modify: `systems/platform/web/components/sandbox/sandbox-console.tsx`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Delete: `systems/platform/web/lib/agents/snapshot.ts`
- Delete: `systems/platform/web/lib/agents/version-schema.ts`
- Delete: `systems/platform/web/tests/unit/agent-snapshot.test.ts`
- Delete: `systems/platform/web/tests/unit/agent-version-schema.test.ts`
- Modify: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- Delete: `systems/platform/web/tests/integration/ppid-publication-lifecycle.test.ts`
- Create: `systems/platform/web/tests/integration/ppid-live-lifecycle.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-policy.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-service.test.ts`
- Modify: `systems/platform/web/tests/unit/sandbox-view-model.test.ts`
- Modify: `systems/platform/web/tests/unit/sandbox-production.test.ts`
- Modify: `systems/platform/web/tests/contract/sandbox.test.ts`
- Create: `systems/platform/web/tests/contract/knowledge-worker.test.ts`

- [ ] **Step 1: Write failing workspace-wide resource tests**

Prove:

- the knowledge worker indexes every active/ready source for the institution without reading `agent_knowledge_scopes`;
- retrieval uses the institution's complete valid active Knowledge set;
- active MCP tools require no Skill/Agent mapping;
- unhealthy tools are not callable and return a typed unavailable result;
- a schema-invalid tool call fails before network I/O;
- a mutation requires confirmation, uses an idempotency key, and is never automatically retried after timeout/unknown;
- sandbox target is `live`, has no Agent version selector, and uses the same loader as runtime.
- the PPID bootstrap creates one live Agent, unpublished Skill packages, active Knowledge/MCP resources without mappings, then explicitly publishes the runtime Skills.

- [ ] **Step 2: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/mcp-policy.test.ts tests/unit/mcp-service.test.ts tests/unit/sandbox-view-model.test.ts tests/unit/sandbox-production.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/contract/sandbox.test.ts tests/contract/knowledge-worker.test.ts
```

Expected: FAIL because mapping/version assumptions remain.

- [ ] **Step 3: Change Knowledge indexing and retrieval**

Resolve the singleton Agent by institution only to obtain the internal LightRAG workspace key. Query sources with:

```text
institution_id = current institution
is_active = true
status = ready
active_revision_id is not null
```

Validate the active revision belongs to the source and is ready before indexing. Keep the LightRAG document mapping as an internal retrieval index; do not expose it as an authoring scope.

- [ ] **Step 4: Rename mapped-tool execution and preserve security**

Rename `callMappedTool` to `callWorkspaceTool`. Policy input uses `offered: boolean` rather than `mapped: boolean`; `offered` is true only for an active tool on an active, healthy, tenant-owned connection loaded in the current turn. Resolve `OperationAccessPolicy` and document policy from that tool's platform-owned policy rows, never from an Agent snapshot or adapter-controlled capability metadata.

Execution order remains:

1. authorize tenant/conversation;
2. re-read active connection/tool state;
3. reject unhealthy/unavailable;
4. validate input with the stored schema;
5. classify unknown effects as mutation;
6. require explicit confirmation for mutation;
7. decrypt credentials only at the network boundary;
8. execute once with the idempotency key;
9. persist success or unknown without automatic mutation retry.

- [ ] **Step 5: Align sandbox**

Use a single `target: "live"` value in new runs. Preserve old draft/published values in existing run rows if the database enum/history requires them. Remove version selectors and snapshot creation from actions/view models.

Replace `buildPpidMvpDraft` with `buildPpidMvpBootstrap`, whose return value separates `agent: AgentLiveConfig`, package-backed Skill definitions, scenarios, Knowledge source definitions, and MCP connection/tool definitions. The bootstrap must call live Agent Save plus Skill commit/publish services; it must not build a snapshot, call Agent publication, or insert mapping rows. Rewrite `ppid-publication-lifecycle.test.ts` as `ppid-live-lifecycle.test.ts` to prove the same PPID behavior through immediate Agent changes and per-Skill publication. Once bootstrap and its tests no longer import them, delete `lib/agents/snapshot.ts`, `lib/agents/version-schema.ts`, and their unit tests.

- [ ] **Step 6: Run focused tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/mcp-policy.test.ts tests/unit/mcp-service.test.ts tests/unit/sandbox-view-model.test.ts tests/unit/sandbox-production.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/contract/sandbox.test.ts tests/contract/knowledge-worker.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration --workspace @gemastik/platform-web -- tests/integration/ppid-live-lifecycle.test.ts
```

Expected: unit/contract tests PASS. Defer the hosted PPID line until Task 13 applies both expand migrations to the confirmed development target.

- [ ] **Step 7: Commit workspace-wide resource behavior**

```bash
git add -A systems/platform/web/worker/knowledge-worker.ts systems/platform/web/lib/lightrag/information.ts systems/platform/web/lib/gov-agent/tools.ts systems/platform/web/lib/mcp/policy.ts systems/platform/web/lib/mcp/service.ts systems/platform/web/lib/sandbox/types.ts systems/platform/web/lib/sandbox/orchestrator.ts systems/platform/web/lib/sandbox/production.ts systems/platform/web/lib/sandbox/view-model.ts systems/platform/web/lib/agents/snapshot.ts systems/platform/web/lib/agents/version-schema.ts systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/sandbox/actions.ts systems/platform/web/app/\(management\)/workspace/\[institutionSlug\]/sandbox/page.tsx systems/platform/web/components/sandbox/sandbox-console.tsx systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/tests/unit/agent-snapshot.test.ts systems/platform/web/tests/unit/agent-version-schema.test.ts systems/platform/web/tests/unit/mcp-policy.test.ts systems/platform/web/tests/unit/mcp-service.test.ts systems/platform/web/tests/unit/sandbox-view-model.test.ts systems/platform/web/tests/unit/sandbox-production.test.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts systems/platform/web/tests/contract/sandbox.test.ts systems/platform/web/tests/contract/knowledge-worker.test.ts systems/platform/web/tests/integration/ppid-publication-lifecycle.test.ts systems/platform/web/tests/integration/ppid-live-lifecycle.test.ts
git commit -m "refactor(platform): use workspace-wide knowledge and mcp"
```

---

### Task 12: Remove resource mappings only after the application cutover

**Files:**

- Create through the CLI: `systems/platform/web/supabase/migrations/*_remove_agent_resource_mappings.sql`
- Create: `systems/platform/web/supabase/tests/remove_agent_resource_mappings.test.sql`
- Modify: `systems/platform/web/tests/integration/migration-contract.test.ts`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`

- [ ] **Step 1: Prove the application no longer depends on mappings or Agent versions**

Run:

```bash
rg -n "agent_knowledge_scopes|skill_mcp_tools|agent_versions|active_version_id|publish_agent|rollback_agent|mappedTool|mapped_tool" systems/platform/web --glob '!supabase/migrations/**' --glob '!supabase/tests/**' --glob '!lib/supabase/database.types.ts'
```

Expected: no active runtime/authoring matches. Allowed matches are legacy-preservation assertions and historical operations documentation explicitly labeled legacy.

- [ ] **Step 2: Generate the cleanup migration**

From `systems/platform/web`:

```bash
npx supabase migration new remove_agent_resource_mappings
```

- [ ] **Step 3: Write failing dependency-removal tests**

Assert:

- every function, view, policy, and foreign key that references `agent_knowledge_scopes` is removed/replaced before table drop;
- `agent_knowledge_scopes` does not exist after migration;
- `skill_mcp_tools` remains absent;
- obsolete `skill_package_uploads`, `skill_package_upload_files`, `commit_skill_package_revision`, `duplicate_skill_with_package`, `replace_skill_package_upload_files`, and `cleanup_expired_skill_package_uploads` are absent;
- legacy `agent_versions` and its rows still exist and remain immutable;
- no new runtime function reads or writes Agent history;
- `skills.is_active`, `agents.status`, and `agents.active_version_id` are dropped after every active reader/writer is removed.

- [ ] **Step 4: Run the cleanup contracts and confirm failure**

Run:

```bash
npx supabase db reset --local --workdir systems/platform/web
npx supabase test db --local systems/platform/web/supabase/tests/remove_agent_resource_mappings.test.sql --workdir systems/platform/web
npm test --workspace @gemastik/platform-web -- tests/integration/migration-contract.test.ts
```

Expected: FAIL because `agent_knowledge_scopes`, obsolete upload/RPC objects, old function dependencies, and deprecated lifecycle columns still exist.

- [ ] **Step 5: Implement the cleanup migration in dependency order**

Order the SQL:

1. revoke execution on old mapping/publication functions;
2. drop functions/views/policies that read mappings;
3. drop mapping foreign keys/indexes;
4. drop `agent_knowledge_scopes`;
5. drop deprecated `skills.is_active` after all app code uses `publication_status`;
6. group any legacy upload-file Storage keys by institution/actor into `skill_package_cleanup_jobs` with reason `legacy_upload_cutover`, then drop the obsolete upload/duplicate/commit RPCs, `skill_package_upload_files`, and `skill_package_uploads`; keep the cleanup-job table and its lease/complete functions;
7. drop `agents.active_version_id` and `agents.status`; these are workflow pointers, not the preserved history rows;
8. recreate only the minimal grants required by the live server boundary;
9. add comments marking Agent history columns/tables legacy read-only.

Do not drop `agent_versions`, `agent_version_*` history tables, or historical conversation `agent_version_id` values.

- [ ] **Step 6: Verify the complete schema locally and regenerate types**

Run:

```bash
npx supabase db reset --local --workdir systems/platform/web
npx supabase test db --local --workdir systems/platform/web
npx supabase db lint --local --level warning --workdir systems/platform/web
npx supabase db diff --local --schema public --workdir systems/platform/web
npx supabase gen types --local --lang typescript --schema public --workdir systems/platform/web > /tmp/platform-database.types.ts
diff -u systems/platform/web/lib/supabase/database.types.ts /tmp/platform-database.types.ts
cp /tmp/platform-database.types.ts systems/platform/web/lib/supabase/database.types.ts
```

Expected: reset and pgTAP pass, lint has no new findings, schema diff is empty, and the type diff shows the intentional lifecycle/live-runtime changes.

The `cp` is an intentional bulk replacement of generated output. Do not hand-edit generated types.

- [ ] **Step 7: Run all migration contracts**

Run:

```bash
npm run typecheck --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web -- tests/integration/migration-contract.test.ts tests/unit/schema-contract.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit cleanup**

```bash
git add systems/platform/web/supabase/migrations/*_remove_agent_resource_mappings.sql systems/platform/web/supabase/tests/remove_agent_resource_mappings.test.sql systems/platform/web/tests/integration/migration-contract.test.ts systems/platform/web/tests/unit/schema-contract.test.ts systems/platform/web/lib/supabase/database.types.ts
git commit -m "refactor(platform): remove agent resource mappings"
```

---

### Task 13: Verify the staged development rollout

**Files:**

- Modify only if verification finds a defect in files from Tasks 1–12.

- [ ] **Step 1: Run the complete safe local gate**

From the repository root:

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
```

Expected: all commands exit 0.

- [ ] **Step 2: Confirm the linked development target before remote writes**

Use the Supabase connector to read the connected project identity and compare it with the approved non-production environment without printing either value. Then run:

```bash
npx supabase migration list --linked --workdir systems/platform/web
npx supabase db push --linked --dry-run --workdir systems/platform/web
```

Expected: only the three planned migrations are pending and dry-run shows no production/destructive surprise. Stop if the connector and CLI target disagree.

- [ ] **Step 3: Roll out the expand migrations first**

Apply only `unified_skill_lifecycle` and `live_agent_runtime` to the confirmed development project. Because `db push` cannot select an arbitrary migration prefix, temporarily hold the one validated cleanup migration outside the migration directory, restore it with a shell trap, and stop if the match is not exactly one file:

```bash
skill_cleanup_candidates=(systems/platform/web/supabase/migrations/*_remove_agent_resource_mappings.sql)
if [ "${#skill_cleanup_candidates[@]}" -ne 1 ] || [ ! -f "${skill_cleanup_candidates[0]}" ]; then
  exit 1
fi
skill_cleanup_hold="$(mktemp -d)"
skill_cleanup_name="$(basename "${skill_cleanup_candidates[0]}")"
restore_skill_cleanup_migration() {
  mv -- "${skill_cleanup_hold}/${skill_cleanup_name}" "systems/platform/web/supabase/migrations/${skill_cleanup_name}"
  rmdir -- "${skill_cleanup_hold}"
}
mv -- "${skill_cleanup_candidates[0]}" "${skill_cleanup_hold}/${skill_cleanup_name}"
trap restore_skill_cleanup_migration EXIT
npx supabase db push --linked --dry-run --workdir systems/platform/web
npx supabase db push --linked --workdir systems/platform/web
restore_skill_cleanup_migration
trap - EXIT
```

Expected: the dry-run and apply contain exactly the two expand migrations. Never edit an applied migration.

Immediately run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration --workspace @gemastik/platform-web
```

Expected: all hosted integration tests pass with the old mapping table still present.

- [ ] **Step 4: Deploy or run the cutover application against development**

Start the app/worker stack according to `docs/operations/agent-management-local.md`. Verify:

- live Agent save;
- new unpublished Skill;
- published Skill save visible on the next chat turn;
- all active Knowledge retrieval;
- healthy MCP tool availability;
- unhealthy MCP tool unavailability;
- no runtime query of mappings or Agent versions.

Inspect sanitized logs only. Do not record prompts containing sensitive source data, credentials, or object bodies.

- [ ] **Step 5: Apply the cleanup migration**

After Step 4 passes, run:

```bash
npx supabase db push --linked --dry-run --workdir systems/platform/web
npx supabase db push --linked --workdir systems/platform/web
npx supabase migration list --linked --workdir systems/platform/web
```

Expected: the mapping cleanup is the only new migration, applies once, and linked status is clean.

- [ ] **Step 6: Run hosted verification and advisors**

Run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:integration --workspace @gemastik/platform-web
RUN_KNOWLEDGE_WORKER_CONTRACT=true SUPABASE_TEST_TARGET_CONFIRMED=true npm test --workspace @gemastik/platform-web -- tests/contract/knowledge-worker.test.ts
RUN_SANDBOX_CONTRACT=true SUPABASE_TEST_TARGET_CONFIRMED=true npm test --workspace @gemastik/platform-web -- tests/contract/sandbox.test.ts
```

Use the Supabase connector to run security and performance advisors. Expected: all tests pass and every new advisor finding is resolved or documented as a pre-existing issue with evidence.

- [ ] **Step 7: Commit any verification-only corrections**

If verification required code changes, first add a failing regression test, make the minimal fix, rerun the smallest failing command and the full local gate, then commit:

```bash
git diff --name-only
git add -p
git diff --cached --check
git commit -m "fix(platform): resolve live skill rollout regression"
```

If no correction was needed, do not create an empty commit.

---

### Task 14: Complete acceptance coverage and operations documentation

**Files:**

- Modify: `systems/platform/web/tests/e2e/agent-management.spec.ts`
- Modify: `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`
- Modify: `systems/platform/web/tests/e2e/gov-agent.spec.ts`
- Modify: `systems/platform/web/tests/e2e/management-accessibility.spec.ts`
- Modify: `systems/platform/web/tests/e2e/management-visual.spec.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Modify: `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts`
- Modify: `systems/platform/web/tests/acceptance/traceability.test.ts`
- Modify: `docs/operations/agent-skill-studio.md`
- Modify: `docs/operations/agent-management-local.md`

- [ ] **Step 1: Write the end-to-end acceptance flow**

Use UUID-tagged development fixtures and cover:

1. `/workspace/{slug}/agent` server-redirects without a blank frame;
2. zero/multiple singleton failures render retryable error state in a controlled fixture;
3. Agent page has exactly three sections;
4. Agent edits affect the next chat turn without publish;
5. create Skill, manually edit, validate, and Save as unpublished;
6. import `.skill` and `.md` while preserving a companion file;
7. preview and apply a wrapper-normalized ZIP that replaces the package;
8. AI proposal accept/reject per file while manual functions remain usable after a forced AI outage;
9. publish, save a new published revision, and observe the next chat turn;
10. unpublish, duplicate, archive, restore, and hard delete a published fixture;
11. verify the hard-delete warning copy and immediate runtime removal;
12. show cleanup-pending state when Storage deletion is fault-injected;
13. show read-only MCP reference on desktop and mobile;
14. verify all active Knowledge sources and active healthy MCP tools are automatic;
15. verify unhealthy MCP tool is unavailable and an ambiguous mutation is not retried.

Update `tests/e2e/helpers/platform-fixture.ts` to create the singleton live Agent, commit Skill packages through the new RPC, publish only the Skills required by a scenario, and create workspace Knowledge/MCP resources without mapping rows or Agent versions. Update the LightRAG acceptance contract to assert live Skill revision IDs and workspace Knowledge revisions instead of Agent version IDs.

- [ ] **Step 2: Add accessibility and visual assertions**

At 1440×1000 and 390×844, capture the Agent page, Skill collection, unified editor, AI diff, MCP reference, and hard-delete dialog. Run axe after opening each interactive state. Assert no horizontal overflow, trapped focus, unnamed buttons, hidden dialog content, or mobile drawer clipping.

- [ ] **Step 3: Rewrite the Skill Studio runbook**

Document:

- live Agent semantics and optimistic-lock recovery;
- Skill publication/archive matrix;
- exact import/export formats and limits;
- AI local-proposal behavior;
- MCP reference versus MCP configuration;
- automatic Knowledge/MCP runtime behavior;
- hard-delete transaction and cleanup-job recovery;
- staged expand/cutover/cleanup rollout;
- safe CLI commands and development confirmation gates;
- audit metadata object requirement and sanitized troubleshooting.

Remove instructions for Agent publish/rollback, Skill modes, Knowledge mapping, and MCP mapping.

- [ ] **Step 4: Run acceptance locally**

Run:

```bash
npm run test:acceptance --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
```

Expected: PASS.

- [ ] **Step 5: Run gated Playwright against confirmed development**

Run:

```bash
RUN_PLATFORM_E2E=true RUN_PLATFORM_E2E_CLEANUP=true SUPABASE_AUTH_TEST_NO_EMAIL=true SUPABASE_TEST_TARGET_CONFIRMED=true npm run test:e2e --workspace @gemastik/platform-web
```

Expected: desktop/mobile/axe flows pass; UUID-tagged fixtures and Storage objects are removed; artifacts are retained only on failure.

- [ ] **Step 6: Commit acceptance and documentation**

```bash
git add systems/platform/web/tests/e2e/agent-management.spec.ts systems/platform/web/tests/e2e/agent-skill-studio.spec.ts systems/platform/web/tests/e2e/gov-agent.spec.ts systems/platform/web/tests/e2e/management-accessibility.spec.ts systems/platform/web/tests/e2e/management-visual.spec.ts systems/platform/web/tests/e2e/helpers/platform-fixture.ts systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts systems/platform/web/tests/acceptance/traceability.test.ts docs/operations/agent-skill-studio.md docs/operations/agent-management-local.md
git commit -m "test(platform): verify unified skill studio and live agent"
```

---

## Final Verification Checklist

- [ ] Agent singleton is resolved and redirected on the server; invariant failures are retryable and never blank.
- [ ] Agent Save is immediately live, optimistic-lock protected, and independent of Skill locks.
- [ ] Agent page contains exactly Identitas, Skills, and Skenario.
- [ ] Agent versions/publish/rollback are absent from active routes, navigation, actions, runtime, and sandbox.
- [ ] Legacy Agent history data remains present and immutable.
- [ ] Skill collection supports search plus published, unpublished, and archived views.
- [ ] Create/edit share one editor with manual editing, AI, import, validation, package files, and Save.
- [ ] `.skill` and `.md` are plain-text entrypoint imports; only `.zip` is an archive.
- [ ] Import and AI proposal changes remain local until accepted and saved.
- [ ] `SKILL.md` is always present and cannot be deleted.
- [ ] AI diffs support per-change accept/reject and AI outage is non-blocking.
- [ ] MCP reference is read-only, responsive, credential-free, and non-blocking.
- [ ] New Skill is unpublished; published saves activate immediately; archive atomically unpublishes; restore stays unpublished.
- [ ] Duplicate is unpublished and has a unique normalized package identity.
- [ ] Hard delete works from published state, removes runtime access immediately, deletes relational history, and reports pending Storage cleanup honestly.
- [ ] Audit metadata is object-valued and mandatory audit failure rolls back every mutation.
- [ ] Runtime resolves current Agent/Skills/Knowledge/MCP on every turn without authoring mappings.
- [ ] Only published non-archived Skill active revisions reach runtime.
- [ ] All active/ready valid Knowledge reaches retrieval.
- [ ] All active healthy MCP tools are offered; unhealthy tools are unavailable; mutation safeguards remain.
- [ ] Validation, conflict, database, Storage, audit, and AI failures preserve local edits.
- [ ] Supabase migrations were CLI-generated, locally reset/tested/linted/diffed, type-generated, dry-run on the confirmed development project, staged in safe order, and checked with advisors.
- [ ] Unit, component, integration, acceptance, desktop/mobile E2E, axe, typecheck, lint, and production build all pass.
