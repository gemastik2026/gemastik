-- Platform Central Skills and MCP Scope Migration
--
-- Adds ownership columns, lifecycle authorization, RLS, Storage policies,
-- and qualified-name guarantees for the platform-wide resource model.

-- =========================================================================
-- Phase 1: Safe column additions and FK drops
-- =========================================================================

-- Add owner_scope to mcp_connections (nullable initially for backfill)
alter table public.mcp_connections
  add column if not exists owner_scope public.skill_owner_scope;

-- Add qualified_name to mcp_tools (nullable initially for backfill)
alter table public.mcp_tools
  add column if not exists qualified_name text;

-- Drop composite foreign keys that include institution_id before schema changes
alter table public.mcp_tools
  drop constraint if exists mcp_tools_connection_id_institution_id_fkey;

alter table public.mcp_mutation_idempotency
  drop constraint if exists mcp_mutation_idempotency_tool_id_institution_id_fkey;

-- Drop problematic unique constraints
alter table public.mcp_connections
  drop constraint if exists mcp_connections_id_institution_id_key;

-- =========================================================================
-- Phase 2: Backfill ownership and qualified names
-- =========================================================================

-- Backfill owner_scope: existing rows are all institution-owned
update public.mcp_connections
set owner_scope = 'institution'
where owner_scope is null;

-- Backfill qualified_name for mcp_tools using connection + institution slug
do $backfill$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mcp_tools'
      and column_name = 'institution_id'
  ) then
    update public.mcp_tools as tool
    set qualified_name = institution.slug || '/' || tool.name
    from public.mcp_connections as connection
    join public.institutions as institution
      on institution.id = connection.institution_id
    where connection.id = tool.connection_id
      and tool.qualified_name is null;
  end if;
end;
$backfill$;

-- =========================================================================
-- Phase 3: Column nullability, constraints, and column removal
-- =========================================================================

alter table public.mcp_connections
  alter column owner_scope set not null,
  alter column institution_id drop not null,
  drop constraint if exists mcp_connections_owner_shape_check,
  add constraint mcp_connections_owner_shape_check check (
    (owner_scope = 'platform' and institution_id is null)
    or
    (owner_scope = 'institution' and institution_id is not null)
  );

alter table public.mcp_tools
  alter column qualified_name set not null;

-- Remove institution_id from mcp_tools
do $remove_column$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'mcp_tools'
      and column_name = 'institution_id'
  ) then
    -- Drop any remaining FKs referencing mcp_tools.institution_id
    begin
      alter table public.mcp_document_policy_mappings
        drop constraint if exists mcp_document_policy_mappings_tool_id_institution_id_fkey;
    exception when others then null;
    end;
    begin
      alter table public.mcp_tool_access_policies
        drop constraint if exists mcp_tool_access_policies_tool_id_fkey;
    exception when others then null;
    end;

    drop policy if exists mcp_tools_tenant_select on public.mcp_tools;

    alter table public.mcp_tools drop column institution_id;
  end if;
end;
$remove_column$;

-- Relax audit_events institution_scope_check to allow platform operations
alter table public.audit_events
  drop constraint if exists audit_events_institution_scope_check,
  add constraint audit_events_institution_scope_check check (
    (institution_id is not null)
    or
    (action = 'institution.created' and result = 'failure' and object_type = 'institution')
    or
    (metadata ? 'owner_scope' and metadata->>'owner_scope' = 'platform')
  );

-- =========================================================================
-- Phase 4: New foreign keys and indexes
-- =========================================================================

-- Simple FK: mcp_tools -> mcp_connections (by id only)
alter table public.mcp_tools
  drop constraint if exists mcp_tools_connection_id_fkey,
  add constraint mcp_tools_connection_id_fkey
    foreign key (connection_id)
    references public.mcp_connections(id)
    on delete cascade;

-- Simple FK: mcp_mutation_idempotency -> mcp_tools (by id only)
alter table public.mcp_mutation_idempotency
  drop constraint if exists mcp_mutation_idempotency_tool_id_fkey,
  add constraint mcp_mutation_idempotency_tool_id_fkey
    foreign key (tool_id)
    references public.mcp_tools(id)
    on delete cascade;

