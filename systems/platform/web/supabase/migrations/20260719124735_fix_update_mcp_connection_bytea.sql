drop function if exists public.update_mcp_connection(uuid, uuid, uuid, text, text, boolean, public.mcp_auth_type, boolean, text, text, text);

create or replace function public.update_mcp_connection(
  actor_id uuid,
  target_institution_id uuid,
  connection_id uuid,
  new_name text,
  new_endpoint text,
  new_reference_adapter boolean,
  new_auth_type public.mcp_auth_type,
  replace_credential boolean,
  new_encrypted_credential bytea,
  new_credential_iv bytea,
  new_credential_tag bytea
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  credential_exists boolean;
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = update_mcp_connection.actor_id
      and member.institution_id = update_mcp_connection.target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then raise exception 'MCP_ADMIN_SCOPE_INVALID'; end if;

  select connection.encrypted_credential is not null
  into credential_exists
  from public.mcp_connections connection
  where connection.id = update_mcp_connection.connection_id
    and connection.institution_id = update_mcp_connection.target_institution_id
  for update;
  if not found then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;

  if new_auth_type = 'bearer_token' and not (
    (replace_credential and octet_length(new_encrypted_credential) > 0 and octet_length(new_credential_iv) > 0 and octet_length(new_credential_tag) > 0)
    or (not replace_credential and credential_exists)
  ) then raise exception 'MCP_CREDENTIAL_REQUIRED'; end if;

  delete from public.skill_mcp_tools mapping
  using public.mcp_tools tool
  where mapping.tool_id = tool.id
    and mapping.institution_id = update_mcp_connection.target_institution_id
    and tool.institution_id = update_mcp_connection.target_institution_id
    and tool.connection_id = update_mcp_connection.connection_id;

  update public.mcp_tools tool
  set is_active = false
  where tool.institution_id = update_mcp_connection.target_institution_id
    and tool.connection_id = update_mcp_connection.connection_id
    and tool.is_active;

  update public.mcp_connections connection
  set name = btrim(new_name),
      endpoint = new_endpoint,
      reference_adapter = new_reference_adapter,
      auth_type = new_auth_type,
      encrypted_credential = case when replace_credential then nullif(new_encrypted_credential, '\x'::bytea) else connection.encrypted_credential end,
      credential_iv = case when replace_credential then nullif(new_credential_iv, '\x'::bytea) else connection.credential_iv end,
      credential_tag = case when replace_credential then nullif(new_credential_tag, '\x'::bytea) else connection.credential_tag end,
      status = 'unknown',
      health_metadata = jsonb_build_object('reason', 'connection_changed'),
      last_checked_at = null,
      updated_at = now()
  where connection.id = update_mcp_connection.connection_id
    and connection.institution_id = update_mcp_connection.target_institution_id;

  return update_mcp_connection.connection_id;
end;
$$;

revoke all on function public.update_mcp_connection(uuid, uuid, uuid, text, text, boolean, public.mcp_auth_type, boolean, bytea, bytea, bytea) from public, anon, authenticated;
grant execute on function public.update_mcp_connection(uuid, uuid, uuid, text, text, boolean, public.mcp_auth_type, boolean, bytea, bytea, bytea) to service_role;
