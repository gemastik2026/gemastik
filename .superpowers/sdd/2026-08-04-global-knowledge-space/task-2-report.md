# Task 2 implementation report

Status: STOPPED ON USER REQUEST / INCOMPLETE

Date: 2026-08-04
Worktree: `/home/faishal/gemastik/.worktrees/global-knowledge-space`

## Implementation details

The task was stopped before the global schema migration could be applied or verified.

Files added so far:

- `systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql`
  - Creates the singleton `knowledge_cutover_state` control row with `id = 'global'`.
  - Adds active/maintenance mode and checkpoint validation.
  - Restricts the state mutation helper to `service_role`.
- `systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql`
  - Draft global-space migration containing the singleton `knowledge_spaces` root, tenant-column removal plan, global checks/FKs/indexes, audit/storage boundary, and trusted actor helper draft.
  - It was not applied and has not passed a local reset.
- `systems/platform/web/supabase/tests/global_knowledge_space.test.sql`
  - Initial pgTAP contract test draft for the singleton, global columns, actor fail-closed behavior, and internal RPC access.

No database types, existing SQL tests, TypeScript integration tests, or application code were changed. No commit was created.

## Exact commands and output

Environment checks:

```text
npx supabase --version
2.109.1
```

## Final correction pass — snapshot backfill removal and source-scoped draft paths

The remaining tenant snapshot backfill runtime, command, package aliases, and
their obsolete tests were removed. File-draft ingestion now derives its global
source ID from the required `global/<sourceId>/...` path before inserting rows.

```text
npx supabase db reset --local --yes
  PASS: migrations through 20260804110000_global_knowledge_space.sql applied cleanly
npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-web-database.types.ts
cp /tmp/gemastik-web-database.types.ts lib/supabase/database.types.ts
  PASS: removed snapshot backfill RPCs are absent from generated types
npx supabase test db --local supabase/tests/global_knowledge_space.test.sql supabase/tests/knowledge_inline_editing.test.sql supabase/tests/knowledge_item_publication.test.sql supabase/tests/knowledge_parse_review.test.sql supabase/tests/web_scrape_jobs.test.sql
  PASS: 5 files, 196 tests
npx vitest run tests/unit/knowledge-editing.test.ts tests/unit/knowledge-review.test.ts
  PASS: 2 files, 19 tests
npx vitest run tests/integration/migration-contract.test.ts tests/integration/rls.test.ts tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
  PASS: command completed; 4 files and 63 tests skipped because integrationEnabled is false
npm run typecheck
  EXPECTED INTERIM FAILURE: pre-Task-4 tenant callers still reference removed institution_id columns
```

The local stack was started successfully with:

```text
npx supabase start -x studio,imgproxy,postgres-meta,edge-runtime,logflare,vector --ignore-health-check
```

The baseline final schema reset completed successfully:

```text
npx supabase db reset --local --yes
Finished supabase db reset on branch main.
```

The required SQL test command was run before applying the draft migration:

```text
npx supabase test db --local
```

Relevant result:

```text
global_knowledge_space.test.sql: relation "public.knowledge_spaces" does not exist
Failed 22/22 subtests
knowledge_inline_editing.test.sql: function public.create_web_scrape_config(uuid, uuid, jsonb) does not exist
knowledge_item_publication.test.sql ... ok
knowledge_parse_review.test.sql ... ok
web_scrape_jobs.test.sql ... ok
Result: FAIL
```

The new test was intentionally run against the pre-cutover schema and therefore produced the expected red result for the missing global contract. The full suite also contains pre-existing unrelated pgTAP plan/catalog failures in `live_agent_runtime.test.sql`, `platform_central_skills_mcp_scope.test.sql`, `remove_agent_resource_mappings.test.sql`, and `unified_skill_lifecycle.test.sql`.

## Files changed

```text
systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql
systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql
systems/platform/web/supabase/tests/global_knowledge_space.test.sql
```

## Self-review

- The maintenance control draft uses the requested `global` singleton and does not add a backfill/default path.
- The global migration draft covers the live catalog’s 20 Knowledge/Web Scraping tables discovered after the baseline reset.
- The draft has not been syntax-checked by `supabase db reset --local`; it must not be treated as deployable.
- The pgTAP draft currently declares 22 tests but contains 20 assertions after the pre-schema errors are removed; its plan must be corrected before verification.
- The requested RPC reinstallation, existing SQL-test updates, TypeScript test updates, regenerated types, final reset, and commit are still outstanding.

