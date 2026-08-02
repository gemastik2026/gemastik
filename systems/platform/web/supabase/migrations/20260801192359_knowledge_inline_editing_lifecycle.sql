-- Inline editing: optimistic save RPC and latest-wins lifecycle transitions.
-- Every mutation keeps the repository's source-first lock order:
-- source, revision, job, then mapping rows.

-- Reusable authorization predicate for every Knowledge RPC that accepts an actor.
create or replace function private.assert_knowledge_admin(
  p_actor_id uuid,
  p_institution_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.institution_members m
    join public.institutions i on i.id = m.institution_id
    join public.profiles p on p.id = m.user_id
    where m.user_id = p_actor_id
      and m.institution_id = p_institution_id
      and m.role = 'institution_admin'
      and m.status = 'active'
      and i.status = 'active'
      and p.disabled_at is null
  ) then
    raise exception using
      errcode = '42501',
      message = 'Actor is not an active institution administrator';
  end if;
end;
$$;

-- Transactional optimistic save: a complete revision snapshot plus a pending
-- index job. Any prior eligible index job and its latest revision are
-- superseded atomically; the active pointer is never disturbed.
create or replace function public.save_knowledge_source_revision(
  p_actor_id uuid,
  p_target_institution_id uuid,
  p_source_id uuid,
  p_revision_id uuid,
  p_expected_edit_version integer,
  p_title_snapshot text,
  p_content_storage_bucket text,
  p_content_storage_path text,
  p_content_checksum text
)
returns table (
  revision_id uuid,
  revision_number integer,
  edit_version integer,
  job_id uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  next_revision_number integer;
  created_job_id uuid := gen_random_uuid();
  superseded_job record;
begin
  perform private.assert_knowledge_admin(p_actor_id, p_target_institution_id);

  select * into locked_source
  from public.knowledge_sources s
  where s.id = p_source_id
    and s.institution_id = p_target_institution_id
    and s.is_active = true
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;
  if locked_source.edit_version <> p_expected_edit_version then
    raise exception using errcode = '40001', message = 'VERSION_CONFLICT:' || locked_source.edit_version::text;
  end if;
  if char_length(btrim(p_title_snapshot)) not between 2 and 200
     or p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$'
     or p_content_storage_path <> concat(
       p_target_institution_id::text, '/',
       p_source_id::text, '/revisions/',
       p_revision_id::text, '/',
       p_content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;

  select coalesce(max(r.revision_number), 0) + 1 into next_revision_number
  from public.knowledge_source_revisions r
  where r.institution_id = p_target_institution_id
    and r.source_id = p_source_id;

  update public.knowledge_source_revisions r
  set status = case
        when r.id = locked_source.active_revision_id then r.status
        else 'superseded'
      end,
      superseded_at = coalesce(r.superseded_at, now())
  where r.id = locked_source.latest_revision_id
    and r.institution_id = p_target_institution_id
    and r.source_id = p_source_id;

  for superseded_job in
    update public.knowledge_jobs j
    set status = 'superseded',
        superseded_at = coalesce(j.superseded_at, now()),
        lease_owner = null,
        lease_expires_at = null,
        completed_at = coalesce(j.completed_at, now())
    where j.institution_id = p_target_institution_id
      and j.source_id = p_source_id
      and j.operation = 'index_revision'
      and j.status in ('pending', 'processing')
    returning j.id, j.revision_id
  loop
    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      p_target_institution_id, p_actor_id, 'knowledge.source.edit_superseded',
      'knowledge_source', p_source_id::text, 'success',
      jsonb_build_object(
        'revision_id', superseded_job.revision_id,
        'job_id', superseded_job.id,
        'superseded_by_revision_id', p_revision_id
      )
    );
  end loop;

  insert into public.knowledge_source_revisions (
    id, institution_id, source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum, created_by
  ) values (
    p_revision_id, p_target_institution_id, p_source_id, next_revision_number, 'indexing',
    btrim(p_title_snapshot), p_content_storage_bucket, p_content_storage_path,
    p_content_checksum, p_actor_id
  );

  insert into public.knowledge_jobs (
    id, institution_id, source_id, revision_id, operation, status, progress, max_attempts
  ) values (
    created_job_id, p_target_institution_id, p_source_id, p_revision_id,
    'index_revision', 'pending', 0, 3
  );

  update public.knowledge_sources s
  set title = btrim(p_title_snapshot),
      latest_revision_id = p_revision_id,
      edit_version = s.edit_version + 1,
      status = 'indexing',
      last_error = null,
      updated_at = now()
  where s.id = p_source_id
    and s.institution_id = p_target_institution_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_target_institution_id, p_actor_id, 'knowledge.source.edit_started',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object(
      'revision_id', p_revision_id,
      'revision_number', next_revision_number,
      'job_id', created_job_id,
      'content_checksum', p_content_checksum
    )
  );

  return query
    select p_revision_id, next_revision_number, locked_source.edit_version + 1, created_job_id;
