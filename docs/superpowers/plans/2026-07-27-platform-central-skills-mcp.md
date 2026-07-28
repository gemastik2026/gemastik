# Platform Central Skills and MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add complete platform-owned Skill and MCP administration to `/platform` while preserving institution ownership boundaries, global Agent runtime visibility, write-only MCP credentials, and one shared product implementation.

**Architecture:** Introduce a trusted, closed `ResourceScope` domain value and pass it from authenticated route wrappers through shared queries, services, repositories, RPCs, audit, and Storage key builders. Keep `skills` and `mcp_connections` as the ownership roots, validate every child through its root, and expose platform pages by binding the same Skill Studio and MCP components to `{ kind: "platform" }`. Runtime continues to load all published Skills and all active tools on healthy connections, using qualified MCP names to distinguish owners without filtering by the current editor scope.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, Supabase/PostgreSQL, Supabase CLI, `@supabase/supabase-js` 2.110.7, Zod 4.4.3, shadcn/Base UI, Vitest 4, Testing Library, Playwright 1.61, and pgTAP.

## Global Constraints

- Work in `systems/platform/web`, its Supabase schema and Storage policies, and directly related evidence/operations documents.
- `ResourceScope` is exactly:

  ```ts
  type ResourceScope =
    | { kind: "platform" }
    | { kind: "institution"; institutionId: string; institutionSlug: string };
  ```

- Never accept owner scope as browser authority. Platform routes construct `{ kind: "platform" }` only after `requirePlatformAdmin()`; workspace routes construct institution scope only from the active membership returned by `requireInstitutionAdmin()`.
- Do not create a hidden/synthetic institution, separate platform Skill/MCP tables, separate platform product components, a new `/platform` summary dashboard, platform-owned Knowledge, or Skill-to-tool mappings.
- Keep `skills.owner_scope` authoritative: `platform` requires `institution_id is null`; `institution` requires `institution_id is not null`.
- Add the same ownership shape to `mcp_connections`; `mcp_tools` inherit ownership only from `connection_id` and cannot be moved across scope.
- Keep every Skill's `agent_id` pointed at the single global Agent as a compatibility reference. It is neither owner nor tenant boundary.
- New Skills start `unpublished`; saving a published Skill creates and activates a new immutable revision without unpublishing it; archive unpublishes atomically; restore returns `unpublished`.
- Platform Skill objects use `platform/{skillId}/{revisionId}/{fileChecksum}` inside the `skill-packages` bucket. Institution objects remain under their institution namespace.
- Platform MCP qualified names are `platform/{tool-name}`. Institution MCP qualified names are `{institution-slug}/{tool-name}`. Active qualified names are globally unique.
- Runtime loads every published, non-archived Skill and every active tool on a healthy connection across both owner scopes. Owner scope controls administration and the authoring reference panel, not runtime availability.
- The Skill Studio MCP reference panel is scope-local, read-only, and non-blocking. It never changes connections, credentials, discovery state, activation, or mappings.
- Never return persisted MCP credentials to the browser. Never include credentials, bearer tokens, authentication headers, secret-field contents, or raw upstream errors in logs, audit metadata, UI errors, test snapshots, or evidence.
- A blank credential during edit preserves the stored credential; only an explicit non-empty replacement rotates it.
- Health/discovery failure preserves the last complete configuration, never activates partial discovery output, exposes a sanitized retry state, and does not automatically retry an ambiguous mutation result.
- Cross-scope IDs return not-found or a sanitized scope error without disclosing that the resource exists.
- Authenticate every Server Action independently. Start independent server reads together with `Promise.all`, keep server-only DTOs small, and never serialize ownership internals or encrypted-secret fields into client component props.
- Reuse the installed Base UI/shadcn primitives and `@/components/ui` alias. Use `render` for custom triggers, `AlertDialog` for destructive confirmation, `Dialog` with a title/description for connection forms, `Switch` for tool activation, `Badge` for status, `Table` for desktop collections, and `Empty`/the existing `PageState` for empty states. Do not add, update, or overwrite registry components in this feature.
- All exposed tables keep RLS enabled. Policies must authorize the actor as Platform Admin for platform rows and active institution admin for institution rows; `TO authenticated` alone is forbidden.
- A required `SECURITY DEFINER` function verifies `auth.uid()` and target scope in its body, uses `set search_path = ''`, revokes `EXECUTE` from `PUBLIC` and `anon`, and grants only the required authenticated/server role. Actor-scoped RPCs run through the request-scoped authenticated Supabase client so `auth.uid()` is present; background cleanup functions are separate and service-role-only.
- Views in an exposed schema use `security_invoker = true` or are not exposed.
- Hosted Supabase is the schema source of truth. Inspect, migrate, query, run advisors, regenerate types, and verify migration history through Supabase CLI from `systems/platform/web`; do not use Dashboard SQL Editor.
- The execution environment must provide `supabase` on `PATH`. Planning inspection on 2026-07-27 found it absent, so Task 2 is a hard gate until the CLI is installed, logged in, linked, and its current syntax is verified through `--help`.
- Create the migration with `supabase migration new platform_central_skills_mcp_scope`; do not invent or rename its timestamp.
- If the installed CLI has no `supabase db query`, upgrade to a supported CLI before continuing; do not replace the required hosted verification with Dashboard SQL Editor.
- Preserve unrelated worktree changes. Run `git status --short` before every commit and stage only files listed in the current task.

---

## File Structure

### New files

- `systems/platform/web/lib/resources/scope.ts` — closed scope type, database projection, audit metadata, path, and Storage namespace helpers.
- `systems/platform/web/tests/unit/resource-scope.test.ts` — scope narrowing, qualified-name, revalidation path, and Storage-key contracts.
- `systems/platform/web/lib/skills/queries.ts` — scope-aware Skill collection query, moved out of Agent-specific collection loading.
- `systems/platform/web/lib/skills/action-service.ts` — shared validated Skill action orchestration after route-level authorization.
- `systems/platform/web/lib/mcp/action-service.ts` — shared validated MCP action orchestration after route-level authorization.
- `systems/platform/web/app/(management)/platform/skills/actions.ts` — Platform Admin Skill action wrappers bound to platform scope.
- `systems/platform/web/app/(management)/platform/skills/page.tsx` — platform Skill collection.
- `systems/platform/web/app/(management)/platform/skills/new/page.tsx` — platform Skill Studio create route.
- `systems/platform/web/app/(management)/platform/skills/[skillId]/page.tsx` — platform Skill Studio edit route.
- `systems/platform/web/app/(management)/platform/skills/[skillId]/download/route.ts` — platform-scoped package export.
- `systems/platform/web/app/(management)/platform/skills/[skillId]/files/[fileId]/download/route.ts` — platform-scoped file export.
- `systems/platform/web/app/(management)/platform/mcp/actions.ts` — Platform Admin MCP action wrappers bound to platform scope.
- `systems/platform/web/app/(management)/platform/mcp/page.tsx` — platform MCP collection.
- `systems/platform/web/app/(management)/platform/mcp/[connectionId]/page.tsx` — platform MCP detail.
- `systems/platform/web/tests/unit/skill-scope-service.test.ts` — platform/institution Skill repository and Storage behavior.
- `systems/platform/web/tests/unit/mcp-scope-service.test.ts` — owner filtering, credential preservation, activation collision, delete, and sanitization.
- `systems/platform/web/tests/integration/platform-resource-scope.test.ts` — hosted ownership, RPC, RLS, grants, audit, cleanup, and runtime queries.
- `systems/platform/web/tests/e2e/platform-skills-mcp.spec.ts` — Platform Admin Skill/MCP lifecycle and cross-scope runtime journey.
- `systems/platform/web/supabase/tests/platform_central_skills_mcp_scope.test.sql` — pgTAP ownership, lifecycle, collision, grants, RLS, and cleanup contract.
- `docs/superpowers/evidence/2026-07-27-platform-central-skills-mcp-preflight.md` — redacted linked-project inspection and migration-history evidence.
- `docs/superpowers/evidence/2026-07-27-platform-central-skills-mcp-verification.md` — redacted rollout, advisors, generated types, tests, and build evidence.

The SQL file below is created only by the CLI in Task 3. Use the timestamp emitted by `supabase migration new`:

- `systems/platform/web/supabase/migrations/*_platform_central_skills_mcp_scope.sql`

### Modified files

- `systems/platform/web/lib/skills/types.ts`
- `systems/platform/web/lib/skills/repository.ts`
- `systems/platform/web/lib/skills/service.ts`
- `systems/platform/web/lib/skills/mcp-reference.ts`
- `systems/platform/web/lib/agents/service.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/download/route.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/files/[fileId]/download/route.ts`
- `systems/platform/web/components/agents/skill-collection.tsx`
- `systems/platform/web/components/skill-studio/skill-studio.tsx`
- `systems/platform/web/lib/mcp/types.ts`
- `systems/platform/web/lib/mcp/queries.ts`
- `systems/platform/web/lib/mcp/service.ts`
- `systems/platform/web/lib/sandbox/production.ts`
- `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- `systems/platform/web/scripts/cleanup-skill-packages.ts`
- `systems/platform/web/scripts/drain-skill-cleanup-jobs.ts`
- `.env.example`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp/actions.ts`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp/page.tsx`
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp/[connectionId]/page.tsx`
- `systems/platform/web/components/mcp/mcp-collection.tsx`
- `systems/platform/web/components/mcp/connection-table.tsx`
- `systems/platform/web/components/mcp/connection-detail-sections.tsx`
- `systems/platform/web/components/mcp/tool-table.tsx`
- `systems/platform/web/lib/gov-agent/live-agent.ts`
- `systems/platform/web/lib/gov-agent/runtime-mcp.ts`
- `systems/platform/web/components/admin/admin-shell.tsx`
- `systems/platform/web/components/admin/breadcrumbs.tsx`
- `systems/platform/web/lib/supabase/database.types.ts`
- `systems/platform/web/tests/components/admin-shell.test.tsx`
- `systems/platform/web/tests/components/skill-collection.test.tsx`
- `systems/platform/web/tests/components/skill-studio.test.tsx`
- `systems/platform/web/tests/components/mcp-connection-table.test.tsx`
- `systems/platform/web/tests/components/mcp-reference-panel.test.tsx`
- `systems/platform/web/tests/unit/skill-service-lifecycle.test.ts`
- `systems/platform/web/tests/unit/skill-mcp-reference.test.ts`
- `systems/platform/web/tests/unit/mcp-actions.test.ts`
- `systems/platform/web/tests/unit/mcp-admin-service.test.ts`
- `systems/platform/web/tests/unit/mcp-connection-edit-invalidation.test.ts`
- `systems/platform/web/tests/unit/mcp-queries.test.ts`
- `systems/platform/web/tests/unit/mcp-service.test.ts`
- `systems/platform/web/tests/unit/mcp-sanitize.test.ts`
- `systems/platform/web/tests/unit/live-agent.test.ts`
- `systems/platform/web/tests/unit/gov-agent-runtime-mcp.test.ts`
- `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- `systems/platform/web/tests/unit/sandbox-production.test.ts`
- `systems/platform/web/tests/integration/unified-skill-lifecycle.test.ts`
- `systems/platform/web/tests/integration/live-agent-runtime.test.ts`
- `systems/platform/web/tests/integration/management-collections.test.ts`
- `systems/platform/web/tests/integration/rls.test.ts`
- `systems/platform/web/tests/integration/security-boundaries.test.ts`
- `systems/platform/web/tests/integration/storage.test.ts`
- `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`
- `systems/platform/web/tests/e2e/agent-management.spec.ts`
- `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- `docs/operations/agent-skill-studio.md`
- `docs/operations/agent-management-local.md`

