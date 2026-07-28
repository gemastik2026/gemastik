-- Keep original-file readiness independent from artifact processing and
-- persist conversation-scoped attachment review snapshots.

update public.agent_attachments
set state = 'ready', updated_at = statement_timestamp()
where state = 'attached_to_form';

delete from public.agent_attachment_artifacts as older
using public.agent_attachment_artifacts as newer
where older.attachment_id = newer.attachment_id
  and (
    older.created_at < newer.created_at
    or (
      older.created_at = newer.created_at
      and older.id < newer.id
    )
  );

alter table public.agent_attachment_artifacts
  alter column parser_version drop not null,
  alter column encrypted_artifact_ref drop not null,
  alter column artifact_iv drop not null,
  alter column artifact_authentication_tag drop not null,
  alter column retrieval_namespace drop not null,
  add column parse_job_key text,
  add column safe_failure_code text,
  add constraint agent_attachment_artifacts_processing_state_check
    check (processing_state in ('pending', 'processing', 'ready', 'failed')),
  add constraint agent_attachment_artifacts_safe_failure_code_check
    check (
      safe_failure_code is null
      or char_length(safe_failure_code) between 1 and 100
    ),
  add constraint agent_attachment_artifacts_ready_payload_check
    check (
      processing_state <> 'ready'
      or (
        parser_version is not null
        and encrypted_artifact_ref is not null
        and artifact_iv is not null
        and artifact_authentication_tag is not null
      )
    );

create unique index agent_attachment_artifacts_attachment_id_key
  on public.agent_attachment_artifacts(attachment_id);

alter table public.agent_attachment_links
  add column conversation_id uuid,
  add column locked_at timestamptz,
  add column locked_checksum text,
  add column invalidated_at timestamptz;

update public.agent_attachment_links as links
set conversation_id = attachments.conversation_id
from public.agent_attachments as attachments
where attachments.id = links.attachment_id;

update public.agent_attachment_links
set review_version = 0
where review_version is null;

delete from public.agent_attachment_links as duplicate
using public.agent_attachment_links as keeper
where duplicate.attachment_id = keeper.attachment_id
  and duplicate.operation = keeper.operation
  and duplicate.review_version = keeper.review_version
  and duplicate.id > keeper.id;

alter table public.agent_attachment_links
  alter column conversation_id set not null,
  alter column review_version set default 0,
  alter column review_version set not null,
  add constraint agent_attachment_links_conversation_id_fkey
    foreign key (conversation_id)
    references public.agent_conversations(id)
    on delete cascade,
  add constraint agent_attachment_links_locked_checksum_check
    check (
      locked_checksum is null
      or locked_checksum ~ '^[a-f0-9]{64}$'
    );

create unique index agent_attachment_links_review_assignment_key
  on public.agent_attachment_links(
    conversation_id,
    operation,
    review_version,
    attachment_id
  );

create index agent_attachment_links_review_lookup_idx
  on public.agent_attachment_links(
    conversation_id,
    operation,
    review_version
  );

create or replace function public.replace_attachment_review(
  p_conversation_id uuid,
  p_operation text,
  p_expected_review_version integer,
  p_assignments jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_version integer;
  new_version integer;
  assignment_count integer;
  inserted_count integer;
begin
  if p_operation is null or char_length(p_operation) not between 1 and 200 then
    raise exception 'invalid attachment operation';
  end if;
  if p_expected_review_version < 0
     or jsonb_typeof(p_assignments) <> 'array'
     or jsonb_array_length(p_assignments) = 0
     or jsonb_array_length(p_assignments) > 10 then
    raise exception 'invalid attachment assignments';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_conversation_id::text || ':' || p_operation, 0)
  );

  select coalesce(max(links.review_version), 0)
  into current_version
  from public.agent_attachment_links as links
  where links.conversation_id = p_conversation_id
    and links.operation = p_operation;

  if current_version <> p_expected_review_version then
    raise exception 'VERSION_CONFLICT';
  end if;

  select count(*), count(distinct item->>'attachmentId')
  into assignment_count, inserted_count
  from jsonb_array_elements(p_assignments) as item;

  if assignment_count <> inserted_count then
    raise exception 'DUPLICATE_ATTACHMENT_ASSIGNMENT';
  end if;

  new_version := current_version + 1;

  insert into public.agent_attachment_links (
    conversation_id,
    attachment_id,
    operation,
    field_key,
    review_version
  )
  select
    p_conversation_id,
    attachments.id,
    p_operation,
    item->>'fieldKey',
    new_version
  from jsonb_array_elements(p_assignments) as item
  join public.agent_attachments as attachments
    on attachments.id = (item->>'attachmentId')::uuid
   and attachments.conversation_id = p_conversation_id
   and attachments.state = 'ready'
  where char_length(item->>'fieldKey') between 1 and 200;

  get diagnostics inserted_count = row_count;
  if inserted_count <> assignment_count then
    raise exception 'ATTACHMENT_SCOPE_OR_READINESS_VIOLATION';
  end if;

  return new_version;
