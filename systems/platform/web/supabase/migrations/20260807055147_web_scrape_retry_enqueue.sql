-- Retry must enqueue a fresh attempt. The owner-scoped replacement only
-- changed the job state, leaving the completed run as the sole run for the
-- job and making the worker unable to claim it again.
create or replace function public.request_web_scrape_retry(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  job_row public.web_scrape_jobs%rowtype;
  next_attempt integer;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'retry', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;

  select * into job_row
  from public.web_scrape_jobs
  where id = p_job_id and knowledge_space_id = space_row.id
  for update;
  if job_row.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if job_row.state not in ('failed', 'cancelled')
     or job_row.deleted_at is not null
     or job_row.request_options is null
  then
    raise exception 'WEB_SCRAPE_RETRY_STATE_INVALID';
  end if;

  update public.web_scrape_runs
  set state = 'cancelled', lease_owner = null, lease_expires_at = null, updated_at = now()
  where job_id = p_job_id
    and knowledge_space_id = space_row.id
    and state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

  -- Keep only the newest retryable failure per URL before reopening it. This
  -- preserves the worker repository's single-row lookup invariant.
  with ranked as (
    select revision.id,
           row_number() over (
             partition by revision.canonical_url
             order by run.attempt desc, revision.created_at desc, revision.id desc
           ) as row_number
    from public.web_scrape_item_revisions revision
    join public.web_scrape_runs run
      on run.id = revision.attempt_id
     and run.knowledge_space_id = revision.knowledge_space_id
    where revision.job_id = p_job_id
      and revision.knowledge_space_id = space_row.id
      and revision.result_kind = 'content'
      and revision.state = 'failed'
      and revision.retryable
  )
  delete from public.web_scrape_result_artifacts artifact
  using ranked
  where artifact.result_id = ranked.id
    and artifact.knowledge_space_id = space_row.id
    and ranked.row_number > 1;

  with ranked as (
    select revision.id,
           row_number() over (
             partition by revision.canonical_url
             order by run.attempt desc, revision.created_at desc, revision.id desc
           ) as row_number
    from public.web_scrape_item_revisions revision
    join public.web_scrape_runs run
      on run.id = revision.attempt_id
     and run.knowledge_space_id = revision.knowledge_space_id
    where revision.job_id = p_job_id
      and revision.knowledge_space_id = space_row.id
      and revision.result_kind = 'content'
      and revision.state = 'failed'
      and revision.retryable
  )
  delete from public.web_scrape_item_revisions revision
  using ranked
  where revision.id = ranked.id and ranked.row_number > 1;

  update public.web_scrape_item_revisions
  set state = 'retrying', updated_at = now()
  where job_id = p_job_id
    and knowledge_space_id = space_row.id
    and result_kind = 'content'
    and state = 'failed'
    and retryable;

  select coalesce(max(run.attempt), 0) + 1
  into next_attempt
  from public.web_scrape_runs run
  where run.job_id = p_job_id and run.knowledge_space_id = space_row.id;

  insert into public.web_scrape_runs (
    job_id, operation, trigger, trigger_actor_id, state, attempt,
    max_attempts, automatic_retry_count, max_automatic_retries, knowledge_space_id
  ) values (
    p_job_id, job_row.operation, 'manual', p_actor_id, 'queued', next_attempt,
    5, 0, 5, space_row.id
  );

  update public.web_scrape_jobs
  set state = 'retrying', attempt_count = next_attempt, terminal_at = null,
      state_changed_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id;

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_retry_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', jsonb_build_object('attempt', next_attempt)
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'retry', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;
