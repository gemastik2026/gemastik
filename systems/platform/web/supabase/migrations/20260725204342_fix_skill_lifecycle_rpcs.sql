-- Fix: validate lock_version in hard_delete_skill, add FOR UPDATE to three RPCs,
-- and constrain source enum to spec values only.

-- 1. hard_delete_skill: use p_expected_lock_version
create or replace function public.hard_delete_skill(
  p_actor_id uuid,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_skill_name text;
  v_publication_status public.skill_publication_status;
  v_package_id uuid;
  v_lock_version integer;
  v_revision_count integer;
  v_cleanup_job_id uuid;
  v_object_keys jsonb;
  v_key text;
begin
  select id into v_membership_id
  from public.institution_members
  where user_id = p_actor_id and institution_id = p_institution_id and role = 'admin';
  if not found then
    raise exception 'actor is not an admin of this institution';
  end if;

  select s.name, s.publication_status, s.package_id, s.lock_version
  into v_skill_name, v_publication_status, v_package_id, v_lock_version
  from public.skills s
  where s.id = p_skill_id and s.institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'skill not found';
  end if;

  if v_lock_version != p_expected_lock_version then
    raise exception 'stale skill lock version';
  end if;

  select count(*) into v_revision_count
  from public.skill_package_revisions
  where package_id = v_package_id and institution_id = p_institution_id;

  select coalesce(jsonb_agg(f.storage_key) filter (where f.storage_key is not null), '[]'::jsonb) into v_object_keys
  from public.skill_package_files f
  where f.package_id = v_package_id and f.institution_id = p_institution_id;

  v_cleanup_job_id := gen_random_uuid();
  insert into public.skill_package_cleanup_jobs (id, institution_id, actor_id, reason, object_keys)
  values (v_cleanup_job_id, p_institution_id, p_actor_id, 'skill_hard_deleted', v_object_keys);

  insert into public.audit_events (institution_id, action, actor_id, metadata, result, object_type, object_id)
  values (p_institution_id, 'skill.hard_deleted', p_actor_id,
    jsonb_build_object(
      'skill_id', p_skill_id,
      'name', v_skill_name,
      'prior_publication_status', v_publication_status,
      'revision_count', v_revision_count,
      'cleanup_job_id', v_cleanup_job_id,
      'object_key_count', jsonb_array_length(coalesce(v_object_keys, '[]'::jsonb))
    ),
    'success', 'skill', p_skill_id::text);

  delete from public.skill_packages where id = v_package_id and institution_id = p_institution_id;
  delete from public.skills where id = p_skill_id and institution_id = p_institution_id;

  return jsonb_build_object(
    'skill_id', p_skill_id,
    'cleanup_job_id', v_cleanup_job_id,
    'object_keys', coalesce(v_object_keys, '[]'::jsonb)
  );
end;
$$;

-- 2. save_live_agent_config: acquire FOR UPDATE lock before UPDATE
create or replace function public.save_live_agent_config(
  p_actor_id uuid,
  p_institution_id uuid,
  p_agent_id uuid,
  p_expected_lock_version integer,
  p_name text,
  p_description text,
  p_instructions text,
  p_fallback_message text,
  p_scenarios jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_scenario record;
  v_new_lock integer;
begin
  select id into v_membership_id
  from public.institution_members
  where user_id = p_actor_id and institution_id = p_institution_id and role = 'admin';
  if not found then
    raise exception 'actor is not an admin of this institution';
  end if;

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

  delete from public.agent_test_scenarios
  where agent_id = p_agent_id and institution_id = p_institution_id;

  for v_scenario in select * from jsonb_to_recordset(p_scenarios) as x(
    id uuid, name text, input text, required boolean, sort_order integer,
    assertions jsonb
  )
  loop
    insert into public.agent_test_scenarios (
      id, agent_id, institution_id, name, input, required, sort_order, assertions
    ) values (
      v_scenario.id, p_agent_id, p_institution_id,
      v_scenario.name, v_scenario.input, v_scenario.required, v_scenario.sort_order,
      v_scenario.assertions
    );
  end loop;

  insert into public.audit_events (institution_id, action, actor_id, metadata, result, object_type, object_id)
  values (p_institution_id, 'agent.saved', p_actor_id,
    jsonb_build_object('agent_id', p_agent_id, 'lock_version', v_new_lock),
    'success', 'agent', p_agent_id::text);

  return jsonb_build_object('lock_version', v_new_lock);
end;
$$;

-- 3. archive_skill: acquire FOR UPDATE lock before UPDATE
create or replace function public.archive_skill(
  p_actor_id uuid,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_new_lock integer;
begin
  select id into v_membership_id
  from public.institution_members
  where user_id = p_actor_id and institution_id = p_institution_id and role = 'admin';
  if not found then
    raise exception 'actor is not an admin of this institution';
  end if;

  perform id from public.skills
  where id = p_skill_id and institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'skill not found';
  end if;

  update public.skills
  set publication_status = 'unpublished',
      archived_at = clock_timestamp(),
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_skill_id
    and institution_id = p_institution_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale skill lock version or skill not found';
  end if;

  insert into public.audit_events (institution_id, action, actor_id, metadata, result, object_type, object_id)
  values (p_institution_id, 'skill.archived', p_actor_id,
    jsonb_build_object('skill_id', p_skill_id),
    'success', 'skill', p_skill_id::text);

  return jsonb_build_object('lock_version', v_new_lock);
end;
$$;

-- 4. restore_skill: acquire FOR UPDATE lock before UPDATE
create or replace function public.restore_skill(
  p_actor_id uuid,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_new_lock integer;
begin
  select id into v_membership_id
  from public.institution_members
  where user_id = p_actor_id and institution_id = p_institution_id and role = 'admin';
  if not found then
    raise exception 'actor is not an admin of this institution';
  end if;

  perform id from public.skills
  where id = p_skill_id and institution_id = p_institution_id
    and archived_at is not null
  for update;

  if not found then
    raise exception 'skill not found or skill is not archived';
  end if;

  update public.skills
  set archived_at = null,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_skill_id
    and institution_id = p_institution_id
    and lock_version = p_expected_lock_version
    and archived_at is not null
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale lock, skill not found, or skill is not archived';
  end if;

  insert into public.audit_events (institution_id, action, actor_id, metadata, result, object_type, object_id)
  values (p_institution_id, 'skill.restored', p_actor_id,
    jsonb_build_object('skill_id', p_skill_id),
    'success', 'skill', p_skill_id::text);

  return jsonb_build_object('lock_version', v_new_lock);
end;
$$;

-- 5. Fix source check constraint: remove 'upload' and 'api'
alter table public.skill_package_revisions
  drop constraint if exists skill_package_revisions_source_check;

alter table public.skill_package_revisions
  add constraint skill_package_revisions_source_check
  check (source in ('manual', 'ai', 'import', 'duplicate', 'evaluation', 'migration'));
