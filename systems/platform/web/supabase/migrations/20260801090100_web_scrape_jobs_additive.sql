-- Additive web-scrape job control plane: new enums, job-owned tables, and
-- service-role RPCs. Purely additive: legacy tables remain readable, and the
-- final cleanup migration removes the legacy configuration model in Task 12.

create type public.web_scrape_job_state as enum (
  'queued', 'scraping', 'needs_review', 'failed', 'cancelled',
  'retrying', 'indexing', 'purging', 'completed'
);
create type public.web_scrape_result_kind as enum ('content', 'discovery');
create type public.web_scrape_result_state as enum (
  'discovered', 'processing', 'needs_review', 'failed',
  'retrying', 'indexing', 'indexed', 'rejected'
);

create table public.web_scrape_jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  created_by uuid not null references public.profiles(id),
  operation public.web_scrape_operation not null
    check (operation in ('scrape', 'crawl', 'map')),
  source_url text not null check (char_length(source_url) between 8 and 4096),
  state public.web_scrape_job_state not null default 'queued',
  request_options jsonb check (
    request_options is null or jsonb_typeof(request_options) = 'object'
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  counts jsonb not null default
    '{"discovered":0,"acquired":0,"failed":0,"needsReview":0,"indexing":0,"indexed":0,"rejected":0}'::jsonb
    check (jsonb_typeof(counts) = 'object'),
  last_error_code text check (
    last_error_code is null or char_length(last_error_code) between 1 and 100
  ),
  last_error_summary text check (
    last_error_summary is null or char_length(last_error_summary) between 1 and 500
  ),
  state_changed_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  cancel_requested_at timestamptz,
  options_purged_at timestamptz,
  terminal_at timestamptz,
  deleted_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  check (
    state <> 'completed'
    or (request_options is null and options_purged_at is not null)
  ),
  check (
    request_options is not null
    or state = 'completed'
    or deleted_at is not null
  )
);

-- Legacy attempts gain job ownership; config identity becomes optional so the
-- single-copy migration and purge can clear snapshots. `attempt` is now the
-- one-based user-visible ordinal; automatic dependency retries increment
-- automatic_retry_count on the same row instead of creating a new attempt.
alter table public.web_scrape_runs
  add column job_id uuid,
  alter column config_id drop not null,
  alter column config_snapshot drop not null,
  add column automatic_retry_count integer not null default 0 check (automatic_retry_count >= 0),
  add column max_automatic_retries integer not null default 5 check (max_automatic_retries between 1 and 20);

alter table public.web_scrape_runs
  add constraint web_scrape_runs_job_id_institution_id_fkey
  foreign key (job_id, institution_id)
  references public.web_scrape_jobs(id, institution_id) on delete cascade;

-- Results gain job ownership plus an explicit safe result metadata surface.
-- The legacy candidate `state` column remains for coexistence with the old
-- worker; the additive columns are nullable until the final cleanup.
alter table public.web_scrape_item_revisions
  add column job_id uuid,
  add column attempt_id uuid,
  add column result_kind public.web_scrape_result_kind,
  add column result_state public.web_scrape_result_state,
  add column knowledge_source_id uuid,
  add column title text,
  add column description text,
  add column links text[] not null default '{}',
  add column images text[] not null default '{}',
  add column attributes jsonb not null default '[]'::jsonb
    check (jsonb_typeof(attributes) = 'array'),
  add column metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object'),
  add column markdown_excerpt text,
  add column available_artifacts text[] not null default '{}',
  add column index_lease_owner text,
  add column index_lease_expires_at timestamptz;

update public.web_scrape_item_revisions
set result_kind = 'content',
    result_state = case state
      when 'discovered' then 'discovered'::public.web_scrape_result_state
      when 'fetching' then 'processing'::public.web_scrape_result_state
      when 'processing' then 'processing'::public.web_scrape_result_state
      when 'ready_for_review' then 'needs_review'::public.web_scrape_result_state
      when 'kept' then 'indexed'::public.web_scrape_result_state
      when 'discarded' then 'rejected'::public.web_scrape_result_state
      when 'failed' then 'failed'::public.web_scrape_result_state
      when 'retrying' then 'retrying'::public.web_scrape_result_state
      when 'expired' then 'rejected'::public.web_scrape_result_state
    end
where result_state is null;

-- Content-only artifact columns become nullable; a content result must carry
-- checksums/storage/candidate keys once it reaches a reviewable-or-later state.
alter table public.web_scrape_item_revisions
  alter column final_url drop not null,
  alter column media_type drop not null,
  alter column byte_size drop not null,
  alter column raw_checksum drop not null,
  alter column normalized_checksum drop not null,
  alter column original_storage_key drop not null,
  alter column candidate_workspace_key drop not null,
  alter column candidate_document_key drop not null,
  add constraint web_scrape_item_revisions_result_shape_check check (
    result_kind is null
    or result_kind <> 'content'
    or result_state not in ('needs_review', 'indexing', 'indexed', 'rejected')
    or (
      final_url is not null and media_type is not null and byte_size is not null
      and raw_checksum is not null and normalized_checksum is not null
      and original_storage_key is not null
      and candidate_workspace_key is not null and candidate_document_key is not null
    )
  );

alter table public.web_scrape_item_revisions
  add constraint web_scrape_item_revisions_job_id_institution_id_fkey
  foreign key (job_id, institution_id)
  references public.web_scrape_jobs(id, institution_id) on delete cascade,
  add constraint web_scrape_item_revisions_attempt_id_institution_id_fkey
  foreign key (attempt_id, institution_id)
  references public.web_scrape_runs(id, institution_id) on delete cascade,
  add constraint web_scrape_item_revisions_knowledge_source_id_fkey
  foreign key (knowledge_source_id, institution_id)
  references public.knowledge_sources(id, institution_id) on delete restrict;

-- Shared indexed-but-not-serving boundary so result approval is implementable
-- before publication endpoints exist.
alter table public.knowledge_sources
  add column indexed_revision_id uuid,
  add constraint knowledge_sources_indexed_revision_fkey
  foreign key (indexed_revision_id, institution_id)
  references public.knowledge_source_revisions(id, institution_id) on delete restrict;

