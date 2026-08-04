# Global Knowledge Space Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace institution-owned Knowledge and Web Scraping with one empty, globally managed Knowledge Space, expose it through both platform and workspace portals, and make the singleton Agent retrieve every published global source.

**Architecture:** A server-only authorization context is created from either requirePlatformAdmin() or requireInstitutionAdmin(institutionSlug); both contexts bind every operation to the constant Space key global. All Knowledge and Web Scraping lifecycle rows carry a required knowledge_space_id foreign key and no longer carry institution ownership. Shared services, workers, LightRAG mappings, cache tags, and UI components consume the global contract, while portal context is retained only for URLs, display, and sanitized immutable audit provenance.

**Tech Stack:** Next.js App Router, React 19, TypeScript, Supabase Postgres/RLS/RPC/Storage, the existing Knowledge and Web Scraping workers, LightRAG, Vitest, Supabase SQL tests, and Playwright E2E tests.

## Global Constraints

- All Knowledge becomes one global collection.
- The cutover is intentionally destructive and has no compatibility period.
- The implementation must not contain dual reads, tenant fallbacks, feature flags, legacy path support, or data backfill.
- There is exactly one Knowledge Space, identified by the stable key global.
- Every production table whose rows own or reference a Knowledge or Web Scraping resource replaces tenant ownership with a required knowledge_space_id referencing knowledge_spaces(id).
- No production Knowledge or Web Scraping table is exempt.
- The domain tables do not retain institution_id as an ownership or compatibility column.
- New objects use global prefixes: knowledge-files/global/{sourceId}/... and web-scrape-files/global/{jobId}/....
- Browser input may identify a source, revision, job, or UI operation, but it cannot choose a Knowledge Space or supply authorization claims.
- Every published global source is indexed into the singleton Agent's serving workspace and is eligible for all Agent retrieval.
- The release is a maintenance-window cutover and is deliberately irreversible.
- If a step fails, services remain stopped until the failed step succeeds and clean-state verification passes.

---

## Scope and sequencing

This is intentionally one coordinated plan because the destructive clean cut cannot safely ship as independent tenant/global subprojects. The implementation still lands in testable vertical slices: contract and schema first, then services/workers, then both portal surfaces, then cutover and acceptance. No task may introduce a temporary dual-read or fallback path.

The release order is:

1. Land the authorization contract, maintenance control, global schema, runtime refactors, workers, routes, tests, and documentation.
2. Deploy the maintenance-aware application and apply the control-plane migration.
3. Enter maintenance mode, stop workers, run preflight and destructive purge.
4. Apply the final global schema migration, regenerate types, and deploy only global-aware application/workers.
5. Verify clean state, run the synthetic upload-to-publish-to-retrieval smoke test, remove the synthetic source, then re-enable management.

## Target file structure

The implementation will add or substantially refactor these paths:

    systems/platform/web/
    ├── app/(management)/platform/knowledge/...
    ├── app/(management)/workspace/[institutionSlug]/knowledge/...
    ├── app/api/platform/knowledge/...
    ├── app/api/platform/scrape-jobs/...
    ├── app/api/workspaces/[institutionSlug]/knowledge/...
    ├── app/api/workspaces/[institutionSlug]/scrape-jobs/...
    ├── components/knowledge/knowledge-route-context.ts
    ├── components/knowledge/knowledge-portal-frame.tsx
    ├── lib/api/auth.ts
    ├── lib/api/knowledge-routes.ts
    ├── lib/audit/service.ts
    ├── lib/knowledge/access.ts
    ├── lib/knowledge/batches.ts
    ├── lib/knowledge/cache.ts
    ├── lib/knowledge/context.ts
    ├── lib/knowledge/cutover.ts
    ├── lib/knowledge/detail.ts
    ├── lib/knowledge/editing.ts
    ├── lib/knowledge/queries.ts
    ├── lib/knowledge/review.ts
    ├── lib/knowledge/service.ts
    ├── lib/knowledge/snapshots.ts
    ├── lib/lightrag/citations.ts
    ├── lib/lightrag/information.ts
    ├── lib/lightrag/keys.ts
    ├── lib/lightrag/lifecycle.ts
    ├── lib/web-scraping/...
    ├── lib/skill-creator/contracts.ts
    ├── lib/skill-creator/knowledge.ts
    ├── scripts/global-knowledge-cutover.ts
    ├── scripts/verify-global-knowledge-cutover.ts
    ├── supabase/migrations/20260804100000_knowledge_cutover_control.sql
    ├── supabase/migrations/20260804110000_global_knowledge_space.sql
    ├── supabase/tests/global_knowledge_space.test.sql
    ├── tests/security/global-knowledge-authorization.test.ts
    └── tests/e2e/global-knowledge-space.spec.ts
    docs/
    ├── operations/global-knowledge-space-cutover.md
    └── quality/global-knowledge-space-acceptance.md

## Task 1: Establish the server-only global authorization and portal contracts

**Files:**

- Create systems/platform/web/lib/knowledge/context.ts
- Modify systems/platform/web/lib/knowledge/access.ts
- Modify systems/platform/web/lib/api/auth.ts
- Modify systems/platform/web/lib/knowledge/types.ts
- Create systems/platform/web/tests/unit/knowledge-context.test.ts
- Create systems/platform/web/tests/security/global-knowledge-authorization.test.ts
- Update systems/platform/web/tests/unit/knowledge-service.test.ts and systems/platform/web/tests/unit/knowledge-publication-routes.test.ts

**Interfaces:**

