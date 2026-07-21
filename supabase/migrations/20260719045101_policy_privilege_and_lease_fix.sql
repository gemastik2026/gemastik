-- RLS policy expressions run as the requesting role. The helpers remain in the
-- non-exposed private schema, but authenticated needs schema USAGE and EXECUTE
-- on precisely the two boolean authorization predicates used by those policies.
grant usage on schema private to authenticated;
grant execute on function private.is_platform_admin() to authenticated;
grant execute on function private.is_active_institution_member(uuid) to authenticated;

create or replace function public.fail_knowledge_job(
  job_id uuid,
  worker_id text,
  failure jsonb,
  retryable boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare job public.knowledge_jobs%rowtype;
begin
  select * into job from public.knowledge_jobs where id = job_id for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id
    or job.lease_expires_at <= now() then raise exception 'invalid or expired lease'; end if;
  if retryable and job.attempt < 3 then
    update public.knowledge_jobs set status = 'pending', progress = 0,
      available_at = now() + make_interval(secs => (2 ^ job.attempt)::integer * 10),
      lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
  else
    update public.knowledge_jobs set status = 'failed', completed_at = now(),
      lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
    update public.knowledge_source_revisions set status = 'failed', error = failure where id = job.revision_id;
    update public.knowledge_sources set
      status = case when active_revision_id is null then 'failed'::public.processing_status else 'ready'::public.processing_status end,
      last_error = failure, updated_at = now() where id = job.source_id;
  end if;
end;
$$;

revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;
