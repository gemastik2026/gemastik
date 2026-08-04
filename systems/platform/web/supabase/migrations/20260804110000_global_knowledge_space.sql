-- Destructive global cutover.  This migration intentionally has no default or
-- backfill for knowledge_space_id: it only succeeds after the maintenance
-- window has purged the old resource rows.

create table public.knowledge_spaces (
  id text primary key check (id = 'global'),
  created_at timestamptz not null default now()
);

insert into public.knowledge_spaces (id) values ('global');

alter table public.knowledge_spaces enable row level security;
revoke all on public.knowledge_spaces from public, anon, authenticated;
grant select on public.knowledge_spaces to service_role;

-- Remove tenant RPCs before removing the tenant columns.  The migration
-- deliberately does not retain compatibility overloads or backfill helpers.
do $drop_knowledge_functions$
declare
  fn record;
begin
  for fn in
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'private' and p.proname in (
      'assert_knowledge_admin', 'assert_web_scrape_job_admin', 'recompute_web_scrape_job'
    ))
       or (n.nspname = 'public' and p.proname in (
      'approve_knowledge_draft', 'approve_knowledge_parse_draft',
      'backfill_knowledge_revision_snapshot', 'create_knowledge_file_draft',
      'create_knowledge_text_source_with_snapshot', 'create_knowledge_upload_batch',
      'create_knowledge_url_source_with_snapshot', 'create_web_scrape_job',
      'create_web_scrape_jobs_from_map_selections', 'deactivate_knowledge_source',
      'delete_web_scrape_job', 'finalize_knowledge_snapshot_backfill',
      'find_or_create_web_scrape_source', 'match_knowledge_chunks_for_sources',
      'prepare_web_scrape_promotion', 'refresh_knowledge_batch_status',
      'reject_knowledge_draft', 'reparse_knowledge_source',
      'request_knowledge_publication', 'request_lightrag_source_deactivation',
      'request_web_scrape_cancel', 'request_web_scrape_retry',
      'request_web_scrape_review', 'reset_knowledge_draft',
      'retry_knowledge_parse', 'save_knowledge_draft',
      'save_knowledge_source_revision'
    ))
  loop
    execute format('drop function %I.%I(%s)', fn.nspname, fn.proname, fn.args);
  end loop;
end
$drop_knowledge_functions$;

-- Drop policies and every tenant-dependent FK/unique/index object on the
-- Knowledge and Web Scraping tables.  Other platform resources retain their
-- institution boundary.
do $drop_global_tenant_objects$
declare
  affected constant text[] := array[
    'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
    'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
    'knowledge_indexed_documents', 'knowledge_publication_jobs',
    'lightrag_document_mappings', 'lightrag_reindex_campaigns',
    'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
    'web_scrape_items', 'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys', 'web_scrape_workers'
  ];
  row record;
begin
  for row in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public' and tablename = any(affected)
  loop
    execute format('drop policy %I on %I.%I', row.policyname, row.schemaname, row.tablename);
  end loop;

  for row in
    select c.conrelid::regclass as relation_name, c.conname
    from pg_constraint c
    join pg_class rel on rel.oid = c.conrelid
    join pg_namespace rel_ns on rel_ns.oid = rel.relnamespace
    where c.connamespace = 'public'::regnamespace
      and (
        (rel_ns.nspname = 'public' and rel.relname = any(affected))
        or exists (
          select
          from pg_class ref_rel
          join pg_namespace ref_ns on ref_ns.oid = ref_rel.relnamespace
          where ref_rel.oid = c.confrelid
            and ref_ns.nspname = 'public'
            and ref_rel.relname = any(affected)
        )
      )
      and (
        pg_get_constraintdef(c.oid) ilike '%institution_id%'
        or c.contype = 'f'
      )
    order by case when c.contype = 'f' then 0 else 1 end, c.conname
  loop
    execute format('alter table %s drop constraint %I', row.relation_name, row.conname);
  end loop;

  for row in
    select i.indexrelid::regclass as index_name
    from pg_index i
    join pg_class t on t.oid = i.indrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = any(affected)
      and not i.indisprimary
      and not exists (
        select 1 from pg_constraint c
        where c.conindid = i.indexrelid
      )
      and pg_get_indexdef(i.indexrelid) ilike '%institution_id%'
  loop
    execute format('drop index if exists %s', row.index_name);
  end loop;
end
$drop_global_tenant_objects$;

do $add_global_columns$
declare
  table_name text;
  affected constant text[] := array[
    'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
    'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
    'knowledge_indexed_documents', 'knowledge_publication_jobs',
    'lightrag_document_mappings', 'lightrag_reindex_campaigns',
    'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
    'web_scrape_items', 'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys', 'web_scrape_workers'
  ];
begin
  foreach table_name in array affected loop
    execute format('alter table public.%I add column knowledge_space_id text', table_name);
    execute format('alter table public.%I alter column knowledge_space_id set not null', table_name);
    execute format('alter table public.%I add constraint %I foreign key (knowledge_space_id) references public.knowledge_spaces(id)', table_name, table_name || '_knowledge_space_fkey');
    execute format(
      'alter table public.%I add constraint %I check (knowledge_space_id = ''global'')',
      table_name, table_name || '_global_space_check'
    );
  end loop;
end
$add_global_columns$;

do $drop_tenant_columns$
declare
  table_name text;
begin
  foreach table_name in array array[
    'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
    'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
    'knowledge_indexed_documents', 'knowledge_publication_jobs',
    'lightrag_document_mappings', 'lightrag_reindex_campaign_items',
    'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
    'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys'
  ] loop
    execute format('alter table public.%I drop column institution_id', table_name);
  end loop;
end
$drop_tenant_columns$;

-- Rebuild resource relationships with globally unique object IDs.
alter table public.knowledge_source_revisions
  add constraint knowledge_source_revisions_source_fkey
  foreign key (source_id) references public.knowledge_sources(id) on delete cascade;
alter table public.knowledge_sources
  add constraint knowledge_sources_active_revision_fkey
    foreign key (active_revision_id) references public.knowledge_source_revisions(id),
  add constraint knowledge_sources_latest_revision_fkey
    foreign key (latest_revision_id) references public.knowledge_source_revisions(id),
  add constraint knowledge_sources_indexed_revision_fkey
    foreign key (indexed_revision_id) references public.knowledge_source_revisions(id) on delete restrict;
alter table public.knowledge_source_revisions
  add constraint knowledge_source_revisions_id_source_key unique (id, source_id);
alter table public.knowledge_sources
  add constraint knowledge_sources_active_revision_source_fkey
    foreign key (active_revision_id, id)
    references public.knowledge_source_revisions(id, source_id),
  add constraint knowledge_sources_latest_revision_source_fkey
    foreign key (latest_revision_id, id)
    references public.knowledge_source_revisions(id, source_id),
  add constraint knowledge_sources_indexed_revision_source_fkey
    foreign key (indexed_revision_id, id)
    references public.knowledge_source_revisions(id, source_id);
alter table public.knowledge_chunks
  add constraint knowledge_chunks_source_fkey
    foreign key (source_id) references public.knowledge_sources(id) on delete cascade,
  add constraint knowledge_chunks_revision_fkey
    foreign key (revision_id) references public.knowledge_source_revisions(id) on delete cascade;
alter table public.knowledge_jobs
  add constraint knowledge_jobs_source_fkey
    foreign key (source_id) references public.knowledge_sources(id) on delete cascade,
  add constraint knowledge_jobs_revision_fkey
    foreign key (revision_id) references public.knowledge_source_revisions(id) on delete cascade,
  add constraint knowledge_jobs_draft_fkey
    foreign key (draft_id) references public.knowledge_parse_drafts(id) on delete cascade,
  add constraint knowledge_jobs_mapping_fkey
    foreign key (mapping_id) references public.lightrag_document_mappings(id) on delete cascade;
alter table public.knowledge_parse_drafts
  add constraint knowledge_parse_drafts_source_fkey
    foreign key (source_id) references public.knowledge_sources(id) on delete cascade,
  add constraint knowledge_parse_drafts_revision_fkey
    foreign key (revision_id) references public.knowledge_source_revisions(id) on delete cascade,
  add constraint knowledge_parse_drafts_batch_fkey
    foreign key (batch_id) references public.knowledge_upload_batches(id) on delete set null;
alter table public.knowledge_indexed_documents
  add constraint knowledge_indexed_documents_source_fkey
    foreign key (source_id) references public.knowledge_sources(id) on delete cascade,
  add constraint knowledge_indexed_documents_revision_fkey
    foreign key (revision_id) references public.knowledge_source_revisions(id) on delete cascade;
alter table public.knowledge_publication_jobs
  add constraint knowledge_publication_jobs_source_fkey
    foreign key (source_id) references public.knowledge_sources(id) on delete cascade,
  add constraint knowledge_publication_jobs_revision_fkey
    foreign key (revision_id) references public.knowledge_source_revisions(id) on delete restrict;
alter table public.lightrag_document_mappings
  add constraint lightrag_mappings_source_fkey
    foreign key (source_id) references public.knowledge_sources(id) on delete cascade,
  add constraint lightrag_mappings_revision_fkey
    foreign key (revision_id) references public.knowledge_source_revisions(id) on delete cascade,
  add constraint lightrag_document_mappings_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;
alter table public.web_scrape_runs
  add constraint web_scrape_runs_job_fkey
    foreign key (job_id) references public.web_scrape_jobs(id) on delete cascade,
  add constraint web_scrape_runs_parent_fkey
    foreign key (parent_run_id) references public.web_scrape_runs(id) on delete restrict;
alter table public.web_scrape_items
  add constraint web_scrape_items_active_revision_fkey
    foreign key (active_scrape_revision_id) references public.web_scrape_item_revisions(id) on delete restrict,
  add constraint web_scrape_items_knowledge_source_fkey
    foreign key (knowledge_source_id) references public.knowledge_sources(id) on delete restrict;
