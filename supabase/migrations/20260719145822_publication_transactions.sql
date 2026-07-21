create or replace function private.reject_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Preserve referential actions initiated by a parent FK while rejecting direct mutation.
  if pg_trigger_depth() > 1 then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  raise exception using errcode = '55000', message = 'IMMUTABLE_ROW';
end;
$$;

revoke all on function private.reject_mutation() from public, anon, authenticated, service_role;

create trigger agent_versions_reject_mutation
before update or delete on public.agent_versions
for each row execute function private.reject_mutation();

create trigger audit_events_reject_mutation
before update or delete on public.audit_events
for each row execute function private.reject_mutation();

create or replace function private.is_valid_regex(candidate text)
returns boolean
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  perform '' ~ candidate;
  return true;
exception
  when invalid_regular_expression then return false;
end;
$$;

revoke all on function private.is_valid_regex(text) from public, anon, authenticated;

create or replace function public.publish_agent(
  actor_id uuid,
  target_institution_id uuid,
  target_agent_id uuid,
  expected_lock_version integer,
  snapshot jsonb
)
returns table(version_id uuid, version_number integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_agent public.agents%rowtype;
  new_version_id uuid;
  next_version_number integer;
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

  select agent.*
  into locked_agent
  from public.agents agent
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'AGENT_NOT_FOUND';
  end if;
  if locked_agent.lock_version <> expected_lock_version then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;
  if snapshot is null or jsonb_typeof(snapshot) <> 'object' then
    raise exception using errcode = '22023', message = 'INVALID_SNAPSHOT';
  end if;
  if snapshot::text ~ '"(encrypted_credential|credential_iv|credential_tag|endpoint|embedding|content_text|storage_path)"[[:space:]]*:' then
    raise exception using errcode = '22023', message = 'FORBIDDEN_SNAPSHOT_KEY';
  end if;

  if btrim(locked_agent.name) = ''
    or btrim(locked_agent.description) = ''
    or btrim(locked_agent.instructions) = ''
    or btrim(locked_agent.fallback_message) = '' then
    raise exception using errcode = '23514', message = 'IDENTITY_COMPLETE';
  end if;

  if not exists (
    select 1 from public.skills skill
    where skill.agent_id = target_agent_id
      and skill.institution_id = target_institution_id
      and skill.is_active
  ) then
    raise exception using errcode = '23514', message = 'ACTIVE_SKILL';
  end if;

  if exists (
    select 1
    from public.skill_fields field
    join public.skills skill
      on skill.id = field.skill_id and skill.institution_id = field.institution_id
    where skill.agent_id = target_agent_id
      and field.institution_id = target_institution_id
      and (
        (field.is_required and btrim(field.label) = '')
        or (
          field.validation ? 'minLength'
          and jsonb_typeof(field.validation -> 'minLength') <> 'number'
        )
        or (
          field.validation ? 'maxLength'
          and jsonb_typeof(field.validation -> 'maxLength') <> 'number'
        )
        or (
          field.validation ? 'minLength'
          and field.validation ? 'maxLength'
          and jsonb_typeof(field.validation -> 'minLength') = 'number'
          and jsonb_typeof(field.validation -> 'maxLength') = 'number'
          and (field.validation ->> 'minLength')::numeric > (field.validation ->> 'maxLength')::numeric
        )
        or (
          field.validation ? 'pattern'
          and (
            jsonb_typeof(field.validation -> 'pattern') <> 'string'
            or not private.is_valid_regex(field.validation ->> 'pattern')
          )
        )
        or (
          field.field_type = 'select'
          and (
            not (field.validation ? 'options')
            or jsonb_typeof(field.validation -> 'options') <> 'array'
            or jsonb_array_length(field.validation -> 'options') = 0
            or exists (
              select 1
              from jsonb_array_elements(field.validation -> 'options') option
              where jsonb_typeof(option) <> 'string' or btrim(option #>> '{}') = ''
            )
          )
        )
      )
  ) or exists (
    select 1
    from public.skill_fields field
    join public.skills skill
      on skill.id = field.skill_id and skill.institution_id = field.institution_id
    where skill.agent_id = target_agent_id and field.institution_id = target_institution_id
    group by field.skill_id, field.field_key
    having count(*) > 1
  ) then
    raise exception using errcode = '23514', message = 'FIELD_RULES';
  end if;

  if exists (
    select 1
    from public.agent_knowledge_scopes scope
    left join public.knowledge_sources source
      on source.id = scope.source_id and source.institution_id = scope.institution_id
    left join public.knowledge_source_revisions revision
      on revision.id = source.active_revision_id
      and revision.source_id = source.id
      and revision.institution_id = source.institution_id
    where scope.agent_id = target_agent_id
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
    from public.skill_mcp_tools mapping
    join public.skills skill
      on skill.id = mapping.skill_id and skill.institution_id = mapping.institution_id
    left join public.mcp_tools tool
      on tool.id = mapping.tool_id and tool.institution_id = mapping.institution_id
    left join public.mcp_connections connection
      on connection.id = tool.connection_id and connection.institution_id = tool.institution_id
    where skill.agent_id = target_agent_id
      and mapping.institution_id = target_institution_id
      and mapping.is_required
      and (
        tool.id is null
        or not tool.is_active
        or connection.id is null
        or tool.discovery_revision <> connection.discovery_revision
      )
  ) then
    raise exception using errcode = '23514', message = 'REQUIRED_TOOLS_READY';
  end if;

  if exists (
    select 1
    from public.skill_mcp_tools mapping
    join public.skills skill
      on skill.id = mapping.skill_id and skill.institution_id = mapping.institution_id
    join public.mcp_tools tool
      on tool.id = mapping.tool_id and tool.institution_id = mapping.institution_id
    join public.mcp_connections connection
      on connection.id = tool.connection_id and connection.institution_id = tool.institution_id
    where skill.agent_id = target_agent_id
      and mapping.institution_id = target_institution_id
      and mapping.is_required
      and connection.status <> 'healthy'::public.connection_status
  ) then
    raise exception using errcode = '23514', message = 'MCP_HEALTHY';
  end if;

  if exists (
    select 1
    from public.agent_test_scenarios scenario
    left join public.sandbox_runs run
      on run.id = scenario.last_run_id
      and run.scenario_id = scenario.id
      and run.agent_id = scenario.agent_id
      and run.institution_id = scenario.institution_id
    where scenario.agent_id = target_agent_id
      and scenario.institution_id = target_institution_id
      and scenario.is_required
      and (
        scenario.last_run_id is null
        or run.id is null
        or run.status <> 'passed'::public.run_status
        or run.target <> 'draft'::public.run_target
        or run.created_at < locked_agent.updated_at
      )
  ) then
    raise exception using errcode = '23514', message = 'REQUIRED_SCENARIOS_PASSED';
  end if;

  select coalesce(max(existing.version_number), 0) + 1
  into next_version_number
  from public.agent_versions existing
  where existing.agent_id = target_agent_id
    and existing.institution_id = target_institution_id;

  insert into public.agent_versions (
    institution_id, agent_id, version_number, snapshot, published_by
  ) values (
    target_institution_id, target_agent_id, next_version_number, snapshot, actor_id
  ) returning id into new_version_id;

  update public.agents agent
  set active_version_id = new_version_id,
      status = 'published'::public.agent_status,
      updated_by = actor_id,
      updated_at = now()
  where agent.id = target_agent_id and agent.institution_id = target_institution_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id,
    actor_id,
    'agent.published',
    'agent',
    target_agent_id::text,
    'success',
    jsonb_build_object('versionNumber', next_version_number)
  );

  return query select new_version_id, next_version_number;
end;
$$;

revoke all on function public.publish_agent(uuid, uuid, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.publish_agent(uuid, uuid, uuid, integer, jsonb)
  to service_role;

create or replace function public.rollback_agent(
  actor_id uuid,
  target_institution_id uuid,
  target_agent_id uuid,
  target_version_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_agent public.agents%rowtype;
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

  select agent.*
  into locked_agent
  from public.agents agent
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'AGENT_NOT_FOUND';
  end if;
  if not exists (
    select 1 from public.agent_versions version
    where version.id = target_version_id
      and version.agent_id = target_agent_id
      and version.institution_id = target_institution_id
  ) then
    raise exception using errcode = 'P0002', message = 'VERSION_NOT_FOUND';
  end if;

  update public.agents agent
  set active_version_id = target_version_id,
      status = 'published'::public.agent_status,
      updated_by = actor_id
  where agent.id = target_agent_id and agent.institution_id = target_institution_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id,
    actor_id,
    'agent.rolled_back',
    'agent',
    target_agent_id::text,
    'success',
    jsonb_build_object('fromVersionId', locked_agent.active_version_id, 'toVersionId', target_version_id)
  );

  return target_version_id;
end;
$$;

revoke all on function public.rollback_agent(uuid, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.rollback_agent(uuid, uuid, uuid, uuid)
  to service_role;
