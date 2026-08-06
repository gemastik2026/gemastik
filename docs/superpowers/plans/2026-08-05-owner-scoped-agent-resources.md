# Owner-Scoped Agent Resources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Skills, MCP connections, Knowledge, and Web Scraping administratively owned by Platform or one institution while keeping exactly one global runtime Agent that aggregates every eligible published resource.

**Architecture:** A server-only ManagementActorContext is derived from verified Platform Admin or active institution-admin membership. Skills and MCP retain owner columns; Knowledge and Web Scraping derive ownership from an owner-scoped Knowledge Space and every child row carries only knowledge_space_id. Platform reads and mutations resolve actual target ownership, workspace reads and mutations use the exact verified institution, and runtime aggregates Platform resources plus resources owned by active institutions.

**Tech Stack:** Next.js App Router, React 19, TypeScript, Supabase Postgres/RLS/RPC/Storage, existing Knowledge and Web Scraping workers, LightRAG, Vitest, pgTAP/Supabase SQL tests, and Playwright.

## Global Constraints

- Exactly one global Agent; no extra Agents, assignments, ACL/sharing, owner transfer, or citizen-selected institution/workspace.
- ResourceScope remains a closed Platform-or-institution union and never gains an all member.
- Platform Admins may inspect and mutate every owner; Platform creation and duplication always create Platform-owned resources.
- Institution Admins may inspect and mutate only resources owned by their own active institution.
- Browser input cannot supply role, owner, institution ID, Knowledge Space ID, or authorization claims.
- Skills source ownership only from skills.owner_scope and skills.institution_id; package, revision, file, upload, and cleanup ownership is inherited and immutable.
- MCP source ownership only from mcp_connections.owner_scope and mcp_connections.institution_id; tools inherit connection ownership and connection_id is immutable.
- Knowledge has exactly one Platform Space and at most one Space per institution; institution deletion is restricted.
- Every production Knowledge and Web Scraping row has required knowledge_space_id and no child owner duplicate.
- Inactive-institution resources remain stored and Platform-visible but leave runtime, selectors, and workspace results; reactivation restores eligibility.
- Runtime requires published, non-archived, non-system Skills; active tools on healthy connections; and serving Knowledge mappings with valid source, revision, Space, and institution status.
- MCP names remain platform/tool-name or institution-slug/tool-name. One unhealthy connection removes only its tools.
- Storage is private and uses platform or institutionId prefixes. There is no global prefix or global fallback.
- Signed URLs require server-side owner authorization. Credentials never reach browser DTOs, audits, logs, or unsanitized errors.
- Required mutation audit is owner-aware and fails the mutation closed when it cannot commit.
- Parent/child mismatch, owner changes, stale optimistic versions, non-serving citations, inactive owners, and ambiguous remote MCP mutations fail closed.
- Destructive cutover deletes old global Knowledge/Web Scraping rows, Storage objects, LightRAG documents, remote parse jobs, and related audit rows. It has no export, backup, compatibility period, backfill, or old-global fallback.
- Workers stop before purge and restart only after schema, Storage, LightRAG, code-scan, and synthetic smoke verification.
- Existing migration history is immutable; the new forward migration requires empty affected tables.
- Do not add dependencies; preserve existing Indonesian portal copy and citizen citation format.

---

## Scope and sequencing

This is one coordinated plan because database RPCs, portals, workers, Storage, LightRAG, and the single runtime Agent must enforce the same owner decision. Tasks are independently testable, but production order is shared contracts, database/RPCs, domain services, workers/runtime, portals, hardening, cutover, and final acceptance.

Create an isolated worktree with superpowers:using-git-worktrees when implementation begins. This plan-writing task does not create one.

## File map

- Shared: systems/platform/web/lib/resources/scope.ts, new lib/resources/management-context.ts, lib/auth/access.ts, lib/api/auth.ts.
- Database: systems/platform/web/supabase/migrations/20260805100000_owner_scoped_agent_resources.sql, supabase/tests/owner_scoped_agent_resources.test.sql, lib/supabase/database.types.ts.
- Skills: systems/platform/web/lib/skills, lib/agents/service.ts, app/(management)/platform/skills, app/(management)/workspace/[institutionSlug]/agent.
- MCP: systems/platform/web/lib/mcp, lib/skills/mcp-reference.ts, app/(management)/platform/mcp, app/(management)/workspace/[institutionSlug]/mcp.
- Knowledge and LightRAG: systems/platform/web/lib/knowledge, lib/lightrag, lib/skill-creator/knowledge.ts.
- Web Scraping: systems/platform/web/lib/web-scraping, worker/knowledge-worker.ts, worker/scraping-worker.ts.
- Portals and APIs: systems/platform/web/components/admin, components/agents, components/mcp, components/knowledge, components/web-scraping, app/(management), app/api.
- Runtime and hardening: systems/platform/web/lib/gov-agent, lib/audit, lib/institutions/service.ts.
- Release: systems/platform/web/scripts, docs/operations, docs/quality, tests/security, tests/integration, tests/acceptance, tests/e2e.

### Task 1: Establish trusted management and owner contracts

**Files:**

- Modify: systems/platform/web/lib/resources/scope.ts
- Create: systems/platform/web/lib/resources/management-context.ts
- Modify: systems/platform/web/lib/auth/access.ts
- Modify: systems/platform/web/lib/api/auth.ts
- Modify: systems/platform/web/lib/skills/types.ts
- Modify: systems/platform/web/lib/mcp/types.ts
- Create: systems/platform/web/tests/unit/management-context.test.ts
- Create: systems/platform/web/tests/security/owner-scoped-management.test.ts

**Interfaces:**

- Consumes VerifiedActor, AuthorizedInstitutionAdmin, authorizePlatform(), authorizeInstitutionAdmin(), and ResourceScope.
- Produces trusted ManagementActorContext, ResourceOwnerSummary, ResourceOwnerFilter, canManageOwner(), resolveResourceOwnerFilter(), and resolveTargetOwner().
- Client DTOs may contain owner display data but never trusted context.

