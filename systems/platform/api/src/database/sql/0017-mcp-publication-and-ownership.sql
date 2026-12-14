-- Multi-MCP ownership and publication model.
--
-- A connection starts as a draft. Discovery writes a new revision, but only an
-- explicit publication makes that revision usable by the citizen runtime.
-- Runtime queries must pin the published revision instead of the newest
-- discovered revision so an unreviewed discovery can never leak into service.
--
-- The migration is additive and idempotent. History tables are kept so a
-- published revision can keep serving while a newer draft revision is reviewed.

-- ---------------------------------------------------------------------------
-- Publication columns
-- ---------------------------------------------------------------------------

alter table public.mcp_connections
  add column if not exists published_revision integer,
  add column if not exists published_at timestamp with time zone,
  add column if not exists published_by uuid references public.profiles(id),
  add column if not exists endpoint_identity text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_connections'::regclass
      and conname = 'mcp_connections_published_revision_check'
  ) then
    alter table public.mcp_connections
      add constraint mcp_connections_published_revision_check
      check (published_revision is null or published_revision >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_connections'::regclass
      and conname = 'mcp_connections_publication_shape_check'
  ) then
    alter table public.mcp_connections
      add constraint mcp_connections_publication_shape_check
      check (
        (published_revision is null and published_at is null and published_by is null)
        or (published_revision is not null and published_at is not null and published_by is not null)
      );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin item selection is independent from discovery activation
-- ---------------------------------------------------------------------------

alter table public.mcp_tools
  add column if not exists admin_disabled boolean not null default false;
alter table public.mcp_skills
  add column if not exists admin_disabled boolean not null default false;

-- Existing inactive current-revision items were disabled by an admin before
-- this migration; remember that choice so the next discovery keeps it.
update public.mcp_tools t
set admin_disabled = true
from public.mcp_connections c
where c.id = t.connection_id
  and t.discovery_revision = c.discovery_revision
  and not t.is_active
  and not t.admin_disabled;

update public.mcp_skills s
set admin_disabled = true
from public.mcp_connections c
where c.id = s.connection_id
  and s.revision = c.discovery_revision
  and not s.is_active
  and not s.admin_disabled;

-- ---------------------------------------------------------------------------
-- Versioned skill revisions
-- ---------------------------------------------------------------------------

create table if not exists public.mcp_skill_revisions (
  id uuid primary key default gen_random_uuid(),
  skill_id uuid not null references public.mcp_skills(id) on delete cascade,
  connection_id uuid not null references public.mcp_connections(id) on delete cascade,
  revision integer not null,
  uri text not null,
  name text not null,
  description text not null default '',
  instructions text not null,
  digest text not null default '',
  resources jsonb not null default '[]'::jsonb,
  created_at timestamp with time zone not null default now(),
  constraint mcp_skill_revisions_revision_check check (revision > 0),
  constraint mcp_skill_revisions_uri_check check (char_length(uri) between 1 and 2048),
  constraint mcp_skill_revisions_name_check check (char_length(btrim(name)) between 1 and 120),
  constraint mcp_skill_revisions_resources_check check (jsonb_typeof(resources) = 'array'),
  constraint mcp_skill_revisions_skill_revision_key unique (skill_id, revision)
);

create index if not exists mcp_skill_revisions_connection_revision_idx
  on public.mcp_skill_revisions (connection_id, revision, uri);

-- Seed revision history with the skill row that is current right now.
insert into public.mcp_skill_revisions (
  skill_id, connection_id, revision, uri, name, description, instructions,
  digest, resources
)
select s.id, s.connection_id, s.revision, s.uri, s.name, s.description,
       s.instructions, s.digest, s.resources
from public.mcp_skills s
on conflict (skill_id, revision) do nothing;

-- ---------------------------------------------------------------------------
-- Endpoint identity and cross-owner protection
-- ---------------------------------------------------------------------------

create table if not exists public.mcp_endpoint_aliases (
  alias text primary key,
  canonical text not null
);

-- Known internal/external host aliases used by the test and container stacks.
-- Port and path stay part of the identity, so mapping the host alias does not
-- merge two different services on the same machine.
insert into public.mcp_endpoint_aliases (alias, canonical)
values
  ('ppid-mcp-server', '127.0.0.1'),
  ('dukcapil-mcp-server', '127.0.0.1'),
  ('dpmptsp-mcp-server', '127.0.0.1'),
  ('localhost', '127.0.0.1'),
  ('host.docker.internal', '127.0.0.1')
on conflict (alias) do update set canonical = excluded.canonical;

create or replace function private.canonical_mcp_endpoint(p_endpoint text)
returns text
language plpgsql
stable
set search_path to ''
as $$
declare
  v_match text[];
  v_scheme text;
  v_host text;
  v_port text;
  v_path text;
