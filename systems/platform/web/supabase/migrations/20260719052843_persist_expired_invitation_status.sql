-- An exception aborts the RPC transaction, so the expired transition must
-- complete normally. A NULL UUID means the invitation was unavailable.
create or replace function public.accept_invitation(invitation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation public.invitations%rowtype;
  caller_email extensions.citext;
begin
  if (select auth.uid()) is null then raise exception 'authentication required'; end if;

  select email::extensions.citext into caller_email
  from auth.users
  where id = (select auth.uid());

  select * into invitation
  from public.invitations
  where id = invitation_id
  for update;

  if invitation.id is null or invitation.status <> 'pending' then
    raise exception 'invitation unavailable';
  end if;

  if invitation.expires_at <= now() then
    update public.invitations
    set status = 'expired', updated_at = now()
    where id = invitation.id;
    return null;
  end if;

  if invitation.email <> caller_email then raise exception 'invitation email mismatch'; end if;

  insert into public.institution_members (institution_id, user_id)
  values (invitation.institution_id, (select auth.uid()))
  on conflict (institution_id, user_id) do update
  set status = 'active', updated_at = now();

  update public.invitations
  set status = 'accepted', accepted_by = (select auth.uid()), accepted_at = now(), updated_at = now()
  where id = invitation.id;

  return invitation.institution_id;
end;
$$;

revoke all on function public.accept_invitation(uuid) from public, anon;
grant execute on function public.accept_invitation(uuid) to authenticated;