-- Read mcp_tool_access_policies FK
do $readd_policy_fk$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'mcp_tool_access_policies_tool_id_fkey'
      and conrelid = 'public.mcp_tool_access_policies'::regclass
  ) then
    alter table public.mcp_tool_access_policies
      add constraint mcp_tool_access_policies_tool_id_fkey
        foreign key (tool_id)
        references public.mcp_tools(id)
        on delete cascade;
  end if;
end;
$readd_policy_fk$;

-- Unique partial index: active qualified names must be globally unique
create unique index if not exists mcp_tools_active_qualified_name_key
  on public.mcp_tools (qualified_name)
  where is_active;

-- Scope-aware unique connection names
create unique index if not exists mcp_connections_platform_name_key
  on public.mcp_connections (lower(name))
  where owner_scope = 'platform';

create unique index if not exists mcp_connections_institution_name_key
  on public.mcp_connections (institution_id, lower(name))
  where owner_scope = 'institution';

-- Drop old case-sensitive (institution_id, name) unique constraint now that
-- the two scope-specific partial indexes exist
alter table public.mcp_connections
  drop constraint if exists mcp_connections_institution_id_name_key;

-- Index for scoped MCP connection queries
create index if not exists mcp_connections_owner_scope_idx
  on public.mcp_connections (owner_scope);

-- =========================================================================
-- Phase 5: Triggers
-- =========================================================================

-- Reject moving a tool between connections after insert
create or replace function public.reject_mcp_tool_connection_move()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.connection_id is distinct from new.connection_id then
    raise exception using errcode = 'P0001', message = 'MCP_TOOL_CONNECTION_IMMUTABLE';
  end if;
  return new;
end;
$$;

drop trigger if exists mcp_tools_connection_immutable on public.mcp_tools;
create trigger mcp_tools_connection_immutable
  before update on public.mcp_tools
  for each row
  execute function public.reject_mcp_tool_connection_move();

-- =========================================================================
-- Phase 6: Authorization helper
-- =========================================================================

create or replace function private.assert_resource_admin(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is distinct from p_actor_id then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;

  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1
      from public.profiles profile
      where profile.id = p_actor_id
        and profile.global_role = 'platform_admin'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  elsif p_institution_id is null or not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = p_actor_id
      and member.institution_id = p_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
end;
$$;

revoke all on function private.assert_resource_admin(uuid, public.skill_owner_scope, uuid) from public, anon, authenticated;
grant execute on function private.assert_resource_admin(uuid, public.skill_owner_scope, uuid) to service_role;

-- =========================================================================
-- Phase 7: Rewrite Skill lifecycle RPCs with scope authorization
-- =========================================================================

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
    and skill.institution_id is not distinct from p_institution_id
  for update;

  if found then
    if v_current_lock <> p_expected_lock_version then
      raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
    end if;
  else
    if exists (
      select 1 from public.skills skill where skill.id = v_skill_id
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
    updated_by = p_actor_id, updated_at = now();

  insert into public.skill_package_revisions (
    id, package_id, institution_id, revision_number, created_by
  ) values (
    v_revision_id, v_package_id, p_institution_id, 1, p_actor_id
  );

  for v_file in
    select
      item ->> 'path' as path,
      item ->> 'checksum' as checksum,
      item ->> 'storage_key' as storage_key
    from jsonb_array_elements(p_file_manifest) item
  loop
    insert into public.skill_package_files (
      revision_id, package_id, institution_id, path, checksum, storage_key
    ) values (
      v_revision_id, v_package_id, p_institution_id,
      v_file.path, v_file.checksum, v_file.storage_key
    );
  end loop;

  update public.skills
  set name = trim(p_name),
      description = trim(p_description),
      instructions = trim(p_instructions),
      package_revision_id = v_revision_id,
      package_root_checksum = p_root_checksum,
      lock_version = lock_version + 1,
      updated_at = now()
  where id = v_skill_id
    and agent_id = p_agent_id
    and institution_id is not distinct from p_institution_id
  returning lock_version into v_new_lock;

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
    'lock_version', v_new_lock
  );
end;
$body$;

create or replace function public.save_live_agent_config(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_agent_id uuid,
  p_expected_lock_version integer,
  p_name text,
  p_description text,
  p_instructions text,
  p_fallback_message text,
  p_scenarios jsonb default '[]'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_scenario record;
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

  delete from public.agent_test_scenarios
  where agent_id = p_agent_id;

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

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'agent.saved', 'agent', p_agent_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'lock_version', v_new_lock
    )
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$body$;

create or replace function public.set_skill_publication(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer,
  p_target_status public.skill_publication_status
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_revision_id uuid;
  v_archived_at timestamptz;
  v_new_lock integer;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  update public.skills
  set publication_status = p_target_status,
      lock_version = lock_version + 1,
      updated_at = now()
  where id = p_skill_id
    and institution_id is not distinct from p_institution_id
    and lock_version = p_expected_lock_version
    and archived_at is null
  returning package_revision_id, archived_at, lock_version
  into v_revision_id, v_archived_at, v_new_lock;

  if not found then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id,
    case when p_target_status = 'published' then 'skill.published' else 'skill.unpublished' end,
    'skill', p_skill_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'publication_status', p_target_status
    )
  );

  return jsonb_build_object(
    'skill_id', p_skill_id,
    'active_package_revision_id', v_revision_id,
    'publication_status', p_target_status,
    'archived_at', v_archived_at,
    'lock_version', v_new_lock
  );
