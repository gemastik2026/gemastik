-- Task 7: propagate the Knowledge Space through web scraping promotion and
-- worker claims.
--
-- The Task 2 cutover dropped find_or_create_web_scrape_source,
-- prepare_web_scrape_promotion and create_web_scrape_jobs_from_map_selections
-- without recreating them, and rewrote every worker claim RPC to filter the
-- Platform Space (the old global singleton). This forward migration restores
-- the promotion entry points with the owner-scoped boundary (p_actor_id,
-- p_portal, p_context_institution_id, p_context_institution_slug plus target
-- ids, in-DB Space resolution via private.authorize_web_scrape_target /
-- private.assert_context_target, same-Space guards, private.append_resource_audit,
-- service-role-only grants) and makes the worker claim RPCs Space-aware:
-- they remain service-role-only and take only claimed internal identifiers
-- (worker_id, lease_seconds, attempt/result/job ids) but claim across every
-- Space, returning the claimed row's knowledge_space_id so the worker can
-- derive the owner prefix. Map children inherit the parent job's Space, and
-- promotion creates Knowledge rows in the exact candidate/job Space.

-- ---------------------------------------------------------------------------
-- Promotion entry points (dropped by the Task 2 cutover, restored now).
-- ---------------------------------------------------------------------------

-- Finds or creates the web Knowledge source for a reviewed candidate. The
-- source and the candidate must share the candidate's Space and the actor
-- must manage that Space.
create or replace function public.find_or_create_web_scrape_source(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_candidate_revision_id uuid
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  candidate_item public.web_scrape_items%rowtype;
  space_row public.knowledge_spaces%rowtype;
  target_source public.knowledge_sources%rowtype;
  source_id uuid;
begin
  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = p_candidate_revision_id
    and revision.state = 'needs_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select * into space_row
  from public.knowledge_spaces
  where id = candidate.knowledge_space_id;
  if space_row.id is null then raise exception 'KNOWLEDGE_SPACE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    candidate.knowledge_space_id
  );

  select item.* into candidate_item
  from public.web_scrape_items item
  where item.id = candidate.item_id
    and item.knowledge_space_id = candidate.knowledge_space_id
  for update;
  if candidate_item.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.knowledge_space_id = space_row.id
    and source.kind = 'web'
    and source.source_url = candidate_item.canonical_url
    and source.is_active
  for update;
  if target_source.id is null then
    insert into public.knowledge_sources (
      knowledge_space_id, kind, title, source_url, status, created_by
    ) values (
      space_row.id, 'web',
      coalesce(nullif(btrim(candidate_item.canonical_url), ''), candidate_item.canonical_url),
      candidate_item.canonical_url, 'pending', p_actor_id
    )
    returning * into target_source;
  end if;

  update public.web_scrape_item_revisions
  set knowledge_source_id = target_source.id, updated_at = now()
  where id = p_candidate_revision_id;
  update public.web_scrape_items
  set knowledge_source_id = target_source.id, updated_at = now()
  where id = candidate_item.id;

  source_id := target_source.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.source_resolved', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_item_revision',
    p_candidate_revision_id::text, 'success',
    jsonb_build_object('source_id', source_id)
  );
  return source_id;
end;
$body$;

