alter table public.knowledge_sources
  drop constraint if exists knowledge_sources_check,
  add constraint knowledge_sources_kind_check check (
    (kind = 'file' and storage_path is not null and content_text is null and source_url is null) or
    (kind = 'text' and content_text is not null and storage_path is null and source_url is null) or
    (kind = 'url' and source_url is not null and storage_path is null and content_text is null) or
    (kind = 'web' and source_url is not null and storage_path is null and content_text is null)
  );

alter table public.knowledge_sources
  drop constraint knowledge_sources_byte_size_check,
  add constraint knowledge_sources_byte_size_check check (
    byte_size is null or (
      (kind = 'web' and byte_size between 0 and 104857600) or
      (kind <> 'web' and byte_size between 0 and 20971520)
    )
  );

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
  scrape_run public.web_scrape_runs%rowtype;
  scrape_config public.web_scrape_configs%rowtype;
  target_source public.knowledge_sources%rowtype;
  next_revision_number integer;
  inserted_revision_id uuid;
  inserted_job_id uuid;
  new_source_id uuid;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);

  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  join public.web_scrape_run_items ri on ri.revision_id = revision.id
  join public.web_scrape_runs run on run.id = ri.run_id and run.institution_id = revision.institution_id
  where revision.id = candidate_revision_id
    and revision.institution_id = target_institution_id
    and revision.state = 'ready_for_review'
  for update of revision;
  if candidate.id is null then
    raise exception 'web_scrape_candidate_not_ready';
  end if;

  select item.* into candidate_item
  from public.web_scrape_items item
  where item.id = candidate.item_id and item.institution_id = target_institution_id
  for update;

  select run.* into scrape_run
  from public.web_scrape_runs run
  join public.web_scrape_run_items ri on ri.run_id = run.id
  where ri.revision_id = candidate.id and run.institution_id = target_institution_id
  for update;

  select config.* into scrape_config
  from public.web_scrape_configs config
  where config.id = scrape_run.config_id and config.institution_id = target_institution_id;

  if candidate_item.canonical_url is null then
    raise exception 'web_scrape_candidate_not_ready';
  end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.institution_id = target_institution_id
    and source.kind = 'web'
    and source.source_url = candidate_item.canonical_url
    and source.is_active
  for update;
  if target_source.id is null then
    new_source_id := gen_random_uuid();
    insert into public.knowledge_sources (
      id, institution_id, kind, title, source_url, status, created_by
    ) values (
      new_source_id, target_institution_id, 'web',
      coalesce(candidate_item.title, candidate_item.canonical_url),
      candidate_item.canonical_url, 'pending', actor_id
    );
    select * into target_source
    from public.knowledge_sources where id = new_source_id;
  end if;

  select coalesce(max(r.revision_number), 0) + 1 into next_revision_number
  from public.knowledge_source_revisions r
  where r.source_id = target_source.id;

  insert into public.knowledge_source_revisions (
    institution_id, source_id, revision_number, status
  ) values (
    target_institution_id, target_source.id, next_revision_number, 'pending'
  ) returning id into inserted_revision_id;

  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, status, operation, max_attempts, idempotency_key
  ) values (
    target_institution_id, target_source.id, inserted_revision_id, 'processing',
    'index_revision', 1, md5('web-promotion:v1:' || inserted_revision_id::text)::uuid
  ) returning id into inserted_job_id;

  update public.web_scrape_item_revisions
  set state = 'kept', updated_at = now()
  where id = candidate.id and institution_id = target_institution_id;

  return query
  select target_source.id, inserted_revision_id, inserted_job_id;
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
  target_job public.knowledge_jobs%rowtype;
  target_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
