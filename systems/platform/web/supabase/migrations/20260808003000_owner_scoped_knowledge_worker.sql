-- The ingestion worker processes both platform and institution-owned Spaces.
-- The global knowledge-space cutover temporarily narrowed these RPCs to the
-- platform Space, which left workspace file uploads stuck in `uploaded`.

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
  if lease_seconds not between 30 and 300 then
    raise exception 'KNOWLEDGE_LEASE_INVALID';
  end if;

  select job.* into candidate
  from public.knowledge_jobs job
  join public.knowledge_sources source
    on source.id = job.source_id
   and source.knowledge_space_id = job.knowledge_space_id
  join public.knowledge_spaces space
    on space.id = job.knowledge_space_id
  left join public.institutions institution
    on institution.id = space.institution_id
  where job.available_at <= now()
    and job.status = 'pending'
    and job.attempt < coalesce(job.max_attempts, 3)
    and (
      space.owner_scope = 'platform'
      or (space.owner_scope = 'institution' and institution.status = 'active')
    )
    and (
      (
        job.operation in ('index_revision', 'parse_document')
        and source.is_active
        and source.serving_state <> 'pending_deactivation'
      )
      or (
        job.operation = 'delete_document'
        and source.serving_state in ('serving', 'pending_deactivation', 'deactivated')
      )
    )
  order by
    case when job.operation = 'delete_document' then 1 else 0 end,
    job.available_at,
    job.created_at,
    job.id
  for update of source skip locked
  limit 1;

  if candidate.id is null then
    return;
  end if;

  select * into locked_source
  from public.knowledge_sources
  where id = candidate.source_id
    and knowledge_space_id = candidate.knowledge_space_id
  for update;

  select * into candidate
  from public.knowledge_jobs
  where id = candidate.id
    and knowledge_space_id = candidate.knowledge_space_id
  for update;

  if candidate.status <> 'pending'
     or candidate.available_at > now()
     or candidate.attempt >= coalesce(candidate.max_attempts, 3)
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
    and knowledge_space_id = candidate.knowledge_space_id
  returning * into candidate;

  if candidate.operation = 'delete_document' then
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = candidate.mapping_id
      and knowledge_space_id = candidate.knowledge_space_id;
  else
    if candidate.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'processing', error = null
      where id = candidate.revision_id
        and source_id = candidate.source_id
        and knowledge_space_id = candidate.knowledge_space_id;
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
      where id = candidate.source_id
        and knowledge_space_id = candidate.knowledge_space_id;
    end if;
  end if;

  return next candidate;
end;
$$;