-- Prepares the complete revision snapshot for a reviewed web candidate and
-- leases one index job in the candidate's exact Space. The web source is
-- found or created from the candidate's canonical URL in that Space; every
-- Knowledge row (source, revision, job) inherits it.
create or replace function public.prepare_web_scrape_promotion(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_candidate_revision_id uuid,
  p_worker_id text,
  p_revision_id uuid,
  p_title_snapshot text,
  p_content_storage_bucket text,
  p_content_storage_path text,
  p_content_checksum text,
  p_lease_seconds integer default 90
) returns table(source_id uuid, revision_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  space_row public.knowledge_spaces%rowtype;
  target_source public.knowledge_sources%rowtype;
  source_key uuid;
  next_revision_number integer;
  inserted_job_id uuid;
  promotion_key uuid := md5('web-promotion:v2:' || p_revision_id::text)::uuid;
begin
  if p_lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;

  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = p_candidate_revision_id
    and revision.state = 'needs_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select * into space_row
  from public.knowledge_spaces
  where id = candidate.knowledge_space_id;
  if space_row.id is null then raise exception 'KNOWLEDGE_SPACE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    candidate.knowledge_space_id
  );

  if char_length(btrim(p_title_snapshot)) not between 2 and 200
     or p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$'
  then raise exception using errcode = '22023', message = 'Invalid complete revision payload'; end if;

  source_key := public.find_or_create_web_scrape_source(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    p_candidate_revision_id
  );

  select * into target_source
  from public.knowledge_sources
  where id = source_key and knowledge_space_id = space_row.id;

  if p_content_storage_path <> concat(
       private.owner_storage_prefix(space_row.id), '/',
       source_key::text, '/revisions/',
       p_revision_id::text, '/', p_content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;

  select coalesce(max(revision.revision_number), 0) + 1 into next_revision_number
  from public.knowledge_source_revisions revision
  where revision.source_id = source_key
    and revision.knowledge_space_id = space_row.id;

  update public.knowledge_source_revisions r
  set status = case
        when r.id = target_source.active_revision_id then r.status
        else 'superseded'
      end,
      superseded_at = coalesce(r.superseded_at, now())
  where r.id = target_source.latest_revision_id
    and r.knowledge_space_id = space_row.id
    and r.source_id = target_source.id;

  update public.knowledge_jobs j
  set status = 'superseded',
      superseded_at = coalesce(j.superseded_at, now()),
      lease_owner = null,
      lease_expires_at = null,
      completed_at = coalesce(j.completed_at, now())
  where j.knowledge_space_id = space_row.id
    and j.source_id = target_source.id
    and j.operation = 'index_revision'
    and j.status in ('pending', 'processing')
    and j.revision_id is distinct from p_revision_id;

  insert into public.knowledge_source_revisions (
    id, source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum,
    created_by, knowledge_space_id
  ) values (
    p_revision_id, source_key, next_revision_number, 'indexing',
    btrim(p_title_snapshot), p_content_storage_bucket, p_content_storage_path,
    p_content_checksum, p_actor_id, space_row.id
  );

  insert into public.knowledge_jobs (
    source_id, revision_id, status, operation, max_attempts,
    idempotency_key, lease_owner, lease_expires_at, started_at, knowledge_space_id
  ) values (
    source_key, p_revision_id, 'processing', 'index_revision', 1,
    promotion_key, p_worker_id,
    now() + make_interval(secs => p_lease_seconds), now(), space_row.id
  )
  on conflict (idempotency_key, knowledge_space_id) do nothing;

  select j.id into inserted_job_id
  from public.knowledge_jobs j
  where j.idempotency_key = promotion_key
    and j.knowledge_space_id = space_row.id
  order by j.created_at
  limit 1;

  update public.knowledge_sources s
  set title = btrim(p_title_snapshot),
      latest_revision_id = p_revision_id,
      edit_version = s.edit_version + 1,
      status = 'indexing',
      last_error = null,
      updated_at = now()
  where s.id = target_source.id
    and s.knowledge_space_id = space_row.id;

  update public.web_scrape_item_revisions
  set state = 'indexing', promoted_revision_id = p_revision_id, updated_at = now()
  where id = p_candidate_revision_id;

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.promotion_prepared', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_item_revision',
    p_candidate_revision_id::text, 'success',
    jsonb_build_object('source_id', source_key, 'revision_id', p_revision_id,
                       'job_id', inserted_job_id, 'content_checksum', p_content_checksum)
  );

  return query select source_key, p_revision_id, inserted_job_id;
end;
$body$;

