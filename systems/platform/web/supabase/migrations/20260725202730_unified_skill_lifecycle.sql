-- Migration: unified_skill_lifecycle
-- Adds atomic Skill lifecycle management with publication status, archive support,
-- optimistic locking, and immutable package revisions.

-- 1. Create the publication status enum
create type public.skill_publication_status as enum ('published', 'unpublished');

-- 2. Add lifecycle columns to skills table
alter table public.skills
  add column publication_status public.skill_publication_status,
  add column archived_at timestamptz,
  add column lock_version integer not null default 1 check (lock_version > 0);

-- 3. Backfill existing skills: is_active=true → published, false → unpublished
update public.skills
set publication_status =
  case when is_active then 'published'::public.skill_publication_status else 'unpublished'::public.skill_publication_status end;

-- 4. Make publication_status not null now that backfill is complete
alter table public.skills
  alter column publication_status set not null;

-- 5. Create runtime/list indexes
create index skills_institution_lifecycle_idx
  on public.skills (institution_id, publication_status, archived_at)
  include (agent_id, package_revision_id);

create index skills_agent_runtime_idx
  on public.skills (agent_id, publication_status)
  include (package_revision_id)
  where archived_at is null;

-- 6. Immutable package revision triggers
create or replace function public.reject_skill_package_update()
returns trigger as $$
begin
  raise exception 'skill package revisions and files are immutable';
end;
$$ language plpgsql;

create trigger skill_package_revisions_immutable
  before update on public.skill_package_revisions
  for each row execute function public.reject_skill_package_update();

create trigger skill_package_files_immutable
  before update on public.skill_package_files
  for each row execute function public.reject_skill_package_update();

-- 7. Normalize the package schema
-- Drop unique constraint on (package_id, root_checksum)
alter table public.skill_package_revisions
  drop constraint if exists skill_package_revisions_package_id_root_checksum_key;

-- Replace the revision source check
alter table public.skill_package_revisions
  drop constraint if exists skill_package_revisions_source_check;

alter table public.skill_package_revisions
  add constraint skill_package_revisions_source_check
  check (source in ('manual', 'ai', 'upload', 'api', 'import', 'duplicate', 'evaluation', 'migration'));

-- Add unique (id, package_id, institution_id) constraint
alter table public.skill_package_revisions
  add constraint skill_package_revisions_id_package_institution_key
  unique (id, package_id, institution_id);

-- Drop existing FK on skill_packages(skill_id) and recreate as deferrable
alter table public.skill_packages
  drop constraint if exists skill_packages_skill_id_fkey;

alter table public.skill_packages
  drop constraint if exists skill_packages_skill_id_institution_id_fkey;

alter table public.skill_packages
  add constraint skill_packages_skill_id_institution_id_fkey
  foreign key (skill_id, institution_id) references public.skills(id, institution_id)
  on delete cascade deferrable initially deferred;

-- Add pointer constraints on skills table
alter table public.skills
  drop constraint if exists skills_package_id_fkey;

alter table public.skills
  drop constraint if exists skills_package_id_institution_id_fkey;

alter table public.skills
  add constraint skills_package_id_institution_id_fkey
  foreign key (package_id, institution_id) references public.skill_packages(id, institution_id)
  on delete no action deferrable initially deferred;

alter table public.skills
  drop constraint if exists skills_package_revision_id_fkey;

alter table public.skills
  drop constraint if exists skills_package_revision_id_package_institution_fkey;

alter table public.skills
  add constraint skills_package_revision_id_package_institution_fkey
  foreign key (package_revision_id, package_id, institution_id)
  references public.skill_package_revisions(id, package_id, institution_id)
  on delete no action deferrable initially deferred;

-- 8. Audit helper function
create or replace function public.insert_skill_audit(
  p_institution_id uuid,
  p_action text,
  p_actor_id uuid,
  p_skill_id uuid,
  p_metadata jsonb
)
returns void as $$
begin
  insert into public.audit_events (institution_id, action, actor_id, object_id, metadata, result, object_type)
  values (p_institution_id, p_action, p_actor_id, p_skill_id::text, p_metadata, 'success', 'skill');
end;
$$ language plpgsql security definer set search_path = '';

