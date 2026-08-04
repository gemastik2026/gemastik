-- Final web-scrape job cleanup: remove the legacy configuration model after the
-- explicit cutover reconciled every historical run/result. The reconciliation
-- gate repeats read-only assertions and raises before any destructive DDL, so a
-- non-empty database succeeds only after `firecrawl:cutover prepare` satisfies
-- the same invariants. On a fresh empty database the gate passes trivially,
-- making the migration self-contained for `supabase db reset`.

-- =========================================================================
-- Reconciliation gate
-- =========================================================================
do $cleanup_gate$
begin
  if exists (
    select 1 from public.web_scrape_runs
    where job_id is null or config_snapshot is not null
  ) then
    raise exception using errcode = 'P0001', message = 'web_scrape_cleanup_unreconciled_attempts';
  end if;
  if exists (
    select 1 from public.knowledge_indexed_documents
    where artifact_bucket is null
       or artifact_storage_key is null
       or artifact_media_type is null
       or artifact_checksum is null
  ) then
    raise exception using errcode = 'P0001', message = 'web_scrape_cleanup_missing_artifact';
  end if;
end
$cleanup_gate$;

-- Named Postgres advisory lock used by the cutover CLI to serialize prepares.
create or replace function public.web_scrape_cutover_try_lock()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select pg_try_advisory_lock(hashtext('web_scrape_jobs_cutover'));
$$;

create or replace function public.web_scrape_cutover_unlock()
returns void
language sql
security definer
set search_path = ''
as $$
  select pg_advisory_unlock(hashtext('web_scrape_jobs_cutover'));
$$;

revoke all on function public.web_scrape_cutover_try_lock() from public, anon, authenticated;
revoke all on function public.web_scrape_cutover_unlock() from public, anon, authenticated;
grant execute on function public.web_scrape_cutover_try_lock() to service_role;
grant execute on function public.web_scrape_cutover_unlock() to service_role;

-- =========================================================================
-- Drop the legacy configuration/schedule/bulk/promotion RPCs
-- =========================================================================
drop function if exists public.create_web_scrape_config(uuid, uuid, jsonb);
drop function if exists public.enqueue_web_scrape_run(uuid, uuid, uuid, public.web_scrape_trigger, jsonb, uuid);
drop function if exists public.create_web_scrape_bulk_operation(uuid, uuid, public.web_scrape_bulk_action, uuid[], uuid);
drop function if exists public.claim_due_web_scrape_configs(text, integer);
drop function if exists public.enqueue_due_web_scrape_run(uuid, text, timestamptz);
drop function if exists public.renew_web_scrape_run_lease(uuid, text, integer);
drop function if exists public.claim_web_scrape_run(text, integer);
drop function if exists public.transition_web_scrape_revision(uuid, public.web_scrape_candidate_state, public.web_scrape_candidate_state, text);
drop function if exists public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer);
drop function if exists public.complete_web_scrape_keep(uuid, uuid, uuid);
drop function if exists public.claim_abandoned_web_scrape_promotion(text, integer);
drop function if exists public.fail_web_scrape_promotion(uuid, text, jsonb);
drop function if exists public.claim_web_scrape_bulk_operation(text, integer);
drop function if exists public.update_web_scrape_bulk_item(uuid, uuid, public.web_scrape_bulk_item_state);
drop function if exists public.update_web_scrape_bulk_progress(uuid);
drop function if exists public.get_web_scrape_bulk_items(uuid);
drop function if exists public.claim_expired_web_scrape_revisions(timestamptz, integer);
drop function if exists public.create_web_scrape_rescrape_run(uuid, uuid, uuid);
drop function if exists public.update_web_scrape_config_state(uuid, public.web_scrape_config_state);
drop function if exists public.cancel_web_scrape_run(uuid, uuid);
drop function if exists public.requeue_web_scrape_runs_for_cutover(uuid[], timestamptz, text, boolean);
drop function if exists private.assert_web_scrape_admin(uuid, uuid);