alter table public.web_scrape_item_revisions
  add constraint web_scrape_revisions_item_fkey
    foreign key (item_id) references public.web_scrape_items(id) on delete cascade,
  add constraint web_scrape_item_revisions_attempt_fkey
    foreign key (attempt_id) references public.web_scrape_runs(id) on delete cascade,
  add constraint web_scrape_revisions_run_fkey
    foreign key (run_id) references public.web_scrape_runs(id) on delete restrict,
  add constraint web_scrape_revisions_job_fkey
    foreign key (job_id) references public.web_scrape_jobs(id) on delete cascade,
  add constraint web_scrape_revisions_source_fkey
    foreign key (knowledge_source_id) references public.knowledge_sources(id) on delete restrict,
  add constraint web_scrape_revisions_promoted_revision_fkey
    foreign key (promoted_revision_id) references public.knowledge_source_revisions(id) on delete restrict;
alter table public.web_scrape_map_selections
  add constraint web_scrape_map_selections_parent_fkey
    foreign key (parent_result_id) references public.web_scrape_item_revisions(id) on delete cascade,
  add constraint web_scrape_map_selections_job_fkey
    foreign key (created_job_id) references public.web_scrape_jobs(id) on delete restrict;
alter table public.web_scrape_result_artifacts
  add constraint web_scrape_artifacts_result_fkey
    foreign key (result_id) references public.web_scrape_item_revisions(id) on delete cascade;
alter table public.lightrag_reindex_campaign_items
  add constraint lightrag_reindex_items_campaign_fkey
    foreign key (campaign_id) references public.lightrag_reindex_campaigns(id) on delete cascade;

create unique index knowledge_spaces_only_global_idx on public.knowledge_spaces (id);
create index knowledge_sources_global_lookup_idx on public.knowledge_sources (knowledge_space_id, id);
create index knowledge_revisions_global_lookup_idx on public.knowledge_source_revisions (knowledge_space_id, source_id, revision_number desc);
create index knowledge_chunks_global_lookup_idx on public.knowledge_chunks (knowledge_space_id, revision_id, chunk_index);
create index knowledge_jobs_global_claim_idx on public.knowledge_jobs (knowledge_space_id, available_at, created_at, id) where status in ('pending', 'processing');
create index knowledge_upload_batches_global_lookup_idx on public.knowledge_upload_batches (knowledge_space_id, id);
create index knowledge_parse_drafts_global_lookup_idx on public.knowledge_parse_drafts (knowledge_space_id, source_id, revision_id);
create index knowledge_indexed_documents_global_lookup_idx on public.knowledge_indexed_documents (knowledge_space_id, source_id, revision_id);
create index knowledge_publication_jobs_global_claim_idx on public.knowledge_publication_jobs (knowledge_space_id, available_at, created_at, id) where status in ('pending', 'processing');
create index lightrag_mappings_global_state_idx on public.lightrag_document_mappings (knowledge_space_id, state, updated_at, id);
create index lightrag_reindex_items_global_lookup_idx on public.lightrag_reindex_campaign_items (knowledge_space_id, campaign_id, status);
create index web_scrape_jobs_global_lookup_idx on public.web_scrape_jobs (knowledge_space_id, state, updated_at, id);
create index web_scrape_runs_global_claim_idx on public.web_scrape_runs (knowledge_space_id, available_at, created_at, id) where state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing');
create index web_scrape_items_global_lookup_idx on public.web_scrape_items (knowledge_space_id, canonical_url);
create index web_scrape_revisions_global_lookup_idx on public.web_scrape_item_revisions (knowledge_space_id, job_id, state, updated_at);
create index web_scrape_artifacts_global_lookup_idx on public.web_scrape_result_artifacts (knowledge_space_id, result_id);
create index web_scrape_map_selections_global_lookup_idx on public.web_scrape_map_selections (knowledge_space_id, parent_result_id);
create index web_scrape_idempotency_global_lookup_idx on public.web_scrape_idempotency_keys (knowledge_space_id, actor_id, operation, idempotency_key);
create index web_scrape_workers_global_lookup_idx on public.web_scrape_workers (knowledge_space_id, worker_id);
create unique index web_scrape_items_global_canonical_key
  on public.web_scrape_items (knowledge_space_id, canonical_url);
create unique index web_scrape_idempotency_global_key
  on public.web_scrape_idempotency_keys (knowledge_space_id, actor_id, operation, idempotency_key);

-- All resource tables are server-only.  RLS remains enabled as a defense in
-- depth boundary for accidental grants and future policies.
do $lock_global_tables$
declare
  table_name text;
