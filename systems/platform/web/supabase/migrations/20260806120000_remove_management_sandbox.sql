-- Remove the management Sandbox and Agent test-scenario contract.
-- Historical migrations remain unchanged; this migration defines the active
-- RPC surface before removing the now-unreachable tables and enum types.

-- Every historical save_live_agent_config overload is retained for callers
-- that still use its ownership shape, but no overload accepts test data.
drop function if exists public.save_live_agent_config(
  uuid, uuid, uuid, integer, text, text, text, text, jsonb
);
drop function if exists public.save_live_agent_config(
  uuid, public.skill_owner_scope, uuid, uuid, integer,
  text, text, text, text, jsonb
);
drop function if exists public.save_live_agent_config(
  uuid, uuid, integer, text, text, text, text, jsonb
);

create function public.save_live_agent_config(
  p_actor_id uuid,
  p_institution_id uuid,
  p_agent_id uuid,
  p_expected_lock_version integer,
  p_name text,
  p_description text,
  p_instructions text,
  p_fallback_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_new_lock integer;
begin
  perform private.assert_management_target(
    p_actor_id,
    'institution'::public.skill_owner_scope,
    p_institution_id
  );

  perform id from public.agents
  where id = p_agent_id and institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'agent not found in this institution';
  end if;

  update public.agents
  set name = p_name,
      description = p_description,
      instructions = p_instructions,
      fallback_message = p_fallback_message,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id
    and institution_id = p_institution_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale agent lock version or agent not found';
  end if;

  insert into public.audit_events (
    institution_id, action, actor_id, metadata, result, object_type, object_id
  ) values (
    p_institution_id, 'agent.saved', p_actor_id,
    jsonb_build_object('agent_id', p_agent_id, 'lock_version', v_new_lock),
    'success', 'agent', p_agent_id::text
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$body$;

create function public.save_live_agent_config(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_agent_id uuid,
  p_expected_lock_version integer,
  p_name text,
  p_description text,
  p_instructions text,
  p_fallback_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_new_lock integer;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  perform id from public.agents
  where id = p_agent_id
    and id = '00000000-0000-4000-8000-000000000001'::uuid
  for update;

  if not found then
    raise exception 'agent not found';
  end if;

  update public.agents
  set name = p_name,
      description = p_description,
      instructions = p_instructions,
      fallback_message = p_fallback_message,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale agent lock version or agent not found';
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'agent.saved', 'agent', p_agent_id::text,
    'success', jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'lock_version', v_new_lock
    )
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$body$;

create function public.save_live_agent_config(
  p_actor_id uuid,
  p_agent_id uuid,
  p_expected_lock_version integer,
  p_name text,
  p_description text,
  p_instructions text,
  p_fallback_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  agent_row public.agents%rowtype;
  v_new_lock integer;
  v_owner_scope public.skill_owner_scope;
begin
  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;

  if agent_row.id is null then
    raise exception 'AGENT_NOT_FOUND';
  end if;

  v_owner_scope := case
    when agent_row.institution_id is null then 'platform'
    else 'institution'
  end;
  perform private.assert_management_target(
    p_actor_id, v_owner_scope, agent_row.institution_id
  );

  update public.agents
  set name = p_name,
      description = p_description,
      instructions = p_instructions,
      fallback_message = p_fallback_message,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'EDIT_CONFLICT';
  end if;

  perform private.append_resource_audit(
    p_actor_id,
    private.owner_actor_kind(p_actor_id, v_owner_scope),
    'agent.saved',
    v_owner_scope,
    agent_row.institution_id,
    null,
    v_owner_scope = 'institution',
    'agent',
    p_agent_id::text,
    'success',
    jsonb_build_object('lock_version', v_new_lock)
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$body$;

revoke all on function public.save_live_agent_config(
  uuid, uuid, uuid, integer, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.save_live_agent_config(
  uuid, uuid, uuid, integer, text, text, text, text
) to service_role;
revoke all on function public.save_live_agent_config(
  uuid, public.skill_owner_scope, uuid, uuid, integer,
  text, text, text, text
) from public, anon, authenticated;
grant execute on function public.save_live_agent_config(
  uuid, public.skill_owner_scope, uuid, uuid, integer,
  text, text, text, text
) to service_role;
revoke all on function public.save_live_agent_config(
  uuid, uuid, integer, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.save_live_agent_config(
  uuid, uuid, integer, text, text, text, text
) to service_role;

-- Keep the general draft-save workflow, but remove its obsolete table write.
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
as $body$
declare
  target_agent_id uuid := (draft ->> 'id')::uuid;
  updated_lock_version integer;
  skill_draft jsonb;
  field_draft jsonb;
  scope_draft jsonb;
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
$body$;

revoke all on function public.save_agent_draft(uuid, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_agent_draft(uuid, uuid, integer, jsonb)
  to service_role;

-- This legacy publication path was the remaining database-side Sandbox gate.
drop function if exists public.publish_agent_revision(uuid, uuid, uuid, integer);

-- Remove the mutual FK before dropping either side of the historical graph.
alter table public.agent_test_scenarios
  drop constraint if exists agent_test_scenarios_last_run_fk;

drop table if exists public.sandbox_runs;
drop table if exists public.agent_test_scenarios;
drop type if exists public.run_status;
drop type if exists public.run_target;