- Consumes VerifiedActor, AuthorizedInstitutionAdmin, requirePlatformAdmin(), and requireInstitutionAdmin(slug) from lib/auth/access.ts.
- Produces GLOBAL_KNOWLEDGE_SPACE_ID, KnowledgeAuthorizationContext, createPlatformKnowledgeContext(), createWorkspaceKnowledgeContext(), a server-derived route descriptor, and requireApiPlatformAdmin().
- Keeps actor identity and membership data in server-only authorization types; client components receive only the route/display context.

**Steps:**

- [ ] Add the literal contract below and make the compiler reject arbitrary Space keys:

      export const GLOBAL_KNOWLEDGE_SPACE_ID = "global" as const;
      export type KnowledgePortal = "platform" | "workspace";
      export type KnowledgeAuthorizationContext = {
        actorId: string;
        portal: KnowledgePortal;
        spaceId: typeof GLOBAL_KNOWLEDGE_SPACE_ID;
        contextInstitutionId: string | null;
        contextInstitutionSlug: string | null;
      };

- [ ] Implement createPlatformKnowledgeContext(actor) with spaceId: "global" and null institution provenance.
- [ ] Implement createWorkspaceKnowledgeContext(authorized, institutionSlug) with the verified membership's institution ID and slug; reject a slug that does not match the verified membership.
- [ ] Add explicit route helpers that derive basePath and apiBasePath from the trusted portal context, including /platform/knowledge and /workspace/{slug}/knowledge.
- [ ] Refactor assertKnowledgeAdminAccess so it accepts the authorization context, validates the source UUID, and looks up source/resource rows by id plus knowledge_space_id = "global"; remove its membership lookup and every source ownership check by institution_id.
- [ ] Add requireApiPlatformAdmin() using authorizePlatform(); keep requireApiInstitutionAdmin(slug) as the workspace entry point and make both return a context-ready verified actor.
- [ ] Add table-driven tests for active Platform Admin, active institution admin, disabled actor, non-admin membership, inactive membership, inactive institution, and a browser-supplied fake Space/institution value. Assert that denied requests do not reveal whether a source exists.
- [ ] Run the focused tests and typecheck:

      cd systems/platform/web
      npx vitest run tests/unit/knowledge-context.test.ts tests/security/global-knowledge-authorization.test.ts tests/unit/knowledge-service.test.ts tests/unit/knowledge-publication-routes.test.ts
      npm run typecheck

      Expected result: all authorization cases pass and no public service signature accepts a caller-selected Knowledge Space.

- [ ] Commit as feat(knowledge): define global authorization context.

## Task 2: Install the maintenance control and global database contract

**Files:**

- Create systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql
- Create systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql
- Regenerate systems/platform/web/lib/supabase/database.types.ts
- Create systems/platform/web/supabase/tests/global_knowledge_space.test.sql
- Update systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql
- Update systems/platform/web/supabase/tests/knowledge_item_publication.test.sql
- Update systems/platform/web/supabase/tests/knowledge_parse_review.test.sql
- Update systems/platform/web/supabase/tests/web_scrape_jobs.test.sql
- Update systems/platform/web/tests/integration/migration-contract.test.ts, rls.test.ts, security-boundaries.test.ts, and storage.test.ts

**Interfaces:**

- Consumes the current final schema and RPCs in systems/platform/web/supabase/migrations/, including Knowledge snapshot/publication/parse-review and Web Scraping job migrations.
- Produces the singleton knowledge_spaces table, the maintenance/checkpoint control row, global resource columns and constraints, global authorization helper/RPC signatures, private Storage policies, and regenerated TypeScript database types.
- Mutation RPCs accept actor identity plus server-derived portal context where an actor is involved; worker-only RPCs remain service-role-only and hardcode the global Space boundary.

**Steps:**

- [ ] In the control migration, create a singleton knowledge_cutover_state with id = "global", mode in ("active", "maintenance"), an explicit checkpoint value, and timestamps; seed active. Grant state mutation only to the controlled service-role cutover path.
- [ ] Add a private assert_global_knowledge_actor(actor_id, portal, context_institution_id, context_institution_slug) helper that verifies live Platform Admin status for platform context and live institution-admin membership plus active institution for workspace context. Make it fail closed and never use a target resource's institution because no such ownership exists.
- [ ] Create and seed knowledge_spaces(id text primary key check (id = "global"), created_at timestamptz); do not expose an insert/update path that can create another Space.
- [ ] Add required knowledge_space_id text not null references knowledge_spaces(id) to every current table that owns or references Knowledge/Web Scraping state: Knowledge sources, revisions, chunks, jobs, parse drafts, upload batches, ingestion batches if present, indexed-document records, publication jobs, LightRAG mappings, reindex campaigns/items, Web Scrape jobs, attempts/runs, items/item revisions, run-item links, bulk operations/items, idempotency rows, map selections, result artifacts, and any configuration/schedule rows present in the final schema.
- [ ] Apply the global key to new rows without running a data backfill; the migration is applied only after the cutover purge has emptied old resource tables. Add checks and indexes that make knowledge_space_id = "global" explicit in every object, queue, lease, and operational lookup.
- [ ] Drop tenant ownership columns and all composite (id, institution_id) foreign keys from those production tables. Replace them with global object relationships and remove obsolete tenant Knowledge/Web Scraping functions, policies, grants, and agent_knowledge_scopes usage.
- [ ] Update all current Knowledge/Web Scraping mutation and transition RPCs to call assert_global_knowledge_actor when an actor is present, query knowledge_space_id = "global", and never accept target_institution_id. Keep queue, lease, mapping, and artifact metadata inaccessible to anon and authenticated.
- [ ] Reinstall Storage policies for private knowledge-files and web-scrape-files so only server-authorized global operations can list/read/write/delete objects under global/; do not permit a browser-supplied first path segment to authorize access.
- [ ] Preserve audit_events.institution_id as nullable for global Knowledge, keep the immutability trigger for normal roles, and add SQL checks/RPC behavior for global audit metadata without exposing raw content, signed URLs, secrets, or external error payloads.
- [ ] Reset the local database and regenerate types using the repository convention:

      cd systems/platform/web
      npx supabase db reset --local
      npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-web-database.types.ts
      cp /tmp/gemastik-web-database.types.ts lib/supabase/database.types.ts
      npx supabase test db --local

      Expected result: only knowledge_spaces.id = "global" exists; all affected tables expose knowledge_space_id, no affected table exposes institution_id, direct client access to internal tables/functions is denied, and SQL state-machine tests pass.