- [ ] Write failing tests for Platform context, institution context, disabled actor, inactive membership/institution, mismatched slug, fake browser context, and foreign-ID non-leakage.

    const platform = createPlatformManagementContext(platformActor);
    expect(platform).toEqual({
      kind: "platform_admin",
      actorId: platformActor.id,
      createScope: { kind: "platform" },
    });

    const workspace = createInstitutionManagementContext(
      { actor: institutionActor, membership: activeMembership },
      "alpha",
    );
    expect(workspace).toEqual({
      kind: "institution_admin",
      actorId: institutionActor.id,
      scope: {
        kind: "institution",
        institutionId: activeMembership.institutionId,
        institutionSlug: "alpha",
      },
    });

- [ ] Define the closed types.

    export type ManagementActorContext =
      | {
          kind: "platform_admin";
          actorId: string;
          createScope: Extract<ResourceScope, { kind: "platform" }>;
        }
      | {
          kind: "institution_admin";
          actorId: string;
          scope: Extract<ResourceScope, { kind: "institution" }>;
        };

    export type ResourceOwnerSummary = {
      ownerScope: ResourceOwnerScope;
      institutionId: string | null;
      institutionSlug: string | null;
      institutionName: string | null;
      institutionStatus: "active" | "inactive" | null;
    };

    export type ResourceOwnerFilter =
      | { kind: "all" }
      | { kind: "platform" }
      | { kind: "institution"; institutionId: string };

- [ ] Implement server-only constructors using authorization results; freeze and brand trusted objects with WeakSet; reject a route slug that differs from verified membership.

- [ ] Make API auth adapters derive context from the verified actor and ignore owner, role, and institution fields in request JSON.

- [ ] Implement canManageOwner() so Platform can manage either owner and institution Admin can manage only its institution.

    export function canManageOwner(
      context: ManagementActorContext,
      owner: ResourceOwnerSummary,
    ): boolean {
      return context.kind === "platform_admin"
        || (
          owner.ownerScope === "institution"
          && owner.institutionId === context.scope.institutionId
        );
    }

- [ ] Run:

    cd systems/platform/web
    npx vitest run tests/unit/management-context.test.ts tests/security/owner-scoped-management.test.ts
    npm run typecheck

- [ ] Commit with feat: add trusted management owner context.

### Task 2: Install the owner-scoped database and RPC boundary

**Files:**

- Create: systems/platform/web/supabase/migrations/20260805100000_owner_scoped_agent_resources.sql
- Create: systems/platform/web/supabase/tests/owner_scoped_agent_resources.test.sql
- Modify: systems/platform/web/supabase/tests/global_knowledge_space.test.sql
- Modify: systems/platform/web/supabase/tests/platform_central_skills_mcp_scope.test.sql
- Modify: systems/platform/web/supabase/tests/web_scrape_jobs.test.sql
- Regenerate: systems/platform/web/lib/supabase/database.types.ts
- Modify: systems/platform/web/lib/audit/service.ts
- Replace: systems/platform/web/lib/audit/global-append.ts
- Modify: systems/platform/web/lib/audit/sanitize.ts
- Modify: systems/platform/web/tests/integration/migration-contract.test.ts
- Modify: systems/platform/web/tests/integration/rls.test.ts
- Modify: systems/platform/web/tests/integration/security-boundaries.test.ts
- Modify: systems/platform/web/tests/integration/storage.test.ts

**Interfaces:**

- Consumes migrations through 20260804120000_rename_global_agent_bojonegoro.sql, including the current text global Space.
- Produces UUID Knowledge Spaces, owner constraints, composite same-Space FKs, immutable ownership, revised actor RPCs, private grants, Storage policies, atomic audit, and generated types.
- Requires the cutover to empty affected tables before schema replacement.

- [ ] Write pgTAP assertions for one Platform Space, at-most-one institution Space, owner shape, required UUID knowledge_space_id, no Knowledge/Web Scraping child institution_id, same-Space FKs, immutable owner, and privilege denial.

    select is(
      (select count(*)::int
       from public.knowledge_spaces
       where owner_scope = 'platform' and institution_id is null),
      1,
      'one platform space exists'
    );

    select ok(
      not exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name in (
            'knowledge_sources', 'knowledge_source_revisions',
            'knowledge_chunks', 'knowledge_jobs', 'knowledge_upload_batches',
            'knowledge_parse_drafts', 'knowledge_indexed_documents',
            'knowledge_publication_jobs', 'lightrag_document_mappings',
            'lightrag_reindex_campaigns', 'lightrag_reindex_campaign_items',
            'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
            'web_scrape_item_revisions', 'web_scrape_result_artifacts',
            'web_scrape_map_selections', 'web_scrape_idempotency_keys',
            'web_scrape_workers'
          )
          and column_name = 'institution_id'
      ),
      'knowledge and scraping children have no owner duplicate'
    );

- [ ] Add a migration precondition over all current Knowledge/Web Scraping tables, the old global Space, active leases, and cutover mode. Raise OWNER_SCOPED_CUTOVER_REQUIRES_EMPTY with table and count when any row remains.

    do $$
    declare
      table_name text;
      row_count bigint;
    begin
      foreach table_name in array array[
        'knowledge_sources', 'knowledge_source_revisions',
        'knowledge_chunks', 'knowledge_jobs', 'knowledge_upload_batches',
        'knowledge_parse_drafts', 'knowledge_indexed_documents',
        'knowledge_publication_jobs', 'lightrag_document_mappings',
        'lightrag_reindex_campaigns', 'lightrag_reindex_campaign_items',
        'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
        'web_scrape_item_revisions', 'web_scrape_result_artifacts',
        'web_scrape_map_selections', 'web_scrape_idempotency_keys',
        'web_scrape_workers'
      ] loop
        execute format('select count(*) from public.%I', table_name)
          into row_count;
        if row_count <> 0 then
          raise exception 'OWNER_SCOPED_CUTOVER_REQUIRES_EMPTY: % has % rows',
            table_name, row_count;
        end if;
      end loop;
    end
    $$;

