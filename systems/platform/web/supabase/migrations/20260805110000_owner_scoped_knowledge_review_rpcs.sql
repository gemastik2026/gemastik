-- Task 6 fix round 1: restore the owner-scoped Knowledge review RPC boundary.
--
-- The Task 2 cutover dropped the six actor review RPCs without recreating
-- them. This forward migration restores them with the same owner-scoped
-- boundary as the other Task 2 Knowledge RPCs: p_actor_id, p_portal,
-- p_context_institution_id, p_context_institution_slug plus target ids, with
-- the target Space resolved and authorized IN THE DATABASE and every mutation
-- audited via private.append_resource_audit. It also adds the dedicated
-- owner-scoped unpublish request RPC so the TS publication path can express
-- both actions against the fixed boundary.

create function public.save_knowledge_draft(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_draft_id uuid,
  p_edited_markdown_path text,
  p_expected_version integer
) returns integer
language plpgsql
security definer
set search_path = ''
as $body$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_version integer;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  select * into source_row
  from public.knowledge_sources
  where id = draft_row.source_id and knowledge_space_id = draft_row.knowledge_space_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  perform private.assert_owner_storage_path(p_edited_markdown_path, space_row.id, source_row.id);
  if draft_row.version <> p_expected_version then raise exception 'DRAFT_VERSION_CONFLICT'; end if;
  new_version := draft_row.version + 1;
  update public.knowledge_parse_drafts
  set edited_markdown_path = p_edited_markdown_path, version = new_version,
      review_status = case when review_status = 'rejected' then 'awaiting_review' else review_status end,
      error_code = null, error_message = null, updated_at = now()
  where id = p_draft_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.edited', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success', jsonb_build_object('revision_number', new_version)
  );
  return new_version;
end;
$body$;

create function public.reset_knowledge_draft(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_draft_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  update public.knowledge_parse_drafts
  set edited_markdown_path = null, version = version + 1, updated_at = now()
  where id = p_draft_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.reset', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success', '{}'::jsonb
  );
end;
$body$;

create function public.reject_knowledge_draft(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_draft_id uuid,
  p_error_code text,
  p_error_message text
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  update public.knowledge_parse_drafts
  set review_status = 'rejected', error_code = p_error_code,
      error_message = p_error_message, updated_at = now()
  where id = p_draft_id and review_status = 'awaiting_review';
  if not found then raise exception 'DRAFT_NOT_REVIEWABLE'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.rejected', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success', '{}'::jsonb
  );
end;
$body$;