- [ ] Commit as feat(knowledge): add global database boundary.

## Task 3: Build the irreversible clean-cut tooling and zero-state verifier

**Files:**

- Create systems/platform/web/lib/knowledge/cutover.ts
- Create systems/platform/web/scripts/global-knowledge-cutover.ts
- Create systems/platform/web/scripts/verify-global-knowledge-cutover.ts
- Create systems/platform/web/tests/unit/knowledge-cutover.test.ts
- Create systems/platform/web/tests/integration/global-knowledge-cutover.test.ts
- Modify systems/platform/web/package.json
- Remove or replace systems/platform/web/scripts/firecrawl-cutover.ts and systems/platform/web/lib/web-scraping/cutover.ts

**Interfaces:**

- Consumes knowledge_cutover_state, createAdminSupabase(), the LightRAG client in lib/lightrag/client.ts, Supabase Storage, and the exact current table/bucket names.
- Produces explicit phases maintenance, preflight, remote-purge, storage-purge, database-purge, schema-applied, clean-verify, and synthetic-smoke; each phase is idempotent and records its checkpoint.
- Remote deletion treats NOT_FOUND as confirmed success only; every other response, timeout, or ambiguous result blocks activation.

**Steps:**

- [ ] Implement the maintenance transition as a service-only operation that sets knowledge_cutover_state.mode = "maintenance" before workers stop; make every app mutation and worker claim reject while maintenance is active.
- [ ] Implement preflight checks for database connectivity, Storage access, LightRAG readiness, worker lease inactivity, exact resource table names, both owned buckets/prefixes, singleton serving workspace, candidate/index workspaces, remote documents, parse jobs, and current counts. Do not export rows, document content, or Storage objects.
- [ ] Implement remote cleanup for the singleton serving workspace, Knowledge index/candidate workspaces, parse jobs, and every known document mapping. Confirm deletion with a follow-up lookup and fail closed on any response other than NOT_FOUND.
- [ ] Implement Storage cleanup for knowledge-files/global/, web-scrape-files/global/, and all pre-cutover institution-prefixed objects in the owned buckets; verify list results are empty and do not create an application backup.
- [ ] Implement dependency-ordered database purge for Web Scraping child rows, Knowledge child rows, mappings/index rows, sources, jobs, and Knowledge/Web Scraping audit events. Temporarily replace/reinstall the audit immutability guard only inside the controlled cutover SQL path; normal application roles never receive delete permission.
- [ ] Make the old Firecrawl migration/backfill commands unavailable. Remove the old tenant migration logic, the snapshot backfill runtime command, and any package script that implies migration, restoration, or legacy fallback.
- [ ] Implement clean-state verification for empty global tables/queues, zero owned Storage objects, no old remote documents, the seeded global Space, active global-only RPC definitions, and the runtime code scan from Task 11.
- [ ] Add failure tests proving that an ambiguous remote delete, non-empty owned Storage prefix, active worker lease, failed purge, or failed code scan leaves maintenance mode enabled and does not advance the checkpoint.
- [ ] Add package scripts:

      {
        "knowledge:cutover": "tsx scripts/global-knowledge-cutover.ts",
        "verify:global-knowledge": "tsx scripts/verify-global-knowledge-cutover.ts"
      }

- [ ] Run the cutover unit tests without touching a real environment:

      cd systems/platform/web
      npx vitest run tests/unit/knowledge-cutover.test.ts
      npm run typecheck

      Expected result: checkpoint transitions are rerunnable, destructive steps are explicit, and all non-confirmed deletion paths fail closed.

- [ ] Commit as feat(knowledge): add guarded global clean cutover.

## Task 4: Refactor the Knowledge data plane to the global Space

**Files:**

- Modify systems/platform/web/lib/knowledge/access.ts
- Modify systems/platform/web/lib/knowledge/batches.ts
- Modify systems/platform/web/lib/knowledge/detail.ts
- Modify systems/platform/web/lib/knowledge/editing.ts
- Modify systems/platform/web/lib/knowledge/queries.ts
- Modify systems/platform/web/lib/knowledge/review.ts
- Modify systems/platform/web/lib/knowledge/retry.ts
- Modify systems/platform/web/lib/knowledge/service.ts
- Modify systems/platform/web/lib/knowledge/snapshots.ts
- Modify systems/platform/web/lib/knowledge/types.ts
- Create systems/platform/web/lib/knowledge/cache.ts
- Modify systems/platform/web/worker/knowledge-worker.ts
- Update the Knowledge unit/contract tests under systems/platform/web/tests/unit/ and systems/platform/web/tests/contract/knowledge-worker.test.ts

**Interfaces:**

