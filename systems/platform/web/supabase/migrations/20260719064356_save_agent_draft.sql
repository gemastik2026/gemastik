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
  tool_draft jsonb;
  scenario_draft jsonb;
  inserted_skill_id uuid;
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

  delete from public.agent_knowledge_scopes
  where agent_id = target_agent_id and institution_id = target_institution_id;
  delete from public.agent_test_scenarios
  where agent_id = target_agent_id and institution_id = target_institution_id;
  delete from public.skills
  where agent_id = target_agent_id and institution_id = target_institution_id;

  for skill_draft in select value from jsonb_array_elements(draft -> 'skills') loop
    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions, is_active, sort_order
    ) values (
      (skill_draft ->> 'id')::uuid,
      target_institution_id,
      target_agent_id,
      skill_draft ->> 'name',
      skill_draft ->> 'description',
      skill_draft ->> 'instructions',
      (skill_draft ->> 'active')::boolean,
      (skill_draft ->> 'sortOrder')::integer
    ) returning id into inserted_skill_id;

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

    for tool_draft in select value from jsonb_array_elements(skill_draft -> 'tools') loop
      insert into public.skill_mcp_tools (
        institution_id, skill_id, tool_id, is_required, is_mutation, requires_confirmation
      ) values (
        target_institution_id,
        inserted_skill_id,
        (tool_draft ->> 'toolId')::uuid,
        (tool_draft ->> 'required')::boolean,
        (tool_draft ->> 'mutation')::boolean,
        (tool_draft ->> 'requiresConfirmation')::boolean
      );
    end loop;
  end loop;

  for scope_draft in select value from jsonb_array_elements(draft -> 'agentKnowledge') loop
    insert into public.agent_knowledge_scopes (
      institution_id, agent_id, skill_id, source_id, is_required
    ) values (
      target_institution_id,
      target_agent_id,
      null,
      (scope_draft ->> 'sourceId')::uuid,
      (scope_draft ->> 'required')::boolean
    );
  end loop;

  for scenario_draft in select value from jsonb_array_elements(draft -> 'scenarios') loop
    insert into public.agent_test_scenarios (
      id, institution_id, agent_id, name, input, is_required, assertions
    ) values (
      (scenario_draft ->> 'id')::uuid,
      target_institution_id,
      target_agent_id,
      scenario_draft ->> 'name',
      scenario_draft ->> 'input',
      (scenario_draft ->> 'required')::boolean,
      scenario_draft -> 'assertions'
    );
  end loop;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id,
    actor_id,
    'agent.draft_saved',
    'agent',
    target_agent_id::text,
    'success',
    jsonb_build_object('lockVersion', updated_lock_version)
  );

  return updated_lock_version;
end;
$$;

revoke all on function public.save_agent_draft(uuid, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_agent_draft(uuid, uuid, integer, jsonb)
  to service_role;
