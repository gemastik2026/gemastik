drop table if exists public.skill_mcp_tools cascade;
drop function if exists public.replace_mcp_tool_mappings(uuid, uuid, uuid, jsonb) cascade;

create or replace function public.update_mcp_connection(
  actor_id uuid,
  target_institution_id uuid,
  connection_id uuid,
  new_name text,
  new_endpoint text,
  new_reference_adapter boolean,
  new_auth_type public.mcp_auth_type,
  replace_credential boolean,
  new_encrypted_credential bytea,
  new_credential_iv bytea,
  new_credential_tag bytea
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  credential_exists boolean;
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = update_mcp_connection.actor_id
      and member.institution_id = update_mcp_connection.target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then raise exception 'MCP_ADMIN_SCOPE_INVALID'; end if;

  select connection.encrypted_credential is not null
  into credential_exists
  from public.mcp_connections connection
  where connection.id = update_mcp_connection.connection_id
    and connection.institution_id = update_mcp_connection.target_institution_id
  for update;
  if not found then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;

  if new_auth_type = 'bearer_token' and not (
    (replace_credential and octet_length(new_encrypted_credential) > 0 and octet_length(new_credential_iv) > 0 and octet_length(new_credential_tag) > 0)
    or (not replace_credential and credential_exists)
  ) then raise exception 'MCP_CREDENTIAL_REQUIRED'; end if;

  update public.mcp_tools tool
  set is_active = false
  where tool.institution_id = update_mcp_connection.target_institution_id
    and tool.connection_id = update_mcp_connection.connection_id
    and tool.is_active;

  update public.mcp_connections connection
  set name = btrim(new_name),
      endpoint = new_endpoint,
      reference_adapter = new_reference_adapter,
      auth_type = new_auth_type,
      encrypted_credential = case when replace_credential then nullif(new_encrypted_credential, '\x'::bytea) else connection.encrypted_credential end,
      credential_iv = case when replace_credential then nullif(new_credential_iv, '\x'::bytea) else connection.credential_iv end,
      credential_tag = case when replace_credential then nullif(new_credential_tag, '\x'::bytea) else connection.credential_tag end,
      status = 'unknown',
      health_metadata = jsonb_build_object('reason', 'connection_changed'),
      last_checked_at = null,
      updated_at = now()
  where connection.id = update_mcp_connection.connection_id
    and connection.institution_id = update_mcp_connection.target_institution_id;

  return update_mcp_connection.connection_id;
end;
$$;

revoke all on function public.update_mcp_connection(uuid, uuid, uuid, text, text, boolean, public.mcp_auth_type, boolean, bytea, bytea, bytea) from public, anon, authenticated;
grant execute on function public.update_mcp_connection(uuid, uuid, uuid, text, text, boolean, public.mcp_auth_type, boolean, bytea, bytea, bytea) to service_role;

create or replace function public.save_agent_draft(
  actor_id uuid,
  target_institution_id uuid,
  expected_lock_version integer,
  draft jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_agent_id uuid := (draft ->> 'id')::uuid;
  updated_lock_version integer;
  skill_draft jsonb;
  field_draft jsonb;
  scope_draft jsonb;
  scenario_draft jsonb;
  inserted_skill_id uuid;
  draft_skill_ids uuid[];
begin
  if not exists (
    select 1
    from public.institution_members membership
    join public.institutions institution on institution.id = membership.institution_id
    join public.profiles actor on actor.id = membership.user_id
    where membership.institution_id = target_institution_id
      and membership.user_id = actor_id
      and membership.role = 'institution_admin'
      and membership.status = 'active'
      and institution.status = 'active'
      and actor.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  update public.agents agent
  set name = draft ->> 'name',
      description = draft ->> 'description',
      instructions = draft ->> 'instructions',
      fallback_message = draft ->> 'fallbackMessage',
      status = 'draft'::public.agent_status,
      updated_by = actor_id,
      updated_at = now(),
      lock_version = agent.lock_version + 1
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
    and agent.lock_version = expected_lock_version
  returning agent.lock_version into updated_lock_version;

  if updated_lock_version is null then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  select array_agg((value ->> 'id')::uuid)
  into draft_skill_ids
  from jsonb_array_elements(draft -> 'skills');

  insert into public.skill_package_cleanup_jobs (institution_id, actor_id, reason, object_keys)
  select target_institution_id, actor_id, 'skill_removed_from_draft',
    jsonb_build_array(coalesce(s.package_root_checksum, s.id::text))
  from public.skills s
  where s.agent_id = target_agent_id
    and s.institution_id = target_institution_id
    and s.id not in (select unnest(draft_skill_ids))
    and s.package_id is not null;

  delete from public.agent_knowledge_scopes
  where agent_id = target_agent_id and institution_id = target_institution_id;

  delete from public.agent_test_scenarios
  where agent_id = target_agent_id and institution_id = target_institution_id;

  for skill_draft in select value from jsonb_array_elements(draft -> 'skills') loop
    inserted_skill_id := (skill_draft ->> 'id')::uuid;

    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions, is_active, sort_order,
      package_id, package_revision_id, package_root_checksum
    ) values (
      inserted_skill_id,
      target_institution_id,
      target_agent_id,
      skill_draft ->> 'name',
      skill_draft ->> 'description',
      skill_draft ->> 'instructions',
      coalesce((skill_draft ->> 'active')::boolean, true),
      coalesce((skill_draft ->> 'sortOrder')::integer, 0),
      (skill_draft ->> 'packageId')::uuid,
      (skill_draft ->> 'packageRevisionId')::uuid,
      skill_draft ->> 'packageRootChecksum'
    )
    on conflict (id) do update set
      name = excluded.name,
      description = excluded.description,
      instructions = excluded.instructions,
      is_active = excluded.is_active,
      sort_order = excluded.sort_order,
      updated_at = now(),
      package_id = coalesce(excluded.package_id, skills.package_id),
      package_revision_id = coalesce(excluded.package_revision_id, skills.package_revision_id),
      package_root_checksum = coalesce(excluded.package_root_checksum, skills.package_root_checksum);

    delete from public.skill_fields
    where skill_id = inserted_skill_id and institution_id = target_institution_id;

    for field_draft in select value from jsonb_array_elements(skill_draft -> 'fields') loop
      insert into public.skill_fields (
        id, institution_id, skill_id, field_key, label, field_type, is_required, sort_order, validation
      ) values (
        (field_draft ->> 'id')::uuid,
        target_institution_id,
        inserted_skill_id,
        field_draft ->> 'fieldKey',
        field_draft ->> 'label',
        field_draft ->> 'fieldType',
        (field_draft ->> 'required')::boolean,
        (field_draft ->> 'sortOrder')::integer,
        coalesce(field_draft -> 'validation', '{}'::jsonb)
      );
    end loop;

    for scope_draft in select value from jsonb_array_elements(skill_draft -> 'knowledge') loop
      insert into public.agent_knowledge_scopes (
        institution_id, agent_id, skill_id, source_id, is_required
      ) values (
        target_institution_id,
        target_agent_id,
        inserted_skill_id,
        (scope_draft ->> 'sourceId')::uuid,
        (scope_draft ->> 'required')::boolean
      );
    end loop;
  end loop;

  delete from public.skills
  where agent_id = target_agent_id and institution_id = target_institution_id
    and id not in (select unnest(draft_skill_ids));

  for scenario_draft in select value from jsonb_array_elements(draft -> 'scenarios') loop
    insert into public.agent_test_scenarios (
      id, institution_id, agent_id, name, input, is_required, assertions
    ) values (
      (scenario_draft ->> 'id')::uuid,
      target_institution_id,
      target_agent_id,
      scenario_draft ->> 'name',
      scenario_draft ->> 'input',
      coalesce((scenario_draft ->> 'required')::boolean, true),
      coalesce(scenario_draft -> 'assertions', '[]'::jsonb)
    );
  end loop;

  return updated_lock_version;
end;
$$;

create or replace function public.publish_agent_revision(
  actor_id uuid,
  target_institution_id uuid,
  target_agent_id uuid,
  expected_lock_version integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  agent_record record;
  new_version_id uuid;
  agent_snapshot jsonb;
  skills_snapshot jsonb;
  scenarios_snapshot jsonb;
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = publish_agent_revision.actor_id
      and member.institution_id = publish_agent_revision.target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  select id, name, description, instructions, fallback_message, lock_version, status
  into agent_record
  from public.agents
  where id = target_agent_id
    and institution_id = target_institution_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'AGENT_NOT_FOUND';
  end if;

  if agent_record.lock_version <> expected_lock_version then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  if exists (
    select 1
    from public.agent_knowledge_scopes scope
    join public.skills skill
      on skill.id = scope.skill_id and skill.institution_id = scope.institution_id
    left join public.knowledge_sources source
      on source.id = scope.source_id and source.institution_id = scope.institution_id
    left join public.knowledge_revisions revision
      on revision.id = source.active_revision_id and revision.institution_id = source.institution_id
    where skill.agent_id = target_agent_id
      and scope.institution_id = target_institution_id
      and scope.is_required
      and (
        source.id is null
        or not source.is_active
        or source.status <> 'ready'::public.processing_status
        or source.active_revision_id is null
        or revision.id is null
        or revision.status <> 'ready'::public.processing_status
      )
  ) then
    raise exception using errcode = '23514', message = 'REQUIRED_KNOWLEDGE_READY';
  end if;

  if exists (
    select 1
    from public.agent_test_scenarios scenario
    where scenario.agent_id = target_agent_id
      and scenario.institution_id = target_institution_id
      and scenario.is_required
      and (
        scenario.last_run_id is null
        or not exists (
          select 1
          from public.sandbox_runs run
          where run.id = scenario.last_run_id
            and run.agent_id = target_agent_id
            and run.institution_id = target_institution_id
            and run.status = 'success'::public.sandbox_run_status
        )
      )
  ) then
    raise exception using errcode = '23514', message = 'REQUIRED_TESTS_PASSED';
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'id', skill.id,
      'name', skill.name,
      'description', skill.description,
      'instructions', skill.instructions,
      'active', skill.is_active,
      'sortOrder', skill.sort_order,
      'fields', coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'id', field.id,
              'fieldKey', field.field_key,
              'label', field.label,
              'fieldType', field.field_type,
              'required', field.is_required,
              'sortOrder', field.sort_order,
              'validation', field.validation
            ) order by field.sort_order
          )
          from public.skill_fields field
          where field.skill_id = skill.id
            and field.institution_id = target_institution_id
        ),
        '[]'::jsonb
      ),
      'knowledge', coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'sourceId', scope.source_id,
              'required', scope.is_required
            )
          )
          from public.agent_knowledge_scopes scope
          where scope.skill_id = skill.id
            and scope.institution_id = target_institution_id
        ),
        '[]'::jsonb
      ),
      'tools', '[]'::jsonb
    ) order by skill.sort_order
  )
  into skills_snapshot
  from public.skills skill
  where skill.agent_id = target_agent_id
    and skill.institution_id = target_institution_id;

  select jsonb_agg(
    jsonb_build_object(
      'id', scenario.id,
      'name', scenario.name,
      'input', scenario.input,
      'required', scenario.is_required,
      'assertions', scenario.assertions
    ) order by scenario.sort_order, scenario.id
  )
  into scenarios_snapshot
  from public.agent_test_scenarios scenario
  where scenario.agent_id = target_agent_id
    and scenario.institution_id = target_institution_id;

  agent_snapshot := jsonb_build_object(
    'id', agent_record.id,
    'name', agent_record.name,
    'description', agent_record.description,
    'instructions', agent_record.instructions,
    'fallbackMessage', agent_record.fallback_message,
    'skills', coalesce(skills_snapshot, '[]'::jsonb),
    'scenarios', coalesce(scenarios_snapshot, '[]'::jsonb)
  );

  insert into public.agent_versions (
    institution_id,
    agent_id,
    created_by,
    snapshot
  ) values (
    target_institution_id,
    target_agent_id,
    publish_agent_revision.actor_id,
    agent_snapshot
  ) returning id into new_version_id;

  update public.agents
  set active_version_id = new_version_id,
      status = 'published'::public.agent_status,
      updated_by = publish_agent_revision.actor_id,
      updated_at = now(),
      lock_version = agent_record.lock_version + 1
  where id = target_agent_id
    and institution_id = target_institution_id;

  return new_version_id;
end;
$$;
