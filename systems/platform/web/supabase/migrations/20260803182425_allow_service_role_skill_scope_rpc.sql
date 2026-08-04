-- The application calls these security-definer RPCs from a server-only
-- Supabase client. That client authenticates with the service_role key, so it
-- has no end-user auth.uid(). Keep the actor and scope checks below; only
-- permit the trusted server role to reach them.

create or replace function private.assert_resource_admin(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role'
    and (select auth.uid()) is distinct from p_actor_id
  then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;

  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1
      from public.profiles profile
      where profile.id = p_actor_id
        and profile.global_role = 'platform_admin'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  elsif p_institution_id is null or not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = p_actor_id
      and member.institution_id = p_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
end;
$body$;

revoke all on function private.assert_resource_admin(uuid, public.skill_owner_scope, uuid)
  from public, anon, authenticated;
grant execute on function private.assert_resource_admin(uuid, public.skill_owner_scope, uuid)
  to service_role;

-- The scoped lifecycle functions are server-only entry points. Re-apply the
-- grants for every overload so an earlier migration cannot leave a public
-- execute privilege behind.
do $grant_scoped_skill_rpcs$
declare
  r record;
begin
  for r in
    select p.proname,
      pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'commit_skill_revision',
        'save_live_agent_config',
        'set_skill_publication',
        'archive_skill',
        'restore_skill',
        'hard_delete_skill'
      )
  loop
    execute format(
      'revoke all on function public.%I(%s) from public, anon, authenticated',
      r.proname, r.args
    );
    execute format(
      'grant execute on function public.%I(%s) to service_role',
      r.proname, r.args
    );
  end loop;
end;
$grant_scoped_skill_rpcs$;