### Responsibility boundaries

- Route files authenticate and construct trusted scope; they do not contain ownership predicates or credential logic.
- `action-service.ts` files validate operation inputs, call domain services, map sanitized results, and return revalidation targets.
- Domain services implement lifecycle behavior and credential/health/discovery rules; they receive `ResourceScope`, never a nullable tenant ID.
- Repositories translate a trusted scope to explicit SQL/RPC predicates and validate the parent ownership root before accessing children. Actor-scoped reads, RPCs, and Storage writes use `createServerSupabase()`; the admin client is limited to global runtime reads, encrypted-secret loading after authorization, and background cleanup.
- Components receive `basePath`, labels, and callbacks. They do not inspect `usePathname()` to infer owner scope.
- Runtime intentionally queries across scope and resolves tools by stored `qualified_name`.

---

### Task 1: Establish the trusted resource-scope contract

**Files:**

- Create: `systems/platform/web/lib/resources/scope.ts`
- Create: `systems/platform/web/tests/unit/resource-scope.test.ts`
- Modify: `systems/platform/web/lib/skills/types.ts`
- Modify: `systems/platform/web/lib/mcp/types.ts`

**Interfaces:**

- Consumes: `GLOBAL_AGENT_ID` from `@/lib/agents/global-agent`.
- Produces:
  - `ResourceScope`
  - `ResourceOwnerScope = "platform" | "institution"`
  - `ScopeColumns = { ownerScope: ResourceOwnerScope; institutionId: string | null }`
  - `platformScope(): ResourceScope`
  - `institutionScope(input: { institutionId: string; institutionSlug: string }): ResourceScope`
  - `scopeColumns(scope: ResourceScope): ScopeColumns`
  - `scopeBasePath(scope: ResourceScope): "/platform" | \`/workspace/${string}\``
  - `skillStorageKey(scope, input): string`
  - `qualifiedMcpToolName(scope, toolName): string`
  - `SkillMutationContext = { actorId: string; scope: ResourceScope; agentId: typeof GLOBAL_AGENT_ID }`

- [ ] **Step 1: Write failing scope tests**

  ```ts
  import { describe, expect, it } from "vitest";
  import {
    institutionScope,
    platformScope,
    qualifiedMcpToolName,
    scopeBasePath,
    scopeColumns,
    skillStorageKey,
  } from "@/lib/resources/scope";

  describe("ResourceScope", () => {
    it("projects platform ownership without an institution", () => {
      const scope = platformScope();
      expect(scopeColumns(scope)).toEqual({
        ownerScope: "platform",
        institutionId: null,
      });
      expect(scopeBasePath(scope)).toBe("/platform");
    });

    it("projects institution ownership from trusted membership data", () => {
      const scope = institutionScope({
        institutionId: "00000000-0000-4000-8000-000000000002",
        institutionSlug: "dinkes",
      });
      expect(scopeColumns(scope)).toEqual({
        ownerScope: "institution",
        institutionId: "00000000-0000-4000-8000-000000000002",
      });
      expect(scopeBasePath(scope)).toBe("/workspace/dinkes");
    });

    it("builds exact platform Storage and qualified MCP names", () => {
      expect(skillStorageKey(platformScope(), {
        skillId: "skill-id",
        revisionId: "revision-id",
        fileChecksum: "abc123",
      })).toBe("platform/skill-id/revision-id/abc123");
      expect(qualifiedMcpToolName(platformScope(), "search")).toBe("platform/search");
    });

    it("keeps institution resources in the institution namespace", () => {
      const scope = institutionScope({
        institutionId: "00000000-0000-4000-8000-000000000002",
        institutionSlug: "dinkes",
      });
      expect(skillStorageKey(scope, {
        skillId: "skill-id",
        revisionId: "revision-id",
        fileChecksum: "abc123",
      })).toBe("00000000-0000-4000-8000-000000000002/skill-id/revision-id/abc123");
      expect(qualifiedMcpToolName(scope, "search")).toBe("dinkes/search");
    });
  });
  ```

- [ ] **Step 2: Run the scope test and verify it fails**

  Run:

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/resource-scope.test.ts
  ```

  Expected: FAIL because `@/lib/resources/scope` does not exist.

- [ ] **Step 3: Implement the closed scope helpers**

  ```ts
  import { z } from "zod";
  import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

  export type ResourceOwnerScope = "platform" | "institution";
  export type ResourceScope =
    | { kind: "platform" }
    | { kind: "institution"; institutionId: string; institutionSlug: string };

  export type ScopeColumns = {
    ownerScope: ResourceOwnerScope;
    institutionId: string | null;
  };

  const uuid = z.uuid();
  const slug = z.string().trim().min(1).max(120);

  export function platformScope(): ResourceScope {
    return { kind: "platform" };
  }

  export function institutionScope(input: {
    institutionId: string;
    institutionSlug: string;
  }): ResourceScope {
    return {
      kind: "institution",
      institutionId: uuid.parse(input.institutionId),
      institutionSlug: slug.parse(input.institutionSlug),
    };
  }

  export function scopeColumns(scope: ResourceScope): ScopeColumns {
    return scope.kind === "platform"
      ? { ownerScope: "platform", institutionId: null }
      : { ownerScope: "institution", institutionId: scope.institutionId };
  }

  export function scopeBasePath(scope: ResourceScope) {
    return scope.kind === "platform"
      ? "/platform" as const
      : `/workspace/${scope.institutionSlug}` as const;
  }

  export function skillStorageKey(
    scope: ResourceScope,
    input: { skillId: string; revisionId: string; fileChecksum: string },
  ) {
    const prefix = scope.kind === "platform" ? "platform" : scope.institutionId;
    return `${prefix}/${input.skillId}/${input.revisionId}/${input.fileChecksum}`;
  }

  export function qualifiedMcpToolName(scope: ResourceScope, toolName: string) {
    const namespace = scope.kind === "platform" ? "platform" : scope.institutionSlug;
    return `${namespace}/${toolName}`;
  }

  export type SkillMutationContext = {
    actorId: string;
    scope: ResourceScope;
    agentId: typeof GLOBAL_AGENT_ID;
  };
  ```

  Re-export or import these types from Skill/MCP domain files rather than defining a second scope union.

- [ ] **Step 4: Run focused scope and type tests**

  Run:

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/resource-scope.test.ts tests/unit/skill-service-lifecycle.test.ts tests/unit/mcp-service.test.ts
  npm run typecheck
  ```

  Expected: all focused tests PASS and typecheck reports no duplicate/incompatible scope type.

- [ ] **Step 5: Commit the domain contract**

  ```bash
  git status --short
  git add systems/platform/web/lib/resources/scope.ts systems/platform/web/lib/skills/types.ts systems/platform/web/lib/mcp/types.ts systems/platform/web/tests/unit/resource-scope.test.ts
  git commit -m "feat(platform): add resource scope contract"
  ```

---

### Task 2: Inspect the linked hosted project and freeze the migration baseline

**Files:**

- Create: `docs/superpowers/evidence/2026-07-27-platform-central-skills-mcp-preflight.md`

**Interfaces:**

- Consumes: linked project configuration already present under `systems/platform/web/supabase`.
- Produces: a redacted baseline containing CLI version/help, linked project confirmation, local/remote migration parity, schema object inventory, policies/grants, Storage policy inventory, and advisor output.

- [ ] **Step 1: Verify the CLI and discover actual command syntax**

  Run from `systems/platform/web`:

  ```bash
  curl -fsSL https://supabase.com/changelog.md |
    rg -n 'breaking-change|CLI|Postgres|RLS|Storage'
  supabase --version
  supabase --help
  supabase db --help
  supabase db dump --help
  supabase db push --help
  supabase db query --help
  supabase db advisors --help
  supabase migration --help
  supabase migration list --help
  supabase migration new --help
  supabase gen types --help
  supabase test db --help
  ```

  Follow any relevant breaking-change entry to its official detail page and record its impact in the preflight. Expected: every command used later is present. If `supabase` or `supabase db query` is absent, stop this task, install/upgrade a supported CLI, and repeat this step. Do not continue with guessed flags.

- [ ] **Step 2: Confirm login, link, and migration parity without printing secrets**

  Use the exact flags confirmed in Step 1:

  ```bash
  supabase projects list
  supabase migration list --local
  supabase migration list --linked
  ```

  Expected: the current directory is linked to the intended non-production project, and local/linked migration histories have the same applied versions. Record only a redacted project label and the migration versions; never record the project ref, database URL, or tokens.

