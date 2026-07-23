create or replace function public.create_knowledge_revision(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
)
returns table (revision_id uuid, job_id uuid, revision_number integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  next_revision_number integer;
  inserted_revision_id uuid;
  inserted_job_id uuid;
begin
  if not exists (
    select 1 from public.institution_members m
    join public.institutions i on i.id = m.institution_id
    join public.profiles p on p.id = m.user_id
    where m.user_id = $1 and m.institution_id = $2
      and m.role = 'institution_admin' and m.status = 'active'
      and i.status = 'active' and p.disabled_at is null
  ) then raise exception 'INSTITUTION_ADMIN_REQUIRED'; end if;

  select * into locked_source from public.knowledge_sources s
    where s.id = $3 and s.institution_id = $2 and s.is_active for update;
  if locked_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;

  select coalesce(max(r.revision_number), 0) + 1 into next_revision_number
    from public.knowledge_source_revisions r where r.source_id = locked_source.id;
  insert into public.knowledge_source_revisions (institution_id, source_id, revision_number, status)
    values ($2, locked_source.id, next_revision_number, 'pending') returning id into inserted_revision_id;
  insert into public.knowledge_jobs (institution_id, source_id, revision_id, status)
    values ($2, locked_source.id, inserted_revision_id, 'pending') returning id into inserted_job_id;
  update public.knowledge_sources set status = 'pending', last_error = null, updated_at = now()
    where id = locked_source.id and institution_id = $2;
  insert into public.audit_events (institution_id, actor_id, action, object_type, object_id, result, metadata)
    values ($2, $1, 'knowledge.revision_created', 'knowledge_source', locked_source.id::text, 'success',
      jsonb_build_object('revisionId', inserted_revision_id, 'jobId', inserted_job_id, 'revisionNumber', next_revision_number));
  return query select inserted_revision_id, inserted_job_id, next_revision_number;
end;
$$;

create or replace function public.reindex_knowledge_source(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
)
returns table (revision_id uuid, job_id uuid, revision_number integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query select * from public.create_knowledge_revision($1, $2, $3);
end;
$$;

create or replace function public.deactivate_knowledge_source(
  actor_id uuid,
  target_institution_id uuid,
  source_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  failure jsonb := jsonb_build_object('code', 'SOURCE_DELETED', 'message', 'Sumber telah dihapus.');
begin
  if not exists (
    select 1 from public.institution_members m
    join public.institutions i on i.id = m.institution_id
    join public.profiles p on p.id = m.user_id
    where m.user_id = $1 and m.institution_id = $2
      and m.role = 'institution_admin' and m.status = 'active'
      and i.status = 'active' and p.disabled_at is null
  ) then raise exception 'INSTITUTION_ADMIN_REQUIRED'; end if;

  select * into locked_source from public.knowledge_sources s
    where s.id = $3 and s.institution_id = $2 and s.is_active for update;
  if locked_source.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;

  update public.knowledge_sources set is_active = false, status = 'failed', last_error = failure, updated_at = now()
    where id = locked_source.id and institution_id = $2;
  update public.knowledge_source_revisions set status = 'failed', error = failure
    where source_id = locked_source.id and institution_id = $2;
  update public.knowledge_jobs set status = 'failed', completed_at = now(), lease_owner = null, lease_expires_at = null, error = failure
    where source_id = locked_source.id and institution_id = $2 and status in ('pending', 'processing');
  delete from public.knowledge_chunks where source_id = locked_source.id and institution_id = $2;
  insert into public.audit_events (institution_id, actor_id, action, object_type, object_id, result, metadata)
    values ($2, $1, 'knowledge.deleted', 'knowledge_source', locked_source.id::text, 'success', '{}'::jsonb);
end;
$$;

revoke all on function public.create_knowledge_revision(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.reindex_knowledge_source(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.deactivate_knowledge_source(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_knowledge_revision(uuid, uuid, uuid) to service_role;
grant execute on function public.reindex_knowledge_source(uuid, uuid, uuid) to service_role;
grant execute on function public.deactivate_knowledge_source(uuid, uuid, uuid) to service_role;
