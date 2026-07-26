-- Attachment upload buckets used by AttachmentService. Both remain private;
-- access is mediated by short-lived signed URLs or the service role.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('attachments-staging', 'attachments-staging', false, 20971520, null),
  ('attachments', 'attachments', false, 20971520, null)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.claim_attachment_job(
  worker_id text,
  lease_seconds integer default 90
)
returns setof public.agent_attachment_jobs
language plpgsql
security invoker
set search_path = ''
as $$
declare
  claimed public.agent_attachment_jobs;
begin
  if worker_id is null or char_length(worker_id) not between 1 and 200 then
    raise exception 'invalid attachment worker id';
  end if;
  if lease_seconds not between 30 and 300 then
    raise exception 'invalid attachment lease duration';
  end if;

  select jobs.*
  into claimed
  from public.agent_attachment_jobs as jobs
  where (
    jobs.status = 'pending'
    or (
      jobs.status = 'processing'
      and jobs.lease_expires_at < statement_timestamp()
    )
  )
  and jobs.attempt < 5
  order by jobs.created_at, jobs.id
  for update skip locked
  limit 1;

  if not found then
    return;
  end if;

  update public.agent_attachment_jobs as jobs
  set
    status = 'processing',
    attempt = jobs.attempt + 1,
    lease_owner = worker_id,
    lease_expires_at = statement_timestamp() + make_interval(secs => lease_seconds),
    safe_failure_code = null
  where jobs.id = claimed.id
  returning jobs.* into claimed;

  return next claimed;
end;
$$;

create or replace function public.renew_attachment_job_lease(
  job_id uuid,
  worker_id text,
  lease_seconds integer default 90
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if worker_id is null or char_length(worker_id) not between 1 and 200 then
    return false;
  end if;
  if lease_seconds not between 30 and 300 then
    return false;
  end if;

  update public.agent_attachment_jobs as jobs
  set lease_expires_at =
    statement_timestamp() + make_interval(secs => lease_seconds)
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
    and jobs.lease_expires_at >= statement_timestamp();

  return found;
end;
$$;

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

  update public.agent_attachments as attachments
  set
    state = 'ready',
    safe_failure_code = null,
    updated_at = statement_timestamp()
  where attachments.id = completed_attachment_id;

  return found;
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

  update public.agent_attachments as attachments
  set
    state = 'failed',
    safe_failure_code = failure_code,
    updated_at = statement_timestamp()
  where attachments.id = failed_attachment_id;

  return found;
end;
$$;

revoke execute on function public.claim_attachment_job(text, integer)
  from public, anon, authenticated;
revoke execute on function public.renew_attachment_job_lease(uuid, text, integer)
  from public, anon, authenticated;
revoke execute on function public.complete_attachment_job(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.fail_attachment_job(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.claim_attachment_job(text, integer)
  to service_role;
grant execute on function public.renew_attachment_job_lease(uuid, text, integer)
  to service_role;
grant execute on function public.complete_attachment_job(uuid, text)
  to service_role;
grant execute on function public.fail_attachment_job(uuid, text, text)
  to service_role;