- [ ] **Step 3: Dump the hosted schema and query security metadata**

  Use a temporary directory outside the repository:

  ```bash
  inspection_dir=$(mktemp -d)
  supabase db dump --linked --schema public,storage --file "$inspection_dir/linked-schema.sql"
  ```

  Then use the verified `supabase db query` syntax to run read-only catalog queries for:

  ```sql
  select table_schema, table_name, column_name, data_type, is_nullable
  from information_schema.columns
  where table_schema in ('public', 'storage')
    and table_name in (
      'skills', 'skill_packages', 'skill_package_revisions',
      'skill_package_files', 'skill_package_uploads',
      'skill_package_upload_files', 'skill_package_cleanup_jobs',
      'mcp_connections', 'mcp_tools', 'audit_events', 'objects', 'buckets'
    )
  order by table_schema, table_name, ordinal_position;

  select n.nspname as schema_name, c.relname as relation_name,
         c.relrowsecurity as rls_enabled, c.relforcerowsecurity as force_rls
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'storage')
    and c.relname in (
      'skills', 'skill_packages', 'skill_package_revisions',
      'skill_package_files', 'skill_package_uploads',
      'skill_package_upload_files', 'skill_package_cleanup_jobs',
      'mcp_connections', 'mcp_tools', 'audit_events', 'objects'
    )
  order by n.nspname, c.relname;

  select schemaname, tablename, policyname, roles, cmd, qual, with_check
  from pg_policies
  where schemaname in ('public', 'storage')
    and tablename in (
      'skills', 'skill_packages', 'skill_package_revisions',
      'skill_package_files', 'skill_package_uploads',
      'skill_package_upload_files', 'skill_package_cleanup_jobs',
      'mcp_connections', 'mcp_tools', 'audit_events', 'objects'
    )
  order by schemaname, tablename, policyname;

  select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
         p.prosecdef, p.proconfig, pg_get_functiondef(p.oid)
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'commit_skill_revision', 'set_skill_publication', 'archive_skill',
      'restore_skill', 'hard_delete_skill', 'update_mcp_connection',
      'replace_mcp_discovery', 'claim_mcp_mutation_idempotency'
    )
  order by p.proname, pg_get_function_identity_arguments(p.oid);

  select table_schema, table_name, grantee, privilege_type
  from information_schema.role_table_grants
  where table_schema in ('public', 'storage')
    and table_name in (
      'skills', 'skill_packages', 'skill_package_revisions',
      'skill_package_files', 'skill_package_uploads',
      'skill_package_upload_files', 'skill_package_cleanup_jobs',
      'mcp_connections', 'mcp_tools', 'audit_events', 'objects'
    )
  order by table_schema, table_name, grantee, privilege_type;
  ```

  Expected: the hosted objects match the repository migration chain. Any drift stops implementation until it is reconciled and documented.

- [ ] **Step 4: Run pre-change advisors and write redacted evidence**

  Run the advisor command exactly as shown by the installed CLI help. Record security and performance findings that touch the scoped tables/functions.

  The evidence document must contain these headings and no secret values:

  ```markdown
  # Platform Central Skills and MCP Hosted Preflight

  ## CLI and linked-project confirmation
  ## Local versus linked migration history
  ## Ownership columns and constraints
  ## Foreign keys and indexes
  ## Lifecycle and MCP RPC signatures
  ## RLS policies and grants
  ## Skill package Storage bucket and policies
  ## Audit event shape
  ## Security and performance advisors
  ## Drift decision
  ```

  Expected: `## Drift decision` says either `No drift found; migration work may proceed.` or identifies the exact reconciliation commit that must land first.

- [ ] **Step 5: Commit the preflight evidence**

  ```bash
  git status --short
  git add docs/superpowers/evidence/2026-07-27-platform-central-skills-mcp-preflight.md
  git commit -m "docs(platform): record hosted scope preflight"
  ```

---

### Task 3: Add database ownership, lifecycle, RLS, Storage, and qualified-name guarantees

**Files:**

- Create with CLI: `systems/platform/web/supabase/migrations/*_platform_central_skills_mcp_scope.sql`
- Create: `systems/platform/web/supabase/tests/platform_central_skills_mcp_scope.test.sql`
- Modify generated locally: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `systems/platform/web/tests/integration/migration-contract.test.ts`
- Modify: `systems/platform/web/tests/unit/schema-contract.test.ts`

**Interfaces:**

- Consumes: `skill_owner_scope`, global Agent ID, current Skill lifecycle RPCs, current MCP discovery/update RPCs, and verified hosted baseline from Task 2.
- Produces:
  - `mcp_connections.owner_scope public.skill_owner_scope not null`
  - nullable `mcp_connections.institution_id` with exact ownership-shape check
  - `mcp_tools` ownership only through immutable `connection_id` (no duplicate `institution_id` tenant column)
  - `mcp_tools.qualified_name text not null`
  - globally unique active `mcp_tools.qualified_name`
  - scope-aware Skill/MCP RPC signatures taking `p_owner_scope` and nullable `p_institution_id`
  - actor/scope authorization helper usable only inside privileged RPCs
  - platform-aware RLS, Storage policies, audit rows, cleanup jobs, and runtime read path

- [ ] **Step 1: Write failing pgTAP ownership and security tests**

  Include concrete assertions for:

  ```sql
  begin;
  select plan(25);

  select has_column('public', 'mcp_connections', 'owner_scope');
  select col_is_null('public', 'mcp_connections', 'institution_id');
  select has_column('public', 'mcp_tools', 'qualified_name');
  select hasnt_column('public', 'mcp_tools', 'institution_id');
  select has_index('public', 'mcp_tools', 'mcp_tools_active_qualified_name_key');

  select lives_ok(
    $$insert into public.mcp_connections
      (id, owner_scope, institution_id, name, endpoint, created_by)
      values (
        '10000000-0000-4000-8000-000000000001',
        'platform', null, 'Platform MCP', 'https://example.invalid/mcp',
        '00000000-0000-4000-8000-000000000001'
      )$$,
    'platform MCP permits null institution'
  );

  select throws_ok(
    $$insert into public.mcp_connections
      (owner_scope, institution_id, name, endpoint, created_by)
      values (
        'platform', '00000000-0000-4000-8000-000000000002',
        'Invalid platform MCP', 'https://example.invalid/mcp',
        '00000000-0000-4000-8000-000000000001'
      )$$,
    '23514', null,
    'platform MCP rejects institution ownership'
  );

  select throws_ok(
    $$insert into public.mcp_connections
      (owner_scope, institution_id, name, endpoint, created_by)
      values (
        'institution', null, 'Invalid institution MCP',
        'https://example.invalid/mcp',
        '00000000-0000-4000-8000-000000000001'
      )$$,
    '23514', null,
    'institution MCP requires institution ownership'
  );

  select throws_ok(
    $$update public.mcp_tools
      set connection_id = '10000000-0000-4000-8000-000000000001'
      where id = '10000000-0000-4000-8000-000000000010'$$,
    'P0001', 'MCP_TOOL_CONNECTION_IMMUTABLE',
    'a tool cannot move to a connection in another scope'
  );

  select throws_ok(
    $$insert into public.mcp_tools
      (connection_id, name, qualified_name, input_schema,
       capability_metadata, discovery_revision, is_active)
      values (
        '10000000-0000-4000-8000-000000000001',
        'search', 'platform/search', '{}'::jsonb, '{}'::jsonb, 1, true
      ), (
        '10000000-0000-4000-8000-000000000002',
        'search', 'platform/search', '{}'::jsonb, '{}'::jsonb, 1, true
      )$$,
    '23505', null,
    'active qualified names are globally unique'
  );

  select * from finish();
  rollback;
  ```

  Add fixtures and the remaining assertions so the final count of 25 covers:

  - valid platform and institution Skill/MCP rows;
  - invalid mixed ownership;
  - platform RPC cannot mutate institution resources;
  - institution RPC cannot mutate platform or another institution;
  - platform Skill create/save/publish/unpublish/archive/restore/hard-delete;
  - platform MCP create/update/discover/toggle/delete;
  - platform audit with `institution_id is null` and `metadata->>'owner_scope' = 'platform'`;
  - `PUBLIC` and `anon` cannot execute actor-scoped RPCs; authenticated execution succeeds only when `auth.uid()` matches the actor and scope authorization succeeds;
  - platform Storage object policy and cleanup job;
  - runtime query returns both scopes.

- [ ] **Step 2: Run the database test and verify it fails**

  Run using the CLI syntax confirmed in Task 2:

  ```bash
  cd systems/platform/web
  supabase test db supabase/tests/platform_central_skills_mcp_scope.test.sql
  ```

  Expected: FAIL because MCP owner scope, qualified name, and scope-aware RPCs do not exist.

- [ ] **Step 3: Generate the migration with the CLI**

  ```bash
  cd systems/platform/web
  supabase migration new platform_central_skills_mcp_scope
  ```

  Expected: one new timestamped file ending in `_platform_central_skills_mcp_scope.sql`. Edit that emitted file only.

- [ ] **Step 4: Implement ownership columns, constraints, foreign keys, and indexes**

  The migration must include these concrete database rules, adapted only where Task 2 proved a hosted-name difference:

  ```sql
  alter table public.mcp_connections
    add column if not exists owner_scope public.skill_owner_scope;

  update public.mcp_connections
  set owner_scope = 'institution'
  where owner_scope is null;

  alter table public.mcp_connections
    alter column owner_scope set not null,
    alter column institution_id drop not null,
    drop constraint if exists mcp_connections_owner_shape_check,
    add constraint mcp_connections_owner_shape_check check (
      (owner_scope = 'platform' and institution_id is null)
      or
      (owner_scope = 'institution' and institution_id is not null)
    );

  alter table public.mcp_tools
    add column if not exists qualified_name text;

  do $migration$
  begin
    if exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'mcp_tools'
        and column_name = 'institution_id'
    ) then
      execute $backfill$
        update public.mcp_tools as tool
        set qualified_name = institution.slug || '/' || tool.name
        from public.mcp_connections as connection
        join public.institutions as institution
          on institution.id = connection.institution_id
        where connection.id = tool.connection_id
          and tool.qualified_name is null
      $backfill$;
    end if;
  end;
  $migration$;

  alter table public.mcp_tools
    alter column qualified_name set not null,
    drop constraint if exists mcp_tools_connection_id_institution_id_fkey,
    add constraint mcp_tools_connection_id_fkey
      foreign key (connection_id)
      references public.mcp_connections(id)
      on delete cascade;

  alter table public.mcp_tools
    drop column if exists institution_id;

  create unique index if not exists mcp_tools_active_qualified_name_key
    on public.mcp_tools (qualified_name)
    where is_active;

  create unique index if not exists mcp_connections_platform_name_key
    on public.mcp_connections (lower(name))
    where owner_scope = 'platform';

  create unique index if not exists mcp_connections_institution_name_key
    on public.mcp_connections (institution_id, lower(name))
    where owner_scope = 'institution';
  ```

  Use `if exists`/`if not exists` or catalog-guarded `DO` blocks for every DDL statement so replay against the inspected baseline is safe. Drop the old case-sensitive `(institution_id, name)` MCP uniqueness constraint after the two scope-specific indexes exist. Also replace child composite tenant foreign keys that reject null platform ownership with stable-ID foreign keys, then add triggers/RPC checks that compare the parent Skill or connection's `owner_scope` and `institution_id` before every child mutation. Add `reject_mcp_tool_connection_move()` so `connection_id` is immutable after insert. Reserve the `platform` namespace from institution slugs and add an institution-slug update trigger that atomically recomputes affected inactive and active qualified names, allowing the unique active-name index to reject collisions.