end;
$body$;

create or replace function public.archive_skill(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_new_lock integer;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  perform id from public.skills
  where id = p_skill_id
    and institution_id is not distinct from p_institution_id
  for update;

  if not found then
    raise exception 'skill not found';
  end if;

  update public.skills
  set publication_status = 'unpublished',
      archived_at = now(),
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_skill_id
    and institution_id is not distinct from p_institution_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale skill lock version or skill not found';
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'skill.archived', 'skill', p_skill_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'skill_id', p_skill_id
    )
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$body$;

create or replace function public.restore_skill(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_new_lock integer;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  perform id from public.skills
  where id = p_skill_id
    and institution_id is not distinct from p_institution_id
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
    and institution_id is not distinct from p_institution_id
    and lock_version = p_expected_lock_version
    and archived_at is not null
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale lock, skill not found, or skill is not archived';
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'skill.restored', 'skill', p_skill_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'skill_id', p_skill_id
    )
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$body$;

create or replace function public.hard_delete_skill(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_skill_name text;
  v_publication_status public.skill_publication_status;
  v_package_id uuid;
  v_lock_version integer;
  v_revision_count integer;
  v_cleanup_job_id uuid;
  v_object_keys jsonb;
  v_key text;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  select s.name, s.publication_status, s.package_id, s.lock_version
  into v_skill_name, v_publication_status, v_package_id, v_lock_version
  from public.skills s
  where s.id = p_skill_id
    and s.institution_id is not distinct from p_institution_id
  for update;

  if not found then
    raise exception 'skill not found';
  end if;

  if v_lock_version != p_expected_lock_version then
    raise exception 'stale skill lock version';
  end if;

  select count(*) into v_revision_count
  from public.skill_package_revisions
  where package_id = v_package_id
    and institution_id is not distinct from p_institution_id;

  select coalesce(jsonb_agg(f.storage_key) filter (where f.storage_key is not null), '[]'::jsonb) into v_object_keys
  from public.skill_package_files f
  where f.package_id = v_package_id
    and f.institution_id is not distinct from p_institution_id;

  v_cleanup_job_id := gen_random_uuid();
  insert into public.skill_package_cleanup_jobs (id, institution_id, actor_id, reason, object_keys)
  values (v_cleanup_job_id, p_institution_id, p_actor_id, 'skill_hard_deleted', v_object_keys);

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'skill.hard_deleted', 'skill', p_skill_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'skill_id', p_skill_id,
      'name', v_skill_name,
      'prior_publication_status', v_publication_status,
      'revision_count', v_revision_count,
      'cleanup_job_id', v_cleanup_job_id,
      'object_key_count', jsonb_array_length(coalesce(v_object_keys, '[]'::jsonb))
    )
  );

  delete from public.skill_packages where id = v_package_id
    and institution_id is not distinct from p_institution_id;
  delete from public.skills where id = p_skill_id
    and institution_id is not distinct from p_institution_id;

  return jsonb_build_object(
    'skill_id', p_skill_id,
    'cleanup_job_id', v_cleanup_job_id,
    'object_keys', coalesce(v_object_keys, '[]'::jsonb)
  );
