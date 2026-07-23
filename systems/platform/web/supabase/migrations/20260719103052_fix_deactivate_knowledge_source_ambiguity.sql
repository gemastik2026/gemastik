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

  update public.knowledge_sources s set is_active = false, status = 'failed', last_error = failure, updated_at = now()
    where s.id = locked_source.id and s.institution_id = $2;
  update public.knowledge_source_revisions r set status = 'failed', error = failure
    where r.source_id = locked_source.id and r.institution_id = $2;
  update public.knowledge_jobs j set status = 'failed', completed_at = now(), lease_owner = null, lease_expires_at = null, error = failure
    where j.source_id = locked_source.id and j.institution_id = $2 and j.status in ('pending', 'processing');
  delete from public.knowledge_chunks c where c.source_id = locked_source.id and c.institution_id = $2;
  insert into public.audit_events (institution_id, actor_id, action, object_type, object_id, result, metadata)
    values ($2, $1, 'knowledge.deleted', 'knowledge_source', locked_source.id::text, 'success', '{}'::jsonb);
end;
$$;

revoke all on function public.deactivate_knowledge_source(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.deactivate_knowledge_source(uuid, uuid, uuid) to service_role;
