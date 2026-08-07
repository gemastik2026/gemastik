-- Keep publication request locking compatible with the worker completion RPCs.
-- Requests inspect/lock an active job before locking its source, while the
-- worker completes a job before locking the source.  The request idempotency
-- key is also checked before target-state guards so terminal replays remain
-- safe.

create or replace function public.request_knowledge_publication(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  existing_job public.knowledge_publication_jobs%rowtype;
  active_job public.knowledge_publication_jobs%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  if p_idempotency_key is null then
    raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_KEY_INVALID';
  end if;

  select * into source_row
  from public.knowledge_sources
  where id = p_source_id;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );

  -- Idempotent replays must be resolved before checking whether the source is
  -- currently publishable. This also makes a completed request replayable
  -- after a later edit changed the source state.
  select * into existing_job
  from public.knowledge_publication_jobs job
  where job.idempotency_key = p_idempotency_key
    and job.knowledge_space_id = space_row.id
  for update;
  if existing_job.id is not null then
    if existing_job.source_id <> source_row.id
       or existing_job.action <> 'publish'
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.indexed_revision_id is not null
       and existing_job.revision_id is distinct from source_row.indexed_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.indexed_revision_id is not null then
      request_checksum := encode(sha256(convert_to(
        source_row.id::text || ':publish:' || source_row.indexed_revision_id::text,
        'UTF8'
      )), 'hex');
      if existing_job.request_checksum <> request_checksum then
        raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
      end if;
    end if;
    return existing_job.id;
  end if;

  -- Lock an active job before the source. The completion RPCs use this same
  -- job-before-source order.
  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1
  for update;
  if active_job.id is not null then
    if active_job.action <> 'publish'
       or (source_row.indexed_revision_id is not null
           and active_job.revision_id is distinct from source_row.indexed_revision_id)
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  -- Re-read under the source lock before inserting a new job. No second job
  -- lock is taken after this point, avoiding a source-before-job inversion.
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id
  for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  if source_row.indexed_revision_id is null or not exists (
    select 1 from public.knowledge_indexed_documents document
    where document.source_id = source_row.id
      and document.revision_id = source_row.indexed_revision_id
      and document.knowledge_space_id = space_row.id
  ) then
    raise exception 'KNOWLEDGE_PUBLICATION_INDEX_MISSING';
  end if;

  -- A request could have been waiting on the source while another request
  -- inserted its job. Read the committed active row without taking a second
  -- job lock; all request writers serialize on the source lock above.
  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1;
  if active_job.id is not null then
    if active_job.action <> 'publish'
       or active_job.revision_id is distinct from source_row.indexed_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  if source_row.active_revision_id is not null
     and source_row.active_revision_id = source_row.indexed_revision_id
     and source_row.publication_action is null
  then
    select job.id into publication_id
    from public.knowledge_publication_jobs job
    where job.source_id = source_row.id
      and job.knowledge_space_id = space_row.id
      and job.revision_id = source_row.indexed_revision_id
      and job.action = 'publish'
      and job.status = 'completed'
    order by job.completed_at desc nulls last, job.created_at desc
    limit 1;
    if publication_id is not null then return publication_id; end if;
    raise exception 'KNOWLEDGE_PUBLICATION_ALREADY_SERVING';
  end if;

  request_checksum := encode(sha256(convert_to(
    source_row.id::text || ':publish:' || source_row.indexed_revision_id::text,
    'UTF8'
  )), 'hex');
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.indexed_revision_id, 'publish',
    p_idempotency_key, request_checksum, space_row.id
  ) returning id into publication_id;

  update public.knowledge_sources
  set publication_action = 'publish', publication_failure_code = null, updated_at = now()
  where id = source_row.id and knowledge_space_id = space_row.id;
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

create or replace function public.request_knowledge_unpublication(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  existing_job public.knowledge_publication_jobs%rowtype;
  active_job public.knowledge_publication_jobs%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  if p_idempotency_key is null then
    raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_KEY_INVALID';
  end if;

  select * into source_row
  from public.knowledge_sources
  where id = p_source_id;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );

  -- Check the key before the active-state guard so a completed unpublish can
  -- be replayed after active_revision_id has been cleared.
  select * into existing_job
  from public.knowledge_publication_jobs job
  where job.idempotency_key = p_idempotency_key
    and job.knowledge_space_id = space_row.id
  for update;
  if existing_job.id is not null then
    if existing_job.source_id <> source_row.id
       or existing_job.action <> 'unpublish'
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.active_revision_id is not null
       and existing_job.revision_id is distinct from source_row.active_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.active_revision_id is not null then
      request_checksum := encode(sha256(convert_to(
        source_row.id::text || ':unpublish:' || source_row.active_revision_id::text,
        'UTF8'
      )), 'hex');
      if existing_job.request_checksum <> request_checksum then
        raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
      end if;
    end if;
    return existing_job.id;
  end if;

  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1
  for update;
  if active_job.id is not null then
    if active_job.action <> 'unpublish'
       or (source_row.active_revision_id is not null
           and active_job.revision_id is distinct from source_row.active_revision_id)
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  select * into source_row
  from public.knowledge_sources
  where id = p_source_id
  for update;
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

  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1;
  if active_job.id is not null then
    if active_job.action <> 'unpublish'
       or active_job.revision_id is distinct from source_row.active_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  request_checksum := encode(sha256(convert_to(
    source_row.id::text || ':unpublish:' || source_row.active_revision_id::text,
    'UTF8'
  )), 'hex');
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.active_revision_id, 'unpublish',
    p_idempotency_key, request_checksum, space_row.id
  ) returning id into publication_id;

  update public.knowledge_sources
  set publication_action = 'unpublish', publication_failure_code = null, updated_at = now()
  where id = source_row.id and knowledge_space_id = space_row.id;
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

revoke all on function public.request_knowledge_publication(
  uuid, text, uuid, text, uuid, integer, uuid
) from public, anon, authenticated;
grant execute on function public.request_knowledge_publication(
  uuid, text, uuid, text, uuid, integer, uuid
) to service_role;

revoke all on function public.request_knowledge_unpublication(
  uuid, text, uuid, text, uuid, integer, uuid
) from public, anon, authenticated;
grant execute on function public.request_knowledge_unpublication(
  uuid, text, uuid, text, uuid, integer, uuid
) to service_role;