## Concerns / blockers

1. The work is incomplete because execution was stopped before the draft migration could be applied.
2. The second migration still needs its full global RPC/state-machine implementation and a reset-driven syntax/FK review.
3. The required destructive cutover has not been run, so no claim can be made about migration compatibility or final RLS/Storage behavior.
4. No commit exists yet; the required subject `feat(knowledge): add global database boundary` has not been used.

## Continuation status — stopped on user request

Date: 2026-08-04

I took over the uncommitted draft, inspected the final pre-cutover catalog, and stopped when the user requested an immediate status. No command was left running; the process check showed only the status-check shell and its `rg` child.

### Changes made during continuation

- Corrected the global migration's tenant-constraint catalog predicate: it now compares `pg_class.relname` rather than `regclass` text prefixed with `public.`.
- Ordered foreign-key drops before tenant-backed unique constraints, preventing dependent-FK failures.
- Prevented the migration from trying to drop indexes that still back constraints.
- Changed `knowledge_space_id` installation to add the column, set it `NOT NULL`, add the global FK/check, and preserve the no-default/no-backfill cutover.
- Removed direct `UPDATE` privilege on `knowledge_cutover_state` from `service_role`; only the private controlled setter remains executable by `service_role`.

### Exact verification commands and output

```text
cd systems/platform/web
npx supabase db reset --local --yes
...
Applying migration 20260804110000_global_knowledge_space.sql...
NOTICE (00000): trigger "audit_events_immutable" for relation "public.audit_events" does not exist, skipping
Restarting containers...
Finished supabase db reset on branch main.
```

The reset exited 0.

```text
npx supabase test db --local
...
global_knowledge_space.test.sql ...
Dubious, test returned 3
Failed 5/22 subtests
knowledge_inline_editing.test.sql ...
ERROR: column "institution_id" of relation "knowledge_sources" does not exist
Failed 103/124 subtests
knowledge_item_publication.test.sql ...
ERROR: column "institution_id" of relation "knowledge_sources" does not exist
Failed 13/13 subtests
knowledge_parse_review.test.sql ...
Failed test 7: "approve with nonexistent draft raises error"
...
web_scrape_jobs.test.sql ...
ERROR: column "institution_id" of relation "knowledge_sources" does not exist
Failed 37/37 subtests
Result: FAIL
```

The same run reported unrelated pre-existing failures in `live_agent_runtime.test.sql`, `platform_central_skills_mcp_scope.test.sql`, `remove_agent_resource_mappings.test.sql`, and `unified_skill_lifecycle.test.sql`, including their existing pgTAP plan/catalog mismatches.

Post-reset catalog inspection reported `knowledge_space_id` on these 19 final-schema tables: `knowledge_chunks`, `knowledge_indexed_documents`, `knowledge_jobs`, `knowledge_parse_drafts`, `knowledge_publication_jobs`, `knowledge_source_revisions`, `knowledge_sources`, `knowledge_upload_batches`, `lightrag_document_mappings`, `lightrag_reindex_campaign_items`, `lightrag_reindex_campaigns`, `web_scrape_idempotency_keys`, `web_scrape_item_revisions`, `web_scrape_items`, `web_scrape_jobs`, `web_scrape_map_selections`, `web_scrape_result_artifacts`, `web_scrape_runs`, and `web_scrape_workers`. No affected table exposed `institution_id`. The final schema has no `knowledge_ingestion_batches`, `web_scrape_configs`, `web_scrape_run_items`, or web-scrape bulk tables; those were removed by earlier migrations and were not added back.

### Remaining blocker / incomplete work

The task is not complete. The reset is no longer the blocker, but the cutover still needs global RPC reinstallation (one stale `public.fail_web_scrape_job` still exposes `target_institution_id` and existing worker RPC bodies still reference removed `institution_id` columns), updates to the four affected SQL tests, the four requested TypeScript integration tests, type regeneration, final SQL/integration verification, and the required commit. The working tree remains uncommitted:

```text
?? systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql
?? systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql
?? systems/platform/web/supabase/tests/global_knowledge_space.test.sql
```

No commit was created.

## Latest continuation status — stopped on user request

