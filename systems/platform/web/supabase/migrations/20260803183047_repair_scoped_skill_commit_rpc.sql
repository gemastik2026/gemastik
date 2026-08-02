-- The scoped commit RPC was introduced against an older package schema. The
-- deployed schema stores revision metadata and complete file manifests, but
-- does not have revision_number or skill_package_files.package_id.

create or replace function public.commit_skill_revision(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_agent_id uuid,
  p_skill_id uuid default null,
  p_expected_lock_version integer default 0,
  p_name text default '',
  p_description text default '',
  p_instructions text default '',
  p_source text default 'manual',
  p_root_checksum text default '',
  p_file_manifest jsonb default '[]'::jsonb,
  p_spec_flavor text default 'generic',
  p_validation_status text default 'valid',
  p_warnings jsonb default '[]'::jsonb,
  p_model_name text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_skill_id uuid := coalesce(p_skill_id, gen_random_uuid());
  v_package_id uuid;
  v_revision_id uuid := gen_random_uuid();
  v_current_lock integer;
  v_publication_status public.skill_publication_status := 'unpublished';
  v_archived_at timestamptz;
  v_created boolean := false;
  v_file record;
  v_file_count integer;
  v_entrypoint_count integer;
  v_new_lock integer;
  v_storage_prefix text;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  perform 1
  from public.agents agent
  where agent.id = p_agent_id
    and agent.id = '00000000-0000-4000-8000-000000000001'::uuid
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'SKILL_AGENT_NOT_FOUND';
  end if;

  if jsonb_typeof(p_file_manifest) <> 'array'
    or jsonb_array_length(p_file_manifest) < 1
    or jsonb_array_length(p_file_manifest) > 128
  then
    raise exception using errcode = '22023', message = 'SKILL_FILE_MANIFEST_INVALID';
  end if;
  if p_root_checksum !~ '^[a-f0-9]{64}$' then
    raise exception using errcode = '22023', message = 'SKILL_ROOT_CHECKSUM_INVALID';
  end if;
  if p_source not in ('manual', 'ai', 'import', 'duplicate', 'evaluation', 'migration') then
    raise exception using errcode = '22023', message = 'SKILL_SOURCE_INVALID';
  end if;
  if p_spec_flavor not in ('openai', 'anthropic', 'generic') then
    raise exception using errcode = '22023', message = 'SKILL_SPEC_FLAVOR_INVALID';
  end if;
  if p_validation_status not in ('valid', 'warning', 'invalid') then
    raise exception using errcode = '22023', message = 'SKILL_VALIDATION_STATUS_INVALID';
  end if;
  if jsonb_typeof(p_warnings) <> 'array' then
    raise exception using errcode = '22023', message = 'SKILL_WARNINGS_INVALID';
  end if;

  select count(*), count(*) filter (where item ->> 'path' = 'SKILL.md')
  into v_file_count, v_entrypoint_count
  from jsonb_array_elements(p_file_manifest) item;
  if v_file_count < 1 or v_entrypoint_count <> 1 then
    raise exception using errcode = '22023', message = 'SKILL_ENTRYPOINT_INVALID';
  end if;

  v_storage_prefix := case
    when p_owner_scope = 'platform' then 'platform/'
    else p_institution_id::text || '/'
  end;

  set constraints all deferred;

  select
    skill.package_id,
    skill.lock_version,
    skill.publication_status,
    skill.archived_at
  into
    v_package_id,
    v_current_lock,
    v_publication_status,
    v_archived_at
  from public.skills skill
  where skill.id = v_skill_id
    and skill.agent_id = p_agent_id
    and skill.owner_scope = p_owner_scope
    and skill.institution_id is not distinct from p_institution_id
  for update;

  if found then
    if v_current_lock <> p_expected_lock_version then
      raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
    end if;
    if v_package_id is null then
      v_package_id := gen_random_uuid();
    end if;
  else
    if exists (
      select 1
      from public.skills skill
      where skill.id = v_skill_id
    ) then
      raise exception using errcode = '42501', message = 'SKILL_SCOPE_MISMATCH';
    end if;
    v_created := true;
    v_package_id := gen_random_uuid();

    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions,
      sort_order, publication_status, archived_at, lock_version,
      package_id, package_revision_id, package_root_checksum,
      owner_scope
    ) values (
      v_skill_id, p_institution_id, p_agent_id,
      trim(p_name), trim(p_description), trim(p_instructions),
      0, 'unpublished', null, 1,
      v_package_id, v_revision_id, p_root_checksum,
      p_owner_scope
    );
  end if;

  insert into public.skill_packages (
    id, institution_id, agent_id, skill_id, created_by, updated_by
  ) values (
    v_package_id, p_institution_id, p_agent_id, v_skill_id, p_actor_id, p_actor_id
  )
  on conflict (id) do update set
    updated_by = p_actor_id,
    updated_at = now();

  insert into public.skill_package_revisions (
    id, package_id, institution_id, source, root_checksum, entrypoint,
    spec_flavor, validation_status, warnings, model_name, created_by
  ) values (
    v_revision_id, v_package_id, p_institution_id, p_source, p_root_checksum,
    'SKILL.md', p_spec_flavor, p_validation_status, p_warnings, p_model_name,
    p_actor_id
  );

  for v_file in
    select *
    from jsonb_to_recordset(p_file_manifest) as manifest(
      path text,
      storage_key text,
      mime_type text,
      byte_size bigint,
      checksum text,
      is_text boolean
    )
  loop
    if v_file.path is null
      or v_file.path = ''
      or v_file.path like '/%'
      or v_file.path like '%..%'
      or v_file.storage_key is null
      or v_file.storage_key not like (
        v_storage_prefix
        || v_skill_id::text
        || '/' || v_revision_id::text || '/%'
      )
      or v_file.mime_type is null
      or v_file.byte_size is null
      or v_file.byte_size < 0
      or v_file.checksum is null
      or v_file.checksum !~ '^[a-f0-9]{64}$'
    then
      raise exception using errcode = '22023', message = 'SKILL_FILE_INVALID';
    end if;

    insert into public.skill_package_files (
      id, institution_id, revision_id, path, storage_key, mime_type,
      byte_size, checksum, is_text
    ) values (
      gen_random_uuid(), p_institution_id, v_revision_id, v_file.path,
      v_file.storage_key, v_file.mime_type, v_file.byte_size, v_file.checksum,
      coalesce(v_file.is_text, false)
    );
  end loop;

  update public.skill_packages
  set active_revision_id = v_revision_id,
      updated_by = p_actor_id,
      updated_at = now()
  where id = v_package_id;

  if v_created then
    v_new_lock := 1;
  else
    update public.skills
    set name = trim(p_name),
        description = trim(p_description),
        instructions = trim(p_instructions),
        package_id = v_package_id,
        package_revision_id = v_revision_id,
        package_root_checksum = p_root_checksum,
        lock_version = lock_version + 1,
        updated_at = now()
    where id = v_skill_id
      and agent_id = p_agent_id
      and owner_scope = p_owner_scope
      and institution_id is not distinct from p_institution_id;
    v_new_lock := v_current_lock + 1;
  end if;

  set constraints all immediate;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id,
    case when v_created then 'skill.created' else 'skill.revision_committed' end,
    'skill', v_skill_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'revision_id', v_revision_id,
      'lock_version', v_new_lock
    )
  );

  return jsonb_build_object(
    'skill_id', v_skill_id,
    'created', v_created,
    'package_id', v_package_id,
    'package_revision_id', v_revision_id,
    'active_package_revision_id', v_revision_id,
    'publication_status', v_publication_status,
    'archived_at', v_archived_at,
    'lock_version', v_new_lock
  );
end;
$body$;