- Consumes KnowledgeAuthorizationContext from Task 1 and the generated global database types from Task 2.
- Produces service methods that accept a trusted portal context plus stable source/revision/batch IDs; namespace-only inputs use spaceId: "global", never institutionId.
- Keeps file signature/MIME/size validation, sanitization, checksum verification, optimistic edit versions, parse isolation, bounded retries, failure codes, and safe Storage cleanup.

**Steps:**

- [ ] Replace actor/membership helpers in batches, detail, editing, review, retry, and service with the shared context guard; ensure a source lookup always constrains id and knowledge_space_id = "global".
- [ ] Change all source/revision/chunk/job/parse-draft/upload-batch/ingestion/publication lookups and writes to use the global Space column and remove institution_id from inserts, updates, deletes, RPC payloads, and public view types.
- [ ] Change every Knowledge Storage path and cleanup prefix to knowledge-files/global/{sourceId}/...; update snapshot path validation to reject every other top-level prefix.
- [ ] Make file, text, URL, replacement, retry, deletion, signed URL, collection, detail, batch, review, and publication operations record the trusted portal context for audit and redirect/link construction while keeping the resource global.
- [ ] Preserve atomic source/revision/job lifecycle transitions and explicit optimistic version checks; return the same sanitized error families for missing, conflicted, failed, and unavailable content.
- [ ] Remove the runtime snapshot backfill/export path from lib/knowledge/snapshots.ts; retain only current global snapshot creation, verification, download, and cleanup behavior.
- [ ] Add resource-based cache tags such as knowledge:global, knowledge:global:source:{sourceId}, and knowledge:global:batch:{batchId}; invalidate tags plus the initiating portal paths after every mutation so a change is visible from both portal families.
- [ ] Refactor the Knowledge worker to claim, lease, retry, index, publish, unpublish, and clean global jobs without institution filters. Carry portal provenance only through audit context, never as a resource ownership column.
- [ ] Update focused tests to assert the same source IDs/counts across contexts, cross-portal mutations, global Storage paths, signed URL authorization, checksum behavior, optimistic conflicts, and state-machine recovery:

      cd systems/platform/web
      npx vitest run tests/unit/knowledge-queries.test.ts tests/unit/knowledge-service.test.ts tests/unit/knowledge-review.test.ts tests/unit/knowledge-editing.test.ts tests/unit/knowledge-snapshots.test.ts tests/unit/knowledge-publication.test.ts tests/contract/knowledge-worker.test.ts

      Expected result: all Knowledge lifecycle tests pass with global as the only namespace and no production query filters by institution ownership.

- [ ] Commit as refactor(knowledge): move lifecycle services to global space.

## Task 5: Convert LightRAG indexing, publication, retrieval, and citations to global scope

**Files:**

- Modify systems/platform/web/lib/lightrag/keys.ts
- Modify systems/platform/web/lib/lightrag/lifecycle.ts
- Modify systems/platform/web/lib/lightrag/citations.ts
- Modify systems/platform/web/lib/lightrag/information.ts
- Modify systems/platform/web/lib/lightrag/reindex-sources.ts
- Modify systems/platform/web/worker/knowledge-worker.ts
- Modify systems/platform/web/scripts/reindex-lightrag.ts
- Update systems/platform/web/tests/unit/lightrag-keys.test.ts, lightrag-citations.test.ts, lightrag-information.test.ts, lightrag-lifecycle.test.ts, and lightrag-reindex-sources.test.ts
- Update systems/platform/web/tests/integration/lightrag-control-plane.test.ts and lightrag-parse-jobs.test.ts

**Interfaces:**

- Consumes GLOBAL_KNOWLEDGE_SPACE_ID, the existing singleton GLOBAL_AGENT_ID, LightRAG client contracts, and global mapping rows.
- Produces key APIs whose namespace input is spaceKey: "global" or no namespace argument where the singleton is inherent; document keys include the global key plus source, revision, pipeline, and ingestion IDs.
- Retrieval and citation APIs accept no institution ID and validate source ID, revision ID, global Space, and serving state before returning evidence.

**Steps:**

- [ ] Replace namespace-only institutionId inputs in deriveDocumentKey, candidate/index workspace keys, and LightRAG lifecycle inputs with the global Space key; leave unrelated conversation/attachment session keys unchanged.
- [ ] Keep the singleton serving workspace derived from the existing global Agent identity and make non-serving Knowledge indexing use the global Knowledge index namespace; remove institution segments from all LightRAG Storage/document keys.
- [ ] Update lifecycle writes and reads for indexed documents and mappings to constrain knowledge_space_id = "global", preserve idempotency/checksum checks, and keep unpublish ordering as “remove shared serving first, then report unpublished.”
- [ ] Update the Knowledge worker publication flow so a source becomes globally eligible only after its serving mapping is stable and all expected mappings are confirmed.
- [ ] Refactor answerInformation and its citation gate to query the singleton global Agent workspace; reject unknown, stale, non-serving, or cross-space citations without exposing raw LightRAG errors.
- [ ] Update the reindex script to operate over global source/revision rows only and remove institution batching/flags. Do not add a replacement backfill command.
- [ ] Run the focused LightRAG tests:

      cd systems/platform/web
      npx vitest run tests/unit/lightrag-keys.test.ts tests/unit/lightrag-citations.test.ts tests/unit/lightrag-information.test.ts tests/unit/lightrag-lifecycle.test.ts tests/unit/lightrag-reindex-sources.test.ts tests/integration/lightrag-control-plane.test.ts tests/integration/lightrag-parse-jobs.test.ts

      Expected result: key vectors are stable under global, all retrieval is singleton/global, and citation validation rejects non-serving or stale mappings.

