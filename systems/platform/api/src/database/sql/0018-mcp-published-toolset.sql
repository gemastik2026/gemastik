-- ---------------------------------------------------------------------------
-- Keep the published tool set servable while a newer discovery is a draft
--
-- 0017 deactivated every tool row on discovery. The runtime resolves tools by
-- "is_active and discovery_revision = published_revision", so a draft revision
-- silently emptied the published service until an admin republished. Tools of
-- the revision that is still published keep serving citizens; other historical
-- revisions are deactivated as before.
-- ---------------------------------------------------------------------------

drop index if exists public.mcp_tools_active_connection_name_key;
create unique index if not exists mcp_tools_active_revision_name_key
  on public.mcp_tools (connection_id, discovery_revision, name)
  where is_active;

-- Heal connections that already lost their published tool set.
update public.mcp_tools t
   set is_active = not t.admin_disabled
  from public.mcp_connections c
 where c.id = t.connection_id
   and t.discovery_revision = c.published_revision
   and not t.is_active;

create or replace function public.replace_mcp_discovery_v2(
  p_actor_id uuid,
  p_connection_id uuid,
  p_tools jsonb,
  p_skills jsonb,
  p_protocol_revision text,
  p_capabilities jsonb,
  p_health jsonb
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  connection_row public.mcp_connections%rowtype;
  next_revision integer;
  inserted_count integer;
  skill_count integer;
  prefix text;
  v_tool_hash text;
  v_skill_hash text;
  v_current_tool_hash text;
  v_current_skill_hash text;
  v_has_current boolean;
begin
  if p_tools is null or jsonb_typeof(p_tools) <> 'array'
     or p_skills is null or jsonb_typeof(p_skills) <> 'array'
     or p_capabilities is null or jsonb_typeof(p_capabilities) <> 'object'
     or p_health is null or jsonb_typeof(p_health) <> 'object'
     or jsonb_array_length(p_tools) > 100
     or jsonb_array_length(p_skills) > 50
     or (p_protocol_revision is not null and char_length(p_protocol_revision) > 64) then
    raise exception 'MCP_DISCOVERY_PAYLOAD_INVALID';
  end if;
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  prefix := case when connection_row.owner_scope = 'platform' then 'platform'
    else (select i.slug::text from public.institutions i where i.id = connection_row.institution_id) end;

  select md5(coalesce((
    select string_agg(md5(jsonb_build_object(
        'name', x.item->>'name',
        'description', coalesce(x.item->>'description', ''),
        'inputSchema', coalesce(x.item->'inputSchema', '{}'::jsonb),
        'capabilityMetadata', coalesce(x.item->'capabilityMetadata', '{}'::jsonb),
        'operationClass', case
          when coalesce(x.item->>'operationClass', '') in ('read', 'draft', 'transaction', 'unknown')
            then x.item->>'operationClass'
          else 'unknown'
        end
      )::text), ',' order by x.item->>'name')
    from jsonb_array_elements(p_tools) x(item)
    where jsonb_typeof(x.item) = 'object'
      and coalesce(x.item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$'
      and jsonb_typeof(coalesce(x.item->'inputSchema', '{}'::jsonb)) = 'object'
  ), ''))
  into v_tool_hash;

  select md5(coalesce((
    select string_agg(md5(jsonb_build_object(
        'uri', x.item->>'uri',
        'name', coalesce(nullif(x.item->>'name', ''), x.item->>'uri'),
        'description', coalesce(x.item->>'description', ''),
        'instructions', coalesce(x.item->>'instructions', ''),
        'digest', coalesce(x.item->>'digest', ''),
        'resources', case
          when jsonb_typeof(coalesce(x.item->'resources', '[]'::jsonb)) = 'array'
            then coalesce(x.item->'resources', '[]'::jsonb)
          else '[]'::jsonb
        end
      )::text), ',' order by x.item->>'uri')
    from jsonb_array_elements(p_skills) x(item)
    where jsonb_typeof(x.item) = 'object'
      and coalesce(x.item->>'uri', '') <> ''
      and char_length(coalesce(x.item->>'uri', '')) <= 2048
      and char_length(btrim(coalesce(x.item->>'name', ''))) between 1 and 120
      and coalesce(x.item->>'instructions', '') <> ''
  ), ''))
  into v_skill_hash;

  select
    exists (
      select 1 from public.mcp_tools t
      where t.connection_id = p_connection_id
        and t.discovery_revision = connection_row.discovery_revision
    ),
    md5(coalesce((
      select string_agg(md5(jsonb_build_object(
        'name', t.name,
        'description', t.description,
        'inputSchema', t.input_schema,
        'capabilityMetadata', t.capability_metadata,
        'operationClass', t.operation_class
      )::text), ',' order by t.name)
      from public.mcp_tools t
      where t.connection_id = p_connection_id
        and t.discovery_revision = connection_row.discovery_revision
    ), '')),
    md5(coalesce((
      select string_agg(md5(jsonb_build_object(
        'uri', s.uri,
        'name', s.name,
        'description', s.description,
        'instructions', s.instructions,
        'digest', s.digest,
        'resources', s.resources
      )::text), ',' order by s.uri)
      from public.mcp_skills s
      where s.connection_id = p_connection_id
        and s.revision = connection_row.discovery_revision
    ), ''))
  into v_has_current, v_current_tool_hash, v_current_skill_hash;

  if v_has_current
     and v_tool_hash = v_current_tool_hash
     and v_skill_hash = v_current_skill_hash then
    update public.mcp_connections
    set status = 'healthy',
        health_metadata = p_health,
        protocol_revision = p_protocol_revision,
        server_capabilities = p_capabilities,
        last_checked_at = now(),
        updated_at = now()
    where id = p_connection_id;
    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
      'mcp.discovery_unchanged', connection_row.owner_scope, connection_row.institution_id,
      null, connection_row.owner_scope = 'institution', 'mcp_connection',
      p_connection_id::text, 'success',
      jsonb_build_object(
        'revision', connection_row.discovery_revision,
        'publishedRevision', connection_row.published_revision
      )
    );
    return connection_row.discovery_revision;
  end if;

  next_revision := connection_row.discovery_revision + 1;

  -- Tools that belong to the revision still being served must stay active:
  -- citizens keep using the published revision while a newer draft waits.
  update public.mcp_tools t
     set is_active = false
   where t.connection_id = p_connection_id
     and t.discovery_revision is distinct from connection_row.published_revision;
  insert into public.mcp_tools (
    connection_id, name, qualified_name, description, input_schema,
    capability_metadata, discovery_revision, is_active, operation_class,
    admin_disabled
  )
  select p_connection_id, x.item->>'name',
    prefix || '/' || p_connection_id::text || '/' || (x.item->>'name'),
    coalesce(x.item->>'description', ''), coalesce(x.item->'inputSchema', '{}'::jsonb),
    coalesce(x.item->'capabilityMetadata', '{}'::jsonb), next_revision,
    not coalesce(previous.admin_disabled, false),
    case
      when coalesce(x.item->>'operationClass', '') in ('read', 'draft', 'transaction', 'unknown')
        then x.item->>'operationClass'
      else 'unknown'
    end,
    coalesce(previous.admin_disabled, false)
  from jsonb_array_elements(p_tools) x(item)
  left join lateral (
    select t.admin_disabled
    from public.mcp_tools t
    where t.connection_id = p_connection_id
      and t.name = x.item->>'name'
    order by t.discovery_revision desc
    limit 1
  ) previous on true
  where jsonb_typeof(x.item) = 'object'
    and coalesce(x.item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$'
    and jsonb_typeof(coalesce(x.item->'inputSchema', '{}'::jsonb)) = 'object';
  get diagnostics inserted_count = row_count;
  if inserted_count <> jsonb_array_length(p_tools) then
    raise exception 'MCP_DISCOVERY_PAYLOAD_INVALID';
  end if;

  update public.mcp_skills set is_active = false where connection_id = p_connection_id;
  insert into public.mcp_skills (
    connection_id, uri, name, description, instructions, digest, revision,
    resources, is_active, admin_disabled
  )
  select p_connection_id,
    x.item->>'uri',
    coalesce(nullif(x.item->>'name', ''), x.item->>'uri'),
    coalesce(x.item->>'description', ''),
    coalesce(x.item->>'instructions', ''),
    coalesce(x.item->>'digest', ''),
    next_revision,
    case when jsonb_typeof(coalesce(x.item->'resources', '[]'::jsonb)) = 'array'
      then coalesce(x.item->'resources', '[]'::jsonb) else '[]'::jsonb end,
    not coalesce(previous.admin_disabled, false),
    coalesce(previous.admin_disabled, false)
  from jsonb_array_elements(p_skills) x(item)
  left join lateral (
    select s.admin_disabled
    from public.mcp_skills s
    where s.connection_id = p_connection_id
      and s.uri = x.item->>'uri'
    order by s.revision desc
    limit 1
  ) previous on true
  where jsonb_typeof(x.item) = 'object'
    and coalesce(x.item->>'uri', '') <> ''
    and char_length(coalesce(x.item->>'uri', '')) <= 2048
    and char_length(btrim(coalesce(x.item->>'name', ''))) between 1 and 120
    and coalesce(x.item->>'instructions', '') <> ''
  on conflict (connection_id, uri) do update set
    name = excluded.name,
    description = excluded.description,
    instructions = excluded.instructions,
    digest = excluded.digest,
    revision = excluded.revision,
    resources = excluded.resources,
    is_active = not public.mcp_skills.admin_disabled,
    updated_at = now();

  insert into public.mcp_skill_revisions (
    skill_id, connection_id, revision, uri, name, description, instructions,
    digest, resources
  )
  select s.id, s.connection_id, s.revision, s.uri, s.name, s.description,
         s.instructions, s.digest, s.resources
  from public.mcp_skills s
  where s.connection_id = p_connection_id
    and s.revision = next_revision
  on conflict (skill_id, revision) do nothing;

  select count(*)::integer into skill_count
  from public.mcp_skills s
  where s.connection_id = p_connection_id
    and s.revision = next_revision;

  update public.mcp_connections
  set discovery_revision = next_revision,
      status = 'healthy',
      health_metadata = p_health,
      protocol_revision = p_protocol_revision,
      server_capabilities = p_capabilities,
      skills_revision = next_revision,
      last_checked_at = now(),
      updated_at = now()
  where id = p_connection_id;

  perform public.rebuild_mcp_skill_tool_permissions(p_connection_id);

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.tools_discovered', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object(
      'revision', next_revision,
      'toolCount', inserted_count,
      'skillCount', skill_count,
      'protocolRevision', p_protocol_revision,
      'publishedRevision', connection_row.published_revision
    )
  );
  return next_revision;
end;
$$;
