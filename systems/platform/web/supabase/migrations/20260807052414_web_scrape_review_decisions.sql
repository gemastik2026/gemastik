-- Apply the review choices to the selected content revisions. The owner-scoped
-- replacement introduced in 20260805100000 retained the request envelope but
-- accidentally ignored p_decisions, leaving approved results stuck in review.
create or replace function public.request_web_scrape_review(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_decisions jsonb,
  p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  job_row public.web_scrape_jobs%rowtype;
  result_row public.web_scrape_item_revisions%rowtype;
  decision record;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );

  if p_decisions is null
     or jsonb_typeof(p_decisions) <> 'array'
     or jsonb_array_length(p_decisions) < 1
     or jsonb_array_length(p_decisions) > 100
  then
    raise exception 'WEB_SCRAPE_REVIEW_BATCH_INVALID';
  end if;

  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;

  select * into job_row
  from public.web_scrape_jobs
  where id = p_job_id and knowledge_space_id = space_row.id
  for update;
  if job_row.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if job_row.state <> 'needs_review' then raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID'; end if;

  for decision in
    select value ->> 'result_id' as result_id,
           value ->> 'next_state' as next_state
    from jsonb_array_elements(p_decisions)
  loop
    if decision.next_state is null
       or decision.next_state not in ('indexing', 'rejected')
    then
      raise exception 'WEB_SCRAPE_REVIEW_DECISION_INVALID';
    end if;

    result_row := null;
    select revision.* into result_row
    from public.web_scrape_item_revisions revision
    where revision.id = (decision.result_id)::uuid
      and revision.knowledge_space_id = space_row.id
      and revision.job_id = p_job_id
    for update;
    if result_row.id is null then raise exception 'WEB_SCRAPE_REVIEW_SELECTION_INVALID'; end if;
    if result_row.state <> 'needs_review' then
      raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
    end if;

    update public.web_scrape_item_revisions
    set state = decision.next_state::public.web_scrape_result_state,
        reviewed_by = p_actor_id,
        reviewed_at = now(),
        updated_at = now()
    where id = result_row.id and knowledge_space_id = space_row.id;
  end loop;

  update public.web_scrape_jobs
  set reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
  where id = job_row.id and knowledge_space_id = space_row.id;

  perform private.recompute_web_scrape_job(job_row.id);
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_review_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success',
    jsonb_build_object('decision_count', jsonb_array_length(p_decisions))
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;
