create type public.lightrag_document_state as enum (
  'pending', 'processing', 'processed', 'serving', 'deleting', 'deleted', 'failed'
);
create type public.knowledge_job_operation as enum ('index_revision', 'delete_document');
create type public.knowledge_serving_state as enum (
  'not_serving', 'serving', 'pending_deactivation', 'deactivated'
);

alter table public.knowledge_sources
  add column serving_state public.knowledge_serving_state not null default 'not_serving';
alter table public.knowledge_source_revisions
  add column serving_state public.knowledge_serving_state not null default 'not_serving';
alter table public.knowledge_jobs
  add column operation public.knowledge_job_operation not null default 'index_revision',
  add column mapping_id uuid,
  add column idempotency_key uuid not null default gen_random_uuid(),
  add column max_attempts integer default 3 check (max_attempts is null or max_attempts > 0);

alter table public.knowledge_jobs
  drop constraint knowledge_jobs_attempt_check,
  add constraint knowledge_jobs_attempt_check check (attempt >= 0);

update public.knowledge_sources
set serving_state = case when active_revision_id is null then 'not_serving'::public.knowledge_serving_state else 'serving'::public.knowledge_serving_state end;
update public.knowledge_source_revisions
set serving_state = case when activated_at is null then 'not_serving'::public.knowledge_serving_state else 'serving'::public.knowledge_serving_state end;
update public.knowledge_jobs set max_attempts = 3 where operation = 'index_revision';

alter table public.knowledge_jobs
  add constraint knowledge_jobs_idempotency_key_key unique (idempotency_key);

create table public.lightrag_document_mappings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  source_id uuid not null,
  revision_id uuid not null,
  workspace_key text not null check (workspace_key ~ '^[a-f0-9]{64}$'),
  document_key text not null check (document_key ~ '^[a-f0-9]{64}$'),
  content_checksum text not null check (content_checksum ~ '^[a-f0-9]{64}$'),
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  state public.lightrag_document_state not null default 'pending',
  adapter_status jsonb not null default '{}'::jsonb
    check (jsonb_typeof(adapter_status) = 'object'),
  last_error jsonb check (last_error is null or jsonb_typeof(last_error) = 'object'),
  serving_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_key, document_key),
  unique (agent_id, revision_id, pipeline_hash),
  unique (id, institution_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade,
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);

alter table public.knowledge_jobs
  add constraint knowledge_jobs_mapping_fkey
  foreign key (mapping_id, institution_id)
  references public.lightrag_document_mappings(id, institution_id) on delete cascade,
  add constraint knowledge_jobs_operation_shape_check check (
    (operation = 'index_revision' and mapping_id is null and max_attempts is not null)
    or
    (operation = 'delete_document' and mapping_id is not null and max_attempts is null)
  );

create index lightrag_mappings_scope_state_idx
  on public.lightrag_document_mappings
  (institution_id, agent_id, state, source_id, revision_id);
create index lightrag_mappings_revision_idx
  on public.lightrag_document_mappings (revision_id, institution_id);
create index lightrag_mappings_source_idx
  on public.lightrag_document_mappings (source_id, institution_id);
create index lightrag_mappings_pending_delete_idx
  on public.lightrag_document_mappings (updated_at, id)
  where state = 'deleting';
create index knowledge_jobs_claim_lightrag_idx
  on public.knowledge_jobs (available_at, created_at, id)
  where status in ('pending', 'processing');
create index knowledge_jobs_mapping_idx
  on public.knowledge_jobs (mapping_id, institution_id)
  where mapping_id is not null;