update public.knowledge_sources
set indexed_revision_id = active_revision_id
where active_revision_id is not null;

create table public.knowledge_indexed_documents (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  source_id uuid not null,
  revision_id uuid not null,
  workspace_key text not null check (workspace_key ~ '^[a-f0-9]{64}$'),
  document_key text not null check (document_key ~ '^[a-f0-9]{64}$'),
  content_checksum text not null check (content_checksum ~ '^[a-f0-9]{64}$'),
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  artifact_bucket text check (
    artifact_bucket is null
    or artifact_bucket in ('knowledge-files', 'web-scrape-files')
  ),
  artifact_storage_key text,
  artifact_media_type text,
  artifact_checksum text check (
    artifact_checksum is null or artifact_checksum ~ '^[a-f0-9]{64}$'
  ),
  constraint knowledge_indexed_documents_artifact_shape_check check (
    (
      artifact_bucket is null and artifact_storage_key is null
      and artifact_media_type is null and artifact_checksum is null
    ) or (
      artifact_bucket is not null and artifact_storage_key is not null
      and artifact_media_type is not null and artifact_checksum is not null
    )
  ),
  created_at timestamptz not null default now(),
  unique (revision_id),
  unique (workspace_key, document_key),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);

-- Backfill one indexed-document record from each serving mapping where the
-- immutable artifact reference is already known (file sources in
-- knowledge-files, scraped web sources in web-scrape-files). Legacy
-- text/direct-URL sources have no immutable artifact reference yet; the Task 12
-- cutover snapshots their bytes before cleanup makes the artifact fields
-- mandatory, so no null-artifact row is inserted here.
insert into public.knowledge_indexed_documents (
  institution_id, source_id, revision_id, workspace_key, document_key,
  content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
  artifact_media_type, artifact_checksum
)
select distinct on (mapping.revision_id)
  mapping.institution_id,
  mapping.source_id,
  mapping.revision_id,
  mapping.workspace_key,
  mapping.document_key,
  mapping.content_checksum,
  mapping.pipeline_hash,
  'knowledge-files',
  source.storage_path,
  source.mime_type,
  mapping.content_checksum
from public.lightrag_document_mappings mapping
join public.knowledge_sources source
  on source.id = mapping.source_id
 and source.institution_id = mapping.institution_id
where mapping.state = 'serving'
  and source.kind = 'file'
  and source.storage_path is not null
  and source.mime_type is not null
order by mapping.revision_id, mapping.id
on conflict (revision_id) do nothing;

insert into public.knowledge_indexed_documents (
  institution_id, source_id, revision_id, workspace_key, document_key,
  content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
  artifact_media_type, artifact_checksum
)
select distinct on (mapping.revision_id)
  mapping.institution_id,
  mapping.source_id,
  mapping.revision_id,
  mapping.workspace_key,
  mapping.document_key,
  mapping.content_checksum,
  mapping.pipeline_hash,
  'web-scrape-files',
  revision.normalized_storage_key,
  revision.media_type,
  revision.normalized_checksum
from public.lightrag_document_mappings mapping
join public.knowledge_sources source
  on source.id = mapping.source_id
 and source.institution_id = mapping.institution_id
join public.web_scrape_item_revisions revision
  on revision.promoted_revision_id = mapping.revision_id
 and revision.institution_id = mapping.institution_id
where mapping.state = 'serving'
  and source.kind = 'web'
  and revision.normalized_storage_key is not null
  and revision.normalized_checksum is not null
order by mapping.revision_id, mapping.id
on conflict (revision_id) do nothing;

-- Storage manifests, map selections, and option-free idempotency records.
create table public.web_scrape_result_artifacts (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  result_id uuid not null,
  format text not null check (
    format in ('markdown', 'html', 'raw_html', 'screenshot')
  ),
  storage_key text not null,
  media_type text not null,
  checksum text not null check (checksum ~ '^[a-f0-9]{64}$'),
  byte_size bigint not null check (byte_size >= 0),
  created_at timestamptz not null default now(),
  unique (result_id, format),
  foreign key (result_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete cascade
);

create table public.web_scrape_map_selections (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  parent_result_id uuid not null,
  target_canonical_url text not null,
  created_job_id uuid not null,
  created_at timestamptz not null default now(),
  unique (parent_result_id, target_canonical_url),
  foreign key (parent_result_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete cascade,
  foreign key (created_job_id, institution_id)
    references public.web_scrape_jobs(id, institution_id) on delete restrict
);

create table public.web_scrape_idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  actor_id uuid not null references public.profiles(id),
  operation text not null,
  idempotency_key uuid not null,
  request_checksum text check (
    request_checksum is null or request_checksum ~ '^[a-f0-9]{64}$'
  ),
  resource_id uuid,
  checksum_purged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, actor_id, operation, idempotency_key),
  check (
    (request_checksum is not null and checksum_purged_at is null)
    or (request_checksum is null and checksum_purged_at is not null)
  )
);

-- Private web-scrape-files Storage bucket, service-role access only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('web-scrape-files', 'web-scrape-files', false, 104857600, null)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Indexes: one-active-attempt, per-job attempt ordinal, collection ordering,
-- review scan, content checksum identity, attempt failure key, discovery key.
create unique index web_scrape_runs_job_attempt_key
  on public.web_scrape_runs(job_id, attempt)
  where job_id is not null;

create unique index web_scrape_runs_one_active_job_idx
  on public.web_scrape_runs(job_id)
  where job_id is not null
    and state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

create index web_scrape_jobs_collection_idx
  on public.web_scrape_jobs(institution_id, created_at desc, id desc);

create index web_scrape_results_review_idx
  on public.web_scrape_item_revisions(job_id, result_state, created_at, id)
  where job_id is not null;

create unique index web_scrape_results_content_checksum_key
  on public.web_scrape_item_revisions(job_id, canonical_url, normalized_checksum)
  where job_id is not null
    and result_kind = 'content'
    and normalized_checksum is not null;

create unique index web_scrape_results_attempt_failure_key
  on public.web_scrape_item_revisions(attempt_id, canonical_url)
  where attempt_id is not null
    and result_kind = 'content'
    and normalized_checksum is null;