end;
$body$;

-- Update insert_skill_audit to accept scope metadata
create or replace function public.insert_skill_audit(
  p_institution_id uuid,
  p_action text,
  p_actor_id uuid,
  p_skill_id uuid,
  p_metadata jsonb default '{}'::jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, p_action, 'skill', p_skill_id::text, 'success',
    p_metadata
  );
end;
$body$;

-- =========================================================================
-- Phase 8: MCP lifecycle RPCs with scope authorization
-- =========================================================================

create or replace function public.create_mcp_connection(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_name text,
  p_endpoint text,
  p_reference_adapter boolean default false,
  p_auth_type public.mcp_auth_type default 'none',
  p_encrypted_credential bytea default null,
  p_credential_iv bytea default null,
  p_credential_tag bytea default null
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_connection_id uuid;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  v_connection_id := gen_random_uuid();

  insert into public.mcp_connections (
    id, owner_scope, institution_id, name, endpoint,
    reference_adapter, auth_type,
    encrypted_credential, credential_iv, credential_tag,
    created_by
  ) values (
    v_connection_id, p_owner_scope, p_institution_id,
    btrim(p_name), p_endpoint,
    coalesce(p_reference_adapter, false), p_auth_type,
    p_encrypted_credential, p_credential_iv, p_credential_tag,
    p_actor_id
  );

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'mcp.connection_created', 'mcp_connection',
    v_connection_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'name', btrim(p_name)
    )
  );

  return v_connection_id;
end;
$body$;

create or replace function public.update_mcp_connection(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_connection_id uuid,
  p_new_name text,
  p_new_endpoint text,
  p_new_reference_adapter boolean,
  p_new_auth_type public.mcp_auth_type,
  p_replace_credential boolean,
  p_new_encrypted_credential bytea,
  p_new_credential_iv bytea,
  p_new_credential_tag bytea
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  credential_exists boolean;
  v_owner_scope public.skill_owner_scope;
  v_institution_id uuid;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  select connection.owner_scope, connection.institution_id
  into v_owner_scope, v_institution_id
  from public.mcp_connections connection
  where connection.id = p_connection_id
  for update;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;

  if v_owner_scope is distinct from p_owner_scope
    or v_institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  select connection.encrypted_credential is not null
  into credential_exists
  from public.mcp_connections connection
  where connection.id = p_connection_id;

  if p_new_auth_type = 'bearer_token' and not (
    (p_replace_credential and octet_length(p_new_encrypted_credential) > 0 and octet_length(p_new_credential_iv) > 0 and octet_length(p_new_credential_tag) > 0)
    or (not p_replace_credential and credential_exists)
  ) then
    raise exception 'MCP_CREDENTIAL_REQUIRED';
  end if;

  update public.mcp_connections connection
  set name = btrim(p_new_name),
      endpoint = p_new_endpoint,
      reference_adapter = p_new_reference_adapter,
      auth_type = p_new_auth_type,
      encrypted_credential = case when p_replace_credential then nullif(p_new_encrypted_credential, '\x'::bytea) else connection.encrypted_credential end,
      credential_iv = case when p_replace_credential then nullif(p_new_credential_iv, '\x'::bytea) else connection.credential_iv end,
      credential_tag = case when p_replace_credential then nullif(p_new_credential_tag, '\x'::bytea) else connection.credential_tag end,
      status = 'unknown',
      health_metadata = jsonb_build_object('reason', 'connection_changed'),
      last_checked_at = null,
      updated_at = now()
  where connection.id = p_connection_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'mcp.connection_updated', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'name', btrim(p_new_name)
    )
  );

  return p_connection_id;
end;
$body$;

