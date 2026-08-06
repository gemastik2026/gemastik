-- Repair the existing PPID Adapter connection after the owner-scoped MCP
-- cutover. The connection and tool identities stay stable; only ownership
-- columns and the derived qualified tool namespace move to the PPID tenant.

do $ppid_mcp_owner_repair$
declare
  v_source_institution_id uuid;
  v_target_institution_id uuid;
begin
  select institution.id
  into v_source_institution_id
  from public.institutions institution
  where institution.slug::text = 'pemkab-bojonegoro';

  -- This migration is safe to apply to a database that never had the old
  -- misowned connection.
  if v_source_institution_id is null then
    return;
  end if;

  create temporary table ppid_mcp_owner_repair_connections (
    connection_id uuid primary key,
    created_by uuid not null,
    connection_name text not null
  ) on commit drop;

  insert into ppid_mcp_owner_repair_connections (
    connection_id, created_by, connection_name
  )
  select connection.id, connection.created_by, connection.name
  from public.mcp_connections connection
  where connection.owner_scope = 'institution'
    and connection.institution_id = v_source_institution_id
    and lower(btrim(connection.name)) = 'ppid adapter';

  if not exists (select 1 from ppid_mcp_owner_repair_connections) then
    return;
  end if;

  select institution.id
  into v_target_institution_id
  from public.institutions institution
  where institution.slug::text = 'ppid';

  if v_target_institution_id is null then
    raise exception using
      errcode = 'P0001',
      message = 'PPID_MCP_OWNER_TARGET_MISSING';
  end if;

  if v_source_institution_id = v_target_institution_id then
    return;
  end if;

  -- A target connection with the same normalized name would violate the
  -- owner-scoped connection uniqueness index after reassignment.
  if exists (
    select 1
    from public.mcp_connections connection
    where connection.owner_scope = 'institution'
      and connection.institution_id = v_target_institution_id
      and lower(btrim(connection.name)) = 'ppid adapter'
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'PPID_MCP_OWNER_CONFLICT';
  end if;

  -- Active qualified names are globally unique. Check every active source
  -- tool before changing any row so one conflict rolls back the whole repair.
  if exists (
    select 1
    from public.mcp_tools source_tool
    join ppid_mcp_owner_repair_connections selected_connection
      on selected_connection.connection_id = source_tool.connection_id
    join public.mcp_tools target_tool
      on target_tool.qualified_name = 'ppid/' || source_tool.name
     and target_tool.is_active
     and target_tool.id <> source_tool.id
    where source_tool.is_active
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'PPID_MCP_OWNER_CONFLICT';
  end if;

  -- Child owner columns are unique within their target institution. Detect
  -- collisions before the parent owner is changed.
  if exists (
    select 1
    from public.mcp_tool_access_policies target_policy
    join public.mcp_tool_access_policies source_policy
      on source_policy.tool_id = target_policy.tool_id
     and source_policy.institution_id = v_source_institution_id
    join public.mcp_tools source_tool
      on source_tool.id = target_policy.tool_id
    join ppid_mcp_owner_repair_connections selected_connection
      on selected_connection.connection_id = source_tool.connection_id
    where target_policy.institution_id = v_target_institution_id
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'PPID_MCP_OWNER_CONFLICT';
  end if;

  if exists (
    select 1
    from public.mcp_document_policy_mappings target_mapping
    join public.mcp_document_policy_mappings source_mapping
      on source_mapping.tool_id = target_mapping.tool_id
     and source_mapping.operation = target_mapping.operation
     and source_mapping.institution_id = v_source_institution_id
    join public.mcp_tools source_tool
      on source_tool.id = source_mapping.tool_id
    join ppid_mcp_owner_repair_connections selected_connection
      on selected_connection.connection_id = source_tool.connection_id
    where target_mapping.institution_id = v_target_institution_id
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'PPID_MCP_OWNER_CONFLICT';
  end if;

  if exists (
    select 1
    from public.mcp_mutation_idempotency target_claim
    join public.mcp_mutation_idempotency source_claim
      on source_claim.tool_id = target_claim.tool_id
     and source_claim.idempotency_key = target_claim.idempotency_key
     and source_claim.institution_id = v_source_institution_id
    join public.mcp_tools source_tool
      on source_tool.id = source_claim.tool_id
    join ppid_mcp_owner_repair_connections selected_connection
      on selected_connection.connection_id = source_tool.connection_id
    where target_claim.institution_id = v_target_institution_id
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'PPID_MCP_OWNER_CONFLICT';
  end if;

  -- Owner immutability is intentionally suspended only for this transactional
  -- repair and is recreated before the migration completes.
  drop trigger if exists mcp_connections_owner_immutable on public.mcp_connections;

  update public.mcp_connections
  set institution_id = v_target_institution_id
  where id in (
    select selected_connection.connection_id
    from ppid_mcp_owner_repair_connections selected_connection
  );

  update public.mcp_tools as tool
  set qualified_name = 'ppid/' || tool.name
  where tool.connection_id in (
    select selected_connection.connection_id
    from ppid_mcp_owner_repair_connections selected_connection
  );

  update public.mcp_tool_access_policies
  set institution_id = v_target_institution_id
  where institution_id = v_source_institution_id
    and tool_id in (
      select source_tool.id
      from public.mcp_tools source_tool
      join ppid_mcp_owner_repair_connections selected_connection
        on selected_connection.connection_id = source_tool.connection_id
    );

  update public.mcp_document_policy_mappings
  set institution_id = v_target_institution_id
  where institution_id = v_source_institution_id
    and tool_id in (
      select source_tool.id
      from public.mcp_tools source_tool
      join ppid_mcp_owner_repair_connections selected_connection
        on selected_connection.connection_id = source_tool.connection_id
    );

  update public.mcp_mutation_idempotency
  set institution_id = v_target_institution_id
  where institution_id = v_source_institution_id
    and tool_id in (
      select source_tool.id
      from public.mcp_tools source_tool
      join ppid_mcp_owner_repair_connections selected_connection
        on selected_connection.connection_id = source_tool.connection_id
    );

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  )
  select
    v_target_institution_id,
    selected_connection.created_by,
    'mcp.connection_owner_reassigned',
    'mcp_connection',
    selected_connection.connection_id::text,
    'success',
    jsonb_build_object(
      'from_institution_slug', 'pemkab-bojonegoro',
      'to_institution_slug', 'ppid',
      'name', selected_connection.connection_name
    )
  from ppid_mcp_owner_repair_connections selected_connection;

  create trigger mcp_connections_owner_immutable
  before update of owner_scope, institution_id on public.mcp_connections
  for each row execute function private.prevent_resource_owner_change();
end
$ppid_mcp_owner_repair$;