end;
$$;

-- Claim only pending work. Parse and index jobs require an active source that is
-- not already deactivating; delete jobs remain claimable through deactivation.
-- The source-status advance applies to parse jobs or the current latest
-- revision only, so a stale index job can never move the source forward.
create or replace function public.claim_knowledge_job(
  worker_id text,
  lease_seconds integer default 90
)
returns setof public.knowledge_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
begin
  select j.* into candidate
  from public.knowledge_jobs j
  join public.knowledge_sources s
    on s.id = j.source_id and s.institution_id = j.institution_id
  join public.institutions i on i.id = j.institution_id
  where i.status = 'active'
    and j.available_at <= now()
    and j.status = 'pending'
    and (
      (
        (j.operation = 'index_revision' or j.operation = 'parse_document')
        and s.is_active
        and s.serving_state <> 'pending_deactivation'
        and j.attempt < j.max_attempts
      )
      or
      (
        j.operation = 'delete_document'
        and s.serving_state in ('serving', 'pending_deactivation', 'deactivated')
      )
    )
  order by
    case when j.operation = 'delete_document' then 1 else 0 end,
    j.available_at,
    j.created_at,
    j.id
  for update of s skip locked
  limit 1;

  if candidate.id is null then return; end if;

  select * into locked_source
  from public.knowledge_sources
  where id = candidate.source_id and institution_id = candidate.institution_id
  for update;

  if candidate.revision_id is not null then
    perform 1
    from public.knowledge_source_revisions
    where id = candidate.revision_id and institution_id = candidate.institution_id
    for update;
  end if;

  select * into candidate
  from public.knowledge_jobs
  where id = candidate.id
  for update;

  if candidate.mapping_id is not null then
    perform 1
    from public.lightrag_document_mappings
    where id = candidate.mapping_id and institution_id = candidate.institution_id
    for update;
  end if;

  if candidate.status <> 'pending'
     or candidate.available_at > now()
     or candidate.attempt >= candidate.max_attempts
  then
    return;
  end if;

  update public.knowledge_jobs
  set status = 'processing',
      attempt = candidate.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      started_at = coalesce(candidate.started_at, now()),
      error = null
  where id = candidate.id
  returning * into candidate;

  if candidate.operation = 'delete_document' then
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = candidate.mapping_id and institution_id = candidate.institution_id;
  else
    if candidate.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'processing', error = null
      where id = candidate.revision_id and institution_id = candidate.institution_id;
    end if;
    if candidate.operation = 'parse_document'
       or locked_source.latest_revision_id is not distinct from candidate.revision_id
    then
      update public.knowledge_sources
      set status = case
          when active_revision_id is null then 'processing'::public.processing_status
          else 'ready'::public.processing_status
        end,
        last_error = null,
        updated_at = now()
      where id = candidate.source_id and institution_id = candidate.institution_id;
    end if;
  end if;

  return next candidate;
end;
$$;

