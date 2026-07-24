create type public.web_scrape_operation as enum ('scrape', 'batch_scrape', 'map', 'crawl');
create type public.web_scrape_config_state as enum ('active', 'paused', 'disabled');
create type public.web_scrape_trigger as enum ('manual', 'schedule', 'map_selection', 'rescrape');
create type public.web_scrape_run_state as enum (
  'queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling',
  'completed', 'completed_with_errors', 'failed', 'cancelled'
);
create type public.web_scrape_candidate_state as enum (
  'discovered', 'fetching', 'processing', 'ready_for_review',
  'kept', 'discarded', 'failed', 'retrying', 'expired'
);
create type public.web_scrape_run_item_outcome as enum ('discovered', 'skipped', 'processed', 'failed');
create type public.web_scrape_bulk_action as enum ('keep', 'discard', 'reprocess', 'retry');
create type public.web_scrape_bulk_state as enum (
  'pending', 'processing', 'completed', 'completed_with_errors', 'failed'
);
create type public.web_scrape_bulk_item_state as enum ('pending', 'processing', 'succeeded', 'failed');

create table public.web_scrape_configs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  target_agent_id uuid not null,
  name text not null check (char_length(name) between 2 and 200),
  operation public.web_scrape_operation not null,
  seed_urls jsonb not null check (
    jsonb_typeof(seed_urls) = 'array'
    and jsonb_array_length(seed_urls) between 1 and 100
  ),
  allowed_domains text[] not null check (cardinality(allowed_domains) between 1 and 100),
  include_paths text[] not null default '{}',
  exclude_paths text[] not null default '{}',
  max_pages integer check (max_pages between 1 and 1000),
  max_depth integer check (max_depth between 1 and 10),
  max_items integer check (max_items between 1 and 5000),
  max_document_bytes integer not null check (max_document_bytes between 1 and 104857600),
  candidate_retention_days integer not null default 30
    check (candidate_retention_days between 1 and 365),
  oldest_content_date date,
  asset_types text[] not null default '{}',
  noise_selectors text[] not null default '{}',
  schedule_cron text,
  timezone text not null,
  next_run_at timestamptz,
  schedule_lease_owner text,
  schedule_lease_expires_at timestamptz,
  authentication_mode text not null default 'public' check (authentication_mode = 'public'),
  state public.web_scrape_config_state not null default 'active',
  version integer not null default 1 check (version > 0),
  created_by uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (target_agent_id, institution_id)
    references public.agents(id, institution_id) on delete restrict,
  check (
    operation in ('scrape', 'batch_scrape')
    or max_pages is not null or max_depth is not null
    or max_items is not null or oldest_content_date is not null
  )
);

create table public.web_scrape_runs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  config_id uuid not null,
  config_version integer not null check (config_version > 0),
  config_snapshot jsonb not null check (jsonb_typeof(config_snapshot) = 'object'),
  input_urls jsonb check (input_urls is null or jsonb_typeof(input_urls) = 'array'),
  operation public.web_scrape_operation not null,
  trigger public.web_scrape_trigger not null,
  trigger_actor_id uuid references public.profiles(id),
  parent_run_id uuid,
  firecrawl_job_id text,
  state public.web_scrape_run_state not null default 'queued',
  cancel_requested_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  available_at timestamptz not null default now(),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  counts jsonb not null default
    '{"discovered":0,"fetched":0,"processed":0,"unchanged":0,"failed":0,"kept":0,"discarded":0}'::jsonb
    check (jsonb_typeof(counts) = 'object'),
  failure_code text,
  failure_summary text check (failure_summary is null or char_length(failure_summary) <= 500),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (config_id, institution_id)
    references public.web_scrape_configs(id, institution_id) on delete restrict,
  foreign key (parent_run_id, institution_id)
    references public.web_scrape_runs(id, institution_id) on delete restrict
);

create unique index web_scrape_runs_one_active_config_idx
  on public.web_scrape_runs(config_id)
  where state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');
create index web_scrape_runs_claim_idx
  on public.web_scrape_runs(available_at, created_at, id)
  where state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

create table public.web_scrape_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  config_id uuid not null,
  canonical_url text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  active_scrape_revision_id uuid,
  knowledge_source_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  constraint web_scrape_items_config_canonical_key unique (config_id, canonical_url),
  foreign key (config_id, institution_id)
    references public.web_scrape_configs(id, institution_id) on delete cascade,
  foreign key (knowledge_source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete restrict
);

create table public.web_scrape_item_revisions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  item_id uuid not null,
  run_id uuid not null,
  canonical_url text not null,
  final_url text not null,
  media_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  raw_checksum text not null check (raw_checksum ~ '^[a-f0-9]{64}$'),
  normalized_checksum text not null check (normalized_checksum ~ '^[a-f0-9]{64}$'),
  original_storage_key text not null,
  normalized_storage_key text,
  derivative_storage_key text,
  candidate_workspace_key text not null check (candidate_workspace_key ~ '^[a-f0-9]{64}$'),
  candidate_document_key text not null check (candidate_document_key ~ '^[a-f0-9]{64}$'),
  pipeline_hash text check (pipeline_hash is null or pipeline_hash ~ '^[a-f0-9]{64}$'),
  firecrawl_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(firecrawl_metadata) = 'object'),
  state public.web_scrape_candidate_state not null,
  failed_phase text,
  failure_code text,
  retryable boolean not null default false,
  attempt integer not null default 0 check (attempt >= 0),
  promoted_revision_id uuid,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (item_id, normalized_checksum),
  foreign key (item_id, institution_id)
    references public.web_scrape_items(id, institution_id) on delete cascade,
  foreign key (run_id, institution_id)
    references public.web_scrape_runs(id, institution_id) on delete restrict,
  foreign key (promoted_revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete restrict
);

