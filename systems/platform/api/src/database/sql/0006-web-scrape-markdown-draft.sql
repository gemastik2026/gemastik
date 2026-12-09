-- Reviewers can edit the Markdown that will be indexed for a scrape result.
-- The edited document is stored as a dedicated artifact so the original
-- scrape Markdown stays available through the existing download endpoint.
-- The result's normalized checksum becomes the version checksum used to
-- detect concurrent edits and to verify the artifact during indexing.

alter table public.web_scrape_result_artifacts
  drop constraint if exists web_scrape_result_artifacts_format_check;
alter table public.web_scrape_result_artifacts
  add constraint web_scrape_result_artifacts_format_check
  check (
    format = any (
      array['markdown'::text, 'draft'::text, 'html'::text, 'raw_html'::text, 'screenshot'::text]
    )
  );

create or replace function public.save_web_scrape_markdown_draft(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_job_id uuid,
  p_result_id uuid,
  p_storage_key text,
  p_checksum text,
  p_byte_size bigint,
  p_expected_checksum text
) returns text
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  space_row public.knowledge_spaces%rowtype;
  job_row public.web_scrape_jobs%rowtype;
  result_row public.web_scrape_item_revisions%rowtype;
begin
  if p_checksum is null or p_checksum !~ '^[a-f0-9]{64}$'
     or p_expected_checksum is null or p_expected_checksum !~ '^[a-f0-9]{64}$'
     or p_storage_key is null or btrim(p_storage_key) = ''
     or p_byte_size is null or p_byte_size < 0
  then
    raise exception 'WEB_SCRAPE_MARKDOWN_DRAFT_INVALID';
  end if;

  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );

  select job.* into job_row
  from public.web_scrape_jobs job
  where job.id = p_job_id
    and job.knowledge_space_id = space_row.id
    and job.deleted_at is null
  for update;
  if job_row.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if job_row.state <> 'needs_review' then
    raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
  end if;

  select revision.* into result_row
  from public.web_scrape_item_revisions revision
  where revision.id = p_result_id
    and revision.job_id = p_job_id
    and revision.knowledge_space_id = space_row.id
    and revision.result_kind = 'content'
  for update;
  if result_row.id is null then raise exception 'WEB_SCRAPE_RESULT_NOT_FOUND'; end if;
  if result_row.state <> 'needs_review' then
    raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
  end if;
  if result_row.normalized_checksum is distinct from p_expected_checksum then
    raise exception 'WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT';
  end if;

  insert into public.web_scrape_result_artifacts (
    result_id, knowledge_space_id, format, storage_key, media_type, checksum, byte_size
  ) values (
    result_row.id, result_row.knowledge_space_id, 'draft', p_storage_key,
    'text/markdown', p_checksum, p_byte_size
  )
  on conflict (result_id, format) do update
  set storage_key = excluded.storage_key,
      media_type = excluded.media_type,
      checksum = excluded.checksum,
      byte_size = excluded.byte_size;

  update public.web_scrape_item_revisions
  set normalized_checksum = p_checksum,
      updated_at = now()
  where id = result_row.id
    and knowledge_space_id = result_row.knowledge_space_id;

  return p_checksum;
end;
$$;

create or replace function public.claim_web_scrape_index_result(
  worker_id text,
  lease_seconds integer
) returns table(
  result_id uuid,
  job_id uuid,
  knowledge_space_id uuid,
  canonical_url text,
  normalized_checksum text,
  artifact_bucket text,
  artifact_storage_key text,
  artifact_media_type text,
  lease_owner text,
  lease_expires_at timestamp with time zone
)
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  result public.web_scrape_item_revisions%rowtype;
  artifact public.web_scrape_result_artifacts%rowtype;
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  select rev.* into result
  from public.web_scrape_item_revisions rev
  where rev.state = 'indexing'
  order by rev.created_at, rev.id
  for update skip locked
  limit 1;
  if result.id is null then return; end if;
  select * into artifact
  from public.web_scrape_result_artifacts a
  where a.result_id = result.id
    and a.knowledge_space_id = result.knowledge_space_id
    and a.format in ('draft', 'markdown')
  order by (a.format = 'draft') desc, a.created_at, a.id
  limit 1;
  update public.web_scrape_item_revisions
  set index_lease_owner = worker_id,
      index_lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = result.id;
  return query
    select result.id, result.job_id, result.knowledge_space_id, result.canonical_url,
           result.normalized_checksum, 'web-scrape-files', artifact.storage_key,
           artifact.media_type, worker_id, now() + make_interval(secs => lease_seconds);
