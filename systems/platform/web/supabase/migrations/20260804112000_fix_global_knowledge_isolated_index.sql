-- The global cutover replaced the historical isolated-index completion RPC with
-- complete_knowledge_job, which requires knowledge_chunks. LightRAG owns the
-- chunks for this path, so an isolated index must validate its materialized
-- indexed-document row and complete without activating serving.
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
begin
  select * into v_job
  from public.knowledge_jobs
  where id = job_id
    and knowledge_space_id = 'global'
  for update;
  if v_job.id is null or v_job.operation <> 'index_revision'
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id
    and knowledge_space_id = 'global'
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
      and document.knowledge_space_id = 'global'
  ) then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;

  update public.knowledge_source_revisions
  set status = 'ready', error = null
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = 'global';

  update public.knowledge_sources
  set status = 'ready', last_error = null, updated_at = now()
  where id = v_source.id
    and knowledge_space_id = 'global';

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = v_job.id
    and knowledge_space_id = 'global';
end;
$$;

revoke all on function public.complete_knowledge_isolated_index(uuid, text) from public, anon, authenticated;
grant execute on function public.complete_knowledge_isolated_index(uuid, text) to service_role;
