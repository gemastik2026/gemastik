-- The resource-mapping cleanup removed this function together with legacy
-- agent-scope tables. Knowledge ingestion still uses it to atomically expose
-- a processed LightRAG revision, so restore it without the retired scope
-- checks.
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
  mapping_count integer;
  old_mapping record;
begin
  select * into target_job from public.knowledge_jobs where id = job_id for update;
  if target_job.id is null or target_job.operation <> 'index_revision' then
    raise exception 'INDEX_JOB_NOT_FOUND';
  end if;
  if target_job.status <> 'processing'
    or target_job.lease_owner <> worker_id
    or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  perform 1
  from public.knowledge_sources
  where id = target_job.source_id and institution_id = target_job.institution_id
  for update;
  perform 1
  from public.knowledge_source_revisions
  where id = target_job.revision_id and institution_id = target_job.institution_id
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
    update public.lightrag_document_mappings set state = 'deleting', updated_at = now()
    where id = old_mapping.id;
    insert into public.knowledge_jobs (
      institution_id, source_id, revision_id, operation, mapping_id, idempotency_key, max_attempts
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
  set active_revision_id = target_job.revision_id, status = 'ready', serving_state = 'serving',
      last_error = null, updated_at = now()
  where id = target_job.source_id and institution_id = target_job.institution_id;
  update public.knowledge_jobs
  set status = 'completed', progress = 100, completed_at = now(),
      lease_owner = null, lease_expires_at = null
  where id = target_job.id;
end;
$$;

revoke all on function public.activate_lightrag_revision(uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.activate_lightrag_revision(uuid, text, uuid[]) to service_role;
