create or replace function public.complete_knowledge_job(job_id uuid, worker_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
  target_source_id uuid;
  target_institution_id uuid;
  count_chunks integer;
  job_revision_number integer;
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

revoke all on function public.complete_knowledge_job(uuid, text) from public, anon, authenticated;
grant execute on function public.complete_knowledge_job(uuid, text) to service_role;
