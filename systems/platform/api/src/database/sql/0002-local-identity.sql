-- Local identity and server-side sessions. This replaces Supabase Auth.
alter table auth.users
  add column if not exists password_hash text,
  add column if not exists email_confirmed_at timestamptz,
  add column if not exists disabled_at timestamptz,
  add column if not exists last_sign_in_at timestamptz;

create table if not exists auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  ip text,
  user_agent text
);
create index if not exists auth_sessions_user_idx
  on auth.sessions (user_id, expires_at desc);
create index if not exists auth_sessions_active_idx
  on auth.sessions (token_hash, expires_at)
  where revoked_at is null;

create table if not exists auth.password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists auth_password_reset_user_idx
  on auth.password_reset_tokens (user_id, expires_at desc);

-- Durable outbox for invitation and password-reset email. A deployment may
-- attach an SMTP/API delivery worker; the API never depends on a hosted auth
-- provider to deliver links.
create table if not exists auth.email_outbox (
  id uuid primary key default gen_random_uuid(),
  to_email extensions.citext not null,
  subject text not null,
  body text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  failed_at timestamptz,
  failure_code text
);
create index if not exists auth_email_outbox_pending_idx
  on auth.email_outbox (created_at)
  where sent_at is null and failed_at is null;

-- Anonymous citizen sessions are separate from staff accounts. The binding
-- hash remains the only value stored by the agent conversation table.
create table if not exists auth.citizen_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  conversation_id uuid references public.agent_conversations(id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table public.invitations
  add column if not exists token_hash text unique;
create index if not exists invitations_token_hash_idx
  on public.invitations (token_hash)
  where token_hash is not null;

-- Idempotent bootstrap ledger. A rerun updates the same row and never
-- duplicates seeded accounts, institutions, agents, or configuration.
create table if not exists public.platform_bootstrap_state (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Short-lived upload intents for knowledge and skill packages. The object
-- bytes live in S3-compatible storage; only metadata is stored here.
create table if not exists public.storage_upload_intents (
  id uuid primary key default gen_random_uuid(),
  owner_kind text not null check (owner_kind in ('institution', 'platform', 'citizen')),
  owner_id text,
  bucket text not null,
  object_key text not null,
  content_type text not null,
  max_bytes bigint not null check (max_bytes > 0),
  created_by uuid references public.profiles(id),
  expires_at timestamptz not null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (bucket, object_key)
);

-- Signed URL access log: every issued URL is tied to the resource owner.
create table if not exists public.storage_access_events (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id),
  citizen_session_hash text,
  bucket text not null,
  object_key text not null,
  operation text not null check (operation in ('download', 'upload')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists storage_access_object_idx
  on public.storage_access_events (bucket, object_key, created_at desc);

select pg_catalog.set_config('search_path', 'public', false);
