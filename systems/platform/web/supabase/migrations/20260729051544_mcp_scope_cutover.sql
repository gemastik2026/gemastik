-- Scoped recovery migration for deployments that have the legacy,
-- institution-only MCP schema but already run the scope-aware application.

alter table public.mcp_connections
  add column if not exists owner_scope public.skill_owner_scope;

alter table public.mcp_tools
  add column if not exists qualified_name text;

update public.mcp_connections
set owner_scope = 'institution'
where owner_scope is null;

update public.mcp_tools as tool
set qualified_name = institution.slug::text || '/' || tool.name
from public.mcp_connections as connection
join public.institutions as institution
  on institution.id = connection.institution_id
where connection.id = tool.connection_id
  and tool.qualified_name is null;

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

drop policy if exists mcp_tools_tenant_select on public.mcp_tools;
drop policy if exists mcp_tools_platform_select on public.mcp_tools;
drop policy if exists mcp_tools_institution_select on public.mcp_tools;

alter table public.mcp_tools
  drop constraint if exists mcp_tools_connection_id_institution_id_fkey;

alter table public.mcp_mutation_idempotency
  drop constraint if exists mcp_mutation_idempotency_tool_id_institution_id_fkey;

alter table public.mcp_connections
  drop constraint if exists mcp_connections_id_institution_id_key;

alter table public.mcp_tools
  drop column if exists institution_id;

alter table public.mcp_tools
  drop constraint if exists mcp_tools_connection_id_fkey,
  add constraint mcp_tools_connection_id_fkey
    foreign key (connection_id)
    references public.mcp_connections(id)
    on delete cascade;

alter table public.mcp_mutation_idempotency
  drop constraint if exists mcp_mutation_idempotency_tool_id_fkey,
  add constraint mcp_mutation_idempotency_tool_id_fkey
    foreign key (tool_id)
    references public.mcp_tools(id)
    on delete cascade;

create unique index if not exists mcp_tools_active_qualified_name_key
  on public.mcp_tools (qualified_name)
  where is_active;

create unique index if not exists mcp_connections_platform_name_key
  on public.mcp_connections (lower(name))
  where owner_scope = 'platform';

create unique index if not exists mcp_connections_institution_name_key
  on public.mcp_connections (institution_id, lower(name))
  where owner_scope = 'institution';

alter table public.mcp_connections
  drop constraint if exists mcp_connections_institution_id_name_key;

create index if not exists mcp_connections_owner_scope_idx
  on public.mcp_connections (owner_scope);

alter table public.audit_events
  drop constraint if exists audit_events_institution_scope_check,
  add constraint audit_events_institution_scope_check check (
    institution_id is not null
    or (
      action = 'institution.created'
      and result = 'failure'
      and object_type = 'institution'
    )
    or (
      metadata ? 'owner_scope'
      and metadata->>'owner_scope' = 'platform'
    )
  );

