-- Platform management routes may create a resource for an explicitly selected
-- active institution. The target is still resolved server-side from the
-- verified actor and authoritative institution row; a browser cannot grant
-- itself access by sending these values directly.
create or replace function private.resolve_management_owner(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text
) returns public.knowledge_spaces
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_space public.knowledge_spaces%rowtype;
begin
  if p_actor_id is null or p_portal is null then
    raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
  end if;

  if p_portal = 'platform' then
    if not exists (
      select 1
      from public.profiles p
      where p.id = p_actor_id
        and p.global_role = 'platform_admin'::public.platform_role
        and p.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
    end if;

    -- A null target means the seeded Platform owner. A non-null target is a
    -- cross-owner create and must identify the same active institution by both
    -- id and slug.
    if p_context_institution_id is null and p_context_institution_slug is null then
      select * into v_space
      from public.knowledge_spaces
      where owner_scope = 'platform' and institution_id is null
      for update;
      if v_space.id is null then
        raise exception 'PLATFORM_KNOWLEDGE_SPACE_NOT_FOUND';
      end if;
      return v_space;
    end if;

    if p_context_institution_id is null
       or p_context_institution_slug is null
       or not exists (
         select 1
         from public.institutions i
         where i.id = p_context_institution_id
           and i.status = 'active'::public.institution_status
           and i.slug::text = p_context_institution_slug
       ) then
      raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
    end if;

    select * into v_space
    from public.knowledge_spaces
    where owner_scope = 'institution'
      and institution_id = p_context_institution_id
    for update;

    if v_space.id is null then
      insert into public.knowledge_spaces (owner_scope, institution_id)
      values ('institution', p_context_institution_id)
      returning * into v_space;
    end if;
    return v_space;
  end if;

  if p_portal <> 'workspace'
     or p_context_institution_id is null
     or p_context_institution_slug is null
     or not exists (
       select 1
       from public.profiles p
       join public.institution_members m on m.user_id = p.id
       join public.institutions i on i.id = m.institution_id
       where p.id = p_actor_id
         and p.disabled_at is null
         and m.institution_id = p_context_institution_id
         and m.role = 'institution_admin'
         and m.status = 'active'::public.membership_status
         and i.status = 'active'::public.institution_status
         and i.slug::text = p_context_institution_slug
     ) then
    raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
  end if;

  select * into v_space
  from public.knowledge_spaces
  where owner_scope = 'institution'
    and institution_id = p_context_institution_id
  for update;

  if v_space.id is null then
    insert into public.knowledge_spaces (owner_scope, institution_id)
    values ('institution', p_context_institution_id)
    returning * into v_space;
  end if;
  return v_space;
exception
  when unique_violation then
    select * into v_space
    from public.knowledge_spaces
    where owner_scope = 'institution'
      and institution_id = p_context_institution_id;
    if v_space.id is null then raise; end if;
    return v_space;
end;
$body$;

revoke all on function private.resolve_management_owner(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function private.resolve_management_owner(uuid, text, uuid, text) to service_role;
