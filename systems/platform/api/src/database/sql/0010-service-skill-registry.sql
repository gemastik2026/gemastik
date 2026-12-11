-- Citizen service registry and per-conversation service activation.
--
-- A conversation has at most one active service skill. The skill content is
-- still owned by the existing local (public.skills) or remote
-- (public.mcp_skills) catalogue; this migration adds the durable activation
-- state, the one-pending-offer invariant, and the revision-to-tool permission
-- map used by the execution path.

alter table public.agent_operations
  add column if not exists skill_id uuid,
  add column if not exists skill_revision_id uuid,
  add column if not exists activation_version integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_operations'::regclass
      and conname = 'agent_operations_activation_version_check'
  ) then
    alter table public.agent_operations
      add constraint agent_operations_activation_version_check
      check (activation_version >= 0);
  end if;
end;
$$;

create index if not exists agent_operations_service_idx
  on public.agent_operations (conversation_id, skill_id, created_at desc);

-- Every row maps one skill revision to exactly one tool on one MCP connection.
-- Two skills published by the same connection therefore keep separate grants,
-- while tools without a skill URI are shared by all skills on that connection.
create table if not exists public.skill_tool_permissions (
  id uuid primary key default gen_random_uuid(),
  skill_id uuid not null,
  revision_id uuid not null,
  connection_id uuid not null
    references public.mcp_connections(id) on delete cascade,
  tool_name text not null,
  is_shared boolean not null default false,
  created_at timestamp with time zone not null default now(),
  constraint skill_tool_permissions_tool_name_check
    check (char_length(tool_name) between 1 and 120),
  constraint skill_tool_permissions_revision_tool_key
    unique (revision_id, connection_id, tool_name)
);

create index if not exists skill_tool_permissions_skill_idx
  on public.skill_tool_permissions (skill_id, revision_id, connection_id);

create table if not exists public.agent_service_sessions (
  conversation_id uuid primary key
    references public.agent_conversations(id) on delete cascade,
  active_skill_id uuid,
  active_revision_id uuid,
  active_connection_id uuid
    references public.mcp_connections(id) on delete set null,
  active_skill_name text,
  active_institution_name text,
  active_skill_revision integer,
  active_digest text,
  activation_version integer not null default 0,
  updated_at timestamp with time zone not null default now(),
  constraint agent_service_sessions_activation_version_check
    check (activation_version >= 0),
  constraint agent_service_sessions_active_shape_check
    check (
      (active_skill_id is null and active_revision_id is null)
      or (active_skill_id is not null and active_revision_id is not null)
    )
);

alter table public.agent_service_sessions
  add column if not exists active_skill_revision integer,
  add column if not exists active_digest text;

create table if not exists public.agent_service_offers (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null
    references public.agent_conversations(id) on delete cascade,
  skill_id uuid not null,
  revision_id uuid not null,
  connection_id uuid
    references public.mcp_connections(id) on delete set null,
  skill_revision integer,
  digest text,
  service_name text not null,
  institution_name text not null,
  summary text not null default '',
  state text not null default 'pending',
  activation_version integer not null,
  expires_at timestamp with time zone not null,
  decided_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  constraint agent_service_offers_state_check
    check (state in ('pending', 'accepted', 'rejected', 'expired', 'superseded', 'unavailable')),
  constraint agent_service_offers_activation_version_check
    check (activation_version >= 0),
  constraint agent_service_offers_service_name_check
    check (char_length(service_name) between 1 and 200),
  constraint agent_service_offers_institution_name_check
    check (char_length(institution_name) between 1 and 200)
);

create unique index if not exists agent_service_offers_one_pending
  on public.agent_service_offers (conversation_id)
  where state = 'pending';

create index if not exists agent_service_offers_conversation_idx
  on public.agent_service_offers (conversation_id, created_at desc);