create or replace function public.delete_mcp_connection(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_connection_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_owner_scope public.skill_owner_scope;
  v_institution_id uuid;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  select connection.owner_scope, connection.institution_id
  into v_owner_scope, v_institution_id
  from public.mcp_connections connection
  where connection.id = p_connection_id
  for update;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;

  if v_owner_scope is distinct from p_owner_scope
    or v_institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  delete from public.mcp_connections where id = p_connection_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'mcp.connection_deleted', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object('owner_scope', p_owner_scope::text)
  );
end;
$body$;

create or replace function public.set_mcp_tool_active(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_connection_id uuid,
  p_tool_id uuid,
  p_is_active boolean
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_conn_owner_scope public.skill_owner_scope;
  v_conn_institution_id uuid;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  select connection.owner_scope, connection.institution_id
  into v_conn_owner_scope, v_conn_institution_id
  from public.mcp_connections connection
  where connection.id = p_connection_id;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;

  if v_conn_owner_scope is distinct from p_owner_scope
    or v_conn_institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  update public.mcp_tools
  set is_active = p_is_active
  where id = p_tool_id
    and connection_id = p_connection_id;
end;
$body$;

create or replace function public.replace_mcp_discovery(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_connection_id uuid,
  p_tools jsonb,
  p_health jsonb
) returns integer
language plpgsql
security definer
set search_path = ''
as $body$
declare
  next_revision integer;
  inserted_tool_count integer;
  v_owner_scope public.skill_owner_scope;
  v_institution_id uuid;
  v_qualified_name text;
  v_slug text;
begin
  if p_tools is null
    or jsonb_typeof(p_tools) <> 'array'
    or p_health is null
    or jsonb_typeof(p_health) <> 'object'
    or jsonb_array_length(p_tools) > 100
    or octet_length(p_health::text) > 32768
  then
    raise exception 'invalid discovery payload';
  end if;

  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  select connection.owner_scope, connection.institution_id
  into v_owner_scope, v_institution_id
  from public.mcp_connections connection
  where connection.id = p_connection_id
  for update;

  if not found then
    raise exception 'MCP connection not found';
  end if;

  if v_owner_scope is distinct from p_owner_scope
    or v_institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  -- Compute qualified name prefix
  if p_owner_scope = 'platform' then
    v_slug := 'platform';
  else
    select institution.slug::text into v_slug
    from public.institutions institution
    where institution.id = p_institution_id;
    if v_slug is null then
      raise exception using errcode = 'P0002', message = 'MCP_INSTITUTION_NOT_FOUND';
    end if;
  end if;

  select connection.discovery_revision + 1
  into next_revision
  from public.mcp_connections as connection
  where connection.id = p_connection_id;

  if next_revision is null then
    raise exception 'MCP connection not found';
  end if;

  update public.mcp_tools as existing_tool
  set is_active = false
  where existing_tool.connection_id = p_connection_id
    and existing_tool.is_active;

  insert into public.mcp_tools (
    connection_id, name, qualified_name, description, input_schema,
    capability_metadata, discovery_revision, is_active
  )
  select
    p_connection_id,
    discovered.item->>'name',
    (coalesce(v_slug, 'platform') || '/' || (discovered.item->>'name')),
    coalesce(discovered.item->>'description', ''),
    coalesce(discovered.item->'inputSchema', '{}'::jsonb),
    coalesce(discovered.item->'capabilityMetadata', '{}'::jsonb),
    next_revision,
    true
  from jsonb_array_elements(p_tools) as discovered(item)
  where jsonb_typeof(discovered.item) = 'object'
    and coalesce(discovered.item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$'
    and char_length(coalesce(discovered.item->>'description', '')) <= 2000
    and octet_length(discovered.item::text) <= 65536
    and jsonb_typeof(coalesce(discovered.item->'inputSchema', '{}'::jsonb)) = 'object'
    and jsonb_typeof(coalesce(discovered.item->'capabilityMetadata', '{}'::jsonb)) = 'object';

  get diagnostics inserted_tool_count = row_count;
  if inserted_tool_count <> jsonb_array_length(p_tools) then
    raise exception 'invalid discovery tool payload';
  end if;

  update public.mcp_connections as connection
  set discovery_revision = next_revision,
      status = 'healthy',
      health_metadata = p_health,
      last_checked_at = now(),
      updated_at = now()
  where connection.id = p_connection_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'mcp.tools_discovered', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'revision', next_revision,
      'toolCount', inserted_tool_count
    )
  );

  return next_revision;