- [ ] **Step 5: Replace lifecycle and MCP RPCs with explicit scope authorization**

  Use one private authorization function with this contract:

  ```sql
  create schema if not exists private;
  revoke all on schema private from public, anon, authenticated;

  create or replace function private.assert_resource_admin(
    p_actor_id uuid,
    p_owner_scope public.skill_owner_scope,
    p_institution_id uuid
  ) returns void
  language plpgsql
  security definer
  set search_path = ''
  as $$
  begin
    if auth.uid() is distinct from p_actor_id then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;

    if p_owner_scope = 'platform' then
      if p_institution_id is not null or not exists (
        select 1
        from public.profiles profile
        where profile.id = p_actor_id
          and profile.global_role = 'platform_admin'
          and profile.disabled_at is null
      ) then
        raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
      end if;
    elsif p_institution_id is null or not exists (
      select 1
      from public.institution_members member
      join public.institutions institution on institution.id = member.institution_id
      join public.profiles profile on profile.id = member.user_id
      where member.user_id = p_actor_id
        and member.institution_id = p_institution_id
        and member.role = 'institution_admin'
        and member.status = 'active'
        and institution.status = 'active'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  end;
  $$;
  ```

  Create `private` if absent, revoke schema access from `PUBLIC`, and grant only what the actor-scoped functions need. Recreate `commit_skill_revision`, `set_skill_publication`, `archive_skill`, `restore_skill`, `hard_delete_skill`, `create_mcp_connection`, `update_mcp_connection`, `record_mcp_health`, `replace_mcp_discovery`, `set_mcp_tool_active`, and `delete_mcp_connection` so every signature includes `p_actor_id`, `p_owner_scope`, and nullable `p_institution_id`; every body calls `private.assert_resource_admin`; every target predicate compares both ownership columns; and every audit insert uses:

  ```sql
  institution_id = p_institution_id,
  metadata = sanitized_metadata || jsonb_build_object(
    'owner_scope', p_owner_scope::text
  )
  ```

  `replace_mcp_discovery` must validate the complete payload before changing rows, preserve activation for unchanged tool names, leave new tools inactive, compute qualified names from `platform/` or the authoritative institution slug, and commit one complete revision atomically.

- [ ] **Step 6: Add RLS, grants, Storage, and runtime query guarantees**

  Define policy predicates through stable helper functions that validate Platform Admin or active institution membership. Apply them to every Skill package table, cleanup job, `skills`, `mcp_connections`, and `mcp_tools`.

  Storage policies for bucket `skill-packages` must:

  - allow platform rows only when the first folder is `platform` and the actor is Platform Admin;
  - allow institution rows only when the first folder equals an institution ID for which the actor is an active institution admin;
  - apply matching `USING` and `WITH CHECK` predicates for update;
  - grant no credential access.

  Revoke privileged functions explicitly:

  ```sql
  revoke all on function public.commit_skill_revision(
    uuid, public.skill_owner_scope, uuid, uuid, uuid, integer,
    text, text, text, public.skill_package_source, text, jsonb,
    public.skill_spec_flavor, public.skill_validation_status, jsonb, text
  ) from public, anon;
  grant execute on function public.commit_skill_revision(
    uuid, public.skill_owner_scope, uuid, uuid, uuid, integer,
    text, text, text, public.skill_package_source, text, jsonb,
    public.skill_spec_flavor, public.skill_validation_status, jsonb, text
  ) to authenticated;
  ```

  Repeat the exact identity-argument form for every actor-scoped RPC. Grant authenticated execution only after its body verifies `auth.uid()` and scope. Keep cleanup claim/complete/fail functions service-role-only, and keep RLS enabled on all exposed relations.

- [ ] **Step 7: Run local migration, pgTAP, and schema contract tests**

  Run only the non-destructive local commands confirmed by CLI help:

  ```bash
  cd systems/platform/web
  supabase db reset --local
  supabase test db supabase/tests/platform_central_skills_mcp_scope.test.sql
  supabase gen types typescript --local --schema public > lib/supabase/database.types.ts
  npm test -- tests/integration/migration-contract.test.ts tests/unit/schema-contract.test.ts
  ```

  Expected: migration applies from a clean local database, all 25 pgTAP assertions PASS, locally generated types expose the new columns/RPCs for implementation tasks, and contract tests find no unintended grant, missing RLS, unsafe `search_path`, or missing index. Task 11 regenerates the same file from linked hosted schema before final acceptance.

- [ ] **Step 8: Commit the migration contract**

  ```bash
  git status --short
  git add systems/platform/web/supabase/migrations/*_platform_central_skills_mcp_scope.sql systems/platform/web/supabase/tests/platform_central_skills_mcp_scope.test.sql systems/platform/web/lib/supabase/database.types.ts systems/platform/web/tests/integration/migration-contract.test.ts systems/platform/web/tests/unit/schema-contract.test.ts
  git commit -m "feat(platform): add central resource ownership schema"
  ```

---

### Task 4: Make the Skill repository and lifecycle scope-aware

**Files:**

- Create: `systems/platform/web/lib/skills/queries.ts`
- Create: `systems/platform/web/lib/skills/action-service.ts`
- Create: `systems/platform/web/tests/unit/skill-scope-service.test.ts`
- Modify: `systems/platform/web/lib/skills/repository.ts`
- Modify: `systems/platform/web/lib/skills/service.ts`
- Modify: `systems/platform/web/lib/agents/service.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Modify: `systems/platform/web/scripts/cleanup-skill-packages.ts`
- Modify: `systems/platform/web/scripts/drain-skill-cleanup-jobs.ts`
- Modify: `.env.example`
- Modify: `systems/platform/web/tests/unit/skill-service-lifecycle.test.ts`
- Modify: `systems/platform/web/tests/integration/unified-skill-lifecycle.test.ts`

**Interfaces:**

- Consumes: `ResourceScope`, `SkillMutationContext`, `scopeColumns`, `skillStorageKey`, and scope-aware Skill RPCs from Tasks 1 and 3.
- Produces:
  - `SkillResourceContext = { scope: ResourceScope; agentId: typeof GLOBAL_AGENT_ID }`
  - `getSkillCollection(scope: ResourceScope): Promise<{ skills: SkillSummary[] }>`
  - repository methods whose ownership input is `scope`, never standalone `institutionId`
  - shared action functions `saveSkill`, `publishSkill`, `unpublishSkill`, `archiveSkill`, `restoreSkill`, `duplicateSkill`, and `hardDeleteSkill`

- [ ] **Step 1: Write failing service tests for both scopes**

  ```ts
  const platformContext = {
    actorId,
    scope: { kind: "platform" } as const,
    agentId: GLOBAL_AGENT_ID,
  };
  const institutionContext = {
    actorId,
    scope: {
      kind: "institution",
      institutionId,
      institutionSlug: "dinkes",
    } as const,
    agentId: GLOBAL_AGENT_ID,
  };

  it("writes a platform package to the exact platform prefix", async () => {
    const repository = createMockRepo();
    vi.mocked(repository.commitSkillRevision).mockResolvedValue(successReceipt);
    const service = createSkillLifecycleService(repository);
    await service.create(platformContext, createParams);
    expect(repository.uploadObject).toHaveBeenCalledWith(expect.objectContaining({
      key: expect.stringMatching(
        /^platform\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f]{64}$/,
      ),
    }));
    expect(repository.commitSkillRevision).toHaveBeenCalledWith(
      platformContext,
      expect.any(Object),
    );
  });

  it("never derives platform ownership from a null institution id", async () => {
    const repository = createMockRepo();
    await repository.loadStudio({
      scope: { kind: "platform" },
      agentId: GLOBAL_AGENT_ID,
      skillId,
    });
    expect(repository.debugLastScopePredicate()).toEqual({
      owner_scope: "platform",
      institution_id: null,
    });
  });

  it("rejects a platform context loading an institution skill", async () => {
    vi.mocked(repository.loadStudio).mockResolvedValue(null);
    const service = createSkillRevisionService(repository);
    await expect(service.load({
      scope: { kind: "platform" },
      agentId: GLOBAL_AGENT_ID,
      skillId: institutionSkillId,
    })).rejects.toThrow("Skill tidak ditemukan.");
  });

  it("uploads identical file content once and reuses its checksum key", async () => {
    const repository = createMockRepo();
    const service = createSkillLifecycleService(repository);
    await service.create(platformContext, {
      ...createParams,
      files: [
        { path: "SKILL.md", bytes: sharedBytes },
        { path: "references/copy.md", bytes: sharedBytes },
      ],
    });
    expect(repository.uploadObject).toHaveBeenCalledTimes(1);
    expect(repository.replaceUploadFiles).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining([
        expect.objectContaining({ path: "SKILL.md" }),
        expect.objectContaining({ path: "references/copy.md" }),
      ]),
    );
  });
  ```

- [ ] **Step 2: Run the tests and verify interface failures**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/skill-scope-service.test.ts tests/unit/skill-service-lifecycle.test.ts
  ```

  Expected: FAIL because repository/service inputs still require `institutionId`.

- [ ] **Step 3: Refactor repository inputs and RPC projections**

  Replace every Skill ownership parameter with `scope`. At the repository edge:

  ```ts
  function applySkillScope<T extends {
    eq(column: string, value: unknown): T;
    is(column: string, value: null): T;
  }>(query: T, scope: ResourceScope): T {
    const columns = scopeColumns(scope);
    const owned = query.eq("owner_scope", columns.ownerScope);
    return columns.institutionId === null
      ? owned.is("institution_id", null)
      : owned.eq("institution_id", columns.institutionId);
  }

  function rpcScope(scope: ResourceScope) {
    const columns = scopeColumns(scope);
    return {
      p_owner_scope: columns.ownerScope,
      p_institution_id: columns.institutionId,
    };
  }
  ```

  A child query must first join or load its parent Skill and apply `applySkillScope` to that parent. Do not decide platform scope from `institution_id === null`.

  Change repository construction to accept the request-scoped client explicitly:

  ```ts
  const repository = createSupabaseSkillRepository({
    userClient: await createServerSupabase(),
    adminClient: createAdminSupabase(),
  });
  ```

  Use `userClient` for actor-scoped reads, RPC calls, upload reservations, and Storage writes/removals so RLS and `auth.uid()` participate. Export a separate `createAdminSkillCleanupRepository()` exposing only claim/remove/complete/fail cleanup methods for the two cleanup scripts; ordinary Skill actions must not silently fall back to it.

