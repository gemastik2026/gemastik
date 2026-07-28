-- A Keep action indexes the reviewed candidate synchronously through the
-- LightRAG control plane.  Reserve the knowledge job before indexing, then
-- finalise the candidate after activate_lightrag_revision has completed it.
-- This replaces the original two-phase functions, whose job-state assumptions
-- pre-dated the atomic LightRAG activation RPC.

create or replace function public.prepare_web_scrape_promotion(
  actor_id uuid,
  target_institution_id uuid,
  candidate_revision_id uuid,
  worker_id text,
  lease_seconds integer default 90
) returns table (source_id uuid, revision_id uuid, job_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  candidate_item public.web_scrape_items%rowtype;
  target_source public.knowledge_sources%rowtype;
  next_revision_number integer;
  inserted_revision_id uuid;
  inserted_job_id uuid;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);

  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = candidate_revision_id
    and revision.institution_id = target_institution_id
    and revision.state = 'ready_for_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select item.* into candidate_item
  from public.web_scrape_items item
  where item.id = candidate.item_id and item.institution_id = target_institution_id
  for update;
  if candidate_item.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.institution_id = target_institution_id
    and source.kind = 'web'
    and source.source_url = candidate_item.canonical_url
    and source.is_active
  for update;
  if target_source.id is null then
    insert into public.knowledge_sources (
      institution_id, kind, title, source_url, status, created_by
    ) values (
      target_institution_id, 'web', candidate_item.canonical_url,
      candidate_item.canonical_url, 'pending', actor_id
    ) returning * into target_source;
  end if;

  select coalesce(max(revision.revision_number), 0) + 1 into next_revision_number
  from public.knowledge_source_revisions revision where revision.source_id = target_source.id;
  insert into public.knowledge_source_revisions (institution_id, source_id, revision_number, status)
  values (target_institution_id, target_source.id, next_revision_number, 'pending')
  returning id into inserted_revision_id;
  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, status, operation, max_attempts,
    idempotency_key, lease_owner, lease_expires_at, started_at
  ) values (
    target_institution_id, target_source.id, inserted_revision_id, 'processing',
    'index_revision', 1, md5('web-promotion:v2:' || inserted_revision_id::text)::uuid,
    worker_id, now() + make_interval(secs => lease_seconds), now()
  ) returning id into inserted_job_id;

  return query select target_source.id, inserted_revision_id, inserted_job_id;
end;
$$;

create or replace function public.complete_web_scrape_keep(
  candidate_revision_id uuid,
  actor_id uuid,
  target_promoted_revision_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  promoted public.knowledge_source_revisions%rowtype;
  job public.knowledge_jobs%rowtype;
begin
  select revision.* into candidate from public.web_scrape_item_revisions revision
  where revision.id = candidate_revision_id for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;
  perform private.assert_web_scrape_admin(actor_id, candidate.institution_id);
  if candidate.state <> 'ready_for_review' then raise exception 'web_scrape_candidate_not_ready'; end if;

  select * into promoted from public.knowledge_source_revisions
  where id = target_promoted_revision_id and institution_id = candidate.institution_id for update;
  select * into job from public.knowledge_jobs
  where revision_id = target_promoted_revision_id and institution_id = candidate.institution_id for update;
  if promoted.id is null or job.id is null or job.status <> 'completed'
    or promoted.status <> 'ready' or promoted.serving_state <> 'serving' then
    raise exception 'web_scrape_candidate_not_ready';
  end if;

  update public.web_scrape_item_revisions
  set state = 'kept', promoted_revision_id = target_promoted_revision_id,
      reviewed_at = now(), reviewed_by = actor_id, updated_at = now()
  where id = candidate_revision_id and institution_id = candidate.institution_id;
  update public.web_scrape_items set knowledge_source_id = promoted.source_id, updated_at = now()
  where id = candidate.item_id and institution_id = candidate.institution_id;
end;
$$;

revoke all on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.complete_web_scrape_keep(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer) to service_role;
grant execute on function public.complete_web_scrape_keep(uuid, uuid, uuid) to service_role;

-- The workspace agent is global by design. Configurations remain tenant-owned,
-- but must not reject that one agent merely because it is not tenant-scoped.
create or replace function public.create_web_scrape_config(
  actor_id uuid,
  target_institution_id uuid,
  payload jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare created_id uuid;
declare target_agent uuid := (payload->>'targetAgentId')::uuid;
declare operation public.web_scrape_operation := (payload->>'operation')::public.web_scrape_operation;
declare max_pages integer := nullif(payload->>'maxPages', '')::integer;
declare max_depth integer := nullif(payload->>'maxDepth', '')::integer;
declare max_items integer := nullif(payload->>'maxItems', '')::integer;
declare oldest_date date := nullif(payload->>'oldestContentDate', '')::date;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  if payload - array[
    'name','targetAgentId','operation','seedUrls','allowedDomains','includePaths',
    'excludePaths','maxPages','maxDepth','maxItems','maxDocumentBytes',
    'oldestContentDate','assetTypes','noiseSelectors','candidateRetentionDays',
    'scheduleCron','timezone','authenticationMode'
  ] <> '{}'::jsonb then raise exception 'WEB_SCRAPE_PAYLOAD_UNKNOWN_FIELD'; end if;
  if coalesce(payload->>'authenticationMode', '') <> 'public' then raise exception 'WEB_SCRAPE_AUTH_MODE_INVALID'; end if;
  if operation in ('map', 'crawl') and max_pages is null and max_depth is null
    and max_items is null and oldest_date is null then raise exception 'WEB_SCRAPE_BOUND_REQUIRED'; end if;
  if target_agent <> '00000000-0000-4000-8000-000000000001'::uuid
    or not exists (select 1 from public.agents agent where agent.id = target_agent) then
    raise exception 'WEB_SCRAPE_AGENT_SCOPE_INVALID';
  end if;
  insert into public.web_scrape_configs (
    institution_id, target_agent_id, name, operation, seed_urls, allowed_domains,
    include_paths, exclude_paths, max_pages, max_depth, max_items,
    max_document_bytes, oldest_content_date, asset_types, noise_selectors,
    candidate_retention_days, schedule_cron, timezone, next_run_at,
    authentication_mode, created_by, updated_by
  ) values (
    target_institution_id, target_agent, payload->>'name', operation, payload->'seedUrls',
    array(select jsonb_array_elements_text(payload->'allowedDomains')),
    array(select jsonb_array_elements_text(payload->'includePaths')),
    array(select jsonb_array_elements_text(payload->'excludePaths')),
    max_pages, max_depth, max_items, (payload->>'maxDocumentBytes')::integer,
    oldest_date, array(select jsonb_array_elements_text(payload->'assetTypes')),
    array(select jsonb_array_elements_text(payload->'noiseSelectors')),
    coalesce((payload->>'candidateRetentionDays')::integer, 30),
    nullif(payload->>'scheduleCron', ''), payload->>'timezone',
    case when nullif(payload->>'scheduleCron', '') is null then null else now() end,
    'public', actor_id, actor_id
  ) returning id into created_id;
  return created_id;
end;
$$;

revoke all on function public.create_web_scrape_config(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.create_web_scrape_config(uuid, uuid, jsonb) to service_role;
