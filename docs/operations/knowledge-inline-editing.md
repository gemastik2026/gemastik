# Knowledge Inline Editing — Operations Runbook

This runbook describes the staged rollout of inline knowledge editing and the
final snapshot-ingestion enforcement gate. Every gate is additive; none deletes
revision, audit, original, or snapshot rows. All drill-down queries use
`(institution_id, source_id)` filters and **never** select Markdown, Storage
paths, source URLs, or raw errors into evidence. Redact the project reference
and all secrets in any captured output.

## Object Model Summary

- `knowledge_source_revisions` now stores immutable complete payloads
  (`title_snapshot`, `content_storage_bucket`, `content_storage_path`,
  `content_checksum` = lowercase SHA-256 hex). The table check constraint
  `knowledge_revisions_complete_payload_check` rejects any incomplete
  INSERT/UPDATE except historical `content_unavailable` rows (null title +
  null path).
- `knowledge_sources.latest_revision_id` and `active_revision_id` are separate:
  latest always points at the newest saved revision; active only moves when an
  index completes.
- `knowledge_sources.edit_version` increments on every save; saves carry an
  optimistic expected version.
- Audit actions: `knowledge.source.edit_started`, `knowledge.source.edit_indexed`,
  `knowledge.source.edit_failed`, `knowledge.source.edit_superseded`. Metadata
  carries only revision/job IDs and content checksums — never Markdown or paths.

## The Nine Release Gates

### 1. Preflight

Record, for the operator archive (redacted):

- current migration list (`supabase_migrations.schema_migrations`);
- worker and application versions;
- counts by source kind/status:
  ```sql
  select kind, status, count(*)
  from public.knowledge_sources
  group by kind, status
  order by kind, status;
  ```
- pending/processing jobs:
  ```sql
  select operation, status, count(*)
  from public.knowledge_jobs
  where status in ('pending', 'processing')
  group by operation, status;
  ```
- incomplete payloads (historical `content_unavailable` rows):
  ```sql
  select count(*) as incomplete_payloads
  from public.knowledge_source_revisions
  where title_snapshot is null
     or content_storage_bucket is null
     or content_storage_path is null
     or content_checksum is null;
  ```
- latest/active mismatch lag:
  ```sql
  select count(*) as latest_active_lag
  from public.knowledge_sources s
  where s.latest_revision_id is not null
    and s.active_revision_id is distinct from s.latest_revision_id;
  ```
- private bucket policies on `knowledge-files` (review policy SQL, do not copy
  object paths).

### 2. Release A

Deploy the additive storage/lifecycle migrations and the snapshot-aware worker
while old ingestion remains callable. Verify:

- old serving mappings are intact:
  ```sql
  select count(*) as serving_mappings
  from public.lightrag_document_mappings
  where state = 'serving';
  ```
- parse jobs still flow (`knowledge_jobs.operation = 'parse_document'`).

### 3. Inventory

Run the backfill inventory (read-only):

```bash
npm run backfill:knowledge-snapshots:inventory -- --batch-size 100
```

Review the stored / unavailable / conflict counts **per tenant**:

```sql
select institution_id, count(*) as rows, count(*) filter (where title_snapshot is null) as unavailable
from public.knowledge_source_revisions
group by institution_id;
```

### 4. Backfill

Apply per institution in batches:

```bash
npm run backfill:knowledge-snapshots:apply
npm run backfill:knowledge-snapshots:verify
```

Require zero conflicts/failures and reconcile any `content_unavailable` IDs
(ID-only list; no content). Confirm no parser/fetch/index call occurred during
backfill (review the script's dependency graph and worker logs for the window).

### 5. Release B

Deploy snapshot-complete ingestion support and the detail editor. Verify every
new revision carries a complete payload and the four audit actions fire:

```sql
select action, count(*)
from public.audit_events
where action in (
  'knowledge.source.edit_started',
  'knowledge.source.edit_indexed',
  'knowledge.source.edit_failed',
  'knowledge.source.edit_superseded'
)
group by action
order by action;
```

### 6. Smoke

File/text/web open + save, concurrent save conflict, failure + unchanged
retry, delete-during-index, original access, and Gov-Agent old-to-new cutover
(see `tests/acceptance/lightrag-gov-agent.test.ts` UC-8).

### 7. Enforcement

Apply the final enforcement migration
(`*_knowledge_snapshot_ingestion_enforcement.sql`) only after application
searches and production metrics show no incomplete-RPC caller. Before applying,
execute and archive this read-only gate with the recorded Release B timestamp:

```sql
select count(*) as incomplete_post_release_b
from public.knowledge_source_revisions
where created_at >= :'release_b_cutoff'::timestamptz
  and (
    title_snapshot is null
    or content_storage_bucket is null
    or content_storage_path is null
    or content_checksum is null
  );
```

Bind `release_b_cutoff` to the exact ISO-8601 timestamp recorded by the Release
B evidence, through the secret-managed read-only SQL runner. Expected result is
`0`; any non-zero result blocks the migration and triggers source-by-source
investigation.

The migration drops `reindex_knowledge_source(uuid,uuid,uuid)`,
`create_knowledge_revision(uuid,uuid,uuid)`,
`retry_knowledge_source(uuid,uuid,uuid)`, and `retry_knowledge_index(uuid,uuid)`
(no CASCADE) and re-affirms `service_role` grants for the complete-payload
functions. It drops no columns and deletes no rows.

### 8. Observation

Monitor through at least one maximum job retry/lease window:

- superseded-job rate:
  ```sql
  select count(*) from public.knowledge_jobs where status = 'superseded';
  ```
- lease loss and orphan cleanup codes (worker logs by code; no raw errors);
- index latency/failure, latest-active lag, and mapping deletion backlog:
  ```sql
  select count(*) as delete_backlog
  from public.lightrag_document_mappings
  where state in ('deleting', 'pending_deactivation');
  ```

### 9. Legacy fallback removal

After no pending/processing incomplete-revision job remains, remove the
worker's legacy ingestion fallback in a follow-up change (application code, not
this migration).

## Rollback (no data loss)

- Before final enforcement, roll back the UI/application first while leaving
  additive columns, snapshots, and RPCs in place. Keep the snapshot-aware worker
  deployed because it handles both old and new jobs.
- Never reverse `latest_revision_id`, `edit_version`, snapshots, audit rows,
  enum labels, or backfill data.
- If new saves must be stopped, disable the action at the application
  deployment boundary rather than deleting latest revisions.
- After final enforcement or the creation of nullable-revision parse jobs, do
  not deploy the old worker/application; roll forward with the snapshot-aware
  build.
- A failed new index needs no active-pointer repair because the old mapping
  stays serving.
- If backfill verification fails, stop before UI/enforcement, retain
  unreferenced uploads for orphan review, correct the specific source, and
  replay idempotently.

## Release Boundaries

- **Release A** — storage and lifecycle foundation: expansion/lifecycle
  migrations, snapshot-aware worker, inventory/backfill/verify, old ingestion
  compatibility.
- **Release B** — snapshot-complete product path: ingestion-support SQL,
  updated ingestion services and worker, detail editor, smoke tests.
- **Release C** — enforcement: the final migration after the observation gate,
  regenerated deployed database types, legacy fallback retained only until
  every incomplete compatibility job drains.

Do not combine Release A and final enforcement in one unattended migration
push. Each boundary requires its preceding database, backfill, worker, and
smoke evidence.