-- 9. RPC: commit_skill_revision
create or replace function public.commit_skill_revision(
  p_actor_id uuid,
  p_institution_id uuid,
  p_agent_id uuid,
  p_skill_id uuid default null,
  p_expected_lock_version integer default 0,
  p_name text default '',
  p_description text default '',
  p_source text default 'manual',
  p_root_checksum text default '',
  p_file_manifest jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_lock_held boolean;
  v_agent_institution uuid;
  v_target_skill_id uuid;
  v_target_publication_status public.skill_publication_status;
  v_package_id uuid;
  v_revision_id uuid;
  v_created boolean;
  v_audit_action text;
  v_file record;
  v_file_manifest_json jsonb;
begin
  -- Resolve actor membership
  select id into v_membership_id
  from public.institution_members
  where user_id = p_actor_id and institution_id = p_institution_id and role = 'admin';
  if not found then
    raise exception 'actor is not an admin of this institution';
  end if;

  -- Lock and validate Agent ownership
  select institution_id into v_agent_institution
  from public.agents
  where id = p_agent_id and institution_id = p_institution_id
  for update;
  if not found then
    raise exception 'agent not found in this institution';
  end if;

  -- Resolve Skill
  if p_skill_id is not null then
    -- Edit existing skill
    select id, publication_status into v_target_skill_id, v_target_publication_status
    from public.skills
    where id = p_skill_id and agent_id = p_agent_id and institution_id = p_institution_id
    for update;
    if not found then
      raise exception 'skill not found';
    end if;
    if v_target_skill_id is null then
      raise exception 'skill not found';
    end if;
    -- Validate lock
    select true into v_lock_held
    from public.skills
    where id = p_skill_id and lock_version = p_expected_lock_version;
    if not found or v_lock_held is not true then
      raise exception 'stale skill lock version';
    end if;
    -- Reuse existing package
    select package_id into v_package_id
    from public.skills
    where id = p_skill_id;
  else
    -- Create new skill as unpublished
    v_target_skill_id := gen_random_uuid();
    v_target_publication_status := 'unpublished';
    v_package_id := gen_random_uuid();
    v_created := true;
    v_audit_action := 'skill.created';
  end if;

  -- Create or reuse package
  if v_created then
    insert into public.skill_packages (id, skill_id, institution_id)
    values (v_package_id, v_target_skill_id, p_institution_id);
  end if;

  -- Create revision
  v_revision_id := gen_random_uuid();
  insert into public.skill_package_revisions (id, package_id, institution_id, root_checksum, source)
  values (v_revision_id, v_package_id, p_institution_id, p_root_checksum, p_source);

  -- Insert files from manifest
  for v_file in select * from jsonb_to_recordset(p_file_manifest) as x(
    path text, mime_type text, byte_size bigint, checksum text, is_text boolean, storage_key text
  )
  loop
    insert into public.skill_package_files (
      id, revision_id, package_id, institution_id, path, mime_type, byte_size, checksum, is_text, storage_key
    ) values (
      gen_random_uuid(), v_revision_id, v_package_id, p_institution_id,
      v_file.path, v_file.mime_type, v_file.byte_size, v_file.checksum, v_file.is_text, v_file.storage_key
    );
  end loop;

  -- Update skill active pointers
  if v_created then
    insert into public.skills (
      id, agent_id, institution_id, name, description, publication_status,
      package_id, package_revision_id, package_root_checksum, lock_version,
      created_by, updated_by, sort_order
    ) values (
      v_target_skill_id, p_agent_id, p_institution_id, p_name, p_description,
      v_target_publication_status, v_package_id, v_revision_id, p_root_checksum, 1,
      p_actor_id, p_actor_id, 0
    );
  else
    update public.skills
    set package_revision_id = v_revision_id,
        package_root_checksum = p_root_checksum,
        name = coalesce(nullif(p_name, ''), name),
        description = coalesce(nullif(p_description, ''), description),
        lock_version = lock_version + 1,
        updated_by = p_actor_id
    where id = v_target_skill_id;
  end if;

  -- Insert audit
  if v_created then
    perform public.insert_skill_audit(
      p_institution_id, 'skill.created', p_actor_id, v_target_skill_id,
      jsonb_build_object(
        'skill_id', v_target_skill_id,
        'revision_id', v_revision_id,
        'publication_status', v_target_publication_status,
        'root_checksum', p_root_checksum,
        'file_count', jsonb_array_length(p_file_manifest)
      )
    );
  else
    perform public.insert_skill_audit(
      p_institution_id, 'skill.saved', p_actor_id, v_target_skill_id,
      jsonb_build_object(
        'skill_id', v_target_skill_id,
        'revision_id', v_revision_id,
        'publication_status', v_target_publication_status,
        'root_checksum', p_root_checksum,
        'file_count', jsonb_array_length(p_file_manifest)
      )
    );
  end if;

  return jsonb_build_object(
    'skill_id', v_target_skill_id,
    'revision_id', v_revision_id,
    'package_id', v_package_id,
    'publication_status', v_target_publication_status,
    'lock_version', case when v_created then 1 else (
      select lock_version from public.skills where id = v_target_skill_id
    ) end
  );
end;
$$;

-- 10. RPC: save_live_agent_config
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

  -- Replace scenarios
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

-- 11. RPC: set_skill_publication
create or replace function public.set_skill_publication(
  p_actor_id uuid,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer,
  p_target_status public.skill_publication_status
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_current_archived_at timestamptz;
  v_audit_action text;
  v_new_lock integer;
begin
  select id into v_membership_id
  from public.institution_members
  where user_id = p_actor_id and institution_id = p_institution_id and role = 'admin';
  if not found then
    raise exception 'actor is not an admin of this institution';
  end if;

  select archived_at into v_current_archived_at
  from public.skills
  where id = p_skill_id and institution_id = p_institution_id
  for update;

  if v_current_archived_at is not null then
    raise exception 'cannot publish an archived skill';
  end if;

  update public.skills
  set publication_status = p_target_status,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_skill_id
    and institution_id = p_institution_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale skill lock version or skill not found';
  end if;

  v_audit_action := case when p_target_status = 'published' then 'skill.published' else 'skill.unpublished' end;

  insert into public.audit_events (institution_id, action, actor_id, metadata, result, object_type, object_id)
  values (p_institution_id, v_audit_action, p_actor_id,
    jsonb_build_object('skill_id', p_skill_id, 'publication_status', p_target_status),
    'success', 'skill', p_skill_id::text);

  return jsonb_build_object('lock_version', v_new_lock, 'publication_status', p_target_status);
end;
$$;

-- 12. RPC: archive_skill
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

-- 13. RPC: restore_skill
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

-- 14. RPC: hard_delete_skill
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

  select s.name, s.publication_status, s.package_id
  into v_skill_name, v_publication_status, v_package_id
  from public.skills s
  where s.id = p_skill_id and s.institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'skill not found';
  end if;

  -- Count revisions
  select count(*) into v_revision_count
  from public.skill_package_revisions
  where package_id = v_package_id and institution_id = p_institution_id;

  -- Collect storage keys as jsonb
  select coalesce(jsonb_agg(f.storage_key) filter (where f.storage_key is not null), '[]'::jsonb) into v_object_keys
  from public.skill_package_files f
  where f.package_id = v_package_id and f.institution_id = p_institution_id;

  -- Create cleanup job
  v_cleanup_job_id := gen_random_uuid();
  insert into public.skill_package_cleanup_jobs (id, institution_id, actor_id, reason, object_keys)
  values (v_cleanup_job_id, p_institution_id, p_actor_id, 'skill_hard_deleted', v_object_keys);

  -- Insert audit before delete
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

  -- Delete skill (cascades to packages, revisions, files via FK)
  delete from public.skill_packages where id = v_package_id and institution_id = p_institution_id;
  delete from public.skills where id = p_skill_id and institution_id = p_institution_id;

  return jsonb_build_object(
    'skill_id', p_skill_id,
    'cleanup_job_id', v_cleanup_job_id,
    'object_keys', coalesce(v_object_keys, '[]'::jsonb)
  );
end;
$$;

-- 15. Grant execution to service_role only
revoke execute on function public.commit_skill_revision from public, anon, authenticated;
revoke execute on function public.save_live_agent_config from public, anon, authenticated;
revoke execute on function public.set_skill_publication from public, anon, authenticated;
revoke execute on function public.archive_skill from public, anon, authenticated;
revoke execute on function public.restore_skill from public, anon, authenticated;
revoke execute on function public.hard_delete_skill from public, anon, authenticated;
revoke execute on function public.insert_skill_audit from public, anon, authenticated;

grant execute on function public.commit_skill_revision to service_role;
grant execute on function public.save_live_agent_config to service_role;
grant execute on function public.set_skill_publication to service_role;
grant execute on function public.archive_skill to service_role;
grant execute on function public.restore_skill to service_role;
grant execute on function public.hard_delete_skill to service_role;
grant execute on function public.insert_skill_audit to service_role;
