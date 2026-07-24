create or replace function private.assert_web_scrape_admin(
  actor_id uuid,
  target_institution_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = actor_id
      and member.institution_id = target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then raise exception 'WEB_SCRAPE_ADMIN_REQUIRED'; end if;
end;
$$;

create or replace function public.transition_web_scrape_revision(
  revision_id uuid,
  expected_state public.web_scrape_candidate_state,
  next_state public.web_scrape_candidate_state,
  worker_id text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare current_row public.web_scrape_item_revisions%rowtype;
begin
  select revision.* into current_row
  from public.web_scrape_item_revisions revision
  join public.web_scrape_runs run
    on run.id = revision.run_id and run.institution_id = revision.institution_id
  where revision.id = revision_id
    and run.lease_owner = worker_id
    and run.lease_expires_at > now()
  for update of revision;
  if current_row.id is null or current_row.state <> expected_state then
    raise exception 'WEB_SCRAPE_TRANSITION_INVALID';
  end if;
  if not (
    (expected_state = 'discovered' and next_state = 'fetching')
    or (expected_state = 'fetching' and next_state in ('processing', 'failed'))
    or (expected_state = 'processing' and next_state in ('ready_for_review', 'failed'))
    or (expected_state = 'failed' and next_state = 'retrying')
    or (expected_state = 'retrying' and next_state in ('fetching', 'processing', 'failed'))
    or (expected_state = 'ready_for_review' and next_state in ('kept', 'discarded', 'processing', 'expired'))
  ) then raise exception 'WEB_SCRAPE_TRANSITION_INVALID'; end if;
  update public.web_scrape_item_revisions
  set state = next_state, updated_at = now()
  where id = current_row.id and institution_id = current_row.institution_id;
end;
$$;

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
    'scheduleCron','timezone',
    'authenticationMode'
  ] <> '{}'::jsonb then raise exception 'WEB_SCRAPE_PAYLOAD_UNKNOWN_FIELD'; end if;
  if coalesce(payload->>'authenticationMode', '') <> 'public' then
    raise exception 'WEB_SCRAPE_AUTH_MODE_INVALID';
  end if;
  if operation in ('map', 'crawl')
    and max_pages is null and max_depth is null
    and max_items is null and oldest_date is null
  then raise exception 'WEB_SCRAPE_BOUND_REQUIRED'; end if;
  if not exists (
    select 1 from public.agents agent
    where agent.id = target_agent and agent.institution_id = target_institution_id
  ) then raise exception 'WEB_SCRAPE_AGENT_SCOPE_INVALID'; end if;

  insert into public.web_scrape_configs (
    institution_id, target_agent_id, name, operation, seed_urls,
    allowed_domains, include_paths, exclude_paths, max_pages, max_depth,
    max_items, max_document_bytes, oldest_content_date, asset_types,
    noise_selectors, candidate_retention_days, schedule_cron, timezone, next_run_at,
    authentication_mode, created_by, updated_by
  ) values (
    target_institution_id,
    target_agent,
    payload->>'name',
    operation,
    payload->'seedUrls',
    array(select jsonb_array_elements_text(payload->'allowedDomains')),
    array(select jsonb_array_elements_text(payload->'includePaths')),
    array(select jsonb_array_elements_text(payload->'excludePaths')),
    max_pages,
    max_depth,
    max_items,
    (payload->>'maxDocumentBytes')::integer,
    oldest_date,
    array(select jsonb_array_elements_text(payload->'assetTypes')),
    array(select jsonb_array_elements_text(payload->'noiseSelectors')),
    coalesce((payload->>'candidateRetentionDays')::integer, 30),
    nullif(payload->>'scheduleCron', ''),
    payload->>'timezone',
    case when nullif(payload->>'scheduleCron', '') is null then null else now() end,
    'public',
    actor_id,
    actor_id
  ) returning id into created_id;
  return created_id;
end;
$$;

create or replace function public.enqueue_web_scrape_run(
  actor_id uuid,
  target_institution_id uuid,
  config_id uuid,
  run_trigger public.web_scrape_trigger,
  selected_urls jsonb default null,
  requested_parent_run_id uuid default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare config public.web_scrape_configs%rowtype;
declare created_id uuid;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  select * into config
  from public.web_scrape_configs
  where id = config_id and institution_id = target_institution_id
  for update;
  if config.id is null or config.state = 'disabled' then
    raise exception 'WEB_SCRAPE_CONFIG_UNAVAILABLE';
  end if;
  if exists (
    select 1 from public.web_scrape_runs run
    where run.config_id = config.id
      and run.state in ('queued','claiming','submitted','acquiring','processing','cancelling')
  ) then raise exception 'WEB_SCRAPE_RUN_ACTIVE'; end if;
  if run_trigger = 'map_selection'
    and (selected_urls is null or jsonb_typeof(selected_urls) <> 'array'
      or jsonb_array_length(selected_urls) = 0)
  then raise exception 'WEB_SCRAPE_SELECTION_REQUIRED'; end if;
  if run_trigger = 'map_selection' and not exists (
    select 1 from public.web_scrape_runs parent
    where parent.id = requested_parent_run_id
      and parent.institution_id = target_institution_id
      and parent.config_id = config.id
      and parent.operation = 'map'
      and parent.state in ('completed', 'completed_with_errors')
  ) then raise exception 'WEB_SCRAPE_MAP_PARENT_INVALID'; end if;

  insert into public.web_scrape_runs (
    institution_id, config_id, config_version, config_snapshot, input_urls,
    operation, trigger, trigger_actor_id, parent_run_id
  ) values (
    target_institution_id,
    config.id,
    config.version,
    to_jsonb(config) - array[
      'schedule_lease_owner','schedule_lease_expires_at','created_by','updated_by'
    ],
    selected_urls,
    case when run_trigger = 'map_selection' then 'batch_scrape' else config.operation end,
    run_trigger,
    actor_id,
    requested_parent_run_id
  ) returning id into created_id;
  return created_id;
end;
$$;

create or replace function public.create_web_scrape_bulk_operation(
  actor_id uuid,
  target_institution_id uuid,
  requested_action public.web_scrape_bulk_action,
  revision_ids uuid[],
  request_id uuid
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare normalized_ids uuid[];
declare operation_id uuid;
declare existing_action public.web_scrape_bulk_action;
declare existing_ids uuid[];
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  select array_agg(distinct value order by value) into normalized_ids
  from unnest(revision_ids) value;
  if cardinality(normalized_ids) not between 1 and 5000 then
    raise exception 'WEB_SCRAPE_BULK_SIZE_INVALID';
  end if;
  if (
    select count(*) from public.web_scrape_item_revisions revision
    where revision.id = any(normalized_ids)
      and revision.institution_id = target_institution_id
      and (
        (requested_action in ('keep','discard','reprocess') and revision.state = 'ready_for_review')
        or (requested_action = 'retry' and revision.state = 'failed' and revision.retryable)
      )
  ) <> cardinality(normalized_ids) then
    raise exception 'WEB_SCRAPE_BULK_SELECTION_INVALID';
  end if;

  insert into public.web_scrape_bulk_operations (
    institution_id, action, idempotency_key, actor_id, total_count
  ) values (
    target_institution_id, requested_action, request_id, actor_id, cardinality(normalized_ids)
  )
  on conflict (institution_id, idempotency_key) do nothing
  returning id into operation_id;

  if operation_id is null then
    select operation.id, operation.action into operation_id, existing_action
    from public.web_scrape_bulk_operations operation
    where operation.institution_id = target_institution_id
      and operation.idempotency_key = request_id
    for update;
    select array_agg(item.revision_id order by item.revision_id) into existing_ids
    from public.web_scrape_bulk_operation_items item
    where item.operation_id = operation_id;
    if existing_action <> requested_action or existing_ids <> normalized_ids then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    return operation_id;
  end if;

  insert into public.web_scrape_bulk_operation_items (
    institution_id, operation_id, revision_id
  )
  select target_institution_id, operation_id, value from unnest(normalized_ids) value;
  return operation_id;
end;
$$;

create or replace function public.claim_due_web_scrape_configs(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.web_scrape_configs
language plpgsql security definer set search_path = ''
as $$
declare claimed public.web_scrape_configs%rowtype;
begin
  select config.* into claimed
  from public.web_scrape_configs config
  join public.institutions institution on institution.id = config.institution_id
  where config.state = 'active'
    and config.schedule_cron is not null
    and config.next_run_at <= now()
    and institution.status = 'active'
    and (
      config.schedule_lease_expires_at is null
      or config.schedule_lease_expires_at < now()
    )
    and not exists (
      select 1 from public.web_scrape_runs run
      where run.config_id = config.id
        and run.state in ('queued','claiming','submitted','acquiring','processing','cancelling')
    )
  order by config.next_run_at, config.id
  for update of config skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.web_scrape_configs
  set schedule_lease_owner = worker_id,
      schedule_lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.enqueue_due_web_scrape_run(
  config_id uuid,
  worker_id text,
  computed_next_run_at timestamptz
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare config public.web_scrape_configs%rowtype;
declare created_id uuid;
begin
  select * into config
  from public.web_scrape_configs
  where id = config_id
  for update;
  if config.id is null or config.schedule_lease_owner <> worker_id
    or config.schedule_lease_expires_at <= now()
    or config.state <> 'active'
    or config.schedule_cron is null
    or computed_next_run_at <= now() + interval '15 minutes'
  then raise exception 'WEB_SCRAPE_SCHEDULE_LEASE_INVALID'; end if;
  if exists (
    select 1 from public.web_scrape_runs run
    where run.config_id = config.id
      and run.state in ('queued','claiming','submitted','acquiring','processing','cancelling')
  ) then raise exception 'WEB_SCRAPE_RUN_ACTIVE'; end if;

  insert into public.web_scrape_runs (
    institution_id, config_id, config_version, config_snapshot, operation, trigger
  ) values (
    config.institution_id,
    config.id,
    config.version,
    to_jsonb(config) - array[
      'schedule_lease_owner','schedule_lease_expires_at','created_by','updated_by'
    ],
    config.operation,
    'schedule'
  ) returning id into created_id;

  update public.web_scrape_configs
  set next_run_at = computed_next_run_at,
      schedule_lease_owner = null,
      schedule_lease_expires_at = null,
      updated_at = now()
  where id = config.id;
  return created_id;
end;
$$;

create or replace function public.renew_web_scrape_run_lease(
  run_id uuid,
  worker_id text,
  lease_seconds integer default 90
) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  update public.web_scrape_runs
  set lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(), updated_at = now()
  where id = run_id and lease_owner = worker_id
    and state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
    and lease_expires_at > now();
  return found;
end;
$$;

create or replace function public.claim_web_scrape_run(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.web_scrape_runs
language plpgsql security definer set search_path = ''
as $$
declare claimed public.web_scrape_runs%rowtype;
begin
  select run.* into claimed
  from public.web_scrape_runs run
  join public.web_scrape_configs config
    on config.id = run.config_id and config.institution_id = run.institution_id
  join public.institutions institution on institution.id = run.institution_id
  where institution.status = 'active'
    and config.state <> 'disabled'
    and run.available_at <= now()
    and (
      run.state = 'queued'
      or (
        run.state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
        and run.lease_expires_at < now()
      )
    )
    and run.attempt < run.max_attempts
  order by run.available_at, run.created_at, run.id
  for update of run skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.web_scrape_runs
  set state = case when claimed.state = 'queued' then 'claiming' else claimed.state end,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(),
      attempt = attempt + 1,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

revoke all on function private.assert_web_scrape_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function private.assert_web_scrape_admin(uuid, uuid) to service_role;

revoke all on function public.create_web_scrape_config(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.enqueue_web_scrape_run(uuid, uuid, uuid, public.web_scrape_trigger, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.create_web_scrape_bulk_operation(uuid, uuid, public.web_scrape_bulk_action, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.create_web_scrape_config(uuid, uuid, jsonb) to service_role;
grant execute on function public.enqueue_web_scrape_run(uuid, uuid, uuid, public.web_scrape_trigger, jsonb, uuid) to service_role;
grant execute on function public.create_web_scrape_bulk_operation(uuid, uuid, public.web_scrape_bulk_action, uuid[], uuid) to service_role;

revoke all on function public.claim_due_web_scrape_configs(text, integer) from public, anon, authenticated;
revoke all on function public.enqueue_due_web_scrape_run(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_run(text, integer) from public, anon, authenticated;
revoke all on function public.renew_web_scrape_run_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.transition_web_scrape_revision(uuid, public.web_scrape_candidate_state, public.web_scrape_candidate_state, text) from public, anon, authenticated;
grant execute on function public.claim_due_web_scrape_configs(text, integer) to service_role;
grant execute on function public.enqueue_due_web_scrape_run(uuid, text, timestamptz) to service_role;
grant execute on function public.claim_web_scrape_run(text, integer) to service_role;
grant execute on function public.renew_web_scrape_run_lease(uuid, text, integer) to service_role;
grant execute on function public.transition_web_scrape_revision(uuid, public.web_scrape_candidate_state, public.web_scrape_candidate_state, text) to service_role;
