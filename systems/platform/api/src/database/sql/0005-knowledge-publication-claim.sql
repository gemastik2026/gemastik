-- The publication claim must always return the claimed job row. The previous
-- definition joined knowledge_indexed_documents with an inner join, so a job
-- for a source without an indexed document (for example a text source indexed
-- before the document table was populated) was moved to processing and then
-- disappeared from the worker's result set. Unpublish jobs do not need the
-- artifact metadata at all, while publish jobs still fail safely when it is
-- absent.
create or replace function public.claim_knowledge_publication_job(
  worker_id text,
  lease_seconds integer
)
returns table(
  id uuid,
  source_id uuid,
  revision_id uuid,
  action knowledge_publication_action,
  status knowledge_publication_job_state,
  artifact_bucket text,
  artifact_storage_key text,
  artifact_media_type text,
  artifact_checksum text,
  expected_mapping_ids uuid[],
  attempt integer,
  max_attempts integer,
  lease_owner text,
  remote_mutation_started_at timestamp with time zone
)
language plpgsql
security definer
set search_path to ''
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
    (
      select document.artifact_bucket
      from public.knowledge_indexed_documents document
      where document.source_id = job.source_id
        and document.revision_id = job.revision_id
        and document.knowledge_space_id = job.knowledge_space_id
      limit 1
    ),
    (
      select document.artifact_storage_key
      from public.knowledge_indexed_documents document
      where document.source_id = job.source_id
        and document.revision_id = job.revision_id
        and document.knowledge_space_id = job.knowledge_space_id
      limit 1
    ),
    (
      select document.artifact_media_type
      from public.knowledge_indexed_documents document
      where document.source_id = job.source_id
        and document.revision_id = job.revision_id
        and document.knowledge_space_id = job.knowledge_space_id
      limit 1
    ),
    (
      select document.artifact_checksum
      from public.knowledge_indexed_documents document
      where document.source_id = job.source_id
        and document.revision_id = job.revision_id
        and document.knowledge_space_id = job.knowledge_space_id
      limit 1
    ),
    expected,
    job.attempt,
    job.max_attempts,
    job.lease_owner,
    job.remote_mutation_started_at;
end;
$function$;
