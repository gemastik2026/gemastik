-- Institution MCP integration: protocol capabilities, remote skills, and
-- cross-institution review metadata.
--
-- The platform keeps the legacy discovery function and the legacy PPID
-- operation row shape intact. New columns are additive so a conversation that
-- started before the migration can still be read and dispatched.

alter table public.mcp_connections
  add column if not exists protocol_revision text,
  add column if not exists server_capabilities jsonb not null default '{}'::jsonb,
  add column if not exists skills_revision integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_connections'::regclass
      and conname = 'mcp_connections_server_capabilities_check'
  ) then
    alter table public.mcp_connections
      add constraint mcp_connections_server_capabilities_check
      check (jsonb_typeof(server_capabilities) = 'object');
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_connections'::regclass
      and conname = 'mcp_connections_skills_revision_check'
  ) then
    alter table public.mcp_connections
      add constraint mcp_connections_skills_revision_check
      check (skills_revision >= 0);
  end if;
end;
$$;

alter table public.mcp_tools
  add column if not exists operation_class text not null default 'unknown';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_tools'::regclass
      and conname = 'mcp_tools_operation_class_check'
  ) then
    alter table public.mcp_tools
      add constraint mcp_tools_operation_class_check
      check (operation_class in ('read', 'draft', 'transaction', 'unknown'));
  end if;
end;
$$;

create index if not exists mcp_tools_operation_class_idx
  on public.mcp_tools (connection_id, operation_class, discovery_revision);

-- Remote skill catalog. A skill belongs to exactly one connection so two
-- institutions may publish the same skill name without sharing identity.
create table if not exists public.mcp_skills (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null
    references public.mcp_connections(id) on delete cascade,
  uri text not null,
  name text not null,
  description text not null default '',
  instructions text not null,
  digest text not null default '',
  revision integer not null,
  resources jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint mcp_skills_uri_check check (char_length(uri) between 1 and 2048),
  constraint mcp_skills_name_check check (char_length(btrim(name)) between 1 and 120),
  constraint mcp_skills_digest_check check (char_length(digest) <= 256),
  constraint mcp_skills_revision_check check (revision > 0),
  constraint mcp_skills_resources_check check (jsonb_typeof(resources) = 'array'),
  constraint mcp_skills_connection_uri_key unique (connection_id, uri)
);

create index if not exists mcp_skills_connection_active_idx
  on public.mcp_skills (connection_id, is_active, name);

alter table public.agent_operations
  add column if not exists connection_id uuid
    references public.mcp_connections(id) on delete set null,
  add column if not exists operation_class text not null default 'transaction',
  add column if not exists review_metadata jsonb,
  add column if not exists request_state jsonb,
  add column if not exists expires_at timestamp with time zone,
  add column if not exists institution_name text,
  add column if not exists service_name text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_operations'::regclass
      and conname = 'agent_operations_operation_class_check'
  ) then
    alter table public.agent_operations
      add constraint agent_operations_operation_class_check
      check (operation_class in ('draft', 'transaction'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_operations'::regclass
      and conname = 'agent_operations_review_metadata_check'
  ) then
    alter table public.agent_operations
      add constraint agent_operations_review_metadata_check
      check (review_metadata is null or jsonb_typeof(review_metadata) = 'object');
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_operations'::regclass
      and conname = 'agent_operations_request_state_check'
  ) then
    alter table public.agent_operations
      add constraint agent_operations_request_state_check
      check (request_state is null or jsonb_typeof(request_state) = 'object');
  end if;
end;
$$;

create index if not exists agent_operations_expiry_idx
  on public.agent_operations (expires_at)
  where expires_at is not null;

-- Discovery v2 stores the negotiated protocol revision, the server
-- capabilities, the operation class of every tool, and the remote skill
-- catalog in one revision boundary.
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
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.skill_activation_changed', connection_row.owner_scope,
    connection_row.institution_id, null, connection_row.owner_scope = 'institution',
    'mcp_connection', p_connection_id::text, 'success',
    jsonb_build_object('skillId', p_skill_id, 'active', p_is_active)
  );
end;
$$;