- [ ] **Step 4: Use checksum-addressed Storage keys and scope-aware cleanup/audit**

  In both direct and prepared commits, calculate:

  ```ts
  const storageKey = skillStorageKey(input.scope, {
    skillId,
    revisionId,
    fileChecksum: file.checksum,
  });
  ```

  Track uploaded keys in a `Set<string>`. If two package files have the same checksum key, upload the object once and let both immutable file rows reference it; cleanup also removes each unique key once. Pass `scope` into upload reservations, stored-file reads, duplicate, lifecycle, cleanup enqueue/claim, and failure audit. Audit metadata must contain `owner_scope` and sanitized error codes only; remove raw `error.message` from failure audit.

- [ ] **Step 5: Extract shared collection and action orchestration**

  `getSkillCollection(scope)` queries the global Agent's Skills with explicit owner scope and returns the existing `SkillSummary` DTO. `action-service.ts` accepts an already-authorized context:

  ```ts
  export type AuthorizedSkillActions = {
    context: SkillMutationContext;
    basePath: string;
  };

  export async function publishSkill(
    auth: AuthorizedSkillActions,
    input: { skillId: string; lockVersion: number },
  ): Promise<ManagementActionResult<{ skillId: string; lockVersion: number }>>;
  ```

  Implement the other lifecycle functions with the same `auth` shape. Return `pathsToRevalidate: [basePath + "/skills", basePath + "/skills/" + skillId]` from internal helpers so route wrappers perform revalidation without pathname inference.

  Remove duplicated Skill lifecycle orchestration from workspace `agent/actions.ts`; leave thin authenticated wrappers that call `getSkillCollection(scope)` and `action-service.ts`. Update the PPID bootstrap to create an authenticated Supabase client from `PPID_BOOTSTRAP_ADMIN_EMAIL` and `PPID_BOOTSTRAP_ADMIN_PASSWORD`, verify the signed-in user ID equals `adminId`, and inject that client into the repository:

  ```ts
  const bootstrapClient = createClient<Database>(
    publicEnv().NEXT_PUBLIC_SUPABASE_URL,
    publicEnv().NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await bootstrapClient.auth.signInWithPassword({
    email: z.email().parse(process.env.PPID_BOOTSTRAP_ADMIN_EMAIL),
    password: z.string().min(12).parse(
      process.env.PPID_BOOTSTRAP_ADMIN_PASSWORD,
    ),
  });
  if (error || data.user?.id !== adminId) {
    throw new Error("PPID_BOOTSTRAP_ADMIN_AUTH_FAILED");
  }
  ```

  Add both names to `.env.example` with non-secret explanatory values. Never generate or print a magic link, access token, or password.

- [ ] **Step 6: Run unit and integration tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/resource-scope.test.ts tests/unit/skill-scope-service.test.ts tests/unit/skill-service-lifecycle.test.ts tests/unit/skill-revision-service.test.ts tests/unit/skill-cleanup.test.ts tests/unit/bootstrap-ppid-mvp.test.ts
  npm run test:integration -- tests/integration/unified-skill-lifecycle.test.ts
  npm run typecheck
  ```

  Expected: platform and institution create/save/lifecycle tests PASS; published save stays published; cross-scope lookup returns null/not-found; typecheck PASS.

- [ ] **Step 7: Commit the shared Skill service**

  ```bash
  git status --short
  git add .env.example systems/platform/web/lib/skills systems/platform/web/lib/agents/service.ts 'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts' systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/scripts/cleanup-skill-packages.ts systems/platform/web/scripts/drain-skill-cleanup-jobs.ts systems/platform/web/tests/unit/skill-scope-service.test.ts systems/platform/web/tests/unit/skill-service-lifecycle.test.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts systems/platform/web/tests/integration/unified-skill-lifecycle.test.ts
  git commit -m "refactor(skills): share lifecycle across resource scopes"
  ```

---

### Task 5: Bind the shared Skill product to platform and workspace routes

**Files:**

- Create: `systems/platform/web/app/(management)/platform/skills/actions.ts`
- Create: `systems/platform/web/app/(management)/platform/skills/page.tsx`
- Create: `systems/platform/web/app/(management)/platform/skills/new/page.tsx`
- Create: `systems/platform/web/app/(management)/platform/skills/[skillId]/page.tsx`
- Create: `systems/platform/web/app/(management)/platform/skills/[skillId]/download/route.ts`
- Create: `systems/platform/web/app/(management)/platform/skills/[skillId]/files/[fileId]/download/route.ts`
- Modify: workspace Skill action/page/download files listed in File Structure
- Modify: `systems/platform/web/components/agents/skill-collection.tsx`
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`
- Modify: `systems/platform/web/components/admin/admin-shell.tsx`
- Modify: `systems/platform/web/components/admin/breadcrumbs.tsx`
- Modify: `systems/platform/web/tests/components/admin-shell.test.tsx`
- Modify: `systems/platform/web/tests/components/skill-collection.test.tsx`
- Modify: `systems/platform/web/tests/components/skill-studio.test.tsx`

**Interfaces:**

- Consumes: shared Skill actions/query from Task 4 and `platformScope()`/`institutionScope()` from Task 1.
- Produces platform routes `/platform/skills`, `/platform/skills/new`, `/platform/skills/{skillId}`, platform-scoped download handlers using the existing shared UI, and an explicit optional `evaluationContext` prop that removes deep pathname parsing from `SkillStudio`.

- [ ] **Step 1: Write failing navigation and shared component tests**

  Add assertions:

  ```tsx
  navigation.pathname = "/platform/skills";
  render(<AdminShell scope="platform" actor={platformActor}><h1>Skills</h1></AdminShell>);
  expect(screen.getByRole("link", { name: "Skills" }))
    .toHaveAttribute("href", "/platform/skills");
  expect(screen.getByRole("link", { name: "Skills" }))
    .toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("navigation", { name: "Breadcrumb" }))
    .toHaveTextContent("Skills");
  ```

  Update `SkillCollection` tests to render `skillsBasePath="/platform/skills"` and assert create/edit links are `/platform/skills/new` and `/platform/skills/{skillId}`. Keep a workspace case asserting its compatibility Agent path is unchanged. Before editing UI composition, run:

  ```bash
  cd systems/platform/web
  npx shadcn@latest info --json
  npx shadcn@latest docs alert-dialog dialog table badge switch empty
  ```

  Expected: the project remains `base-nova` on Base UI, the `@/components/ui` alias is unchanged, and all six primitives are already installed.

- [ ] **Step 2: Run component tests and verify they fail**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/admin-shell.test.tsx tests/components/skill-collection.test.tsx tests/components/skill-studio.test.tsx
  ```

  Expected: FAIL because platform navigation and generic Skill paths do not exist.

- [ ] **Step 3: Make navigation, breadcrumbs, and Skill components path-driven by props**

  Platform navigation order must be:

  ```ts
  [
    { label: "Instansi", href: "/platform", icon: Landmark },
    { label: "Skills", href: "/platform/skills", icon: Bot },
    { label: "Integrasi MCP", href: "/platform/mcp", icon: PlugZap },
    { label: "Kesehatan", href: "/platform/health", icon: HeartPulse },
  ]
  ```

  Change `SkillCollection` from `agentBase` to `skillsBasePath`, and build URLs only from that prop. Keep `SkillStudio.basePath` as the route root passed by the page. Update breadcrumbs so `/platform/skills/{uuid}` renders `Skills / Detail` and `/platform/mcp/{uuid}` renders `Integrasi MCP / Detail`.

  Replace `basePath.split("/")[2]` inside `SkillStudio` with:

  ```ts
  evaluationContext?: {
    institutionSlug: string;
    agentId: string;
    skillId: string;
    revisionId: string;
  };
  ```

  Render the existing evaluation tab only when that explicit workspace-owned context is present. This preserves the existing evaluation feature without inferring scope from a pathname; platform Studio still includes every capability required by this spec (files, import/export, validation, AI co-authoring proposals, preview, immutable save, locking, and MCP references).

- [ ] **Step 4: Implement thin authenticated platform action wrappers**

  Every exported platform action starts with:

  ```ts
  const actor = await requirePlatformAdmin();
  const auth = {
    context: {
      actorId: actor.id,
      scope: platformScope(),
      agentId: GLOBAL_AGENT_ID,
    },
    basePath: "/platform",
  };
  ```

  Validate browser inputs with the same Zod schemas as workspace actions, call the shared action service, and revalidate `/platform/skills` plus the affected detail path. Do not accept `ownerScope`, `institutionId`, or `agentId` from client state.

- [ ] **Step 5: Implement platform collection, create, edit, and downloads**

  The collection calls `requirePlatformAdmin()` and `getSkillCollection(platformScope())`, renders the existing search/filter/lifecycle UI, and uses `skillsBasePath="/platform/skills"`.

  New/edit pages always use `GLOBAL_AGENT_ID`, bind platform action wrappers, and pass:

  ```tsx
  <SkillStudio
    initialState={state}
    basePath="/platform/skills"
    onSave={saveSkillStudioAction}
    onReload={loadLatestSkillStudioAction.bind(null, skillId)}
    onInspect={inspectSkillUploadStudioAction}
    onValidate={validateSkillStudioAction}
    onAiGenerate={generateSkillStudioAction.bind(null, "interview")}
    onAiImproveDescription={generateSkillStudioAction.bind(null, "improve_description")}
  />
  ```

  Platform pages omit `evaluationContext`; workspace edit pages pass its four explicit values. Download handlers authenticate first, call the scope-aware revision service, and return `notFound()` for an institution-owned Skill/file ID.

- [ ] **Step 6: Rebind workspace routes without changing their public paths**

  Workspace wrappers build institution scope only from membership:

  ```ts
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({
    institutionId: membership.institutionId,
    institutionSlug: membership.institutionSlug,
  });
  ```

  Keep `/workspace/{slug}/agent/{GLOBAL_AGENT_ID}/skills/...` as the compatibility route. Remove duplicated service/lifecycle logic from route files after all actions call `action-service.ts`.

- [ ] **Step 7: Run component, route, and type tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/admin-shell.test.tsx tests/components/skill-collection.test.tsx tests/components/skill-studio.test.tsx tests/unit/workspace-agent-routing.test.tsx tests/unit/auth-access.test.ts
  npm run typecheck
  ```

  Expected: platform/sidebar/breadcrumb tests PASS, workspace links remain unchanged, cross-scope detail tests return not-found, and typecheck PASS.