- [ ] Replace the text singleton with UUID Space ownership and seed Platform.

    create table public.knowledge_spaces (
      id uuid primary key default gen_random_uuid(),
      owner_scope public.skill_owner_scope not null,
      institution_id uuid references public.institutions(id) on delete restrict,
      created_at timestamptz not null default now(),
      constraint knowledge_spaces_owner_shape check (
        (owner_scope = 'platform' and institution_id is null)
        or
        (owner_scope = 'institution' and institution_id is not null)
      )
    );

    create unique index knowledge_spaces_one_platform
      on public.knowledge_spaces (owner_scope)
      where owner_scope = 'platform';

    create unique index knowledge_spaces_one_institution
      on public.knowledge_spaces (institution_id)
      where owner_scope = 'institution';

    insert into public.knowledge_spaces (owner_scope, institution_id)
      values ('platform', null);

- [ ] Recreate uuid not null knowledge_space_id and a Space FK on every affected table. Add composite unique keys on parent IDs and composite FKs for source, revision, job, run, result, artifact, batch, LightRAG, and mapping relationships.

    alter table public.knowledge_sources
      add constraint knowledge_sources_id_space_key
      unique (id, knowledge_space_id);

    alter table public.knowledge_source_revisions
      add constraint knowledge_revisions_source_space_fkey
      foreign key (source_id, knowledge_space_id)
      references public.knowledge_sources (id, knowledge_space_id)
      on delete cascade;

- [ ] Add immutable-owner triggers for Skills, MCP connections, and Knowledge Spaces; retain MCP tool connection_id immutability; make Skill child writes parent-derived and reject mismatched legacy child ownership.

- [ ] Add private resolve_management_owner(actor, portal, context institution ID, context slug) to derive create owner. Recreate Knowledge/Web Scraping actor RPCs without target_institution_id or caller-selected Space.

    create function public.request_knowledge_publication(
      p_actor_id uuid,
      p_portal text,
      p_context_institution_id uuid,
      p_context_institution_slug text,
      p_source_id uuid,
      p_expected_version integer
    )
    returns uuid;

    The target function loads source Space, authorizes Platform against any owner or workspace against exact institution, then updates only same-Space rows.

- [ ] Recreate Skill target lifecycle RPCs and MCP target lifecycle RPCs so target owner is loaded from the row. Create uses derived context; publish/archive/restore/delete/discovery/health/tool activation/test use target IDs only.

- [ ] Move required mutation audit inserts into each RPC transaction. Use actor kind, owner scope, institution ID, portal, crossOwner, object, lifecycle result, and sanitized metadata; append failure rolls back resource mutation.

- [ ] Revoke anonymous/authenticated internal access and reinstall private skill, knowledge-files, and web-scrape-files policies. Reject global/, arbitrary first segments, and prefixes not derived from target row.

- [ ] Test browser spoofing, Platform cross-owner mutation, workspace foreign target, parent/child mismatch, audit failure rollback, direct internal tables/RPCs, and credential redaction.

- [ ] Run:

    cd systems/platform/web
    npx supabase db reset --local
    npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-owner-scoped-database.types.ts
    cp /tmp/gemastik-owner-scoped-database.types.ts lib/supabase/database.types.ts
    npx supabase test db --local
    npx vitest run tests/security/owner-scoped-management.test.ts tests/security/web-scraping-security.test.ts tests/unit/knowledge-service.test.ts tests/unit/mcp-admin-service.test.ts tests/unit/skill-repository-audit.test.ts
    npm run typecheck

- [ ] Commit with feat: enforce owner-aware database and RPCs.

### Task 3: Build the destructive cutover and verifier

**Files:**

- Modify: systems/platform/web/lib/knowledge/cutover.ts
- Create: systems/platform/web/scripts/owner-scoped-resource-cutover.ts
- Create: systems/platform/web/scripts/verify-owner-scoped-resources.ts
- Modify: systems/platform/web/package.json
- Delete: systems/platform/web/scripts/global-knowledge-cutover.ts
- Delete: systems/platform/web/scripts/verify-global-knowledge-cutover.ts
- Modify: systems/platform/web/tests/unit/knowledge-cutover.test.ts
- Create: systems/platform/web/tests/integration/owner-scoped-resource-cutover.test.ts
- Modify: docs/operations/global-knowledge-space-cutover.md
- Modify: docs/quality/global-knowledge-space-acceptance.md

**Interfaces:**

- Produces maintenance, preflight, remote-purge, storage-purge, database-purge, schema-applied, clean-verify, and synthetic-smoke phases.
- Consumes cutover state, LightRAG client, Storage, audit immutability procedure, and current resource table names.
- Unknown remote response, timeout, active lease, non-empty prefix, failed audit purge, or failed verification leaves maintenance mode set.

- [ ] Test ordered checkpoints, failed-phase persistence, delete-plus-NOT_FOUND confirmation, and synthetic smoke requirements.

    await expect(runCutover({
      phase: "remote-purge",
      ports: failingRemoteDeletePorts,
    })).rejects.toThrow("REMOTE_DELETE_NOT_CONFIRMED");

    expect(await ports.readState()).toMatchObject({
      mode: "maintenance",
      checkpoint: "remote-purge",
    });

- [ ] Define OwnerScopedCutoverPhase and OwnerScopedCutoverPorts.

    export const OWNER_SCOPED_CUTOVER_PHASES = [
      "maintenance",
      "preflight",
      "remote-purge",
      "storage-purge",
      "database-purge",
      "schema-applied",
      "clean-verify",
      "synthetic-smoke",
    ] as const;

- [ ] Implement maintenance/preflight: reject mutations and worker claims, stop workers, verify no leases, inventory old global rows, remote jobs, LightRAG mappings, Storage objects, and audit rows.

- [ ] Implement remote purge with delete plus NOT_FOUND confirmation. Purge old global LightRAG documents and remote parse jobs; never purge Skill or MCP resources.

- [ ] Implement Storage/database/audit purge in parent-to-child order, remove relevant audit rows through controlled immutability procedure, and verify every affected table is empty before migration.

