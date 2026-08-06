-- The derived MCP owner is stored in the skill_owner_scope enum. Keep the
-- owner-scoped creation RPC valid on PostgreSQL versions that do not infer an
-- enum cast from a CASE expression of unknown literals.
create or replace function public.create_mcp_connection(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_name text, p_endpoint text,
  p_reference_adapter boolean default false,
  p_auth_type public.mcp_auth_type default 'none',
  p_encrypted_credential bytea default null,
  p_credential_iv bytea default null,
  p_credential_tag bytea default null
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  connection_id uuid := gen_random_uuid();
begin
  space_row := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  insert into public.mcp_connections (
    id, owner_scope, institution_id, name, endpoint, reference_adapter,
    auth_type, encrypted_credential, credential_iv, credential_tag, created_by
  ) values (
    connection_id,
    (case when space_row.owner_scope = 'platform' then 'platform' else 'institution' end)::public.skill_owner_scope,
    space_row.institution_id, btrim(p_name), p_endpoint,
    coalesce(p_reference_adapter, false), p_auth_type, p_encrypted_credential,
    p_credential_iv, p_credential_tag, p_actor_id
  );
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'mcp.connection_created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'mcp_connection',
    connection_id::text, 'success', jsonb_build_object('name', btrim(p_name))
  );
  return connection_id;
end;
$body$;