end;
$$;

create or replace function public.complete_web_scrape_result_index(
  result_id uuid,
  worker_id text,
  p_workspace_key text,
  p_document_key text,
  p_content_checksum text,
  p_pipeline_hash text
) returns void
    language plpgsql security definer
    set search_path to ''
    as $_$
declare
  v_result public.web_scrape_item_revisions%rowtype;
  v_job public.web_scrape_jobs%rowtype;
  v_artifact public.web_scrape_result_artifacts%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_promoted_revision_id uuid;
  v_revision_number integer;
  v_title text;
begin
  if p_workspace_key is null or p_workspace_key !~ '^[a-f0-9]{64}$'
     or p_document_key is null or p_document_key !~ '^[a-f0-9]{64}$'
     or p_content_checksum is null or p_content_checksum !~ '^[a-f0-9]{64}$'
     or p_pipeline_hash is null or p_pipeline_hash !~ '^[a-f0-9]{64}$'
  then
    raise exception 'WEB_SCRAPE_INDEX_PAYLOAD_INVALID';
  end if;

  select revision.* into v_result
  from public.web_scrape_item_revisions revision
  where revision.id = result_id
    and revision.index_lease_owner = worker_id
    and revision.index_lease_expires_at > now()
  for update of revision;
  if v_result.id is null then raise exception 'WEB_SCRAPE_INDEX_LEASE_INVALID'; end if;
  if v_result.state <> 'indexing' then raise exception 'WEB_SCRAPE_INDEX_STATE_INVALID'; end if;
  if v_result.normalized_checksum <> p_content_checksum then
    raise exception 'WEB_SCRAPE_INDEX_CHECKSUM_INVALID';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_result.job_id
    and knowledge_space_id = v_result.knowledge_space_id
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;

  select artifact.* into v_artifact
  from public.web_scrape_result_artifacts artifact
  where artifact.result_id = v_result.id
    and artifact.knowledge_space_id = v_result.knowledge_space_id
    and artifact.format in ('draft', 'markdown')
  order by (artifact.format = 'draft') desc, artifact.created_at, artifact.id
  limit 1;
  if v_artifact.id is null then raise exception 'WEB_SCRAPE_INDEX_ARTIFACT_MISSING'; end if;
  if v_artifact.checksum <> p_content_checksum then
    raise exception 'WEB_SCRAPE_INDEX_CHECKSUM_INVALID';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    v_result.knowledge_space_id::text || ':' || v_result.canonical_url, 0
  ));

  select source.* into v_source
  from public.knowledge_sources source
  where source.knowledge_space_id = v_result.knowledge_space_id
    and source.kind = 'web'
    and source.source_url = v_result.canonical_url
    and source.is_active
  order by source.updated_at desc, source.id
  limit 1
  for update;

  v_title := left(
    coalesce(nullif(btrim(v_result.title), ''), v_result.canonical_url),
    200
  );
  if char_length(btrim(v_title)) < 2 then
    v_title := left(format('Dokumen %s', v_title), 200);
  end if;

  if v_source.id is null then
    insert into public.knowledge_sources (
      knowledge_space_id, kind, title, source_url, status,
      mime_type, byte_size, created_by
    ) values (
      v_result.knowledge_space_id, 'web', v_title, v_result.canonical_url, 'ready',
      v_artifact.media_type, v_artifact.byte_size, v_job.created_by
    )
    returning * into v_source;
  else
    update public.knowledge_sources
    set title = v_title,
        status = 'ready',
        mime_type = v_artifact.media_type,
        byte_size = v_artifact.byte_size,
        last_error = null,
        edit_version = edit_version + 1,
        updated_at = now()
    where id = v_source.id and knowledge_space_id = v_result.knowledge_space_id
    returning * into v_source;
  end if;

  select coalesce(max(revision.revision_number), 0) + 1
  into v_revision_number
  from public.knowledge_source_revisions revision
  where revision.source_id = v_source.id
    and revision.knowledge_space_id = v_result.knowledge_space_id;

  insert into public.knowledge_source_revisions (
    source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum,
    created_by, knowledge_space_id
  ) values (
    v_source.id, v_revision_number, 'ready', v_title,
    'web-scrape-files', v_artifact.storage_key, p_content_checksum,
    v_job.created_by, v_result.knowledge_space_id
  )
  returning id into v_promoted_revision_id;

  insert into public.knowledge_indexed_documents (
    source_id, revision_id, workspace_key, document_key,
    content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
    artifact_media_type, artifact_checksum, knowledge_space_id
  ) values (
    v_source.id, v_promoted_revision_id, p_workspace_key, p_document_key,
    p_content_checksum, p_pipeline_hash, 'web-scrape-files', v_artifact.storage_key,
    v_artifact.media_type, v_artifact.checksum, v_result.knowledge_space_id
  ) on conflict (workspace_key, document_key) do update
  set source_id = excluded.source_id,
      revision_id = excluded.revision_id,
      content_checksum = excluded.content_checksum,
      pipeline_hash = excluded.pipeline_hash,
      artifact_bucket = excluded.artifact_bucket,
      artifact_storage_key = excluded.artifact_storage_key,
      artifact_media_type = excluded.artifact_media_type,
      artifact_checksum = excluded.artifact_checksum,
      knowledge_space_id = excluded.knowledge_space_id;

  update public.knowledge_sources
  set indexed_revision_id = v_promoted_revision_id,
      latest_revision_id = v_promoted_revision_id,
      status = 'ready',
      updated_at = now()
  where id = v_source.id and knowledge_space_id = v_result.knowledge_space_id;

  update public.web_scrape_item_revisions
  set state = 'indexed',
      knowledge_source_id = v_source.id,
      promoted_revision_id = v_promoted_revision_id,
      pipeline_hash = p_pipeline_hash,
      index_lease_owner = null,
      index_lease_expires_at = null,
      updated_at = now()
  where id = v_result.id and knowledge_space_id = v_result.knowledge_space_id;

  perform private.recompute_web_scrape_job(v_job.id);
