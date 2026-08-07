-- Publication jobs are owned by a Knowledge Space. The worker RPCs must not
-- restrict themselves to the legacy platform Space after the owner-scoped
-- cutover, otherwise institution jobs remain pending forever.
create or replace function public.claim_knowledge_publication_job(
  worker_id text,
  lease_seconds integer
) returns table(
  id uuid,
  source_id uuid,
  revision_id uuid,
  action public.knowledge_publication_action,
  status public.knowledge_publication_job_state,
  artifact_bucket text,
  artifact_storage_key text,
  artifact_media_type text,
  artifact_checksum text,
  expected_mapping_ids uuid[],
  attempt integer,
  max_attempts integer,
  lease_owner text,
  remote_mutation_started_at timestamptz
)
language plpgsql security definer set search_path = ''
as $function$
declare
  job public.knowledge_publication_jobs%rowtype;
  expected uuid[];
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  select publication_job.* into job
  from public.knowledge_publication_jobs as publication_job
  where publication_job.available_at <= now()
    and (
      publication_job.status = 'pending'
      or (
        publication_job.status = 'processing'
        and (
          publication_job.lease_expires_at is null
          or publication_job.lease_expires_at < now()
        )
      )
    )
  order by publication_job.available_at, publication_job.created_at, publication_job.id
  for update of publication_job skip locked
  limit 1;
  if job.id is null then
    return;
  end if;

  update public.knowledge_publication_jobs as publication_job
  set status = 'processing',
      attempt = job.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds)
  where publication_job.id = job.id
  returning publication_job.* into job;

  select coalesce(array_agg(mapping.id order by mapping.id), '{}'::uuid[])
  into expected
  from public.lightrag_document_mappings mapping
  where mapping.source_id = job.source_id
    and mapping.revision_id = job.revision_id
    and mapping.state = 'serving'
    and mapping.knowledge_space_id = job.knowledge_space_id;

  return query
  select
    job.id,
    job.source_id,
    job.revision_id,
    job.action,
    job.status,
    document.artifact_bucket,
    document.artifact_storage_key,
    document.artifact_media_type,
    document.artifact_checksum,
    expected,
    job.attempt,
    job.max_attempts,
    job.lease_owner,
    job.remote_mutation_started_at
  from public.knowledge_indexed_documents document
  where document.source_id = job.source_id
    and document.revision_id = job.revision_id
    and document.knowledge_space_id = job.knowledge_space_id;
end;
$function$;

create or replace function public.renew_knowledge_publication_lease(
  job_id uuid,
  worker_id text,
  lease_seconds integer
) returns boolean
language sql security definer set search_path = ''
as $function$
  update public.knowledge_publication_jobs
  set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id
    and lease_expires_at > now()
  returning true;
$function$;

create or replace function public.mark_knowledge_publication_remote_started(
  job_id uuid,
  worker_id text
) returns void
language plpgsql security definer set search_path = ''
as $function$
begin
  update public.knowledge_publication_jobs
  set remote_mutation_started_at = now()
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id;
  if not found then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
end;
$function$;

create or replace function public.complete_knowledge_publish(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[]
) returns void
language plpgsql security definer set search_path = ''
as $function$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
  for update;
  if v_job.id is null
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
     or v_job.action <> 'publish'
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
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
    raise exception 'KNOWLEDGE_PUBLICATION_REVISION_MISMATCH';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_REVISION_NOT_FOUND';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and mapping.source_id = v_job.source_id
    and mapping.revision_id = v_job.revision_id
    and mapping.knowledge_space_id = v_job.knowledge_space_id
    and mapping.state = 'processed';
  if v_mapping_count <> cardinality(coalesce(expected_mapping_ids, '{}'::uuid[])) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_SET_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'serving',
      serving_at = now(),
      last_error = null,
      updated_at = now()
  where id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_source_revisions
  set serving_state = 'serving'::public.knowledge_serving_state,
      activated_at = now(),
      status = 'ready',
      error = null
  where id = v_revision.id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_sources
  set active_revision_id = v_job.revision_id,
      serving_state = 'serving'::public.knowledge_serving_state,
      status = 'ready',
      publication_action = null,
      publication_failure_code = null,
      last_error = null,
      updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$function$;

create or replace function public.complete_knowledge_publish_rollback(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[],
  failure jsonb
) returns void
language plpgsql security definer set search_path = ''
as $function$
begin
  update public.knowledge_publication_jobs
  set status = 'pending',
      failure_code = coalesce(failure->>'code', 'ROLLBACK_REQUIRED'),
      failure_summary = left(failure->>'message', 500),
      lease_owner = null,
      lease_expires_at = null,
      available_at = now()
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id;
  if not found then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
end;
$function$;

create or replace function public.complete_knowledge_unpublish(
  job_id uuid,
  worker_id text,
  expected_mapping_ids uuid[]
) returns void
language plpgsql security definer set search_path = ''
as $function$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
  for update;
  if v_job.id is null
     or v_job.status <> 'processing'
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
    and mapping.knowledge_space_id = v_job.knowledge_space_id
    and mapping.state = 'deleted';
  if v_mapping_count <> cardinality(coalesce(expected_mapping_ids, '{}'::uuid[])) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_NOT_DELETED';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_REVISION_NOT_FOUND';
  end if;

  update public.knowledge_source_revisions
  set serving_state = 'not_serving'::public.knowledge_serving_state
  where id = v_revision.id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_sources
  set active_revision_id = null,
      serving_state = 'not_serving'::public.knowledge_serving_state,
      publication_action = null,
      publication_failure_code = null,
      updated_at = now()
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$function$;

create or replace function public.fail_knowledge_publication(
  job_id uuid,
  worker_id text,
  failure jsonb
) returns void
language plpgsql security definer set search_path = ''
as $function$
begin
  update public.knowledge_publication_jobs
  set status = case when attempt < max_attempts then 'pending' else 'failed' end,
      failure_code = coalesce(failure->>'code', 'KNOWLEDGE_PUBLICATION_FAILED'),
      failure_summary = left(failure->>'message', 500),
      completed_at = case when attempt < max_attempts then null else now() end,
      available_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id;
  if not found then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
end;
$function$;