alter table public.web_scrape_items
  add constraint web_scrape_items_active_revision_fkey
  foreign key (active_scrape_revision_id, institution_id)
  references public.web_scrape_item_revisions(id, institution_id) on delete restrict;

create table public.web_scrape_run_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  run_id uuid not null,
  item_id uuid not null,
  revision_id uuid,
  outcome public.web_scrape_run_item_outcome not null,
  failure_code text,
  created_at timestamptz not null default now(),
  unique (run_id, item_id, revision_id),
  foreign key (run_id, institution_id)
    references public.web_scrape_runs(id, institution_id) on delete cascade,
  foreign key (item_id, institution_id)
    references public.web_scrape_items(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete restrict
);

create table public.web_scrape_bulk_operations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  action public.web_scrape_bulk_action not null,
  idempotency_key uuid not null,
  actor_id uuid not null references public.profiles(id),
  state public.web_scrape_bulk_state not null default 'pending',
  total_count integer not null check (total_count between 1 and 5000),
  succeeded_count integer not null default 0 check (succeeded_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (id, institution_id),
  constraint web_scrape_bulk_operations_scope_idempotency_key
    unique (institution_id, idempotency_key)
);

create table public.web_scrape_bulk_operation_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  operation_id uuid not null,
  revision_id uuid not null,
  state public.web_scrape_bulk_item_state not null default 'pending',
  attempt integer not null default 0 check (attempt >= 0),
  lease_owner text,
  lease_expires_at timestamptz,
  failure_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (operation_id, revision_id),
  foreign key (operation_id, institution_id)
    references public.web_scrape_bulk_operations(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete restrict
);

create index web_scrape_configs_due_idx
  on public.web_scrape_configs(next_run_at, id)
  where state = 'active' and schedule_cron is not null;
create index web_scrape_revisions_review_idx
  on public.web_scrape_item_revisions(institution_id, state, created_at desc, id);
create index web_scrape_bulk_items_claim_idx
  on public.web_scrape_bulk_operation_items(created_at, id)
  where state in ('pending', 'processing');

alter table public.web_scrape_configs enable row level security;
revoke insert, update, delete on public.web_scrape_configs from anon, authenticated;
grant select on public.web_scrape_configs to authenticated;
grant select, insert, update, delete on public.web_scrape_configs to service_role;
create policy web_scrape_configs_tenant_select on public.web_scrape_configs
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

alter table public.web_scrape_runs enable row level security;
revoke insert, update, delete on public.web_scrape_runs from anon, authenticated;
grant select on public.web_scrape_runs to authenticated;
grant select, insert, update, delete on public.web_scrape_runs to service_role;
create policy web_scrape_runs_tenant_select on public.web_scrape_runs
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

alter table public.web_scrape_items enable row level security;
revoke insert, update, delete on public.web_scrape_items from anon, authenticated;
grant select on public.web_scrape_items to authenticated;
grant select, insert, update, delete on public.web_scrape_items to service_role;
create policy web_scrape_items_tenant_select on public.web_scrape_items
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

alter table public.web_scrape_item_revisions enable row level security;
revoke insert, update, delete on public.web_scrape_item_revisions from anon, authenticated;
grant select on public.web_scrape_item_revisions to authenticated;
grant select, insert, update, delete on public.web_scrape_item_revisions to service_role;
create policy web_scrape_item_revisions_tenant_select on public.web_scrape_item_revisions
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

alter table public.web_scrape_run_items enable row level security;
revoke insert, update, delete on public.web_scrape_run_items from anon, authenticated;
grant select on public.web_scrape_run_items to authenticated;
grant select, insert, update, delete on public.web_scrape_run_items to service_role;
create policy web_scrape_run_items_tenant_select on public.web_scrape_run_items
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

alter table public.web_scrape_bulk_operations enable row level security;
revoke insert, update, delete on public.web_scrape_bulk_operations from anon, authenticated;
grant select on public.web_scrape_bulk_operations to authenticated;
grant select, insert, update, delete on public.web_scrape_bulk_operations to service_role;
create policy web_scrape_bulk_operations_tenant_select on public.web_scrape_bulk_operations
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

alter table public.web_scrape_bulk_operation_items enable row level security;
revoke insert, update, delete on public.web_scrape_bulk_operation_items from anon, authenticated;
grant select on public.web_scrape_bulk_operation_items to authenticated;
grant select, insert, update, delete on public.web_scrape_bulk_operation_items to service_role;
create policy web_scrape_bulk_operation_items_tenant_select on public.web_scrape_bulk_operation_items
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));