create unique index web_scrape_results_discovery_url_key
  on public.web_scrape_item_revisions(job_id, canonical_url)
  where job_id is not null and result_kind = 'discovery';

-- Database-maintained counts and aggregate state; never trusts caller values.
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
  v_old_state public.web_scrape_job_state;
  v_new_state public.web_scrape_job_state;
  v_unreviewed bigint;
  v_non_discovery bigint;
  v_inflight bigint;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = p_job_id
  for update;
  if v_job.id is null then return; end if;
  v_old_state := v_job.state;

  select
    count(*) filter (where result_kind = 'discovery'),
    count(*) filter (where result_kind = 'content'),
    count(*) filter (where result_state = 'failed'),
    count(*) filter (where result_state = 'needs_review'),
    count(*) filter (where result_state = 'indexing'),
    count(*) filter (where result_state = 'indexed'),
    count(*) filter (where result_state = 'rejected'),
    count(*) filter (where result_kind = 'content'
                       and result_state not in ('indexed', 'rejected')),
    count(*) filter (where result_kind <> 'discovery'
                       or result_state <> 'discovered'),
    count(*) filter (where result_kind = 'content'
                       and result_state in ('discovered', 'processing', 'retrying'))
  into v_discovered, v_acquired, v_failed, v_needs_review,
       v_indexing, v_indexed, v_rejected, v_unreviewed, v_non_discovery,
       v_inflight
  from public.web_scrape_item_revisions
  where job_id = p_job_id;

  if v_needs_review > 0 then
    v_new_state := 'needs_review';
  elsif v_indexing > 0 then
    v_new_state := 'indexing';
  elsif v_job.operation = 'map' then
    -- Map reaches purging only once every result is a durable discovery,
    -- mirroring purge_web_scrape_job_options map eligibility.
    if v_non_discovery = 0 then
      v_new_state := 'purging';
    else
      v_new_state := 'queued';
    end if;
  elsif v_indexed > 0 and v_unreviewed = 0 then
    -- Every content result is terminal (indexed/rejected) with at least one
    -- indexed, mirroring purge_web_scrape_job_options content eligibility.
    v_new_state := 'purging';
  elsif v_failed > 0 and v_inflight = 0 then
    -- Nothing is still being acquired; any failed result makes the job
    -- retryable (failed) so request_web_scrape_retry can recover it.
    v_new_state := 'failed';
  elsif v_rejected > 0 and v_rejected = v_acquired and v_acquired > 0 then
    v_new_state := 'failed';
  else
    v_new_state := 'queued';
  end if;

  if v_old_state in ('cancelled', 'completed') then
    v_new_state := v_old_state;
  elsif v_new_state = 'queued' and v_old_state <> 'queued' then
    v_new_state := v_old_state;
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
      state_changed_at = case
        when v_new_state <> v_old_state then now()
        else state_changed_at
      end,
      updated_at = now()
  where id = p_job_id;
end;
$$;

revoke all on function private.recompute_web_scrape_job(uuid) from public, anon, authenticated;
grant execute on function private.recompute_web_scrape_job(uuid) to service_role;