-- Rebuild the tool grants for one connection. A tool that names a skill URI is
-- exclusive to that skill revision; a tool without a skill URI is shared by
-- every active skill on the connection.
create or replace function public.rebuild_mcp_skill_tool_permissions(
  p_connection_id uuid
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_count integer;
begin
  delete from public.skill_tool_permissions
  where connection_id = p_connection_id;

  insert into public.skill_tool_permissions (
    skill_id, revision_id, connection_id, tool_name, is_shared
  )
  select s.id, s.id, s.connection_id, t.name,
         coalesce(t.capability_metadata->>'gov.gemastik/skillUri', '') = ''
         and jsonb_typeof(t.capability_metadata->'gov.gemastik/skillUri') is distinct from 'array'
  from public.mcp_skills s
  join public.mcp_connections c on c.id = s.connection_id
  join public.mcp_tools t
    on t.connection_id = s.connection_id
   and t.is_active
   and t.discovery_revision = c.discovery_revision
  where s.connection_id = p_connection_id
    and s.is_active
    and (
      coalesce(t.capability_metadata->>'gov.gemastik/skillUri', '') = ''
      or t.capability_metadata->>'gov.gemastik/skillUri' = s.uri
      or (
        jsonb_typeof(t.capability_metadata->'gov.gemastik/skillUri') = 'array'
        and t.capability_metadata->'gov.gemastik/skillUri' ? s.uri
      )
    )
  on conflict (revision_id, connection_id, tool_name) do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Create or replace the single pending offer for a conversation. The previous
-- pending offer (if any) becomes superseded so an old card can never win.
create or replace function public.create_agent_service_offer(
  p_conversation_id uuid,
  p_skill_id uuid,
  p_revision_id uuid,
  p_connection_id uuid,
  p_skill_revision integer,
  p_digest text,
  p_service_name text,
  p_institution_name text,
  p_summary text,
  p_activation_version integer,
  p_ttl_seconds integer default 900
) returns public.agent_service_offers
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
  v_offer public.agent_service_offers%rowtype;
begin
  if p_ttl_seconds not between 30 and 3600 then
    raise exception 'SERVICE_OFFER_TTL_INVALID';
  end if;

  insert into public.agent_service_sessions (conversation_id)
  values (p_conversation_id)
  on conflict (conversation_id) do nothing;

  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  if v_session.activation_version <> p_activation_version then
    raise exception using errcode = '40001', message = 'SERVICE_ACTIVATION_CHANGED';
  end if;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id and state = 'pending';

  insert into public.agent_service_offers (
    conversation_id, skill_id, revision_id, connection_id, skill_revision,
    digest, service_name, institution_name, summary, activation_version,
    expires_at
  ) values (
    p_conversation_id, p_skill_id, p_revision_id, p_connection_id, p_skill_revision,
    p_digest, p_service_name, p_institution_name, coalesce(p_summary, ''),
    p_activation_version, now() + make_interval(secs => p_ttl_seconds)
  )
  returning * into v_offer;

  return v_offer;
end;
$$;

-- Decide a pending offer atomically. Only the first decision for a pending
-- offer can change the active service; repeated, expired, superseded, or
-- already-changed offers are reported as stale/unavailable and leave the
-- previous service selection intact.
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

  -- The offered revision must still be the revision the citizen saw.
  if v_offer.connection_id is not null then
    if not exists (
      select 1
      from public.mcp_skills s
      join public.mcp_connections c on c.id = s.connection_id
      where s.id = v_offer.skill_id
        and s.connection_id = v_offer.connection_id
        and s.is_active
        and (v_offer.skill_revision is null or s.revision = v_offer.skill_revision)
        and (v_offer.digest is null or v_offer.digest = '' or s.digest = v_offer.digest)
        and (c.owner_scope = 'platform' or c.institution_id is not null)
    ) then
      update public.agent_service_offers
      set state = 'unavailable', decided_at = now()
      where id = v_offer.id;
      return query select 'unavailable'::text, v_session.activation_version,
        v_session.active_skill_id, v_session.active_skill_name,
        v_session.active_institution_name;
      return;
    end if;
  else
    if not exists (
      select 1
      from public.skills s
      where s.id = v_offer.skill_id
        and s.package_revision_id = v_offer.revision_id
        and s.archived_at is null
        and s.publication_status = 'published'
    ) then
      update public.agent_service_offers
      set state = 'unavailable', decided_at = now()
      where id = v_offer.id;
      return query select 'unavailable'::text, v_session.activation_version,
        v_session.active_skill_id, v_session.active_skill_name,
        v_session.active_institution_name;
      return;
    end if;
  end if;

  v_next_version := v_session.activation_version + 1;

  update public.agent_service_sessions
  set active_skill_id = v_offer.skill_id,
      active_revision_id = v_offer.revision_id,
      active_connection_id = v_offer.connection_id,
      active_skill_name = v_offer.service_name,
      active_institution_name = v_offer.institution_name,
      active_skill_revision = v_offer.skill_revision,
      active_digest = v_offer.digest,
      activation_version = v_next_version,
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

  -- A draft from an earlier activation may be resumed, but its old consent,
  -- confirmation, and review card are invalidated. The next model turn must
  -- revalidate and display a fresh review card.
  update public.agent_operations ao
  set activation_version = v_next_version,
      state = 'drafting',
      consent_id = null,
      consent_accepted_at = null,
      confirmation_id = null,
      review_version = ao.review_version + 1,
      updated_at = now()
  where ao.conversation_id = p_conversation_id
    and ao.skill_id = v_offer.skill_id
    and ao.state not in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting');

  return query select 'accepted'::text, v_next_version, v_offer.skill_id,
    v_offer.service_name, v_offer.institution_name;
end;
$$;

create or replace function public.end_agent_service(
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
begin
  insert into public.agent_service_sessions (conversation_id)
  values (p_conversation_id)
  on conflict (conversation_id) do nothing;

  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  update public.agent_service_sessions
  set active_skill_id = null,
      active_revision_id = null,
      active_connection_id = null,
      active_skill_name = null,
      active_institution_name = null,
      active_skill_revision = null,
      active_digest = null,
      activation_version = activation_version + 1,
      updated_at = now()
  where conversation_id = p_conversation_id;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id and state = 'pending';

  return v_session.activation_version + 1;
end;
$$;

-- Keep the materialized grants in sync with discovery and skill activation.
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
  next_revision := connection_row.discovery_revision + 1;

  update public.mcp_tools set is_active = false where connection_id = p_connection_id;
  insert into public.mcp_tools (
    connection_id, name, qualified_name, description, input_schema,
    capability_metadata, discovery_revision, is_active, operation_class
  )
  select p_connection_id, x.item->>'name',
    prefix || '/' || (x.item->>'name'),
    coalesce(x.item->>'description', ''), coalesce(x.item->'inputSchema', '{}'::jsonb),
    coalesce(x.item->'capabilityMetadata', '{}'::jsonb), next_revision, true,
    case
      when coalesce(x.item->>'operationClass', '') in ('read', 'draft', 'transaction', 'unknown')
        then x.item->>'operationClass'
      else 'unknown'
    end
  from jsonb_array_elements(p_tools) x(item)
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
    resources, is_active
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
    true
  from jsonb_array_elements(p_skills) x(item)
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
    is_active = true,
    updated_at = now();
  get diagnostics skill_count = row_count;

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
      'protocolRevision', p_protocol_revision
    )
  );
  return next_revision;