- [ ] Commit as refactor(lightrag): serve global Knowledge through singleton Agent.

## Task 6: Refactor Web Scraping jobs, promotion, artifacts, and workers to global scope

**Files:**

- Modify systems/platform/web/lib/web-scraping/job-service.ts
- Modify systems/platform/web/lib/web-scraping/job-repository.ts
- Modify systems/platform/web/lib/web-scraping/queries.ts
- Modify systems/platform/web/lib/web-scraping/candidate.ts
- Modify systems/platform/web/lib/web-scraping/assets.ts
- Modify systems/platform/web/lib/web-scraping/moderation.ts
- Modify systems/platform/web/lib/web-scraping/normalize.ts
- Modify systems/platform/web/lib/web-scraping/pipeline.ts
- Modify systems/platform/web/lib/web-scraping/repository.ts
- Modify systems/platform/web/lib/web-scraping/retention.ts
- Modify systems/platform/web/lib/web-scraping/telemetry.ts
- Modify systems/platform/web/lib/web-scraping/worker-repository.ts
- Modify systems/platform/web/lib/web-scraping/worker-types.ts
- Modify systems/platform/web/worker/scraping-worker.ts
- Update Web Scraping unit/integration tests, including web-scrape-job-routes.test.ts, web-scrape-job-service.test.ts, web-scrape-job-queries.test.ts, web-scrape-worker.test.ts, web-scrape-worker-db.test.ts, web-scrape-result-indexing.test.ts, web-scrape-recovery.test.ts, and web-scrape-migration.test.ts

**Interfaces:**

- Consumes global Web Scraping tables and the shared portal authorization context.
- Produces job/review/promotion/query interfaces with spaceId: "global"; user-triggered operations accept portal provenance separately, while workers operate only on global rows.
- Uses web-scrape-files/global/{jobId}/... for raw, normalized, result, and artifact storage and the global LightRAG candidate/index key derivation from Task 5.

**Steps:**

- [ ] Replace all Web Scraping repository/service/worker institutionId ownership inputs and target_institution_id RPC payloads with the global Space contract; retain institution slug only in route/link context.
- [ ] Convert job, attempt/run, item, item revision, run-item, bulk, idempotency, map-selection, result-artifact, configuration, schedule, and promotion queries to global-space predicates and global object relationships.
- [ ] Make job creation, retry, cancel, fail, review, selection, promotion, cleanup, retention, and idempotency operations use the dedicated global authorization helper for user actions and service-role-only functions for internal transitions.
- [ ] Replace all scrape Storage prefixes and path validation with the global prefix; ensure signed artifact/original access performs global authorization and never trusts a browser-supplied institution or Space.
- [ ] Update candidate/index document derivation and cleanup to use global keys, preserve checksums, bounded retries, leases, failure codes, and remote ambiguity behavior.
- [ ] Keep workspace portal provenance in the initial immutable audit event and reuse that context for downstream lifecycle events; do not add provenance columns to job/source/revision tables.
- [ ] Run the focused worker and repository tests:

      cd systems/platform/web
      npx vitest run tests/unit/web-scrape-job-routes.test.ts tests/unit/web-scrape-job-service.test.ts tests/unit/web-scrape-job-queries.test.ts tests/unit/web-scrape-worker.test.ts tests/unit/web-scrape-worker-db.test.ts tests/unit/web-scrape-result-indexing.test.ts tests/unit/web-scrape-recovery.test.ts tests/integration/web-scrape-control-plane.test.ts

      Expected result: platform/workspace requests see and mutate the same global jobs, worker claims contain no institution predicate, and promoted results create global Knowledge sources.

- [ ] Commit as refactor(scraping): make Web Scraping global.

## Task 7: Harden audit provenance, Skill Creator Knowledge, and cross-portal cache invalidation

**Files:**

- Modify systems/platform/web/lib/audit/service.ts
- Modify systems/platform/web/lib/audit/sanitize.ts to enforce the global audit metadata allowlist
- Modify systems/platform/web/lib/web-scraping/telemetry.ts
- Modify systems/platform/web/lib/skill-creator/contracts.ts
- Modify systems/platform/web/lib/skill-creator/knowledge.ts
- Modify systems/platform/web/lib/skill-creator/production.ts
- Modify systems/platform/web/lib/knowledge/cache.ts
- Update systems/platform/web/tests/unit/audit-sanitize.test.ts, audit-table.test.ts, skill-creator-knowledge.test.ts, and systems/platform/web/tests/integration/skill-creator-resource-scope.test.ts

**Interfaces:**

- Consumes the trusted portal context and sanitized lifecycle metadata from Tasks 1, 4, and 6.
- Produces global audit records with institution_id: null, owner_scope: "platform", portal, optional workspace context institution fields, safe actions/statuses/IDs, and no content/secrets/URLs/raw external errors.
- CreatorKnowledgeResult.availability becomes only "available" | "empty"; both platform and workspace Skill Creator scopes query the same global published source set and call the singleton Agent.

**Steps:**