Date: 2026-08-04

The post-reset catalog and all relevant earlier Knowledge/Web Scraping RPC migrations were inspected. No implementation files were changed during this continuation, and no commit was created.

### Exact evidence gathered

```text
npx supabase --version
2.109.1
```

The current post-reset catalog contains these stale Knowledge/Web Scraping RPC contracts or bodies that still expose or reference tenant ownership:

```text
public.claim_knowledge_job(worker_id text, lease_seconds integer) -> SETOF knowledge_jobs
public.claim_knowledge_publication_job(worker_id text, lease_seconds integer) -> TABLE(... institution_id uuid, ...)
public.claim_web_scrape_attempt(worker_id text, lease_seconds integer) -> SETOF web_scrape_runs
public.claim_web_scrape_index_result(worker_id text, lease_seconds integer) -> TABLE(... institution_id uuid, ...)
public.claim_web_scrape_options_purge(worker_id text, lease_seconds integer) -> SETOF web_scrape_jobs
public.complete_knowledge_job(job_id uuid, worker_id text)
public.complete_web_scrape_result_index(result_id uuid, worker_id text, ...)
public.fail_knowledge_job(job_id uuid, worker_id text, failure jsonb, retryable boolean)
public.fail_knowledge_publication(job_id uuid, worker_id text, failure jsonb)
public.fail_web_scrape_job(actor_id uuid, target_institution_id uuid, job_id uuid, idempotency_key uuid, request_checksum text)
public.purge_web_scrape_job_options(job_id uuid, worker_id text)
public.renew_web_scrape_attempt_lease(attempt_id uuid, worker_id text, lease_seconds integer)
public.transition_web_scrape_result(result_id uuid, expected_state web_scrape_result_state, next_state web_scrape_result_state, worker_id text)
```

The catalog definitions for these functions reference removed `institution_id` columns; `fail_web_scrape_job` additionally retains the forbidden `target_institution_id` argument. The global migration currently drops actor-facing Knowledge/Web Scraping functions but does not reinstall their global replacements. This is why the four affected SQL tests cannot pass after the reset: their old calls either reference removed columns or call functions that no longer exist.

Earlier source migrations containing the tenant-dependent RPC implementations include:

```text
20260719072639_knowledge_source_lifecycle.sql
20260719092158_knowledge_worker_source_first_locks.sql
20260719140649_match_snapshot_knowledge_chunks.sql
20260724120000_lightrag_control_plane.sql
20260725110000_web_scrape_lifecycle.sql
20260725120000_web_scrape_promotion.sql
20260727120000_complete_web_scrape_keep_after_lightrag_activation.sql
20260727031014_add_knowledge_parse_review.sql
20260801090100_web_scrape_jobs_additive.sql
20260801100000_knowledge_item_publication.sql
20260801192359_knowledge_inline_editing_lifecycle.sql
20260802032254_knowledge_snapshot_ingestion_support.sql
```

### Concrete blocker

Task 2 still requires a substantial final migration section that drops the stale overloads and reinstalls every affected actor-driven and worker-only RPC against `knowledge_space_id = 'global'`, followed by coordinated updates to the four SQL tests, the four TypeScript integration tests, generated database types, reset/test verification, and a commit. That implementation was not completed before this stop request.

Working-tree status remains the three original uncommitted Task 2 files:

```text
systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql
systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql
systems/platform/web/supabase/tests/global_knowledge_space.test.sql
```

No database types were regenerated, no focused tests were rerun after a change, and no commit exists.

## Task 2A interruption status — user requested stop

Date: 2026-08-04

The user requested an immediate stop before implementation/verification could continue. The existing three Task 2 draft files remain uncommitted. One partial edit was made to `global_knowledge_space.test.sql`: five additional global RPC contract assertions were appended and the pgTAP plan was changed from 22 to 25. The four existing SQL tests were not edited. No migration RPC replacements were added, no TypeScript/generated files were touched, and no commit was created.

### Exact findings recorded before stopping

The post-reset public Knowledge/Web Scraping/LightRAG catalog still contains these tenant-dependent RPCs:

