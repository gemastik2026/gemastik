create or replace function public.claim_knowledge_job(worker_id text, lease_seconds integer default 60)
returns setof public.knowledge_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_source_id uuid;
  target_institution_id uuid;
  candidate_job_id uuid;
  locked_source public.knowledge_sources%rowtype;
  claimed_job public.knowledge_jobs%rowtype;
begin
  select s.id, s.institution_id, j.id into target_source_id, target_institution_id, candidate_job_id
    from public.knowledge_sources s
    join public.knowledge_jobs j on j.source_id = s.id and j.institution_id = s.institution_id
    join public.institutions i on i.id = j.institution_id
    where s.is_active
      and j.attempt < 3
      and j.available_at <= now()
      and i.status = 'active'
      and (j.status = 'pending' or (j.status = 'processing' and j.lease_expires_at < now()))
    order by j.created_at
    for update of s skip locked
    limit 1;
  if candidate_job_id is null then return; end if;

  select * into locked_source from public.knowledge_sources
    where id = target_source_id and institution_id = target_institution_id;
  select * into claimed_job from public.knowledge_jobs where id = candidate_job_id for update;
  if claimed_job.id is null or claimed_job.source_id <> locked_source.id
    or claimed_job.institution_id <> locked_source.institution_id
    or not locked_source.is_active
    or claimed_job.attempt >= 3 or claimed_job.available_at > now()
    or not (claimed_job.status = 'pending' or (claimed_job.status = 'processing' and claimed_job.lease_expires_at < now()))
    or not exists (select 1 from public.institutions i where i.id = claimed_job.institution_id and i.status = 'active')
  then return; end if;

  update public.knowledge_jobs
    set status = 'processing',
        attempt = claimed_job.attempt + 1,
        lease_owner = worker_id,
        lease_expires_at = now() + make_interval(secs => lease_seconds),
        started_at = coalesce(claimed_job.started_at, now()),
        error = null
    where id = claimed_job.id
    returning * into claimed_job;
  update public.knowledge_source_revisions
    set status = 'processing', error = null
    where id = claimed_job.revision_id and institution_id = claimed_job.institution_id;
  update public.knowledge_sources
    set status = case when active_revision_id is null then 'processing'::public.processing_status else 'ready'::public.processing_status end,
        last_error = null,
        updated_at = now()
    where id = locked_source.id and institution_id = locked_source.institution_id;
  return next claimed_job;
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
  target_source_id uuid;
  target_institution_id uuid;
  locked_source public.knowledge_sources%rowtype;
  job public.knowledge_jobs%rowtype;
begin
  select source_id, institution_id into target_source_id, target_institution_id
    from public.knowledge_jobs where id = job_id;
  if target_source_id is null then raise exception 'knowledge job unavailable'; end if;

  select * into locked_source from public.knowledge_sources
    where id = target_source_id and institution_id = target_institution_id for update;
  if locked_source.id is null then raise exception 'knowledge source unavailable'; end if;

  select * into job from public.knowledge_jobs where id = job_id for update;
  if job.id is null or job.source_id <> locked_source.id or job.institution_id <> locked_source.institution_id
    or job.status <> 'processing' or job.lease_owner <> worker_id or job.lease_expires_at <= now()
    then raise exception 'invalid or expired lease'; end if;

  if retryable and job.attempt < 3 then
    update public.knowledge_jobs set status = 'pending', progress = 0,
      available_at = now() + make_interval(secs => (2 ^ job.attempt)::integer * 10),
      lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
  else
    update public.knowledge_jobs set status = 'failed', completed_at = now(),
      lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
    update public.knowledge_source_revisions set status = 'failed', error = failure where id = job.revision_id;
    update public.knowledge_sources set
      status = case when active_revision_id is null then 'failed'::public.processing_status else 'ready'::public.processing_status end,
      last_error = failure, updated_at = now() where id = job.source_id;
  end if;
end;
$$;

revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.claim_knowledge_job(text, integer) to service_role;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;
