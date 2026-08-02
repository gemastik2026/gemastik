create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;
create extension if not exists vector with schema extensions;

create type public.platform_role as enum ('platform_admin');
create type public.institution_status as enum ('active', 'inactive');
create type public.membership_status as enum ('active', 'inactive');
create type public.invitation_status as enum ('pending', 'accepted', 'expired', 'revoked');
create type public.agent_status as enum ('draft', 'published');
create type public.source_kind as enum ('file', 'text', 'url');
create type public.processing_status as enum ('pending', 'processing', 'ready', 'failed');
create type public.job_status as enum ('pending', 'processing', 'completed', 'failed');
create type public.mcp_auth_type as enum ('none', 'bearer_token');
create type public.connection_status as enum ('unknown', 'healthy', 'unhealthy');
create type public.run_target as enum ('draft', 'active_version');
create type public.run_status as enum ('passed', 'failed', 'unknown', 'confirmation_required');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email extensions.citext not null,
  display_name text,
  global_role public.platform_role,
  disabled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.institutions (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 160),
  slug extensions.citext not null unique check (slug::text ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  status public.institution_status not null default 'active',
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deactivated_at timestamptz,
  unique (id, slug)
);

create table public.institution_members (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'institution_admin' check (role = 'institution_admin'),
  status public.membership_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (institution_id, user_id)
);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  email extensions.citext not null,
  invited_by uuid not null references public.profiles(id),
  status public.invitation_status not null default 'pending',
  expires_at timestamptz not null,
  accepted_by uuid references public.profiles(id),
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index invitations_one_pending_idx
  on public.invitations (institution_id, email)
  where status = 'pending';

create table public.agents (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 2 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  instructions text not null default '' check (char_length(instructions) <= 8000),
  fallback_message text not null default 'Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.',
  status public.agent_status not null default 'draft',
  active_version_id uuid,
  lock_version integer not null default 1 check (lock_version > 0),
  created_by uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id)
);

create table public.skills (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  agent_id uuid not null,
  name text not null check (char_length(trim(name)) between 2 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  instructions text not null default '' check (char_length(instructions) <= 6000),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (agent_id, name),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade
);

create table public.skill_fields (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  skill_id uuid not null,
  field_key text not null check (field_key ~ '^[a-z][a-z0-9_]*$'),
  label text not null,
  field_type text not null check (field_type in ('text', 'textarea', 'email', 'phone', 'date', 'number', 'select', 'boolean')),
  is_required boolean not null default false,
  sort_order integer not null default 0,
  validation jsonb not null default '{}'::jsonb check (jsonb_typeof(validation) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (skill_id, field_key),
  foreign key (skill_id, institution_id)
    references public.skills(id, institution_id) on delete cascade
);

create table public.knowledge_sources (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  kind public.source_kind not null,
  title text not null check (char_length(trim(title)) between 2 and 200),
  storage_path text,
  content_text text,
  source_url text,
  mime_type text,
  byte_size bigint check (byte_size is null or byte_size between 0 and 20971520),
  status public.processing_status not null default 'pending',
  active_revision_id uuid,
  is_active boolean not null default true,
  last_error jsonb,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  check (
    (kind = 'file' and storage_path is not null and content_text is null and source_url is null) or
    (kind = 'text' and content_text is not null and storage_path is null and source_url is null) or
    (kind = 'url' and source_url is not null and storage_path is null and content_text is null)
  )
);

create table public.knowledge_source_revisions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  source_id uuid not null,
  revision_number integer not null check (revision_number > 0),
  status public.processing_status not null default 'pending',
  content_checksum text,
  chunk_count integer not null default 0 check (chunk_count >= 0),
  error jsonb,
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (source_id, revision_number),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade
);

alter table public.knowledge_sources
  add constraint knowledge_sources_active_revision_fk
  foreign key (active_revision_id, institution_id)
  references public.knowledge_source_revisions(id, institution_id);

create table public.knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  source_id uuid not null,
  revision_id uuid not null,
  chunk_index integer not null check (chunk_index >= 0),
  content text not null,
  location jsonb not null default '{}'::jsonb check (jsonb_typeof(location) = 'object'),
  checksum text not null,
  embedding extensions.vector(768) not null,
  created_at timestamptz not null default now(),
  unique (revision_id, checksum),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);

create table public.knowledge_jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  source_id uuid not null,
  revision_id uuid not null,
  status public.job_status not null default 'pending',
  progress integer not null default 0 check (progress between 0 and 100),
  attempt integer not null default 0 check (attempt between 0 and 3),
  lease_owner text,
  lease_expires_at timestamptz,
  available_at timestamptz not null default now(),
  error jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (id, institution_id),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);

create table public.mcp_connections (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 2 and 120),
  endpoint text not null,
  reference_adapter boolean not null default false,
  auth_type public.mcp_auth_type not null default 'none',
  encrypted_credential bytea,
  credential_iv bytea,
  credential_tag bytea,
  status public.connection_status not null default 'unknown',
  health_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(health_metadata) = 'object'),
  discovery_revision integer not null default 0 check (discovery_revision >= 0),
  last_checked_at timestamptz,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (institution_id, name),
  check (
    (auth_type = 'none' and encrypted_credential is null and credential_iv is null and credential_tag is null) or
    (auth_type = 'bearer_token' and encrypted_credential is not null and credential_iv is not null and credential_tag is not null)
  )
);