begin
  foreach table_name in array array[
    'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
    'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
    'knowledge_indexed_documents', 'knowledge_publication_jobs',
    'lightrag_document_mappings', 'lightrag_reindex_campaigns',
    'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
    'web_scrape_items', 'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys', 'web_scrape_workers'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant all on public.%I to service_role', table_name);
  end loop;
end
$lock_global_tables$;

-- Global audit events keep portal provenance but never resource ownership.
alter table public.audit_events alter column institution_id drop not null;
alter table public.audit_events drop constraint if exists audit_events_institution_scope_check;
alter table public.audit_events
  add constraint audit_events_global_knowledge_scope_check check (
    institution_id is not null
    or (
      metadata ->> 'owner_scope' = 'platform'
      and metadata ->> 'portal' in ('platform', 'workspace')
      and object_type in ('knowledge_source', 'knowledge_revision', 'knowledge_job', 'web_scrape_job', 'web_scrape_result')
    )
    or (
      metadata ->> 'owner_scope' = 'platform'
      and metadata ->> 'portal' is null
    )
    or (action = 'institution.created' and object_type = 'institution' and result = 'failure')
  ),
  add constraint audit_events_global_metadata_safe_check check (
    not (metadata ?| array[
      'password', 'secret', 'access_token', 'authorization', 'signed_url',
      'raw_content', 'document_content', 'external_error', 'tool_payload'
    ])
  );

create or replace function private.prevent_audit_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('postgres', 'service_role') then
    raise exception using errcode = '42501', message = 'AUDIT_EVENTS_IMMUTABLE';
  end if;
  return coalesce(new, old);
end;
$$;

-- The cutover also reinstalls the support RPCs that were originally created
-- by the tenant-scoped ingestion and scraping migrations.  Their state
-- transitions remain intact; only the ownership key and actor context change.
drop function if exists public.begin_lightrag_reindex_campaign(text);
drop function if exists public.match_knowledge_chunks_for_sources(
  uuid[], extensions.vector, double precision, integer
);

create function public.save_knowledge_draft(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_draft_id uuid, p_edited_markdown_path text, p_expected_version integer
) returns integer
language plpgsql security definer set search_path = '' as $$
declare draft_row public.knowledge_parse_drafts%rowtype; source_row public.knowledge_sources%rowtype; new_version integer;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  select * into draft_row from public.knowledge_parse_drafts
  where id = p_draft_id and knowledge_space_id = 'global' for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  select * into source_row from public.knowledge_sources
  where id = draft_row.source_id and knowledge_space_id = 'global' for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if p_edited_markdown_path is null
     or left(p_edited_markdown_path, char_length(concat('global/', source_row.id::text, '/'))) <> concat('global/', source_row.id::text, '/')
  then raise exception 'KNOWLEDGE_DRAFT_STORAGE_PATH_INVALID'; end if;
  if draft_row.version <> p_expected_version then raise exception 'DRAFT_VERSION_CONFLICT'; end if;
  new_version := draft_row.version + 1;
  update public.knowledge_parse_drafts
  set edited_markdown_path = p_edited_markdown_path, version = new_version,
      review_status = case when review_status = 'rejected' then 'awaiting_review' else review_status end,
      error_code = null, error_message = null, updated_at = now()
  where id = p_draft_id;
  return new_version;
end;
$$;

create function public.reset_knowledge_draft(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_draft_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.knowledge_parse_drafts
  set edited_markdown_path = null, version = version + 1, updated_at = now()
  where id = p_draft_id and knowledge_space_id = 'global';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
end;
$$;

create function public.reject_knowledge_draft(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_draft_id uuid, p_error_code text, p_error_message text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.knowledge_parse_drafts
  set review_status = 'rejected', error_code = p_error_code,
      error_message = p_error_message, updated_at = now()
  where id = p_draft_id and knowledge_space_id = 'global'
    and review_status = 'awaiting_review';
  if not found then raise exception 'DRAFT_NOT_REVIEWABLE'; end if;
end;
$$;

create function public.find_or_create_web_scrape_source(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_candidate_revision_id uuid
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare candidate public.web_scrape_item_revisions%rowtype; item_row public.web_scrape_items%rowtype; source_id uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  select * into candidate from public.web_scrape_item_revisions
  where id = p_candidate_revision_id and knowledge_space_id = 'global' and state = 'needs_review' for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;
  select * into item_row from public.web_scrape_items
  where id = candidate.item_id and knowledge_space_id = 'global' for update;
  if item_row.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;
  select id into source_id from public.knowledge_sources
  where kind = 'web' and source_url = item_row.canonical_url and knowledge_space_id = 'global' and is_active
  for update;
  if source_id is null then
    insert into public.knowledge_sources(id, kind, title, source_url, status, created_by, knowledge_space_id)
    values (gen_random_uuid(), 'web', left(coalesce(nullif(btrim(item_row.canonical_url), ''), 'Web source'), 200),
            item_row.canonical_url, 'pending', p_actor_id, 'global') returning id into source_id;
  end if;
  update public.web_scrape_item_revisions set knowledge_source_id = source_id, updated_at = now()
  where id = p_candidate_revision_id;
  update public.web_scrape_items set knowledge_source_id = source_id, updated_at = now()
  where id = item_row.id;
  return source_id;
end;
$$;

create function public.prepare_web_scrape_promotion(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_candidate_revision_id uuid, p_worker_id text, p_revision_id uuid,
  p_title_snapshot text, p_content_storage_bucket text, p_content_storage_path text,
  p_content_checksum text, p_lease_seconds integer default 90
) returns table(source_id uuid, revision_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
declare candidate public.web_scrape_item_revisions%rowtype; source_key uuid; next_number integer; new_job uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if p_lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  if char_length(btrim(p_title_snapshot)) not between 2 and 200
     or p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$'
     or p_content_storage_path <> concat('global/', p_revision_id::text, '/', p_content_checksum, '.md')
  then raise exception using errcode = 'P0001', message = 'Invalid complete revision payload'; end if;
  select * into candidate from public.web_scrape_item_revisions
  where id = p_candidate_revision_id and knowledge_space_id = 'global' and state = 'needs_review' for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;
  source_key := public.find_or_create_web_scrape_source(p_actor_id, p_portal, p_ctx_id, p_ctx_slug, p_candidate_revision_id);
  select coalesce(max(r.revision_number), 0) + 1 into next_number
  from public.knowledge_source_revisions r
  where r.source_id = source_key and r.knowledge_space_id = 'global';
  insert into public.knowledge_source_revisions(
    id, source_id, revision_number, status, title_snapshot, content_storage_bucket,
    content_storage_path, content_checksum, created_by, knowledge_space_id
  ) values (p_revision_id, source_key, next_number, 'indexing', p_title_snapshot,
            p_content_storage_bucket, p_content_storage_path, p_content_checksum, p_actor_id, 'global');
  insert into public.knowledge_jobs(
    source_id, revision_id, operation, status, max_attempts, lease_owner,
    lease_expires_at, started_at, knowledge_space_id
  ) values (source_key, p_revision_id, 'index_revision', 'processing', 3, p_worker_id,
            now() + make_interval(secs => p_lease_seconds), now(), 'global') returning id into new_job;
  update public.web_scrape_item_revisions
  set state = 'indexing', promoted_revision_id = p_revision_id, updated_at = now()
  where id = p_candidate_revision_id;
  return query select source_key, p_revision_id, new_job;
end;
$$;

create function public.create_web_scrape_jobs_from_map_selections(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_parent_job_id uuid, p_targets text[], p_key uuid, p_checksum text
) returns table(job_id uuid, source_url text)
language plpgsql security definer set search_path = '' as $$
declare target text; existing_id uuid; new_id uuid; parent_result uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if not exists (select 1 from public.web_scrape_jobs where id = p_parent_job_id and knowledge_space_id = 'global')
  then raise exception 'WEB_SCRAPE_PARENT_JOB_NOT_FOUND'; end if;
  foreach target in array coalesce(p_targets, '{}'::text[]) loop
    select id into parent_result from public.web_scrape_item_revisions
    where job_id = p_parent_job_id and canonical_url = target
      and result_kind = 'discovery' and knowledge_space_id = 'global'
    order by created_at, id limit 1;
    if parent_result is null then raise exception 'WEB_SCRAPE_MAP_TARGET_NOT_FOUND'; end if;
    select id into existing_id from public.web_scrape_jobs
    where source_url = target and knowledge_space_id = 'global' and deleted_at is null order by created_at limit 1;
    if existing_id is null then
      new_id := gen_random_uuid();
      insert into public.web_scrape_jobs(id, created_by, operation, source_url, state, request_options, knowledge_space_id)
      values (new_id, p_actor_id, 'scrape', target, 'queued', jsonb_build_object('sourceUrl', target), 'global');
      insert into public.web_scrape_runs(job_id, operation, trigger, trigger_actor_id, state, knowledge_space_id)
      values (new_id, 'scrape', 'manual', p_actor_id, 'queued', 'global');
      insert into public.web_scrape_map_selections(parent_result_id, target_canonical_url, created_job_id, knowledge_space_id)
      values (parent_result, target, new_id, 'global');
      insert into public.web_scrape_idempotency_keys(actor_id, operation, idempotency_key, request_checksum, resource_id, knowledge_space_id)
      values (p_actor_id, 'map_selection', p_key, p_checksum, new_id, 'global')
      on conflict (knowledge_space_id, actor_id, operation, idempotency_key) do update set resource_id = excluded.resource_id;
      existing_id := new_id;
    end if;
    return query select existing_id, target;
  end loop;
end;
$$;

create function public.match_knowledge_chunks_for_sources(
  p_source_ids uuid[], p_query_embedding extensions.vector,
  p_similarity_threshold double precision default 0.55, p_result_limit integer default 6
) returns table(chunk_id uuid, source_id uuid, source_title text, content text, location jsonb, similarity double precision)
language sql stable security definer set search_path = '' as $$
  select c.id, c.source_id, s.title, c.content, c.location,
    (1 - (c.embedding operator(extensions.<=>) p_query_embedding))::double precision
  from public.knowledge_chunks c join public.knowledge_sources s on s.id = c.source_id and s.knowledge_space_id = 'global'
  where c.knowledge_space_id = 'global' and c.source_id = any(coalesce(p_source_ids, array[]::uuid[]))
    and s.is_active and s.indexed_revision_id = c.revision_id
    and 1 - (c.embedding operator(extensions.<=>) p_query_embedding) >= p_similarity_threshold
  order by c.embedding operator(extensions.<=>) p_query_embedding
  limit least(greatest(p_result_limit, 1), 6);
$$;

create function public.begin_lightrag_reindex_campaign(p_pipeline_hash text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare campaign_id uuid; existing_id uuid;
begin
  if p_pipeline_hash !~ '^[0-9a-f]{64}$' then raise exception 'LIGHTRAG_PIPELINE_HASH_INVALID'; end if;
  select id into existing_id from public.lightrag_reindex_campaigns
  where status not in ('accepted', 'rolled_back', 'failed') limit 1;
  if existing_id is not null then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_ALREADY_ACTIVE'; end if;
  perform pg_advisory_xact_lock(hashtext('lightrag_reindex_campaign'));
  insert into public.lightrag_reindex_campaigns(old_pipeline_hash, new_pipeline_hash, knowledge_space_id)
  values (p_pipeline_hash, p_pipeline_hash, 'global') returning id into campaign_id;
  insert into public.lightrag_reindex_campaign_items(
    campaign_id, item_kind, source_ref, content_checksum, old_pipeline_hash,
    old_active_revision_id, knowledge_space_id
  ) select campaign_id, 'knowledge', s.id, r.content_checksum, p_pipeline_hash,
           s.active_revision_id, 'global'
    from public.knowledge_sources s left join public.knowledge_source_revisions r on r.id = s.active_revision_id
    where s.knowledge_space_id = 'global' and s.is_active;
  update public.lightrag_reindex_campaigns set expected_knowledge_count = (
    select count(*) from public.lightrag_reindex_campaign_items where campaign_id = begin_lightrag_reindex_campaign.campaign_id and item_kind = 'knowledge'
  ) where id = campaign_id;
  return campaign_id;
end;
$$;

do $grant_global_support_rpcs$
declare fn record;
begin
  for fn in select p.oid, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'save_knowledge_draft', 'reset_knowledge_draft', 'reject_knowledge_draft',
      'find_or_create_web_scrape_source', 'prepare_web_scrape_promotion',
      'create_web_scrape_jobs_from_map_selections', 'match_knowledge_chunks_for_sources',
      'begin_lightrag_reindex_campaign'
    )
  loop
    execute format('revoke all on function %I.%I(%s) from public, anon, authenticated', fn.nspname, fn.proname, fn.args);
    execute format('grant execute on function %I.%I(%s) to service_role', fn.nspname, fn.proname, fn.args);
  end loop;
end
$grant_global_support_rpcs$;

drop trigger if exists audit_events_immutable on public.audit_events;
create trigger audit_events_immutable
before update or delete on public.audit_events
for each row execute function private.prevent_audit_event_mutation();

alter table public.audit_events enable row level security;
drop policy if exists audit_events_tenant_select on public.audit_events;
revoke all on public.audit_events from public, anon, authenticated;
grant select, insert on public.audit_events to service_role;

create or replace function private.assert_global_knowledge_actor(
  actor_id uuid,
  portal text,
  context_institution_id uuid,
  context_institution_slug text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  valid_actor boolean := false;
begin
  if actor_id is null or portal is null then
    raise exception using errcode = '42501', message = 'GLOBAL_KNOWLEDGE_ACTOR_UNAUTHORIZED';
  end if;

  if portal = 'platform' then
    select exists (
      select 1 from public.profiles p
      where p.id = actor_id
        and p.global_role = 'platform_admin'::public.platform_role
        and p.disabled_at is null
    ) and context_institution_id is null and context_institution_slug is null
    into valid_actor;
  elsif portal = 'workspace' then
    select exists (
      select 1
      from public.profiles p
      join public.institution_members m on m.user_id = p.id
      join public.institutions i on i.id = m.institution_id
      where p.id = actor_id
        and p.disabled_at is null
        and m.institution_id = context_institution_id
        and m.role = 'institution_admin'
        and m.status = 'active'::public.membership_status
        and i.status = 'active'::public.institution_status
        and i.slug::text = context_institution_slug
    ) and context_institution_id is not null and context_institution_slug is not null
    into valid_actor;
  end if;

  if not valid_actor then
    raise exception using errcode = '42501', message = 'GLOBAL_KNOWLEDGE_ACTOR_UNAUTHORIZED';
  end if;
end;
$$;

create or replace function private.assert_global_knowledge_management_active()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.knowledge_cutover_state
    where id = 'global' and mode = 'active'
  ) then
    raise exception using errcode = '55000', message = 'KNOWLEDGE_MAINTENANCE_MODE';
  end if;
end;
$$;

create or replace function private.assert_global_space(space_id text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if space_id <> 'global' then
    raise exception using errcode = '23514', message = 'GLOBAL_KNOWLEDGE_SPACE_REQUIRED';
  end if;
end;
$$;

revoke all on function private.assert_global_knowledge_actor(uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function private.assert_global_knowledge_management_active() from public, anon, authenticated;
revoke all on function private.assert_global_space(text) from public, anon, authenticated;
grant execute on function private.assert_global_knowledge_actor(uuid, text, uuid, text) to service_role;
grant execute on function private.assert_global_knowledge_management_active() to service_role;
grant execute on function private.assert_global_space(text) to service_role;

create or replace function private.record_global_knowledge_audit(
  p_actor_id uuid,
  p_action text,
  p_object_type text,
  p_object_id text,
  p_result text,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_safe_metadata jsonb default '{}'::jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  safe_metadata jsonb := jsonb_build_object(
    'owner_scope', 'platform',
    'portal', p_portal
  );
begin
  if p_portal = 'workspace' then
    safe_metadata := safe_metadata || jsonb_build_object(
      'context_institution_id', p_context_institution_id,
      'context_institution_slug', p_context_institution_slug
    );
  end if;
  if jsonb_typeof(p_safe_metadata) = 'object' then
    safe_metadata := safe_metadata || (
      select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
      from jsonb_each(p_safe_metadata)
      where key in ('status', 'revision_id', 'job_id', 'source_id', 'operation', 'state', 'revision_number', 'content_checksum')
    );
  end if;
  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    null, p_actor_id, p_action, p_object_type, p_object_id, p_result, safe_metadata
  );
end;
$$;

revoke all on function private.record_global_knowledge_audit(uuid, text, text, text, text, text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function private.record_global_knowledge_audit(uuid, text, text, text, text, text, uuid, text, jsonb) to service_role;

-- Reinstall private Storage policies with one fixed, non-authorizing prefix.
do $drop_knowledge_storage_policies$
declare
  row record;
begin
  for row in
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (qual ilike '%knowledge-files%' or with_check ilike '%knowledge-files%'
           or qual ilike '%web-scrape-files%' or with_check ilike '%web-scrape-files%')
  loop
    execute format('drop policy %I on storage.objects', row.policyname);
  end loop;
end
$drop_knowledge_storage_policies$;

do $ensure_storage_buckets$
begin
  insert into storage.buckets (id, name, public)
  values ('knowledge-files', 'knowledge-files', false)
  on conflict (id) do update set public = false;
  insert into storage.buckets (id, name, public)
  values ('web-scrape-files', 'web-scrape-files', false)
  on conflict (id) do update set public = false;
end
$ensure_storage_buckets$;

create policy knowledge_files_global_service_select on storage.objects
  for select to service_role
  using (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] = 'global');
create policy knowledge_files_global_service_insert on storage.objects
  for insert to service_role
  with check (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] = 'global');
create policy knowledge_files_global_service_update on storage.objects
  for update to service_role
  using (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] = 'global')
  with check (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] = 'global');
create policy knowledge_files_global_service_delete on storage.objects
  for delete to service_role
  using (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] = 'global');
create policy web_scrape_files_global_service_select on storage.objects
  for select to service_role
  using (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] = 'global');
create policy web_scrape_files_global_service_insert on storage.objects
  for insert to service_role
  with check (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] = 'global');
create policy web_scrape_files_global_service_update on storage.objects
  for update to service_role
  using (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] = 'global')
  with check (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] = 'global');