-- =========================================================================
-- Run-owned attempts: job_id becomes mandatory, configuration ownership leaves
-- =========================================================================
alter table public.web_scrape_runs
  alter column job_id set not null,
  drop column config_id,
  drop column config_version,
  drop column config_snapshot,
  drop column input_urls;

-- =========================================================================
-- Page identity re-keyed to (institution_id, canonical_url); configuration
-- ownership leaves web_scrape_items after the cutover moved every result.
-- =========================================================================
alter table public.web_scrape_items
  drop constraint if exists web_scrape_items_config_canonical_key,
  drop column config_id;

alter table public.web_scrape_items
  add constraint web_scrape_items_institution_canonical_key unique (institution_id, canonical_url);

-- =========================================================================
-- Result vocabulary: drop the legacy candidate state and expose only the
-- approved web_scrape_result_state vocabulary as `state`.
-- =========================================================================
alter table public.web_scrape_item_revisions
  alter column job_id set not null,
  alter column attempt_id set not null,
  alter column result_kind set not null,
  alter column result_state set not null;

-- Remove the legacy (item_id, normalized_checksum) uniqueness; the checksum
-- lookup index stays non-unique for deduplication.
alter table public.web_scrape_item_revisions
  drop constraint if exists web_scrape_item_revisions_item_id_normalized_checksum_key;

create index if not exists web_scrape_item_revisions_normalized_checksum_idx
  on public.web_scrape_item_revisions (normalized_checksum);

alter table public.web_scrape_item_revisions drop column state;
drop type public.web_scrape_candidate_state;
alter table public.web_scrape_item_revisions rename column result_state to state;

-- =========================================================================
-- Knowledge-boundary artifact references become mandatory.
-- =========================================================================
alter table public.knowledge_indexed_documents
  drop constraint if exists knowledge_indexed_documents_artifact_shape_check,
  alter column artifact_bucket set not null,
  alter column artifact_storage_key set not null,
  alter column artifact_media_type set not null,
  alter column artifact_checksum set not null,
  add constraint knowledge_indexed_documents_artifact_mandatory_check check (
    artifact_bucket in ('knowledge-files', 'web-scrape-files')
    and artifact_storage_key is not null
    and artifact_media_type is not null
    and artifact_checksum ~ '^[a-f0-9]{64}$'
  );

