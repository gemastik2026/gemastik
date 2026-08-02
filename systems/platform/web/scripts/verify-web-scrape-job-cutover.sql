-- Verify the reconciled job-owned web-scraping model after the cleanup migration.
-- Read-only; run against the migrated local database:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/verify-web-scrape-job-cutover.sql

\pset pager off

-- 1. The legacy configuration model is gone.
select exists (
  select 1 from information_schema.tables
  where table_schema = 'public' and table_name = 'web_scrape_configs'
) as legacy_config_table_exists;

select exists (
  select 1 from information_schema.tables
  where table_schema = 'public' and table_name = 'web_scrape_bulk_operations'
) as legacy_bulk_table_exists;

select exists (
  select 1 from information_schema.tables
  where table_schema = 'public' and table_name = 'web_scrape_run_items'
) as legacy_run_items_table_exists;

-- 2. Attempts are job-owned; the configuration columns are gone.
select
  count(*) filter (where job_id is null) as unlinked_attempts,
  count(*) as total_attempts
from public.web_scrape_runs;

select column_name
from information_schema.columns
where table_schema = 'public' and table_name = 'web_scrape_runs'
  and column_name in ('config_id', 'config_version', 'config_snapshot', 'input_urls')
order by column_name;

-- 3. Results expose only the approved result vocabulary as `state`.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'web_scrape_item_revisions'
  and column_name in ('job_id', 'attempt_id', 'result_kind', 'state')
order by column_name;

select
  count(*) filter (where job_id is null) as null_job_id,
  count(*) filter (where attempt_id is null) as null_attempt_id,
  count(*) filter (where result_kind is null) as null_result_kind,
  count(*) filter (where state is null) as null_state
from public.web_scrape_item_revisions;

select e.enumlabel as result_state_value
from pg_enum e
join pg_type t on t.oid = e.enumtypid
where t.typname = 'web_scrape_result_state'
order by e.enumsortorder;

select exists (
  select 1 from pg_type t where t.typname = 'web_scrape_candidate_state'
) as legacy_candidate_state_enum_exists;

-- 4. Page identity is unique per (institution_id, canonical_url).
select count(*) as duplicate_page_keys
from (
  select institution_id, canonical_url
  from public.web_scrape_items
  group by institution_id, canonical_url
  having count(*) > 1
) dup;

-- 5. Every indexed document carries a complete immutable artifact reference.
select
  count(*) filter (where artifact_bucket is null
    or artifact_storage_key is null
    or artifact_media_type is null
    or artifact_checksum is null) as incomplete_artifact_refs
from public.knowledge_indexed_documents;

-- 6. The schedule-claim path no longer exists.
select exists (
  select 1 from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'claim_due_web_scrape_configs'
) as scheduler_claim_rpc_exists;

select exists (
  select 1 from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'create_web_scrape_config'
) as config_creation_rpc_exists;

-- 7. The cutover advisory-lock helper is present for serialized prepares.
select exists (
  select 1 from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'web_scrape_cutover_try_lock'
) as cutover_lock_helper_exists;

-- 8. The legacy bulk/promotion RPCs are fully gone (no signature-mismatched
-- drops may leave them referencing the dropped tables/enums).
select exists (
  select 1 from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (
    'update_web_scrape_bulk_item',
    'claim_expired_web_scrape_revisions',
    'prepare_web_scrape_promotion',
    'fail_web_scrape_promotion'
  )
) as legacy_bulk_promotion_rpc_exists;
