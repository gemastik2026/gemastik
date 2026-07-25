-- ============================================================
-- Migration: Private session attachment aggregate & encrypted storage
-- ============================================================

-- ============================================================
-- Enum: agent_attachment_state
-- ============================================================
create type public.agent_attachment_state as enum (
  'uploading', 'validating', 'processing', 'ready',
  'attached_to_form', 'submitted', 'rejected', 'failed', 'expired', 'deleted'
);

-- ============================================================
-- Table: agent_attachments
-- ============================================================
create table public.agent_attachments (
  id uuid default gen_random_uuid() primary key,
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 260),
  declared_mime text not null check (char_length(declared_mime) between 1 and 127),
  detected_mime text check (char_length(detected_mime) between 1 and 127),
  byte_size bigint not null check (byte_size >= 0),
  checksum text not null check (char_length(checksum) = 64),
  state public.agent_attachment_state not null default 'uploading',
  object_ref text not null check (char_length(object_ref) between 1 and 512),
  object_iv text not null check (char_length(object_iv) = 24),
  object_authentication_tag text not null check (char_length(object_authentication_tag) = 32),
  expires_at timestamptz not null,
  safe_failure_code text check (safe_failure_code is null or char_length(safe_failure_code) <= 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index agent_attachments_conversation_id_idx on public.agent_attachments(conversation_id);

-- ============================================================
-- Table: agent_attachment_artifacts
-- ============================================================
create table public.agent_attachment_artifacts (
  id uuid default gen_random_uuid() primary key,
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  parser_version text not null check (char_length(parser_version) between 1 and 100),
  encrypted_artifact_ref text not null check (char_length(encrypted_artifact_ref) between 1 and 512),
  artifact_iv text not null check (char_length(artifact_iv) = 24),
  artifact_authentication_tag text not null check (char_length(artifact_authentication_tag) = 32),
  retrieval_namespace text not null check (char_length(retrieval_namespace) between 1 and 200),
  processing_state text not null default 'pending',
  location_summary text not null default '',
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index agent_attachment_artifacts_attachment_id_idx on public.agent_attachment_artifacts(attachment_id);

-- ============================================================
-- Table: agent_attachment_links
-- ============================================================
create table public.agent_attachment_links (
  id uuid default gen_random_uuid() primary key,
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  message_id uuid references public.agent_messages(id),
  operation text not null,
  field_key text not null,
  review_version integer,
  delivery_id uuid,
  created_at timestamptz not null default now()
);

create index agent_attachment_links_attachment_id_idx on public.agent_attachment_links(attachment_id);
create index agent_attachment_links_message_id_idx on public.agent_attachment_links(message_id);

-- ============================================================
-- Table: agent_attachment_deliveries
-- ============================================================
create table public.agent_attachment_deliveries (
  id uuid default gen_random_uuid() primary key,
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  operation text not null,
  published_version_id text not null,
  idempotency_key text not null,
  transfer_mode text not null,
  status text not null default 'pending',
  opaque_external_reference text,
  safe_failure_code text check (safe_failure_code is null or char_length(safe_failure_code) <= 100),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index agent_attachment_deliveries_idempotency_key_idx on public.agent_attachment_deliveries(idempotency_key);
create index agent_attachment_deliveries_attachment_id_idx on public.agent_attachment_deliveries(attachment_id);

-- ============================================================
-- Table: agent_attachment_jobs
-- ============================================================
create table public.agent_attachment_jobs (
  id uuid default gen_random_uuid() primary key,
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  job_kind text not null,
  idempotency_key text not null,
  status text not null default 'pending',
  attempt integer not null default 0,
  lease_owner text,
  lease_expires_at timestamptz,
  safe_failure_code text check (safe_failure_code is null or char_length(safe_failure_code) <= 100),
  created_at timestamptz not null default now()
);

create unique index agent_attachment_jobs_idempotency_key_idx on public.agent_attachment_jobs(idempotency_key);
create index agent_attachment_jobs_attachment_id_idx on public.agent_attachment_jobs(attachment_id);

-- ============================================================
-- Table: agent_attachment_actions
-- ============================================================
create table public.agent_attachment_actions (
  id uuid default gen_random_uuid() primary key,
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  action text not null,
  idempotency_key text not null,
  request_hash text not null,
  result_state text,
  created_at timestamptz not null default now()
);

create unique index agent_attachment_actions_idempotency_key_idx on public.agent_attachment_actions(idempotency_key);
create index agent_attachment_actions_attachment_id_idx on public.agent_attachment_actions(attachment_id);

-- ============================================================
-- RLS — all tables
-- ============================================================
alter table public.agent_attachments enable row level security;
alter table public.agent_attachment_artifacts enable row level security;
alter table public.agent_attachment_links enable row level security;
alter table public.agent_attachment_deliveries enable row level security;
alter table public.agent_attachment_jobs enable row level security;
alter table public.agent_attachment_actions enable row level security;

revoke all on all tables in schema public from anon, authenticated;

-- ============================================================
-- Storage bucket: agent-attachments (private, 20 MiB)
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agent-attachments', 'agent-attachments', false, 20971520, null)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- ============================================================
-- Grants — only service_role
-- ============================================================
grant all on all tables in schema public to service_role;