-- Creates one child scrape job per selected map target. Every child job, run,
-- map-selection row and idempotency key inherits the parent job's Space, and
-- the actor must manage that Space.
create or replace function public.create_web_scrape_jobs_from_map_selections(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_parent_job_id uuid,
  p_targets text[],
  p_key uuid,
  p_checksum text
) returns table(job_id uuid, source_url text)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  v_target text;
  v_existing_resource uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_parent_result_id uuid;
  v_existing_job_id uuid;
  v_job_id uuid;
  v_selected_job_id uuid;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    p_parent_job_id
  );
  if p_targets is null
     or cardinality(p_targets) = 0
     or cardinality(p_targets) > 100
  then raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID'; end if;

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing_resource, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.knowledge_space_id = space_row.id
    and idk.actor_id = p_actor_id
    and idk.operation = 'map_selection'
    and idk.idempotency_key = p_key
  for update;

  if v_existing_resource is not null then
    if v_existing_purged_at is null and v_existing_checksum <> p_checksum then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    for v_target in select unnest(p_targets) loop
      select ms.created_job_id into v_existing_job_id
      from public.web_scrape_map_selections ms
      join public.web_scrape_item_revisions revision
        on revision.id = ms.parent_result_id
       and revision.knowledge_space_id = ms.knowledge_space_id
      where ms.knowledge_space_id = space_row.id
        and ms.target_canonical_url = v_target
        and revision.job_id = p_parent_job_id
        and revision.result_kind = 'discovery'
      order by ms.id
      limit 1;
      if found then
        return query select v_existing_job_id, v_target;
      end if;
    end loop;
    return;
  end if;

  for v_target in select unnest(p_targets) loop
    if char_length(v_target) not between 8 and 4096 then
      raise exception 'WEB_SCRAPE_URL_INVALID';
    end if;

    select revision.id into v_parent_result_id
    from public.web_scrape_item_revisions revision
    where revision.knowledge_space_id = space_row.id
      and revision.job_id = p_parent_job_id
      and revision.result_kind = 'discovery'
      and revision.canonical_url = v_target;
    if v_parent_result_id is null then
      raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID';
    end if;

    select ms.created_job_id into v_existing_job_id
    from public.web_scrape_map_selections ms
    where ms.knowledge_space_id = space_row.id
      and ms.parent_result_id = v_parent_result_id
      and ms.target_canonical_url = v_target;
    if found then
      return query select v_existing_job_id, v_target;
      continue;
    end if;

    insert into public.web_scrape_jobs (
      created_by, operation, source_url, state, request_options,
      attempt_count, knowledge_space_id
    ) values (
      p_actor_id, 'scrape', v_target, 'queued',
      '{"additionalFormats":[],"onlyMainContent":true,"includeSelectors":[],"excludeSelectors":[],"waitMs":0,"timeoutMs":30000,"mobile":false,"blockAds":true,"parsePdf":true,"attributes":[]}'::jsonb,
      1, space_row.id
    ) returning id into v_job_id;

    insert into public.web_scrape_runs (
      job_id, operation, trigger, trigger_actor_id, state, attempt,
      max_attempts, automatic_retry_count, max_automatic_retries, knowledge_space_id
    ) values (
      v_job_id, 'scrape', 'map_selection', p_actor_id, 'queued', 1, 5, 0, 5,
      space_row.id
    );

    insert into public.web_scrape_map_selections (
      parent_result_id, target_canonical_url, created_job_id, knowledge_space_id
    ) values (
      v_parent_result_id, v_target, v_job_id, space_row.id
    )
    on conflict (parent_result_id, target_canonical_url) do nothing
    returning created_job_id into v_selected_job_id;

    if v_selected_job_id is null then
      select ms.created_job_id into v_selected_job_id
      from public.web_scrape_map_selections ms
      where ms.knowledge_space_id = space_row.id
        and ms.parent_result_id = v_parent_result_id
        and ms.target_canonical_url = v_target;
      delete from public.web_scrape_jobs
      where id = v_job_id and knowledge_space_id = space_row.id;
      v_job_id := v_selected_job_id;
    end if;

    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
      'web_scrape.job_created', space_row.owner_scope, space_row.institution_id,
      p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
      v_job_id::text, 'success', jsonb_build_object('operation', 'scrape')
    );

    return query select v_job_id, v_target;
  end loop;

  insert into public.web_scrape_idempotency_keys (
    actor_id, operation, idempotency_key, request_checksum, resource_id, knowledge_space_id
  ) values (
    p_actor_id, 'map_selection', p_key, p_checksum, p_parent_job_id, space_row.id
  );
end;
$body$;

-- ---------------------------------------------------------------------------
-- Worker claim RPCs: service-role-only, claimed internal identifiers only,
-- Space-aware. They claim across every Space (the Task 2 cutover restricted
-- them to the Platform Space) and return the claimed row's knowledge_space_id
-- so the worker derives the owner prefix from the Space itself.
-- ---------------------------------------------------------------------------

-- The index-claim return set gains knowledge_space_id; PostgreSQL forbids
-- changing a function's OUT-parameter row type in place, so drop first.
drop function if exists public.claim_web_scrape_index_result(text, integer);

