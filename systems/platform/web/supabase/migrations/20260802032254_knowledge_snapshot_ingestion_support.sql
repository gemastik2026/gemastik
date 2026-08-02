-- Knowledge snapshot ingestion support.
-- Every new ingestion path (file parse approval, text, URL, web promotion)
-- creates one immutable complete revision snapshot. Incomplete legacy entry
-- points stay callable only by service_role through Release A (Task 10
-- removes them after the observation window).

-- File parse drafts never carry an incomplete Knowledge revision: the source,
-- draft, and parse job are inserted with a null revision linkage, and the
-- first complete revision is created atomically by approval.
create or replace function public.create_knowledge_file_draft(
  p_institution_id uuid,
  p_batch_id uuid,
  p_created_by uuid,
  p_title text,
  p_mime_type text,
  p_byte_size bigint,
  p_content_checksum text,
  p_storage_path text,
  p_source_kind text default 'file'
)
returns table(
  source_id uuid,
  revision_id uuid,
  draft_id uuid,
  job_id uuid
)
language plpgsql
set search_path = ''
as $$
declare
  v_source_id uuid;
  v_draft_id uuid;
  v_job_id uuid;
begin
  if p_batch_id is not null then
    perform 1 from public.knowledge_upload_batches
    where id = p_batch_id and institution_id = p_institution_id
    for update;
  end if;

  insert into public.knowledge_sources (institution_id, title, kind, mime_type, byte_size, status, created_by, storage_path)
  values (p_institution_id, p_title, p_source_kind::public.source_kind, p_mime_type, p_byte_size, 'uploaded', p_created_by, p_storage_path)
  returning id into v_source_id;

  insert into public.knowledge_parse_drafts (institution_id, source_id, revision_id, batch_id, original_checksum)
  values (p_institution_id, v_source_id, null, p_batch_id, p_content_checksum)
  returning id into v_draft_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, v_source_id, null, v_draft_id, 'parse_document', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return query select v_source_id, null::uuid, v_draft_id, v_job_id;
end;
$$;

-- Reparse only while the source still has no approved/latest revision. It
-- creates a new draft and parse job without touching knowledge_source_revisions.
create or replace function public.reparse_knowledge_source(
  p_institution_id uuid,
  p_source_id uuid,
  p_content_checksum text
)
returns table(draft_id uuid, job_id uuid)
language plpgsql
set search_path = ''
as $$
declare
  v_source record;
  v_draft_id uuid;
  v_job_id uuid;
begin
  select * into v_source
  from public.knowledge_sources
  where id = p_source_id and institution_id = p_institution_id
  for update;
  if not found then
    raise exception 'SOURCE_NOT_FOUND';
  end if;
  if v_source.latest_revision_id is not null then
    raise exception 'SOURCE_ALREADY_APPROVED';
  end if;

  insert into public.knowledge_parse_drafts (institution_id, source_id, revision_id, original_checksum)
  values (p_institution_id, p_source_id, null, p_content_checksum)
  returning id into v_draft_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, p_source_id, null, v_draft_id, 'parse_document', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return query select v_draft_id, v_job_id;
end;
$$;

