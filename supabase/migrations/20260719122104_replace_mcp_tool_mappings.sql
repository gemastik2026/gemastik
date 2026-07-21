drop function if exists public.replace_mcp_tool_mappings(uuid, uuid, jsonb);

create or replace function public.replace_mcp_tool_mappings(
  actor_id uuid,
  target_institution_id uuid,
  connection_id uuid,
  mappings jsonb
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  mapping_count integer;
begin
  if jsonb_typeof(mappings) <> 'array' then
    raise exception 'MCP_MAPPINGS_INVALID';
  end if;

  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = replace_mcp_tool_mappings.actor_id
      and member.institution_id = replace_mcp_tool_mappings.target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then raise exception 'MCP_ADMIN_SCOPE_INVALID'; end if;

  perform 1
  from public.mcp_connections c
  where c.id = replace_mcp_tool_mappings.connection_id
    and c.institution_id = replace_mcp_tool_mappings.target_institution_id
  for update;
  if not found then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;

  select count(*) into mapping_count
  from jsonb_to_recordset(mappings) as item(
    "skillId" uuid,
    "toolId" uuid,
    "isRequired" boolean,
    "isMutation" boolean,
    "requiresConfirmation" boolean
  );

  if mapping_count <> (
    select count(distinct (item."skillId", item."toolId"))
    from jsonb_to_recordset(mappings) as item("skillId" uuid, "toolId" uuid)
  ) then raise exception 'MCP_MAPPING_DUPLICATE'; end if;

  if exists (
    select 1 from jsonb_to_recordset(mappings) as item("isMutation" boolean, "requiresConfirmation" boolean)
    where item."isMutation" and not item."requiresConfirmation"
  ) then raise exception 'MCP_MUTATION_CONFIRMATION_REQUIRED'; end if;

  if exists (
    select 1
    from jsonb_to_recordset(mappings) as item("skillId" uuid)
    where not exists (
      select 1 from public.skills s
      where s.id = item."skillId" and s.institution_id = replace_mcp_tool_mappings.target_institution_id
    )
  ) then raise exception 'MCP_SKILL_SCOPE_INVALID'; end if;

  if exists (
    select 1
    from jsonb_to_recordset(mappings) as item("toolId" uuid)
    where not exists (
      select 1 from public.mcp_tools t
      where t.id = item."toolId"
        and t.institution_id = replace_mcp_tool_mappings.target_institution_id
        and t.connection_id = replace_mcp_tool_mappings.connection_id
        and t.is_active
    )
  ) then raise exception 'MCP_TOOL_SCOPE_INVALID'; end if;

  delete from public.skill_mcp_tools mapping
  where mapping.institution_id = replace_mcp_tool_mappings.target_institution_id
    and mapping.tool_id in (
      select t.id from public.mcp_tools t
      where t.institution_id = replace_mcp_tool_mappings.target_institution_id
        and t.connection_id = replace_mcp_tool_mappings.connection_id
    );

  insert into public.skill_mcp_tools (
    institution_id, skill_id, tool_id, is_required, is_mutation, requires_confirmation
  )
  select
    replace_mcp_tool_mappings.target_institution_id,
    item."skillId",
    item."toolId",
    item."isRequired",
    item."isMutation",
    item."requiresConfirmation"
  from jsonb_to_recordset(mappings) as item(
    "skillId" uuid,
    "toolId" uuid,
    "isRequired" boolean,
    "isMutation" boolean,
    "requiresConfirmation" boolean
  );

  return mapping_count;
end;
$$;

revoke all on function public.replace_mcp_tool_mappings(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_mcp_tool_mappings(uuid, uuid, uuid, jsonb) to service_role;