create or replace function private.assert_mcp_resource_admin(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1
      from public.profiles profile
      where profile.id = p_actor_id
        and profile.global_role = 'platform_admin'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'MCP_SCOPE_FORBIDDEN';
    end if;
  elsif p_institution_id is null or not exists (
    select 1
    from public.institution_members member
    join public.institutions institution
      on institution.id = member.institution_id
    join public.profiles profile
      on profile.id = member.user_id
    where member.user_id = p_actor_id
      and member.institution_id = p_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_FORBIDDEN';
  end if;
end;
$$;

revoke all on function private.assert_mcp_resource_admin(
  uuid, public.skill_owner_scope, uuid
) from public, anon, authenticated;
grant execute on function private.assert_mcp_resource_admin(
  uuid, public.skill_owner_scope, uuid
) to service_role;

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
as $$
declare
  v_connection_id uuid := gen_random_uuid();
begin
  perform private.assert_mcp_resource_admin(
    p_actor_id, p_owner_scope, p_institution_id
  );

  insert into public.mcp_connections (
    id, owner_scope, institution_id, name, endpoint,
    reference_adapter, auth_type,
    encrypted_credential, credential_iv, credential_tag, created_by
  ) values (
    v_connection_id, p_owner_scope, p_institution_id,
    btrim(p_name), p_endpoint,
    coalesce(p_reference_adapter, false), p_auth_type,
    p_encrypted_credential, p_credential_iv, p_credential_tag, p_actor_id
  );

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'mcp.connection_created', 'mcp_connection',
    v_connection_id::text, 'success',
    jsonb_build_object('owner_scope', p_owner_scope::text, 'name', btrim(p_name))
  );

  return v_connection_id;
end;
$$;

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
as $$
declare
  v_connection public.mcp_connections%rowtype;
begin
  perform private.assert_mcp_resource_admin(
    p_actor_id, p_owner_scope, p_institution_id
  );

  select * into v_connection
  from public.mcp_connections
  where id = p_connection_id
  for update;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;
  if v_connection.owner_scope is distinct from p_owner_scope
    or v_connection.institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;
  if p_new_auth_type = 'bearer_token' and not (
    (
      p_replace_credential
      and octet_length(p_new_encrypted_credential) > 0
      and octet_length(p_new_credential_iv) > 0
      and octet_length(p_new_credential_tag) > 0
    )
    or (
      not p_replace_credential
      and v_connection.encrypted_credential is not null
    )
  ) then
    raise exception 'MCP_CREDENTIAL_REQUIRED';
  end if;

  update public.mcp_connections
  set name = btrim(p_new_name),
      endpoint = p_new_endpoint,
      reference_adapter = p_new_reference_adapter,
      auth_type = p_new_auth_type,
      encrypted_credential = case
        when p_replace_credential
          then nullif(p_new_encrypted_credential, '\x'::bytea)
        else encrypted_credential
      end,
      credential_iv = case
        when p_replace_credential then nullif(p_new_credential_iv, '\x'::bytea)
        else credential_iv
      end,
      credential_tag = case
        when p_replace_credential then nullif(p_new_credential_tag, '\x'::bytea)
        else credential_tag
      end,
      status = 'unknown',
      health_metadata = jsonb_build_object('reason', 'connection_changed'),
      last_checked_at = null,
      updated_at = now()
  where id = p_connection_id;

  return p_connection_id;
end;
$$;

create or replace function public.delete_mcp_connection(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_connection_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_connection public.mcp_connections%rowtype;
begin
  perform private.assert_mcp_resource_admin(
    p_actor_id, p_owner_scope, p_institution_id
  );

  select * into v_connection
  from public.mcp_connections
  where id = p_connection_id
  for update;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;
  if v_connection.owner_scope is distinct from p_owner_scope
    or v_connection.institution_id is distinct from p_institution_id
  then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  delete from public.mcp_connections where id = p_connection_id;
end;
$$;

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
as $$
begin
  perform private.assert_mcp_resource_admin(
    p_actor_id, p_owner_scope, p_institution_id
  );

  if not exists (
    select 1
    from public.mcp_connections connection
    where connection.id = p_connection_id
      and connection.owner_scope = p_owner_scope
      and connection.institution_id is not distinct from p_institution_id
  ) then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_MISMATCH';
  end if;

  update public.mcp_tools
  set is_active = p_is_active
  where id = p_tool_id
    and connection_id = p_connection_id;
end;
$$;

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
as $$
declare
  v_next_revision integer;
  v_inserted integer;
  v_prefix text;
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

  perform private.assert_mcp_resource_admin(
    p_actor_id, p_owner_scope, p_institution_id
  );

  if p_owner_scope = 'platform' then
    v_prefix := 'platform';
  else
    select slug::text into v_prefix
    from public.institutions
    where id = p_institution_id;
  end if;

  select discovery_revision + 1 into v_next_revision
  from public.mcp_connections
  where id = p_connection_id
    and owner_scope = p_owner_scope
    and institution_id is not distinct from p_institution_id
  for update;

  if not found or v_prefix is null then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;

  update public.mcp_tools
  set is_active = false
  where connection_id = p_connection_id
    and is_active;

  insert into public.mcp_tools (
    connection_id, name, qualified_name, description, input_schema,
    capability_metadata, discovery_revision, is_active
  )
  select
    p_connection_id,
    item->>'name',
    v_prefix || '/' || (item->>'name'),
    coalesce(item->>'description', ''),
    coalesce(item->'inputSchema', '{}'::jsonb),
    coalesce(item->'capabilityMetadata', '{}'::jsonb),
    v_next_revision,
    true
  from jsonb_array_elements(p_tools) item
  where jsonb_typeof(item) = 'object'
    and coalesce(item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$'
    and char_length(coalesce(item->>'description', '')) <= 2000
    and octet_length(item::text) <= 65536
    and jsonb_typeof(coalesce(item->'inputSchema', '{}'::jsonb)) = 'object'
    and jsonb_typeof(
      coalesce(item->'capabilityMetadata', '{}'::jsonb)
    ) = 'object';

  get diagnostics v_inserted = row_count;
  if v_inserted <> jsonb_array_length(p_tools) then
    raise exception 'invalid discovery tool payload';
  end if;

  update public.mcp_connections
  set discovery_revision = v_next_revision,
      status = 'healthy',
      health_metadata = p_health,
      last_checked_at = now(),
      updated_at = now()
  where id = p_connection_id;

  return v_next_revision;
end;
$$;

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
as $$
begin
  perform private.assert_mcp_resource_admin(
    p_actor_id, p_owner_scope, p_institution_id
  );

  update public.mcp_connections
  set status = p_status,
      health_metadata = coalesce(p_health_metadata, '{}'::jsonb),
      last_checked_at = now(),
      updated_at = now()
  where id = p_connection_id
    and owner_scope = p_owner_scope
    and institution_id is not distinct from p_institution_id;

  if not found then
    raise exception 'MCP_CONNECTION_NOT_FOUND';
  end if;
end;
$$;

do $rpc_grants$
declare
  routine record;
begin
  for routine in
    select
      p.proname as function_name,
      pg_get_function_identity_arguments(p.oid) as argument_types
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'create_mcp_connection',
        'update_mcp_connection',
        'delete_mcp_connection',
        'set_mcp_tool_active',
        'replace_mcp_discovery',
        'record_mcp_health'
      )
  loop
    execute format(
      'revoke all on function public.%I(%s) from public, anon, authenticated',
      routine.function_name,
      routine.argument_types
    );
    execute format(
      'grant execute on function public.%I(%s) to service_role',
      routine.function_name,
      routine.argument_types
    );
  end loop;
end;
$rpc_grants$;

create or replace function private.rls_is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles profile
    where profile.id = (select auth.uid())
      and profile.global_role = 'platform_admin'
      and profile.disabled_at is null
  );
$$;

revoke all on function private.rls_is_platform_admin()
  from public, anon, authenticated;
grant execute on function private.rls_is_platform_admin() to authenticated;

drop policy if exists mcp_connections_tenant_select on public.mcp_connections;
drop policy if exists mcp_connections_platform_select on public.mcp_connections;
drop policy if exists mcp_connections_institution_select on public.mcp_connections;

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

create or replace function public.recompute_mcp_tool_qualified_names()
returns trigger
language plpgsql
set search_path = ''
as $$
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
$$;

drop trigger if exists institutions_slug_update_mcp_tools
  on public.institutions;
create trigger institutions_slug_update_mcp_tools
  after update of slug on public.institutions
  for each row
  execute function public.recompute_mcp_tool_qualified_names();

grant all on table public.mcp_connections to service_role;
grant all on table public.mcp_tools to service_role;
