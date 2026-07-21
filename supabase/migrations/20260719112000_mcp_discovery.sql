create or replace function public.replace_mcp_discovery(
  actor_id uuid, target_institution_id uuid, connection_id uuid, tools jsonb, health jsonb
) returns integer
language plpgsql security definer set search_path = '' as $$
declare next_revision integer;
begin
  if jsonb_typeof(tools) <> 'array' or jsonb_typeof(health) <> 'object' or jsonb_array_length(tools) > 100 or octet_length(health::text) > 32768 then raise exception 'invalid discovery payload'; end if;
  if not exists (
    select 1 from public.institution_members m join public.institutions i on i.id = m.institution_id join public.profiles p on p.id = m.user_id
    where m.user_id = actor_id and m.institution_id = target_institution_id and m.role = 'institution_admin' and m.status = 'active' and i.status = 'active' and p.disabled_at is null
  ) then raise exception 'institution admin required'; end if;
  select c.discovery_revision + 1 into next_revision from public.mcp_connections c where c.id = replace_mcp_discovery.connection_id and c.institution_id = replace_mcp_discovery.target_institution_id for update;
  if next_revision is null then raise exception 'MCP connection not found'; end if;
  update public.mcp_tools set is_active = false where connection_id = replace_mcp_discovery.connection_id and institution_id = replace_mcp_discovery.target_institution_id and is_active;
  insert into public.mcp_tools (institution_id, connection_id, name, description, input_schema, capability_metadata, discovery_revision, is_active)
  select target_institution_id, connection_id, item->>'name', coalesce(item->>'description', ''), coalesce(item->'inputSchema', '{}'::jsonb), coalesce(item->'capabilityMetadata', '{}'::jsonb), next_revision, true
  from jsonb_array_elements(tools) item
  where jsonb_typeof(item) = 'object' and coalesce(item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$' and char_length(coalesce(item->>'description', '')) <= 2000 and octet_length(item::text) <= 65536 and jsonb_typeof(coalesce(item->'inputSchema', '{}'::jsonb)) = 'object' and jsonb_typeof(coalesce(item->'capabilityMetadata', '{}'::jsonb)) = 'object';
  update public.mcp_connections set discovery_revision = next_revision, status = 'healthy', health_metadata = health, last_checked_at = now(), updated_at = now() where id = replace_mcp_discovery.connection_id and institution_id = replace_mcp_discovery.target_institution_id;
  insert into public.audit_events (institution_id, actor_id, action, object_type, object_id, result, metadata) values (target_institution_id, actor_id, 'mcp.tools_discovered', 'mcp_connection', connection_id::text, 'success', jsonb_build_object('revision', next_revision, 'toolCount', jsonb_array_length(tools)));
  return next_revision;
end;
$$;
revoke all on function public.replace_mcp_discovery(uuid, uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.replace_mcp_discovery(uuid, uuid, uuid, jsonb, jsonb) to service_role;
