-- A PDF link can legitimately produce a one-character title (for example,
-- the regulatory page exposes an item titled "7"). knowledge_sources requires
-- at least two non-whitespace characters, so normalize short scraped titles
-- before promoting the indexed revision.
create or replace function public.complete_web_scrape_result_index(
  result_id uuid,
  worker_id text,
  p_workspace_key text,
  p_document_key text,
  p_content_checksum text,
  p_pipeline_hash text
) returns void
language plpgsql security definer set search_path = ''
as $body$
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
    and artifact.format = 'markdown'
  order by artifact.created_at, artifact.id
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
$body$;