end;
$body$;

create or replace function public.record_mcp_health(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_connection_id uuid,
  p_status public.connection_status,
  p_health_metadata jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_owner_scope public.skill_owner_scope;
  v_institution_id uuid;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  select connection.owner_scope, connection.institution_id
  into v_owner_scope, v_institution_id
  from public.mcp_connections connection
  where connection.id = p_connection_id;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;

  if v_owner_scope is distinct from p_owner_scope
    or v_institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  update public.mcp_connections
  set status = p_status,
      health_metadata = coalesce(p_health_metadata, '{}'::jsonb),
      last_checked_at = now(),
      updated_at = now()
  where id = p_connection_id;
end;
$body$;

-- =========================================================================
-- Phase 9: Authorization and grant cleanup
-- =========================================================================

-- Revoke old signatures from public/anonymous access
do $revoke_old$
declare
  r record;
begin
  for r in
    select p.proname,
      pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'archive_skill', 'restore_skill', 'hard_delete_skill',
        'set_skill_publication', 'save_live_agent_config',
        'update_mcp_connection', 'replace_mcp_discovery'
      )
  loop
    execute format(
      'revoke execute on function public.%I(%s) from public, anon, authenticated',
      r.proname, r.args
    );
    execute format(
      'grant execute on function public.%I(%s) to service_role',
      r.proname, r.args
    );
  end loop;
end;
$revoke_old$;

-- Grant new RPCs to service_role only
do $grant_new$
declare
  r record;
begin
  for r in
    select p.proname,
      pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'create_mcp_connection', 'delete_mcp_connection',
        'set_mcp_tool_active', 'record_mcp_health'
      )
  loop
    execute format(
      'revoke all on function public.%I(%s) from public, anon, authenticated',
      r.proname, r.args
    );
    execute format(
      'grant all on function public.%I(%s) to service_role',
      r.proname, r.args
    );
  end loop;
end;
$grant_new$;

-- =========================================================================
-- Phase 10: RLS policies for MCP tables
-- =========================================================================

-- Helper: platform admin check for RLS policies
create or replace function private.rls_is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.global_role = 'platform_admin'
      and p.disabled_at is null
  );
$$;

revoke all on function private.rls_is_platform_admin() from public, anon, authenticated;
grant execute on function private.rls_is_platform_admin() to authenticated;

-- mcp_connections RLS
drop policy if exists mcp_connections_platform_select on public.mcp_connections;
drop policy if exists mcp_connections_institution_select on public.mcp_connections;
drop policy if exists mcp_connections_tenant_select on public.mcp_connections;

create policy mcp_connections_platform_select
  on public.mcp_connections
  for select
  to authenticated
  using (
    owner_scope = 'platform'
    and private.rls_is_platform_admin()
  );

create policy mcp_connections_institution_select
  on public.mcp_connections
  for select
  to authenticated
  using (
    owner_scope = 'institution'
    and institution_id is not null
    and private.is_active_institution_member(institution_id)
  );

-- mcp_tools RLS (read through connection scope)
drop policy if exists mcp_tools_platform_select on public.mcp_tools;
drop policy if exists mcp_tools_institution_select on public.mcp_tools;

create policy mcp_tools_platform_select
  on public.mcp_tools
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.mcp_connections connection
      where connection.id = mcp_tools.connection_id
        and connection.owner_scope = 'platform'
        and private.rls_is_platform_admin()
    )
  );

create policy mcp_tools_institution_select
  on public.mcp_tools
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.mcp_connections connection
      where connection.id = mcp_tools.connection_id
        and connection.owner_scope = 'institution'
        and connection.institution_id is not null
        and private.is_active_institution_member(connection.institution_id)
    )
  );

-- =========================================================================
-- Phase 11: Storage policies for skill-packages bucket
-- =========================================================================

do $storage_policies$
declare
  v_bucket_id text := 'skill-packages';
  v_exists boolean;