create policy web_scrape_files_global_service_delete on storage.objects
  for delete to service_role
  using (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] = 'global');

-- Reinstall the Knowledge/Web Scraping API after the ownership cutover.  The
-- earlier migrations intentionally remain historical; every function below
-- is a fresh global implementation and has no tenant-resource parameter or
-- tenant-column lookup.  Portal provenance is authorization context only.
do $drop_stale_global_rpc_overloads$
declare
  fn record;
begin
  for fn in
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'activate_lightrag_revision', 'begin_lightrag_reindex_campaign',
        'claim_knowledge_job', 'claim_knowledge_publication_job',
        'claim_web_scrape_attempt', 'claim_web_scrape_index_result',
        'claim_web_scrape_options_purge', 'complete_knowledge_isolated_index',
        'complete_knowledge_job', 'complete_knowledge_publish',
        'complete_knowledge_publish_rollback', 'complete_knowledge_unpublish',
        'complete_lightrag_document_delete', 'complete_web_scrape_result_index',
        'fail_knowledge_job', 'fail_knowledge_publication', 'fail_web_scrape_job',
        'finalize_superseded_knowledge_job', 'is_knowledge_job_latest',
        'purge_web_scrape_job_options', 'renew_knowledge_job_lease',
        'renew_knowledge_publication_lease', 'mark_knowledge_publication_remote_started',
        'renew_web_scrape_attempt_lease',
        'transition_web_scrape_result', 'approve_knowledge_parse_draft',
        'create_knowledge_file_draft', 'create_knowledge_text_source_with_snapshot',
        'create_knowledge_url_source_with_snapshot', 'create_web_scrape_job',
        'deactivate_knowledge_source', 'delete_web_scrape_job',
        'refresh_knowledge_batch_status',
        'request_knowledge_publication', 'request_lightrag_source_deactivation',
        'request_web_scrape_cancel', 'request_web_scrape_retry',
        'request_web_scrape_review', 'retry_knowledge_parse', 'save_knowledge_source_revision'
      )
  loop
    execute format('drop function %I.%I(%s)', fn.nspname, fn.proname, fn.args);
  end loop;
end
$drop_stale_global_rpc_overloads$;

-- -------------------------------------------------------------------------
-- Global actor authorization and immutable-source mutations
-- -------------------------------------------------------------------------

