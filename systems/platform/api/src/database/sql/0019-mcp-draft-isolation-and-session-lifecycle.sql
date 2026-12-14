-- ---------------------------------------------------------------------------
-- Round-2 exploratory fixes:
-- 1. Draft discovery must not deactivate skills that still belong to the
--    published revision. A skill row is a stable identity activated by the
--    admin switch; draft membership is expressed by mcp_skill_revisions.
-- 2. The Aktif switch controls a tool by connection+name across revisions,
--    so a published revision stops serving it immediately.
-- 3. Withdrawing publication validates the revision the admin actually saw
--    as published, so a stale tab cannot withdraw a newer publication.
-- 4. Session termination records whether it was voluntary or a revocation so
--    the next chat turn can distinguish the two cases.
-- ---------------------------------------------------------------------------

alter table public.agent_service_sessions
  add column if not exists end_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_service_sessions'::regclass
      and conname = 'agent_service_sessions_end_reason_check'
  ) then
    alter table public.agent_service_sessions
      add constraint agent_service_sessions_end_reason_check
      check (end_reason is null or end_reason in ('voluntary', 'revoked'));
  end if;
end;
$$;

-- Heal skills deactivated by the old discovery behaviour. Rows with
-- admin_disabled = true keep their explicit admin choice.
update public.mcp_skills
   set is_active = true
 where not admin_disabled
   and not is_active;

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

  -- Tools of the revision still being published keep serving while a draft
  -- waits. Skills are kept active as stable identities; the admin switch is
  -- the only thing that deactivates them.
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
  from public.mcp_skill_revisions sr
  where sr.connection_id = p_connection_id
    and sr.revision = next_revision;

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

create or replace function public.set_mcp_tool_active(
  p_actor_id uuid,
  p_connection_id uuid,
  p_tool_id uuid,
  p_is_active boolean
) returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  connection_row public.mcp_connections%rowtype;
  tool_row public.mcp_tools%rowtype;
begin
  select c.* into connection_row
  from public.mcp_connections c
  where c.id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_TOOL_NOT_FOUND'; end if;
  select t.* into tool_row
  from public.mcp_tools t
  where t.id = p_tool_id and t.connection_id = p_connection_id;
  if tool_row.id is null then raise exception 'MCP_TOOL_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  -- The switch is an operational control per connection and tool name. Apply
  -- it to every revision row so the published revision reacts immediately,
  -- while unrelated connections keep their own setting.
  update public.mcp_tools
     set admin_disabled = not p_is_active
   where connection_id = p_connection_id
     and name = tool_row.name;
  if p_is_active then
    update public.mcp_tools
       set is_active = true
     where connection_id = p_connection_id
       and name = tool_row.name
       and discovery_revision in (
         connection_row.discovery_revision,
         coalesce(connection_row.published_revision, connection_row.discovery_revision)
       );
  else
    update public.mcp_tools
       set is_active = false
     where connection_id = p_connection_id
       and name = tool_row.name;
  end if;
  perform public.rebuild_mcp_skill_tool_permissions(p_connection_id);
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.tool_activation_changed', connection_row.owner_scope,
    connection_row.institution_id, null, connection_row.owner_scope = 'institution',
    'mcp_tool', p_tool_id::text, 'success',
    jsonb_build_object('status', case when p_is_active then 'active' else 'inactive' end)
  );
end;
$$;

create or replace function public.set_mcp_connection_publication(
  p_actor_id uuid,
  p_connection_id uuid,
  p_published boolean,
  p_expected_discovery_revision integer
) returns public.mcp_connections
language plpgsql
security definer
set search_path to ''
as $$
declare
  connection_row public.mcp_connections%rowtype;
  v_has_active_tool boolean;
  v_conversation record;
begin
  if p_published is null then
    raise exception 'MCP_PUBLICATION_STATE_INVALID';
  end if;
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );

  if p_published then
    if p_expected_discovery_revision is null
       or p_expected_discovery_revision <> connection_row.discovery_revision then
      raise exception using
        errcode = '40001',
        message = 'MCP_PUBLICATION_REVISION_CONFLICT';
    end if;
    select exists (
      select 1 from public.mcp_tools t
      where t.connection_id = p_connection_id
        and t.discovery_revision = connection_row.discovery_revision
        and t.is_active
    ) into v_has_active_tool;
    if connection_row.discovery_revision <= 0 or not v_has_active_tool then
      raise exception using
        errcode = '55000',
        message = 'MCP_PUBLICATION_DISCOVERY_REQUIRED';
    end if;
    if connection_row.published_revision is not distinct from connection_row.discovery_revision then
      return connection_row;
    end if;
    update public.mcp_connections
    set published_revision = discovery_revision,
        published_at = now(),
        published_by = p_actor_id,
        updated_at = now()
    where id = p_connection_id
    returning * into connection_row;
    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
      'mcp.connection_published', connection_row.owner_scope, connection_row.institution_id,
      null, connection_row.owner_scope = 'institution', 'mcp_connection',
      p_connection_id::text, 'success',
      jsonb_build_object('publishedRevision', connection_row.published_revision)
    );
    return connection_row;
  end if;

  if connection_row.published_revision is null then
    return connection_row;
  end if;

  -- The caller must prove it saw the currently published revision. A stale
  -- tab that still shows an older publication cannot withdraw a newer one.
  if p_expected_discovery_revision is null
     or p_expected_discovery_revision <> connection_row.published_revision then
    raise exception using
      errcode = '40001',
      message = 'MCP_PUBLICATION_REVISION_CONFLICT';
  end if;

  update public.mcp_connections
  set published_revision = null,
      published_at = null,
      published_by = null,
      updated_at = now()
  where id = p_connection_id
  returning * into connection_row;

  -- Stop offers and invalidate active sessions for this connection. Runtime
  -- also re-checks publication, but closing these now makes stale cards fail
  -- immediately even when a session stays open.
  update public.agent_service_offers
  set state = 'unavailable', decided_at = now()
  where state = 'pending' and connection_id = p_connection_id;

  for v_conversation in
    select conversation_id
    from public.agent_service_sessions
    where active_connection_id = p_connection_id
  loop
    perform public.end_agent_service_with_reason(v_conversation.conversation_id, 'revoked');
  end loop;

  update public.agent_service_offers
  set state = 'unavailable', decided_at = now()
  where state = 'pending'
    and skill_id in (
      select id from public.mcp_skills where connection_id = p_connection_id
    );

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.connection_unpublished', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object('publishedRevision', null)
  );
  return connection_row;
