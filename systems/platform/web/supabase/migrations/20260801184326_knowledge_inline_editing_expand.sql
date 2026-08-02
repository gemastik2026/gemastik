-- Inline editing: backward-compatible immutable revision snapshot schema

-- Extend lifecycle enums
alter type public.job_status add value if not exists 'superseded';
alter type public.processing_status add value if not exists 'superseded';

-- Source-level edit version and latest pointer
alter table public.knowledge_sources
  add column if not exists latest_revision_id uuid,
  add column if not exists edit_version integer not null default 0,
  add constraint knowledge_sources_edit_version_check check (edit_version >= 0);

-- Revision snapshot payload and supersession columns
alter table public.knowledge_source_revisions
  add column if not exists title_snapshot text,
  add column if not exists content_storage_bucket text default 'knowledge-files',
  add column if not exists content_storage_path text,
  add column if not exists superseded_at timestamptz,
  add column if not exists created_by uuid references public.profiles(id) on delete set null,
  add constraint knowledge_revisions_title_snapshot_check
    check (title_snapshot is null or char_length(btrim(title_snapshot)) between 2 and 200),
  add constraint knowledge_revisions_complete_payload_check
    check (
      (title_snapshot is null and content_storage_path is null)
      or
      (
        title_snapshot is not null
        and content_storage_bucket is not null
        and content_storage_path is not null
        and content_checksum ~ '^[0-9a-f]{64}$'
      )
    );

-- Job supersession and nullable parser-only revision linkage
alter table public.knowledge_jobs
  add column if not exists superseded_at timestamptz,
  alter column revision_id drop not null;

alter table public.knowledge_parse_drafts
  alter column revision_id drop not null;

-- Composite tenant/source key so pointer foreign keys cannot cross source or tenant
alter table public.knowledge_source_revisions
  add constraint knowledge_source_revisions_tenant_key unique (institution_id, source_id, id);

-- Recreate operation shape check: parse_document requires a draft and permits null revision;
-- index_revision requires a revision and no mapping; delete_document requires both.
alter table public.knowledge_jobs
  drop constraint if exists knowledge_jobs_operation_shape_check,
  add constraint knowledge_jobs_operation_shape_check check (
    (operation = 'parse_document' and draft_id is not null and max_attempts is not null)
    or
    (operation = 'index_revision' and revision_id is not null and mapping_id is null and max_attempts is not null)
    or
    (operation = 'delete_document' and revision_id is not null and mapping_id is not null and max_attempts is null)
  );

-- Recreate lease/terminal-state check: superseded requires null lease ownership,
-- non-null superseded_at/completed_at, and cannot be reclaimed.
alter table public.knowledge_jobs
  add constraint knowledge_jobs_superseded_state_check check (
    status::text <> 'superseded'
    or (
      lease_owner is null
      and lease_expires_at is null
      and superseded_at is not null
      and completed_at is not null
    )
  );

-- Pointer foreign keys scoped to (institution_id, source_id)
alter table public.knowledge_sources
  drop constraint if exists knowledge_sources_active_revision_fk,
  add constraint knowledge_sources_active_revision_fk
    foreign key (institution_id, id, active_revision_id)
    references public.knowledge_source_revisions(institution_id, source_id, id),
  add constraint knowledge_sources_latest_revision_fk
    foreign key (institution_id, id, latest_revision_id)
    references public.knowledge_source_revisions(institution_id, source_id, id);

-- Indexes
create index if not exists knowledge_sources_latest_revision_idx
  on public.knowledge_sources (institution_id, id, latest_revision_id)
  where latest_revision_id is not null;

create index if not exists knowledge_revisions_incomplete_payload_idx
  on public.knowledge_source_revisions (institution_id, source_id, revision_number desc)
  where content_storage_path is null;

create index if not exists knowledge_revisions_created_by_idx
  on public.knowledge_source_revisions (created_by)
  where created_by is not null;

create index if not exists knowledge_jobs_claimable_idx
  on public.knowledge_jobs (available_at, created_at, id)
  where status = 'pending';
