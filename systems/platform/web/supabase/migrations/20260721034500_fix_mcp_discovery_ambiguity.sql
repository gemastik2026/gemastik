create or replace function public.replace_mcp_discovery(
  actor_id uuid,
  target_institution_id uuid,
  connection_id uuid,
  tools jsonb,
  health jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_revision integer;
  inserted_tool_count integer;
begin
  if replace_mcp_discovery.tools is null
    or jsonb_typeof(replace_mcp_discovery.tools) <> 'array'
    or replace_mcp_discovery.health is null
    or jsonb_typeof(replace_mcp_discovery.health) <> 'object'
    or jsonb_array_length(replace_mcp_discovery.tools) > 100
    or octet_length(replace_mcp_discovery.health::text) > 32768
  then
    raise exception 'invalid discovery payload';
  end if;

  if not exists (
    select 1
    from public.institution_members as member
    join public.institutions as institution on institution.id = member.institution_id
    join public.profiles as profile on profile.id = member.user_id
    where member.user_id = replace_mcp_discovery.actor_id
      and member.institution_id = replace_mcp_discovery.target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception 'institution admin required';
  end if;

  select connection.discovery_revision + 1
  into next_revision
  from public.mcp_connections as connection
  where connection.id = replace_mcp_discovery.connection_id
    and connection.institution_id = replace_mcp_discovery.target_institution_id
  for update;

  if next_revision is null then
    raise exception 'MCP connection not found';
  end if;

  update public.mcp_tools as existing_tool
  set is_active = false
  where existing_tool.connection_id = replace_mcp_discovery.connection_id
    and existing_tool.institution_id = replace_mcp_discovery.target_institution_id
    and existing_tool.is_active;

  insert into public.mcp_tools (
    institution_id,
    connection_id,
    name,
    description,
    input_schema,
    capability_metadata,
    discovery_revision,
    is_active
  )
  select
    replace_mcp_discovery.target_institution_id,
    replace_mcp_discovery.connection_id,
    discovered.item->>'name',
    coalesce(discovered.item->>'description', ''),
    coalesce(discovered.item->'inputSchema', '{}'::jsonb),
    coalesce(discovered.item->'capabilityMetadata', '{}'::jsonb),
    next_revision,
    true
  from jsonb_array_elements(replace_mcp_discovery.tools) as discovered(item)
  where jsonb_typeof(discovered.item) = 'object'
    and coalesce(discovered.item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$'
    and char_length(coalesce(discovered.item->>'description', '')) <= 2000
    and octet_length(discovered.item::text) <= 65536
    and jsonb_typeof(coalesce(discovered.item->'inputSchema', '{}'::jsonb)) = 'object'
    and jsonb_typeof(coalesce(discovered.item->'capabilityMetadata', '{}'::jsonb)) = 'object';

  get diagnostics inserted_tool_count = row_count;
  if inserted_tool_count <> jsonb_array_length(replace_mcp_discovery.tools) then
    raise exception 'invalid discovery tool payload';
  end if;

  update public.mcp_connections as connection
  set discovery_revision = next_revision,
      status = 'healthy',
      health_metadata = replace_mcp_discovery.health,
      last_checked_at = now(),
      updated_at = now()
  where connection.id = replace_mcp_discovery.connection_id
    and connection.institution_id = replace_mcp_discovery.target_institution_id;

  insert into public.audit_events (
    institution_id,
    actor_id,
    action,
    object_type,
    object_id,
    result,
    metadata
  ) values (
    replace_mcp_discovery.target_institution_id,
    replace_mcp_discovery.actor_id,
    'mcp.tools_discovered',
    'mcp_connection',
    replace_mcp_discovery.connection_id::text,
    'success',
    jsonb_build_object('revision', next_revision, 'toolCount', inserted_tool_count)
  );

  return next_revision;
end;
$$;

revoke all on function public.replace_mcp_discovery(uuid, uuid, uuid, jsonb, jsonb)
from public, anon, authenticated;
grant execute on function public.replace_mcp_discovery(uuid, uuid, uuid, jsonb, jsonb)
to service_role;