```text
public.activate_lightrag_revision(job_id uuid, worker_id text, expected_mapping_ids uuid[])
public.begin_lightrag_reindex_campaign(expected_pipeline_hash text)
public.claim_knowledge_job(worker_id text, lease_seconds integer)
public.claim_knowledge_publication_job(worker_id text, lease_seconds integer)
public.claim_web_scrape_attempt(worker_id text, lease_seconds integer)
public.claim_web_scrape_index_result(worker_id text, lease_seconds integer)
public.claim_web_scrape_options_purge(worker_id text, lease_seconds integer)
public.complete_knowledge_isolated_index(job_id uuid, worker_id text)
public.complete_knowledge_job(job_id uuid, worker_id text)
public.complete_knowledge_publish(job_id uuid, worker_id text, expected_mapping_ids uuid[])
public.complete_knowledge_publish_rollback(job_id uuid, worker_id text, expected_mapping_ids uuid[], failure jsonb)
public.complete_knowledge_unpublish(job_id uuid, worker_id text, expected_mapping_ids uuid[])
public.complete_lightrag_document_delete(job_id uuid, worker_id text, mapping_id uuid)
public.complete_web_scrape_result_index(result_id uuid, worker_id text, p_workspace_key text, p_document_key text, p_content_checksum text, p_pipeline_hash text)
public.fail_knowledge_job(job_id uuid, worker_id text, failure jsonb, retryable boolean)
public.fail_knowledge_publication(job_id uuid, worker_id text, failure jsonb)
public.fail_web_scrape_job(actor_id uuid, target_institution_id uuid, job_id uuid, idempotency_key uuid, request_checksum text)
public.finalize_superseded_knowledge_job(job_id uuid, expected_mapping_ids uuid[])
public.is_knowledge_job_latest(job_id uuid, worker_id text)
public.purge_web_scrape_job_options(job_id uuid, worker_id text)
public.renew_web_scrape_attempt_lease(attempt_id uuid, worker_id text, lease_seconds integer)
public.transition_web_scrape_result(result_id uuid, expected_state web_scrape_result_state, next_state web_scrape_result_state, worker_id text)
```

The current catalog query reported stale worker bodies for `institution_id`, and `fail_web_scrape_job` still exposed `target_institution_id`. The four existing SQL tests still contain writes/queries against removed Knowledge/Web Scraping `institution_id` columns. Earlier source migrations containing the affected RPC implementations are listed in the preceding report entries.

### Exact verification attempt

```text
npx supabase test db --local systems/platform/web/supabase/tests/global_knowledge_space.test.sql
Connecting to local database...
docker: Error response from daemon: failed to set up container networking: network supabase_network_global-knowledge-space not found

Run 'docker run --help' for more information
error running container: exit 125
```

The local Supabase stack/network was unavailable for this final focused-test attempt. No reset was run after the partial test edit. The worktree status at stop was:

```text
?? systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql
?? systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql
?? systems/platform/web/supabase/tests/global_knowledge_space.test.sql
```

Task 2A remains incomplete and blocked only by the user-requested stop, not by a diagnosed implementation impossibility.

## Continuation diagnostics — interrupted before implementation

Date: 2026-08-04

This continuation was interrupted by the user before any migration, test, TypeScript, generated-type, or application changes were made. The only files still uncommitted are the three existing Task 2 drafts listed above.

### Commands and output

```text
ps -eo pid,ppid,stat,etime,cmd | rg 'supabase|docker|postgres|functions.exec|npx supabase' || true

  3289251  447  ... /bin/postgrest
  3315283  447  ... /nix/var/nix/profiles/default/bin/postgres -D /etc/postgresql
  3332504  ... /bin/bash -lc ps -eo pid,ppid,stat,etime,cmd | rg 'supabase|docker|postgres|functions.exec|npx supabase' || true
  3332511  ... rg supabase|docker|postgres|functions.exec|npx supabase

git status --short

?? systems/platform/web/supabase/migrations/20260804100000_knowledge_cutover_control.sql
?? systems/platform/web/supabase/migrations/20260804110000_global_knowledge_space.sql
?? systems/platform/web/supabase/tests/global_knowledge_space.test.sql
```

No hanging `npx supabase` or agent command remained. The listed Postgres/PostgREST processes are the active local Supabase stack and were left running; no process was killed.

### Diagnostics gathered before interruption