- [ ] Implement synthetic smoke after schema-applied: create Platform and institution source/MCP/Skill/Scrape resources, process Knowledge to serving, retrieve through one Agent, promote a scrape result in its job Space, delete smoke resources, and rerun zero-state verification.

- [ ] Replace package commands with resources:cutover and verify:owner-scoped-resources. Run preflight, remote-purge, storage-purge, database-purge, and final clean-verify in that order.

- [ ] Rewrite old global-named operation/acceptance docs to state owner-scoped Spaces, destructive purge, no backup, fail-closed activation, and owner-preserving promotion.

- [ ] Run unit/integration cutover tests and commit with feat: add owner-scoped resource cutover.

### Task 4: Refactor Skills for exact workspace and Platform actual-owner behavior

**Files:**

- Modify: systems/platform/web/lib/skills/types.ts, queries.ts, repository.ts, service.ts, action-service.ts, archive.ts, cleanup.ts, mcp-reference.ts
- Modify: systems/platform/web/lib/agents/service.ts
- Modify: systems/platform/web/app/(management)/platform/skills/page.tsx
- Modify: systems/platform/web/app/(management)/platform/skills/actions.ts
- Modify: systems/platform/web/app/(management)/platform/skills/new/page.tsx
- Modify: systems/platform/web/app/(management)/platform/skills/[skillId]/page.tsx
- Modify: systems/platform/web/app/(management)/platform/skills/[skillId]/download/route.ts
- Modify: systems/platform/web/app/(management)/platform/skills/[skillId]/files/[fileId]/download/route.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/download/route.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/files/[fileId]/download/route.ts
- Modify: tests/unit/skill-scope-service.test.ts, skill-service-lifecycle.test.ts, skill-repository-audit.test.ts, skill-mcp-reference.test.ts
- Modify: tests/components/platform-skills-page.test.tsx, institution-skills-page.test.ts
- Modify: tests/e2e/platform-skills-mcp.spec.ts, agent-skill-studio.spec.ts

**Interfaces:**

- getSkillCollection({ management, ownerFilter }) returns Platform filtered/all or workspace exact Skills with owner summaries.
- getSkillTarget({ management, skillId }) resolves actual owner and target ResourceScope.
- SkillMutationContext carries management and targetScope; create uses management.createScope.
- Platform duplicate of an institution Skill creates a new Platform Skill; workspace duplicate stays institution-owned.

- [ ] Test Platform All/Platform/institution filters, active/inactive labels, workspace isolation, foreign detail 404, Platform target mutation, and duplicate semantics.

    const page = await getSkillCollection({
      management: platformManagement,
      ownerFilter: { kind: "all" },
    });
    expect(page.skills[0].owner.ownerScope).toBe("institution");
    await expect(getSkillTarget({
      management: alphaManagement,
      skillId: betaSkillId,
    })).rejects.toThrow("RESOURCE_NOT_FOUND");

- [ ] Add ResourceOwnerSummary to SkillSummary and use one base relation for owner filter, search, status, cursor, and counts.

    export type SkillCollectionInput = {
      management: ManagementActorContext;
      ownerFilter: ResourceOwnerFilter;
      search?: string;
      cursor: StableCursor | null;
    };

- [ ] Workspace queries constrain agent_id, owner_scope=institution, and verified institution_id. Platform queries join institution name/status and apply owner filter before pagination.

- [ ] Resolve owner before publication, archive, restore, delete, duplicate, package, revision, cleanup, and download. Missing and unauthorized IDs return the same not-found error.

- [ ] Derive create owner from context, remove browser owner fields and isMissingScopedRpc fallback, preserve global Agent ID, and do not add assignment.

- [ ] Make Platform Skill Studio show all permitted MCP/Knowledge references with labels; workspace Studio shows only own references.

- [ ] Run focused Skill tests, components, Playwright, and typecheck.

    cd systems/platform/web
    npx vitest run tests/unit/skill-scope-service.test.ts tests/unit/skill-service-lifecycle.test.ts tests/unit/skill-repository-audit.test.ts tests/unit/skill-mcp-reference.test.ts tests/components/platform-skills-page.test.tsx tests/components/institution-skills-page.test.ts
    npx playwright test tests/e2e/platform-skills-mcp.spec.ts tests/e2e/agent-skill-studio.spec.ts
    npm run typecheck

- [ ] Commit with feat: make skills owner-aware across portals.

### Task 5: Refactor MCP management and runtime execution

**Files:**

- Modify: systems/platform/web/lib/mcp/types.ts, queries.ts, service.ts, action-service.ts
- Modify: systems/platform/web/lib/skills/mcp-reference.ts
- Modify: components/mcp/mcp-collection.tsx, connection-detail-sections.tsx, tool-table.tsx
- Modify: systems/platform/web/app/(management)/platform/mcp/page.tsx
- Modify: systems/platform/web/app/(management)/platform/mcp/actions.ts
- Modify: systems/platform/web/app/(management)/platform/mcp/[connectionId]/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/mcp/[connectionId]/page.tsx
- Modify: tests/unit/mcp-queries.test.ts, mcp-admin-service.test.ts, mcp-scope-service.test.ts, mcp-service.test.ts, mcp-reference-panel.test.tsx
- Modify: tests/components/mcp-connection-table.test.tsx and tests/e2e/platform-skills-mcp.spec.ts

**Interfaces:**

- getMcpConnectionPage({ management, ownerFilter, query }) and getMcpConnectionDetail({ management, connectionId }) return owner labels and no credentials.
- Target mutations resolve owner before update/discovery/active/health/test/delete.
- Workspace selectors return own connections only; Platform selectors return all with labels.
- Runtime requires active tool, healthy connection, and Platform or active-institution owner.