- [ ] **Step 8: Commit the platform Skill routes**

  ```bash
  git status --short
  git add 'systems/platform/web/app/(management)/platform/skills' 'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]' systems/platform/web/components/agents/skill-collection.tsx systems/platform/web/components/skill-studio/skill-studio.tsx systems/platform/web/components/admin/admin-shell.tsx systems/platform/web/components/admin/breadcrumbs.tsx systems/platform/web/tests/components
  git commit -m "feat(platform): add central Skill administration"
  ```

---

### Task 6: Make MCP administration scope-aware and complete its lifecycle

**Files:**

- Create: `systems/platform/web/lib/mcp/action-service.ts`
- Create: `systems/platform/web/tests/unit/mcp-scope-service.test.ts`
- Modify: `systems/platform/web/lib/mcp/types.ts`
- Modify: `systems/platform/web/lib/mcp/queries.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/lib/sandbox/production.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Modify: `systems/platform/web/tests/unit/mcp-actions.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-admin-service.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-connection-edit-invalidation.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-queries.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-service.test.ts`
- Modify: `systems/platform/web/tests/unit/mcp-sanitize.test.ts`
- Modify: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- Modify: `systems/platform/web/tests/unit/sandbox-production.test.ts`

**Interfaces:**

- Consumes: `ResourceScope`, `scopeColumns`, `qualifiedMcpToolName`, scope-aware MCP RPCs, crypto/gateway/policy/sanitization modules.
- Produces:
  - `McpAdminContext = { actorId: string; scope: ResourceScope }`
  - `getMcpConnectionPage(scope, query)`
  - `getMcpConnectionDetail(scope, connectionId)`
  - `saveConnection(context, input)`
  - `checkConnection(context, connectionId)`
  - `discoverConnectionTools(context, connectionId)`
  - `setToolActive(context, { toolId, active })`
  - `deleteConnection(context, { connectionId })`
  - `testTool(context, input)`

- [ ] **Step 1: Write failing scope, credential, discovery, activation, and delete tests**

  ```ts
  it("creates a platform connection with null institution ownership", async () => {
    await saveConnection(
      { actorId, scope: { kind: "platform" } },
      {
        name: "Platform Search",
        endpoint: "https://mcp.example.test/mcp",
        authType: "none",
        referenceAdapter: false,
      },
    );
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      owner_scope: "platform",
      institution_id: null,
    }));
  });

  it("preserves a stored bearer credential when edit token is blank", async () => {
    await saveConnection(platformContext, {
      id: connectionId,
      name: "Platform Search",
      endpoint: "https://mcp.example.test/mcp",
      authType: "bearer_token",
      bearerToken: "",
      referenceAdapter: false,
    });
    expect(rpc).toHaveBeenCalledWith("update_mcp_connection",
      expect.objectContaining({ p_replace_credential: false }));
    expect(JSON.stringify(rpc.mock.calls)).not.toContain("stored-token");
  });

  it("does not replace the last complete discovery after gateway failure", async () => {
    gateway.discoverTools.mockRejectedValue(new Error("Authorization: Bearer secret"));
    await expect(discoverConnectionTools(platformContext, connectionId))
      .rejects.toThrow("Discovery MCP gagal. Coba lagi.");
    expect(replaceDiscoveryRpc).not.toHaveBeenCalled();
    expect(auditMetadata()).not.toContain("secret");
  });

  it("rejects activation when the qualified name collides", async () => {
    setActiveRpc.mockRejectedValue({ code: "23505" });
    await expect(setToolActive(platformContext, { toolId, active: true }))
      .rejects.toThrow("Nama tool aktif sudah digunakan.");
  });

  it("deletes only a connection in the supplied scope", async () => {
    await deleteConnection(platformContext, { connectionId });
    expect(rpc).toHaveBeenCalledWith("delete_mcp_connection", {
      p_actor_id: actorId,
      p_owner_scope: "platform",
      p_institution_id: null,
      p_connection_id: connectionId,
    });
  });
  ```

- [ ] **Step 2: Run focused MCP tests and verify failures**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/mcp-scope-service.test.ts tests/unit/mcp-service.test.ts tests/unit/mcp-actions.test.ts tests/unit/mcp-queries.test.ts tests/unit/mcp-sanitize.test.ts
  ```

  Expected: FAIL because MCP services and queries require `institutionId` and tool activation/delete APIs are absent.

- [ ] **Step 3: Replace institution-only assertions with trusted context plus database defense**

  Remove `assertAdmin(actorId, institutionId)` from the service. Route wrappers provide authenticated context; every write still calls a scope-aware RPC through `createServerSupabase()` so the database can verify `auth.uid()`. Every direct management read uses that request-scoped client and applies both `owner_scope` and `institution_id` via a shared query helper.

  Keep encrypted-secret loading behind a separate server-only function that uses `createAdminSupabase()` only after the route authorization and an explicit owner-root lookup have succeeded. `loadConnectionSecret(context, connectionId)` rechecks `owner_scope` plus nullable `institution_id`, returns `McpConnectionSecret` only to gateway code, and never exposes it through action results, React props, or logs.

  Change `McpConnectionSecret` to:

  ```ts
  export type McpConnectionSecret = {
    id: string;
    ownerScope: ResourceOwnerScope;
    institutionId: string | null;
    endpoint: string;
    referenceAdapter: boolean;
    authType: "none" | "bearer_token";
    encryptedCredential: Buffer | null;
    credentialIv: Buffer | null;
    credentialTag: Buffer | null;
  };
  ```

- [ ] **Step 4: Implement safe save, health, and atomic discovery**

  `saveConnection` derives columns from scope and encrypts only a non-empty replacement. Both create and edit go through `create_mcp_connection`/`update_mcp_connection` on the request-scoped client; there is no direct table insert. It returns `{ id }` and no credential fields.

  `checkConnection` sanitizes gateway metadata before persistence and returns a generic UI error. `discoverConnectionTools` first requires a healthy connection, validates the entire gateway result in memory, then invokes one atomic `replace_mcp_discovery` RPC. On failure it does not deactivate or replace existing tools.

  Map errors through fixed codes:

  ```ts
  const publicMcpErrors = {
    MCP_CONNECTION_NOT_FOUND: "Koneksi MCP tidak ditemukan.",
    MCP_QUALIFIED_NAME_COLLISION: "Nama tool aktif sudah digunakan.",
    MCP_DISCOVERY_FAILED: "Discovery MCP gagal. Coba lagi.",
    MCP_HEALTH_FAILED: "Pemeriksaan kesehatan gagal. Coba lagi.",
    MCP_SCOPE_FORBIDDEN: "Koneksi MCP tidak ditemukan.",
  } as const;
  ```

- [ ] **Step 5: Implement activation, deletion, and shared action orchestration**

  `setToolActive` calls only `set_mcp_tool_active`; enabling checks connection health and global qualified-name uniqueness in the transaction. `deleteConnection` calls only `delete_mcp_connection`, which deletes its tools by foreign key and writes a sanitized impact count to audit.

  `action-service.ts` validates IDs and form inputs, creates idempotency keys for test mutations, and returns revalidation paths derived from `scopeBasePath(scope) + "/mcp"`.

  Keep the PPID adapter sync API institution-specific, but add `institutionSlug: string` to `syncPpidAdapterConnection` input, construct `institutionScope({ institutionId, institutionSlug })` at its boundary, and inject the same authenticated bootstrap client used for Skill lifecycle. Update sandbox production adapters to pass an explicit institution scope to administrative `testTool`; runtime calls use Task 9's qualified-name API.

- [ ] **Step 6: Make list/detail queries generic**

  Change port/query signatures from `institutionId` to `scope`. Include inactive tools in detail so the UI can activate them. Add `qualifiedName` to tool DTOs and `ownerScope` only to server DTOs where needed; do not add encrypted credential columns to any DTO.

- [ ] **Step 7: Run MCP unit, integration, and type tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/mcp-scope-service.test.ts tests/unit/mcp-service.test.ts tests/unit/mcp-actions.test.ts tests/unit/mcp-queries.test.ts tests/unit/mcp-sanitize.test.ts tests/unit/mcp-crypto.test.ts tests/unit/mcp-remote-recovery.test.ts tests/unit/mcp-admin-service.test.ts tests/unit/mcp-connection-edit-invalidation.test.ts tests/unit/bootstrap-ppid-mvp.test.ts tests/unit/sandbox-production.test.ts
  npm run test:integration -- tests/integration/security-boundaries.test.ts
  npm run typecheck
  ```

  Expected: both owner scopes PASS; blank credential preserves ciphertext; no secret appears in serialized results/errors/audit; discovery failure preserves prior rows; activation collision is sanitized; delete is scope-bound.

- [ ] **Step 8: Commit the shared MCP service**

  ```bash
  git status --short
  git add systems/platform/web/lib/mcp systems/platform/web/lib/sandbox/production.ts systems/platform/web/scripts/bootstrap-ppid-mvp.ts systems/platform/web/tests/unit/mcp-scope-service.test.ts systems/platform/web/tests/unit/mcp-service.test.ts systems/platform/web/tests/unit/mcp-actions.test.ts systems/platform/web/tests/unit/mcp-queries.test.ts systems/platform/web/tests/unit/mcp-sanitize.test.ts systems/platform/web/tests/unit/mcp-admin-service.test.ts systems/platform/web/tests/unit/mcp-connection-edit-invalidation.test.ts systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts systems/platform/web/tests/unit/sandbox-production.test.ts
  git commit -m "refactor(mcp): share administration across scopes"
  ```

---

### Task 7: Bind the shared MCP product to platform and workspace routes

**Files:**

- Create: `systems/platform/web/app/(management)/platform/mcp/actions.ts`
- Create: `systems/platform/web/app/(management)/platform/mcp/page.tsx`
- Create: `systems/platform/web/app/(management)/platform/mcp/[connectionId]/page.tsx`
- Modify: workspace MCP route files listed in File Structure
- Modify: `systems/platform/web/components/mcp/mcp-collection.tsx`
- Modify: `systems/platform/web/components/mcp/connection-table.tsx`
- Modify: `systems/platform/web/components/mcp/connection-detail-sections.tsx`
- Modify: `systems/platform/web/components/mcp/tool-table.tsx`
- Modify: `systems/platform/web/tests/components/mcp-connection-table.test.tsx`

**Interfaces:**

- Consumes: Task 6 action service/query/detail APIs.
- Produces `/platform/mcp`, `/platform/mcp/{connectionId}`, generic `McpCollection.basePath`, tool activation callbacks, and confirmed connection deletion.

- [ ] **Step 1: Write failing shared-component tests**

  Render the collection with:

  ```tsx
  <McpCollection
    page={page}
    basePath="/platform/mcp"
    search=""
  />
  ```

  Assert the manage link is `/platform/mcp/{connectionId}`. Render `ToolTable` with one inactive tool and assert the accessible `Switch` named `Aktifkan search` calls `onSetActive(toolId, true)`. Render the detail deletion `AlertDialog` and assert it lists the discovered-tool count and requires the explicit destructive confirmation button.

- [ ] **Step 2: Run component tests and verify failures**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/mcp-connection-table.test.tsx tests/components/mcp-connection-form.test.tsx
  ```

  Expected: FAIL because MCP components still construct workspace URLs and do not expose activation/deletion.