begin
  if p_endpoint is null or btrim(p_endpoint) = '' then
    return null;
  end if;
  v_match := regexp_match(
    btrim(p_endpoint),
    '^([A-Za-z][A-Za-z0-9+.-]*)://([^/:?#]+)(?::([0-9]+))?([^?#]*)$'
  );
  if v_match is null then
    return lower(rtrim(btrim(p_endpoint), '/'));
  end if;
  v_scheme := lower(v_match[1]);
  v_host := lower(v_match[2]);
  v_port := v_match[3];
  v_path := coalesce(nullif(v_match[4], ''), '/');
  v_path := rtrim(v_path, '/');
  if v_path = '' then
    v_path := '/';
  end if;
  v_host := coalesce(
    (select a.canonical from public.mcp_endpoint_aliases a where a.alias = v_host),
    v_host
  );
  return v_scheme || '://' || v_host || coalesce(':' || v_port, '') || v_path;
end;
$$;

create or replace function private.set_mcp_endpoint_identity()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  new.endpoint_identity := private.canonical_mcp_endpoint(new.endpoint);
  return new;
end;
$$;

drop trigger if exists mcp_connections_endpoint_identity on public.mcp_connections;
create trigger mcp_connections_endpoint_identity
  before insert or update of endpoint on public.mcp_connections
  for each row execute function private.set_mcp_endpoint_identity();

-- Refuse a connection owned by another institution (or the platform) that
-- points at an already registered endpoint. A same-owner second connection is
-- allowed on purpose: the product supports several connections per owner.
create or replace function private.assert_mcp_endpoint_owner_unique()
returns trigger
language plpgsql
set search_path to ''
as $$
declare
  v_conflict uuid;
begin
  if new.endpoint_identity is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.endpoint_identity, 0));
  select c.id into v_conflict
  from public.mcp_connections c
  where c.endpoint_identity = new.endpoint_identity
    and c.id <> new.id
    and (
      c.owner_scope <> new.owner_scope
      or c.institution_id is distinct from new.institution_id
    )
  limit 1;
  if v_conflict is not null then
    raise exception using
      errcode = '23505',
      message = 'MCP_ENDPOINT_ALREADY_REGISTERED',
      detail = v_conflict::text;
  end if;
  return new;
end;
$$;

drop trigger if exists mcp_connections_endpoint_owner_unique on public.mcp_connections;
create trigger mcp_connections_endpoint_owner_unique
  before insert or update of endpoint on public.mcp_connections
  for each row execute function private.assert_mcp_endpoint_owner_unique();

update public.mcp_connections c
set endpoint_identity = private.canonical_mcp_endpoint(c.endpoint)
where c.endpoint_identity is distinct from private.canonical_mcp_endpoint(c.endpoint);

create index if not exists mcp_connections_endpoint_identity_idx
  on public.mcp_connections (endpoint_identity);

-- ---------------------------------------------------------------------------
-- Identity changes invalidate publication and require a new discovery
-- ---------------------------------------------------------------------------

create or replace function private.guard_mcp_connection_identity()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if tg_op = 'UPDATE' and (
    new.endpoint is distinct from old.endpoint
    or new.reference_adapter is distinct from old.reference_adapter
    or new.auth_type is distinct from old.auth_type
    or new.encrypted_credential is distinct from old.encrypted_credential
    or new.credential_iv is distinct from old.credential_iv
    or new.credential_tag is distinct from old.credential_tag
  ) then
    new.published_revision := null;
    new.published_at := null;
    new.published_by := null;
    new.discovery_revision := old.discovery_revision + 1;
    new.skills_revision := old.discovery_revision + 1;
    new.status := 'unknown';
    new.health_metadata := '{}'::jsonb;
    new.last_checked_at := now();
    update public.mcp_tools set is_active = false where connection_id = old.id;
    update public.mcp_skills set is_active = false where connection_id = old.id;
  end if;
  return new;
end;
$$;

drop trigger if exists mcp_connections_identity_guard on public.mcp_connections;
create trigger mcp_connections_identity_guard
  before update on public.mcp_connections
  for each row execute function private.guard_mcp_connection_identity();

-- ---------------------------------------------------------------------------
-- Unique tool identity is per connection, not per display name
-- ---------------------------------------------------------------------------

update public.mcp_tools t
set qualified_name =
  coalesce(
    (select i.slug::text from public.institutions i where i.id = c.institution_id),
    'platform'
  ) || '/' || t.connection_id::text || '/' || t.name
from public.mcp_connections c
where c.id = t.connection_id;

-- Keep only the newest active row for each tool before enforcing the invariant.
update public.mcp_tools t
set is_active = false
where t.is_active
  and exists (
    select 1
    from public.mcp_tools newer
    where newer.connection_id = t.connection_id
      and newer.name = t.name
      and newer.discovery_revision > t.discovery_revision
      and newer.is_active
  );