- [ ] Test Platform aggregate/filter, workspace exact list/detail, foreign 404, safe DTOs, inactive exclusion, unhealthy isolation, failed-discovery preservation, and ambiguous remote mutation.

    const page = await getMcpConnectionPage({
      management: platformManagement,
      ownerFilter: { kind: "institution", institutionId: inactiveInstitutionId },
      query: { search: undefined, health: undefined, cursor: null, limit: 25 },
    });
    expect(page.items[0].owner.institutionId).toBe(inactiveInstitutionId);
    expect(JSON.stringify(page.items[0])).not.toContain("credential");

- [ ] Add ResourceOwnerSummary to display types while keeping encrypted fields in McpConnectionSecret.

- [ ] Make one filtered base query drive search, health, cursor, page, and count. Platform filter includes All/Platform/active/inactive institutions.

- [ ] Resolve connection owner before target mutation; create uses management.createScope; tools inherit connection owner.

- [ ] Remove Platform references from workspace selectors; preserve qualified names and active collision constraints.

- [ ] Require institution status in runtime lookup and decrypt credentials only immediately before server-side gateway call.

- [ ] Run focused MCP tests, E2E, and typecheck.

    cd systems/platform/web
    npx vitest run tests/unit/mcp-queries.test.ts tests/unit/mcp-admin-service.test.ts tests/unit/mcp-scope-service.test.ts tests/unit/mcp-service.test.ts tests/unit/mcp-reference-panel.test.tsx tests/components/mcp-connection-table.test.tsx
    npx playwright test tests/e2e/platform-skills-mcp.spec.ts
    npm run typecheck

- [ ] Commit with feat: enforce owner-aware MCP management.

### Task 6: Migrate Knowledge and LightRAG to derived Space ownership

**Files:**

- Modify: systems/platform/web/lib/knowledge/context.ts, access.ts, batches.ts, cache.ts, detail.ts, editing.ts, queries.ts, review.ts, retry.ts, service.ts, snapshots.ts, types.ts
- Modify: systems/platform/web/lib/lightrag/citations.ts, information.ts, keys.ts, lifecycle.ts, reindex-sources.ts
- Modify: systems/platform/web/lib/skill-creator/knowledge.ts
- Modify: tests/unit/knowledge-context.test.ts, knowledge-queries.test.ts, knowledge-service.test.ts, knowledge-review.test.ts, knowledge-editing.test.ts, knowledge-snapshots.test.ts, knowledge-publication.test.ts, lightrag-citations.test.ts
- Modify: tests/integration/knowledge-inline-editing.test.ts, knowledge-item-publication.test.ts, knowledge-parse-review.test.ts

**Interfaces:**

- KnowledgeAuthorizationContext contains trusted ManagementActorContext and portal provenance but no caller-selected spaceId.
- KnowledgeSpace is loaded from the database; institution creation calls ensure_knowledge_space_for_context transactionally; reads may be empty before first create.
- Platform collection accepts ResourceOwnerFilter; workspace collection accepts exact institution context.
- Every source/revision/draft/batch/index/publication/LightRAG/signed URL operation derives Space from context or target parent.

- [ ] Test Platform create, institution Space create/reuse and concurrency, Platform filters, workspace isolation, foreign source 404, and cross-Space child rejection.

    const first = await ensureKnowledgeSpaceForCreate(institutionContext);
    const second = await ensureKnowledgeSpaceForCreate(institutionContext);
    expect(first.id).toBe(second.id);
    expect(first.ownerScope).toBe("institution");

- [ ] Define server-only Space and context types.

    export type KnowledgeSpace = {
      id: string;
      ownerScope: "platform" | "institution";
      institutionId: string | null;
      institutionSlug: string | null;
      institutionName: string | null;
      institutionStatus: "active" | "inactive" | null;
    };

    export type KnowledgeAuthorizationContext = {
      actorId: string;
      portal: "platform" | "workspace";
      management: ManagementActorContext;
      contextInstitutionId: string | null;
      contextInstitutionSlug: string | null;
    };

- [ ] Implement findKnowledgeSpaceForScope(), loadKnowledgeSpaceForResource(), and ensureKnowledgeSpaceForCreate(); handle institution unique conflict by loading existing Space.

- [ ] Refactor access/list/detail/batch/review/publication/original/signed URL paths to compare target Space with management context. Foreign and missing targets return not-found.

- [ ] Return owner labels on Platform items and apply owner filter/status/search/cursor/count to one base relation. Workspace always uses exact Space.

- [ ] Replace every global key with derived platform or institutionId prefix.

    export function knowledgeOwnerPrefix(space: KnowledgeSpace): string {
      if (space.ownerScope === "platform") return "platform";
      if (!space.institutionId) throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
      return space.institutionId;
    }

    export function knowledgeStoragePath(
      space: KnowledgeSpace,
      sourceId: string,
      suffix: string,
    ): string {
      return knowledgeOwnerPrefix(space) + "/" + sourceId + "/" + suffix;
    }

- [ ] Preserve parse/review/edit/publication/retry/cleanup and serving-only retrieval. Make Skill Creator Knowledge references obey the same context.

- [ ] Run Knowledge/LightRAG tests, integration tests, and typecheck.

    cd systems/platform/web
    npx vitest run tests/unit/knowledge-context.test.ts tests/unit/knowledge-queries.test.ts tests/unit/knowledge-service.test.ts tests/unit/knowledge-review.test.ts tests/unit/knowledge-editing.test.ts tests/unit/knowledge-snapshots.test.ts tests/unit/knowledge-publication.test.ts tests/unit/lightrag-citations.test.ts
    npx vitest run tests/integration/knowledge-inline-editing.test.ts tests/integration/knowledge-item-publication.test.ts tests/integration/knowledge-parse-review.test.ts
    npm run typecheck

- [ ] Commit with feat: make knowledge and lightrag owner-scoped.

### Task 7: Propagate Space through Web Scraping workers and promotion

**Files:**