alter table public.lightrag_document_mappings enable row level security;
revoke all on public.lightrag_document_mappings from public, anon, authenticated;
grant select, insert, update, delete on public.lightrag_document_mappings to service_role;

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
    and (
      j.status = 'pending'
      or (j.status = 'processing' and j.lease_expires_at < now())
    )
    and (
      (j.operation = 'index_revision' and s.is_active and j.attempt < j.max_attempts)
      or
      (j.operation = 'delete_document' and s.serving_state in (
        'serving', 'pending_deactivation', 'deactivated'
      ))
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

  perform 1
  from public.knowledge_source_revisions
  where id = candidate.revision_id and institution_id = candidate.institution_id
  for update;

  if candidate.mapping_id is not null then
    perform 1
    from public.lightrag_document_mappings
    where id = candidate.mapping_id and institution_id = candidate.institution_id
    for update;
  end if;

  select * into candidate
  from public.knowledge_jobs
  where id = candidate.id
  for update;

  if candidate.id is null
    or candidate.status not in ('pending', 'processing')
    or (candidate.status = 'processing' and candidate.lease_expires_at >= now())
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

  if candidate.operation = 'index_revision' then
    update public.knowledge_source_revisions
    set status = 'processing', error = null
    where id = candidate.revision_id and institution_id = candidate.institution_id;
    update public.knowledge_sources
    set status = case
      when active_revision_id is null then 'processing'::public.processing_status
      else 'ready'::public.processing_status
    end,
    last_error = null,
    updated_at = now()
    where id = candidate.source_id and institution_id = candidate.institution_id;
  else
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = candidate.mapping_id and institution_id = candidate.institution_id;
  end if;

  return next candidate;
end;
$$;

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
  retry_delay integer;
begin
  select source_id, institution_id, revision_id, mapping_id, operation
  into target.source_id, target.institution_id, target.revision_id,
       target.mapping_id, target.operation
  from public.knowledge_jobs where id = job_id;
  if target.source_id is null then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  select * into locked_source
  from public.knowledge_sources
  where id = target.source_id and institution_id = target.institution_id
  for update;

  perform 1
  from public.knowledge_source_revisions
  where id = target.revision_id and institution_id = target.institution_id
  for update;

  if target.mapping_id is not null then
    perform 1
    from public.lightrag_document_mappings
    where id = target.mapping_id and institution_id = target.institution_id
    for update;
  end if;

  select * into target
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target.status <> 'processing'
    or target.lease_owner <> worker_id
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
    update public.knowledge_sources
    set status = case
      when active_revision_id is null then 'failed'::public.processing_status
      else 'ready'::public.processing_status
    end,
    last_error = failure,
    updated_at = now()
    where id = target.source_id and institution_id = target.institution_id;
  else
    update public.lightrag_document_mappings
    set state = 'deleting', last_error = failure, updated_at = now()
    where id = target.mapping_id and institution_id = target.institution_id;
  end if;
end;
$$;

create or replace function public.activate_lightrag_revision(
  job_id uuid,
  worker_id text,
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
  target_revision public.knowledge_source_revisions%rowtype;
  mapping_count integer;
  scope_count integer;
  old_mapping record;
begin
  select * into target_job from public.knowledge_jobs where id = job_id;
  if target_job.id is null or target_job.operation <> 'index_revision' then
    raise exception 'INDEX_JOB_NOT_FOUND';
  end if;

  select * into target_source
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;
  select * into target_revision
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
  for update;

  perform 1
  from public.lightrag_document_mappings mapping
  where mapping.id = any(expected_mapping_ids)
     or (
       mapping.institution_id = target_job.institution_id
       and mapping.source_id = target_job.source_id
       and mapping.revision_id <> target_job.revision_id
       and mapping.state = 'serving'
     )
  order by mapping.id
  for update;

  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target_job.status <> 'processing'
    or target_job.lease_owner <> worker_id
    or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  select count(*) into mapping_count
  from public.lightrag_document_mappings
  where id = any(expected_mapping_ids)
    and institution_id = target_job.institution_id
    and source_id = target_job.source_id
    and revision_id = target_job.revision_id
    and state = 'processed';
  if mapping_count <> cardinality(expected_mapping_ids) then
    raise exception 'LIGHTRAG_MAPPING_SET_INVALID';
  end if;

  select count(distinct scope.agent_id) into scope_count
  from public.agent_knowledge_scopes scope
  join public.agents agent
    on agent.id = scope.agent_id
   and agent.institution_id = scope.institution_id
  where scope.institution_id = target_job.institution_id
    and scope.source_id = target_job.source_id
    and agent.active_version_id is not null
    and agent.status = 'published';
  if scope_count <> mapping_count or exists (
    select 1
    from public.agent_knowledge_scopes scope
    join public.agents agent
      on agent.id = scope.agent_id
     and agent.institution_id = scope.institution_id
    where scope.institution_id = target_job.institution_id
      and scope.source_id = target_job.source_id
      and agent.active_version_id is not null
      and agent.status = 'published'
      and not exists (
        select 1
        from public.lightrag_document_mappings mapping
        where mapping.id = any(expected_mapping_ids)
          and mapping.agent_id = scope.agent_id
      )
  ) then
    raise exception 'LIGHTRAG_SCOPE_SET_CHANGED';
  end if;

  for old_mapping in
    select old.id, old.institution_id, old.source_id, old.revision_id
    from public.lightrag_document_mappings old
    join public.lightrag_document_mappings fresh
      on fresh.id = any(expected_mapping_ids)
     and fresh.agent_id = old.agent_id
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
end;
$$;

create or replace function public.request_lightrag_source_deactivation(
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
  target_source public.knowledge_sources%rowtype;
  mapping record;
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = actor_id
      and member.institution_id = target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  select * into target_source
  from public.knowledge_sources source
  where source.id = source_id
    and source.institution_id = target_institution_id
    and source.is_active
  for update;
  if target_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;

  update public.knowledge_sources
  set serving_state = 'pending_deactivation', updated_at = now()
  where id = target_source.id and institution_id = target_institution_id;

  perform 1
  from public.knowledge_source_revisions
  where institution_id = target_institution_id
    and knowledge_source_revisions.source_id = target_source.id
  order by id
  for update;

  for mapping in
    select id, revision_id
    from public.lightrag_document_mappings
    where institution_id = target_institution_id
      and lightrag_document_mappings.source_id = target_source.id
      and state in ('processed', 'serving', 'deleting')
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
      target_institution_id, target_source.id, mapping.revision_id,
      'delete_document', mapping.id,
      md5('delete-document:v1:' || mapping.id::text)::uuid, null
    ) on conflict (idempotency_key) do nothing;
  end loop;

  if not exists (
    select 1
    from public.lightrag_document_mappings
    where institution_id = target_institution_id
      and lightrag_document_mappings.source_id = target_source.id
      and state <> 'deleted'
  ) then
    update public.knowledge_source_revisions
    set serving_state = 'deactivated'
    where institution_id = target_institution_id
      and knowledge_source_revisions.source_id = target_source.id;
    update public.knowledge_sources
    set is_active = false,
        active_revision_id = null,
        status = 'ready',
        serving_state = 'deactivated',
        updated_at = now()
    where id = target_source.id and institution_id = target_institution_id;
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id, actor_id, 'knowledge.deactivation_requested',
    'knowledge_source', target_source.id::text, 'success', '{}'::jsonb
  );
end;
$$;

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
  select * into target_mapping
  from public.lightrag_document_mappings
  where id = mapping_id and institution_id = target_job.institution_id
  for update;
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target_job.status <> 'processing'
    or target_job.operation <> 'delete_document'
    or target_job.lease_owner <> worker_id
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

revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.activate_lightrag_revision(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.request_lightrag_source_deactivation(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.complete_lightrag_document_delete(uuid, text, uuid) from public, anon, authenticated;

grant execute on function public.claim_knowledge_job(text, integer) to service_role;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;
grant execute on function public.activate_lightrag_revision(uuid, text, uuid[]) to service_role;
grant execute on function public.request_lightrag_source_deactivation(uuid, uuid, uuid) to service_role;
grant execute on function public.complete_lightrag_document_delete(uuid, text, uuid) to service_role;
