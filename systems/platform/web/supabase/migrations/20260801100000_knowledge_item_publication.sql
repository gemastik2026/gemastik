-- Knowledge Item publication boundary: separate the indexed-but-not-serving
-- state from idempotent Publish/Unpublish operations. Indexing writes approved
-- bytes into a tenant-isolated workspace and records knowledge_indexed_documents
-- (Task 2); these tables and RPCs own the serving lifecycle on top of that
-- boundary without overloading the ingestion processing_status enum.

-- =========================================================================
-- Step 3: Indexed-versus-serving schema
-- =========================================================================

create type public.knowledge_publication_action as enum ('publish', 'unpublish');
create type public.knowledge_publication_job_state as enum (
  'pending', 'processing', 'completed', 'failed'
);

alter table public.knowledge_sources
  add column publication_action public.knowledge_publication_action,
  add column publication_failure_code text;

create table public.knowledge_publication_jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  source_id uuid not null,
  revision_id uuid not null,
  action public.knowledge_publication_action not null,
  status public.knowledge_publication_job_state not null default 'pending',
  idempotency_key uuid not null,
  request_checksum text not null check (request_checksum ~ '^[a-f0-9]{64}$'),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 20),
  lease_owner text,
  lease_expires_at timestamptz,
  available_at timestamptz not null default now(),
  remote_mutation_started_at timestamptz,
  failure_code text,
  failure_summary text check (
    failure_summary is null or char_length(failure_summary) <= 500
  ),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (institution_id, idempotency_key),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete restrict
);

-- Indexes: collection scans by indexed revision, indexed-document lookups,
-- the claim queue, and exactly one pending/processing publication job per source.
create index knowledge_sources_indexed_revision_idx
  on public.knowledge_sources (institution_id, indexed_revision_id);

create index knowledge_indexed_documents_source_revision_idx
  on public.knowledge_indexed_documents (source_id, revision_id);

create index knowledge_publication_jobs_queue_idx
  on public.knowledge_publication_jobs (institution_id, available_at, created_at);

create unique index knowledge_publication_jobs_one_active_per_source_idx
  on public.knowledge_publication_jobs (source_id)
  where status in ('pending', 'processing');

-- Publication jobs are service-role-only: their internal identifiers and
-- lease metadata never enter the authenticated surface.
alter table public.knowledge_publication_jobs enable row level security;
revoke all on public.knowledge_publication_jobs from anon, authenticated;
grant select, insert, update, delete on public.knowledge_publication_jobs to service_role;

-- =========================================================================
-- Step 4: Request/claim/complete/failure RPCs
-- =========================================================================