- [ ] Add a global Knowledge audit input type to lib/audit/service.ts instead of weakening the existing tenant audit contract for unrelated Skills/MCP resources.
- [ ] Make Knowledge and Web Scraping audit writes fail closed when an immutable receipt cannot be appended; ensure tenant audit readers still filter by their own tenant and do not reinterpret global provenance as ownership.
- [ ] Replace telemetry metadata that currently drops institutionId with the allowlisted global context fields; keep IDs only where explicitly allowed and continue sanitizing secrets, signed URLs, raw errors, and untrusted document text.
- [ ] Remove no_platform_knowledge_model from the Skill Creator contract and implementation. A platform editor with no published global source returns the normal empty result.
- [ ] Change Skill Creator source eligibility to knowledge_space_id = "global", active/ready/serving rows with non-null active revision, and validate citations against the global source set.
- [ ] Add cache-tag tests proving a mutation from either portal invalidates the global collection/detail tags and renders fresh data through both route families.
- [ ] Run the focused tests:

      cd systems/platform/web
      npx vitest run tests/unit/audit-sanitize.test.ts tests/unit/audit-table.test.ts tests/unit/skill-creator-knowledge.test.ts tests/unit/knowledge-publication.test.ts

      Expected result: global audit events are sanitized and nullable-tenant, Skill Creator has no platform special-case, and cross-portal cache reads converge.

- [ ] Commit as refactor(knowledge): unify audit and Skill Creator retrieval.

## Task 8: Create explicit shared portal presentation and navigation context

**Files:**

- Create systems/platform/web/components/knowledge/knowledge-route-context.ts
- Create systems/platform/web/components/knowledge/knowledge-portal-frame.tsx
- Modify systems/platform/web/components/admin/admin-shell.tsx
- Modify systems/platform/web/components/knowledge/knowledge-navigation.tsx
- Modify systems/platform/web/components/knowledge/knowledge-item-collection.tsx
- Modify systems/platform/web/components/knowledge/knowledge-item-detail.tsx
- Modify systems/platform/web/components/knowledge/knowledge-intake-queue.tsx
- Modify systems/platform/web/components/knowledge/knowledge-source-detail.tsx
- Modify systems/platform/web/components/web-scraping/firecrawl-playground.tsx, job-result-review.tsx, playground-response.tsx, scrape-job-actions.tsx, scrape-job-collection.tsx, scrape-job-detail.tsx, and use-scrape-job-polling.ts
- Update component tests admin-shell.test.tsx, knowledge-items.test.tsx, knowledge-source-detail.test.tsx, knowledge-item-detail.test.tsx, knowledge-intake-queue.test.tsx, scrape-job-collection.test.tsx, scrape-job-detail.test.tsx, and job-result-review.test.tsx

**Interfaces:**

- Consumes the sanitized route context from Task 1 and explicit basePath/apiBasePath props.
- Produces shared navigation and presentation that works for platform and workspace without using usePathname to infer auth, ownership, or the active Knowledge Space.
- Displays the exact global product copy: Knowledge Global and that published changes affect every Agent and institution.

**Steps:**

- [ ] Map the server-derived route descriptor to a client-safe KnowledgeRouteContext with portal, basePath, apiBasePath, and optional institution display data; add typed helpers for source, review, original, batch, scrape, job, run, publish, and unpublish links.
- [ ] Change Knowledge and Web Scraping components to receive this context explicitly and remove hardcoded /workspace/{slug} links, API paths, and review hrefs.
- [ ] Preserve breadcrumb/tab behavior for both portals and ensure every link remains in the portal where the user began.
- [ ] Add the platform sidebar item in the required order: Instansi, Skills, Knowledge, Integrasi MCP, Kesehatan. Keep the workspace Knowledge item and render the tab frame from the portal layout/context rather than pathname-based ownership logic.
- [ ] Keep usePathname solely for visual sidebar active-state presentation; do not use it to construct authorization, resource scope, institution ownership, or API requests.
- [ ] Preserve all current empty, filtered-empty, processing, failure, recovery, parse-review, Markdown, preview, replace, retry, delete, publish/unpublish, and scrape-review states in both contexts.
- [ ] Run component tests:

      cd systems/platform/web
      npx vitest run tests/components/admin-shell.test.tsx tests/components/knowledge-items.test.tsx tests/components/knowledge-source-detail.test.tsx tests/components/knowledge-item-detail.test.tsx tests/components/knowledge-intake-queue.test.tsx tests/components/scrape-job-collection.test.tsx tests/components/scrape-job-detail.test.tsx tests/components/job-result-review.test.tsx

      Expected result: the same resource IDs render in both portal contexts, all generated links use the initiating portal, and global copy/navigation is present.

- [ ] Commit as feat(knowledge): add explicit global portal presentation.

## Task 9: Add the platform route family and share action/API adapters with workspace routes

**Files:**

- Create systems/platform/web/app/(management)/platform/knowledge/layout.tsx
- Create systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/layout.tsx
- Create systems/platform/web/app/(management)/platform/knowledge/page.tsx
- Create systems/platform/web/app/(management)/platform/knowledge/[sourceId]/page.tsx
- Create systems/platform/web/app/(management)/platform/knowledge/[sourceId]/review/page.tsx
- Create systems/platform/web/app/(management)/platform/knowledge/[sourceId]/original/route.ts
- Create systems/platform/web/app/(management)/platform/knowledge/batches/[batchId]/page.tsx
- Create the platform Web Scraping pages under systems/platform/web/app/(management)/platform/knowledge/web-scraping/ for page.tsx, new/page.tsx, results/page.tsx, jobs/[jobId]/page.tsx, runs/page.tsx, and runs/[runId]/page.tsx
- Create systems/platform/web/app/(management)/platform/knowledge/actions.ts
- Create systems/platform/web/lib/api/knowledge-routes.ts
- Create platform API routes under systems/platform/web/app/api/platform/knowledge/[sourceId]/ and systems/platform/web/app/api/platform/scrape-jobs/ mirroring the existing workspace publish/unpublish and job CRUD/review/retry/cancel/fail/selections routes
- Modify all existing workspace Knowledge pages/actions/API routes to call the shared adapters with workspace context
- Update route/component tests, including knowledge-publication-routes.test.ts, web-scrape-job-routes.test.ts, and web-scrape-legacy-routes.test.ts