create table public.mcp_tools (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  connection_id uuid not null,
  name text not null,
  description text not null default '',
  input_schema jsonb not null check (jsonb_typeof(input_schema) = 'object'),
  capability_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(capability_metadata) = 'object'),
  discovery_revision integer not null check (discovery_revision > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (connection_id, discovery_revision, name),
  foreign key (connection_id, institution_id)
    references public.mcp_connections(id, institution_id) on delete cascade
);

create table public.agent_knowledge_scopes (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  agent_id uuid not null,
  skill_id uuid,
  source_id uuid not null,
  is_required boolean not null default false,
  created_at timestamptz not null default now(),
  unique (agent_id, skill_id, source_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade,
  foreign key (skill_id, institution_id)
    references public.skills(id, institution_id) on delete cascade,
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade
);

create table public.skill_mcp_tools (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  skill_id uuid not null,
  tool_id uuid not null,
  is_required boolean not null default false,
  is_mutation boolean not null default false,
  requires_confirmation boolean not null default false,
  created_at timestamptz not null default now(),
  unique (skill_id, tool_id),
  check (not is_mutation or requires_confirmation),
  foreign key (skill_id, institution_id)
    references public.skills(id, institution_id) on delete cascade,
  foreign key (tool_id, institution_id)
    references public.mcp_tools(id, institution_id) on delete cascade
);

create table public.agent_test_scenarios (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  agent_id uuid not null,
  name text not null,
  input text not null,
  assertions jsonb not null check (jsonb_typeof(assertions) = 'object'),
  is_required boolean not null default false,
  last_run_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade
);

create table public.agent_versions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  agent_id uuid not null,
  version_number integer not null check (version_number > 0),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  published_by uuid not null references public.profiles(id),
  published_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (agent_id, version_number),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade
);

alter table public.agents
  add constraint agents_active_version_fk
  foreign key (active_version_id, institution_id)
  references public.agent_versions(id, institution_id);

create table public.sandbox_runs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  agent_id uuid not null,
  scenario_id uuid,
  target public.run_target not null,
  version_id uuid,
  input text not null,
  response text,
  status public.run_status not null,
  assertions jsonb not null default '{}'::jsonb,
  citations jsonb not null default '[]'::jsonb,
  retrieval_trace jsonb not null default '[]'::jsonb,
  tool_trace jsonb not null default '[]'::jsonb,
  latency_ms integer check (latency_ms is null or latency_ms >= 0),
  error jsonb,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade,
  foreign key (scenario_id, institution_id)
    references public.agent_test_scenarios(id, institution_id),
  foreign key (version_id, institution_id)
    references public.agent_versions(id, institution_id)
);

alter table public.agent_test_scenarios
  add constraint agent_test_scenarios_last_run_fk
  foreign key (last_run_id, institution_id)
  references public.sandbox_runs(id, institution_id);

create table public.audit_events (
  id bigint generated always as identity primary key,
  institution_id uuid not null references public.institutions(id) on delete restrict,
  actor_id uuid not null references public.profiles(id),
  action text not null,
  object_type text not null,
  object_id text not null,
  result text not null check (result in ('success', 'failure', 'unknown')),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);
create index institution_members_user_status_idx
  on public.institution_members (user_id, status, institution_id);
create index institution_members_institution_idx on public.institution_members (institution_id);
create index invitations_institution_status_idx on public.invitations (institution_id, status, expires_at);
create index agents_institution_updated_idx on public.agents (institution_id, updated_at desc);
create index skills_agent_sort_idx on public.skills (agent_id, sort_order);
create index skill_fields_skill_sort_idx on public.skill_fields (skill_id, sort_order);
create index knowledge_sources_institution_status_idx
  on public.knowledge_sources (institution_id, status, updated_at desc) where is_active;
create index knowledge_revisions_source_idx on public.knowledge_source_revisions (source_id, revision_number desc);
create index knowledge_chunks_revision_idx on public.knowledge_chunks (revision_id, chunk_index);
create index knowledge_chunks_source_idx on public.knowledge_chunks (source_id);
create index knowledge_chunks_embedding_hnsw_idx
  on public.knowledge_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index knowledge_jobs_claim_idx
  on public.knowledge_jobs (available_at, created_at)
  where status in ('pending', 'processing');
create index mcp_connections_institution_idx on public.mcp_connections (institution_id);
create index mcp_tools_connection_revision_idx on public.mcp_tools (connection_id, discovery_revision desc);
create index agent_knowledge_agent_skill_idx on public.agent_knowledge_scopes (agent_id, skill_id);
create index agent_knowledge_source_idx on public.agent_knowledge_scopes (source_id);
create index skill_mcp_tools_skill_idx on public.skill_mcp_tools (skill_id);
create index skill_mcp_tools_tool_idx on public.skill_mcp_tools (tool_id);
create index agent_test_scenarios_agent_idx on public.agent_test_scenarios (agent_id, is_required);
create index agent_versions_agent_number_idx on public.agent_versions (agent_id, version_number desc);
create index sandbox_runs_agent_created_idx on public.sandbox_runs (agent_id, created_at desc);
create index audit_events_institution_created_idx on public.audit_events (institution_id, created_at desc);
create index audit_events_actor_idx on public.audit_events (actor_id, created_at desc);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('knowledge-files', 'knowledge-files', false, 20971520,
  array['application/pdf', 'text/markdown', 'text/plain']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
