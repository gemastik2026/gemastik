create or replace function public.claim_knowledge_job(worker_id text, lease_seconds integer default 60)
returns setof public.knowledge_jobs
language sql
security definer
set search_path = ''
as $$
  with claimed as (
  update public.knowledge_jobs j
  set status = 'processing',
      attempt = j.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      started_at = coalesce(j.started_at, now()),
      error = null
  where j.id = (
    select candidate.id
    from public.knowledge_jobs candidate
    join public.institutions i on i.id = candidate.institution_id
    where candidate.attempt < 3
      and candidate.available_at <= now()
      and i.status = 'active'
      and (
        candidate.status = 'pending'
        or (candidate.status = 'processing' and candidate.lease_expires_at < now())
      )
    order by candidate.created_at
    for update of candidate skip locked
    limit 1
  )
  returning j.*
  ), marked_revision as (
    update public.knowledge_source_revisions r
      set status = 'processing', error = null
      from claimed c
      where r.id = c.revision_id and r.institution_id = c.institution_id
      returning r.id
  ), marked_source as (
    update public.knowledge_sources s
      set status = case when s.active_revision_id is null then 'processing'::public.processing_status else 'ready'::public.processing_status end,
          last_error = null,
          updated_at = now()
      from claimed c
      where s.id = c.source_id and s.institution_id = c.institution_id
      returning s.id
  )
  select * from claimed;
$$;

create or replace function public.complete_knowledge_job(job_id uuid, worker_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
  count_chunks integer;
  job_revision_number integer;
begin
  select * into job from public.knowledge_jobs where id = job_id for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id
    or job.lease_expires_at <= now() then raise exception 'invalid or expired lease'; end if;

  select * into locked_source from public.knowledge_sources
    where id = job.source_id and institution_id = job.institution_id for update;
  if locked_source.id is null then raise exception 'knowledge source unavailable'; end if;
  select revision_number into job_revision_number from public.knowledge_source_revisions
    where id = job.revision_id and source_id = job.source_id and institution_id = job.institution_id;
  if job_revision_number is null then raise exception 'knowledge revision unavailable'; end if;
  select count(*) into count_chunks from public.knowledge_chunks
    where institution_id = job.institution_id and source_id = job.source_id and revision_id = job.revision_id;
  if count_chunks = 0 then raise exception 'revision has no chunks'; end if;

  update public.knowledge_source_revisions
    set status = 'ready', chunk_count = count_chunks, activated_at = now(), error = null
    where id = job.revision_id and source_id = job.source_id and institution_id = job.institution_id;

  if not exists (
    select 1 from public.knowledge_source_revisions r
    where r.source_id = job.source_id and r.institution_id = job.institution_id
      and r.revision_number > job_revision_number
  ) then
    update public.knowledge_sources
      set status = 'ready', active_revision_id = job.revision_id, last_error = null, updated_at = now()
      where id = job.source_id and institution_id = job.institution_id;
  else
    update public.knowledge_sources
      set status = case when locked_source.active_revision_id is null then 'pending'::public.processing_status else 'ready'::public.processing_status end,
          last_error = null,
          updated_at = now()
      where id = job.source_id and institution_id = job.institution_id;
  end if;

  update public.knowledge_jobs
    set status = 'completed', progress = 100, completed_at = now(), lease_owner = null, lease_expires_at = null
    where id = job.id;
end;
$$;

revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
revoke all on function public.complete_knowledge_job(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_knowledge_job(text, integer) to service_role;
grant execute on function public.complete_knowledge_job(uuid, text) to service_role;
