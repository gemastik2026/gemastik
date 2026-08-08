-- Approving a parsed draft must append after the source's existing revisions.
-- The owner-scoped review RPC previously hardcoded revision_number = 1,
-- which failed for every reparse of an already indexed source.

create or replace function public.approve_knowledge_parse_draft(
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
  next_revision_number integer;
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
    select coalesce(max(revision_number), 0) + 1
      into next_revision_number
    from public.knowledge_source_revisions
    where source_id = p_source_id
      and knowledge_space_id = space_row.id;

    insert into public.knowledge_source_revisions(
      id, source_id, revision_number, status, content_checksum, created_by, knowledge_space_id
    ) values (p_revision_id, p_source_id, next_revision_number, 'indexing', p_checksum, p_actor_id, space_row.id);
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
