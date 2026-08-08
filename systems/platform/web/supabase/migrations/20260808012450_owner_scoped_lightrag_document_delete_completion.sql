-- Complete document deletion for any owner-scoped Knowledge Space. The
-- legacy function only matched the singleton platform Space, which left
-- institution-owned cleanup jobs stuck in processing after LightRAG had
-- already confirmed the document was deleted.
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
begin
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target_job.id is null
     or target_job.mapping_id is distinct from mapping_id
  then
    raise exception 'DELETE_JOB_NOT_FOUND';
  end if;

  select * into target_mapping
  from public.lightrag_document_mappings
  where id = mapping_id
    and knowledge_space_id = target_job.knowledge_space_id
  for update;

  if target_mapping.id is null then
    raise exception 'DELETE_MAPPING_NOT_FOUND';
  end if;

  if target_job.status <> 'processing'
     or target_job.operation <> 'delete_document'
     or target_job.lease_owner <> worker_id
     or target_job.lease_expires_at is null
     or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'deleted',
      deleted_at = now(),
      last_error = null,
      updated_at = now()
  where id = target_mapping.id
    and knowledge_space_id = target_job.knowledge_space_id;

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      error = null
  where id = target_job.id
    and knowledge_space_id = target_job.knowledge_space_id;
end;
$$;

revoke all on function public.complete_lightrag_document_delete(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.complete_lightrag_document_delete(uuid, text, uuid)
  to service_role;