end;
$$;

create or replace function public.set_mcp_skill_active(
  p_actor_id uuid,
  p_connection_id uuid,
  p_skill_id uuid,
  p_is_active boolean
) returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  connection_row public.mcp_connections%rowtype;
begin
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  update public.mcp_skills
  set is_active = p_is_active, updated_at = now()
  where id = p_skill_id and connection_id = p_connection_id;
  if not found then raise exception 'MCP_SKILL_NOT_FOUND'; end if;
  perform public.rebuild_mcp_skill_tool_permissions(p_connection_id);
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.skill_activation_changed', connection_row.owner_scope,
    connection_row.institution_id, null, connection_row.owner_scope = 'institution',
    'mcp_connection', p_connection_id::text, 'success',
    jsonb_build_object('skillId', p_skill_id, 'active', p_is_active)
  );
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
begin
  select c.* into connection_row
  from public.mcp_connections c
  join public.mcp_tools t on t.connection_id = c.id
  where c.id = p_connection_id and t.id = p_tool_id for update of c;
  if connection_row.id is null then raise exception 'MCP_TOOL_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  update public.mcp_tools set is_active = p_is_active
  where id = p_tool_id and connection_id = p_connection_id;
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

-- Rebuild grants for connections that were discovered before this migration.
do $$
declare
  v_connection record;
begin
  for v_connection in select id from public.mcp_connections loop
    perform public.rebuild_mcp_skill_tool_permissions(v_connection.id);
  end loop;
end;
$$;
