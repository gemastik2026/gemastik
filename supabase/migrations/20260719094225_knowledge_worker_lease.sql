create or replace function public.renew_knowledge_job_lease(job_id uuid, worker_id text, lease_seconds integer default 90)
returns boolean
language sql
security definer
set search_path = ''
as $$
  update public.knowledge_jobs
  set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id
    and lease_expires_at > now()
  returning true;
$$;
revoke all on function public.renew_knowledge_job_lease(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.renew_knowledge_job_lease(uuid, text, integer) to service_role;