- [ ] **Step 3: Make MCP components route-agnostic**

  Replace `institutionSlug` props with `basePath`. Render all discovered tools, their qualified names, active state, input schema, test action, and an accessible `Switch` enable/disable action. Connection deletion uses `AlertDialog` with:

  - connection name;
  - number of tools that will be removed;
  - statement that runtime loses active tools immediately;
  - `Batal` and `Hapus koneksi` controls.

- [ ] **Step 4: Implement Platform Admin action wrappers**

  Each wrapper calls `requirePlatformAdmin()`, builds `{ actorId, scope: platformScope() }`, invokes Task 6's shared action, and revalidates `/platform/mcp` plus the affected detail. The browser never supplies `ownerScope` or `institutionId`.

- [ ] **Step 5: Implement platform list/detail pages**

  Reuse the workspace page composition with:

  ```tsx
  <McpCollection page={page} basePath="/platform/mcp" ... />
  ```

  The detail page returns `notFound()` for malformed, absent, or institution-owned IDs. It offers edit, health, retry/discovery, schema display, test, activate/deactivate, and confirmed delete. Its edit form receives only `credentialStored: boolean`, never credential bytes.

- [ ] **Step 6: Rebind workspace routes to institution scope**

  Workspace wrappers construct scope from membership and pass `basePath={`/workspace/${membership.institutionSlug}/mcp`}`. Preserve existing route URLs and product copy except remove the obsolete phrase `petakan ke skill` because mappings no longer exist.

- [ ] **Step 7: Run route/component/accessibility tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/components/mcp-connection-table.test.tsx tests/components/mcp-connection-form.test.tsx tests/components/admin-shell.test.tsx tests/unit/mcp-actions.test.ts
  npm run typecheck
  ```

  Expected: platform and workspace links/actions PASS, inactive tools are manageable, deletion is confirmed, and credential values do not appear in rendered markup.

- [ ] **Step 8: Commit the platform MCP routes**

  ```bash
  git status --short
  git add 'systems/platform/web/app/(management)/platform/mcp' 'systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp' systems/platform/web/components/mcp systems/platform/web/tests/components/mcp-connection-table.test.tsx
  git commit -m "feat(platform): add central MCP administration"
  ```

---

### Task 8: Make the Skill Studio MCP reference panel scope-local and non-blocking

**Files:**

- Modify: `systems/platform/web/lib/skills/mcp-reference.ts`
- Modify: platform and workspace Skill actions/new/edit pages
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`
- Modify: `systems/platform/web/tests/unit/skill-mcp-reference.test.ts`
- Modify: `systems/platform/web/tests/components/mcp-reference-panel.test.tsx`
- Modify: `systems/platform/web/tests/components/skill-studio.test.tsx`

**Interfaces:**

- Consumes: `ResourceScope` and authenticated actor ID.
- Produces `queryMcpReference(scope, actorId): Promise<McpReferenceConnection[]>` and scope-bound refresh callbacks.

- [ ] **Step 1: Write failing platform/institution filtering and failure-isolation tests**

  ```ts
  it("queries only platform connections for a platform editor", async () => {
    await queryMcpReference({ kind: "platform" }, platformAdminId);
    expect(connectionQuery.eq).toHaveBeenCalledWith("owner_scope", "platform");
    expect(connectionQuery.is).toHaveBeenCalledWith("institution_id", null);
  });

  it("queries only the active institution for an institution editor", async () => {
    await queryMcpReference({
      kind: "institution",
      institutionId,
      institutionSlug: "dinkes",
    }, institutionAdminId);
    expect(connectionQuery.eq).toHaveBeenCalledWith("owner_scope", "institution");
    expect(connectionQuery.eq).toHaveBeenCalledWith("institution_id", institutionId);
  });

  it("keeps save enabled when MCP reference loading fails", async () => {
    render(<SkillStudio {...props} mcpReferenceError="Referensi MCP tidak tersedia." />);
    expect(screen.getByRole("button", { name: "Simpan" })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Referensi MCP tidak tersedia.");
  });
  ```

- [ ] **Step 2: Run the tests and verify they fail**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/skill-mcp-reference.test.ts tests/components/mcp-reference-panel.test.tsx tests/components/skill-studio.test.tsx
  ```

  Expected: FAIL because the query requires an institution ID and platform Studio is not wired to the panel.

- [ ] **Step 3: Implement explicit parent-scope filtering**

  `queryMcpReference` first verifies the actor for the supplied scope, then filters `mcp_connections` by both ownership columns. It loads only tools whose `connection_id` belongs to those connections and returns only active tool metadata. It must not select credential columns or mutate any record.

- [ ] **Step 4: Bind both editors and isolate errors**

  Platform and workspace new/edit pages load Studio state and references with `Promise.all`. Catch only the reference promise:

  ```ts
  const mcpPromise = queryMcpReference(scope, actor.id)
    .then((connections) => ({ connections, error: null }))
    .catch(() => ({
      connections: [],
      error: "Referensi MCP tidak tersedia. Editor tetap dapat digunakan.",
    }));
  ```

  A refresh callback uses the same trusted server scope. Reference failure never changes validation, dirty state, import state, AI state, or save availability.

- [ ] **Step 5: Run focused tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/skill-mcp-reference.test.ts tests/components/mcp-reference-panel.test.tsx tests/components/skill-studio.test.tsx
  npm run typecheck
  ```

  Expected: platform never sees institution MCP, institution never sees platform/other-institution MCP, and failure leaves edit/validate/save usable.

- [ ] **Step 6: Commit scope-local references**

  ```bash
  git status --short
  git add systems/platform/web/lib/skills/mcp-reference.ts 'systems/platform/web/app/(management)/platform/skills' 'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills' systems/platform/web/components/skill-studio/skill-studio.tsx systems/platform/web/tests/unit/skill-mcp-reference.test.ts systems/platform/web/tests/components/mcp-reference-panel.test.tsx systems/platform/web/tests/components/skill-studio.test.tsx
  git commit -m "feat(skills): scope MCP authoring references"
  ```

---

### Task 9: Keep runtime global and execute MCP tools by qualified name

**Files:**

- Modify: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Modify: `systems/platform/web/lib/gov-agent/runtime-mcp.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/tests/unit/live-agent.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-runtime-mcp.test.ts`
- Modify: `systems/platform/web/tests/integration/live-agent-runtime.test.ts`

**Interfaces:**

- Consumes: `mcp_tools.qualified_name`, `mcp_connections.owner_scope`, global published Skill query.
- Produces runtime tools with `{ name, runtimeName: qualifiedName, ownerScope, institutionId }` and `callRuntimeMcpTool({ qualifiedName, ... })`.

- [ ] **Step 1: Write failing global runtime tests**

  ```ts
  it("loads published Skills from platform and institution scopes", async () => {
    const live = await loadLiveGovAgent(null, GLOBAL_AGENT_ID);
    expect(live.skills.map((skill) => skill.id)).toEqual([
      platformPublishedSkillId,
      institutionPublishedSkillId,
    ]);
  });

  it("loads active healthy tools from both scopes with qualified names", async () => {
    const live = await loadLiveGovAgent(null, GLOBAL_AGENT_ID);
    expect(live.tools.map((tool) => tool.runtimeName)).toEqual([
      "platform/search",
      "dinkes/search",
    ]);
  });

  it("excludes unhealthy and inactive tools only", async () => {
    const live = await loadLiveGovAgent(null, GLOBAL_AGENT_ID);
    expect(live.tools).not.toContainEqual(
      expect.objectContaining({ runtimeName: "platform/unhealthy" }),
    );
    expect(live.tools).not.toContainEqual(
      expect.objectContaining({ runtimeName: "dinkes/inactive" }),
    );
  });
  ```

  Update runtime dispatch tests to assert the service receives `qualifiedName: "platform/search"` and no institution filter.

- [ ] **Step 2: Run runtime tests and verify failures**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/live-agent.test.ts tests/unit/gov-agent-runtime-mcp.test.ts
  npm run test:integration -- tests/integration/live-agent-runtime.test.ts
  ```

  Expected: FAIL because platform MCP rows are filtered out by active institution IDs and execution resolves raw tool names within one institution.

- [ ] **Step 3: Load runtime resources without owner-scope filtering**

  Keep the Skill query exactly global: `publication_status = published`, `archived_at is null`, no `owner_scope` predicate.

  Tool query selects:

  ```ts
  "id, connection_id, name, qualified_name, description, input_schema, capability_metadata, is_active, mcp_connections!inner(owner_scope,institution_id,status)"
  ```

  Filter only `is_active` and `mcp_connections.status === "healthy"`. Do not require an institution ID for platform rows. Map `ownerScope` and nullable `institutionId` from the joined connection, and map `runtimeName` directly from stored `qualified_name`.

- [ ] **Step 4: Resolve and invoke tools by globally unique qualified name**

  Replace `RuntimeToolInput.institutionId` and `toolName` with:

  ```ts
  type RuntimeToolInput = {
    qualifiedName: string;
    input: unknown;
    mutation: boolean;
    confirmed: boolean;
    idempotencyKey?: string;
  };
  ```

  Query `.eq("qualified_name", input.qualifiedName).eq("is_active", true)` and join a healthy connection. Keep input-schema validation, mutation classification, confirmation, idempotency, structured-result parsing, and ambiguous-result handling unchanged. Never retry an unknown mutation.

- [ ] **Step 5: Run runtime regression tests**

  ```bash
  cd systems/platform/web
  npm test -- tests/unit/live-agent.test.ts tests/unit/gov-agent-runtime-mcp.test.ts tests/unit/gov-agent-workflow.test.ts tests/unit/mcp-service.test.ts
  npm run test:integration -- tests/integration/live-agent-runtime.test.ts
  npm run typecheck
  ```

  Expected: platform and institution Skills/tools are available on the next load/turn; unhealthy/inactive tools are unavailable; same raw name in two namespaces dispatches correctly; mutation safeguards still PASS.

- [ ] **Step 6: Commit global runtime behavior**

  ```bash
  git status --short
  git add systems/platform/web/lib/gov-agent/live-agent.ts systems/platform/web/lib/gov-agent/runtime-mcp.ts systems/platform/web/lib/mcp/service.ts systems/platform/web/tests/unit/live-agent.test.ts systems/platform/web/tests/unit/gov-agent-runtime-mcp.test.ts systems/platform/web/tests/integration/live-agent-runtime.test.ts
  git commit -m "feat(runtime): load scoped resources globally"
  ```

---

### Task 10: Roll out to the linked project and prove cross-scope behavior

**Files:**

- Create: `systems/platform/web/tests/integration/platform-resource-scope.test.ts`
- Create: `systems/platform/web/tests/e2e/platform-skills-mcp.spec.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Modify: `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`
- Modify: `systems/platform/web/tests/e2e/agent-management.spec.ts`
- Modify: integration tests listed in File Structure