-- Retry a failed parse only while the source has no approved/latest revision.
create or replace function public.retry_knowledge_parse(
  p_institution_id uuid,
  p_source_id uuid
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_draft record;
  v_job_id uuid;
begin
  select d.* into v_draft
  from public.knowledge_parse_drafts d
  join public.knowledge_sources s on s.id = d.source_id and s.institution_id = d.institution_id
  where d.source_id = p_source_id and d.institution_id = p_institution_id
    and s.status = 'parse_failed'
    and s.latest_revision_id is null
  order by d.created_at desc
  limit 1
  for update of d;

  if not found then
    raise exception 'NO_FAILED_DRAFT';
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'parsing', error_code = null, error_message = null, updated_at = now()
  where id = v_draft.id;

  update public.knowledge_sources
  set status = 'parsing', updated_at = now()
  where id = p_source_id and institution_id = p_institution_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, p_source_id, null, v_draft.id, 'parse_document', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return v_job_id;
end;
$$;

-- Approval freezes the already-uploaded immutable snapshot as the draft's
-- edited/final state and creates the first complete revision and one index job
-- atomically. A pre-support draft that still carries a revision id is filled in
-- place; a new nullable-revision draft inserts the supplied revision with the
-- next number. Duplicate approval with the exact revision/payload returns the
-- prior job; a different revision or payload conflicts.
-- Note: the input revision is passed as p_revision_id because the output table
-- reuses the name revision_id (a plpgsql function cannot name an input and an
-- output parameter identically).
create or replace function public.approve_knowledge_parse_draft(
  actor_id uuid,
  target_institution_id uuid,
  p_source_id uuid,
  p_draft_id uuid,
  expected_version integer,
  p_revision_id uuid,
  p_title_snapshot text,
  p_content_storage_bucket text,
  p_content_storage_path text,
  p_content_checksum text
)
returns table (
  revision_id uuid,
  edit_version integer,
  job_id uuid,
  status text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  locked_draft public.knowledge_parse_drafts%rowtype;
  next_revision_number integer;
  approval_key uuid := md5('file-approval:v1:' || p_draft_id::text || ':' || p_revision_id::text)::uuid;
  target_job_id uuid;
  existing_job_id uuid;
begin
  perform private.assert_knowledge_admin(actor_id, target_institution_id);

  select * into locked_source
  from public.knowledge_sources s
  where s.id = p_source_id
    and s.institution_id = target_institution_id
    and s.is_active = true
  for update;
  if locked_source.id is null then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;

  select * into locked_draft
  from public.knowledge_parse_drafts d
  where d.id = p_draft_id
    and d.institution_id = target_institution_id
    and d.source_id = p_source_id
  for update;
  if locked_draft.id is null then
    raise exception 'DRAFT_NOT_FOUND';
  end if;

  if char_length(btrim(p_title_snapshot)) not between 2 and 200
     or p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$'
     or p_content_storage_path <> concat(
       target_institution_id::text, '/',
       p_source_id::text, '/revisions/',
       p_revision_id::text, '/',
       p_content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;

  if locked_draft.review_status = 'approved' then
    if locked_draft.revision_id is distinct from p_revision_id
       or locked_draft.final_markdown_checksum is distinct from p_content_checksum
       or locked_draft.final_markdown_path is distinct from p_content_storage_path
    then
      raise exception 'DRAFT_APPROVAL_CONFLICT';
    end if;
    select j.id into existing_job_id
    from public.knowledge_jobs j
    where j.draft_id = p_draft_id and j.operation = 'index_revision'
    order by j.created_at
    limit 1;
    if existing_job_id is null then
      raise exception 'DRAFT_APPROVAL_CONFLICT';
    end if;
    return query select p_revision_id, locked_source.edit_version, existing_job_id, 'indexing';
    return;
  end if;

  if locked_draft.review_status <> 'awaiting_review' then
    raise exception 'DRAFT_NOT_REVIEWABLE';
  end if;
  if locked_draft.version <> expected_version then
    raise exception 'DRAFT_VERSION_CONFLICT';
  end if;

  if locked_draft.revision_id is not null then
    if locked_draft.revision_id is distinct from p_revision_id then
      raise exception 'REVISION_ID_CONFLICT';
    end if;
    update public.knowledge_source_revisions r
    set title_snapshot = btrim(p_title_snapshot),
        content_storage_bucket = p_content_storage_bucket,
        content_storage_path = p_content_storage_path,
        content_checksum = p_content_checksum,
        status = 'indexing',
        error = null,
        created_by = coalesce(r.created_by, actor_id)
    where r.id = p_revision_id
      and r.institution_id = target_institution_id
      and r.source_id = p_source_id;
    if not found then
      raise exception 'REVISION_NOT_FOUND';
    end if;
  else
    select coalesce(max(r.revision_number), 0) + 1 into next_revision_number
    from public.knowledge_source_revisions r
    where r.institution_id = target_institution_id
      and r.source_id = p_source_id;

    insert into public.knowledge_source_revisions (
      id, institution_id, source_id, revision_number, status, title_snapshot,
      content_storage_bucket, content_storage_path, content_checksum, created_by
    ) values (
      p_revision_id, target_institution_id, p_source_id, next_revision_number, 'indexing',
      btrim(p_title_snapshot), p_content_storage_bucket, p_content_storage_path,
      p_content_checksum, actor_id
    );
  end if;

  -- Supersede any prior eligible index job for this source (a no-op for a
  -- fresh file approval) so the new revision is the only pending work.
  update public.knowledge_jobs j
  set status = 'superseded',
      superseded_at = coalesce(j.superseded_at, now()),
      lease_owner = null,
      lease_expires_at = null,
      completed_at = coalesce(j.completed_at, now())
  where j.institution_id = target_institution_id
    and j.source_id = p_source_id
    and j.operation = 'index_revision'
    and j.status in ('pending', 'processing')
    and j.revision_id is distinct from p_revision_id;

  update public.knowledge_parse_drafts
  set review_status = 'approved',
      approved_by = actor_id,
      approved_at = now(),
      revision_id = p_revision_id,
      edited_markdown_path = p_content_storage_path,
      final_markdown_path = p_content_storage_path,
      final_markdown_checksum = p_content_checksum,
      version = locked_draft.version + 1,
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = locked_draft.id;

  update public.knowledge_sources s
  set latest_revision_id = p_revision_id,
      title = btrim(p_title_snapshot),
      edit_version = s.edit_version + 1,
      status = 'indexing',
      last_error = null,
      updated_at = now()
  where s.id = p_source_id
    and s.institution_id = target_institution_id;

  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, draft_id, operation, status, progress,
    max_attempts, idempotency_key
  ) values (
    target_institution_id, p_source_id, p_revision_id, p_draft_id, 'index_revision',
    'pending', 0, 3, approval_key
  )
  on conflict (idempotency_key) do nothing;

  select j.id into target_job_id
  from public.knowledge_jobs j
  where j.idempotency_key = approval_key
  order by j.created_at
  limit 1;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id, actor_id, 'knowledge.source.approved',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object(
      'revision_id', p_revision_id,
      'revision_number', coalesce(next_revision_number, 0),
      'job_id', target_job_id,
      'content_checksum', p_content_checksum
    )
  );

  return query select p_revision_id, locked_source.edit_version + 1, target_job_id, 'indexing';
end;
$$;

-- Snapshot-complete text ingestion: inserts the source, its complete first
-- revision, and one index job atomically after payload validation. The source
-- and revision inputs are p_-prefixed because the output table reuses those
-- names.
create or replace function public.create_knowledge_text_source_with_snapshot(
  actor_id uuid,
  target_institution_id uuid,
  p_source_id uuid,
  p_revision_id uuid,
  title_snapshot text,
  original_text text,
  content_storage_bucket text,
  content_storage_path text,
  content_checksum text
)
returns table (source_id uuid, revision_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_job_id uuid;
  ingestion_key uuid := md5('text-source:v1:' || p_revision_id::text)::uuid;
begin
  perform private.assert_knowledge_admin(actor_id, target_institution_id);

  if char_length(btrim(title_snapshot)) not between 2 and 200
     or content_storage_bucket <> 'knowledge-files'
     or content_checksum !~ '^[0-9a-f]{64}$'
     or content_storage_path <> concat(
       target_institution_id::text, '/',
       p_source_id::text, '/revisions/',
       p_revision_id::text, '/',
       content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;
  if coalesce(btrim(original_text), '') = '' then
    raise exception 'TEXT_EMPTY';
  end if;

  insert into public.knowledge_sources (
    id, institution_id, kind, title, content_text, status, created_by, edit_version
  ) values (
    p_source_id, target_institution_id, 'text', btrim(title_snapshot),
    original_text, 'indexing', actor_id, 1
  );

  insert into public.knowledge_source_revisions (
    id, institution_id, source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum, created_by
  ) values (
    p_revision_id, target_institution_id, p_source_id, 1, 'indexing',
    btrim(title_snapshot), content_storage_bucket, content_storage_path,
    content_checksum, actor_id
  );

  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, operation, status, progress, max_attempts, idempotency_key
  ) values (
    target_institution_id, p_source_id, p_revision_id, 'index_revision', 'pending', 0, 3, ingestion_key
  )
  on conflict (idempotency_key) do nothing;

  select j.id into created_job_id
  from public.knowledge_jobs j
  where j.idempotency_key = ingestion_key
  order by j.created_at
  limit 1;

  update public.knowledge_sources s
  set latest_revision_id = p_revision_id,
      status = 'indexing',
      updated_at = now()
  where s.id = p_source_id
    and s.institution_id = target_institution_id;

  return query select p_source_id, p_revision_id, created_job_id;
end;
$$;

-- Snapshot-complete URL ingestion. The URL is fetched and extracted exactly
-- once by the service before this transaction; failures never reach it.
create or replace function public.create_knowledge_url_source_with_snapshot(
  actor_id uuid,
  target_institution_id uuid,
  p_source_id uuid,
  p_revision_id uuid,
  title_snapshot text,
  source_url text,
  content_storage_bucket text,
  content_storage_path text,
  content_checksum text
)
returns table (source_id uuid, revision_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_job_id uuid;
  ingestion_key uuid := md5('url-source:v1:' || p_revision_id::text)::uuid;
begin
  perform private.assert_knowledge_admin(actor_id, target_institution_id);

  if char_length(btrim(title_snapshot)) not between 2 and 200
     or content_storage_bucket <> 'knowledge-files'
     or content_checksum !~ '^[0-9a-f]{64}$'
     or content_storage_path <> concat(
       target_institution_id::text, '/',
       p_source_id::text, '/revisions/',
       p_revision_id::text, '/',
       content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;
  if coalesce(source_url, '') = '' then
    raise exception 'URL_EMPTY';
  end if;

  insert into public.knowledge_sources (
    id, institution_id, kind, title, source_url, status, created_by, edit_version
  ) values (
    p_source_id, target_institution_id, 'url', btrim(title_snapshot),
    source_url, 'indexing', actor_id, 1
  );

  insert into public.knowledge_source_revisions (
    id, institution_id, source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum, created_by
  ) values (
    p_revision_id, target_institution_id, p_source_id, 1, 'indexing',
    btrim(title_snapshot), content_storage_bucket, content_storage_path,
    content_checksum, actor_id
  );

  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, operation, status, progress, max_attempts, idempotency_key
  ) values (
    target_institution_id, p_source_id, p_revision_id, 'index_revision', 'pending', 0, 3, ingestion_key
  )
  on conflict (idempotency_key) do nothing;

  select j.id into created_job_id
  from public.knowledge_jobs j
  where j.idempotency_key = ingestion_key
  order by j.created_at
  limit 1;

  update public.knowledge_sources s
  set latest_revision_id = p_revision_id,
      status = 'indexing',
      updated_at = now()
  where s.id = p_source_id
    and s.institution_id = target_institution_id;

  return query select p_source_id, p_revision_id, created_job_id;
end;
$$;

-- Find or create the web Knowledge source for a reviewed candidate so the
-- client can build the immutable snapshot path before uploading it.
create or replace function public.find_or_create_web_scrape_source(
  actor_id uuid,
  target_institution_id uuid,
  candidate_revision_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  candidate_item public.web_scrape_items%rowtype;
  target_source public.knowledge_sources%rowtype;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);

  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = candidate_revision_id
    and revision.institution_id = target_institution_id
    and revision.state = 'ready_for_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select item.* into candidate_item
  from public.web_scrape_items item
  where item.id = candidate.item_id and item.institution_id = target_institution_id
  for update;
  if candidate_item.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.institution_id = target_institution_id
    and source.kind = 'web'
    and source.source_url = candidate_item.canonical_url
    and source.is_active
  for update;
  if target_source.id is null then
    insert into public.knowledge_sources (
      institution_id, kind, title, source_url, status, created_by
    ) values (
      target_institution_id, 'web',
      coalesce(nullif(btrim(candidate_item.canonical_url), ''), candidate_item.canonical_url),
      candidate_item.canonical_url, 'pending', actor_id
    )
    returning * into target_source;
  end if;

  return target_source.id;
end;
$$;

-- Web promotion prepares the complete revision snapshot and leases one index
-- job only after the payload is validated. The source is found or created by
-- the candidate's canonical URL. The revision input is p_-prefixed because the
-- output table reuses the name revision_id.
drop function if exists public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer);
create or replace function public.prepare_web_scrape_promotion(
  actor_id uuid,
  target_institution_id uuid,
  candidate_revision_id uuid,
  worker_id text,
  p_revision_id uuid,
  title_snapshot text,
  content_storage_bucket text,
  content_storage_path text,
  content_checksum text,
  lease_seconds integer default 90
)
returns table (source_id uuid, revision_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  candidate_item public.web_scrape_items%rowtype;
  target_source public.knowledge_sources%rowtype;
  next_revision_number integer;
  inserted_job_id uuid;
  promotion_key uuid := md5('web-promotion:v2:' || p_revision_id::text)::uuid;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);

  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = candidate_revision_id
    and revision.institution_id = target_institution_id
    and revision.state = 'ready_for_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select item.* into candidate_item
  from public.web_scrape_items item
  where item.id = candidate.item_id and item.institution_id = target_institution_id
  for update;
  if candidate_item.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.institution_id = target_institution_id
    and source.kind = 'web'
    and source.source_url = candidate_item.canonical_url
    and source.is_active
  for update;
  if target_source.id is null then
    insert into public.knowledge_sources (
      institution_id, kind, title, source_url, status, created_by
    ) values (
      target_institution_id, 'web',
      coalesce(nullif(btrim(candidate_item.canonical_url), ''), candidate_item.canonical_url),
      candidate_item.canonical_url, 'pending', actor_id
    )
    returning * into target_source;
  end if;

  if char_length(btrim(title_snapshot)) not between 2 and 200
     or content_storage_bucket <> 'knowledge-files'
     or content_checksum !~ '^[0-9a-f]{64}$'
     or content_storage_path <> concat(
       target_institution_id::text, '/',
       target_source.id::text, '/revisions/',
       p_revision_id::text, '/',
       content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;

  select coalesce(max(revision.revision_number), 0) + 1 into next_revision_number
  from public.knowledge_source_revisions revision
  where revision.source_id = target_source.id
    and revision.institution_id = target_institution_id;

  update public.knowledge_source_revisions r
  set status = case
        when r.id = target_source.active_revision_id then r.status
        else 'superseded'
      end,
      superseded_at = coalesce(r.superseded_at, now())
  where r.id = target_source.latest_revision_id
    and r.institution_id = target_institution_id
    and r.source_id = target_source.id;

  update public.knowledge_jobs j
  set status = 'superseded',
      superseded_at = coalesce(j.superseded_at, now()),
      lease_owner = null,
      lease_expires_at = null,
      completed_at = coalesce(j.completed_at, now())
  where j.institution_id = target_institution_id
    and j.source_id = target_source.id
    and j.operation = 'index_revision'
    and j.status in ('pending', 'processing')
    and j.revision_id is distinct from p_revision_id;

  insert into public.knowledge_source_revisions (
    id, institution_id, source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum, created_by
  ) values (
    p_revision_id, target_institution_id, target_source.id, next_revision_number, 'indexing',
    btrim(title_snapshot), content_storage_bucket, content_storage_path,
    content_checksum, actor_id
  );

  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, status, operation, max_attempts,
    idempotency_key, lease_owner, lease_expires_at, started_at
  ) values (
    target_institution_id, target_source.id, p_revision_id, 'processing',
    'index_revision', 1, promotion_key, worker_id,
    now() + make_interval(secs => lease_seconds), now()
  )
  on conflict (idempotency_key) do nothing;

  select j.id into inserted_job_id
  from public.knowledge_jobs j
  where j.idempotency_key = promotion_key
  order by j.created_at
  limit 1;

  update public.knowledge_sources s
  set title = btrim(title_snapshot),
      latest_revision_id = p_revision_id,
      edit_version = s.edit_version + 1,
      status = 'indexing',
      last_error = null,
      updated_at = now()
  where s.id = target_source.id
    and s.institution_id = target_institution_id;

  return query select target_source.id, p_revision_id, inserted_job_id;
end;
$$;

-- Parser review mutations and ingestion functions are service-role only. The
-- action and access.ts service checks remain the actor boundary. Legacy
-- incomplete entry points stay callable by service_role through Release A for
-- rollback; Task 10 removes them after the observation window.
revoke all on function public.create_knowledge_upload_batch(uuid, uuid, integer, bigint) from public, anon, authenticated;
revoke all on function public.refresh_knowledge_batch_status(uuid) from public, anon, authenticated;
revoke all on function public.create_knowledge_file_draft(uuid, uuid, uuid, text, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.complete_knowledge_parse(uuid, uuid, text, text, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.save_knowledge_draft(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.reset_knowledge_draft(uuid, uuid) from public, anon, authenticated;
revoke all on function public.reject_knowledge_draft(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.approve_knowledge_draft(uuid, uuid, uuid, integer, text) from public, anon, authenticated;
revoke all on function public.reparse_knowledge_source(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.retry_knowledge_parse(uuid, uuid) from public, anon, authenticated;
revoke all on function public.retry_knowledge_index(uuid, uuid) from public, anon, authenticated;
revoke all on function public.update_knowledge_job_progress(uuid, text, integer) from public, anon, authenticated;

grant execute on function public.create_knowledge_upload_batch(uuid, uuid, integer, bigint) to service_role;
grant execute on function public.refresh_knowledge_batch_status(uuid) to service_role;
grant execute on function public.create_knowledge_file_draft(uuid, uuid, uuid, text, text, bigint, text, text, text) to service_role;
grant execute on function public.complete_knowledge_parse(uuid, uuid, text, text, text, text, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.save_knowledge_draft(uuid, uuid, text, integer) to service_role;
grant execute on function public.reset_knowledge_draft(uuid, uuid) to service_role;
grant execute on function public.reject_knowledge_draft(uuid, uuid, text, text) to service_role;
grant execute on function public.reparse_knowledge_source(uuid, uuid, text) to service_role;
grant execute on function public.retry_knowledge_parse(uuid, uuid) to service_role;
grant execute on function public.update_knowledge_job_progress(uuid, text, integer) to service_role;

-- Release A compatibility: the pre-snapshot approval and index retry stay
-- callable by service_role only so an operator can roll back ingestion.
grant execute on function public.approve_knowledge_draft(uuid, uuid, uuid, integer, text) to service_role;
grant execute on function public.retry_knowledge_index(uuid, uuid) to service_role;

-- New snapshot-complete functions: service-role only.
revoke all on function public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text) to service_role;

revoke all on function public.create_knowledge_text_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_knowledge_text_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) to service_role;

revoke all on function public.create_knowledge_url_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_knowledge_url_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) to service_role;

revoke all on function public.find_or_create_web_scrape_source(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.find_or_create_web_scrape_source(uuid, uuid, uuid) to service_role;

revoke all on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, uuid, text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, uuid, text, text, text, text, integer) to service_role;