**Interfaces:**

- Platform pages consume requirePlatformAdmin(); workspace pages consume requireInstitutionAdmin(slug).
- Shared page/action/API adapters consume a trusted KnowledgeAuthorizationContext and KnowledgeRouteContext, then call the global services from Tasks 4 and 6.
- Browser forms may submit only resource IDs, form fields, expected versions, idempotency keys, and UI operation values; adapters derive actor, portal, context institution, and Space server-side.

**Steps:**

- [ ] Add the platform Knowledge layout that verifies the Platform Admin and renders the explicit platform route context/tab frame.
- [ ] Add the matching workspace Knowledge layout that verifies the active institution-admin context and renders the workspace route context/tab frame without changing the global resource key.
- [ ] Extract the existing workspace page data/rendering into shared server helpers or shared presentational components, then use them from platform and workspace page files without duplicating global data logic.
- [ ] Implement every platform route in the required route family and make every corresponding workspace route remain available with the same resource rows and statuses.
- [ ] Refactor server actions so both portal action files bind the route's trusted context before calling create/edit/review/batch/publication services; revalidate global tags and initiating portal paths.
- [ ] Add platform API auth guards and route adapters for Knowledge publication and all Web Scraping operations. Keep response status/error behavior identical between portal families and avoid existence leaks.
- [ ] Refactor the original-file route handler to use global source lookup plus server-side authorization, global Storage paths, short-lived signed URLs, sanitized HTML, and the existing restrictive response headers.
- [ ] Verify links for source detail, review, original, batches, scrape jobs, runs, results, publish, unpublish, retry, and redirects remain under /platform/knowledge or the initiating /workspace/{slug}/knowledge.
- [ ] Run route and type checks:

      cd systems/platform/web
      npx vitest run tests/unit/knowledge-publication-routes.test.ts tests/unit/web-scrape-job-routes.test.ts tests/unit/web-scrape-legacy-routes.test.ts
      npm run typecheck
      npm run lint

      Expected result: every required platform route resolves, workspace routes remain functional, platform and workspace mutations target the same global IDs, and no route trusts a browser-selected institution/Space.

- [ ] Commit as feat(knowledge): expose global Knowledge in platform portal.

## Task 10: Make worker/deployment configuration global and remove tenant-era runtime paths

**Files:**

- Modify systems/platform/web/worker/knowledge-worker.ts
- Modify systems/platform/web/worker/scraping-worker.ts
- Modify systems/platform/web/lib/env.ts
- Modify systems/platform/.env.example
- Modify .env.example
- Modify systems/platform/compose.yml
- Modify compose.dev.yml
- Modify systems/platform/web/package.json
- Remove institution-concurrency and tenant-cutover references from current worker/docs/config code
- Update systems/platform/web/tests/unit/scraping-worker-heartbeat.test.ts, web-scrape-worker.test.ts, knowledge-worker.test.ts, and deployment/config tests

**Interfaces:**

- Workers consume only GLOBAL_KNOWLEDGE_SPACE_ID and global queue/RPC contracts; they use service role as internal transport and never as user authorization.
- Runtime configuration retains SCRAPING_GLOBAL_CONCURRENCY; SCRAPING_INSTITUTION_CONCURRENCY is removed.
- The application and workers honor maintenance mode and do not start mixed-mode processing.

**Steps:**

- [ ] Change Knowledge and Scraping worker constructors, dependency seams, and fake clients from institution-specific client selection to one global client/namespace while preserving test injection.
- [ ] Remove all worker institution filters from claims, leases, retries, indexing, cleanup, and heartbeat-related resource lookups; keep only non-Knowledge institution data used by unrelated features.
- [ ] Remove SCRAPING_INSTITUTION_CONCURRENCY from environment schemas, examples, Compose files, and worker startup; keep global concurrency with a bounded validated value.
- [ ] Add a startup guard that checks the global schema/checkpoint and refuses to run when the database is in maintenance mode or when required global tables/functions are missing.
- [ ] Remove current runtime references to old Firecrawl/Knowledge cutover and snapshot backfill commands; retain historical migration files only as immutable migration history, not executable compatibility code.
- [ ] Run worker/config tests and package validation:

      cd systems/platform/web
      npx vitest run tests/unit/knowledge-worker.test.ts tests/unit/web-scrape-worker.test.ts tests/unit/scraping-worker-heartbeat.test.ts
      npm run typecheck
      npm run build

      Expected result: workers claim only global jobs, startup fails closed during maintenance/mixed schema, and the production image has no institution-scoped Knowledge worker configuration.

- [ ] Commit as refactor(workers): run Knowledge and Scraping globally.

## Task 11: Add complete schema, security, cross-portal, and E2E acceptance coverage

**Files:**

- Create systems/platform/web/tests/e2e/global-knowledge-space.spec.ts
- Update systems/platform/web/tests/e2e/knowledge-upload-review.spec.ts
- Update systems/platform/web/tests/e2e/knowledge-inline-editing.spec.ts
- Update systems/platform/web/tests/e2e/web-scraping.spec.ts
- Update systems/platform/web/tests/e2e/management-accessibility.spec.ts
- Update all Knowledge, LightRAG, Web Scraping, audit, Skill Creator, RLS, Storage, migration, and route tests touched by the new signatures
- Modify systems/platform/web/scripts/verify-global-knowledge-cutover.ts
- Create systems/platform/web/tests/integration/global-knowledge-space.test.ts

**Interfaces:**