end;
$$;

create or replace function public.end_agent_service_with_reason(
  p_conversation_id uuid,
  p_reason text
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
begin
  if p_reason is null or p_reason not in ('voluntary', 'revoked') then
    raise exception 'SERVICE_END_REASON_INVALID';
  end if;
  insert into public.agent_service_sessions (conversation_id)
  values (p_conversation_id)
  on conflict (conversation_id) do nothing;

  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  perform public.close_agent_form_drafts_for_service(p_conversation_id, null);

  update public.agent_service_sessions
  set active_skill_id = null,
      active_revision_id = null,
      active_connection_id = null,
      active_skill_name = null,
      active_institution_name = null,
      active_skill_revision = null,
      active_digest = null,
      activation_version = activation_version + 1,
      end_reason = p_reason,
      updated_at = now()
  where conversation_id = p_conversation_id;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id and state = 'pending';

  return v_session.activation_version + 1;
end;
$$;

create or replace function public.end_agent_service(
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
begin
  return public.end_agent_service_with_reason(p_conversation_id, 'voluntary');
end;
$$;

create or replace function public.decide_agent_service_offer(
  p_conversation_id uuid,
  p_offer_id uuid,
  p_accepted boolean
) returns table(
  outcome text,
  activation_version integer,
  skill_id uuid,
  service_name text,
  institution_name text
)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
  v_offer public.agent_service_offers%rowtype;
  v_next_version integer;
  v_previous_skill uuid;
begin
  insert into public.agent_service_sessions (conversation_id)
  values (p_conversation_id)
  on conflict (conversation_id) do nothing;

  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  select * into v_offer
  from public.agent_service_offers
  where id = p_offer_id and conversation_id = p_conversation_id
  for update;

  if v_offer.id is null or v_offer.state <> 'pending' then
    return query select 'stale'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if v_offer.expires_at <= now() then
    update public.agent_service_offers
    set state = 'expired', decided_at = now()
    where id = v_offer.id;
    return query select 'expired'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if not p_accepted then
    update public.agent_service_offers
    set state = 'rejected', decided_at = now()
    where id = v_offer.id;
    return query select 'rejected'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if v_offer.connection_id is null then
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where id = v_offer.id;
    return query select 'unavailable'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if not exists (
    select 1
    from public.agent_service_offers o
    join public.agent_conversations ac on ac.id = o.conversation_id
    join public.mcp_skills s
      on s.id = o.skill_id
     and s.connection_id = o.connection_id
    join public.mcp_connections c on c.id = s.connection_id
    join public.mcp_skill_revisions sr
      on sr.skill_id = s.id
     and sr.revision = coalesce(o.skill_revision, c.published_revision)
    join public.institutions i on i.id = c.institution_id
    where o.id = v_offer.id
      and s.is_active
      and not s.admin_disabled
      and c.published_revision is not null
      and sr.revision = c.published_revision
      and (o.digest is null or o.digest = '' or sr.digest = o.digest)
      and i.status = 'active'
      and (
        (ac.institution_id is not null and c.institution_id = ac.institution_id)
        or ac.institution_id is null
      )
  ) then
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where id = v_offer.id;
    return query select 'unavailable'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  v_previous_skill := v_session.active_skill_id;
  v_next_version := v_session.activation_version + 1;

  perform public.close_agent_form_drafts_for_service(p_conversation_id, v_offer.skill_id);

  update public.agent_service_sessions
  set active_skill_id = v_offer.skill_id,
      active_revision_id = v_offer.revision_id,
      active_connection_id = v_offer.connection_id,
      active_skill_name = v_offer.service_name,
      active_institution_name = v_offer.institution_name,
      active_skill_revision = v_offer.skill_revision,
      active_digest = v_offer.digest,
      activation_version = v_next_version,
      end_reason = null,
      updated_at = now()
  where conversation_id = p_conversation_id;

  update public.agent_service_offers
  set state = 'accepted', decided_at = now()
  where id = v_offer.id;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id
    and state = 'pending'
    and id <> v_offer.id;

  update public.agent_operations ao
  set activation_version = v_next_version,
      state = case
        when ao.state in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting')
          then ao.state
        else 'drafting'
      end,
      consent_id = null,
      consent_accepted_at = null,
      confirmation_id = null,
      review_version = ao.review_version + 1,
      updated_at = now()
  where ao.conversation_id = p_conversation_id
    and ao.state not in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting');

  return query select 'accepted'::text, v_next_version, v_offer.skill_id,
    v_offer.service_name, v_offer.institution_name;
end;
$$;