- Modify: systems/platform/web/lib/web-scraping/candidate.ts, job-repository.ts, job-service.ts, queries.ts, retention.ts, telemetry.ts, worker-repository.ts, worker-types.ts, pipeline.ts
- Modify: systems/platform/web/worker/scraping-worker.ts and worker/knowledge-worker.ts
- Modify: tests/unit/web-scrape-job-queries.test.ts, web-scrape-job-service.test.ts, web-scrape-candidate.test.ts, web-scrape-worker-db.test.ts, web-scrape-worker.test.ts, web-scrape-result-indexing.test.ts
- Modify: tests/integration/web-scrape-control-plane.test.ts, web-scrape-recovery.test.ts, tests/security/web-scraping-security.test.ts, tests/e2e/web-scraping.spec.ts

**Interfaces:**

- ClaimedScrapeRun and ClaimedScrapeAttempt carry spaceId, ownerScope, institutionId, and ownerPrefix.
- Job creation derives Space from ManagementActorContext; map children inherit parent Space.
- Promotion creates Knowledge rows in the exact job Space.
- Worker RPCs remain service-role-only and accept claimed internal identifiers only.

- [ ] Test Platform/institution prefixes, map-child inheritance, claimed owner prefix, same-Space promotion, foreign job/result 404, and artifact traversal rejection.

    expect(storageKeyForScrape({
      ownerScope: "institution",
      institutionId: institutionId,
      jobId: jobId,
      artifactPath: "result.md",
    })).toBe(institutionId + "/" + jobId + "/result.md");

- [ ] Replace literal global worker types.

    export type ClaimedScrapeAttempt = {
      attemptId: string;
      jobId: string;
      spaceId: string;
      ownerScope: "platform" | "institution";
      institutionId: string | null;
      ownerPrefix: string;
      leaseOwner: string;
    };

- [ ] Refactor list/count/detail/artifact queries, repository, candidate, pipeline, retention, idempotency, lease, LightRAG keys, Storage paths, and cleanup to carry claimed spaceId and ownerPrefix.

- [ ] Preserve bounded retries, stable safe failure codes, checksums, byte-size checks, option purge, and ambiguous remote-result behavior.

- [ ] Ensure prepare_web_scrape_promotion and find_or_create_web_scrape_source preserve job Space; Platform review records crossOwner.

- [ ] Run worker unit/integration/security/E2E tests and typecheck.

    cd systems/platform/web
    npx vitest run tests/unit/web-scrape-job-queries.test.ts tests/unit/web-scrape-job-service.test.ts tests/unit/web-scrape-candidate.test.ts tests/unit/web-scrape-worker-db.test.ts tests/unit/web-scrape-worker.test.ts tests/unit/web-scrape-result-indexing.test.ts
    npx vitest run tests/integration/web-scrape-control-plane.test.ts tests/integration/web-scrape-recovery.test.ts tests/security/web-scraping-security.test.ts
    npx playwright test tests/e2e/web-scraping.spec.ts
    npm run typecheck

- [ ] Commit with feat: propagate knowledge space through scraping.

### Task 8: Make the one runtime Agent aggregate eligible resources

**Files:**

- Modify: systems/platform/web/lib/gov-agent/live-agent.ts
- Modify: systems/platform/web/lib/gov-agent/service.ts
- Modify: systems/platform/web/lib/gov-agent/operation-skill-resolver.ts
- Modify: systems/platform/web/lib/mcp/service.ts
- Modify: systems/platform/web/lib/lightrag/citations.ts
- Modify: systems/platform/web/lib/institutions/service.ts
- Modify: tests/unit/live-agent.test.ts, gov-agent-service.test.ts, lightrag-citations.test.ts
- Modify: tests/integration/live-agent-runtime.test.ts, gov-agent-conversation-start.test.ts
- Modify: supabase/tests/live_agent_runtime.test.sql

**Interfaces:**

- resolveConfiguredLiveGovAgent() still loads GLOBAL_AGENT_ID and remains the only citizen entry point.
- loadLiveGovAgent() becomes no-argument; no citizen institution selector is introduced.
- Owner metadata is internal; public response and citation format remain unchanged.
- Eligibility is Platform owner or institution owner with institutions.status=active.

- [ ] Test Platform inclusion, active inclusion, inactive exclusion, reactivation, one unhealthy connection exclusion, and serving citation validation.

    expect(agent.skills.map((skill) => skill.id)).toEqual([
      platformSkillId,
      activeInstitutionSkillId,
    ]);
    expect(agent.skills).not.toContainEqual(
      expect.objectContaining({ id: inactiveInstitutionSkillId }),
    );

- [ ] Change loader signature and query Platform plus active-institution resources.

    export async function resolveConfiguredLiveGovAgent(): Promise<LiveGovAgent> {
      return loadLiveGovAgent();
    }

    export async function loadLiveGovAgent(): Promise<LiveGovAgent> {
      const [platformResources, activeInstitutionResources] =
        await Promise.all([
          loadRuntimeResources({ ownerScope: "platform" }),
          loadRuntimeResources({
            ownerScope: "institution",
            institutionStatus: "active",
          }),
        ]);
      return mergeRuntimeResources(platformResources, activeInstitutionResources);
    }

- [ ] Preserve conversation/session binding and global Agent sentinel while calling no-argument loader.

- [ ] Require qualified_name, active tool, healthy connection, and active institution in executeRuntimeTool(); one unhealthy connection affects only itself.

- [ ] Make projectCitations validate mapping/source/revision/Space identity, serving state, and active institution; reject stale/pending/deleting/non-serving/inactive-owner references with REFERENCE_SCOPE_MISMATCH.

- [ ] Invalidate runtime cache on institution status change atomically with status audit.

- [ ] Run runtime/citation tests and typecheck.

    cd systems/platform/web
    npx vitest run tests/unit/live-agent.test.ts tests/unit/gov-agent-service.test.ts tests/unit/lightrag-citations.test.ts
    npx vitest run tests/integration/live-agent-runtime.test.ts tests/integration/gov-agent-conversation-start.test.ts
    npm run typecheck

- [ ] Commit with feat: aggregate eligible owner resources in global agent.

### Task 9: Update management portals, APIs, cache, and observability

**Files:**