-- A save or delete clears lease ownership, so renewal is false afterwards.
create or replace function public.renew_knowledge_job_lease(
  job_id uuid,
  worker_id text,
  lease_seconds integer default 90
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  renewed boolean;
begin
  update public.knowledge_jobs
  set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id
    and lease_expires_at > now()
  returning true into renewed;
  return coalesce(renewed, false);
end;
$$;

-- True only when the worker's processing job is the source's latest revision
-- with a complete, non-superseded snapshot and an active source.
create or replace function public.is_knowledge_job_latest(
  job_id uuid,
  worker_id text
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.knowledge_jobs j
    join public.knowledge_sources s
      on s.id = j.source_id and s.institution_id = j.institution_id
    join public.knowledge_source_revisions r
      on r.id = j.revision_id and r.institution_id = j.institution_id
    where j.id = job_id
      and j.status = 'processing'
      and j.lease_owner = worker_id
      and j.lease_expires_at > now()
      and s.is_active
      and s.latest_revision_id = j.revision_id
      and r.superseded_at is null
      and r.title_snapshot is not null
      and r.content_storage_path is not null
  );
$$;

-- Clean up a superseded job: read the job only to locate its source, then lock
-- source, revision, job, and mappings in the global order. When every expected
-- mapping belongs to the job revision and is not serving, mark the job and its
-- revision superseded and queue idempotent delete_document jobs for the
-- orphaned processed mappings. Any serving mapping aborts the cleanup.
create or replace function public.finalize_superseded_knowledge_job(
  job_id uuid,
  expected_mapping_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_job public.knowledge_jobs%rowtype;
  target_source public.knowledge_sources%rowtype;
  mapping_count integer;
  mapping record;
begin
  select * into target_job from public.knowledge_jobs where id = job_id;
  if target_job.id is null then return; end if;

  select * into target_source
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;

  perform 1
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
  for update;

  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  perform 1
  from public.lightrag_document_mappings
  where id = any(expected_mapping_ids)
  order by id
  for update;

  if expected_mapping_ids is not null and cardinality(expected_mapping_ids) > 0 then
    select count(*) into mapping_count
    from public.lightrag_document_mappings
    where id = any(expected_mapping_ids)
      and institution_id = target_job.institution_id
      and source_id = target_job.source_id
      and revision_id = target_job.revision_id
      and state <> 'serving';
    if mapping_count <> cardinality(expected_mapping_ids) then
      return;
    end if;
  end if;

  update public.knowledge_jobs
  set status = 'superseded',
      superseded_at = coalesce(target_job.superseded_at, now()),
      completed_at = coalesce(target_job.completed_at, now()),
      lease_owner = null,
      lease_expires_at = null
  where id = target_job.id;

  if target_job.revision_id is not null then
    update public.knowledge_source_revisions
    set status = 'superseded',
        superseded_at = coalesce(superseded_at, now())
    where id = target_job.revision_id and institution_id = target_job.institution_id;
  end if;

  for mapping in
    select id, institution_id, source_id, revision_id
    from public.lightrag_document_mappings
    where id = any(expected_mapping_ids)
    order by id
  loop
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id,
      idempotency_key, max_attempts
    ) values (
      mapping.institution_id, mapping.source_id, mapping.revision_id,
      'delete_document', mapping.id,
      md5('delete-document:v1:' || mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;
end;
$$;

-- Guarded activation: locks source, revision, job, and mapping rows in order.
-- Returns false (after the non-serving cleanup transition) when any
-- latest/source/job/revision guard fails; returns true only after all expected
-- mappings are processed, atomically serving the target revision and retiring
-- the previous active revision.
drop function if exists public.activate_lightrag_revision(uuid, text, uuid[]);
create or replace function public.activate_lightrag_revision(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[]
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_job public.knowledge_jobs%rowtype;
  target_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
  mapping_count integer;
  old_mapping record;
begin
  select * into target_job from public.knowledge_jobs where id = job_id;
  if target_job.id is null or target_job.operation <> 'index_revision' then
    return false;
  end if;

  select * into target_source
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;
  select * into target_revision
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
  for update;
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  perform 1
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
     or (mapping.institution_id = target_job.institution_id
         and mapping.source_id = target_job.source_id
         and mapping.revision_id <> target_job.revision_id
         and mapping.state = 'serving')
  order by mapping.id
  for update;

  if target_job.status <> 'processing'
     or target_job.lease_owner <> worker_id
     or target_job.lease_expires_at is null
     or target_job.lease_expires_at <= now()
     or target_source.id is null
     or not target_source.is_active
     or target_source.latest_revision_id is distinct from target_job.revision_id
     or target_revision.id is null
     or target_revision.superseded_at is not null
     or target_revision.title_snapshot is null
     or target_revision.content_storage_path is null
  then
    perform public.finalize_superseded_knowledge_job(job_id, expected_mapping_ids);
    return false;
  end if;

  select count(*) into mapping_count
  from public.lightrag_document_mappings
  where id = any(expected_mapping_ids)
    and institution_id = target_job.institution_id
    and source_id = target_job.source_id
    and revision_id = target_job.revision_id
    and state = 'processed';
  if mapping_count <> cardinality(expected_mapping_ids) then
    perform public.finalize_superseded_knowledge_job(job_id, expected_mapping_ids);
    return false;
  end if;

  for old_mapping in
    select old.id, old.institution_id, old.source_id, old.revision_id
    from public.lightrag_document_mappings old
    join public.lightrag_document_mappings fresh
      on fresh.id = any(expected_mapping_ids) and fresh.agent_id = old.agent_id
    where old.source_id = target_job.source_id
      and old.institution_id = target_job.institution_id
      and old.state = 'serving'
      and old.revision_id <> target_job.revision_id
    order by old.id
  loop
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = old_mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id,
      idempotency_key, max_attempts
    ) values (
      old_mapping.institution_id, old_mapping.source_id, old_mapping.revision_id,
      'delete_document', old_mapping.id,
      md5('delete-document:v1:' || old_mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;

  update public.lightrag_document_mappings
  set state = 'serving', serving_at = now(), last_error = null, updated_at = now()
  where id = any(expected_mapping_ids);
  update public.knowledge_source_revisions
  set status = 'ready', serving_state = 'serving', activated_at = now(), error = null
  where id = target_job.revision_id;
  update public.knowledge_source_revisions
  set serving_state = 'not_serving'
  where source_id = target_job.source_id
    and institution_id = target_job.institution_id
    and id <> target_job.revision_id
    and serving_state = 'serving';
  update public.knowledge_sources
  set active_revision_id = target_job.revision_id,
      status = 'ready',
      serving_state = 'serving',
      last_error = null,
      updated_at = now()
  where id = target_job.source_id and institution_id = target_job.institution_id;
  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = target_job.id;

  if target_revision.created_by is not null then
    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      target_job.institution_id, target_revision.created_by, 'knowledge.source.edit_indexed',
      'knowledge_source', target_job.source_id::text, 'success',
      jsonb_build_object(
        'revision_id', target_job.revision_id,
        'revision_number', target_revision.revision_number,
        'job_id', target_job.id,
        'content_checksum', target_revision.content_checksum
      )
    );
  end if;

  return true;
end;
$$;

-- Latest-aware failure reporting. Reacquires source, revision, and job in the
-- global order. An obsolete or superseded job is finalized as superseded
-- without touching the source; the source status/error and edit_failed audit
-- are written only when the failed index revision is still latest. Audit
-- metadata never copies the failure message.
create or replace function public.fail_knowledge_job(
  job_id uuid,
  worker_id text,
  failure jsonb,
  retryable boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
  retry_delay integer;
  obsolete boolean;
begin
  select * into target from public.knowledge_jobs where id = job_id;
  if target.id is null then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  select * into locked_source
  from public.knowledge_sources
  where id = target.source_id and institution_id = target.institution_id
  for update;
  if locked_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;

  if target.revision_id is not null then
    select * into target_revision
    from public.knowledge_source_revisions
    where id = target.revision_id and institution_id = target.institution_id
    for update;
  end if;

  select * into target
  from public.knowledge_jobs
  where id = job_id
  for update;

  obsolete := (
    target.operation = 'index_revision'
    and target.revision_id is not null
    and locked_source.latest_revision_id is distinct from target.revision_id
  );

  if target.status = 'superseded'
     or target.superseded_at is not null
     or obsolete
  then
    perform public.finalize_superseded_knowledge_job(job_id, null);
    return;
  end if;

  if target.status <> 'processing'
     or target.lease_owner <> worker_id
     or target.lease_expires_at is null
     or target.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  retry_delay := least(3600, (2 ^ least(target.attempt, 10))::integer * 10)
    + floor(random() * 10)::integer;

  if target.operation = 'delete_document'
     or (retryable and target.attempt < target.max_attempts)
  then
    update public.knowledge_jobs
    set status = 'pending',
        progress = 0,
        available_at = now() + make_interval(secs => retry_delay),
        lease_owner = null,
        lease_expires_at = null,
        error = failure
    where id = target.id;
    return;
  end if;

  update public.knowledge_jobs
  set status = 'failed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      error = failure
  where id = target.id;

  if target.operation = 'index_revision' then
    update public.knowledge_source_revisions
    set status = 'failed', error = failure
    where id = target.revision_id and institution_id = target.institution_id;
    if locked_source.latest_revision_id = target.revision_id then
      update public.knowledge_sources
      set status = case
          when active_revision_id is null then 'failed'::public.processing_status
          else 'index_failed'::public.processing_status
        end,
        last_error = failure,
        updated_at = now()
      where id = target.source_id and institution_id = target.institution_id;
      if target_revision.created_by is not null then
        insert into public.audit_events (
          institution_id, actor_id, action, object_type, object_id, result, metadata
        ) values (
          target.institution_id, target_revision.created_by, 'knowledge.source.edit_failed',
          'knowledge_source', target.source_id::text, 'failure',
          jsonb_build_object(
            'revision_id', target.revision_id,
            'revision_number', target_revision.revision_number,
            'job_id', target.id,
            'content_checksum', target_revision.content_checksum,
            'code', coalesce(failure->>'code', 'UNKNOWN'),
            'retryable', retryable
          )
        );
      end if;
    end if;
  elsif target.operation = 'parse_document' then
    if target.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'failed', error = failure
      where id = target.revision_id and institution_id = target.institution_id;
    end if;
    update public.knowledge_sources
    set status = 'parse_failed',
        last_error = failure,
        updated_at = now()
    where id = target.source_id and institution_id = target.institution_id;
  elsif target.operation = 'delete_document' then
    update public.lightrag_document_mappings
    set state = 'deleting', last_error = failure, updated_at = now()
    where id = target.mapping_id and institution_id = target.institution_id;
  end if;
end;
$$;

-- Deactivation disables the source first, supersedes every pending/processing
-- parse and index job, prevents further activation, keeps revision and audit
-- rows, and queues deletion of every non-deleted mapping.
create or replace function public.deactivate_knowledge_source(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  mapping record;
begin
  perform private.assert_knowledge_admin(actor_id, target_institution_id);

  select * into locked_source
  from public.knowledge_sources s
  where s.id = source_id
    and s.institution_id = target_institution_id
    and s.is_active = true
  for update;
  if locked_source.id is null then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;

  update public.knowledge_sources s
  set is_active = false,
      status = 'ready',
      serving_state = 'pending_deactivation',
      last_error = null,
      updated_at = now()
  where s.id = locked_source.id and s.institution_id = target_institution_id;

  perform 1
  from public.knowledge_source_revisions
  where institution_id = target_institution_id
    and knowledge_source_revisions.source_id = locked_source.id
  order by id
  for update;

  update public.knowledge_jobs j
  set status = 'superseded',
      superseded_at = coalesce(j.superseded_at, now()),
      completed_at = coalesce(j.completed_at, now()),
      lease_owner = null,
      lease_expires_at = null
  where j.institution_id = target_institution_id
    and j.source_id = locked_source.id
    and j.operation in ('parse_document', 'index_revision')
    and j.status in ('pending', 'processing');

  for mapping in
    select id, revision_id
    from public.lightrag_document_mappings
    where institution_id = target_institution_id
      and lightrag_document_mappings.source_id = locked_source.id
      and state in ('serving', 'processed', 'deleting')
    order by id
    for update
  loop
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id,
      idempotency_key, max_attempts
    ) values (
      target_institution_id, locked_source.id, mapping.revision_id,
      'delete_document', mapping.id,
      md5('delete-document:v1:' || mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id, actor_id, 'knowledge.deleted',
    'knowledge_source', locked_source.id::text, 'success', '{}'::jsonb
  );
end;
$$;

-- Mark a mapping/job deletion complete. Eventually clears the inactive
-- source's serving pointer and state, but never deletes source, revision,
-- audit, original, or snapshot records.
create or replace function public.complete_lightrag_document_delete(
  job_id uuid,
  worker_id text,
  mapping_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_job public.knowledge_jobs%rowtype;
  target_mapping public.lightrag_document_mappings%rowtype;
  target_source public.knowledge_sources%rowtype;
begin
  select * into target_job from public.knowledge_jobs where id = job_id;
  if target_job.id is null or target_job.mapping_id <> mapping_id then
    raise exception 'DELETE_JOB_NOT_FOUND';
  end if;

  select * into target_source
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;
  perform 1
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
  for update;
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;
  select * into target_mapping
  from public.lightrag_document_mappings
  where id = mapping_id and institution_id = target_job.institution_id
  for update;

  if target_job.status <> 'processing'
     or target_job.operation <> 'delete_document'
     or target_job.lease_owner <> worker_id
     or target_job.lease_expires_at is null
     or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'deleted', deleted_at = now(), last_error = null, updated_at = now()
  where id = target_mapping.id;
  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = target_job.id;

  if target_source.serving_state = 'pending_deactivation'
     and not exists (
       select 1
       from public.lightrag_document_mappings
       where source_id = target_source.id
         and institution_id = target_source.institution_id
         and state <> 'deleted'
     )
  then
    update public.knowledge_source_revisions
    set serving_state = 'deactivated'
    where source_id = target_source.id and institution_id = target_source.institution_id;
    update public.knowledge_sources
    set is_active = false,
        active_revision_id = null,
        status = 'ready',
        serving_state = 'deactivated',
        last_error = null,
        updated_at = now()
    where id = target_source.id and institution_id = target_source.institution_id;
  end if;
end;
$$;

-- Service-role idempotent backfill for legacy snapshots (Task 6). Locks the
-- source before its revision. Fills a legacy-incomplete payload (title/path
-- null), replacing the raw-original content_checksum with the canonical
-- Markdown checksum. A missing revision is inserted only when the source has
-- no revisions (revision number one); otherwise it is rejected. Once the
-- payload is complete, an exact replay is a no-op and any differing payload
-- raises a checksum conflict.
create or replace function public.backfill_knowledge_revision_snapshot(
  target_institution_id uuid,
  source_id uuid,
  revision_id uuid,
  title_snapshot text,
  content_storage_bucket text,
  content_storage_path text,
  content_checksum text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
  existing_revision_count integer;
begin
  select * into locked_source
  from public.knowledge_sources
  where id = source_id and institution_id = target_institution_id
  for update;
  if locked_source.id is null then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;

  select * into target_revision
  from public.knowledge_source_revisions
  where id = revision_id
    and institution_id = target_institution_id
    and source_id = source_id
  for update;

  if target_revision.id is null then
    select count(*) into existing_revision_count
    from public.knowledge_source_revisions
    where institution_id = target_institution_id and source_id = source_id;
    if existing_revision_count > 0 then
      raise exception 'KNOWLEDGE_REVISION_NOT_FOUND';
    end if;
    insert into public.knowledge_source_revisions (
      id, institution_id, source_id, revision_number, status, content_checksum,
      title_snapshot, content_storage_bucket, content_storage_path
    ) values (
      revision_id, target_institution_id, source_id, 1, 'pending',
      content_checksum, btrim(title_snapshot),
      content_storage_bucket, content_storage_path
    );
    return true;
  end if;

  if target_revision.title_snapshot is null
     or target_revision.content_storage_path is null
  then
    update public.knowledge_source_revisions
    set title_snapshot = btrim(title_snapshot),
        content_storage_bucket = content_storage_bucket,
        content_storage_path = content_storage_path,
        content_checksum = content_checksum
    where id = target_revision.id and institution_id = target_institution_id;
    return true;
  end if;

  if target_revision.title_snapshot = btrim(title_snapshot)
     and target_revision.content_storage_bucket = content_storage_bucket
     and target_revision.content_storage_path = content_storage_path
     and target_revision.content_checksum = content_checksum
  then
    return false;
  end if;

  raise exception 'SNAPSHOT_CHECKSUM_CONFLICT';
end;
$$;

-- Publish the highest complete snapshot as the source's latest revision and
-- ensure the edit version is at least one. Never changes the active pointer.
create or replace function public.finalize_knowledge_snapshot_backfill(
  target_institution_id uuid,
  source_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  latest_complete public.knowledge_source_revisions%rowtype;
begin
  select * into locked_source
  from public.knowledge_sources
  where id = source_id and institution_id = target_institution_id
  for update;
  if locked_source.id is null then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;

  select * into latest_complete
  from public.knowledge_source_revisions
  where institution_id = target_institution_id
    and source_id = source_id
    and title_snapshot is not null
    and content_storage_path is not null
  order by revision_number desc
  limit 1
  for update;

  if latest_complete.id is null then
    return;
  end if;

  update public.knowledge_sources
  set latest_revision_id = latest_complete.id,
      edit_version = greatest(edit_version, 1),
      updated_at = now()
  where id = source_id and institution_id = target_institution_id;
end;
$$;

revoke all on function private.assert_knowledge_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function private.assert_knowledge_admin(uuid, uuid) to service_role;

revoke all on function public.save_knowledge_source_revision(uuid, uuid, uuid, uuid, integer, text, text, text, text) from public, anon, authenticated;
grant execute on function public.save_knowledge_source_revision(uuid, uuid, uuid, uuid, integer, text, text, text, text) to service_role;

revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
grant execute on function public.claim_knowledge_job(text, integer) to service_role;

revoke all on function public.renew_knowledge_job_lease(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.renew_knowledge_job_lease(uuid, text, integer) to service_role;

revoke all on function public.is_knowledge_job_latest(uuid, text) from public, anon, authenticated;
grant execute on function public.is_knowledge_job_latest(uuid, text) to service_role;

revoke all on function public.finalize_superseded_knowledge_job(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.finalize_superseded_knowledge_job(uuid, uuid[]) to service_role;

revoke all on function public.activate_lightrag_revision(uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.activate_lightrag_revision(uuid, text, uuid[]) to service_role;

revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;

revoke all on function public.deactivate_knowledge_source(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.deactivate_knowledge_source(uuid, uuid, uuid) to service_role;

revoke all on function public.complete_lightrag_document_delete(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.complete_lightrag_document_delete(uuid, text, uuid) to service_role;

revoke all on function public.backfill_knowledge_revision_snapshot(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.backfill_knowledge_revision_snapshot(uuid, uuid, uuid, text, text, text, text) to service_role;

revoke all on function public.finalize_knowledge_snapshot_backfill(uuid, uuid) from public, anon, authenticated;
grant execute on function public.finalize_knowledge_snapshot_backfill(uuid, uuid) to service_role;

-- retry_knowledge_source stays service-role-only through Release A (removed in
-- Task 10). Reassert the explicit revoke now that inline editing supersedes it.
revoke all on function public.retry_knowledge_source(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.retry_knowledge_source(uuid, uuid, uuid) to service_role;
