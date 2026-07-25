-- Re-indexing retries the current source snapshot instead of creating a new
-- user-visible revision.  Snapshot rows remain an internal ingestion boundary
-- for atomic activation and web-scrape promotion.
create or replace function public.retry_knowledge_source(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
)
returns table (job_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
  inserted_job_id uuid;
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
  ) then
    raise exception 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  select * into target_source
  from public.knowledge_sources source
  where source.id = source_id
    and source.institution_id = target_institution_id
    and source.is_active
  for update;
  if target_source.id is null then
    raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND';
  end if;

  if exists (
    select 1
    from public.knowledge_jobs job
    where job.source_id = target_source.id
      and job.institution_id = target_institution_id
      and job.operation = 'index_revision'
      and job.status in ('pending', 'processing')
  ) then
    raise exception 'KNOWLEDGE_SOURCE_ALREADY_PROCESSING';
  end if;

  select * into target_revision
  from public.knowledge_source_revisions revision
  where revision.source_id = target_source.id
    and revision.institution_id = target_institution_id
  order by revision.revision_number desc
  limit 1
  for update;
  if target_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_SNAPSHOT_NOT_FOUND';
  end if;

  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, operation, max_attempts, idempotency_key
  ) values (
    target_institution_id, target_source.id, target_revision.id,
    'index_revision', 3, gen_random_uuid()
  ) returning id into inserted_job_id;

  update public.knowledge_source_revisions
  set status = 'pending', error = null
  where id = target_revision.id and institution_id = target_institution_id;

  update public.knowledge_sources
  set status = case
      when active_revision_id is null then 'pending'::public.processing_status
      else 'ready'::public.processing_status
    end,
    last_error = null,
    updated_at = now()
  where id = target_source.id and institution_id = target_institution_id;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id, actor_id, 'knowledge.reindex_requested',
    'knowledge_source', target_source.id::text, 'success',
    jsonb_build_object('jobId', inserted_job_id)
  );

  return query select inserted_job_id;
end;
$$;

revoke all on function public.retry_knowledge_source(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.retry_knowledge_source(uuid, uuid, uuid)
  to service_role;