-- Request an idempotent Publish or Unpublish. Records the pending action on
-- knowledge_sources.publication_action without changing active_revision_id or
-- serving_state; the item only changes stable state through the completion RPCs.
create or replace function public.request_knowledge_publication(
  actor_id uuid,
  target_institution_id uuid,
  p_source_id uuid,
  p_action public.knowledge_publication_action,
  idempotency_key uuid,
  request_checksum text
) returns table (
  source_id uuid,
  publication_state text,
  pending_action text,
  job_id uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.knowledge_sources%rowtype;
  v_indexed uuid;
  v_existing_job uuid;
  v_existing_checksum text;
  v_existing_action text;
  v_existing_status text;
  v_state text;
  v_action text;
  v_job_id uuid;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_source_id uuid := p_source_id;
  v_requested public.knowledge_publication_action := p_action;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);

  select * into v_source
  from public.knowledge_sources
  where id = v_source_id and institution_id = v_institution
  for update;
  if v_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  v_indexed := v_source.indexed_revision_id;
  if v_indexed is null then raise exception 'KNOWLEDGE_PUBLICATION_UNINDEXED'; end if;
  if not exists (
    select 1 from public.knowledge_indexed_documents doc
    where doc.source_id = v_source.id
      and doc.revision_id = v_indexed
      and doc.institution_id = v_institution
  ) then
    raise exception 'KNOWLEDGE_PUBLICATION_INDEX_MISSING';
  end if;

  -- Idempotency replay of a previously recorded job.
  select job.id, job.request_checksum, job.action::text, job.status::text
  into v_existing_job, v_existing_checksum, v_existing_action, v_existing_status
  from public.knowledge_publication_jobs job
  where job.institution_id = v_institution and job.idempotency_key = v_key;
  if v_existing_job is not null then
    if v_existing_checksum <> v_checksum then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    -- A terminal job (completed/failed) has nothing pending: report the stable
    -- state with a null pending action, never the stale job action.
    v_action := case
      when v_existing_status in ('completed', 'failed') then null
      else v_existing_action
    end;
    return query
      select v_source.id,
             case when v_source.active_revision_id is not null then 'published' else 'unpublished' end,
             v_action,
             v_existing_job;
    return;
  end if;

  -- Already at the target stable state: report success without a new job.
  if v_requested = 'publish' and v_source.active_revision_id = v_indexed then
    return query select v_source.id, 'published', null::text, null::uuid;
    return;
  end if;
  if v_requested = 'unpublish' and v_source.active_revision_id is null then
    return query select v_source.id, 'unpublished', null::text, null::uuid;
    return;
  end if;

  -- Converge on an existing active job for the source.
  select job.id into v_existing_job
  from public.knowledge_publication_jobs job
  where job.institution_id = v_institution
    and job.source_id = v_source.id
    and job.status in ('pending', 'processing')
  limit 1;
  if v_existing_job is not null then
    return query
      select v_source.id,
             case when v_source.active_revision_id is not null then 'published' else 'unpublished' end,
             (select job2.action::text from public.knowledge_publication_jobs job2
               where job2.id = v_existing_job),
             v_existing_job;
    return;
  end if;

  insert into public.knowledge_publication_jobs (
    institution_id, source_id, revision_id, action, idempotency_key,
    request_checksum, max_attempts
  ) values (
    v_institution, v_source.id, v_indexed, v_requested, v_key, v_checksum, 3
  ) returning id into v_job_id;

  update public.knowledge_sources
  set publication_action = v_requested,
      publication_failure_code = null,
      updated_at = now()
  where knowledge_sources.id = v_source.id and institution_id = v_institution;

  v_state := case when v_source.active_revision_id is not null then 'published' else 'unpublished' end;
  v_action := v_requested::text;
  return query select v_source.id, v_state, v_action, v_job_id;
end;
$$;