- Create: systems/platform/web/components/admin/resource-owner-label.tsx
- Create: systems/platform/web/components/admin/resource-owner-filter.tsx
- Modify: systems/platform/web/components/agents/skill-collection.tsx
- Modify: systems/platform/web/components/mcp/mcp-collection.tsx
- Modify: systems/platform/web/components/knowledge/knowledge-route-context.ts
- Modify: systems/platform/web/components/knowledge/knowledge-portal-frame.tsx
- Modify: systems/platform/web/components/knowledge/knowledge-item-collection.tsx
- Modify: systems/platform/web/components/web-scraping/scrape-job-collection.tsx
- Modify: systems/platform/web/app/(management)/platform/skills/page.tsx
- Modify: systems/platform/web/app/(management)/platform/skills/actions.ts
- Modify: systems/platform/web/app/(management)/platform/mcp/page.tsx
- Modify: systems/platform/web/app/(management)/platform/mcp/actions.ts
- Modify: systems/platform/web/app/(management)/platform/knowledge/layout.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/page.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/actions.ts
- Modify: systems/platform/web/app/(management)/platform/knowledge/[sourceId]/page.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/[sourceId]/review/page.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/[sourceId]/original/route.ts
- Modify: systems/platform/web/app/(management)/platform/knowledge/batches/[batchId]/page.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/web-scraping/page.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/web-scraping/new/page.tsx
- Modify: systems/platform/web/app/(management)/platform/knowledge/web-scraping/jobs/[jobId]/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/layout.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/review/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/original/route.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/batches/[batchId]/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/new/page.tsx
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/jobs/[jobId]/page.tsx
- Modify: systems/platform/web/app/api/platform/knowledge/[sourceId]/publish/route.ts
- Modify: systems/platform/web/app/api/platform/knowledge/[sourceId]/unpublish/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/[jobId]/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/[jobId]/cancel/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/[jobId]/fail/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/[jobId]/retry/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/[jobId]/review/route.ts
- Modify: systems/platform/web/app/api/platform/scrape-jobs/[jobId]/selections/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/knowledge/[sourceId]/publish/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/knowledge/[sourceId]/unpublish/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/cancel/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/fail/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/retry/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/review/route.ts
- Modify: systems/platform/web/app/api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/selections/route.ts
- Modify: systems/platform/web/lib/knowledge/cache.ts
- Modify: systems/platform/web/lib/audit/service.ts and lib/audit/sanitize.ts
- Modify: systems/platform/web/lib/web-scraping/telemetry.ts and job-service.ts
- Modify: systems/platform/web/lib/skills/action-service.ts and lib/mcp/action-service.ts
- Create: systems/platform/web/tests/unit/resource-cache-invalidation.test.ts
- Modify: systems/platform/web/tests/components/skill-collection.test.tsx
- Modify: systems/platform/web/tests/components/mcp-connection-table.test.tsx
- Modify: systems/platform/web/tests/components/mcp-reference-panel.test.tsx
- Modify: systems/platform/web/tests/components/knowledge-portal-frame.test.tsx
- Modify: systems/platform/web/tests/components/knowledge-items.test.tsx
- Modify: systems/platform/web/tests/components/scrape-job-collection.test.tsx
- Modify: systems/platform/web/tests/security/owner-scoped-management.test.ts
- Modify: systems/platform/web/tests/security/web-scraping-security.test.ts
- Modify: systems/platform/web/tests/integration/rls.test.ts
- Modify: systems/platform/web/tests/integration/security-boundaries.test.ts
- Modify: systems/platform/web/tests/e2e/platform-skills-mcp.spec.ts
- Modify: systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts
- Modify: systems/platform/web/tests/e2e/knowledge-inline-editing.spec.ts
- Modify: systems/platform/web/tests/e2e/web-scraping.spec.ts

**Interfaces:**

- ResourceOwnerLabel shows Platform/institution name and active/inactive status without secrets.
- ResourceOwnerFilter is Platform-only and server-validates All/Platform/each institution.
- KnowledgeRouteContext carries portal/basePath/apiBasePath/institutionSlug only.
- Platform pages list/filter all and mutate actual target owner; workspace pages list exact owner and foreign IDs return 404.
- Cache tags use domain plus owner scope/institution/resource; audit emits safe owner metadata.

- [ ] Test labels/filter options, Platform counts/pagination, workspace absence of owner filter, foreign-ID 404, links/redirects, cache invalidation, and sensitive-output absence.

    expect(resourceCacheTags({
      domain: "knowledge",
      ownerScope: "institution",
      institutionId: institutionId,
      resourceId: sourceId,
    })).toEqual([
      "knowledge:platform",
      "knowledge:institution:" + institutionId,
      "knowledge:institution:" + institutionId + ":resource:" + sourceId,
    ]);

- [ ] Implement accessible ResourceOwnerLabel and ResourceOwnerFilter; validate filter values against owner options server-side.

- [ ] Add owner labels and All/Platform/active/inactive filters to Platform Skills, MCP, Knowledge, and Scrape collections. Keep search/status/health/count/cursor based on the same filtered relation.

- [ ] Remove global Knowledge wording from KnowledgePortalFrame and preserve route families. Workspace has no owner filter or owner selector.

- [ ] Authorize every Platform/workspace detail, review, original, artifact, batch, publication, scrape, and download route before DB/Storage access. Use resolved owner for links, breadcrumbs, redirects, and revalidation.

- [ ] Revalidate Platform collection/detail and actual workspace collection/detail after Platform mutation; revalidate workspace and Platform after workspace mutation.

- [ ] Add cache tags for Platform collection, institution collection, resource detail, Space/batch/job, and runtime eligibility. Keep credentials, signed URLs, raw content, raw payloads, and remote errors out of audit/telemetry.