create or replace function public.claim_web_scrape_attempt(worker_id text, lease_seconds integer)
returns setof public.web_scrape_runs
language plpgsql
security definer
set search_path = ''
as $body$
declare
  run public.web_scrape_runs%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select * into run
  from public.web_scrape_runs
  where state in ('queued','claiming','submitted','acquiring','processing','cancelling')
    and (lease_expires_at is null or lease_expires_at < now())
  order by available_at, created_at, id
  for update skip locked
  limit 1;
  if run.id is null then return; end if;
  update public.web_scrape_runs
  set state = 'claiming', lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(), started_at = coalesce(started_at, now()), updated_at = now()
  where id = run.id
  returning * into run;
  return next run;
end;
$body$;

create or replace function public.renew_web_scrape_attempt_lease(attempt_id uuid, worker_id text, lease_seconds integer)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $body$
declare
  cancel_at timestamptz;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  update public.web_scrape_runs
  set lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(), updated_at = now()
  where id = attempt_id and lease_owner = worker_id and lease_expires_at > now();
  if not found then return null; end if;
  select j.cancel_requested_at into cancel_at
  from public.web_scrape_jobs j
  join public.web_scrape_runs r on r.job_id = j.id
  where r.id = attempt_id;
  return cancel_at;
end;
$body$;

create or replace function public.transition_web_scrape_result(
  result_id uuid,
  expected_state public.web_scrape_result_state,
  next_state public.web_scrape_result_state,
  worker_id text
) returns public.web_scrape_item_revisions
language plpgsql
security definer
set search_path = ''
as $body$
declare
  target public.web_scrape_item_revisions%rowtype;
begin
  select revision.* into target
  from public.web_scrape_item_revisions revision
  join public.web_scrape_runs run
    on run.id = revision.attempt_id and run.knowledge_space_id = revision.knowledge_space_id
  where revision.id = result_id
    and run.lease_owner = worker_id
    and run.lease_expires_at > now()
    and run.state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
  for update of revision;
  if target.id is null then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  if target.state <> expected_state then
    raise exception 'WEB_SCRAPE_TRANSITION_INVALID';
  end if;

  update public.web_scrape_item_revisions
  set state = next_state, updated_at = now()
  where id = target.id and knowledge_space_id = target.knowledge_space_id;

  perform private.recompute_web_scrape_job(target.job_id);

  select * into target
  from public.web_scrape_item_revisions
  where id = result_id;
  return target;
end;
$body$;