end;
$_$;

create or replace function public.request_web_scrape_review(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_job_id uuid,
  p_decisions jsonb,
  p_key uuid,
  p_checksum text
) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  space_row public.knowledge_spaces%rowtype;
  job_row public.web_scrape_jobs%rowtype;
  result_row public.web_scrape_item_revisions%rowtype;
  decision record;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );

  if p_decisions is null
     or jsonb_typeof(p_decisions) <> 'array'
     or jsonb_array_length(p_decisions) < 1
     or jsonb_array_length(p_decisions) > 100
  then
    raise exception 'WEB_SCRAPE_REVIEW_BATCH_INVALID';
  end if;

  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;

  select * into job_row
  from public.web_scrape_jobs
  where id = p_job_id and knowledge_space_id = space_row.id
  for update;
  if job_row.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if job_row.state <> 'needs_review' then raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID'; end if;

  for decision in
    select value ->> 'result_id' as result_id,
           value ->> 'next_state' as next_state,
           value ->> 'expected_checksum' as expected_checksum
    from jsonb_array_elements(p_decisions)
  loop
    if decision.next_state is null
       or decision.next_state not in ('indexing', 'rejected')
    then
      raise exception 'WEB_SCRAPE_REVIEW_DECISION_INVALID';
    end if;

    result_row := null;
    select revision.* into result_row
    from public.web_scrape_item_revisions revision
    where revision.id = (decision.result_id)::uuid
      and revision.knowledge_space_id = space_row.id
      and revision.job_id = p_job_id
    for update;
    if result_row.id is null then raise exception 'WEB_SCRAPE_REVIEW_SELECTION_INVALID'; end if;
    if result_row.state <> 'needs_review' then
      raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
    end if;
    if decision.next_state = 'indexing'
       and decision.expected_checksum is not null
       and result_row.normalized_checksum is distinct from decision.expected_checksum
    then
      raise exception 'WEB_SCRAPE_REVIEW_VERSION_CONFLICT';
    end if;

    update public.web_scrape_item_revisions
    set state = decision.next_state::public.web_scrape_result_state,
        reviewed_by = p_actor_id,
        reviewed_at = now(),
        updated_at = now()
    where id = result_row.id and knowledge_space_id = space_row.id;
  end loop;

  update public.web_scrape_jobs
  set reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
  where id = job_row.id and knowledge_space_id = space_row.id;

  perform private.recompute_web_scrape_job(job_row.id);
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_review_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success',
    jsonb_build_object('decision_count', jsonb_array_length(p_decisions))
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$$;

grant execute on function public.save_web_scrape_markdown_draft(
  uuid, text, uuid, text, uuid, uuid, text, text, bigint, text
) to service_role;
