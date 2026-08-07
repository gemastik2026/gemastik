-- The CASE expression in the owner-scoped failure RPC was inferred as text,
-- which made every worker failure report fail against the enum column. Cast
-- both branches explicitly so terminal failures are recorded and retryable
-- jobs can be claimed again.
create or replace function public.fail_knowledge_publication(
  job_id uuid,
  worker_id text,
  failure jsonb
) returns void
language plpgsql security definer set search_path = ''
as $function$
begin
  update public.knowledge_publication_jobs
  set status = case
        when attempt < max_attempts then 'pending'::public.knowledge_publication_job_state
        else 'failed'::public.knowledge_publication_job_state
      end,
      failure_code = coalesce(failure->>'code', 'KNOWLEDGE_PUBLICATION_FAILED'),
      failure_summary = left(failure->>'message', 500),
      completed_at = case when attempt < max_attempts then null else now() end,
      available_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id;
  if not found then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
end;
$function$;

revoke all on function public.fail_knowledge_publication(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.fail_knowledge_publication(uuid, text, jsonb)
  to service_role;
