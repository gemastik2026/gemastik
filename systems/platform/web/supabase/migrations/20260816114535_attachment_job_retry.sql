-- Requeue transient attachment dependency failures instead of turning the
-- first network interruption into a terminal user-visible failure.

create or replace function public.retry_attachment_job(
  job_id uuid,
  worker_id text,
  failure_code text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if failure_code is null or char_length(failure_code) not between 1 and 100 then
    return false;
  end if;

  update public.agent_attachment_jobs as jobs
  set
    status = 'pending',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = null
  where jobs.id = retry_attachment_job.job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = retry_attachment_job.worker_id
    and jobs.attempt < 5;

  return found;
end;
$$;

revoke execute on function public.retry_attachment_job(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.retry_attachment_job(uuid, text, text)
  to service_role;;