- [ ] Run component, security, integration, E2E, lint, and typecheck suites.

    cd systems/platform/web
    npx vitest run tests/unit/resource-cache-invalidation.test.ts tests/components/skill-collection.test.tsx tests/components/mcp-connection-table.test.tsx tests/components/knowledge-portal-frame.test.tsx tests/components/knowledge-items.test.tsx tests/components/scrape-job-collection.test.tsx tests/security/owner-scoped-management.test.ts tests/security/web-scraping-security.test.ts
    npx vitest run tests/integration/rls.test.ts tests/integration/security-boundaries.test.ts
    npx playwright test tests/e2e/platform-skills-mcp.spec.ts tests/e2e/knowledge-upload-review.spec.ts tests/e2e/knowledge-inline-editing.spec.ts tests/e2e/web-scraping.spec.ts
    npm run lint
    npm run typecheck

- [ ] Commit with feat: expose owner-scoped management portals.

### Task 10: Complete acceptance, documentation, and release verification

**Files:**

- Create: systems/platform/web/tests/acceptance/owner-scoped-agent-resources.test.ts
- Create: systems/platform/web/tests/e2e/owner-scoped-agent-resources.spec.ts
- Modify: systems/platform/web/tests/acceptance/traceability.test.ts
- Modify: systems/platform/web/tests/acceptance/evidence-contract.test.ts
- Modify: systems/platform/web/supabase/tests/owner_scoped_agent_resources.test.sql
- Modify: systems/platform/web/package.json
- Create: docs/quality/owner-scoped-agent-resources-acceptance.md
- Modify: docs/operations/global-knowledge-space-cutover.md
- Modify: docs/operations/agent-skill-studio.md
- Modify: docs/operations/firecrawl-admin-scraping.md
- Modify: docs/operations/lightrag-ai-plane.md
- Modify: docs/quality/global-knowledge-space-acceptance.md
- Modify: docs/quality/firecrawl-admin-scraping-acceptance.md
- Modify: docs/quality/lightrag-mineru-acceptance.md

**Interfaces:**

- Acceptance consumes final routes, one Agent loader, owner-aware APIs, workers, Storage, LightRAG, and audit reader.
- The runbook is the activation gate and documents destructive purge, no app backup, maintenance stop, exact commands, and failed-phase behavior.
- Evidence excludes credentials, signed URLs, raw content, and external raw errors.

- [ ] Add the seven scenarios: empty post-cutover state; institution resources visible only in their workspace plus Platform; Platform resources absent from workspace but runtime-eligible; Platform cross-owner edit visible in workspace and audited; one Agent aggregates all eligible resources; disable/reactivate removes/restores runtime and selectors; scraping promotion preserves job Space.

    await expect(platformPage.getByText("Dinas Alpha")).toBeVisible();
    await expect(workspacePage.getByText("Platform Skill")).toHaveCount(0);
    await expect(runtimeSnapshot.skills).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: platformSkillId }),
        expect.objectContaining({ id: activeInstitutionSkillId }),
      ]),
    );

- [ ] Add SQL assertions for one Platform/at-most-one institution Space, UUID Space columns, same-Space FKs, immutable owners, no final global/tenant fallback, service-only queue/mapping/lease/artifact access, and active-institution runtime predicates.

- [ ] Add security assertions for disabled users, inactive memberships/institutions, non-admin roles, browser owner/Space/role spoofing, foreign IDs, Platform cross-owner audit, Storage traversal, MCP credential redaction, signed URL authorization, and sanitized remote failures.

- [ ] Update Skills, MCP, Knowledge, Web Scraping, LightRAG, deployment, and acceptance docs with visibility, mutation, owner labels/filters, routes, disable/reactivate behavior, Storage prefixes, audit fields, worker recovery, and destructive cutover.

- [ ] Add active-code scan that fails on GLOBAL_KNOWLEDGE_SPACE_ID, knowledge_space_id = global, spaceId: global, global/, and target_institution_id in app/components/lib/worker/routes/scripts. Exclude immutable migration history and historical evidence only.

    cd systems/platform/web
    rg -n -e 'GLOBAL_KNOWLEDGE_SPACE_ID' -e 'knowledge_space_id[[:space:]]*=[[:space:]]*["'\"'\"']global["'\"'\"']' -e 'spaceId:[[:space:]]*["'\"'\"']global["'\"'\"']' -e 'global/' -e 'target_institution_id' app components lib worker scripts

    Expected result: no output and exit status 1.

- [ ] Run full verification.

    cd systems/platform/web
    npx supabase db reset --local
    npx supabase test db --local
    npm run lint
    npm run typecheck
    npm test
    npm run test:integration
    npm run test:acceptance
    npm run test:e2e
    npm run verify:owner-scoped-resources
    npm run resources:cutover -- --phase=clean-verify

- [ ] Execute deployment smoke, delete smoke resources, rerun verifier, and clear maintenance only when all results are clean. Any failure leaves services stopped at its checkpoint.

- [ ] Commit with docs: document owner-scoped agent resource acceptance.

## Traceability checklist

| Requirement | Coverage |
| --- | --- |
| Administrative ownership and Platform cross-owner operations | Tasks 1, 4, 5, 6, 9 |
| One global Agent and no assignment model | Tasks 8 and 10 |
| Skill/MCP owner source and immutable ownership | Tasks 2, 4, 5 |
| Knowledge Space and derived children | Tasks 2, 3, 6 |
| Web Scraping owner propagation and promotion | Task 7 |
| Active institution eligibility | Tasks 8 and 10 |
| Labels, filters, counts, pagination, exact workspace results | Tasks 4, 5, 6, 9 |
| Server-derived auth and foreign-ID non-leakage | Tasks 1, 2, 4, 5, 6, 9, 10 |
| Private Storage and signed URLs | Tasks 2, 3, 6, 7, 9 |
| Audit, cache, secrets, safe errors | Tasks 2 and 9 |
| Destructive cutover and fail-closed recovery | Tasks 3 and 10 |
| E2E sequence and documentation gate | Task 10 |

## Final handoff checks

Before implementation:

- Create the isolated execution worktree.
- Apply final migration only after destructive purge.
- Regenerate database types from final local schema.
- Confirm active code uses derived owner/Space data, not browser claims.
- Remove old global Knowledge fixtures from post-migration tests.
- Confirm deployment has remote, Storage, LightRAG, and worker controls required by Task 3.