begin
  perform private.assert_web_scrape_admin(actor_id, target_promoted_revision_id);

  select revision.* into target_revision
  from public.knowledge_source_revisions revision
  where revision.id = target_promoted_revision_id
  for update;

  if target_revision.id is null then
    raise exception 'web_scrape_candidate_not_ready';
  end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.id = target_revision.source_id
    and source.institution_id = target_revision.institution_id
  for update;

  select job.* into target_job
  from public.knowledge_jobs job
  where job.revision_id = target_promoted_revision_id
    and job.source_id = target_source.id
    and job.institution_id = target_revision.institution_id
  for update;

  if target_job.status <> 'processing' then
    raise exception 'web_scrape_candidate_not_ready';
  end if;

  update public.knowledge_source_revisions
  set status = 'ready', serving_state = 'serving', activated_at = now(), error = null
  where id = target_promoted_revision_id;

  update public.knowledge_source_revisions
  set serving_state = 'not_serving'
  where source_id = target_source.id
    and institution_id = target_revision.institution_id
    and id <> target_promoted_revision_id
    and serving_state = 'serving';

  update public.knowledge_sources
  set active_revision_id = target_promoted_revision_id,
      status = 'ready',
      serving_state = 'serving',
      last_error = null,
      updated_at = now()
  where id = target_source.id and institution_id = target_revision.institution_id;

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = target_job.id;
end;
$$;

