-- Pre-cutover control used while the legacy Knowledge/Web Scraping schema is
-- still installed. The owner-scoped schema migration intentionally runs only
-- after these rows have been purged.
create or replace function public.purge_owner_scoped_resource_audit_events(
  p_object_types text[],
  p_object_ids text[] default null
) returns bigint
language plpgsql
security definer
set search_path = ''
as $body$
declare
  deleted_count bigint;
  allowed_types constant text[] := array[
    'knowledge_source',
    'knowledge_revision',
    'knowledge_job',
    'web_scrape_job',
    'web_scrape_result'
  ]::text[];
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'OWNER_SCOPED_AUDIT_PURGE_SERVICE_ROLE_REQUIRED';
  end if;

  if p_object_types is null
     or cardinality(p_object_types) = 0
     or not (p_object_types <@ allowed_types) then
    raise exception 'AUDIT_PURGE_OBJECT_TYPE_INVALID';
  end if;

  delete from public.audit_events
  where object_type = any (p_object_types)
    and (p_object_ids is null or object_id = any (p_object_ids));

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$body$;

revoke all on function public.purge_owner_scoped_resource_audit_events(text[], text[])
  from public, anon, authenticated;
grant execute on function public.purge_owner_scoped_resource_audit_events(text[], text[])
  to service_role;
