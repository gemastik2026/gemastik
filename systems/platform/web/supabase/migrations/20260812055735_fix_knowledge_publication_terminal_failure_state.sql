-- A worker failure must return the source to its stable state after the last
-- retry. The owner-scoped override previously only updated the job row, which
-- left publication_action stuck and disabled Publish/Unpublish forever.
create or replace function public.fail_knowledge_publication(
  job_id uuid,
  worker_id text,
  failure jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_code text;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
  for update;

  if v_job.id is null
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  v_code := coalesce(failure ->> 'code', 'KNOWLEDGE_PUBLICATION_FAILED');

  if v_job.remote_mutation_started_at is not null then
    -- Remote state may be partially changed. Keep the action pending so a
    -- later worker can reconcile the serving side before changing the source.
    update public.knowledge_publication_jobs
    set status = 'pending'::public.knowledge_publication_job_state,
        failure_code = v_code,
        failure_summary = left(coalesce(failure ->> 'message', ''), 500),
        available_at = now(),
        lease_owner = null,
        lease_expires_at = null
    where id = v_job.id
      and knowledge_space_id = v_job.knowledge_space_id;
    return;
  end if;

  if v_job.attempt < v_job.max_attempts then
    update public.knowledge_publication_jobs
    set status = 'pending'::public.knowledge_publication_job_state,
        failure_code = null,
        failure_summary = null,
        completed_at = null,
        available_at = now(),
        lease_owner = null,
        lease_expires_at = null
    where id = v_job.id
      and knowledge_space_id = v_job.knowledge_space_id;
    return;
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;

  if v_source.id is null then
    raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND';
  end if;

  update public.knowledge_sources
  set publication_action = null,
      publication_failure_code = v_code,
      updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_publication_jobs
  set status = 'failed'::public.knowledge_publication_job_state,
      failure_code = v_code,
      failure_summary = left(coalesce(failure ->> 'message', ''), 500),
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$function$;

-- Repair sources left stuck by the previous function version. Do not touch a
-- source with a newer active job, since that action is still genuinely pending.
with latest_failed as (
  select distinct on (job.knowledge_space_id, job.source_id)
    job.knowledge_space_id,
    job.source_id,
    job.failure_code
  from public.knowledge_publication_jobs job
  where job.status = 'failed'
    and job.failure_code is not null
  order by
    job.knowledge_space_id,
    job.source_id,
    job.completed_at desc nulls last,
    job.created_at desc,
    job.id desc
)
update public.knowledge_sources source
set publication_action = null,
    publication_failure_code = latest_failed.failure_code,
    updated_at = now()
from latest_failed
where source.id = latest_failed.source_id
  and source.knowledge_space_id = latest_failed.knowledge_space_id
  and source.publication_action is not null
  and not exists (
    select 1
    from public.knowledge_publication_jobs active_job
    where active_job.source_id = source.id
      and active_job.knowledge_space_id = source.knowledge_space_id
      and active_job.status in ('pending', 'processing')
  );

revoke all on function public.fail_knowledge_publication(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.fail_knowledge_publication(uuid, text, jsonb)
  to service_role;