create function public.approve_knowledge_parse_draft(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_draft_id uuid,
  p_expected_version integer,
  p_revision_id uuid,
  p_title text,
  p_bucket text,
  p_path text,
  p_checksum text
) returns table(revision_id uuid, edit_version integer, job_id uuid, status text)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_job uuid;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id and source_id = p_source_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  if draft_row.version <> p_expected_version then raise exception 'REVISION_ID_CONFLICT'; end if;
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id and knowledge_space_id = draft_row.knowledge_space_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if p_title is null or p_bucket <> 'knowledge-files' or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '23514', message = 'Invalid complete revision payload';
  end if;
  perform private.assert_owner_storage_path(p_path, space_row.id, source_row.id);

  if draft_row.review_status = 'approved'
     and draft_row.revision_id = p_revision_id
     and draft_row.final_markdown_checksum = p_checksum then
    return query
      select p_revision_id, source_row.edit_version, existing_job.id, existing_job.status::text
      from public.knowledge_jobs existing_job
      where existing_job.source_id = p_source_id
        and existing_job.revision_id = p_revision_id
        and existing_job.draft_id = p_draft_id
        and existing_job.operation = 'index_revision'
        and existing_job.knowledge_space_id = space_row.id
      order by existing_job.created_at, existing_job.id
      limit 1;
    if found then return; end if;
  end if;

  if draft_row.revision_id is null then
    insert into public.knowledge_source_revisions(
      id, source_id, revision_number, status, content_checksum, created_by, knowledge_space_id
    ) values (p_revision_id, p_source_id, 1, 'indexing', p_checksum, p_actor_id, space_row.id);
    update public.knowledge_parse_drafts set revision_id = p_revision_id where id = draft_row.id;
  elsif draft_row.revision_id is distinct from p_revision_id then
    raise exception 'REVISION_ID_CONFLICT';
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'approved', approved_by = p_actor_id, approved_at = now(),
      final_markdown_path = p_path, final_markdown_checksum = p_checksum, updated_at = now()
  where id = draft_row.id;
  update public.knowledge_source_revisions
  set status = 'indexing', title_snapshot = p_title,
      content_storage_bucket = p_bucket, content_storage_path = p_path, content_checksum = p_checksum
  where id = p_revision_id;
  insert into public.knowledge_jobs(
    source_id, revision_id, draft_id, operation, status, max_attempts, knowledge_space_id
  ) values (p_source_id, p_revision_id, p_draft_id, 'index_revision', 'pending', 3, space_row.id)
  returning id into new_job;
  update public.knowledge_sources
  set title = p_title, latest_revision_id = p_revision_id, status = 'indexing',
      edit_version = public.knowledge_sources.edit_version + 1, updated_at = now()
  where id = p_source_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.approved', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success',
    jsonb_build_object('revision_id', p_revision_id, 'job_id', new_job,
                       'content_checksum', p_checksum)
  );
  return query select p_revision_id, source_row.edit_version + 1, new_job, 'indexing';
end;
$body$;

create function public.reparse_knowledge_source(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_checksum text
) returns table(draft_id uuid, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_draft uuid;
  new_job uuid;
begin
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if p_checksum is null or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_SOURCE_PAYLOAD_INVALID';
  end if;
  new_draft := gen_random_uuid();
  insert into public.knowledge_parse_drafts(
    id, source_id, revision_id, original_checksum, knowledge_space_id
  ) values (new_draft, p_source_id, source_row.latest_revision_id, p_checksum, space_row.id);
  insert into public.knowledge_jobs(
    source_id, revision_id, draft_id, operation, max_attempts, knowledge_space_id
  ) values (p_source_id, source_row.latest_revision_id, new_draft, 'parse_document', 3, space_row.id)
  returning id into new_job;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.reparse_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    p_source_id::text, 'success', jsonb_build_object('job_id', new_job)
  );
  return query select new_draft, new_job;
end;
$body$;

create function public.retry_knowledge_parse(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  job_id uuid;
begin
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  select id into job_id
  from public.knowledge_jobs
  where source_id = p_source_id and operation = 'parse_document' and status = 'failed'
    and knowledge_space_id = space_row.id
  order by created_at desc limit 1;
  if job_id is null then raise exception 'KNOWLEDGE_PARSE_JOB_NOT_FOUND'; end if;
  update public.knowledge_jobs
  set status = 'pending', error = null, available_at = now(),
      lease_owner = null, lease_expires_at = null
  where id = job_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.parse.retried', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_job',
    job_id::text, 'success', '{}'::jsonb
  );
  return job_id;
end;
$body$;

create function public.request_knowledge_unpublication(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_expected_version integer
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  select * into source_row from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  if source_row.active_revision_id is null then
    raise exception 'KNOWLEDGE_PUBLICATION_NOT_SERVING';
  end if;

  request_checksum := encode(sha256(convert_to(source_row.id::text || ':' || p_expected_version::text, 'UTF8')), 'hex');
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.active_revision_id, 'unpublish',
    md5(space_row.id::text || ':unpublish:' || source_row.id::text)::uuid,
    request_checksum, space_row.id
  )
  on conflict (idempotency_key, knowledge_space_id) do update
    set request_checksum = excluded.request_checksum
  returning id into publication_id;
  update public.knowledge_sources
  set publication_action = 'unpublish', publication_failure_code = null, updated_at = now()
  where id = source_row.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.unpublication_requested', space_row.owner_scope,
    space_row.institution_id, p_portal, space_row.owner_scope = 'institution',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object('job_id', publication_id, 'revision_id', source_row.active_revision_id)
  );
  return publication_id;