- Consumes the final database types, route adapters, global workers, portal contexts, and cutover verifier.
- Produces evidence for singleton schema, authorization, no data leakage, shared portal behavior, lifecycle recovery, and the six required E2E flows.

**Steps:**

- [ ] Add SQL assertions that only global is insertable, every affected current table has a required global FK, no affected table has tenant ownership/composite FKs, mutation RPCs reject invalid actor states, and internal queues/mappings/artifacts are unavailable to untrusted roles.
- [ ] Add security tests for disabled users, non-admins, inactive memberships/institutions, browser-supplied institution/Space values, original/signed URL access, sanitized audit/log/failure output, and citation rejection.
- [ ] Add cross-portal integration coverage proving equal IDs/counts/statuses/batches/jobs, mutations from either portal are shared, links stay in the initiating portal, global headers/nav render, Skill Creator platform/workspace both use global Knowledge, and cache invalidation crosses portals.
- [ ] Add the six E2E scenarios from the spec: empty post-cutover state; platform create/publish/retrieve; workspace edit/unpublish/retrieval removal; workspace scrape review/promotion visible on platform; both-portal lifecycle recovery/conflict/failure/deletion; and the repository/code-scan check.
- [ ] Add the production code scan to inspect runtime app/, components/, lib/knowledge/, lib/lightrag/, lib/web-scraping/, lib/skill-creator/knowledge.ts, worker/, current RPC definitions, and Storage policy definitions. Exclude immutable historical migrations and unrelated Skills/MCP ownership, but fail on institution-scoped Knowledge queries, RPC parameters, key derivation, Storage prefixes, fallback branches, or no_platform_knowledge_model.
- [ ] Run the complete local verification suite:

      cd systems/platform/web
      npx supabase db reset --local
      npx supabase test db --local
      npm run typecheck
      npm run lint
      npm test
      npm run test:integration
      npm run test:e2e
      npm run verify:global-knowledge

      Expected result: database, unit, integration, build/lint, E2E, security, and code-scan checks pass with an empty global collection and no legacy runtime path.

- [ ] Commit as test(knowledge): verify global clean-cut acceptance.

## Task 12: Update operations, local development, deployment, and acceptance documentation

**Files:**

- Create docs/operations/global-knowledge-space-cutover.md
- Create docs/quality/global-knowledge-space-acceptance.md
- Update docs/operations/knowledge-inline-editing.md
- Update docs/operations/knowledge-parse-review.md
- Update docs/operations/firecrawl-admin-scraping.md
- Update docs/operations/lightrag-ai-plane.md
- Update docs/operations/monorepo-compose.md
- Update docs/operations/skill-creator.md
- Update docs/quality/knowledge-inline-editing-acceptance.md
- Update docs/quality/knowledge-parse-review-acceptance.md
- Update docs/quality/firecrawl-admin-scraping-acceptance.md
- Update docs/quality/lightrag-mineru-acceptance.md
- Update systems/platform/README.md

**Interfaces:**

- Consumes the final route names, global schema, worker commands, cutover checkpoints, verifier output, and acceptance tests.
- Produces operator-ready instructions that explicitly describe irreversible purge, mandatory maintenance, no backup/backfill/fallback, failure hold behavior, activation gates, and the synthetic smoke test.

**Steps:**

- [ ] Document one global collection, the global key, platform/workspace authorization semantics, shared source visibility, singleton Agent serving, global Storage prefixes, and portal provenance audit semantics.
- [ ] Document the exact nine-step clean-cut procedure, command phases, required preflight counts, remote NOT_FOUND rule, Storage/database purge order, migration/type regeneration, clean-state checks, and synthetic source cleanup.
- [ ] Document local development setup with the global environment/configuration and no institution concurrency setting; keep unrelated Skills/MCP ownership documentation unchanged.
- [ ] Update acceptance matrices for upload, parse review, Markdown editing, publication, Web Scraping, LightRAG, Skill Creator, security, recovery, cross-portal cache behavior, and code scan.
- [ ] Add an explicit “activation blocked” section for failed remote deletion, failed Storage purge, non-empty queues, active leases, missing global schema, audit guard failure, or any code-scan match.
- [ ] Run a documentation link/search check:

      rg -n "global|platform/knowledge|knowledge-files/global|web-scrape-files/global|maintenance|clean cut|no fallback|SCRAPING_INSTITUTION_CONCURRENCY" docs systems/platform/README.md

      Expected result: required global/cutover guidance is present and institution-specific Knowledge configuration is absent from current operational docs.

- [ ] Commit as docs(knowledge): document global clean-cut operations.

## Final release verification

Before claiming completion, execute the release gate in this order:

- [ ] Deploy the maintenance-aware application and apply 20260804100000_knowledge_cutover_control.sql.
- [ ] Set maintenance mode and verify both management mutation paths return the maintenance error before stopping workers.
- [ ] Stop the Knowledge and Scraping workers and confirm no active leases.
- [ ] Run npm run knowledge:cutover -- --phase=preflight, then the remote, Storage, and database purge phases; stop on any ambiguous result.
- [ ] Apply 20260804110000_global_knowledge_space.sql, regenerate database.types.ts, and deploy the global-only application/workers.
- [ ] Run npm run verify:global-knowledge and the complete local/CI test suite; activation remains blocked on any failure.
- [ ] Start workers, clear maintenance mode only after verification passes, and run the synthetic upload → parse/review → index → publish → retrieve/citation smoke test.
- [ ] Delete the synthetic source through the supported global lifecycle and rerun zero-state checks for the synthetic IDs.

No legacy read, fallback, tenant migration, restoration, or backfill path may remain enabled at release completion.
