-- Knowledge parse review: batch uploads, drafts, approval, and job lifecycle

-- Enums
create type public.knowledge_review_status as enum (
  'parsing', 'awaiting_review', 'rejected', 'approved', 'parse_failed'
);

create type public.knowledge_batch_status as enum (
  'uploading', 'parsing', 'review', 'indexing', 'completed', 'partial_failure', 'failed'
);

-- Extend existing enums
alter type public.knowledge_job_operation add value 'parse_document' before 'delete_document';
alter type public.processing_status add value 'uploaded' before 'processing';
alter type public.processing_status add value 'parsing' after 'uploaded';
alter type public.processing_status add value 'awaiting_review' after 'parsing';
alter type public.processing_status add value 'rejected' after 'awaiting_review';
alter type public.processing_status add value 'approved' after 'rejected';
alter type public.processing_status add value 'indexing' after 'approved';
alter type public.processing_status add value 'parse_failed' after 'indexing';
alter type public.processing_status add value 'index_failed' after 'parse_failed';
alter type public.job_status add value 'ready' after 'processing';

-- Update knowledge_jobs operation shape check to include parse_document
-- Cast operation to text to avoid unsafe enum value reference in same transaction
alter table public.knowledge_jobs
  drop constraint if exists knowledge_jobs_operation_shape_check,
  add constraint knowledge_jobs_operation_shape_check check (
    (operation::text in ('index_revision', 'parse_document') and mapping_id is null and max_attempts is not null)
    or
    (operation = 'delete_document' and mapping_id is not null and max_attempts is null)
  );

-- Tables
create table public.knowledge_upload_batches (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  created_by uuid not null references public.profiles(id),
  file_count integer not null check (file_count between 1 and 20),
  total_bytes bigint not null check (total_bytes between 1 and 104857600),
  aggregate_status public.knowledge_batch_status not null default 'uploading',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id)
);

create table public.knowledge_parse_drafts (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  source_id uuid not null,
  revision_id uuid not null,
  batch_id uuid,
  review_status public.knowledge_review_status not null default 'parsing',
  parser_version text,
  pipeline_version text,
  original_checksum text not null check (original_checksum ~ '^[a-f0-9]{64}$'),
  parser_markdown_path text,
  edited_markdown_path text,
  derivative_path text,
  parse_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(parse_metadata) = 'object'),
  parse_statistics jsonb not null default '{}'::jsonb check (jsonb_typeof(parse_statistics) = 'object'),
  warnings jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  version integer not null default 1 check (version > 0),
  error_code text,
  error_message text,
  approved_by uuid references public.profiles(id),
  approved_at timestamptz,
  final_markdown_path text,
  final_markdown_checksum text check (final_markdown_checksum is null or final_markdown_checksum ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (revision_id),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade,
  foreign key (batch_id, institution_id)
    references public.knowledge_upload_batches(id, institution_id) on delete set null
);

-- Add draft_id to knowledge_jobs
alter table public.knowledge_jobs
  add column draft_id uuid references public.knowledge_parse_drafts(id);

-- Indexes
create index idx_knowledge_parse_drafts_source on public.knowledge_parse_drafts(source_id, institution_id);
create index idx_knowledge_parse_drafts_batch on public.knowledge_parse_drafts(batch_id);
create index idx_knowledge_parse_drafts_review_status on public.knowledge_parse_drafts(review_status);
create index idx_knowledge_jobs_draft_id on public.knowledge_jobs(draft_id) where draft_id is not null;

-- Update storage bucket file_size_limit
update storage.buckets
set file_size_limit = 104857600
where id = 'knowledge-files';

-- Ensure only select is allowed for authenticated on knowledge-files
create policy "knowledge_files_select_tenant"
  on storage.objects for select
  using (
    bucket_id = 'knowledge-files'
    and (storage.foldername(name))[1] = (
      select institution_id::text
      from public.institution_members
      where user_id = auth.uid()
        and institution_id = (storage.foldername(name))[1]::uuid
        and role = 'admin'
    )
  );

-- RLS
alter table public.knowledge_upload_batches enable row level security;
alter table public.knowledge_parse_drafts enable row level security;

create policy "knowledge_upload_batches_select_tenant"
  on public.knowledge_upload_batches for select
  using (
    institution_id in (
      select institution_id from public.institution_members
      where user_id = auth.uid() and role = 'admin'
    )
  );

create policy "knowledge_parse_drafts_select_tenant"
  on public.knowledge_parse_drafts for select
  using (
    institution_id in (
      select institution_id from public.institution_members
      where user_id = auth.uid() and role = 'admin'
    )
  );

-- Grants (service role gets all, admin gets select via RLS)
grant all on public.knowledge_upload_batches to service_role;
grant all on public.knowledge_parse_drafts to service_role;
grant select on public.knowledge_upload_batches to authenticated;
grant select on public.knowledge_parse_drafts to authenticated;