-- =========================================================================
-- Recreate the job-owned control-plane RPCs against the renamed `state` column
-- and the run table without configuration columns.
-- =========================================================================
create or replace function private.recompute_web_scrape_job(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovered bigint;
  v_acquired bigint;
  v_failed bigint;
  v_needs_review bigint;
  v_indexing bigint;
  v_indexed bigint;
  v_rejected bigint;
  v_old_state public.web_scrape_job_state;
  v_new_state public.web_scrape_job_state;
  v_unreviewed bigint;
  v_non_discovery bigint;
  v_inflight bigint;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = p_job_id
  for update;
  if v_job.id is null then return; end if;
  v_old_state := v_job.state;

  select
    count(*) filter (where result_kind = 'discovery'),
    count(*) filter (where result_kind = 'content'),
    count(*) filter (where state = 'failed'),
    count(*) filter (where state = 'needs_review'),
    count(*) filter (where state = 'indexing'),
    count(*) filter (where state = 'indexed'),
    count(*) filter (where state = 'rejected'),
    count(*) filter (where result_kind = 'content'
                       and state not in ('indexed', 'rejected')),
    count(*) filter (where result_kind <> 'discovery'
                       or state <> 'discovered'),
    count(*) filter (where result_kind = 'content'
                       and state in ('discovered', 'processing', 'retrying'))
  into v_discovered, v_acquired, v_failed, v_needs_review,
       v_indexing, v_indexed, v_rejected, v_unreviewed, v_non_discovery,
       v_inflight
  from public.web_scrape_item_revisions
  where job_id = p_job_id;

  if v_needs_review > 0 then
    v_new_state := 'needs_review';
  elsif v_indexing > 0 then
    v_new_state := 'indexing';
  elsif v_job.operation = 'map' then
    if v_non_discovery = 0 then
      v_new_state := 'purging';
    else
      v_new_state := 'queued';
    end if;
  elsif v_indexed > 0 and v_unreviewed = 0 then
    v_new_state := 'purging';
  elsif v_failed > 0 and v_inflight = 0 then
    v_new_state := 'failed';
  elsif v_rejected > 0 and v_rejected = v_acquired and v_acquired > 0 then
    v_new_state := 'failed';
  else
    v_new_state := 'queued';
  end if;

  if v_old_state in ('cancelled', 'completed') then
    v_new_state := v_old_state;
  elsif v_new_state = 'queued' and v_old_state <> 'queued' then
    v_new_state := v_old_state;
  end if;

  update public.web_scrape_jobs
  set counts = jsonb_build_object(
        'discovered', v_discovered,
        'acquired', v_acquired,
        'failed', v_failed,
        'needsReview', v_needs_review,
        'indexing', v_indexing,
        'indexed', v_indexed,
        'rejected', v_rejected
      ),
      state = v_new_state,
      state_changed_at = case
        when v_new_state <> v_old_state then now()
        else state_changed_at
      end,
      updated_at = now()
  where id = p_job_id;
end;
$$;

create or replace function public.create_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  payload jsonb,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation public.web_scrape_operation;
  v_source_url text;
  v_options jsonb;
  v_job_id uuid;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  if payload - 'operation' - 'sourceUrl' - 'options' <> '{}'::jsonb
     or jsonb_typeof(payload -> 'operation') <> 'string'
     or jsonb_typeof(payload -> 'sourceUrl') <> 'string'
     or jsonb_typeof(payload -> 'options') <> 'object'
  then raise exception 'WEB_SCRAPE_PAYLOAD_INVALID'; end if;
  v_operation := (payload ->> 'operation')::public.web_scrape_operation;
  if v_operation not in ('scrape', 'crawl', 'map') then
    raise exception 'WEB_SCRAPE_OPERATION_INVALID';
  end if;
  v_source_url := payload ->> 'sourceUrl';
  if char_length(v_source_url) not between 8 and 4096 then
    raise exception 'WEB_SCRAPE_URL_INVALID';
  end if;
  v_options := payload -> 'options';

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'create'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  insert into public.web_scrape_jobs (
    institution_id, created_by, operation, source_url, state,
    request_options, attempt_count
  ) values (
    v_institution, v_actor, v_operation, v_source_url, 'queued',
    v_options, 1
  ) returning id into v_job_id;

  insert into public.web_scrape_runs (
    institution_id, job_id, operation, trigger, trigger_actor_id,
    state, attempt, max_attempts, automatic_retry_count, max_automatic_retries
  ) values (
    v_institution, v_job_id, v_operation, 'manual', v_actor,
    'queued', 1, 5, 0, 5
  );

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'create', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

create or replace function public.request_web_scrape_retry(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_next_attempt integer;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'retry'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state not in ('failed', 'cancelled')
     or v_job.deleted_at is not null
     or v_job.request_options is null
  then
    raise exception 'WEB_SCRAPE_RETRY_STATE_INVALID';
  end if;

  update public.web_scrape_runs
  set state = 'cancelled',
      lease_owner = null,
      lease_expires_at = null,
      updated_at = now()
  where web_scrape_runs.job_id = v_job_id and web_scrape_runs.institution_id = v_institution
    and web_scrape_runs.state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

  -- One-click Retry processes the failed results (design rule 4): reopen every
  -- retryable failure as `retrying` so the new attempt re-acquires it, dropping
  -- superseded older failures for the same canonical URL so at most one open
  -- content row per URL survives. Non-retryable failures stay `failed` until
  -- explicitly rejected or deleted.
  with ranked as (
    select rev.id,
           row_number() over (
             partition by rev.canonical_url
             order by run.attempt desc, rev.created_at desc, rev.id desc
           ) as rn
    from public.web_scrape_item_revisions rev
    join public.web_scrape_runs run on run.id = rev.attempt_id
    where rev.job_id = v_job_id
      and rev.institution_id = v_institution
      and rev.result_kind = 'content'
      and rev.state = 'failed'
      and rev.retryable = true
  )
  delete from public.web_scrape_item_revisions rev
  using ranked
  where rev.id = ranked.id and ranked.rn > 1;

  update public.web_scrape_item_revisions rev
  set state = 'retrying',
      updated_at = now()
  where rev.job_id = v_job_id
    and rev.institution_id = v_institution
    and rev.result_kind = 'content'
    and rev.state = 'failed'
    and rev.retryable = true;

  select coalesce(max(web_scrape_runs.attempt), 0) + 1 into v_next_attempt
  from public.web_scrape_runs
  where web_scrape_runs.job_id = v_job_id and web_scrape_runs.institution_id = v_institution;

  insert into public.web_scrape_runs (
    institution_id, job_id, operation, trigger, trigger_actor_id,
    state, attempt, max_attempts, automatic_retry_count, max_automatic_retries
  ) values (
    v_institution, v_job_id, v_job.operation, 'manual', v_actor,
    'queued', v_next_attempt, 5, 0, 5
  );

  update public.web_scrape_jobs
  set state = 'retrying',
      attempt_count = v_next_attempt,
      terminal_at = null,
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'retry', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

create or replace function public.create_web_scrape_jobs_from_map_selections(
  actor_id uuid,
  target_institution_id uuid,
  parent_job_id uuid,
  targets text[],
  idempotency_key uuid,
  request_checksum text
) returns table (job_id uuid, source_url text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_parent uuid := parent_job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
  v_target text;
  v_existing_resource uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_parent_result_id uuid;
  v_existing_job_id uuid;
  v_job_id uuid;
  v_selected_job_id uuid;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  if targets is null
     or cardinality(targets) = 0
     or cardinality(targets) > 100
  then raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID'; end if;

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing_resource, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'map_selection'
    and idk.idempotency_key = v_key
  for update;

  if v_existing_resource is not null then
    if v_existing_purged_at is null and v_existing_checksum <> v_checksum then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    for v_target in select unnest(targets) loop
      select ms.created_job_id into v_existing_job_id
      from public.web_scrape_map_selections ms
      join public.web_scrape_item_revisions revision
        on revision.id = ms.parent_result_id
       and revision.institution_id = ms.institution_id
      where ms.institution_id = v_institution
        and ms.target_canonical_url = v_target
        and revision.job_id = v_parent
        and revision.result_kind = 'discovery'
      order by ms.id
      limit 1;
      if found then
        return query select v_existing_job_id, v_target;
      end if;
    end loop;
    return;
  end if;

  for v_target in select unnest(targets) loop
    if char_length(v_target) not between 8 and 4096 then
      raise exception 'WEB_SCRAPE_URL_INVALID';
    end if;

    select revision.id into v_parent_result_id
    from public.web_scrape_item_revisions revision
    where revision.institution_id = v_institution
      and revision.job_id = v_parent
      and revision.result_kind = 'discovery'
      and revision.canonical_url = v_target;
    if v_parent_result_id is null then
      raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID';
    end if;

    select ms.created_job_id into v_existing_job_id
    from public.web_scrape_map_selections ms
    where ms.institution_id = v_institution
      and ms.parent_result_id = v_parent_result_id
      and ms.target_canonical_url = v_target;
    if found then
      return query select v_existing_job_id, v_target;
      continue;
    end if;

    insert into public.web_scrape_jobs (
      institution_id, created_by, operation, source_url, state,
      request_options, attempt_count
    ) values (
      v_institution, v_actor, 'scrape', v_target, 'queued',
      '{"additionalFormats":[],"onlyMainContent":true,"includeSelectors":[],"excludeSelectors":[],"waitMs":0,"timeoutMs":30000,"mobile":false,"blockAds":true,"parsePdf":true,"attributes":[]}'::jsonb,
      1
    ) returning id into v_job_id;

    insert into public.web_scrape_runs (
      institution_id, job_id, operation, trigger, trigger_actor_id,
      state, attempt, max_attempts, automatic_retry_count, max_automatic_retries
    ) values (
      v_institution, v_job_id, 'scrape', 'map_selection', v_actor,
      'queued', 1, 5, 0, 5
    );

    insert into public.web_scrape_map_selections (
      institution_id, parent_result_id, target_canonical_url, created_job_id
    ) values (
      v_institution, v_parent_result_id, v_target, v_job_id
    )
    on conflict (parent_result_id, target_canonical_url) do nothing
    returning created_job_id into v_selected_job_id;

    if v_selected_job_id is null then
      select ms.created_job_id into v_selected_job_id
      from public.web_scrape_map_selections ms
      where ms.institution_id = v_institution
        and ms.parent_result_id = v_parent_result_id
        and ms.target_canonical_url = v_target;
      delete from public.web_scrape_jobs
      where id = v_job_id and institution_id = v_institution;
      v_job_id := v_selected_job_id;
    end if;

    return query select v_job_id, v_target;
  end loop;

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'map_selection', v_key, v_checksum, v_parent
  );
  return;
end;
$$;

create or replace function public.transition_web_scrape_result(
  result_id uuid,
  expected_state public.web_scrape_result_state,
  next_state public.web_scrape_result_state,
  worker_id text
) returns public.web_scrape_item_revisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.web_scrape_item_revisions%rowtype;
  v_result uuid := result_id;
  v_worker text := worker_id;
begin
  select revision.* into target
  from public.web_scrape_item_revisions revision
  join public.web_scrape_runs run
    on run.id = revision.attempt_id and run.institution_id = revision.institution_id
  where revision.id = v_result
    and run.lease_owner = v_worker
    and run.lease_expires_at > now()
    and run.state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
  for update of revision;
  if target.id is null then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  if target.state <> expected_state then
    raise exception 'WEB_SCRAPE_TRANSITION_INVALID';
  end if;
  if not (
    (expected_state = 'discovered' and next_state = 'processing')
    or (expected_state = 'processing' and next_state in ('needs_review', 'failed'))
    or (expected_state = 'needs_review' and next_state in ('indexing', 'rejected', 'failed'))
    or (expected_state = 'failed' and next_state = 'retrying')
    or (expected_state = 'retrying' and next_state in ('processing', 'failed'))
    or (expected_state = 'indexing' and next_state in ('indexed', 'failed'))
  ) then raise exception 'WEB_SCRAPE_TRANSITION_INVALID'; end if;

  update public.web_scrape_item_revisions
  set state = next_state, updated_at = now()
  where id = target.id and institution_id = target.institution_id;

  perform private.recompute_web_scrape_job(target.job_id);

  select * into target
  from public.web_scrape_item_revisions
  where id = v_result;
  return target;
end;
$$;

create or replace function public.request_web_scrape_review(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  decisions jsonb,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_decision record;
  v_result public.web_scrape_item_revisions%rowtype;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  if jsonb_typeof(decisions) <> 'array'
     or jsonb_array_length(decisions) = 0
     or jsonb_array_length(decisions) > 100
  then raise exception 'WEB_SCRAPE_REVIEW_BATCH_INVALID'; end if;

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'review'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state <> 'needs_review' then raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID'; end if;

  for v_decision in
    select value ->> 'result_id' as result_id,
           value ->> 'next_state' as next_state
    from jsonb_array_elements(decisions)
  loop
    if v_decision.next_state not in ('indexing', 'rejected') then
      raise exception 'WEB_SCRAPE_REVIEW_DECISION_INVALID';
    end if;
    select revision.* into v_result
    from public.web_scrape_item_revisions revision
    where revision.id = (v_decision.result_id)::uuid
      and revision.institution_id = v_institution
      and revision.job_id = v_job_id
    for update;
    if v_result.id is null then raise exception 'WEB_SCRAPE_REVIEW_SELECTION_INVALID'; end if;
    if v_result.state <> 'needs_review' then
      raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
    end if;
    update public.web_scrape_item_revisions
    set state = v_decision.next_state::public.web_scrape_result_state,
        reviewed_by = v_actor,
        reviewed_at = now(),
        updated_at = now()
    where id = v_result.id and institution_id = v_institution;
  end loop;

  update public.web_scrape_jobs
  set reviewed_by = v_actor,
      reviewed_at = now(),
      updated_at = now()
  where id = v_job.id and institution_id = v_institution;

  perform private.recompute_web_scrape_job(v_job.id);

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'review', v_key, v_checksum, v_job.id
  );
  return v_job.id;
end;
$$;

create or replace function public.fail_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'fail'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state <> 'needs_review' then raise exception 'WEB_SCRAPE_FAIL_STATE_INVALID'; end if;

  update public.web_scrape_item_revisions
  set state = 'failed',
      failure_code = 'ADMIN_FAILED_REVIEW',
      retryable = true,
      updated_at = now()
  where web_scrape_item_revisions.job_id = v_job_id
    and web_scrape_item_revisions.institution_id = v_institution
    and web_scrape_item_revisions.state = 'needs_review';

  update public.web_scrape_jobs
  set state = 'failed',
      last_error_code = 'ADMIN_FAILED_REVIEW',
      terminal_at = now(),
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  perform private.recompute_web_scrape_job(v_job_id);

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'fail', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

create or replace function public.delete_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'delete'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state not in ('failed', 'cancelled') then
    raise exception 'WEB_SCRAPE_DELETE_STATE_INVALID';
  end if;

  delete from public.web_scrape_result_artifacts artifact
  where artifact.institution_id = v_institution
    and artifact.result_id in (
      select revision.id
      from public.web_scrape_item_revisions revision
      where revision.job_id = v_job_id
        and revision.institution_id = v_institution
        and revision.state <> 'indexed'
    );
  delete from public.web_scrape_item_revisions
  where web_scrape_item_revisions.job_id = v_job_id
    and web_scrape_item_revisions.institution_id = v_institution
    and web_scrape_item_revisions.state <> 'indexed';

  update public.web_scrape_jobs
  set state = v_job.state,
      request_options = null,
      options_purged_at = now(),
      terminal_at = now(),
      deleted_at = now(),
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  update public.web_scrape_idempotency_keys
  set request_checksum = null,
      checksum_purged_at = now()
  where institution_id = v_institution
    and web_scrape_idempotency_keys.operation = 'create'
    and web_scrape_idempotency_keys.resource_id = v_job_id
    and web_scrape_idempotency_keys.checksum_purged_at is null;

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'delete', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

create or replace function public.claim_web_scrape_index_result(
  worker_id text,
  lease_seconds integer
) returns table (
  result_id uuid,
  job_id uuid,
  institution_id uuid,
  canonical_url text,
  normalized_checksum text,
  artifact_bucket text,
  artifact_storage_key text,
  artifact_media_type text,
  lease_owner text,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.web_scrape_item_revisions%rowtype;
  v_artifact public.web_scrape_result_artifacts%rowtype;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
begin
  if v_lease not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  select revision.* into claimed
  from public.web_scrape_item_revisions revision
  join public.web_scrape_jobs job
    on job.id = revision.job_id and job.institution_id = revision.institution_id
  join public.web_scrape_result_artifacts artifact
    on artifact.result_id = revision.id
   and artifact.institution_id = revision.institution_id
   and artifact.format = 'markdown'
  where revision.state = 'indexing'
    and job.state in ('indexing')
  order by revision.created_at, revision.id
  for update of revision skip locked
  limit 1;
  if claimed.id is null then return; end if;

  select artifact.* into v_artifact
  from public.web_scrape_result_artifacts artifact
  where artifact.result_id = claimed.id and artifact.format = 'markdown'
  order by artifact.created_at, artifact.id limit 1;

  update public.web_scrape_item_revisions
  set index_lease_owner = v_worker,
      index_lease_expires_at = now() + make_interval(secs => v_lease),
      updated_at = now()
  where web_scrape_item_revisions.id = claimed.id
    and web_scrape_item_revisions.institution_id = claimed.institution_id;

  return query
  select claimed.id,
         claimed.job_id,
         claimed.institution_id,
         claimed.canonical_url,
         claimed.normalized_checksum,
         'web-scrape-files',
         v_artifact.storage_key,
         v_artifact.media_type,
         v_worker,
         now() + make_interval(secs => v_lease);
end;
$$;

create or replace function public.complete_web_scrape_result_index(
  result_id uuid,
  worker_id text,
  p_workspace_key text,
  p_document_key text,
  p_content_checksum text,
  p_pipeline_hash text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.web_scrape_item_revisions%rowtype;
  v_job public.web_scrape_jobs%rowtype;
  v_artifact public.web_scrape_result_artifacts%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_promoted_revision_id uuid;
  v_revision_number integer;
  v_result_id uuid := result_id;
  v_worker text := worker_id;
  v_workspace_key text := p_workspace_key;
  v_document_key text := p_document_key;
  v_content_checksum text := p_content_checksum;
  v_pipeline_hash text := p_pipeline_hash;
begin
  select revision.* into v_result
  from public.web_scrape_item_revisions revision
  where revision.id = v_result_id
    and revision.index_lease_owner = v_worker
    and revision.index_lease_expires_at > now()
  for update of revision;
  if v_result.id is null then raise exception 'WEB_SCRAPE_INDEX_LEASE_INVALID'; end if;
  if v_result.state <> 'indexing' then
    raise exception 'WEB_SCRAPE_INDEX_STATE_INVALID';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_result.job_id and institution_id = v_result.institution_id
  for update;

  select artifact.* into v_artifact
  from public.web_scrape_result_artifacts artifact
  where artifact.result_id = v_result.id and artifact.format = 'markdown'
  order by artifact.created_at, artifact.id limit 1;
  if v_artifact.id is null then raise exception 'WEB_SCRAPE_INDEX_ARTIFACT_MISSING'; end if;

  select * into v_source
  from public.knowledge_sources
  where institution_id = v_result.institution_id
    and kind = 'web'
    and source_url = v_result.canonical_url
  for update;
  if v_source.id is null then
    insert into public.knowledge_sources (
      institution_id, kind, title, source_url, status, created_by
    ) values (
      v_result.institution_id, 'web', v_result.canonical_url,
      v_result.canonical_url, 'ready', v_job.created_by
    )
    returning * into v_source;
  end if;

  select coalesce(max(revision_number), 0) + 1 into v_revision_number
  from public.knowledge_source_revisions
  where source_id = v_source.id and institution_id = v_source.institution_id;

  insert into public.knowledge_source_revisions (
    institution_id, source_id, revision_number, status, content_checksum
  ) values (
    v_source.institution_id, v_source.id, v_revision_number, 'ready',
    v_content_checksum
  ) returning id into v_promoted_revision_id;

  update public.knowledge_sources
  set indexed_revision_id = v_promoted_revision_id, updated_at = now()
  where id = v_source.id and institution_id = v_source.institution_id;

  insert into public.knowledge_indexed_documents (
    institution_id, source_id, revision_id, workspace_key, document_key,
    content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
    artifact_media_type, artifact_checksum
  ) values (
    v_source.institution_id, v_source.id, v_promoted_revision_id,
    v_workspace_key, v_document_key, v_content_checksum, v_pipeline_hash,
    'web-scrape-files', v_artifact.storage_key, v_artifact.media_type,
    v_artifact.checksum
  ) on conflict (workspace_key, document_key) do nothing;

  update public.web_scrape_item_revisions
  set state = 'indexed',
      knowledge_source_id = v_source.id,
      promoted_revision_id = v_promoted_revision_id,
      index_lease_owner = null,
      index_lease_expires_at = null,
      updated_at = now()
  where id = v_result.id and institution_id = v_result.institution_id;

  perform private.recompute_web_scrape_job(v_job.id);
end;
$$;

create or replace function public.purge_web_scrape_job_options(
  job_id uuid,
  worker_id text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovery_failed bigint;
  v_indexed_count bigint;
  v_unreviewed_count bigint;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state <> 'purging' then raise exception 'WEB_SCRAPE_PURGE_STATE_INVALID'; end if;
  if v_job.lease_owner is not null and v_job.lease_owner <> v_worker then
    raise exception 'WEB_SCRAPE_PURGE_LEASE_INVALID';
  end if;

  if v_job.operation = 'map' then
    select count(*) into v_discovery_failed
    from public.web_scrape_item_revisions
    where web_scrape_item_revisions.job_id = v_job_id
      and web_scrape_item_revisions.institution_id = v_job.institution_id
      and (web_scrape_item_revisions.result_kind <> 'discovery'
           or web_scrape_item_revisions.state <> 'discovered');
    if v_discovery_failed > 0 then
      raise exception 'WEB_SCRAPE_PURGE_NOT_ELIGIBLE';
    end if;
  else
    select count(*) into v_indexed_count
    from public.web_scrape_item_revisions
    where web_scrape_item_revisions.job_id = v_job_id
      and web_scrape_item_revisions.institution_id = v_job.institution_id
      and web_scrape_item_revisions.result_kind = 'content'
      and web_scrape_item_revisions.state = 'indexed';
    select count(*) into v_unreviewed_count
    from public.web_scrape_item_revisions
    where web_scrape_item_revisions.job_id = v_job_id
      and web_scrape_item_revisions.institution_id = v_job.institution_id
      and web_scrape_item_revisions.result_kind = 'content'
      and web_scrape_item_revisions.state not in ('indexed', 'rejected');
    if v_indexed_count = 0 or v_unreviewed_count > 0 then
      raise exception 'WEB_SCRAPE_PURGE_NOT_ELIGIBLE';
    end if;
  end if;

  update public.web_scrape_jobs
  set request_options = null,
      options_purged_at = now(),
      terminal_at = now(),
      state = 'completed',
      lease_owner = null,
      lease_expires_at = null,
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_job.institution_id;

  update public.web_scrape_idempotency_keys
  set request_checksum = null,
      checksum_purged_at = now()
  where institution_id = v_job.institution_id
    and operation = 'create'
    and resource_id = v_job_id
    and checksum_purged_at is null;
end;
$$;

-- =========================================================================
-- Drop the legacy configuration-owned tables after verified link migration
-- =========================================================================
drop table public.web_scrape_run_items;
drop table public.web_scrape_bulk_operation_items;
drop table public.web_scrape_bulk_operations;
drop table public.web_scrape_configs;

-- No process may create configuration-owned work: the schedule-claim/enqueue
-- RPCs are gone, so the configuration-owned scheduler path is closed. The
-- additive migration's safe per-column grants on the retained tables stay in
-- force unchanged; only the dropped tables lose their grants with the tables.