end;
$body$;

revoke all on function public.save_knowledge_draft(uuid, text, uuid, text, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.save_knowledge_draft(uuid, text, uuid, text, uuid, text, integer) to service_role;
revoke all on function public.reset_knowledge_draft(uuid, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.reset_knowledge_draft(uuid, text, uuid, text, uuid) to service_role;
revoke all on function public.reject_knowledge_draft(uuid, text, uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.reject_knowledge_draft(uuid, text, uuid, text, uuid, text, text) to service_role;
revoke all on function public.approve_knowledge_parse_draft(uuid, text, uuid, text, uuid, uuid, integer, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.approve_knowledge_parse_draft(uuid, text, uuid, text, uuid, uuid, integer, uuid, text, text, text, text) to service_role;
revoke all on function public.reparse_knowledge_source(uuid, text, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.reparse_knowledge_source(uuid, text, uuid, text, uuid, text) to service_role;
revoke all on function public.retry_knowledge_parse(uuid, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.retry_knowledge_parse(uuid, text, uuid, text, uuid) to service_role;
revoke all on function public.request_knowledge_unpublication(uuid, text, uuid, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.request_knowledge_unpublication(uuid, text, uuid, text, uuid, integer) to service_role;

-- The Task 2 cutover recreated create_knowledge_file_draft with an internal
-- gen_random_uuid() source id and then validated the caller's storage path
-- against that unknown id, so every caller (the TS file-upload flow and the
-- review tests) failed with OWNER_STORAGE_PATH_INVALID. It also inserted an
-- incomplete revision that violates knowledge_revisions_complete_payload_check
-- and contradicts the file-draft contract (a parse draft carries no revision
-- until approval). Restore the pre-cutover behavior: the source id is derived
-- from the second path segment (locked to the Space owner prefix by
-- assert_owner_storage_path) and no revision row is created until approval.
create or replace function public.create_knowledge_file_draft(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_batch_id uuid, p_created_by uuid,
  p_title text, p_mime text, p_size bigint, p_checksum text, p_path text,
  p_kind text default 'file'
) returns table(source_id uuid, revision_id uuid, draft_id uuid, job_id uuid)
language plpgsql security definer set search_path = ''
as $body$
declare
  batch_row public.knowledge_upload_batches%rowtype;
  space_row public.knowledge_spaces%rowtype;
  source_id uuid := split_part(p_path, '/', 2)::uuid;
  draft_id uuid := gen_random_uuid();
  job_id uuid;
begin
  if p_created_by is distinct from p_actor_id
     or p_checksum !~ '^[0-9a-f]{64}$'
     or p_size < 1 then
    raise exception 'KNOWLEDGE_FILE_DRAFT_PAYLOAD_INVALID';
  end if;
  if p_batch_id is null then
    space_row := private.resolve_management_owner(
      p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
    );
  else
    select * into batch_row from public.knowledge_upload_batches
    where id = p_batch_id for update;
    if batch_row.id is null then raise exception 'KNOWLEDGE_BATCH_NOT_FOUND'; end if;
    space_row := private.assert_context_target(
      p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
      batch_row.knowledge_space_id
    );
  end if;
  perform private.assert_owner_storage_path(p_path, space_row.id, source_id);
  insert into public.knowledge_sources (
    id, kind, title, storage_path, mime_type, byte_size, status,
    created_by, knowledge_space_id
  ) values (
    source_id, p_kind::public.source_kind, p_title, p_path, p_mime, p_size,
    'uploaded', p_actor_id, space_row.id
  );
  insert into public.knowledge_parse_drafts (
    id, source_id, revision_id, batch_id, original_checksum, knowledge_space_id
  ) values (draft_id, source_id, null, p_batch_id, p_checksum, space_row.id);
  insert into public.knowledge_jobs (
    source_id, revision_id, draft_id, operation, status, max_attempts,
    idempotency_key, knowledge_space_id
  ) values (
    source_id, null, draft_id, 'parse_document', 'pending', 3,
    gen_random_uuid(), space_row.id
  ) returning id into job_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    draft_id::text, 'success', jsonb_build_object('source_id', source_id, 'job_id', job_id)
  );
  return query select source_id, null::uuid, draft_id, job_id;
end;
$body$;

revoke all on function public.create_knowledge_file_draft(uuid, text, uuid, text, uuid, uuid, text, text, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.create_knowledge_file_draft(uuid, text, uuid, text, uuid, uuid, text, text, bigint, text, text, text) to service_role;

-- complete_knowledge_parse is the worker completion for a claimed parse job.
-- The Task 2 rewrite hardcoded the platform Space, which broke workspace parse
-- review. Make it derive the Space from the target draft (the target parent),
-- validate parser/derivative paths against the Space owner prefix, and guard
-- the job/source updates to the same Space.
create or replace function public.complete_knowledge_parse(
  p_job_id uuid,
  p_draft_id uuid,
  p_parser_version text,
  p_pipeline_version text,
  p_parser_markdown_path text,
  p_derivative_path text,
  p_parse_metadata jsonb,
  p_parse_statistics jsonb,
  p_warnings jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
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
  where id = p_job_id and draft_id = p_draft_id and knowledge_space_id = draft_row.knowledge_space_id;
  if not found then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  update public.knowledge_sources
  set status = 'awaiting_review', updated_at = now()
  where id = draft_row.source_id and knowledge_space_id = draft_row.knowledge_space_id;
end;
$body$;

revoke all on function public.complete_knowledge_parse(uuid, uuid, text, text, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.complete_knowledge_parse(uuid, uuid, text, text, text, text, jsonb, jsonb, jsonb) to service_role;

-- The Task 2 save RPC's SET clause used an unqualified edit_version that
-- conflicts with the PL/pgSQL return variable, so every save raised an
-- "edit_version is ambiguous" error. Recreate it with the column qualified.
create or replace function public.save_knowledge_source_revision(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_revision_id uuid,
  p_expected_edit_version integer,
  p_title_snapshot text,
  p_content_storage_bucket text,
  p_content_storage_path text,
  p_content_checksum text
) returns table(revision_id uuid, revision_number integer, edit_version integer, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  next_revision integer;
  new_job uuid;
  superseded_job record;
begin
  select * into source_row
  from public.knowledge_sources s
  where s.id = p_source_id
  for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_edit_version then
    raise exception using errcode = '40001', message = 'VERSION_CONFLICT:' || source_row.edit_version::text;
  end if;
  perform private.assert_owner_storage_path(
    p_content_storage_path, space_row.id, source_row.id
  );
  if p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_REVISION_PAYLOAD_INVALID';
  end if;

  select coalesce(max(r.revision_number), 0) + 1 into next_revision
  from public.knowledge_source_revisions r
  where r.source_id = source_row.id and r.knowledge_space_id = space_row.id;
  insert into public.knowledge_source_revisions (
    id, source_id, revision_number, status, content_checksum,
    title_snapshot, content_storage_bucket, content_storage_path,
    created_by, knowledge_space_id
  ) values (
    p_revision_id, source_row.id, next_revision, 'indexing',
    p_content_checksum, p_title_snapshot, p_content_storage_bucket,
    p_content_storage_path, p_actor_id, space_row.id
  );
  insert into public.knowledge_jobs (
    source_id, revision_id, operation, status, progress, max_attempts,
    idempotency_key, created_at, knowledge_space_id
  ) values (
    source_row.id, p_revision_id, 'index_revision', 'pending', 0, 3,
    md5(space_row.id::text || ':index:' || p_revision_id::text)::uuid,
    now(), space_row.id
  ) returning id into new_job;

  -- latest-wins: supersede the old latest-ready revision unless it is the
  -- active serving revision, and supersede pending/processing index jobs.
  if source_row.latest_revision_id is not null then
    update public.knowledge_source_revisions r
    set status = case when r.id = source_row.active_revision_id then r.status else 'superseded' end,
        superseded_at = coalesce(r.superseded_at, now())
    where r.id = source_row.latest_revision_id
      and r.source_id = source_row.id
      and r.knowledge_space_id = space_row.id;
  end if;
  for superseded_job in
    update public.knowledge_jobs j
    set status = 'superseded',
        superseded_at = coalesce(j.superseded_at, now()),
        lease_owner = null,
        lease_expires_at = null,
        completed_at = coalesce(j.completed_at, now())
    where j.knowledge_space_id = space_row.id
      and j.source_id = source_row.id
      and j.operation = 'index_revision'
      and j.status in ('pending', 'processing')
      and j.id <> new_job
    returning j.id, j.revision_id
  loop
    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
      'knowledge.source.edit_superseded', space_row.owner_scope, space_row.institution_id,
      p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
      source_row.id::text, 'success',
      jsonb_build_object('revision_id', superseded_job.revision_id, 'job_id', superseded_job.id)
    );
  end loop;

  update public.knowledge_sources
  set title = coalesce(p_title_snapshot, title),
      latest_revision_id = p_revision_id,
      status = 'indexing',
      edit_version = public.knowledge_sources.edit_version + 1,
      updated_at = now()
  where id = source_row.id;
  edit_version := source_row.edit_version + 1;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.edit_started', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    source_row.id::text, 'success',
    jsonb_build_object('revision_id', p_revision_id, 'revision_number', next_revision,
                       'job_id', new_job, 'content_checksum', p_content_checksum)
  );
  return query select p_revision_id, next_revision, edit_version, new_job;
end;
$body$;

revoke all on function public.save_knowledge_source_revision(uuid, text, uuid, text, uuid, uuid, integer, text, text, text, text) from public, anon, authenticated;
grant execute on function public.save_knowledge_source_revision(uuid, text, uuid, text, uuid, uuid, integer, text, text, text, text) to service_role;

-- The Task 2 publish RPC wrote an md5 (32 hex) request_checksum, violating the
-- 64-hex request_checksum constraint. Recreate it with a SHA-256 checksum and
-- keep the owner-scoped boundary unchanged.
create or replace function public.request_knowledge_publication(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_expected_version integer
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  select * into source_row from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  if source_row.indexed_revision_id is null or not exists (
    select 1 from public.knowledge_indexed_documents d
    where d.source_id = source_row.id
      and d.revision_id = source_row.indexed_revision_id
      and d.knowledge_space_id = space_row.id
  ) then
    raise exception 'KNOWLEDGE_PUBLICATION_INDEX_MISSING';
  end if;

  request_checksum := encode(sha256(convert_to(source_row.id::text || ':' || p_expected_version::text, 'UTF8')), 'hex');
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.indexed_revision_id, 'publish',
    md5(space_row.id::text || ':publish:' || source_row.id::text)::uuid,
    request_checksum, space_row.id
  )
  on conflict (idempotency_key, knowledge_space_id) do update
    set request_checksum = excluded.request_checksum
  returning id into publication_id;
  update public.knowledge_sources
  set publication_action = 'publish', publication_failure_code = null, updated_at = now()
  where id = source_row.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.publication_requested', space_row.owner_scope,
    space_row.institution_id, p_portal, space_row.owner_scope = 'institution',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object('job_id', publication_id, 'revision_id', source_row.indexed_revision_id)
  );
  return publication_id;
end;
$body$;

revoke all on function public.request_knowledge_publication(uuid, text, uuid, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.request_knowledge_publication(uuid, text, uuid, text, uuid, integer) to service_role;