-- Shared admin assertion for the job control plane.
create or replace function private.assert_web_scrape_job_admin(
  actor_id uuid,
  target_institution_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = actor_id
      and member.institution_id = target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then raise exception 'institution admin required'; end if;
end;
$$;

revoke all on function private.assert_web_scrape_job_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function private.assert_web_scrape_job_admin(uuid, uuid) to service_role;

-- Create a job with the single retained option copy plus attempt 1.
create or replace function public.create_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  payload jsonb,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation public.web_scrape_operation;
  v_source_url text;
  v_options jsonb;
  v_job_id uuid;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  if payload - 'operation' - 'sourceUrl' - 'options' <> '{}'::jsonb
     or jsonb_typeof(payload -> 'operation') <> 'string'
     or jsonb_typeof(payload -> 'sourceUrl') <> 'string'
     or jsonb_typeof(payload -> 'options') <> 'object'
  then raise exception 'WEB_SCRAPE_PAYLOAD_INVALID'; end if;
  v_operation := (payload ->> 'operation')::public.web_scrape_operation;
  if v_operation not in ('scrape', 'crawl', 'map') then
    raise exception 'WEB_SCRAPE_OPERATION_INVALID';
  end if;
  v_source_url := payload ->> 'sourceUrl';
  if char_length(v_source_url) not between 8 and 4096 then
    raise exception 'WEB_SCRAPE_URL_INVALID';
  end if;
  v_options := payload -> 'options';

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'create'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  insert into public.web_scrape_jobs (
    institution_id, created_by, operation, source_url, state,
    request_options, attempt_count
  ) values (
    v_institution, v_actor, v_operation, v_source_url, 'queued',
    v_options, 1
  ) returning id into v_job_id;

  insert into public.web_scrape_runs (
    institution_id, job_id, config_id, config_version, config_snapshot,
    operation, trigger, trigger_actor_id, state, attempt, max_attempts,
    automatic_retry_count, max_automatic_retries
  ) values (
    v_institution, v_job_id, null, 1, null,
    v_operation, 'manual', v_actor, 'queued', 1, 5, 0, 5
  );

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'create', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

-- Claim the next queued/retrying attempt, advancing the job to scraping.
create or replace function public.claim_web_scrape_attempt(
  worker_id text,
  lease_seconds integer
) returns setof public.web_scrape_runs
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.web_scrape_runs%rowtype;
  v_job public.web_scrape_jobs%rowtype;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
begin
  if v_lease not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  select run.* into claimed
  from public.web_scrape_runs run
  join public.web_scrape_jobs job
    on job.id = run.job_id and job.institution_id = run.institution_id
  join public.institutions institution on institution.id = run.institution_id
  where institution.status = 'active'
    and job.state in ('queued', 'retrying')
    and run.state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
    and (run.lease_expires_at is null or run.lease_expires_at < now())
    and run.job_id is not null
  order by run.available_at, run.created_at, run.id
  for update of run skip locked
  limit 1;
  if claimed.id is null then return; end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = claimed.job_id and institution_id = claimed.institution_id
  for update;
  if v_job.id is null or v_job.state not in ('queued', 'retrying') then
    return;
  end if;

  update public.web_scrape_runs
  set state = 'claiming',
      lease_owner = v_worker,
      lease_expires_at = now() + make_interval(secs => v_lease),
      heartbeat_at = now(),
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;

  update public.web_scrape_jobs
  set state = 'scraping',
      state_changed_at = case when state <> 'scraping' then now() else state_changed_at end,
      updated_at = now()
  where id = claimed.job_id;

  return next claimed;
end;
$$;

-- Renew the worker lease and report cancellation intent to the worker.
create or replace function public.renew_web_scrape_attempt_lease(
  attempt_id uuid,
  worker_id text,
  lease_seconds integer
) returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id uuid;
  v_institution_id uuid;
  v_cancel_requested_at timestamptz;
  v_attempt uuid := attempt_id;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
begin
  if v_lease not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  update public.web_scrape_runs
  set lease_expires_at = now() + make_interval(secs => v_lease),
      heartbeat_at = now(),
      updated_at = now()
  where id = v_attempt
    and lease_owner = v_worker
    and state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
    and lease_expires_at > now();
  if not found then return null; end if;

  select job_id, institution_id into v_job_id, v_institution_id
  from public.web_scrape_runs where id = v_attempt;
  select cancel_requested_at into v_cancel_requested_at
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution_id;
  return v_cancel_requested_at;
end;
$$;

-- Transition one result under the attempt lease using the result matrix.
create or replace function public.transition_web_scrape_result(
  result_id uuid,
  expected_state public.web_scrape_result_state,
  next_state public.web_scrape_result_state,
  worker_id text
) returns public.web_scrape_item_revisions
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.web_scrape_item_revisions%rowtype;
  v_result uuid := result_id;
  v_worker text := worker_id;
begin
  select revision.* into target
  from public.web_scrape_item_revisions revision
  join public.web_scrape_runs run
    on run.id = revision.attempt_id and run.institution_id = revision.institution_id
  where revision.id = v_result
    and run.lease_owner = v_worker
    and run.lease_expires_at > now()
    and run.state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
  for update of revision;
  if target.id is null then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  if target.result_state <> expected_state then
    raise exception 'WEB_SCRAPE_TRANSITION_INVALID';
  end if;
  if not (
    (expected_state = 'discovered' and next_state = 'processing')
    or (expected_state = 'processing' and next_state in ('needs_review', 'failed'))
    or (expected_state = 'needs_review' and next_state in ('indexing', 'rejected', 'failed'))
    or (expected_state = 'failed' and next_state = 'retrying')
    or (expected_state = 'retrying' and next_state in ('processing', 'failed'))
    or (expected_state = 'indexing' and next_state in ('indexed', 'failed'))
  ) then raise exception 'WEB_SCRAPE_TRANSITION_INVALID'; end if;

  update public.web_scrape_item_revisions
  set result_state = next_state, updated_at = now()
  where id = target.id and institution_id = target.institution_id;

  perform private.recompute_web_scrape_job(target.job_id);

  select * into target
  from public.web_scrape_item_revisions
  where id = v_result;
  return target;
end;
$$;

-- Apply a bounded approve/reject batch atomically.
create or replace function public.request_web_scrape_review(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  decisions jsonb,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_decision record;
  v_result public.web_scrape_item_revisions%rowtype;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  if jsonb_typeof(decisions) <> 'array'
     or jsonb_array_length(decisions) = 0
     or jsonb_array_length(decisions) > 100
  then raise exception 'WEB_SCRAPE_REVIEW_BATCH_INVALID'; end if;

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'review'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state <> 'needs_review' then raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID'; end if;

  for v_decision in
    select value ->> 'result_id' as result_id,
           value ->> 'next_state' as next_state
    from jsonb_array_elements(decisions)
  loop
    if v_decision.next_state not in ('indexing', 'rejected') then
      raise exception 'WEB_SCRAPE_REVIEW_DECISION_INVALID';
    end if;
    select revision.* into v_result
    from public.web_scrape_item_revisions revision
    where revision.id = (v_decision.result_id)::uuid
      and revision.institution_id = v_institution
      and revision.job_id = v_job_id
    for update;
    if v_result.id is null then raise exception 'WEB_SCRAPE_REVIEW_SELECTION_INVALID'; end if;
    if v_result.result_state <> 'needs_review' then
      raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
    end if;
    update public.web_scrape_item_revisions
    set result_state = v_decision.next_state::public.web_scrape_result_state,
        reviewed_by = v_actor,
        reviewed_at = now(),
        updated_at = now()
    where id = v_result.id and institution_id = v_institution;
  end loop;

  update public.web_scrape_jobs
  set reviewed_by = v_actor,
      reviewed_at = now(),
      updated_at = now()
  where id = v_job.id and institution_id = v_institution;

  perform private.recompute_web_scrape_job(v_job.id);

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'review', v_key, v_checksum, v_job.id
  );
  return v_job.id;
end;
$$;

-- Retry a failed/cancelled job on the next (job_id, attempt) row.
create or replace function public.request_web_scrape_retry(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_next_attempt integer;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'retry'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state not in ('failed', 'cancelled')
     or v_job.deleted_at is not null
     or v_job.request_options is null
  then
    raise exception 'WEB_SCRAPE_RETRY_STATE_INVALID';
  end if;

  update public.web_scrape_runs
  set state = 'cancelled',
      lease_owner = null,
      lease_expires_at = null,
      updated_at = now()
  where web_scrape_runs.job_id = v_job_id and web_scrape_runs.institution_id = v_institution
    and web_scrape_runs.state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

  select coalesce(max(web_scrape_runs.attempt), 0) + 1 into v_next_attempt
  from public.web_scrape_runs
  where web_scrape_runs.job_id = v_job_id and web_scrape_runs.institution_id = v_institution;

  insert into public.web_scrape_runs (
    institution_id, job_id, config_id, config_version, config_snapshot,
    operation, trigger, trigger_actor_id, state, attempt, max_attempts,
    automatic_retry_count, max_automatic_retries
  ) values (
    v_institution, v_job_id, null, 1, null,
    v_job.operation, 'manual', v_actor, 'queued', v_next_attempt, 5, 0, 5
  );

  update public.web_scrape_jobs
  set state = 'retrying',
      attempt_count = v_next_attempt,
      terminal_at = null,
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'retry', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

-- Cancel a queued/scraping/retrying job.
create or replace function public.request_web_scrape_cancel(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'cancel'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state not in ('queued', 'scraping', 'retrying') then
    raise exception 'WEB_SCRAPE_CANCEL_STATE_INVALID';
  end if;

  update public.web_scrape_jobs
  set state = 'cancelled',
      cancel_requested_at = now(),
      terminal_at = now(),
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  update public.web_scrape_runs
  set state = 'cancelling', updated_at = now()
  where web_scrape_runs.job_id = v_job_id and web_scrape_runs.institution_id = v_institution
    and web_scrape_runs.state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing');

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'cancel', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

-- Fail a reviewable job, marking every unreviewed result failed/retryable.
create or replace function public.fail_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'fail'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state <> 'needs_review' then raise exception 'WEB_SCRAPE_FAIL_STATE_INVALID'; end if;

  update public.web_scrape_item_revisions
  set result_state = 'failed',
      failure_code = 'ADMIN_FAILED_REVIEW',
      retryable = true,
      updated_at = now()
  where web_scrape_item_revisions.job_id = v_job_id
    and web_scrape_item_revisions.institution_id = v_institution
    and web_scrape_item_revisions.result_state = 'needs_review';

  update public.web_scrape_jobs
  set state = 'failed',
      last_error_code = 'ADMIN_FAILED_REVIEW',
      terminal_at = now(),
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  perform private.recompute_web_scrape_job(v_job_id);

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'fail', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

-- Soft-delete a failed/cancelled job: clear options, scrub the creation
-- checksum, delete non-promoted artifacts/results, keep Knowledge links.
create or replace function public.delete_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  job_id uuid,
  idempotency_key uuid,
  request_checksum text
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_existing uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_job_id uuid := job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'delete'
    and idk.idempotency_key = v_key
  for update;
  if v_existing is not null then
    if v_existing_purged_at is not null or v_existing_checksum = v_checksum then
      return v_existing;
    end if;
    raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id and institution_id = v_institution
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state not in ('failed', 'cancelled') then
    raise exception 'WEB_SCRAPE_DELETE_STATE_INVALID';
  end if;

  -- Remove non-promoted artifacts and their results; indexed results keep
  -- their normalized bytes and Knowledge links for later Publish/Unpublish.
  delete from public.web_scrape_result_artifacts artifact
  where artifact.institution_id = v_institution
    and artifact.result_id in (
      select revision.id
      from public.web_scrape_item_revisions revision
      where revision.job_id = v_job_id
        and revision.institution_id = v_institution
        and revision.result_state <> 'indexed'
    );
  delete from public.web_scrape_item_revisions
  where web_scrape_item_revisions.job_id = v_job_id
    and web_scrape_item_revisions.institution_id = v_institution
    and web_scrape_item_revisions.result_state <> 'indexed';

  update public.web_scrape_jobs
  set state = v_job.state,
      request_options = null,
      options_purged_at = now(),
      terminal_at = now(),
      deleted_at = now(),
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_institution;

  -- Scrub the option-derived creation checksum, preserving the tombstone.
  -- The creation row records the creating admin, not the deleting admin, so
  -- scope by resource (institution + job) and never by actor.
  update public.web_scrape_idempotency_keys
  set request_checksum = null,
      checksum_purged_at = now()
  where institution_id = v_institution
    and web_scrape_idempotency_keys.operation = 'create'
    and web_scrape_idempotency_keys.resource_id = v_job_id
    and web_scrape_idempotency_keys.checksum_purged_at is null;

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'delete', v_key, v_checksum, v_job_id
  );
  return v_job_id;
end;
$$;

-- Claim one indexing result with its normalized markdown artifact reference.
create or replace function public.claim_web_scrape_index_result(
  worker_id text,
  lease_seconds integer
) returns table (
  result_id uuid,
  job_id uuid,
  institution_id uuid,
  canonical_url text,
  normalized_checksum text,
  artifact_bucket text,
  artifact_storage_key text,
  artifact_media_type text,
  lease_owner text,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.web_scrape_item_revisions%rowtype;
  v_artifact public.web_scrape_result_artifacts%rowtype;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
begin
  if v_lease not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  select revision.* into claimed
  from public.web_scrape_item_revisions revision
  join public.web_scrape_jobs job
    on job.id = revision.job_id and job.institution_id = revision.institution_id
  join public.web_scrape_result_artifacts artifact
    on artifact.result_id = revision.id
   and artifact.institution_id = revision.institution_id
   and artifact.format = 'markdown'
  where revision.result_state = 'indexing'
    and job.state in ('indexing')
  order by revision.created_at, revision.id
  for update of revision skip locked
  limit 1;
  if claimed.id is null then return; end if;

  select artifact.* into v_artifact
  from public.web_scrape_result_artifacts artifact
  where artifact.result_id = claimed.id and artifact.format = 'markdown'
  order by artifact.created_at, artifact.id limit 1;

  update public.web_scrape_item_revisions
  set index_lease_owner = v_worker,
      index_lease_expires_at = now() + make_interval(secs => v_lease),
      updated_at = now()
  where web_scrape_item_revisions.id = claimed.id
    and web_scrape_item_revisions.institution_id = claimed.institution_id;

  return query
  select claimed.id,
         claimed.job_id,
         claimed.institution_id,
         claimed.canonical_url,
         claimed.normalized_checksum,
         'web-scrape-files',
         v_artifact.storage_key,
         v_artifact.media_type,
         v_worker,
         now() + make_interval(secs => v_lease);
end;
$$;

-- Link an isolated LightRAG document into the Knowledge boundary.
create or replace function public.complete_web_scrape_result_index(
  result_id uuid,
  worker_id text,
  p_workspace_key text,
  p_document_key text,
  p_content_checksum text,
  p_pipeline_hash text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.web_scrape_item_revisions%rowtype;
  v_job public.web_scrape_jobs%rowtype;
  v_artifact public.web_scrape_result_artifacts%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_promoted_revision_id uuid;
  v_revision_number integer;
  v_result_id uuid := result_id;
  v_worker text := worker_id;
  v_workspace_key text := p_workspace_key;
  v_document_key text := p_document_key;
  v_content_checksum text := p_content_checksum;
  v_pipeline_hash text := p_pipeline_hash;
begin
  select revision.* into v_result
  from public.web_scrape_item_revisions revision
  where revision.id = v_result_id
    and revision.index_lease_owner = v_worker
    and revision.index_lease_expires_at > now()
  for update of revision;
  if v_result.id is null then raise exception 'WEB_SCRAPE_INDEX_LEASE_INVALID'; end if;
  if v_result.result_state <> 'indexing' then
    raise exception 'WEB_SCRAPE_INDEX_STATE_INVALID';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_result.job_id and institution_id = v_result.institution_id
  for update;

  select artifact.* into v_artifact
  from public.web_scrape_result_artifacts artifact
  where artifact.result_id = v_result.id and artifact.format = 'markdown'
  order by artifact.created_at, artifact.id limit 1;
  if v_artifact.id is null then raise exception 'WEB_SCRAPE_INDEX_ARTIFACT_MISSING'; end if;

  select * into v_source
  from public.knowledge_sources
  where institution_id = v_result.institution_id
    and kind = 'web'
    and source_url = v_result.canonical_url
  for update;
  if v_source.id is null then
    insert into public.knowledge_sources (
      institution_id, kind, title, source_url, status, created_by
    ) values (
      v_result.institution_id, 'web', v_result.canonical_url,
      v_result.canonical_url, 'ready', v_job.created_by
    )
    returning * into v_source;
  end if;

  select coalesce(max(revision_number), 0) + 1 into v_revision_number
  from public.knowledge_source_revisions
  where source_id = v_source.id and institution_id = v_source.institution_id;

  insert into public.knowledge_source_revisions (
    institution_id, source_id, revision_number, status, content_checksum
  ) values (
    v_source.institution_id, v_source.id, v_revision_number, 'ready',
    v_content_checksum
  ) returning id into v_promoted_revision_id;

  update public.knowledge_sources
  set indexed_revision_id = v_promoted_revision_id, updated_at = now()
  where id = v_source.id and institution_id = v_source.institution_id;

  insert into public.knowledge_indexed_documents (
    institution_id, source_id, revision_id, workspace_key, document_key,
    content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
    artifact_media_type, artifact_checksum
  ) values (
    v_source.institution_id, v_source.id, v_promoted_revision_id,
    v_workspace_key, v_document_key, v_content_checksum, v_pipeline_hash,
    'web-scrape-files', v_artifact.storage_key, v_artifact.media_type,
    v_artifact.checksum
  ) on conflict (workspace_key, document_key) do nothing;

  update public.web_scrape_item_revisions
  set result_state = 'indexed',
      knowledge_source_id = v_source.id,
      promoted_revision_id = v_promoted_revision_id,
      index_lease_owner = null,
      index_lease_expires_at = null,
      updated_at = now()
  where id = v_result.id and institution_id = v_result.institution_id;

  perform private.recompute_web_scrape_job(v_job.id);
end;
$$;

-- Claim one purging job for option purge.
create or replace function public.claim_web_scrape_options_purge(
  worker_id text,
  lease_seconds integer
) returns setof public.web_scrape_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed public.web_scrape_jobs%rowtype;
  v_worker text := worker_id;
  v_lease integer := lease_seconds;
begin
  if v_lease not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  select job.* into claimed
  from public.web_scrape_jobs job
  join public.institutions institution on institution.id = job.institution_id
  where institution.status = 'active'
    and job.state = 'purging'
    and (job.lease_expires_at is null or job.lease_expires_at < now())
  order by job.state_changed_at, job.id
  for update of job skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.web_scrape_jobs
  set lease_owner = v_worker,
      lease_expires_at = now() + make_interval(secs => v_lease),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

-- Verify purge eligibility, clear options/snapshots, and complete the job.
create or replace function public.purge_web_scrape_job_options(
  job_id uuid,
  worker_id text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovery_failed bigint;
  v_indexed_count bigint;
  v_unreviewed_count bigint;
  v_job_id uuid := job_id;
  v_worker text := worker_id;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = v_job_id
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if v_job.state <> 'purging' then raise exception 'WEB_SCRAPE_PURGE_STATE_INVALID'; end if;
  if v_job.lease_owner is not null and v_job.lease_owner <> v_worker then
    raise exception 'WEB_SCRAPE_PURGE_LEASE_INVALID';
  end if;

  if v_job.operation = 'map' then
    select count(*) into v_discovery_failed
    from public.web_scrape_item_revisions
    where web_scrape_item_revisions.job_id = v_job_id
      and web_scrape_item_revisions.institution_id = v_job.institution_id
      and (web_scrape_item_revisions.result_kind <> 'discovery'
           or web_scrape_item_revisions.result_state <> 'discovered');
    if v_discovery_failed > 0 then
      raise exception 'WEB_SCRAPE_PURGE_NOT_ELIGIBLE';
    end if;
  else
    select count(*) into v_indexed_count
    from public.web_scrape_item_revisions
    where web_scrape_item_revisions.job_id = v_job_id
      and web_scrape_item_revisions.institution_id = v_job.institution_id
      and web_scrape_item_revisions.result_kind = 'content'
      and web_scrape_item_revisions.result_state = 'indexed';
    select count(*) into v_unreviewed_count
    from public.web_scrape_item_revisions
    where web_scrape_item_revisions.job_id = v_job_id
      and web_scrape_item_revisions.institution_id = v_job.institution_id
      and web_scrape_item_revisions.result_kind = 'content'
      and web_scrape_item_revisions.result_state not in ('indexed', 'rejected');
    if v_indexed_count = 0 or v_unreviewed_count > 0 then
      raise exception 'WEB_SCRAPE_PURGE_NOT_ELIGIBLE';
    end if;
  end if;

  -- Clear every linked legacy config snapshot now that options are the sole copy.
  update public.web_scrape_runs
  set config_snapshot = null, updated_at = now()
  where web_scrape_runs.job_id = v_job_id and web_scrape_runs.institution_id = v_job.institution_id;

  update public.web_scrape_jobs
  set request_options = null,
      options_purged_at = now(),
      terminal_at = now(),
      state = 'completed',
      lease_owner = null,
      lease_expires_at = null,
      state_changed_at = now(),
      updated_at = now()
  where id = v_job_id and institution_id = v_job.institution_id;

  -- Scrub the option-derived creation checksum, preserving the tombstone.
  update public.web_scrape_idempotency_keys
  set request_checksum = null,
      checksum_purged_at = now()
  where institution_id = v_job.institution_id
    and operation = 'create'
    and resource_id = v_job_id
    and checksum_purged_at is null;
end;
$$;

-- Create default Scrape jobs from a parent Map's discovery results atomically.
-- One job per unique canonical URL with the DEFAULT_SCRAPE_OPTIONS convention
-- used by create_web_scrape_job (never the parent Map's search/options), plus
-- its attempt row, its web_scrape_map_selections row, and the map_selection
-- idempotency row. Replaying the same idempotency key or selecting the same
-- target again returns the EXISTING job ids without duplicates; any failure
-- rolls back every insert made by this call.
create or replace function public.create_web_scrape_jobs_from_map_selections(
  actor_id uuid,
  target_institution_id uuid,
  parent_job_id uuid,
  targets text[],
  idempotency_key uuid,
  request_checksum text
) returns table (job_id uuid, source_url text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := actor_id;
  v_institution uuid := target_institution_id;
  v_parent uuid := parent_job_id;
  v_key uuid := idempotency_key;
  v_checksum text := request_checksum;
  v_target text;
  v_existing_resource uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_parent_result_id uuid;
  v_existing_job_id uuid;
  v_job_id uuid;
  v_selected_job_id uuid;
begin
  perform private.assert_web_scrape_job_admin(v_actor, v_institution);
  if targets is null
     or cardinality(targets) = 0
     or cardinality(targets) > 100
  then raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID'; end if;

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing_resource, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.institution_id = v_institution
    and idk.actor_id = v_actor
    and idk.operation = 'map_selection'
    and idk.idempotency_key = v_key
  for update;

  if v_existing_resource is not null then
    if v_existing_purged_at is null and v_existing_checksum <> v_checksum then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    for v_target in select unnest(targets) loop
      select ms.created_job_id into v_existing_job_id
      from public.web_scrape_map_selections ms
      join public.web_scrape_item_revisions revision
        on revision.id = ms.parent_result_id
       and revision.institution_id = ms.institution_id
      where ms.institution_id = v_institution
        and ms.target_canonical_url = v_target
        and revision.job_id = v_parent
        and revision.result_kind = 'discovery'
      order by ms.id
      limit 1;
      if found then
        return query select v_existing_job_id, v_target;
      end if;
    end loop;
    return;
  end if;

  for v_target in select unnest(targets) loop
    if char_length(v_target) not between 8 and 4096 then
      raise exception 'WEB_SCRAPE_URL_INVALID';
    end if;

    select revision.id into v_parent_result_id
    from public.web_scrape_item_revisions revision
    where revision.institution_id = v_institution
      and revision.job_id = v_parent
      and revision.result_kind = 'discovery'
      and revision.canonical_url = v_target;
    if v_parent_result_id is null then
      raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID';
    end if;

    select ms.created_job_id into v_existing_job_id
    from public.web_scrape_map_selections ms
    where ms.institution_id = v_institution
      and ms.parent_result_id = v_parent_result_id
      and ms.target_canonical_url = v_target;
    if found then
      return query select v_existing_job_id, v_target;
      continue;
    end if;

    insert into public.web_scrape_jobs (
      institution_id, created_by, operation, source_url, state,
      request_options, attempt_count
    ) values (
      v_institution, v_actor, 'scrape', v_target, 'queued',
      '{"additionalFormats":[],"onlyMainContent":true,"includeSelectors":[],"excludeSelectors":[],"waitMs":0,"timeoutMs":30000,"mobile":false,"blockAds":true,"parsePdf":true,"attributes":[]}'::jsonb,
      1
    ) returning id into v_job_id;

    insert into public.web_scrape_runs (
      institution_id, job_id, config_id, config_version, config_snapshot,
      operation, trigger, trigger_actor_id, state, attempt, max_attempts,
      automatic_retry_count, max_automatic_retries
    ) values (
      v_institution, v_job_id, null, 1, null,
      'scrape', 'map_selection', v_actor, 'queued', 1, 5, 0, 5
    );

    insert into public.web_scrape_map_selections (
      institution_id, parent_result_id, target_canonical_url, created_job_id
    ) values (
      v_institution, v_parent_result_id, v_target, v_job_id
    )
    on conflict (parent_result_id, target_canonical_url) do nothing
    returning created_job_id into v_selected_job_id;

    if v_selected_job_id is null then
      select ms.created_job_id into v_selected_job_id
      from public.web_scrape_map_selections ms
      where ms.institution_id = v_institution
        and ms.parent_result_id = v_parent_result_id
        and ms.target_canonical_url = v_target;
      delete from public.web_scrape_jobs
      where id = v_job_id and institution_id = v_institution;
      v_job_id := v_selected_job_id;
    end if;

    return query select v_job_id, v_target;
  end loop;

  insert into public.web_scrape_idempotency_keys (
    institution_id, actor_id, operation, idempotency_key, request_checksum, resource_id
  ) values (
    v_institution, v_actor, 'map_selection', v_key, v_checksum, v_parent
  );
  return;
end;
$$;

-- Revoke service-role-only RPC execution from every browser role.
revoke all on function public.create_web_scrape_job(uuid, uuid, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_attempt(text, integer) from public, anon, authenticated;
revoke all on function public.renew_web_scrape_attempt_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.transition_web_scrape_result(uuid, public.web_scrape_result_state, public.web_scrape_result_state, text) from public, anon, authenticated;
revoke all on function public.request_web_scrape_review(uuid, uuid, uuid, jsonb, uuid, text) from public, anon, authenticated;
revoke all on function public.request_web_scrape_retry(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.request_web_scrape_cancel(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.fail_web_scrape_job(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.delete_web_scrape_job(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_index_result(text, integer) from public, anon, authenticated;
revoke all on function public.complete_web_scrape_result_index(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_options_purge(text, integer) from public, anon, authenticated;
revoke all on function public.purge_web_scrape_job_options(uuid, text) from public, anon, authenticated;
revoke all on function public.create_web_scrape_jobs_from_map_selections(uuid, uuid, uuid, text[], uuid, text) from public, anon, authenticated;

grant execute on function public.create_web_scrape_job(uuid, uuid, jsonb, uuid, text) to service_role;
grant execute on function public.claim_web_scrape_attempt(text, integer) to service_role;
grant execute on function public.renew_web_scrape_attempt_lease(uuid, text, integer) to service_role;
grant execute on function public.transition_web_scrape_result(uuid, public.web_scrape_result_state, public.web_scrape_result_state, text) to service_role;
grant execute on function public.request_web_scrape_review(uuid, uuid, uuid, jsonb, uuid, text) to service_role;
grant execute on function public.request_web_scrape_retry(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.request_web_scrape_cancel(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.fail_web_scrape_job(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.delete_web_scrape_job(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.claim_web_scrape_index_result(text, integer) to service_role;
grant execute on function public.complete_web_scrape_result_index(uuid, text, text, text, text, text) to service_role;
grant execute on function public.claim_web_scrape_options_purge(text, integer) to service_role;
grant execute on function public.purge_web_scrape_job_options(uuid, text) to service_role;
grant execute on function public.create_web_scrape_jobs_from_map_selections(uuid, uuid, uuid, text[], uuid, text) to service_role;

-- Enable RLS on every new table and grant authenticated only an explicit safe
-- column list under the institution-member policy. Sensitive columns such as
-- request_options, config_snapshot, leases, storage keys, and candidate keys
-- stay out of the authenticated surface; service_role keeps full access.
alter table public.web_scrape_jobs enable row level security;
alter table public.web_scrape_result_artifacts enable row level security;
alter table public.web_scrape_map_selections enable row level security;
alter table public.web_scrape_idempotency_keys enable row level security;
alter table public.knowledge_indexed_documents enable row level security;

revoke all on public.web_scrape_jobs from anon, authenticated;
grant select (
  id, institution_id, created_by, operation, source_url, state, attempt_count,
  counts, last_error_code, last_error_summary, state_changed_at, reviewed_by,
  reviewed_at, cancel_requested_at, options_purged_at, terminal_at, deleted_at,
  created_at, updated_at
) on public.web_scrape_jobs to authenticated;
grant select, insert, update, delete on public.web_scrape_jobs to service_role;
revoke select (request_options) on public.web_scrape_jobs from anon, authenticated;
revoke select (lease_owner) on public.web_scrape_jobs from anon, authenticated;
revoke select (lease_expires_at) on public.web_scrape_jobs from anon, authenticated;
create policy web_scrape_jobs_tenant_select on public.web_scrape_jobs
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

-- Attempts keep the legacy tenant select policy; the safe column list adds job
-- ownership and retry counters while excluding the retained option snapshot.
revoke all on public.web_scrape_runs from anon, authenticated;
grant select (
  id, institution_id, job_id, config_id, config_version, input_urls, operation,
  trigger, trigger_actor_id, parent_run_id, state, cancel_requested_at,
  available_at, attempt, max_attempts, automatic_retry_count,
  max_automatic_retries, counts, failure_code, failure_summary, started_at,
  completed_at, created_at, updated_at
) on public.web_scrape_runs to authenticated;
grant select, insert, update, delete on public.web_scrape_runs to service_role;
revoke select (config_snapshot) on public.web_scrape_runs from anon, authenticated;
revoke select (firecrawl_job_id) on public.web_scrape_runs from anon, authenticated;
revoke select (lease_owner) on public.web_scrape_runs from anon, authenticated;
revoke select (lease_expires_at) on public.web_scrape_runs from anon, authenticated;
revoke select (heartbeat_at) on public.web_scrape_runs from anon, authenticated;
create policy web_scrape_runs_job_tenant_select on public.web_scrape_runs
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

-- Results expose safe metadata only; storage keys, candidate keys, raw
-- metadata, and index leases stay service-role-only.
revoke all on public.web_scrape_item_revisions from anon, authenticated;
grant select (
  id, institution_id, job_id, attempt_id, item_id, run_id, canonical_url,
  final_url, media_type, byte_size, normalized_checksum, title, description,
  links, images, attributes, metadata, markdown_excerpt, available_artifacts,
  result_kind, result_state, knowledge_source_id, retryable, failure_code,
  failed_phase, reviewed_by, reviewed_at, expires_at, created_at, updated_at
) on public.web_scrape_item_revisions to authenticated;
grant select, insert, update, delete on public.web_scrape_item_revisions to service_role;
revoke select (raw_checksum) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (original_storage_key) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (normalized_storage_key) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (derivative_storage_key) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (candidate_workspace_key) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (candidate_document_key) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (pipeline_hash) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (firecrawl_metadata) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (state) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (promoted_revision_id) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (index_lease_owner) on public.web_scrape_item_revisions from anon, authenticated;
revoke select (index_lease_expires_at) on public.web_scrape_item_revisions from anon, authenticated;
create policy web_scrape_item_revisions_job_tenant_select on public.web_scrape_item_revisions
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

-- Map selections expose only the safe discovery projection.
revoke all on public.web_scrape_map_selections from anon, authenticated;
grant select (
  id, institution_id, parent_result_id, target_canonical_url, created_job_id,
  created_at
) on public.web_scrape_map_selections to authenticated;
grant select, insert, update, delete on public.web_scrape_map_selections to service_role;
create policy web_scrape_map_selections_tenant_select on public.web_scrape_map_selections
  for select to authenticated using ((select private.is_active_institution_member(institution_id)));

-- Artifact manifests, idempotency records, and Knowledge-boundary keys stay
-- service-role-only; authenticated has no object-level policy.
revoke all on public.web_scrape_result_artifacts from anon, authenticated;
grant select, insert, update, delete on public.web_scrape_result_artifacts to service_role;
revoke all on public.web_scrape_idempotency_keys from anon, authenticated;
grant select, insert, update, delete on public.web_scrape_idempotency_keys to service_role;
revoke all on public.knowledge_indexed_documents from anon, authenticated;
grant select, insert, update, delete on public.knowledge_indexed_documents to service_role;
