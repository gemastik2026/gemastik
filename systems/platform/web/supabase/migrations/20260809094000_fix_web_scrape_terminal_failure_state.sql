-- Failed content results are terminal. They must not keep a scrape job in
-- queued forever after every valid result has already been indexed.
create or replace function private.recompute_web_scrape_job(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovered bigint;
  v_acquired bigint;
  v_failed bigint;
  v_needs_review bigint;
  v_indexing bigint;
  v_indexed bigint;
  v_rejected bigint;
  v_unreviewed bigint;
  v_new_state public.web_scrape_job_state;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = p_job_id
  for update;
  if v_job.id is null then return; end if;

  select
    count(*) filter (where result_kind = 'discovery'),
    count(*) filter (where result_kind = 'content'),
    count(*) filter (where state = 'failed'),
    count(*) filter (where state = 'needs_review'),
    count(*) filter (where state = 'indexing'),
    count(*) filter (where state = 'indexed'),
    count(*) filter (where state = 'rejected'),
    count(*) filter (
      where result_kind = 'content'
        and state not in ('indexed', 'rejected', 'failed')
    )
  into v_discovered, v_acquired, v_failed, v_needs_review,
       v_indexing, v_indexed, v_rejected, v_unreviewed
  from public.web_scrape_item_revisions
  where job_id = p_job_id;

  if v_job.state in ('cancelled', 'completed') then
    v_new_state := v_job.state;
  elsif v_needs_review > 0 then
    v_new_state := 'needs_review';
  elsif v_indexing > 0 then
    v_new_state := 'indexing';
  elsif v_indexed > 0 and v_unreviewed = 0 then
    v_new_state := 'purging';
  elsif v_failed > 0 and v_unreviewed = 0 then
    v_new_state := 'failed';
  else
    v_new_state := case when v_job.state = 'retrying' then 'retrying' else 'queued' end;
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
      state_changed_at = case when state <> v_new_state then now() else state_changed_at end,
      terminal_at = case
        when v_new_state = 'failed' then coalesce(v_job.terminal_at, now())
        when v_new_state in ('queued', 'retrying', 'needs_review', 'indexing', 'purging') then null
        else v_job.terminal_at
      end,
      updated_at = now()
  where id = p_job_id;
end;
$body$;