create or replace function public.claim_abandoned_web_scrape_promotion(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.knowledge_jobs
language plpgsql security definer set search_path = ''
as $$
declare
  claimed public.knowledge_jobs%rowtype;
begin
  select job.* into claimed
  from public.knowledge_jobs job
  join public.knowledge_sources source
    on source.id = job.source_id and source.institution_id = job.institution_id
  where job.status = 'processing'
    and job.operation = 'index_revision'
    and (
      job.lease_expires_at is null or job.lease_expires_at < now()
    )
    and job.attempt < job.max_attempts
    and source.kind = 'web'
  order by job.created_at, job.id
  for update of job skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.knowledge_jobs
  set lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      attempt = attempt + 1,
      started_at = coalesce(started_at, now())
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.fail_web_scrape_promotion(
  job_id uuid,
  worker_id text,
  failure jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  target_job public.knowledge_jobs%rowtype;
begin
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if target_job.id is null or target_job.status <> 'processing'
    or target_job.lease_owner <> worker_id
    or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;
  update public.knowledge_jobs
  set status = 'failed',
      error = failure,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = job_id;
  update public.knowledge_source_revisions
  set status = 'failed', error = failure
  where id = target_job.revision_id and institution_id = target_job.institution_id;
  update public.knowledge_sources
  set status = case when active_revision_id is null then 'failed' else 'ready' end,
      updated_at = now()
  where id = target_job.source_id and institution_id = target_job.institution_id;
end;
$$;

create or replace function public.claim_web_scrape_bulk_operation(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.web_scrape_bulk_operations
language plpgsql security definer set search_path = ''
as $$
declare
  claimed public.web_scrape_bulk_operations%rowtype;
begin
  select operation.* into claimed
  from public.web_scrape_bulk_operations operation
  where operation.state = 'pending'
  order by operation.created_at, operation.id
  for update of operation skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.web_scrape_bulk_operations
  set state = 'processing',
      started_at = now()
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.update_web_scrape_bulk_item(
  operation_id uuid,
  item_id uuid,
  item_state public.web_scrape_bulk_item_state
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.web_scrape_bulk_operation_items
  set state = item_state, updated_at = now()
  where id = item_id and operation_id = operation_id;
end;
$$;

create or replace function public.update_web_scrape_bulk_progress(
  operation_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  op public.web_scrape_bulk_operations%rowtype;
  succeeded integer;
  failed integer;
begin
  select count(*) into succeeded
  from public.web_scrape_bulk_operation_items
  where operation_id = operation_id and state = 'succeeded';

  select count(*) into failed
  from public.web_scrape_bulk_operation_items
  where operation_id = operation_id and state = 'failed';

  update public.web_scrape_bulk_operations
  set succeeded_count = succeeded,
      failed_count = failed,
      state = case
        when succeeded + failed = total_count then
          case when failed > 0 then 'completed_with_errors' else 'completed' end
        else 'processing'
      end,
      completed_at = case
        when succeeded + failed = total_count then now()
        else null
      end
  where id = operation_id;
end;
$$;

revoke all on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.complete_web_scrape_keep(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.claim_abandoned_web_scrape_promotion(text, integer) from public, anon, authenticated;
revoke all on function public.fail_web_scrape_promotion(uuid, text, jsonb) from public, anon, authenticated;
create or replace function public.get_web_scrape_bulk_items(
  operation_id uuid
) returns table (id uuid, revision_id uuid, institution_id uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  return query
  select item.id, item.revision_id, item.institution_id
  from public.web_scrape_bulk_operation_items item
  where item.operation_id = operation_id and item.state = 'pending'
  order by item.id;
end;
$$;

create or replace function public.claim_expired_web_scrape_revisions(
  since timestamptz,
  batch_size integer default 100
) returns setof public.web_scrape_item_revisions
language plpgsql security definer set search_path = ''
as $$
declare
  claimed public.web_scrape_item_revisions%rowtype;
begin
  for claimed in
    select revision.*
    from public.web_scrape_item_revisions revision
    where revision.state = 'ready_for_review'
      and revision.expires_at <= since
    order by revision.expires_at, revision.id
    for update of revision skip locked
    limit batch_size
  loop
    update public.web_scrape_item_revisions
    set state = 'expired', updated_at = now()
    where id = claimed.id and institution_id = claimed.institution_id
    returning * into claimed;
    return next claimed;
  end loop;
end;
$$;

create or replace function public.create_web_scrape_rescrape_run(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  source public.knowledge_sources%rowtype;
  config_id uuid;
  run_id uuid;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);

  select * into source
  from public.knowledge_sources
  where id = source_id and institution_id = target_institution_id and is_active
  for update;

  if source.id is null or source.kind not in ('url', 'web') or source.source_url is null then
    raise exception 'WEB_SCRAPE_SOURCE_UNSUPPORTED';
  end if;

  insert into public.web_scrape_configs (
    institution_id, target_agent_id, name, operation, seed_urls,
    allowed_domains, authentication_mode, created_by, updated_by
  ) values (
    target_institution_id,
    (select id from public.agents
      where institution_id = target_institution_id
      order by created_at limit 1),
    'Rescrape: ' || source.title,
    'scrape',
    jsonb_build_array(source.source_url),
    array[(select hostname from (select source.source_url as url) u)],
    'public',
    actor_id, actor_id
  ) returning id into config_id;

  insert into public.web_scrape_runs (
    institution_id, config_id, config_version, config_snapshot,
    operation, trigger, trigger_actor_id
  ) values (
    target_institution_id, config_id, 1,
    '{}'::jsonb, 'scrape', 'rescrape', actor_id
  ) returning id into run_id;

  update public.web_scrape_items
  set knowledge_source_id = source_id
  where config_id = config_id and institution_id = target_institution_id;

  return run_id;
end;
$$;

revoke all on function public.claim_web_scrape_bulk_operation(text, integer) from public, anon, authenticated;
revoke all on function public.update_web_scrape_bulk_item(uuid, uuid, public.web_scrape_bulk_item_state) from public, anon, authenticated;
revoke all on function public.update_web_scrape_bulk_progress(uuid) from public, anon, authenticated;
revoke all on function public.get_web_scrape_bulk_items(uuid) from public, anon, authenticated;
revoke all on function public.claim_expired_web_scrape_revisions(timestamptz, integer) from public, anon, authenticated;
revoke all on function public.create_web_scrape_rescrape_run(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer) to service_role;
grant execute on function public.complete_web_scrape_keep(uuid, uuid, uuid) to service_role;
grant execute on function public.claim_abandoned_web_scrape_promotion(text, integer) to service_role;
grant execute on function public.fail_web_scrape_promotion(uuid, text, jsonb) to service_role;
grant execute on function public.claim_web_scrape_bulk_operation(text, integer) to service_role;
grant execute on function public.update_web_scrape_bulk_item(uuid, uuid, public.web_scrape_bulk_item_state) to service_role;
grant execute on function public.update_web_scrape_bulk_progress(uuid) to service_role;
grant execute on function public.get_web_scrape_bulk_items(uuid) to service_role;
grant execute on function public.claim_expired_web_scrape_revisions(timestamptz, integer) to service_role;
grant execute on function public.create_web_scrape_rescrape_run(uuid, uuid, uuid) to service_role;