drop index if exists public.mcp_tools_active_qualified_name_key;
create unique index if not exists mcp_tools_active_connection_name_key
  on public.mcp_tools (connection_id, name)
  where is_active;

-- ---------------------------------------------------------------------------
-- Shared runtime eligibility policy
-- ---------------------------------------------------------------------------

create or replace view public.mcp_runtime_connections as
select c.*
from public.mcp_connections c
left join public.institutions i on i.id = c.institution_id
where c.published_revision is not null
  and c.owner_scope = 'institution'
  and i.status = 'active';

create or replace function public.mcp_connection_runtime_eligible(p_connection_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1 from public.mcp_runtime_connections c where c.id = p_connection_id
  );
$$;

-- ---------------------------------------------------------------------------
-- Discovery keeps admin choices and only changes the draft revision
-- ---------------------------------------------------------------------------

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

  update public.mcp_tools set is_active = false where connection_id = p_connection_id;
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

-- ---------------------------------------------------------------------------
-- Skill selection keeps the admin choice
-- ---------------------------------------------------------------------------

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
  set is_active = p_is_active,
      admin_disabled = not p_is_active,
      updated_at = now()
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
  update public.mcp_tools
  set is_active = p_is_active,
      admin_disabled = not p_is_active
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

-- ---------------------------------------------------------------------------
-- Publish / withdraw
-- ---------------------------------------------------------------------------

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
    perform public.end_agent_service(v_conversation.conversation_id);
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

-- ---------------------------------------------------------------------------
-- Preserve legacy publication only for verified healthy institution drafts
-- ---------------------------------------------------------------------------

insert into public.audit_events (
  institution_id, actor_id, action, object_type, object_id, result, metadata
)
select c.institution_id, c.created_by,
       'mcp.connection_publication_retained', 'mcp_connection', c.id::text,
       'success',
       jsonb_build_object(
         'owner_scope', 'institution',
         'portal', 'migration',
         'crossOwner', false,
         'object', 'mcp_connection',
         'publishedRevision', c.discovery_revision,
         'source', '0017'
       )
from public.mcp_connections c
where c.owner_scope = 'institution'
  and c.published_revision is null
  and c.status = 'healthy'
  and c.discovery_revision > 0
  and exists (
    select 1 from public.mcp_tools t
    where t.connection_id = c.id
      and t.discovery_revision = c.discovery_revision
      and t.is_active
  )
  and exists (
    select 1 from public.institutions i
    where i.id = c.institution_id and i.status = 'active'
  );

update public.mcp_connections c
set published_revision = c.discovery_revision,
    published_at = now(),
    published_by = c.created_by
where c.owner_scope = 'institution'
  and c.published_revision is null
  and c.status = 'healthy'
  and c.discovery_revision > 0
  and exists (
    select 1 from public.mcp_tools t
    where t.connection_id = c.id
      and t.discovery_revision = c.discovery_revision
      and t.is_active
  )
  and exists (
    select 1 from public.institutions i
    where i.id = c.institution_id and i.status = 'active'
  );

-- ---------------------------------------------------------------------------
-- Offers and decisions resolve the published skill revision
-- ---------------------------------------------------------------------------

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
  if p_connection_id is null then
    raise exception 'SERVICE_OFFER_UNAVAILABLE';
  end if;
  if not exists (
    select 1
    from public.agent_conversations ac
    join public.mcp_skills s on s.id = p_skill_id
    join public.mcp_connections c on c.id = s.connection_id
    join public.mcp_skill_revisions sr
      on sr.skill_id = s.id
     and sr.revision = coalesce(p_skill_revision, c.published_revision)
    join public.institutions i on i.id = c.institution_id
    where ac.id = p_conversation_id
      and s.connection_id = p_connection_id
      and s.is_active
      and not s.admin_disabled
      and c.published_revision is not null
      and sr.revision = c.published_revision
      and (p_digest is null or p_digest = '' or sr.digest = p_digest)
      and i.status = 'active'
      and (
        (ac.institution_id is not null and c.institution_id = ac.institution_id)
        or ac.institution_id is null
      )
  ) then
    raise exception 'SERVICE_OFFER_UNAVAILABLE';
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

  -- Stop drafts and form data from a different service before activating the
  -- new one. Form drafts are closed when they do not belong to the new skill.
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

  -- Every draft from another connection loses its old consent, confirmation,
  -- and review card. A draft of the new service is rebased to the new
  -- activation version.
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

-- Keep end_agent_service from 0010 but close form drafts as well.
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
      updated_at = now()
  where conversation_id = p_conversation_id;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id and state = 'pending';

  return v_session.activation_version + 1;
end;
$$;