create or replace function public.renew_knowledge_job_lease(
  job_id uuid,
  worker_id text,
  lease_seconds integer
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  update public.knowledge_jobs
  set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id
    and lease_expires_at > now()
  returning true;
$$;

create or replace function public.update_knowledge_job_progress(
  p_job_id uuid,
  p_worker_id text,
  p_progress integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_progress not between 0 and 100 then
    raise exception 'KNOWLEDGE_PROGRESS_INVALID';
  end if;
  update public.knowledge_jobs
  set progress = p_progress
  where id = p_job_id
    and lease_owner = p_worker_id
    and lease_expires_at > now()
    and status = 'processing'
    and progress < p_progress;
  if not found then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;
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
  job public.knowledge_jobs%rowtype;
begin
  select * into job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if job.id is null then
    raise exception 'KNOWLEDGE_JOB_NOT_FOUND';
  end if;
  if job.status <> 'processing'
     or job.lease_owner <> worker_id
     or job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  if retryable and job.attempt < coalesce(job.max_attempts, 3) then
    update public.knowledge_jobs
    set status = 'pending',
        available_at = now() + interval '10 seconds',
        lease_owner = null,
        lease_expires_at = null,
        error = failure
    where id = job.id;
  else
    update public.knowledge_jobs
    set status = 'failed',
        completed_at = now(),
        lease_owner = null,
        lease_expires_at = null,
        error = failure
    where id = job.id;
    if job.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'failed', error = failure
      where id = job.revision_id
        and knowledge_space_id = job.knowledge_space_id;
    end if;
    update public.knowledge_sources
    set status = 'index_failed', last_error = failure, updated_at = now()
    where id = job.source_id
      and knowledge_space_id = job.knowledge_space_id;
  end if;
end;
$$;

create or replace function public.complete_knowledge_isolated_index(
  job_id uuid,
  worker_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.knowledge_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
begin
  select * into v_job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if v_job.id is null
     or v_job.operation <> 'index_revision'
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_source.id is null then
    raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND';
  end if;
  if v_source.indexed_revision_id is distinct from v_job.revision_id then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;
  if not exists (
    select 1
    from public.knowledge_indexed_documents document
    where document.source_id = v_job.source_id
      and document.revision_id = v_job.revision_id
      and document.knowledge_space_id = v_job.knowledge_space_id
  ) then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;

  update public.knowledge_source_revisions
  set status = 'ready', error = null
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_sources
  set status = 'ready', last_error = null, updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$$;

create or replace function public.complete_knowledge_job(
  job_id uuid,
  worker_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.knowledge_jobs%rowtype;
  chunks integer;
begin
  select * into job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if job.id is null
     or job.status <> 'processing'
     or job.lease_owner <> worker_id
     or job.lease_expires_at <= now()
  then
    raise exception 'invalid or expired lease';
  end if;
  select count(*) into chunks
  from public.knowledge_chunks
  where source_id = job.source_id
    and revision_id = job.revision_id
    and knowledge_space_id = job.knowledge_space_id;
  if chunks = 0 then
    raise exception 'revision has no chunks';
  end if;
  update public.knowledge_source_revisions
  set status = 'ready', chunk_count = chunks, activated_at = now(), error = null
  where id = job.revision_id
    and knowledge_space_id = job.knowledge_space_id;
  update public.knowledge_sources
  set status = 'ready',
      active_revision_id = job.revision_id,
      indexed_revision_id = job.revision_id,
      updated_at = now()
  where id = job.source_id
    and knowledge_space_id = job.knowledge_space_id;
  update public.knowledge_jobs
  set status = 'completed', progress = 100, completed_at = now(),
      lease_owner = null, lease_expires_at = null
  where id = job.id
    and knowledge_space_id = job.knowledge_space_id;
end;
$$;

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
    from public.knowledge_jobs job
    join public.knowledge_sources source
      on source.id = job.source_id
     and source.knowledge_space_id = job.knowledge_space_id
    join public.knowledge_source_revisions revision
      on revision.id = job.revision_id
     and revision.knowledge_space_id = job.knowledge_space_id
    where job.id = job_id
      and job.status = 'processing'
      and job.lease_owner = worker_id
      and job.lease_expires_at > now()
      and source.is_active
      and source.latest_revision_id = job.revision_id
      and revision.superseded_at is null
  );
$$;

revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
revoke all on function public.complete_knowledge_isolated_index(uuid, text) from public, anon, authenticated;
revoke all on function public.complete_knowledge_job(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.is_knowledge_job_latest(uuid, text) from public, anon, authenticated;
revoke all on function public.renew_knowledge_job_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.update_knowledge_job_progress(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.claim_knowledge_job(text, integer) to service_role;
grant execute on function public.complete_knowledge_isolated_index(uuid, text) to service_role;
grant execute on function public.complete_knowledge_job(uuid, text) to service_role;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;
grant execute on function public.is_knowledge_job_latest(uuid, text) to service_role;
grant execute on function public.renew_knowledge_job_lease(uuid, text, integer) to service_role;
grant execute on function public.update_knowledge_job_progress(uuid, text, integer) to service_role;

-- Reparse creates a new review draft. It must not bind the draft or its parse
-- job to the currently published revision: revision_id is unique on drafts
-- and remains null until the reviewer approves the parsed Markdown.
create or replace function public.reparse_knowledge_source(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_checksum text
) returns table(draft_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_draft uuid;
  new_job uuid;
begin
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if p_checksum is null or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_SOURCE_PAYLOAD_INVALID';
  end if;
  new_draft := gen_random_uuid();
  insert into public.knowledge_parse_drafts(
    id, source_id, revision_id, original_checksum, knowledge_space_id
  ) values (new_draft, p_source_id, null, p_checksum, space_row.id);
  insert into public.knowledge_jobs(
    source_id, revision_id, draft_id, operation, max_attempts, knowledge_space_id
  ) values (p_source_id, null, new_draft, 'parse_document', 3, space_row.id)
  returning id into new_job;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.reparse_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    p_source_id::text, 'success', jsonb_build_object('job_id', new_job)
  );
  return query select new_draft, new_job;
end;
$body$;

revoke all on function public.reparse_knowledge_source(uuid, text, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.reparse_knowledge_source(uuid, text, uuid, text, uuid, text) to service_role;
