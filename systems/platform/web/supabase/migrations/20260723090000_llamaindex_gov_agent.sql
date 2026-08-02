-- LlamaIndex vector store + Gov-Agent conversation persistence schema
-- Replaces knowledge_chunks with vector-store batches and adds agent
-- conversation lifecycle (messages, workflow snapshots, encrypted vault,
-- turn tracking, audit events, rate limiting).

-- ============================================================
-- Types
-- ============================================================

create type public.knowledge_batch_status as enum ('building','validated','active','failed','disabled');
create type public.agent_message_role as enum ('user','assistant');
create type public.agent_message_status as enum ('committed','failed');
create type public.agent_turn_status as enum ('running','completed','failed','unknown');

-- ============================================================
-- Table: knowledge_ingestion_batches
-- ============================================================

create table public.knowledge_ingestion_batches (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  agent_version_id uuid not null,
  skill_id uuid,
  source_id uuid not null,
  revision_id uuid not null,
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  status public.knowledge_batch_status not null default 'building',
  node_count integer not null default 0 check (node_count >= 0),
  embedding_dimensions integer not null default 768 check (embedding_dimensions = 768),
  validation jsonb not null default '{}'::jsonb check (jsonb_typeof(validation) = 'object'),
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  unique nulls not distinct (revision_id, agent_version_id, skill_id, pipeline_hash),
  unique (id, institution_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade,
  foreign key (agent_version_id, institution_id)
    references public.agent_versions(id, institution_id),
  foreign key (skill_id, institution_id)
    references public.skills(id, institution_id) on delete cascade,
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);

-- ============================================================
-- Table: llamaindex_nodes
-- ============================================================

create table public.llamaindex_nodes (
  id uuid primary key,
  content text not null,
  metadata jsonb not null check (jsonb_typeof(metadata) = 'object'),
  embedding extensions.vector(768) not null,
  ingestion_batch_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (ingestion_batch_id)
    references public.knowledge_ingestion_batches(id) on delete cascade
);

create index llamaindex_nodes_embedding_hnsw_idx
  on public.llamaindex_nodes using hnsw (embedding extensions.vector_cosine_ops);
create index llamaindex_nodes_metadata_gin_idx on public.llamaindex_nodes using gin (metadata);
create index llamaindex_nodes_batch_idx on public.llamaindex_nodes (ingestion_batch_id);

-- ============================================================
-- Trigger: auto-set ingestion_batch_id and validate metadata
-- ============================================================

create function public.set_llamaindex_node_batch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.ingestion_batch_id := (new.metadata ->> 'ingestion_batch_id')::uuid;
  if new.metadata ->> 'institution_id' is null
     or new.metadata ->> 'agent_version_id' is null
     or new.metadata ->> 'source_id' is null
     or new.metadata ->> 'revision_id' is null
     or new.metadata ->> 'source_title' is null
     or new.metadata ->> 'document_location' is null
     or new.metadata ->> 'publication_status' is null then
    raise exception using errcode = '23514', message = 'LLAMAINDEX_METADATA_REQUIRED';
  end if;
  return new;
end;
$$;

create trigger llamaindex_nodes_set_batch
before insert on public.llamaindex_nodes
for each row execute function public.set_llamaindex_node_batch();

-- ============================================================
-- Table: agent_conversations
-- ============================================================

create table public.agent_conversations (
  id uuid primary key default gen_random_uuid(),
  binding_hash text not null check (binding_hash ~ '^[a-f0-9]{64}$'),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  agent_version_id uuid not null,
  public_state text not null check (public_state in (
    'routing','answering','awaiting_consent','collecting_fields','awaiting_review',
    'awaiting_confirmation','executing_tool','completed','handoff','failed'
  )),
  version integer not null default 0 check (version >= 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (agent_id, institution_id)
    references public.agents(id, institution_id) on delete cascade,
  foreign key (agent_version_id, institution_id)
    references public.agent_versions(id, institution_id)
);

create index agent_conversations_binding_expiry_idx
  on public.agent_conversations (binding_hash, expires_at);

-- ============================================================
-- Table: agent_messages
-- ============================================================

create table public.agent_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  ordinal integer not null check (ordinal >= 0),
  role public.agent_message_role not null,
  content text not null,
  status public.agent_message_status not null,
  citations jsonb not null default '[]'::jsonb check (jsonb_typeof(citations) = 'array'),
  created_at timestamptz not null default now(),
  unique (conversation_id, ordinal)
);

create index agent_messages_conversation_ordinal_idx
  on public.agent_messages (conversation_id, ordinal);

-- ============================================================
-- Table: agent_workflow_snapshots
-- ============================================================

create table public.agent_workflow_snapshots (
  conversation_id uuid primary key references public.agent_conversations(id) on delete cascade,
  workflow_snapshot jsonb not null check (jsonb_typeof(workflow_snapshot) = 'object'),
  workflow_engine_snapshot jsonb not null check (jsonb_typeof(workflow_engine_snapshot) = 'object'),
  schema_version integer not null check (schema_version = 1),
  conversation_version integer not null check (conversation_version >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- Table: agent_sensitive_values
-- ============================================================

create table public.agent_sensitive_values (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  purpose text not null check (char_length(purpose) between 1 and 120),
  field_key text not null check (field_key ~ '^[a-z][a-z0-9_]*$'),
  ciphertext bytea not null,
  iv bytea not null check (octet_length(iv) = 12),
  authentication_tag bytea not null check (octet_length(authentication_tag) = 16),
  expires_at timestamptz not null,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create index agent_sensitive_values_expiry_idx
  on public.agent_sensitive_values (expires_at) where deleted_at is null;

-- ============================================================
-- Table: agent_turns
-- ============================================================

create table public.agent_turns (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  idempotency_key text not null,
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  expected_version integer not null,
  status public.agent_turn_status not null,
  final_state text,
  final_version integer,
  message_id uuid references public.agent_messages(id),
  safe_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (conversation_id, idempotency_key)
);

-- ============================================================
-- Table: agent_events
-- ============================================================

create table public.agent_events (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  correlation_id uuid not null,
  event_type text not null check (event_type in (
    'routing','retrieval','consent','confirmation','tool_execution','fallback',
    'error','unknown','handoff'
  )),
  public_state text not null,
  outcome text not null check (outcome in ('success','failure','retryable','unknown','handoff')),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index agent_events_expiry_idx on public.agent_events (expires_at);

-- ============================================================
-- Table: agent_rate_limits
-- ============================================================

create table public.agent_rate_limits (
  bucket_key text not null,
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (bucket_key, window_started_at)
);

-- ============================================================
-- Function: match_documents
-- ============================================================

create or replace function public.match_documents(
  query_embedding extensions.vector(768),
  match_count integer,
  filter jsonb
)
returns table (
  id uuid, content text, metadata jsonb, embedding extensions.vector(768), similarity double precision
)
language plpgsql set search_path = '' as $$
begin
  return query
  select node.id, node.content, node.metadata, node.embedding,
         (1 - (node.embedding operator(extensions.<=>) query_embedding))::double precision as similarity
  from public.llamaindex_nodes node
  join public.knowledge_ingestion_batches batch on batch.id = node.ingestion_batch_id
  where batch.status = 'active'
    and node.metadata @> filter
  order by node.embedding operator(extensions.<=>) query_embedding
  limit least(greatest(match_count, 1), 12);
end;
$$;

-- ============================================================
-- Function: activate_knowledge_ingestion_batches
-- ============================================================

create or replace function public.activate_knowledge_ingestion_batches(
  revision_id uuid,
  expected_batch_ids uuid[]
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_source public.knowledge_sources%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_job public.knowledge_jobs%rowtype;
  v_batch public.knowledge_ingestion_batches%rowtype;
  v_batch_id uuid;
  v_institution_id uuid;
  v_node_count integer;
  v_total_node_count integer := 0;
  v_missing boolean := false;
begin
  select * into v_revision from public.knowledge_source_revisions
    where id = revision_id
    for update;

  if v_revision.id is null then
    raise exception using errcode = '02000', message = 'REVISION_NOT_FOUND';
  end if;

  v_institution_id := v_revision.institution_id;

  select * into v_source from public.knowledge_sources
    where id = v_revision.source_id and institution_id = v_institution_id
    for update;

  if v_source.id is null then
    raise exception using errcode = '02000', message = 'SOURCE_NOT_FOUND';
  end if;

  select * into v_job from public.knowledge_jobs
    where knowledge_jobs.revision_id = activate_knowledge_ingestion_batches.revision_id
    and knowledge_jobs.institution_id = v_institution_id
    for update;

  foreach v_batch_id in array expected_batch_ids
  loop
    select * into v_batch from public.knowledge_ingestion_batches
      where id = v_batch_id and institution_id = v_institution_id
      for update;

    if v_batch.id is null then
      v_missing := true;
      continue;
    end if;

    if v_batch.status != 'validated' then
      raise exception using errcode = '23514', message = 'BATCH_NOT_VALIDATED';
    end if;

    select count(*) into v_node_count
    from public.llamaindex_nodes
    where ingestion_batch_id = v_batch_id;

    if v_node_count != v_batch.node_count then
      raise exception using errcode = '23514', message = 'NODE_COUNT_MISMATCH';
    end if;

    v_total_node_count := v_total_node_count + v_node_count;
  end loop;

  if v_missing then
    raise exception using errcode = '02000', message = 'BATCH_NOT_FOUND';
  end if;

  update public.knowledge_ingestion_batches
  set status = 'disabled'
  where institution_id = v_institution_id
    and agent_version_id in (
      select distinct agent_version_id
      from public.knowledge_ingestion_batches
      where id = any(expected_batch_ids)
    )
    and status = 'active';

  update public.knowledge_ingestion_batches
  set status = 'active', activated_at = now()
  where id = any(expected_batch_ids);

  update public.knowledge_source_revisions
  set status = 'ready', activated_at = now(), chunk_count = v_total_node_count
  where id = revision_id;

  update public.knowledge_sources
  set active_revision_id = revision_id, status = 'ready', updated_at = now()
  where id = v_revision.source_id;

  update public.knowledge_jobs
  set status = 'completed', completed_at = now()
  where knowledge_jobs.revision_id = activate_knowledge_ingestion_batches.revision_id;
end;
$$;

-- ============================================================
-- Function: consume_agent_rate_limit
-- ============================================================

create or replace function public.consume_agent_rate_limit(
  bucket_key text,
  maximum integer,
  window_seconds integer
)
returns boolean
language plpgsql set search_path = '' as $$
declare
  current_count integer;
  v_window_start timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(bucket_key, 0));

  v_window_start := date_trunc('second', now()) -
    (extract(epoch from now())::bigint % window_seconds) * interval '1 second';

  insert into public.agent_rate_limits (bucket_key, window_started_at, request_count)
  values (bucket_key, v_window_start, 1)
  on conflict (bucket_key, window_started_at) do update set
    request_count = agent_rate_limits.request_count + 1;

  select request_count into current_count
  from public.agent_rate_limits
  where bucket_key = consume_agent_rate_limit.bucket_key
    and window_started_at = v_window_start;

  return current_count <= maximum;
end;
$$;

-- ============================================================
-- Function: purge_expired_agent_data
-- ============================================================

create or replace function public.purge_expired_agent_data(now_at timestamptz default now())
returns void
language plpgsql set search_path = '' as $$
begin
  delete from public.agent_conversations where expires_at < now_at;
  delete from public.agent_sensitive_values where expires_at < now_at or deleted_at is not null;
  delete from public.agent_events where expires_at < now_at;
  delete from public.agent_rate_limits where window_started_at < now_at - interval '1 hour';
end;
$$;

-- ============================================================
-- Function: delete_agent_conversation
-- ============================================================

create or replace function public.delete_agent_conversation(
  target_conversation_id uuid,
  target_binding_hash text
)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.agent_conversations
  where id = target_conversation_id and binding_hash = target_binding_hash;
  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND_OR_OWNED';
  end if;
end;
$$;

-- ============================================================
-- Function: commit_agent_workflow_boundary
-- ============================================================

create or replace function public.commit_agent_workflow_boundary(
  p_conversation_id uuid,
  p_turn_id uuid,
  p_expected_version integer,
  p_state text,
  p_workflow_snapshot jsonb,
  p_workflow_engine_snapshot jsonb,
  p_messages jsonb,
  p_event_type text,
  p_event_outcome text,
  p_event_metadata jsonb,
  p_correlation_id uuid
)
returns table (
  new_version integer,
  message_ids uuid[]
)
language plpgsql security definer set search_path = '' as $$
declare
  v_conversation record;
  v_new_version integer;
  v_message_ids uuid[];
  v_message_record record;
  v_ordinal integer;
begin
  select version, public_state into v_conversation
  from public.agent_conversations
  where id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND';
  end if;
  if v_conversation.version != p_expected_version then
    raise exception using errcode = '23514', message = 'VERSION_CONFLICT';
  end if;

  if not exists (
    select 1 from public.agent_turns
    where id = p_turn_id and conversation_id = p_conversation_id and status = 'running'
  ) then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND_OR_NOT_RUNNING';
  end if;

  v_new_version := v_conversation.version + 1;

  select coalesce(max(ordinal) + 1, 0) into v_ordinal
  from public.agent_messages where conversation_id = p_conversation_id;

  for v_message_record in select * from jsonb_to_recordset(p_messages) as x(
    id uuid, role text, content text, citations jsonb
  )
  loop
    insert into public.agent_messages (id, conversation_id, ordinal, role, content, status, citations)
    values (v_message_record.id, p_conversation_id, v_ordinal, v_message_record.role::agent_message_role,
            v_message_record.content, 'committed', v_message_record.citations);
    v_message_ids := array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  insert into public.agent_workflow_snapshots
    (conversation_id, workflow_snapshot, workflow_engine_snapshot, schema_version, conversation_version)
  values (p_conversation_id, p_workflow_snapshot, p_workflow_engine_snapshot, 1, v_new_version)
  on conflict (conversation_id) do update set
    workflow_snapshot = excluded.workflow_snapshot,
    workflow_engine_snapshot = excluded.workflow_engine_snapshot,
    conversation_version = excluded.conversation_version,
    updated_at = now();

  update public.agent_conversations
  set version = v_new_version, public_state = p_state, updated_at = now()
  where id = p_conversation_id;

  insert into public.agent_events
    (conversation_id, correlation_id, event_type, public_state, outcome, metadata, expires_at)
  values (
    p_conversation_id, p_correlation_id, p_event_type, p_state, p_event_outcome,
    p_event_metadata, now() + interval '30 days'
  );

  return query select v_new_version, v_message_ids;
end;
$$;

-- ============================================================
-- RLS and Grants
-- ============================================================

alter table public.knowledge_ingestion_batches enable row level security;
alter table public.llamaindex_nodes enable row level security;
alter table public.agent_conversations enable row level security;
alter table public.agent_messages enable row level security;
alter table public.agent_workflow_snapshots enable row level security;
alter table public.agent_sensitive_values enable row level security;
alter table public.agent_turns enable row level security;
alter table public.agent_events enable row level security;
alter table public.agent_rate_limits enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all functions in schema public to service_role;
grant all on all sequences in schema public to service_role;

grant all on public.knowledge_ingestion_batches to service_role;
grant all on public.llamaindex_nodes to service_role;
grant all on public.agent_conversations to service_role;
grant all on public.agent_messages to service_role;
grant all on public.agent_workflow_snapshots to service_role;
grant all on public.agent_sensitive_values to service_role;
grant all on public.agent_turns to service_role;
grant all on public.agent_events to service_role;
grant all on public.agent_rate_limits to service_role;