-- Function: create_knowledge_upload_batch
create or replace function public.create_knowledge_upload_batch(
  p_institution_id uuid,
  p_created_by uuid,
  p_file_count integer,
  p_total_bytes bigint
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_batch_id uuid;
begin
  if p_file_count < 1 or p_file_count > 20 then
    raise exception 'BATCH_FILE_COUNT_INVALID';
  end if;
  if p_total_bytes < 1 or p_total_bytes > 104857600 then
    raise exception 'BATCH_BYTES_INVALID';
  end if;
  insert into public.knowledge_upload_batches (institution_id, created_by, file_count, total_bytes)
  values (p_institution_id, p_created_by, p_file_count, p_total_bytes)
  returning id into v_batch_id;
  return v_batch_id;
end;
$$;
revoke execute on function public.create_knowledge_upload_batch from public, anon, authenticated;
grant execute on function public.create_knowledge_upload_batch to service_role;

-- Function: create_knowledge_file_draft
create or replace function public.create_knowledge_file_draft(
  p_institution_id uuid,
  p_batch_id uuid,
  p_created_by uuid,
  p_title text,
  p_mime_type text,
  p_byte_size bigint,
  p_content_checksum text,
  p_storage_path text,
  p_source_kind text default 'file'
)
returns table(
  source_id uuid,
  revision_id uuid,
  draft_id uuid,
  job_id uuid
)
language plpgsql
set search_path = ''
as $$
declare
  v_source_id uuid;
  v_revision_id uuid;
  v_draft_id uuid;
  v_job_id uuid;
begin
  -- Verify batch belongs to institution in one locked read
  perform 1 from public.knowledge_upload_batches
  where id = p_batch_id and institution_id = p_institution_id
  for update;

  insert into public.knowledge_sources (institution_id, title, kind, mime_type, byte_size, status, created_by, storage_path)
  values (p_institution_id, p_title, p_source_kind, p_mime_type, p_byte_size, 'uploaded', p_created_by, p_storage_path)
  returning id into v_source_id;

  insert into public.knowledge_source_revisions (institution_id, source_id, revision_number, content_checksum)
  values (p_institution_id, v_source_id, 1, p_content_checksum)
  returning id into v_revision_id;

  insert into public.knowledge_parse_drafts (institution_id, source_id, revision_id, batch_id, original_checksum)
  values (p_institution_id, v_source_id, v_revision_id, p_batch_id, p_content_checksum)
  returning id into v_draft_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, v_source_id, v_revision_id, v_draft_id, 'parse_document', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return query select v_source_id, v_revision_id, v_draft_id, v_job_id;
end;
$$;
revoke execute on function public.create_knowledge_file_draft from public, anon, authenticated;
grant execute on function public.create_knowledge_file_draft to service_role;

-- Function: refresh_knowledge_batch_status
create or replace function public.refresh_knowledge_batch_status(p_batch_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_status_counts record;
  v_new_status public.knowledge_batch_status;
begin
  select
    count(*) filter (where review_status = 'parsing') as parsing,
    count(*) filter (where review_status = 'awaiting_review') as awaiting_review,
    count(*) filter (where review_status = 'rejected') as rejected,
    count(*) filter (where review_status = 'approved') as approved,
    count(*) filter (where review_status = 'parse_failed') as parse_failed,
    count(*) filter (where s.status = 'indexing') as indexing,
    count(*) filter (where s.status = 'ready') as ready,
    count(*) filter (where s.status = 'index_failed') as index_failed
  into v_status_counts
  from public.knowledge_parse_drafts d
  join public.knowledge_sources s on s.id = d.source_id
  where d.batch_id = p_batch_id;

  v_new_status := case
    when v_status_counts.parsing > 0 then 'parsing'
    when v_status_counts.indexing > 0 then 'indexing'
    when v_status_counts.awaiting_review > 0 then 'review'
    when v_status_counts.parse_failed > 0
         and v_status_counts.awaiting_review = 0
         and v_status_counts.approved = 0 then 'failed'
    when v_status_counts.index_failed > 0
         and v_status_counts.approved = 0 then 'failed'
    when v_status_counts.rejected > 0
         and v_status_counts.approved = 0
         and v_status_counts.awaiting_review = 0 then 'failed'
    when v_status_counts.approved > 0 and v_status_counts.ready = v_status_counts.approved then 'completed'
    when v_status_counts.approved > 0 then 'indexing'
    else 'partial_failure'
  end;

  update public.knowledge_upload_batches
  set aggregate_status = v_new_status, updated_at = now()
  where id = p_batch_id;
end;
$$;
revoke execute on function public.refresh_knowledge_batch_status from public, anon, authenticated;
grant execute on function public.refresh_knowledge_batch_status to service_role;

-- Function: complete_knowledge_parse (service-role only)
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
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.knowledge_parse_drafts
  set review_status = 'awaiting_review',
      parser_version = p_parser_version,
      pipeline_version = p_pipeline_version,
      parser_markdown_path = p_parser_markdown_path,
      derivative_path = p_derivative_path,
      parse_metadata = p_parse_metadata,
      parse_statistics = p_parse_statistics,
      warnings = p_warnings,
      updated_at = now()
  where id = p_draft_id and review_status = 'parsing';

  if not found then
    raise exception 'DRAFT_NOT_PARSING';
  end if;

  update public.knowledge_jobs
  set status = 'ready', progress = 100
  where id = p_job_id and draft_id = p_draft_id;

  update public.knowledge_sources
  set status = 'awaiting_review', updated_at = now()
  from public.knowledge_parse_drafts d
  where d.id = p_draft_id and d.source_id = knowledge_sources.id;
end;
$$;
revoke execute on function public.complete_knowledge_parse from public, anon, authenticated;
grant execute on function public.complete_knowledge_parse to service_role;

-- Function: save_knowledge_draft
create or replace function public.save_knowledge_draft(
  p_institution_id uuid,
  p_draft_id uuid,
  p_edited_markdown_path text,
  p_expected_version integer
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_current_version integer;
  v_new_version integer;
begin
  select version into v_current_version
  from public.knowledge_parse_drafts
  where id = p_draft_id and institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'DRAFT_NOT_FOUND';
  end if;

  if v_current_version != p_expected_version then
    raise exception 'DRAFT_VERSION_CONFLICT';
  end if;

  v_new_version := v_current_version + 1;

  update public.knowledge_parse_drafts
  set edited_markdown_path = p_edited_markdown_path,
      version = v_new_version,
      review_status = case when review_status = 'rejected' then 'awaiting_review' else review_status end,
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = p_draft_id;

  return v_new_version;
end;
$$;
revoke execute on function public.save_knowledge_draft from public, anon, authenticated;
grant execute on function public.save_knowledge_draft to authenticated;

-- Function: reset_knowledge_draft
create or replace function public.reset_knowledge_draft(
  p_institution_id uuid,
  p_draft_id uuid
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.knowledge_parse_drafts
  set edited_markdown_path = null,
      version = version + 1,
      updated_at = now()
  where id = p_draft_id and institution_id = p_institution_id;

  if not found then
    raise exception 'DRAFT_NOT_FOUND';
  end if;
end;
$$;
revoke execute on function public.reset_knowledge_draft from public, anon, authenticated;
grant execute on function public.reset_knowledge_draft to authenticated;

-- Function: reject_knowledge_draft
create or replace function public.reject_knowledge_draft(
  p_institution_id uuid,
  p_draft_id uuid,
  p_error_code text,
  p_error_message text
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.knowledge_parse_drafts
  set review_status = 'rejected',
      error_code = p_error_code,
      error_message = p_error_message,
      updated_at = now()
  where id = p_draft_id and institution_id = p_institution_id
    and review_status = 'awaiting_review';

  if not found then
    raise exception 'DRAFT_NOT_REVIEWABLE';
  end if;
end;
$$;
revoke execute on function public.reject_knowledge_draft from public, anon, authenticated;
grant execute on function public.reject_knowledge_draft to authenticated;

-- Function: approve_knowledge_draft
create or replace function public.approve_knowledge_draft(
  p_institution_id uuid,
  p_actor_id uuid,
  p_draft_id uuid,
  p_expected_version integer,
  p_final_markdown_checksum text
)
returns table(job_id uuid, revision_id uuid, final_checksum text)
language plpgsql
set search_path = ''
as $$
declare
  v_draft record;
  v_job_id uuid;
begin
  select * into v_draft
  from public.knowledge_parse_drafts
  where id = p_draft_id and institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'DRAFT_NOT_FOUND';
  end if;

  -- Idempotent: if already approved with same version and checksum, return existing job
  if v_draft.review_status = 'approved'
     and v_draft.version = p_expected_version
     and v_draft.final_markdown_checksum = p_final_markdown_checksum
  then
    return query
      select j.id, v_draft.revision_id, v_draft.final_markdown_checksum
      from public.knowledge_jobs j
      where j.draft_id = p_draft_id and j.operation = 'index_revision'
      order by j.created_at limit 1;
    return;
  end if;

  if v_draft.review_status != 'awaiting_review' then
    raise exception 'DRAFT_NOT_REVIEWABLE';
  end if;

  if v_draft.version != p_expected_version
     or v_draft.edited_markdown_path is null
     or v_draft.final_markdown_checksum is not null
  then
    raise exception 'DRAFT_VERSION_CONFLICT';
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'approved',
      approved_by = p_actor_id,
      approved_at = now(),
      final_markdown_path = v_draft.edited_markdown_path,
      final_markdown_checksum = p_final_markdown_checksum,
      version = version,  -- avoid incrementing on approval
      updated_at = now()
  where id = p_draft_id;

  update public.knowledge_sources
  set status = 'approved', updated_at = now()
  where id = v_draft.source_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, v_draft.source_id, v_draft.revision_id, p_draft_id, 'index_revision', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return query select v_job_id, v_draft.revision_id, p_final_markdown_checksum;
end;
$$;
revoke execute on function public.approve_knowledge_draft from public, anon, authenticated;
grant execute on function public.approve_knowledge_draft to authenticated;

-- Function: reparse_knowledge_source
create or replace function public.reparse_knowledge_source(
  p_institution_id uuid,
  p_source_id uuid,
  p_content_checksum text
)
returns table(draft_id uuid, job_id uuid)
language plpgsql
set search_path = ''
as $$
declare
  v_source record;
  v_revision_id uuid;
  v_draft_id uuid;
  v_job_id uuid;
begin
  select * into v_source
  from public.knowledge_sources
  where id = p_source_id and institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'SOURCE_NOT_FOUND';
  end if;

  insert into public.knowledge_source_revisions (institution_id, source_id, revision_number, content_checksum)
  values (p_institution_id, p_source_id,
    (select coalesce(max(revision_number), 0) + 1 from public.knowledge_source_revisions where source_id = p_source_id),
    p_content_checksum)
  returning id into v_revision_id;

  insert into public.knowledge_parse_drafts (institution_id, source_id, revision_id, original_checksum)
  values (p_institution_id, p_source_id, v_revision_id, p_content_checksum)
  returning id into v_draft_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, p_source_id, v_revision_id, v_draft_id, 'parse_document', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return query select v_draft_id, v_job_id;
end;
$$;
revoke execute on function public.reparse_knowledge_source from public, anon, authenticated;
grant execute on function public.reparse_knowledge_source to authenticated;

-- Function: retry_knowledge_parse
create or replace function public.retry_knowledge_parse(
  p_institution_id uuid,
  p_source_id uuid
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_draft record;
  v_job_id uuid;
begin
  select d.* into v_draft
  from public.knowledge_parse_drafts d
  join public.knowledge_sources s on s.id = d.source_id
  where d.source_id = p_source_id and d.institution_id = p_institution_id
    and s.status = 'parse_failed'
  order by d.created_at desc
  limit 1
  for update of d;

  if not found then
    raise exception 'NO_FAILED_DRAFT';
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'parsing', error_code = null, error_message = null, updated_at = now()
  where id = v_draft.id;

  update public.knowledge_sources
  set status = 'parsing', updated_at = now()
  where id = p_source_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, p_source_id, v_draft.revision_id, v_draft.id, 'parse_document', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return v_job_id;
end;
$$;
revoke execute on function public.retry_knowledge_parse from public, anon, authenticated;
grant execute on function public.retry_knowledge_parse to authenticated;

-- Function: retry_knowledge_index
create or replace function public.retry_knowledge_index(
  p_institution_id uuid,
  p_source_id uuid
)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_draft record;
  v_job_id uuid;
begin
  select d.* into v_draft
  from public.knowledge_parse_drafts d
  join public.knowledge_sources s on s.id = d.source_id
  where d.source_id = p_source_id and d.institution_id = p_institution_id
    and d.review_status = 'approved'
    and s.status = 'index_failed'
  order by d.created_at desc
  limit 1
  for update of d;

  if not found then
    raise exception 'NO_APPROVED_DRAFT';
  end if;

  update public.knowledge_sources
  set status = 'indexing', updated_at = now()
  where id = p_source_id;

  insert into public.knowledge_jobs (institution_id, source_id, revision_id, draft_id, operation, status, max_attempts, idempotency_key)
  values (p_institution_id, p_source_id, v_draft.revision_id, v_draft.id, 'index_revision', 'pending', 3, gen_random_uuid())
  returning id into v_job_id;

  return v_job_id;
end;
$$;
revoke execute on function public.retry_knowledge_index from public, anon, authenticated;
grant execute on function public.retry_knowledge_index to authenticated;

-- Function: update_knowledge_job_progress
create or replace function public.update_knowledge_job_progress(
  p_job_id uuid,
  p_worker_id text,
  p_progress integer
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.knowledge_jobs
  set progress = p_progress
  where id = p_job_id
    and lease_owner = p_worker_id
    and lease_expires_at > now()
    and p_progress between 0 and 100
    and progress < p_progress;

  if not found then
    raise exception 'LEASE_NOT_VALID';
  end if;
end;
$$;
revoke execute on function public.update_knowledge_job_progress from public, anon, authenticated;
grant execute on function public.update_knowledge_job_progress to service_role;