-- Claim one pending (or expired-lease) publication job for the worker,
-- returning the artifact reference and expected serving mappings.
create or replace function public.claim_knowledge_publication_job(
  worker_id text,
  lease_seconds integer
) returns table (
  id uuid,
  institution_id uuid,
  source_id uuid,
  revision_id uuid,
  action public.knowledge_publication_action,
  artifact_bucket text,
  artifact_storage_key text,
  artifact_media_type text,
  artifact_checksum text,
  expected_mapping_ids uuid[],
  attempt integer,
  max_attempts integer,
  lease_owner text,
  remote_mutation_started_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.knowledge_publication_jobs%rowtype;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
  v_expected uuid[];
begin
  if v_lease not between 30 and 300 then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  select job.* into claimed
  from public.knowledge_publication_jobs job
  join public.institutions institution on institution.id = job.institution_id
  where institution.status = 'active'
    and job.available_at <= now()
    and (
      job.status = 'pending'
      or (job.status = 'processing'
          and (job.lease_expires_at is null or job.lease_expires_at < now()))
    )
  order by job.available_at, job.created_at, job.id
  for update of job skip locked
  limit 1;
  if claimed.id is null then return; end if;

  update public.knowledge_publication_jobs
  set status = 'processing',
      attempt = claimed.attempt + 1,
      lease_owner = v_worker,
      lease_expires_at = now() + make_interval(secs => v_lease)
  where knowledge_publication_jobs.id = claimed.id
  returning * into claimed;

  if claimed.action = 'unpublish' then
    select coalesce(array_agg(mapping.id order by mapping.id), '{}'::uuid[])
    into v_expected
    from public.lightrag_document_mappings mapping
    where mapping.institution_id = claimed.institution_id
      and mapping.source_id = claimed.source_id
      and mapping.revision_id = claimed.revision_id
      and mapping.state = 'serving';
  else
    v_expected := '{}'::uuid[];
  end if;

  return query
  select claimed.id,
         claimed.institution_id,
         claimed.source_id,
         claimed.revision_id,
         claimed.action,
         doc.artifact_bucket,
         doc.artifact_storage_key,
         doc.artifact_media_type,
         doc.artifact_checksum,
         v_expected,
         claimed.attempt,
         claimed.max_attempts,
         claimed.lease_owner,
         claimed.remote_mutation_started_at
  from public.knowledge_indexed_documents doc
  where doc.source_id = claimed.source_id
    and doc.revision_id = claimed.revision_id
    and doc.institution_id = claimed.institution_id;
end;
$$;

-- Renew a claimed publication lease under the worker lease.
create or replace function public.renew_knowledge_publication_lease(
  job_id uuid,
  worker_id text,
  lease_seconds integer
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job uuid := job_id;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
begin
  if v_lease not between 30 and 300 then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
  update public.knowledge_publication_jobs
  set lease_expires_at = now() + make_interval(secs => v_lease)
  where id = v_job
    and lease_owner = v_worker
    and status = 'processing'
    and lease_expires_at > now();
  return found;
end;
$$;

-- Record that the worker is about to perform the first serving-workspace
-- mutation. Once set, fail_knowledge_publication can no longer report a safe
-- terminal failure: the outcome must be reconciled by a later claim.
create or replace function public.mark_knowledge_publication_remote_started(
  job_id uuid,
  worker_id text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job uuid := job_id;
  v_worker text := worker_id;
begin
  update public.knowledge_publication_jobs
  set remote_mutation_started_at = coalesce(remote_mutation_started_at, now())
  where id = v_job
    and lease_owner = v_worker
    and status = 'processing'
    and lease_expires_at > now();
  if not found then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
end;
$$;

-- Complete Publish: verify every expected mapping is processed, switch them to
-- serving, activate the indexed revision, and commit Published atomically.
create or replace function public.complete_knowledge_publish(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[]
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
  v_old_mapping record;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = v_job_id
  for update;
  if v_job.id is null or v_job.status <> 'processing'
     or v_job.lease_owner <> v_worker or v_job.lease_expires_at <= now()
  then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
  if v_job.action <> 'publish' then
    raise exception 'KNOWLEDGE_PUBLICATION_ACTION_INVALID';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id and institution_id = v_job.institution_id
  for update;
  if v_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if v_source.indexed_revision_id is distinct from v_job.revision_id then
    raise exception 'KNOWLEDGE_PUBLICATION_REVISION_MISMATCH';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id and institution_id = v_job.institution_id
  for update;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
    and mapping.institution_id = v_job.institution_id
    and mapping.source_id = v_job.source_id
    and mapping.revision_id = v_job.revision_id
    and mapping.state = 'processed';
  if v_mapping_count <> cardinality(expected_mapping_ids) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_SET_INVALID';
  end if;

  -- Lock the expected mappings plus any other serving mappings of the source
  -- (a defensive revision switch), then demote the old serving set.
  perform 1
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
     or (
       mapping.institution_id = v_job.institution_id
       and mapping.source_id = v_job.source_id
       and mapping.revision_id <> v_job.revision_id
       and mapping.state = 'serving'
     )
  order by mapping.id
  for update;

  for v_old_mapping in
    select old.id, old.revision_id
    from public.lightrag_document_mappings old
    where old.institution_id = v_job.institution_id
      and old.source_id = v_job.source_id
      and old.revision_id <> v_job.revision_id
      and old.state = 'serving'
    order by old.id
  loop
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where lightrag_document_mappings.id = v_old_mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id,
      idempotency_key, max_attempts
    ) values (
      v_job.institution_id, v_job.source_id, v_old_mapping.revision_id,
      'delete_document', v_old_mapping.id,
      md5('delete-document:v1:' || v_old_mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;

  update public.lightrag_document_mappings
  set state = 'serving', serving_at = now(), last_error = null, updated_at = now()
  where id = any(expected_mapping_ids);

  update public.knowledge_source_revisions
  set serving_state = 'serving'::public.knowledge_serving_state,
      activated_at = now(),
      status = 'ready',
      error = null
  where knowledge_source_revisions.id = v_revision.id and institution_id = v_job.institution_id;

  update public.knowledge_sources
  set active_revision_id = v_job.revision_id,
      serving_state = 'serving'::public.knowledge_serving_state,
      status = 'ready',
      publication_action = null,
      publication_failure_code = null,
      last_error = null,
      updated_at = now()
  where knowledge_sources.id = v_source.id and institution_id = v_job.institution_id;

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where knowledge_publication_jobs.id = v_job.id;
end;
$$;

-- Roll back a failed Publish: verify every partially staged mapping is
-- remotely absent (worker confirmed deletion), record the failed publication,
-- clear the pending action, and leave the item Unpublished.
create or replace function public.complete_knowledge_publish_rollback(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[],
  failure jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_mapping_count integer;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
  v_failure jsonb := failure;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = v_job_id
  for update;
  if v_job.id is null or v_job.status <> 'processing'
     or v_job.lease_owner <> v_worker or v_job.lease_expires_at <= now()
  then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
  if v_job.action <> 'publish' then
    raise exception 'KNOWLEDGE_PUBLICATION_ACTION_INVALID';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
    and mapping.institution_id = v_job.institution_id
    and mapping.state = 'deleted';
  if v_mapping_count <> cardinality(expected_mapping_ids) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_NOT_DELETED';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id and institution_id = v_job.institution_id
  for update;

  update public.knowledge_sources
  set publication_action = null,
      publication_failure_code = coalesce(v_failure ->> 'code', 'PUBLISH_FAILED'),
      updated_at = now()
  where knowledge_sources.id = v_source.id and institution_id = v_job.institution_id;

  update public.knowledge_publication_jobs
  set status = 'failed',
      failure_code = coalesce(v_failure ->> 'code', 'PUBLISH_FAILED'),
      failure_summary = left(coalesce(v_failure ->> 'message', ''), 500),
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where knowledge_publication_jobs.id = v_job.id;
end;
$$;

-- Complete Unpublish: verify every serving mapping is remotely deleted, clear
-- active_revision_id, commit Unpublished, and retain the indexed revision plus
-- its knowledge_indexed_documents row and stored artifacts.
create or replace function public.complete_knowledge_unpublish(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[]
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = v_job_id
  for update;
  if v_job.id is null or v_job.status <> 'processing'
     or v_job.lease_owner <> v_worker or v_job.lease_expires_at <= now()
  then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
  if v_job.action <> 'unpublish' then
    raise exception 'KNOWLEDGE_PUBLICATION_ACTION_INVALID';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
    and mapping.institution_id = v_job.institution_id
    and mapping.state = 'deleted';
  if v_mapping_count <> cardinality(expected_mapping_ids) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_NOT_DELETED';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id and institution_id = v_job.institution_id
  for update;
  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id and institution_id = v_job.institution_id
  for update;

  update public.knowledge_source_revisions
  set serving_state = 'not_serving'::public.knowledge_serving_state
  where knowledge_source_revisions.id = v_revision.id and institution_id = v_job.institution_id;

  update public.knowledge_sources
  set active_revision_id = null,
      serving_state = 'not_serving'::public.knowledge_serving_state,
      publication_action = null,
      publication_failure_code = null,
      updated_at = now()
  where knowledge_sources.id = v_source.id and institution_id = v_job.institution_id;

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where knowledge_publication_jobs.id = v_job.id;
end;
$$;

-- Report a publication failure. Before remote mutation the job retries to
-- max_attempts and then clears the pending action while preserving the stable
-- state. Once remote_mutation_started_at is set, uncertainty remains pending
-- for reconciliation until cleanup/activation/deletion is confirmed.
create or replace function public.fail_knowledge_publication(
  job_id uuid,
  worker_id text,
  failure jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
  v_failure jsonb := failure;
  v_code text;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = v_job_id
  for update;
  if v_job.id is null or v_job.status <> 'processing'
     or v_job.lease_owner <> v_worker or v_job.lease_expires_at <= now()
  then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;

  v_code := coalesce(v_failure ->> 'code', 'KNOWLEDGE_PUBLICATION_FAILED');

  if v_job.remote_mutation_started_at is not null then
    -- A serving-workspace mutation may be partially applied; requeue for
    -- reconciliation. Never report a terminal failure for an indeterminate
    -- outcome, and never clear the pending action.
    update public.knowledge_publication_jobs
    set status = 'pending',
        lease_owner = null,
        lease_expires_at = null,
        failure_code = v_code,
        failure_summary = left(coalesce(v_failure ->> 'message', ''), 500),
        available_at = now()
    where knowledge_publication_jobs.id = v_job.id;
    return;
  end if;

  if v_job.attempt < v_job.max_attempts then
    update public.knowledge_publication_jobs
    set status = 'pending',
        lease_owner = null,
        lease_expires_at = null,
        failure_code = null,
        failure_summary = null,
        available_at = now()
    where knowledge_publication_jobs.id = v_job.id;
    return;
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id and institution_id = v_job.institution_id
  for update;

  update public.knowledge_sources
  set publication_action = null,
      publication_failure_code = v_code,
      updated_at = now()
  where knowledge_sources.id = v_source.id and institution_id = v_job.institution_id;

  update public.knowledge_publication_jobs
  set status = 'failed',
      failure_code = v_code,
      failure_summary = left(coalesce(v_failure ->> 'message', ''), 500),
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where knowledge_publication_jobs.id = v_job.id;
end;
$$;

-- Complete an isolated index job: the worker has indexed the approved bytes
-- without serving (knowledge_indexed_documents + indexed_revision_id are set),
-- so the ingestion job can be completed without activating serving.
create or replace function public.complete_knowledge_isolated_index(
  job_id uuid,
  worker_id text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.knowledge_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
begin
  select * into v_job
  from public.knowledge_jobs
  where id = v_job_id
  for update;
  if v_job.id is null or v_job.operation <> 'index_revision'
     or v_job.status <> 'processing'
     or v_job.lease_owner <> v_worker or v_job.lease_expires_at <= now()
  then raise exception 'KNOWLEDGE_JOB_LEASE_INVALID'; end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id and institution_id = v_job.institution_id
  for update;
  if v_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if v_source.indexed_revision_id is distinct from v_job.revision_id then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;
  if not exists (
    select 1 from public.knowledge_indexed_documents doc
    where doc.source_id = v_job.source_id
      and doc.revision_id = v_job.revision_id
      and doc.institution_id = v_job.institution_id
  ) then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;

  update public.knowledge_source_revisions
  set status = 'ready', error = null
  where knowledge_source_revisions.id = v_job.revision_id and institution_id = v_job.institution_id;

  update public.knowledge_sources
  set status = 'ready', last_error = null, updated_at = now()
  where knowledge_sources.id = v_source.id and institution_id = v_job.institution_id;

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where knowledge_jobs.id = v_job.id;
end;
$$;

-- All publication RPCs are service-role-only.
revoke all on function public.request_knowledge_publication(uuid, uuid, uuid, public.knowledge_publication_action, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_knowledge_publication_job(text, integer) from public, anon, authenticated;
revoke all on function public.renew_knowledge_publication_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.mark_knowledge_publication_remote_started(uuid, text) from public, anon, authenticated;
revoke all on function public.complete_knowledge_publish(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.complete_knowledge_publish_rollback(uuid, text, uuid[], jsonb) from public, anon, authenticated;
revoke all on function public.complete_knowledge_unpublish(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.fail_knowledge_publication(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.complete_knowledge_isolated_index(uuid, text) from public, anon, authenticated;

grant execute on function public.request_knowledge_publication(uuid, uuid, uuid, public.knowledge_publication_action, uuid, text) to service_role;
grant execute on function public.claim_knowledge_publication_job(text, integer) to service_role;
grant execute on function public.renew_knowledge_publication_lease(uuid, text, integer) to service_role;
grant execute on function public.mark_knowledge_publication_remote_started(uuid, text) to service_role;
grant execute on function public.complete_knowledge_publish(uuid, text, uuid[]) to service_role;
grant execute on function public.complete_knowledge_publish_rollback(uuid, text, uuid[], jsonb) to service_role;
grant execute on function public.complete_knowledge_unpublish(uuid, text, uuid[]) to service_role;
grant execute on function public.fail_knowledge_publication(uuid, text, jsonb) to service_role;
grant execute on function public.complete_knowledge_isolated_index(uuid, text) to service_role;