create or replace function public.claim_web_scrape_index_result(worker_id text, lease_seconds integer)
returns table(result_id uuid, job_id uuid, knowledge_space_id uuid, canonical_url text,
              normalized_checksum text, artifact_bucket text, artifact_storage_key text,
              artifact_media_type text, lease_owner text, lease_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  result public.web_scrape_item_revisions%rowtype;
  artifact public.web_scrape_result_artifacts%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select rev.* into result
  from public.web_scrape_item_revisions rev
  where rev.state = 'indexing'
  order by rev.created_at, rev.id
  for update skip locked
  limit 1;
  if result.id is null then return; end if;
  select * into artifact
  from public.web_scrape_result_artifacts a
  where a.result_id = result.id and a.knowledge_space_id = result.knowledge_space_id
  order by a.created_at, a.id
  limit 1;
  update public.web_scrape_item_revisions
  set index_lease_owner = worker_id,
      index_lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = result.id;
  return query
    select result.id, result.job_id, result.knowledge_space_id, result.canonical_url,
           result.normalized_checksum, 'web-scrape-files', artifact.storage_key,
           artifact.media_type, worker_id, now() + make_interval(secs => lease_seconds);
end;
$body$;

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
as $body$
begin
  update public.web_scrape_item_revisions
  set state = 'indexed', index_lease_owner = null, index_lease_expires_at = null,
      updated_at = now()
  where id = result_id and index_lease_owner = worker_id;
  if not found then raise exception 'WEB_SCRAPE_INDEX_LEASE_INVALID'; end if;
end;
$body$;

create or replace function public.claim_web_scrape_options_purge(worker_id text, lease_seconds integer)
returns setof public.web_scrape_jobs
language plpgsql
security definer
set search_path = ''
as $body$
declare
  job public.web_scrape_jobs%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select * into job
  from public.web_scrape_jobs
  where state = 'purging'
    and (lease_expires_at is null or lease_expires_at < now())
  order by state_changed_at, id
  for update skip locked
  limit 1;
  if job.id is null then return; end if;
  update public.web_scrape_jobs
  set lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = job.id
  returning * into job;
  return next job;
end;
$body$;

create or replace function public.purge_web_scrape_job_options(job_id uuid, worker_id text) returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  update public.web_scrape_jobs
  set request_options = null, options_purged_at = now(), terminal_at = now(),
      state = 'completed', lease_owner = null, lease_expires_at = null, updated_at = now()
  where id = job_id and state = 'purging'
    and (lease_owner is null or lease_owner = worker_id);
  if not found then raise exception 'WEB_SCRAPE_PURGE_STATE_INVALID'; end if;
end;
$body$;

-- The Task 2 cutover rewrote the private recompute to the Platform Space,
-- which silently no-ops for institution jobs. Recompute derives state from
-- the job's own results, so the Space filter is unnecessary and harmful.
create or replace function private.recompute_web_scrape_job(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovered bigint;
  v_acquired bigint;
  v_failed bigint;
  v_needs_review bigint;
  v_indexing bigint;
  v_indexed bigint;
  v_rejected bigint;
  v_unreviewed bigint;
  v_new_state public.web_scrape_job_state;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = p_job_id
  for update;
  if v_job.id is null then return; end if;

  select
    count(*) filter (where result_kind = 'discovery'),
    count(*) filter (where result_kind = 'content'),
    count(*) filter (where state = 'failed'),
    count(*) filter (where state = 'needs_review'),
    count(*) filter (where state = 'indexing'),
    count(*) filter (where state = 'indexed'),
    count(*) filter (where state = 'rejected'),
    count(*) filter (where result_kind = 'content' and state not in ('indexed', 'rejected'))
  into v_discovered, v_acquired, v_failed, v_needs_review,
       v_indexing, v_indexed, v_rejected, v_unreviewed
  from public.web_scrape_item_revisions
  where job_id = p_job_id;

  if v_job.state in ('cancelled', 'completed') then
    v_new_state := v_job.state;
  elsif v_needs_review > 0 then
    v_new_state := 'needs_review';
  elsif v_indexing > 0 then
    v_new_state := 'indexing';
  elsif v_failed > 0 and v_unreviewed = 0 then
    v_new_state := 'failed';
  elsif v_indexed > 0 and v_unreviewed = 0 then
    v_new_state := 'purging';
  else
    v_new_state := case when v_job.state = 'retrying' then 'retrying' else 'queued' end;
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
      state_changed_at = case when state <> v_new_state then now() else state_changed_at end,
      updated_at = now()
  where id = p_job_id;
end;
$body$;

-- Service-role-only boundary for the recreated public functions.
revoke all on function public.find_or_create_web_scrape_source(uuid, text, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.prepare_web_scrape_promotion(uuid, text, uuid, text, uuid, text, uuid, text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.create_web_scrape_jobs_from_map_selections(uuid, text, uuid, text, uuid, text[], uuid, text) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_attempt(text, integer) from public, anon, authenticated;
revoke all on function public.renew_web_scrape_attempt_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.transition_web_scrape_result(uuid, public.web_scrape_result_state, public.web_scrape_result_state, text) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_index_result(text, integer) from public, anon, authenticated;
revoke all on function public.complete_web_scrape_result_index(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_options_purge(text, integer) from public, anon, authenticated;
revoke all on function public.purge_web_scrape_job_options(uuid, text) from public, anon, authenticated;
grant execute on function public.find_or_create_web_scrape_source(uuid, text, uuid, text, uuid) to service_role;
grant execute on function public.prepare_web_scrape_promotion(uuid, text, uuid, text, uuid, text, uuid, text, text, text, text, integer) to service_role;
grant execute on function public.create_web_scrape_jobs_from_map_selections(uuid, text, uuid, text, uuid, text[], uuid, text) to service_role;
grant execute on function public.claim_web_scrape_attempt(text, integer) to service_role;
grant execute on function public.renew_web_scrape_attempt_lease(uuid, text, integer) to service_role;
grant execute on function public.transition_web_scrape_result(uuid, public.web_scrape_result_state, public.web_scrape_result_state, text) to service_role;
grant execute on function public.claim_web_scrape_index_result(text, integer) to service_role;
grant execute on function public.complete_web_scrape_result_index(uuid, text, text, text, text, text) to service_role;
grant execute on function public.claim_web_scrape_options_purge(text, integer) to service_role;
grant execute on function public.purge_web_scrape_job_options(uuid, text) to service_role;