**Interfaces:**

- Consumes: complete database, service, route, UI, and runtime behavior from Tasks 3–9.
- Produces the applied linked migration, reusable platform Skill/MCP fixtures, and acceptance coverage for every cross-scope boundary.

- [ ] **Step 1: Extend fixtures with recoverable platform resources**

  Add fixture methods:

  ```ts
  createPlatformSkill(input: {
    name: string;
    published: boolean;
  }): Promise<{ skillId: string; revisionId: string; storagePrefix: string }>;

  createMcpConnection(input: {
    scope: ResourceScope;
    name: string;
    status: "healthy" | "unhealthy";
    tools: Array<{ name: string; active: boolean; readOnly: boolean }>;
  }): Promise<{ connectionId: string; toolIds: string[] }>;
  ```

  Track created platform Skill IDs, MCP connection IDs, and exact Storage prefixes. Cleanup deletes only tracked UUID rows and validated prefixes (`platform/{skillId}` or `{institutionId}/{skillId}`), verifies they are gone, and never recursively deletes `platform`, a whole institution namespace, the bucket, or an unvalidated path.

- [ ] **Step 2: Write hosted integration tests**

  Cover:

  - valid/invalid ownership shapes;
  - platform lifecycle including immutable revision, published save, archive/restore, hard delete, and retryable cleanup;
  - platform MCP create/edit with blank credential, health, complete discovery, activation collision, deactivate, and delete;
  - Platform Admin cross-scope ID denial;
  - institution admin denial for platform and other institution;
  - positive/negative RLS and function grants;
  - credential columns unreadable by client roles;
  - platform audit `institution_id = null`, owner scope metadata, and redaction;
  - reference panel scope locality;
  - global runtime query returning all scopes.

- [ ] **Step 3: Reconfirm drift, dry-run, and apply the linked migration**

  From `systems/platform/web`, rerun the Task 2 migration lists and relevant read-only catalog queries. Expected: hosted state still equals the captured baseline and `*_platform_central_skills_mcp_scope.sql` is the only unapplied local migration.

  Use the exact flags confirmed by the installed CLI:

  ```bash
  supabase db push --linked --dry-run
  supabase db push --linked
  supabase migration list --local
  supabase migration list --linked
  ```

  Expected: dry-run lists only the central-scope migration, push applies it once, and local/linked histories match afterward. Stop before push if drift exists. Do not use Dashboard SQL Editor or direct untracked DDL.

- [ ] **Step 4: Run hosted integration tests and verify they pass before E2E**

  With the explicit confirmed non-production target flags already used by this repository:

  ```bash
  cd systems/platform/web
  npm run test:integration -- tests/integration/platform-resource-scope.test.ts tests/integration/unified-skill-lifecycle.test.ts tests/integration/live-agent-runtime.test.ts tests/integration/management-collections.test.ts tests/integration/rls.test.ts tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
  ```

  Expected: all tests PASS; skips are allowed only when the repository's explicit hosted-test gate is false, never because an assertion was removed.

- [ ] **Step 5: Write the Platform Admin E2E journey**

  The journey must:

  1. sign in as Platform Admin;
  2. verify sidebar order and `/platform` still lists institutions;
  3. open empty `/platform/skills`, create/import `SKILL.md`, validate, save, publish, edit while published, duplicate, archive, restore, and hard delete;
  4. create `/platform/mcp`, leave stored credential blank on edit, health check, discover, inspect schema, activate/deactivate, and delete with impact confirmation;
  5. verify cross-scope detail IDs return not-found;
  6. verify platform panel excludes institution MCP and institution panel excludes platform MCP;
  7. run one institution Skill using a platform MCP tool and one platform Skill using an institution MCP tool;
  8. force AI/reference/health/discovery failures and verify manual edit, validation, save, and the last complete MCP configuration remain available;
  9. trigger an optimistic-lock conflict and verify reload plus local-change reapplication;
  10. rerun the existing workspace Skill and MCP lifecycle regression.

- [ ] **Step 6: Run targeted E2E and accessibility tests**

  ```bash
  cd systems/platform/web
  npm run test:e2e -- tests/e2e/platform-skills-mcp.spec.ts tests/e2e/agent-skill-studio.spec.ts tests/e2e/agent-management.spec.ts tests/e2e/management-accessibility.spec.ts
  ```

  Expected: desktop Chromium journeys PASS with no uncaught browser console errors, credential strings, scope leaks, or axe violations in the new routes.

- [ ] **Step 7: Commit acceptance coverage**

  ```bash
  git status --short
  git add systems/platform/web/tests/integration systems/platform/web/tests/e2e/platform-skills-mcp.spec.ts systems/platform/web/tests/e2e/agent-skill-studio.spec.ts systems/platform/web/tests/e2e/agent-management.spec.ts systems/platform/web/tests/e2e/helpers/platform-fixture.ts
  git commit -m "test(platform): cover central Skill and MCP scopes"
  ```

---

### Task 11: Verify the hosted rollout, regenerate linked types, and close quality gates

**Files:**

- Modify generated: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `docs/operations/agent-skill-studio.md`
- Modify: `docs/operations/agent-management-local.md`
- Create: `docs/superpowers/evidence/2026-07-27-platform-central-skills-mcp-verification.md`

**Interfaces:**

- Consumes: all implementation commits and the linked hosted baseline.
- Produces: verified hosted migration, matching local/linked history, current linked-generated types, resolved advisor findings, operational recovery notes, and final verification evidence.

- [ ] **Step 1: Reconfirm the applied migration and linked history**

  ```bash
  cd systems/platform/web
  supabase --version
  supabase db push --help
  supabase db query --help
  supabase db advisors --help
  supabase migration list --local
  supabase migration list --linked
  supabase db push --linked --dry-run
  ```

  Expected: local and linked histories match and include the central-scope migration. `supabase db push --linked --dry-run` reports no pending migration. If history differs, stop and reconcile rather than applying another copy.

- [ ] **Step 2: Run hosted post-migration SQL verification**

  Using verified `supabase db query` syntax, run transactions that prove:

  - platform and institution ownership rows live;
  - mixed ownership rows throw constraint violations;
  - platform/institution/other-institution RPC isolation;
  - complete platform Skill and MCP lifecycles;
  - active qualified collision rejection;
  - credential denial for client roles;
  - platform audit with null institution;
  - platform cleanup job claim/fail/retry/complete;
  - global runtime query returns all owner scopes.

  Roll back verification fixtures or delete only their exact tracked UUIDs and Storage prefixes. Re-query afterward to prove cleanup completed.

- [ ] **Step 3: Run advisors and resolve scoped findings**

  Run the exact security and performance advisor commands from CLI help. Any new missing RLS, broad grant, unsafe function/view, unindexed foreign key, or slow owner predicate is fixed in a new CLI-generated follow-up migration; repeat dry-run, push, verification, and advisors until no unresolved in-scope findings remain.

- [ ] **Step 4: Regenerate TypeScript types from linked hosted schema**

  Use the exact flags from `supabase gen types --help`; for the current supported syntax:

  ```bash
  supabase gen types typescript --linked --schema public > lib/supabase/database.types.ts
  ```

  Verify the generated file contains `mcp_connections.owner_scope`, nullable `mcp_connections.institution_id`, no `mcp_tools.institution_id`, `mcp_tools.qualified_name`, and the exact scope-aware RPC signatures.

- [ ] **Step 5: Update operations documents**

  Document:

  - platform and workspace ownership model;
  - platform routes and compatibility workspace Skill route;
  - exact Skill Storage namespaces;
  - blank-credential preservation and rotation;
  - health/discovery retry without partial activation;
  - qualified tool naming;
  - reference-panel locality versus global runtime;
  - optimistic-lock recovery;
  - hard-delete cleanup retry;
  - CLI-only hosted rollout, advisor, and evidence procedure.

- [ ] **Step 6: Run the full quality matrix**

  ```bash
  cd systems/platform/web
  npm run lint
  npm run typecheck
  npm test
  npm run test:integration
  npm run test:acceptance
  npm run test:e2e -- tests/e2e/platform-skills-mcp.spec.ts tests/e2e/agent-skill-studio.spec.ts tests/e2e/agent-management.spec.ts tests/e2e/management-accessibility.spec.ts
  npm run build
  ```

  Expected: every command exits 0. Record exact pass counts and any explicitly gated skips.

- [ ] **Step 7: Verify migration parity and write final evidence**

  ```bash
  supabase migration list --local
  supabase migration list --linked
  git diff --check
  git status --short
  ```

  The verification document must include:

  ```markdown
  # Platform Central Skills and MCP Verification

  ## Applied migrations and local/linked parity
  ## Hosted ownership and cross-scope denial
  ## Skill lifecycle and Storage cleanup
  ## MCP credential redaction, health, discovery, activation, and deletion
  ## Qualified-name collision and global runtime
  ## RLS, grants, audit, and advisors
  ## Generated TypeScript types
  ## Lint, typecheck, tests, E2E, and production build
  ## Remaining known limitations
  ```

  `Remaining known limitations` must state that platform Knowledge and a central audit UI remain out of scope; it must not hide failures or unresolved advisor findings.

- [ ] **Step 8: Commit generated types, operations, and verification**

  ```bash
  git status --short
  git add systems/platform/web/lib/supabase/database.types.ts docs/operations/agent-skill-studio.md docs/operations/agent-management-local.md docs/superpowers/evidence/2026-07-27-platform-central-skills-mcp-verification.md systems/platform/web/supabase/migrations
  git commit -m "docs(platform): verify central Skill and MCP rollout"
  ```