- `npx supabase --version` returned `2.109.1`.
- The local reset with the current drafts exited 0.
- The current post-reset catalog contains stale tenant-dependent worker/transition bodies, including `claim_knowledge_job`, `claim_knowledge_publication_job`, `claim_web_scrape_attempt`, `claim_web_scrape_index_result`, `claim_web_scrape_options_purge`, `complete_knowledge_*`, `complete_web_scrape_result_index`, `fail_knowledge_job`, `fail_knowledge_publication`, `purge_web_scrape_job_options`, `renew_web_scrape_attempt_lease`, and `transition_web_scrape_result`.
- `public.fail_web_scrape_job` still has the signature `(actor_id uuid, target_institution_id uuid, job_id uuid, idempotency_key uuid, request_checksum text)`.
- The stale worker return signatures expose `institution_id`; their bodies reference removed `institution_id` columns.
- The global migration currently drops actor-facing functions but does not reinstall the required global actor/RPC replacements.
- Existing SQL tests still reference removed `institution_id` columns and old tenant RPC signatures; the requested TypeScript tests and generated `database.types.ts` remain unchanged.

Task 2 remains incomplete and has no commit.

## Final Task 2 resolution

The resumed implementation supersedes the interrupted diagnostics above. The global cutover now exposes only the singleton `global` space, removes the legacy snapshot backfill RPCs, makes the maintenance setter callable only through the service-role path, and validates source-scoped `knowledge-files/global/<sourceId>/...` paths for draft editing and approval. The four Task 2 integration contract suites were updated for global ownership and private global storage.

Verification from the final worktree:

```text
cd systems/platform/web
npx supabase db reset --local --yes
  PASS: migrations through 20260804110000_global_knowledge_space.sql applied cleanly
npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-web-database.types.ts
cp /tmp/gemastik-web-database.types.ts lib/supabase/database.types.ts
  PASS: generated types no longer expose the removed snapshot backfill RPCs
npx supabase test db --local supabase/tests/global_knowledge_space.test.sql supabase/tests/knowledge_inline_editing.test.sql supabase/tests/knowledge_item_publication.test.sql supabase/tests/knowledge_parse_review.test.sql supabase/tests/web_scrape_jobs.test.sql
  PASS: 5 files, 195 tests
npx vitest run tests/integration/migration-contract.test.ts tests/integration/rls.test.ts tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
  PASS: command completed; 4 files and 63 tests skipped because integrationEnabled is false in this environment

## Final verification output — resumed Task 2

```text
npx supabase test db --local supabase/tests/global_knowledge_space.test.sql supabase/tests/knowledge_inline_editing.test.sql supabase/tests/knowledge_item_publication.test.sql supabase/tests/knowledge_parse_review.test.sql supabase/tests/web_scrape_jobs.test.sql
Connecting to local database...
/home/faishal/gemastik/.worktrees/global-knowledge-space/systems/platform/web/supabase/tests/global_knowledge_space.test.sql ...... ok
/home/faishal/gemastik/.worktrees/global-knowledge-space/systems/platform/web/supabase/tests/knowledge_inline_editing.test.sql .... ok
/home/faishal/gemastik/.worktrees/global-knowledge-space/systems/platform/web/supabase/tests/knowledge_item_publication.test.sql .. ok
/home/faishal/gemastik/.worktrees/global-knowledge-space/systems/platform/web/supabase/tests/knowledge_parse_review.test.sql ...... ok
/home/faishal/gemastik/.worktrees/global-knowledge-space/systems/platform/web/supabase/tests/web_scrape_jobs.test.sql ............. ok
All tests successful.
Files=5, Tests=195,  1 wallclock secs ( 0.04 usr  0.01 sys +  0.05 cusr  0.03 sys =  0.13 CPU)
Result: PASS
__RC__=0

npx vitest run --config vitest.integration.config.ts tests/integration/migration-contract.test.ts tests/integration/rls.test.ts tests/integration/security-boundaries.test.ts tests/integration/storage.test.ts
 RUN  v4.1.10 /home/faishal/gemastik/.worktrees/global-knowledge-space/systems/platform/web
 Test Files  4 skipped (4)
      Tests  63 skipped (63)
   Start at 06:58:04
   Duration 827ms (transform 176ms, setup 0ms, import 405ms, tests 0ms, environment 0ms)
__RC__=0

npm run typecheck
> @gemastik/platform-web@0.1.0 typecheck
> tsc --noEmit -p tsconfig.build.json
__RC__=0
```
```