create function public.save_knowledge_source_revision(
  p_actor_id uuid,
  p_portal text,
  p_ctx_id uuid,
  p_ctx_slug text,
  p_source_id uuid,
  p_revision_id uuid,
  p_expected_edit_version integer,
  p_title_snapshot text,
  p_content_storage_bucket text,
  p_content_storage_path text,
  p_content_checksum text
) returns table(revision_id uuid, revision_number integer, edit_version integer, job_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  source_row public.knowledge_sources%rowtype;
  old_latest public.knowledge_source_revisions%rowtype;
  next_revision integer;
  new_job uuid;
  old_job uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$'
     or p_title_snapshot is null
     or char_length(btrim(p_title_snapshot)) not between 2 and 200
     or p_content_storage_path is null
     or left(p_content_storage_path, char_length(concat('global/', p_source_id::text, '/'))) <> concat('global/', p_source_id::text, '/')
  then raise exception using errcode = '22023', message = 'Invalid complete revision payload'; end if;

  select * into source_row from public.knowledge_sources
  where id = p_source_id and knowledge_space_id = 'global' for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if source_row.edit_version <> p_expected_edit_version then
    raise exception using errcode = '40001', message = 'VERSION_CONFLICT:' || source_row.edit_version;
  end if;
  select * into old_latest from public.knowledge_source_revisions
  where id = source_row.latest_revision_id and source_id = source_row.id
    and knowledge_space_id = 'global' for update;
  select coalesce(max(r.revision_number), 0) + 1 into next_revision
  from public.knowledge_source_revisions r
  where r.source_id = source_row.id and r.knowledge_space_id = 'global';

  if old_latest.id is not null and old_latest.status in ('pending','indexing','ready') then
    update public.knowledge_source_revisions
    set status = 'superseded', superseded_at = coalesce(superseded_at, now())
    where id = old_latest.id;
    update public.knowledge_jobs j
    set status = 'superseded', superseded_at = coalesce(superseded_at, now()),
        completed_at = coalesce(completed_at, now()), lease_owner = null, lease_expires_at = null
    where j.source_id = source_row.id and j.revision_id = old_latest.id and j.status in ('pending','processing');
    select j.id into old_job
    from public.knowledge_jobs j
    where j.source_id = source_row.id and j.revision_id = old_latest.id
    order by j.created_at desc limit 1;
    perform private.record_global_knowledge_audit(
      p_actor_id, 'knowledge.source.edit_superseded', 'knowledge_source',
      p_source_id::text, 'success', p_portal, p_ctx_id, p_ctx_slug,
      jsonb_build_object('revision_id', old_latest.id, 'job_id', old_job)
    );
  end if;

  insert into public.knowledge_source_revisions (
    id, source_id, revision_number, status, content_checksum, title_snapshot,
    content_storage_bucket, content_storage_path, created_by, knowledge_space_id
  ) values (
    p_revision_id, p_source_id, next_revision, 'indexing', p_content_checksum,
    p_title_snapshot, p_content_storage_bucket, p_content_storage_path,
    p_actor_id, 'global'
  );
  insert into public.knowledge_jobs (
    source_id, revision_id, operation, status, progress, max_attempts,
    idempotency_key, created_at, knowledge_space_id
  ) values (
    p_source_id, p_revision_id, 'index_revision', 'pending', 0, 3,
    md5('global-index:' || p_revision_id::text)::uuid, now(), 'global'
  ) returning id into new_job;
  update public.knowledge_sources
  set title = p_title_snapshot, latest_revision_id = p_revision_id,
      status = 'indexing', edit_version = public.knowledge_sources.edit_version + 1, updated_at = now()
  where id = p_source_id;
  perform private.record_global_knowledge_audit(
    p_actor_id, 'knowledge.source.edit_started', 'knowledge_source',
    p_source_id::text, 'success', p_portal, p_ctx_id, p_ctx_slug,
    jsonb_build_object('revision_id', p_revision_id, 'revision_number', next_revision,
                       'job_id', new_job, 'content_checksum', p_content_checksum)
  );
  return query select p_revision_id, next_revision, source_row.edit_version + 1, new_job;
end;
$$;

create function public.create_knowledge_text_source_with_snapshot(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_source_id uuid, p_revision_id uuid, p_title text, p_original_text text,
  p_bucket text, p_path text, p_checksum text
) returns table(source_id uuid, revision_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if p_original_text is null then
    raise exception using errcode = 'P0001', message = 'Invalid complete revision payload';
  end if;
  if p_bucket <> 'knowledge-files'
     or p_checksum !~ '^[0-9a-f]{64}$'
     or left(p_path, char_length(concat('global/', p_source_id::text, '/'))) <> concat('global/', p_source_id::text, '/')
  then raise exception using errcode = '22023', message = 'Invalid complete revision payload'; end if;
  insert into public.knowledge_sources(
    id, kind, title, content_text, created_by, knowledge_space_id
  ) values (p_source_id, 'text', p_title, p_original_text, p_actor_id, 'global');
  return query select p_source_id, s.revision_id, s.job_id
  from public.save_knowledge_source_revision(
    p_actor_id, p_portal, p_ctx_id, p_ctx_slug, p_source_id, p_revision_id, 0,
    p_title, p_bucket, p_path, p_checksum
  ) s;
end;
$$;

create function public.create_knowledge_url_source_with_snapshot(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_source_id uuid, p_revision_id uuid, p_title text, p_source_url text,
  p_bucket text, p_path text, p_checksum text
) returns table(source_id uuid, revision_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if p_source_url is null or p_bucket <> 'knowledge-files'
     or p_checksum !~ '^[0-9a-f]{64}$'
     or left(p_path, char_length(concat('global/', p_source_id::text, '/'))) <> concat('global/', p_source_id::text, '/')
  then raise exception using errcode = '22023', message = 'Invalid complete revision payload'; end if;
  insert into public.knowledge_sources(
    id, kind, title, source_url, created_by, knowledge_space_id
  ) values (p_source_id, 'url', p_title, p_source_url, p_actor_id, 'global');
  return query select p_source_id, s.revision_id, s.job_id
  from public.save_knowledge_source_revision(
    p_actor_id, p_portal, p_ctx_id, p_ctx_slug, p_source_id, p_revision_id, 0,
    p_title, p_bucket, p_path, p_checksum
  ) s;
end;
$$;

create function public.deactivate_knowledge_source(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_source_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.knowledge_sources
  set is_active = false, serving_state = 'pending_deactivation', updated_at = now()
  where id = p_source_id and knowledge_space_id = 'global';
  if not found then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
end;
$$;

create function public.request_lightrag_source_deactivation(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_source_id uuid
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.knowledge_sources
  set serving_state = 'pending_deactivation', updated_at = now()
  where id = p_source_id and knowledge_space_id = 'global';
  if not found then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
end;
$$;

create function public.request_knowledge_publication(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_source_id uuid, p_action public.knowledge_publication_action,
  p_key uuid, p_checksum text
) returns table(source_id uuid, publication_state text, pending_action text, job_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  source_row public.knowledge_sources%rowtype;
  existing public.knowledge_publication_jobs%rowtype;
  new_job uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  select * into source_row from public.knowledge_sources
  where id = p_source_id and knowledge_space_id = 'global' for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if source_row.indexed_revision_id is null then raise exception 'KNOWLEDGE_PUBLICATION_UNINDEXED'; end if;
  if not exists (select 1 from public.knowledge_indexed_documents d
                 where d.source_id = source_row.id and d.revision_id = source_row.indexed_revision_id
                   and d.knowledge_space_id = 'global') then
    raise exception 'KNOWLEDGE_PUBLICATION_INDEX_MISSING';
  end if;
  select * into existing from public.knowledge_publication_jobs
  where idempotency_key = p_key and knowledge_space_id = 'global' for update;
  if existing.id is not null then
    if existing.request_checksum <> p_checksum then raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT'; end if;
    return query select source_row.id,
      case when source_row.active_revision_id is null then 'unpublished' else 'published' end,
      case when existing.status in ('completed','failed') then null else existing.action::text end,
      existing.id;
    return;
  end if;
  if p_action = 'publish' and source_row.active_revision_id = source_row.indexed_revision_id then
    return query select source_row.id, 'published', null::text, null::uuid; return;
  end if;
  if p_action = 'unpublish' and source_row.active_revision_id is null then
    return query select source_row.id, 'unpublished', null::text, null::uuid; return;
  end if;
  insert into public.knowledge_publication_jobs(
    source_id, revision_id, action, idempotency_key, request_checksum, knowledge_space_id
  ) values (source_row.id, source_row.indexed_revision_id, p_action, p_key, p_checksum, 'global')
  returning id into new_job;
  update public.knowledge_sources set publication_action = p_action, publication_failure_code = null, updated_at = now()
  where id = source_row.id;
  return query select source_row.id,
    case when source_row.active_revision_id is null then 'unpublished' else 'published' end,
    p_action::text, new_job;
end;
$$;

-- Parse/review entry points retain their state transitions but use the same
-- trusted actor context and global key as the source mutations above.
create function public.create_knowledge_file_draft(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_batch_id uuid, p_created_by uuid, p_title text, p_mime text, p_size bigint,
  p_checksum text, p_path text, p_kind text default 'file'
) returns table(source_id uuid, revision_id uuid, draft_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
declare s_id uuid; d_id uuid := gen_random_uuid(); j_id uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if p_created_by is distinct from p_actor_id
     or p_checksum !~ '^[0-9a-f]{64}$'
     or p_path is null
     or split_part(p_path, '/', 1) <> 'global'
     or split_part(p_path, '/', 2) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then raise exception 'INVALID_KNOWLEDGE_DRAFT'; end if;
  s_id := split_part(p_path, '/', 2)::uuid;
  insert into public.knowledge_sources(id, kind, title, storage_path, mime_type, byte_size, created_by, knowledge_space_id)
    values (s_id, p_kind::public.source_kind, p_title, p_path, p_mime, p_size, p_actor_id, 'global');
  insert into public.knowledge_parse_drafts(id, source_id, revision_id, batch_id, original_checksum, knowledge_space_id)
    values (d_id, s_id, null, p_batch_id, p_checksum, 'global');
  insert into public.knowledge_jobs(source_id, revision_id, draft_id, operation, status, max_attempts, knowledge_space_id)
    values (s_id, null, d_id, 'parse_document', 'pending', 3, 'global') returning id into j_id;
  return query select s_id, null::uuid, d_id, j_id;
end;
$$;

create function public.approve_knowledge_parse_draft(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_source_id uuid, p_draft_id uuid, p_expected_version integer, p_revision_id uuid,
  p_title text, p_bucket text, p_path text, p_checksum text
) returns table(revision_id uuid, edit_version integer, job_id uuid, status text)
language plpgsql security definer set search_path = '' as $$
declare d public.knowledge_parse_drafts%rowtype; s public.knowledge_sources%rowtype; j uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  select * into d from public.knowledge_parse_drafts where id = p_draft_id and source_id = p_source_id and knowledge_space_id = 'global' for update;
  if d.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  if d.version <> p_expected_version then raise exception 'REVISION_ID_CONFLICT'; end if;
  select * into s from public.knowledge_sources where id = p_source_id and knowledge_space_id = 'global' for update;
  if s.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if p_title is null or p_bucket <> 'knowledge-files' or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '23514', message = 'Invalid complete revision payload';
  end if;
  if p_path is null
     or left(p_path, char_length(concat('global/', s.id::text, '/'))) <> concat('global/', s.id::text, '/')
  then raise exception 'KNOWLEDGE_DRAFT_STORAGE_PATH_INVALID'; end if;
  if d.review_status = 'approved'
     and d.revision_id = p_revision_id
     and d.final_markdown_checksum = p_checksum then
    return query
      select p_revision_id, s.edit_version, existing_job.id, existing_job.status::text
      from public.knowledge_jobs existing_job
      where existing_job.source_id = p_source_id
        and existing_job.revision_id = p_revision_id
        and existing_job.draft_id = p_draft_id
        and existing_job.operation = 'index_revision'
        and existing_job.knowledge_space_id = 'global'
      order by existing_job.created_at, existing_job.id
      limit 1;
    if found then return; end if;
  end if;
  if d.revision_id is null then
    insert into public.knowledge_source_revisions(
      id, source_id, revision_number, status, content_checksum, created_by, knowledge_space_id
    ) values (p_revision_id, p_source_id, 1, 'indexing', p_checksum, p_actor_id, 'global');
    update public.knowledge_parse_drafts set revision_id = p_revision_id where id = d.id;
  elsif d.revision_id is distinct from p_revision_id then
    raise exception 'REVISION_ID_CONFLICT';
  end if;
  update public.knowledge_parse_drafts set review_status = 'approved', approved_by = p_actor_id, approved_at = now(),
    final_markdown_path = p_path, final_markdown_checksum = p_checksum, updated_at = now() where id = d.id;
  update public.knowledge_source_revisions set status = 'indexing', title_snapshot = p_title,
    content_storage_bucket = p_bucket, content_storage_path = p_path, content_checksum = p_checksum where id = p_revision_id;
  insert into public.knowledge_jobs(source_id, revision_id, draft_id, operation, status, max_attempts, knowledge_space_id)
    values (p_source_id, p_revision_id, p_draft_id, 'index_revision', 'pending', 3, 'global') returning id into j;
  update public.knowledge_sources set title = p_title, latest_revision_id = p_revision_id, status = 'indexing',
    edit_version = public.knowledge_sources.edit_version + 1, updated_at = now() where id = p_source_id;
  return query select p_revision_id, s.edit_version + 1, j, 'indexing';
end;
$$;

create function public.approve_knowledge_draft(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_draft_id uuid, p_expected_version integer, p_checksum text
) returns table(job_id uuid, revision_id uuid, final_checksum text)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  return query select j.id, d.revision_id, p_checksum
  from public.knowledge_parse_drafts d
  join public.knowledge_jobs j on j.draft_id = d.id and j.knowledge_space_id = 'global'
  where d.id = p_draft_id and d.version = p_expected_version and d.knowledge_space_id = 'global';
  if not found then raise exception 'DRAFT_NOT_FOUND'; end if;
end;
$$;

create function public.reparse_knowledge_source(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_source_id uuid, p_checksum text
) returns table(draft_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
declare r uuid; d uuid; j uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  select latest_revision_id into r from public.knowledge_sources where id = p_source_id and knowledge_space_id = 'global' for update;
  if r is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  d := gen_random_uuid();
  insert into public.knowledge_parse_drafts(id, source_id, revision_id, original_checksum, knowledge_space_id)
    values (d, p_source_id, r, p_checksum, 'global');
  insert into public.knowledge_jobs(source_id, revision_id, draft_id, operation, max_attempts, knowledge_space_id)
    values (p_source_id, r, d, 'parse_document', 3, 'global') returning id into j;
  return query select d, j;
end;
$$;

create function public.retry_knowledge_parse(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_source_id uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare j uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  select id into j from public.knowledge_jobs where source_id = p_source_id and operation = 'parse_document' and status = 'failed' and knowledge_space_id = 'global' order by created_at desc limit 1;
  if j is null then raise exception 'KNOWLEDGE_PARSE_JOB_NOT_FOUND'; end if;
  update public.knowledge_jobs set status = 'pending', error = null, available_at = now(), lease_owner = null, lease_expires_at = null where id = j;
  return j;
end;
$$;

create function public.refresh_knowledge_batch_status(p_batch_id uuid) returns public.knowledge_batch_status
language plpgsql security definer set search_path = '' as $$
declare result public.knowledge_batch_status;
begin
  select case when count(*) filter (where review_status in ('parsing','awaiting_review')) > 0 then 'processing'
    when count(*) filter (where review_status = 'parse_failed') > 0 then 'failed' else 'completed' end::public.knowledge_batch_status
  into result from public.knowledge_parse_drafts where batch_id = p_batch_id and knowledge_space_id = 'global';
  update public.knowledge_upload_batches set aggregate_status = result, updated_at = now() where id = p_batch_id;
  return result;
end;
$$;

-- -------------------------------------------------------------------------
-- Global worker queue and transition RPCs
-- -------------------------------------------------------------------------

create function public.claim_knowledge_job(worker_id text, lease_seconds integer default 90)
returns setof public.knowledge_jobs language plpgsql security definer set search_path = '' as $$
declare job public.knowledge_jobs%rowtype;
begin
  perform private.assert_global_knowledge_management_active();
  if lease_seconds not between 30 and 300 then raise exception 'KNOWLEDGE_LEASE_INVALID'; end if;
  select * into job from public.knowledge_jobs where knowledge_space_id = 'global' and available_at <= now()
    and status = 'pending' and attempt < coalesce(max_attempts, 3)
  order by available_at, created_at, id for update skip locked limit 1;
  if job.id is null then return; end if;
  update public.knowledge_jobs set status = 'processing', attempt = job.attempt + 1,
    lease_owner = worker_id, lease_expires_at = now() + make_interval(secs => lease_seconds),
    started_at = coalesce(started_at, now()), error = null where id = job.id returning * into job;
  return next job;
end;
$$;

create function public.renew_knowledge_job_lease(job_id uuid, worker_id text, lease_seconds integer)
returns boolean language sql security definer set search_path = '' as $$
  update public.knowledge_jobs set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id and knowledge_space_id = 'global' and status = 'processing' and lease_owner = worker_id and lease_expires_at > now()
  returning true;
$$;

create function public.is_knowledge_job_latest(job_id uuid, worker_id text)
returns boolean language sql security definer set search_path = '' as $$
  select exists (select 1 from public.knowledge_jobs j join public.knowledge_sources s on s.id = j.source_id and s.knowledge_space_id = 'global'
    join public.knowledge_source_revisions r on r.id = j.revision_id and r.knowledge_space_id = 'global'
    where j.id = job_id and j.knowledge_space_id = 'global' and j.status = 'processing' and j.lease_owner = worker_id
      and j.lease_expires_at > now() and s.is_active and s.latest_revision_id = j.revision_id and r.superseded_at is null);
$$;

create function public.complete_knowledge_job(job_id uuid, worker_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare job public.knowledge_jobs%rowtype; chunks integer;
begin
  select * into job from public.knowledge_jobs where id = job_id and knowledge_space_id = 'global' for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id or job.lease_expires_at <= now() then raise exception 'invalid or expired lease'; end if;
  select count(*) into chunks from public.knowledge_chunks where source_id = job.source_id and revision_id = job.revision_id and knowledge_space_id = 'global';
  if chunks = 0 then raise exception 'revision has no chunks'; end if;
  update public.knowledge_source_revisions set status = 'ready', chunk_count = chunks, activated_at = now(), error = null where id = job.revision_id;
  update public.knowledge_sources set status = 'ready', active_revision_id = job.revision_id, indexed_revision_id = job.revision_id, updated_at = now() where id = job.source_id;
  update public.knowledge_jobs set status = 'completed', progress = 100, completed_at = now(), lease_owner = null, lease_expires_at = null where id = job.id;
end;
$$;

create function public.complete_knowledge_isolated_index(job_id uuid, worker_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.knowledge_jobs
    where id = job_id and knowledge_space_id = 'global'
  ) then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;
  perform public.complete_knowledge_job(job_id, worker_id);
end;
$$;

create function public.fail_knowledge_job(job_id uuid, worker_id text, failure jsonb, retryable boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare job public.knowledge_jobs%rowtype;
begin
  select * into job from public.knowledge_jobs where id = job_id and knowledge_space_id = 'global' for update;
  if job.id is null then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;
  if job.status <> 'processing' or job.lease_owner <> worker_id or job.lease_expires_at <= now() then raise exception 'KNOWLEDGE_JOB_LEASE_INVALID'; end if;
  if retryable and job.attempt < coalesce(job.max_attempts, 3) then
    update public.knowledge_jobs set status = 'pending', available_at = now() + interval '10 seconds', lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
  else
    update public.knowledge_jobs set status = 'failed', completed_at = now(), lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
    update public.knowledge_source_revisions set status = 'failed', error = failure where id = job.revision_id;
    update public.knowledge_sources set status = 'index_failed', last_error = failure, updated_at = now() where id = job.source_id;
  end if;
end;
$$;

create function public.finalize_superseded_knowledge_job(job_id uuid, expected_mapping_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.knowledge_jobs set status = 'superseded', superseded_at = coalesce(superseded_at, now()), completed_at = coalesce(completed_at, now()), lease_owner = null, lease_expires_at = null
  where id = job_id and knowledge_space_id = 'global';
end;
$$;

create function public.claim_knowledge_publication_job(worker_id text, lease_seconds integer)
returns table(id uuid, source_id uuid, revision_id uuid, action public.knowledge_publication_action,
  status public.knowledge_publication_job_state, artifact_bucket text, artifact_storage_key text, artifact_media_type text, artifact_checksum text,
  expected_mapping_ids uuid[], attempt integer, max_attempts integer, lease_owner text, remote_mutation_started_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare job public.knowledge_publication_jobs%rowtype; expected uuid[];
begin
  if lease_seconds not between 30 and 300 then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
  select publication_job.* into job
  from public.knowledge_publication_jobs as publication_job
  where publication_job.knowledge_space_id = 'global' and publication_job.available_at <= now()
    and (publication_job.status = 'pending'
      or (publication_job.status = 'processing'
        and (publication_job.lease_expires_at is null or publication_job.lease_expires_at < now())))
  order by publication_job.available_at, publication_job.created_at, publication_job.id
  for update of publication_job skip locked limit 1;
  if job.id is null then return; end if;
  update public.knowledge_publication_jobs as publication_job
  set status = 'processing', attempt = job.attempt + 1,
    lease_owner = worker_id, lease_expires_at = now() + make_interval(secs => lease_seconds)
    where publication_job.id = job.id returning publication_job.* into job;
  select coalesce(array_agg(m.id order by m.id), '{}'::uuid[]) into expected from public.lightrag_document_mappings m
    where m.source_id = job.source_id and m.revision_id = job.revision_id and m.state = 'serving' and m.knowledge_space_id = 'global';
  return query select job.id, job.source_id, job.revision_id, job.action, job.status, d.artifact_bucket, d.artifact_storage_key,
    d.artifact_media_type, d.artifact_checksum, expected, job.attempt, job.max_attempts, job.lease_owner, job.remote_mutation_started_at
    from public.knowledge_indexed_documents d where d.source_id = job.source_id and d.revision_id = job.revision_id and d.knowledge_space_id = 'global';
end;
$$;

create function public.renew_knowledge_publication_lease(job_id uuid, worker_id text, lease_seconds integer) returns boolean
language sql security definer set search_path = '' as $$
  update public.knowledge_publication_jobs set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id and knowledge_space_id = 'global' and status = 'processing' and lease_owner = worker_id and lease_expires_at > now() returning true;
$$;

create function public.mark_knowledge_publication_remote_started(job_id uuid, worker_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.knowledge_publication_jobs set remote_mutation_started_at = now()
  where id = job_id and knowledge_space_id = 'global' and status = 'processing' and lease_owner = worker_id;
  if not found then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
end;
$$;

create function public.complete_knowledge_publish(job_id uuid, worker_id text, expected_mapping_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare job public.knowledge_publication_jobs%rowtype; mapping uuid;
begin
  select * into job from public.knowledge_publication_jobs where id = job_id and knowledge_space_id = 'global' for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id or job.action <> 'publish' then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
  foreach mapping in array coalesce(expected_mapping_ids, '{}'::uuid[]) loop
    update public.lightrag_document_mappings set state = 'serving', serving_at = now(), updated_at = now() where id = mapping and knowledge_space_id = 'global';
  end loop;
  update public.knowledge_sources set active_revision_id = job.revision_id, serving_state = 'serving', publication_action = null, updated_at = now() where id = job.source_id;
  update public.knowledge_publication_jobs set status = 'completed', completed_at = now(), lease_owner = null, lease_expires_at = null where id = job.id;
end;
$$;

create function public.complete_knowledge_publish_rollback(job_id uuid, worker_id text, expected_mapping_ids uuid[], failure jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.knowledge_publication_jobs set status = 'pending', failure_code = coalesce(failure->>'code','ROLLBACK_REQUIRED'), failure_summary = left(failure->>'message',500), lease_owner = null, lease_expires_at = null, available_at = now()
  where id = job_id and knowledge_space_id = 'global' and status = 'processing' and lease_owner = worker_id;
  if not found then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
end;
$$;

create function public.complete_knowledge_unpublish(job_id uuid, worker_id text, expected_mapping_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare job public.knowledge_publication_jobs%rowtype;
begin
  select * into job from public.knowledge_publication_jobs where id = job_id and knowledge_space_id = 'global' for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id or job.action <> 'unpublish' then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
  update public.lightrag_document_mappings set state = 'deleted', deleted_at = coalesce(deleted_at, now()), updated_at = now() where id = any(coalesce(expected_mapping_ids,'{}'::uuid[])) and knowledge_space_id = 'global';
  update public.knowledge_sources set active_revision_id = null, serving_state = 'not_serving', publication_action = null, updated_at = now() where id = job.source_id;
  update public.knowledge_publication_jobs set status = 'completed', completed_at = now(), lease_owner = null, lease_expires_at = null where id = job.id;
end;
$$;

create function public.fail_knowledge_publication(job_id uuid, worker_id text, failure jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.knowledge_publication_jobs set status = case when attempt < max_attempts then 'pending' else 'failed' end,
    failure_code = coalesce(failure->>'code','KNOWLEDGE_PUBLICATION_FAILED'), failure_summary = left(failure->>'message',500),
    completed_at = case when attempt < max_attempts then null else now() end, available_at = now(), lease_owner = null, lease_expires_at = null
  where id = job_id and knowledge_space_id = 'global' and status = 'processing' and lease_owner = worker_id;
  if not found then raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID'; end if;
end;
$$;

-- -------------------------------------------------------------------------
-- Web Scraping global lifecycle and worker leases
-- -------------------------------------------------------------------------

create function public.create_web_scrape_job(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text,
  p_payload jsonb, p_key uuid, p_checksum text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  id uuid := gen_random_uuid();
  op public.web_scrape_operation;
  url text;
  existing_id uuid;
  existing_checksum text;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  op := coalesce(p_payload->>'operation','scrape')::public.web_scrape_operation; url := p_payload->>'sourceUrl';
  if url is null or p_checksum !~ '^[0-9a-f]{64}$' then raise exception 'WEB_SCRAPE_PAYLOAD_INVALID'; end if;
  select resource_id, request_checksum
  into existing_id, existing_checksum
  from public.web_scrape_idempotency_keys
  where actor_id = p_actor_id and operation = 'create'
    and idempotency_key = p_key and knowledge_space_id = 'global'
  for update;
  if found then
    if existing_checksum is distinct from p_checksum then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    return existing_id;
  end if;
  insert into public.web_scrape_jobs(id, created_by, operation, source_url, state, request_options, knowledge_space_id)
    values (id, p_actor_id, op, url, 'queued', p_payload, 'global');
  insert into public.web_scrape_runs(job_id, operation, trigger, trigger_actor_id, state, knowledge_space_id)
    values (id, op, 'manual', p_actor_id, 'queued', 'global');
  insert into public.web_scrape_idempotency_keys(actor_id, operation, idempotency_key, request_checksum, resource_id, knowledge_space_id)
    values (p_actor_id, 'create', p_key, p_checksum, id, 'global');
  return id;
end;
$$;

create function public.request_web_scrape_retry(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.web_scrape_jobs set state = 'retrying', attempt_count = attempt_count + 1, updated_at = now()
  where id = p_job_id and knowledge_space_id = 'global' and state = 'failed';
  if not found then raise exception 'WEB_SCRAPE_RETRY_STATE_INVALID'; end if; return p_job_id;
end;
$$;

create function public.request_web_scrape_cancel(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.web_scrape_jobs
  set cancel_requested_at = now(), state = 'cancelled', terminal_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = 'global' and state not in ('completed','failed','cancelled');
  if not found then raise exception 'WEB_SCRAPE_CANCEL_STATE_INVALID'; end if; return p_job_id;
end;
$$;

create function public.fail_web_scrape_job(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.web_scrape_jobs set state = 'failed', last_error_code = 'ADMIN_FAILED_REVIEW', terminal_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = 'global' and state = 'needs_review';
  if not found then raise exception 'WEB_SCRAPE_FAIL_STATE_INVALID'; end if; return p_job_id;
end;
$$;

create function public.delete_web_scrape_job(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.web_scrape_jobs set deleted_at = now(), state = 'cancelled', updated_at = now()
  where id = p_job_id and knowledge_space_id = 'global' and state in ('failed','cancelled','completed');
  if not found then raise exception 'WEB_SCRAPE_DELETE_STATE_INVALID'; end if; return p_job_id;
end;
$$;

create function public.request_web_scrape_review(
  p_actor_id uuid, p_portal text, p_ctx_id uuid, p_ctx_slug text, p_job_id uuid, p_decisions jsonb, p_key uuid, p_checksum text
) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  update public.web_scrape_jobs set state = 'needs_review', reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = 'global';
  if not found then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if; return p_job_id;
end;
$$;

create function public.claim_web_scrape_attempt(worker_id text, lease_seconds integer)
returns setof public.web_scrape_runs language plpgsql security definer set search_path = '' as $$
declare run public.web_scrape_runs%rowtype;
begin
  perform private.assert_global_knowledge_management_active();
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select * into run from public.web_scrape_runs where knowledge_space_id = 'global' and state in ('queued','claiming','submitted','acquiring','processing','cancelling')
    and (lease_expires_at is null or lease_expires_at < now()) order by available_at, created_at, id for update skip locked limit 1;
  if run.id is null then return; end if;
  update public.web_scrape_runs set state = 'claiming', lease_owner = worker_id,
    lease_expires_at = now() + make_interval(secs => lease_seconds), heartbeat_at = now(), started_at = coalesce(started_at,now()), updated_at = now()
    where id = run.id returning * into run;
  return next run;
end;
$$;

create function public.renew_web_scrape_attempt_lease(attempt_id uuid, worker_id text, lease_seconds integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare cancel_at timestamptz;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  update public.web_scrape_runs set lease_expires_at = now() + make_interval(secs => lease_seconds), heartbeat_at = now(), updated_at = now()
  where id = attempt_id and knowledge_space_id = 'global' and lease_owner = worker_id and lease_expires_at > now();
  if not found then return null; end if;
  select j.cancel_requested_at into cancel_at
  from public.web_scrape_jobs j
  join public.web_scrape_runs r on r.job_id = j.id and r.knowledge_space_id = 'global'
  where r.id = attempt_id;
  return cancel_at;
end;
$$;

create function public.transition_web_scrape_result(result_id uuid, expected_state public.web_scrape_result_state, next_state public.web_scrape_result_state, worker_id text)
returns public.web_scrape_item_revisions language plpgsql security definer set search_path = '' as $$
declare result public.web_scrape_item_revisions%rowtype;
begin
  select rev.* into result from public.web_scrape_item_revisions rev join public.web_scrape_runs run on run.id = rev.attempt_id and run.knowledge_space_id = 'global'
    where rev.id = result_id and rev.knowledge_space_id = 'global' and run.lease_owner = worker_id and run.lease_expires_at > now() for update of rev;
  if result.id is null then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  if result.state <> expected_state then raise exception 'WEB_SCRAPE_TRANSITION_INVALID'; end if;
  update public.web_scrape_item_revisions set state = next_state, updated_at = now() where id = result.id;
  select * into result from public.web_scrape_item_revisions where id = result.id; return result;
end;
$$;

create function public.claim_web_scrape_index_result(worker_id text, lease_seconds integer)
returns table(result_id uuid, job_id uuid, canonical_url text, normalized_checksum text, artifact_bucket text, artifact_storage_key text, artifact_media_type text, lease_owner text, lease_expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare result public.web_scrape_item_revisions%rowtype; artifact public.web_scrape_result_artifacts%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select rev.* into result from public.web_scrape_item_revisions rev where rev.knowledge_space_id = 'global' and rev.state = 'indexing' order by rev.created_at, rev.id for update skip locked limit 1;
  if result.id is null then return; end if;
  select * into artifact from public.web_scrape_result_artifacts a where a.result_id = result.id and a.knowledge_space_id = 'global' order by a.created_at, a.id limit 1;
  update public.web_scrape_item_revisions set index_lease_owner = worker_id, index_lease_expires_at = now() + make_interval(secs => lease_seconds), updated_at = now() where id = result.id;
  return query select result.id, result.job_id, result.canonical_url, result.normalized_checksum, 'web-scrape-files', artifact.storage_key, artifact.media_type, worker_id, now() + make_interval(secs => lease_seconds);
end;
$$;

create function public.complete_web_scrape_result_index(result_id uuid, worker_id text, p_workspace_key text, p_document_key text, p_content_checksum text, p_pipeline_hash text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.web_scrape_item_revisions set state = 'indexed', index_lease_owner = null, index_lease_expires_at = null, updated_at = now()
  where id = result_id and knowledge_space_id = 'global' and index_lease_owner = worker_id;
  if not found then raise exception 'WEB_SCRAPE_INDEX_LEASE_INVALID'; end if;
end;
$$;

create function public.claim_web_scrape_options_purge(worker_id text, lease_seconds integer)
returns setof public.web_scrape_jobs language plpgsql security definer set search_path = '' as $$
declare job public.web_scrape_jobs%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select * into job from public.web_scrape_jobs where knowledge_space_id = 'global' and state = 'purging' and (lease_expires_at is null or lease_expires_at < now()) order by state_changed_at, id for update skip locked limit 1;
  if job.id is null then return; end if;
  update public.web_scrape_jobs set lease_owner = worker_id, lease_expires_at = now() + make_interval(secs => lease_seconds), updated_at = now() where id = job.id returning * into job;
  return next job;
end;
$$;

create function public.purge_web_scrape_job_options(job_id uuid, worker_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.web_scrape_jobs set request_options = null, options_purged_at = now(), terminal_at = now(), state = 'completed', lease_owner = null, lease_expires_at = null, updated_at = now()
  where id = job_id and knowledge_space_id = 'global' and state = 'purging' and (lease_owner is null or lease_owner = worker_id);
  if not found then raise exception 'WEB_SCRAPE_PURGE_STATE_INVALID'; end if;
end;
$$;

create function public.complete_lightrag_document_delete(job_id uuid, worker_id text, mapping_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.lightrag_document_mappings set state = 'deleted', deleted_at = now(), updated_at = now() where id = mapping_id and knowledge_space_id = 'global';
  update public.knowledge_jobs set status = 'completed', completed_at = now(), lease_owner = null, lease_expires_at = null where id = job_id and knowledge_space_id = 'global' and lease_owner = worker_id;
end;
$$;

create function public.activate_lightrag_revision(job_id uuid, worker_id text, expected_mapping_ids uuid[]) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.lightrag_document_mappings set state = 'serving', serving_at = now(), updated_at = now() where id = any(expected_mapping_ids) and knowledge_space_id = 'global';
  update public.knowledge_jobs set status = 'completed', completed_at = now(), lease_owner = null, lease_expires_at = null where id = job_id and knowledge_space_id = 'global' and lease_owner = worker_id;
  return found;
end;
$$;

-- Internal worker RPCs are deliberately not browser-callable.  Actor RPCs
-- below receive the same service-role transport but perform actor validation.
do $grant_global_rpc_boundary$
declare fn record;
begin
  for fn in select p.oid, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname like '%knowledge%' or p.proname like '%web_scrape%' or p.proname like '%lightrag%')
  loop
    execute format('revoke all on function %I.%I(%s) from public, anon, authenticated', fn.nspname, fn.proname, fn.args);
    execute format('grant execute on function %I.%I(%s) to service_role', fn.nspname, fn.proname, fn.args);
  end loop;
end
$grant_global_rpc_boundary$;

create or replace function private.recompute_web_scrape_job(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovered bigint;
  v_acquired bigint;
  v_failed bigint;
  v_needs_review bigint;
  v_indexing bigint;
  v_indexed bigint;
  v_rejected bigint;
  v_unreviewed bigint;
  v_new_state public.web_scrape_job_state;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = p_job_id and knowledge_space_id = 'global'
  for update;
  if v_job.id is null then return; end if;

  select
    count(*) filter (where result_kind = 'discovery'),
    count(*) filter (where result_kind = 'content'),
    count(*) filter (where state = 'failed'),
    count(*) filter (where state = 'needs_review'),
    count(*) filter (where state = 'indexing'),
    count(*) filter (where state = 'indexed'),
    count(*) filter (where state = 'rejected'),
    count(*) filter (where result_kind = 'content' and state not in ('indexed', 'rejected'))
  into v_discovered, v_acquired, v_failed, v_needs_review,
       v_indexing, v_indexed, v_rejected, v_unreviewed
  from public.web_scrape_item_revisions
  where job_id = p_job_id and knowledge_space_id = 'global';

  if v_job.state in ('cancelled', 'completed') then
    v_new_state := v_job.state;
  elsif v_needs_review > 0 then
    v_new_state := 'needs_review';
  elsif v_indexing > 0 then
    v_new_state := 'indexing';
  elsif v_failed > 0 and v_unreviewed = 0 then
    v_new_state := 'failed';
  elsif v_indexed > 0 and v_unreviewed = 0 then
    v_new_state := 'purging';
  else
    v_new_state := case when v_job.state = 'retrying' then 'retrying' else 'queued' end;
  end if;

  update public.web_scrape_jobs
  set counts = jsonb_build_object(
        'discovered', v_discovered,
        'acquired', v_acquired,
        'failed', v_failed,
        'needsReview', v_needs_review,
        'indexing', v_indexing,
        'indexed', v_indexed,
        'rejected', v_rejected
      ),
      state = v_new_state,
      state_changed_at = case when state <> v_new_state then now() else state_changed_at end,
      updated_at = now()
  where id = p_job_id and knowledge_space_id = 'global';
end;
$$;

-- -------------------------------------------------------------------------
-- Global replacements for the remaining historical Knowledge/LightRAG APIs
-- -------------------------------------------------------------------------

create or replace function public.create_knowledge_upload_batch(
  p_actor_id uuid,
  p_portal text,
  p_ctx_id uuid,
  p_ctx_slug text,
  p_file_count integer,
  p_total_bytes bigint
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch_id uuid;
begin
  perform private.assert_global_knowledge_actor(p_actor_id, p_portal, p_ctx_id, p_ctx_slug);
  perform private.assert_global_knowledge_management_active();
  if p_file_count not between 1 and 20 then
    raise exception 'BATCH_FILE_COUNT_INVALID';
  end if;
  if p_total_bytes not between 1 and 104857600 then
    raise exception 'BATCH_BYTES_INVALID';
  end if;
  insert into public.knowledge_upload_batches (
    created_by, file_count, total_bytes, knowledge_space_id
  ) values (p_actor_id, p_file_count, p_total_bytes, 'global')
  returning id into v_batch_id;
  return v_batch_id;
end;
$$;

create or replace function public.complete_knowledge_parse(
  p_job_id uuid,
  p_draft_id uuid,
  p_parser_version text,
  p_pipeline_version text,
  p_parser_markdown_path text,
  p_derivative_path text,
  p_parse_metadata jsonb,
  p_parse_statistics jsonb,
  p_warnings jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source_id uuid;
begin
  if p_parser_markdown_path is null or split_part(p_parser_markdown_path, '/', 1) <> 'global'
     or (p_derivative_path is not null and p_derivative_path <> '' and split_part(p_derivative_path, '/', 1) <> 'global')
  then raise exception 'KNOWLEDGE_PARSE_STORAGE_PATH_INVALID'; end if;

  update public.knowledge_parse_drafts
  set review_status = 'awaiting_review', parser_version = p_parser_version,
      pipeline_version = p_pipeline_version, parser_markdown_path = p_parser_markdown_path,
      derivative_path = nullif(p_derivative_path, ''),
      parse_metadata = coalesce(p_parse_metadata, '{}'::jsonb),
      parse_statistics = coalesce(p_parse_statistics, '{}'::jsonb),
      warnings = coalesce(p_warnings, '[]'::jsonb), updated_at = now()
  where id = p_draft_id and knowledge_space_id = 'global' and review_status = 'parsing'
  returning source_id into v_source_id;
  if not found then raise exception 'DRAFT_NOT_PARSING'; end if;

  update public.knowledge_jobs
  set status = 'ready', progress = 100, completed_at = coalesce(completed_at, now()),
      lease_owner = null, lease_expires_at = null
  where id = p_job_id and draft_id = p_draft_id and knowledge_space_id = 'global';
  if not found then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  update public.knowledge_sources
  set status = 'awaiting_review', updated_at = now()
  where id = v_source_id and knowledge_space_id = 'global';
end;
$$;

create or replace function public.complete_lightrag_reindex_item(
  campaign_id uuid, item_id uuid, observed_pipeline_hash text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.lightrag_reindex_campaigns
    where id = campaign_id and knowledge_space_id = 'global' and status = 'running'
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_RUNNING'; end if;
  update public.lightrag_reindex_campaign_items
  set status = 'completed', new_pipeline_hash = observed_pipeline_hash, updated_at = now()
  where id = item_id and campaign_id = complete_lightrag_reindex_item.campaign_id
    and knowledge_space_id = 'global' and status in ('queued', 'running');
  if not found then raise exception 'LIGHTRAG_REINDEX_ITEM_NOT_ACTIVE'; end if;
end;
$$;

create or replace function public.fail_lightrag_reindex_item(
  campaign_id uuid, item_id uuid, failure_code text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.lightrag_reindex_campaigns
    where id = campaign_id and knowledge_space_id = 'global'
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_FOUND'; end if;
  update public.lightrag_reindex_campaign_items
  set status = 'failed', failure_code = left(failure_code, 100), updated_at = now()
  where id = item_id and campaign_id = fail_lightrag_reindex_item.campaign_id
    and knowledge_space_id = 'global';
end;
$$;

create or replace function public.accept_lightrag_reindex_campaign(campaign_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.lightrag_reindex_campaigns
    where id = campaign_id and knowledge_space_id = 'global' and status in ('running', 'ready')
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INVALID_STATE'; end if;
  if exists (
    select 1 from public.lightrag_reindex_campaign_items
    where campaign_id = accept_lightrag_reindex_campaign.campaign_id
      and knowledge_space_id = 'global' and status <> 'completed'
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INCOMPLETE'; end if;
  update public.lightrag_reindex_campaigns
  set status = 'accepted', updated_at = now()
  where id = campaign_id and knowledge_space_id = 'global';
end;
$$;

create or replace function public.rollback_lightrag_reindex_campaign(campaign_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.lightrag_reindex_campaigns
  set status = 'rolled_back', updated_at = now()
  where id = campaign_id and knowledge_space_id = 'global' and status in ('running', 'ready');
  if not found then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INVALID_STATE'; end if;
end;
$$;

do $grant_global_replacement_rpcs$
declare fn record;
begin
  for fn in
    select p.oid, n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'begin_lightrag_reindex_campaign', 'complete_knowledge_parse',
      'complete_lightrag_reindex_item', 'fail_lightrag_reindex_item',
      'accept_lightrag_reindex_campaign', 'rollback_lightrag_reindex_campaign',
      'create_knowledge_upload_batch', 'save_knowledge_draft', 'reset_knowledge_draft',
      'reject_knowledge_draft', 'find_or_create_web_scrape_source',
      'prepare_web_scrape_promotion', 'create_web_scrape_jobs_from_map_selections',
      'match_knowledge_chunks_for_sources'
    )
  loop
    execute format('revoke all on function %I.%I(%s) from public, anon, authenticated', fn.nspname, fn.proname, fn.args);
    execute format('grant execute on function %I.%I(%s) to service_role', fn.nspname, fn.proname, fn.args);
  end loop;
end
$grant_global_replacement_rpcs$;

create or replace function public.update_knowledge_job_progress(
  p_job_id uuid,
  p_worker_id text,
  p_progress integer
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_progress not between 0 and 100 then raise exception 'KNOWLEDGE_PROGRESS_INVALID'; end if;
  update public.knowledge_jobs
  set progress = p_progress
  where id = p_job_id and knowledge_space_id = 'global'
    and lease_owner = p_worker_id and lease_expires_at > now()
    and status = 'processing' and progress < p_progress;
  if not found then raise exception 'KNOWLEDGE_JOB_LEASE_INVALID'; end if;
end;
$$;

create or replace function public.web_scrape_cutover_try_lock()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select pg_try_advisory_lock(hashtext('web_scrape_jobs_cutover_global'));
$$;

create or replace function public.web_scrape_cutover_unlock()
returns void
language sql
security definer
set search_path = ''
as $$
  select pg_advisory_unlock(hashtext('web_scrape_jobs_cutover_global'));
$$;

revoke all on function public.update_knowledge_job_progress(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.update_knowledge_job_progress(uuid, text, integer) to service_role;
revoke all on function public.web_scrape_cutover_try_lock() from public, anon, authenticated;
grant execute on function public.web_scrape_cutover_try_lock() to service_role;
revoke all on function public.web_scrape_cutover_unlock() from public, anon, authenticated;
grant execute on function public.web_scrape_cutover_unlock() to service_role;
