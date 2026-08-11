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
  stale_job record;
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'KNOWLEDGE_LEASE_INVALID';
  end if;

  -- A deactivation can make an in-flight indexing job permanently ineligible.
  -- Retire that orphaned lease so it cannot keep the worker health check stale.
  for stale_job in
    select job.id, job.revision_id, job.knowledge_space_id
    from public.knowledge_jobs job
    join public.knowledge_sources source
      on source.id = job.source_id
     and source.knowledge_space_id = job.knowledge_space_id
    join public.knowledge_spaces space
      on space.id = job.knowledge_space_id
    left join public.institutions institution
      on institution.id = space.institution_id
    where job.status = 'processing'
      and (job.lease_expires_at is null or job.lease_expires_at <= now())
      and job.operation in ('index_revision', 'parse_document')
      and (source.is_active = false or source.serving_state = 'pending_deactivation')
      and (
        space.owner_scope = 'platform'
        or (space.owner_scope = 'institution' and institution.status = 'active')
      )
    order by job.available_at, job.created_at, job.id
    for update of job, source skip locked
  loop
    update public.knowledge_jobs
    set status = 'superseded',
        superseded_at = coalesce(superseded_at, now()),
        completed_at = coalesce(completed_at, now()),
        lease_owner = null,
        lease_expires_at = null,
        error = jsonb_build_object('code', 'JOB_SUPERSEDED')
    where id = stale_job.id
      and status = 'processing';

    if stale_job.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'superseded'::public.processing_status,
          superseded_at = coalesce(superseded_at, now())
      where id = stale_job.revision_id
        and knowledge_space_id = stale_job.knowledge_space_id
        and status = 'processing';
    end if;
  end loop;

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
    and (
      job.status = 'pending'
      or (
        job.status = 'processing'
        and (job.lease_expires_at is null or job.lease_expires_at <= now())
      )
    )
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

  if candidate.status not in ('pending', 'processing')
     or candidate.available_at > now()
     or candidate.attempt >= coalesce(candidate.max_attempts, 3)
     or (
       candidate.status = 'processing'
       and candidate.lease_expires_at is not null
       and candidate.lease_expires_at > now()
     )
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