end;
$$;

create or replace function public.lock_attachment_review(
  p_conversation_id uuid,
  p_operation text,
  p_review_version integer
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  locked_count integer;
begin
  perform pg_advisory_xact_lock(
    hashtextextended(p_conversation_id::text || ':' || p_operation, 0)
  );

  select count(*)
  into locked_count
  from public.agent_attachment_links as links
  join public.agent_attachments as attachments
    on attachments.id = links.attachment_id
  where links.conversation_id = p_conversation_id
    and links.operation = p_operation
    and links.review_version = p_review_version
    and links.invalidated_at is null
    and attachments.conversation_id = p_conversation_id;

  if locked_count = 0 then
    raise exception 'ATTACHMENT_REVIEW_NOT_FOUND';
  end if;

  if exists (
    select 1
    from public.agent_attachment_links as links
    join public.agent_attachments as attachments
      on attachments.id = links.attachment_id
    where links.conversation_id = p_conversation_id
      and links.operation = p_operation
      and links.review_version = p_review_version
      and links.invalidated_at is null
      and (
        attachments.state <> 'ready'
        or attachments.checksum !~ '^[a-f0-9]{64}$'
        or (
          links.locked_checksum is not null
          and links.locked_checksum is distinct from attachments.checksum
        )
      )
  ) then
    raise exception 'ATTACHMENT_REVIEW_CHANGED';
  end if;

  update public.agent_attachment_links as links
  set
    locked_at = coalesce(links.locked_at, statement_timestamp()),
    locked_checksum = attachments.checksum
  from public.agent_attachments as attachments
  where links.attachment_id = attachments.id
    and links.conversation_id = p_conversation_id
    and links.operation = p_operation
    and links.review_version = p_review_version
    and links.invalidated_at is null
    and attachments.conversation_id = p_conversation_id
    and attachments.state = 'ready'
    and attachments.checksum ~ '^[a-f0-9]{64}$';

  if exists (
    select 1
    from public.agent_attachment_links as links
    join public.agent_attachments as attachments
      on attachments.id = links.attachment_id
    where links.conversation_id = p_conversation_id
      and links.operation = p_operation
      and links.review_version = p_review_version
      and links.invalidated_at is null
      and (
        links.locked_at is null
        or links.locked_checksum is distinct from attachments.checksum
      )
  ) then
    raise exception 'ATTACHMENT_REVIEW_CHANGED';
  end if;

  return true;
end;
$$;

revoke execute on function public.replace_attachment_review(uuid, text, integer, jsonb)
  from public, anon, authenticated;
revoke execute on function public.lock_attachment_review(uuid, text, integer)
  from public, anon, authenticated;

grant execute on function public.replace_attachment_review(uuid, text, integer, jsonb)
  to service_role;
grant execute on function public.lock_attachment_review(uuid, text, integer)
  to service_role;

create or replace function public.complete_attachment_job(
  job_id uuid,
  worker_id text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  completed_attachment_id uuid;
begin
  update public.agent_attachment_jobs as jobs
  set
    status = 'completed',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = null
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
  returning jobs.attachment_id into completed_attachment_id;

  if completed_attachment_id is null then
    return false;
  end if;

  update public.agent_attachment_artifacts as artifacts
  set
    processing_state = 'ready',
    safe_failure_code = null
  where artifacts.attachment_id = completed_attachment_id
    and artifacts.parser_version is not null
    and artifacts.encrypted_artifact_ref is not null
    and artifacts.artifact_iv is not null
    and artifacts.artifact_authentication_tag is not null;

  return true;
end;
$$;

create or replace function public.fail_attachment_job(
  job_id uuid,
  worker_id text,
  failure_code text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  failed_attachment_id uuid;
begin
  if failure_code is null or char_length(failure_code) not between 1 and 100 then
    return false;
  end if;

  update public.agent_attachment_jobs as jobs
  set
    status = 'failed',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = failure_code
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
  returning jobs.attachment_id into failed_attachment_id;

  if failed_attachment_id is null then
    return false;
  end if;

  update public.agent_attachment_artifacts as artifacts
  set
    processing_state = 'failed',
    safe_failure_code = failure_code
  where artifacts.attachment_id = failed_attachment_id;

  return true;
end;
$$;