begin
  -- Platform admin: full access to platform/ path
  select exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'skill_packages_platform_all'
  ) into v_exists;

  if not v_exists then
    execute format($policy$
      create policy skill_packages_platform_all
        on storage.objects
        for all
        to authenticated
        using (
          bucket_id = %L
          and (storage.foldername(name))[1] = 'platform'
          and private.rls_is_platform_admin()
        )
        with check (
          bucket_id = %L
          and (storage.foldername(name))[1] = 'platform'
          and private.rls_is_platform_admin()
        )
    $policy$, v_bucket_id, v_bucket_id);
  end if;

  -- Institution admin: full access to their institution's path
  select exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'skill_packages_institution_all'
  ) into v_exists;

  if not v_exists then
    execute format($policy$
      create policy skill_packages_institution_all
        on storage.objects
        for all
        to authenticated
        using (
          bucket_id = %L
          and (storage.foldername(name))[1] <> 'platform'
          and private.is_active_institution_member(
            (storage.foldername(name))[1]::uuid
          )
        )
        with check (
          bucket_id = %L
          and (storage.foldername(name))[1] <> 'platform'
          and private.is_active_institution_member(
            (storage.foldername(name))[1]::uuid
          )
        )
    $policy$, v_bucket_id, v_bucket_id);
  end if;
end;
$storage_policies$;

-- =========================================================================
-- Phase 12: Platform namespace reservation
-- =========================================================================

-- Reserve 'platform' from institution slugs
alter table public.institutions
  drop constraint if exists institutions_slug_platform_reserved,
  add constraint institutions_slug_platform_reserved
    check (slug::text <> 'platform');

-- =========================================================================
-- Phase 13: Institution slug update trigger
-- =========================================================================

create or replace function public.recompute_mcp_tool_qualified_names()
returns trigger
language plpgsql
set search_path = ''
as $body$
begin
  if old.slug::text is distinct from new.slug::text then
    update public.mcp_tools tool
    set qualified_name = new.slug::text || '/' || tool.name
    from public.mcp_connections connection
    where connection.id = tool.connection_id
      and connection.institution_id = new.id;
  end if;
  return new;
end;
$body$;

drop trigger if exists institutions_slug_update_mcp_tools on public.institutions;
create trigger institutions_slug_update_mcp_tools
  after update of slug on public.institutions
  for each row
  execute function public.recompute_mcp_tool_qualified_names();

-- =========================================================================
-- Phase 14: Cleanup job support functions
-- =========================================================================

drop function if exists public.claim_skill_package_cleanup_jobs(integer);

create or replace function public.claim_skill_package_cleanup_jobs(
  p_max_jobs integer default 10
) returns table (
  id uuid,
  institution_id uuid,
  actor_id uuid,
  reason text,
  object_keys jsonb
)
language plpgsql
security definer
set search_path = ''
as $body$
begin
  return query
  update public.skill_package_cleanup_jobs job
  set lease_owner = coalesce(pg_backend_pid()::text, 'unknown'),
      lease_expires_at = now() + interval '5 minutes'
  where job.id = (
    select job2.id
    from public.skill_package_cleanup_jobs job2
    where job2.lease_expires_at is null
       or job2.lease_expires_at <= now()
    order by job2.created_at
    limit 1
    for update skip locked
  )
  returning
    job.id,
    job.institution_id,
    job.actor_id,
    job.reason,
    job.object_keys;
end;
$body$;

revoke all on function public.claim_skill_package_cleanup_jobs(integer)
  from public, anon, authenticated;
grant execute on function public.claim_skill_package_cleanup_jobs(integer)
  to service_role;

create or replace function public.cleanup_expired_skill_package_uploads()
returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  delete from public.skill_package_upload_files
  where upload_id in (
    select id
    from public.skill_package_uploads
    where created_at < now() - interval '24 hours'
      and completed_at is null
  );

  delete from public.skill_package_uploads
  where created_at < now() - interval '24 hours'
    and completed_at is null;
end;
$body$;

-- =========================================================================
-- Phase 15: Service role grant for all base tables
-- =========================================================================

grant all on table public.mcp_connections to service_role;
grant all on table public.mcp_tools to service_role;
