-- Keep the revision serving state in lockstep with the global serving
-- mapping. Citation projection intentionally rejects a mapping whose
-- revision is still marked not_serving.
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
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
    and knowledge_space_id = 'global'
  for update;
  if v_job.id is null or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
     or v_job.action <> 'publish'
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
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
    raise exception 'KNOWLEDGE_PUBLICATION_REVISION_MISMATCH';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = 'global'
  for update;
  if v_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_REVISION_NOT_FOUND';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and mapping.source_id = v_job.source_id
    and mapping.revision_id = v_job.revision_id
    and mapping.knowledge_space_id = 'global'
    and mapping.state = 'processed';
  if v_mapping_count <> cardinality(coalesce(expected_mapping_ids, '{}'::uuid[])) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_SET_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'serving', serving_at = now(), last_error = null, updated_at = now()
  where id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and knowledge_space_id = 'global';

  update public.knowledge_source_revisions
  set serving_state = 'serving'::public.knowledge_serving_state,
      activated_at = now(),
      status = 'ready',
      error = null
  where id = v_revision.id
    and source_id = v_job.source_id
    and knowledge_space_id = 'global';

  update public.knowledge_sources
  set active_revision_id = v_job.revision_id,
      serving_state = 'serving'::public.knowledge_serving_state,
      status = 'ready',
      publication_action = null,
      publication_failure_code = null,
      last_error = null,
      updated_at = now()
  where id = v_source.id
    and knowledge_space_id = 'global';

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where id = v_job.id
    and knowledge_space_id = 'global';
end;
$$;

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
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
    and knowledge_space_id = 'global'
  for update;
  if v_job.id is null or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
     or v_job.action <> 'unpublish'
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and mapping.source_id = v_job.source_id
    and mapping.revision_id = v_job.revision_id
    and mapping.knowledge_space_id = 'global'
    and mapping.state = 'deleted';
  if v_mapping_count <> cardinality(coalesce(expected_mapping_ids, '{}'::uuid[])) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_NOT_DELETED';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = 'global'
  for update;
  if v_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_REVISION_NOT_FOUND';
  end if;

  update public.knowledge_source_revisions
  set serving_state = 'not_serving'::public.knowledge_serving_state
  where id = v_revision.id
    and source_id = v_job.source_id
    and knowledge_space_id = 'global';

  update public.knowledge_sources
  set active_revision_id = null,
      serving_state = 'not_serving'::public.knowledge_serving_state,
      publication_action = null,
      publication_failure_code = null,
      updated_at = now()
  where id = v_job.source_id
    and knowledge_space_id = 'global';

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where id = v_job.id
    and knowledge_space_id = 'global';
end;
$$;

revoke all on function public.complete_knowledge_publish(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function public.complete_knowledge_unpublish(uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.complete_knowledge_publish(uuid, text, uuid[]) to service_role;
grant execute on function public.complete_knowledge_unpublish(uuid, text, uuid[]) to service_role;
