create extension if not exists vector;
create extension if not exists age cascade;

create table if not exists gemastik_ai_plane_schema (
  singleton boolean primary key default true check (singleton),
  schema_version integer not null check (schema_version = 1),
  applied_at timestamptz not null default now()
);
insert into gemastik_ai_plane_schema (singleton, schema_version)
values (true, 1)
on conflict (singleton) do update set schema_version = excluded.schema_version;

create table if not exists gemastik_request_nonces (
  fingerprint text primary key check (fingerprint ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists gemastik_request_nonces_expiry_idx
  on gemastik_request_nonces (expires_at);

create table if not exists gemastik_mutation_results (
  idempotency_key uuid primary key,
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  state text not null check (state in ('running', 'completed')),
  status_code integer check (status_code is null or status_code between 200 and 599),
  response jsonb check (response is null or jsonb_typeof(response) = 'object'),
  lease_expires_at timestamptz not null default (now() + interval '2 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists gemastik_mutation_results_running_idx
  on gemastik_mutation_results (updated_at)
  where state = 'running';

create table if not exists gemastik_documents (
  workspace_key text not null check (workspace_key ~ '^[a-f0-9]{64}$'),
  document_key text not null check (document_key ~ '^[a-f0-9]{64}$'),
  media_type text not null check (
    media_type in (
      'application/pdf',
      'text/plain',
      'text/markdown',
      'text/x-markdown',
      'text/html',
      'image/png',
      'image/jpeg',
      'image/webp',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    )
  ),
  content_checksum text not null check (content_checksum ~ '^[a-f0-9]{64}$'),
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_key, document_key)
);
revoke all on gemastik_documents from public;

revoke all on gemastik_ai_plane_schema, gemastik_request_nonces, gemastik_mutation_results
from public;
