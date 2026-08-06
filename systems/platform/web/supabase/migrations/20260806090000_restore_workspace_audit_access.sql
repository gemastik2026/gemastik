-- The owner-scoped cutover made audit rows service-role-only but the workspace
-- audit page still reads tenant-owned rows through the authenticated server
-- client. Restore the read boundary without allowing cross-tenant access.

grant select on public.audit_events to authenticated;

drop policy if exists audit_events_tenant_select on public.audit_events;
create policy audit_events_tenant_select on public.audit_events
  for select to authenticated
  using ((select private.is_active_institution_member(institution_id)));
