CREATE OR REPLACE FUNCTION public.complete_attachment_job(job_id uuid, worker_id text) RETURNS boolean
LANGUAGE plpgsql
SET search_path TO ''
AS $$
declare
  completed_attachment_id uuid;
begin
  update public.agent_attachment_jobs as jobs
  set
    status = 'completed',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = null
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
    and jobs.lease_expires_at is not null
    and jobs.lease_expires_at > statement_timestamp()
  returning jobs.attachment_id into completed_attachment_id;

  if completed_attachment_id is null then
    return false;
  end if;

  update public.agent_attachment_artifacts as artifacts
  set
    processing_state = 'ready',
    safe_failure_code = null
  where artifacts.attachment_id = completed_attachment_id
    and artifacts.parser_version is not null
    and artifacts.encrypted_artifact_ref is not null
    and artifacts.artifact_iv is not null
    and artifacts.artifact_authentication_tag is not null;

  return true;
end;
$$;

DROP FUNCTION IF EXISTS public.complete_knowledge_parse(uuid, uuid, text, text, text, text, jsonb, jsonb, jsonb);

CREATE OR REPLACE FUNCTION public.complete_knowledge_parse(
    p_job_id uuid,
    p_draft_id uuid,
    p_parser_version text,
    p_pipeline_version text,
    p_parser_markdown_path text,
    p_derivative_path text,
    p_parse_metadata jsonb,
    p_parse_statistics jsonb,
    p_warnings jsonb,
    p_worker_id text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
declare
  job_row public.knowledge_jobs%rowtype;
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into job_row
  from public.knowledge_jobs
  where id = p_job_id
  for update;
  if job_row.id is null
     or job_row.status <> 'processing'
     or job_row.lease_owner is distinct from p_worker_id
     or job_row.lease_expires_at is null
     or job_row.lease_expires_at <= statement_timestamp()
     or job_row.operation <> 'parse_document'
     or job_row.draft_id is distinct from p_draft_id
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id and knowledge_space_id = job_row.knowledge_space_id
  for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  if draft_row.review_status <> 'parsing' then
    raise exception 'DRAFT_NOT_PARSING';
  end if;
  select * into space_row
  from public.knowledge_spaces
  where id = draft_row.knowledge_space_id;
  if space_row.id is null then raise exception 'KNOWLEDGE_SPACE_NOT_FOUND'; end if;
  perform private.assert_owner_storage_path(p_parser_markdown_path, space_row.id, draft_row.source_id);
  if p_derivative_path is not null and p_derivative_path <> '' then
    perform private.assert_owner_storage_path(p_derivative_path, space_row.id, draft_row.source_id);
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'awaiting_review', parser_version = p_parser_version,
      pipeline_version = p_pipeline_version, parser_markdown_path = p_parser_markdown_path,
      derivative_path = nullif(p_derivative_path, ''),
      parse_metadata = coalesce(p_parse_metadata, '{}'::jsonb),
      parse_statistics = coalesce(p_parse_statistics, '{}'::jsonb),
      warnings = coalesce(p_warnings, '[]'::jsonb), updated_at = now()
  where id = p_draft_id and review_status = 'parsing';
  if not found then raise exception 'DRAFT_NOT_PARSING'; end if;

  update public.knowledge_jobs
  set status = 'ready', progress = 100, completed_at = coalesce(completed_at, now()),
      lease_owner = null, lease_expires_at = null
  where id = p_job_id and draft_id = p_draft_id
    and knowledge_space_id = draft_row.knowledge_space_id;
  if not found then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  update public.knowledge_sources
  set status = 'awaiting_review', updated_at = now()
  where id = draft_row.source_id and knowledge_space_id = draft_row.knowledge_space_id;
end;
$$;
