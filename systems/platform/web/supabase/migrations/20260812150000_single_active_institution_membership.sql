-- Keep one active institution assignment per account without deleting
-- membership history. The oldest active assignment remains authoritative.
with ranked_active_memberships as (
  select
    id,
    row_number() over (
      partition by user_id
      order by created_at asc, id asc
    ) as membership_rank
  from public.institution_members
  where status = 'active'::public.membership_status
)
update public.institution_members membership
set status = 'inactive'::public.membership_status,
    updated_at = now()
from ranked_active_memberships ranked
where membership.id = ranked.id
  and ranked.membership_rank > 1;

create unique index if not exists institution_members_one_active_user_idx
  on public.institution_members (user_id)
  where status = 'active'::public.membership_status;

-- Do not send a second institution invitation to an account that is already
-- assigned. This check is intentionally generic to avoid account enumeration.
create or replace function public.create_pending_invitation(
  p_institution_id uuid,
  p_email text,
  p_invited_by uuid,
  p_expires_at timestamptz
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  new_invitation_id uuid;
begin
  perform pg_advisory_xact_lock(
    hashtextextended(p_institution_id::text || ':' || lower(p_email), 0)
  );

  if exists (
    select 1
    from public.profiles profile
    join public.institution_members membership
      on membership.user_id = profile.id
     and membership.status = 'active'::public.membership_status
    where profile.email = p_email::extensions.citext
  ) then
    raise exception 'account already assigned to an active institution'
      using errcode = '23514';
  end if;

  update public.invitations
    set status = case
          when expires_at <= now() then 'expired'::public.invitation_status
          else 'revoked'::public.invitation_status
        end,
        updated_at = now()
    where institution_id = p_institution_id
      and email = p_email
      and status = 'pending'
      and (expires_at <= now() or delivery_status = 'sending');

  if exists (
    select 1
    from public.invitations
    where institution_id = p_institution_id
      and email = p_email
      and status = 'pending'
      and delivery_status = 'sent'
  ) then
    raise exception 'a delivered pending invitation already exists'
      using errcode = 'unique_violation';
  end if;

  insert into public.invitations (
    institution_id, email, invited_by, expires_at, delivery_status
  )
  values (p_institution_id, p_email, p_invited_by, p_expires_at, 'sending')
  returning id into new_invitation_id;

  return new_invitation_id;
end;
$$;

-- An authenticated invitee may reactivate a historical row for the same
-- institution, but can never accept an invitation for a second institution.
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

  if invitation.id is null
    or invitation.status <> 'pending'
    or invitation.delivery_status <> 'sent' then
    raise exception 'invitation unavailable';
  end if;

  if invitation.expires_at <= now() then
    update public.invitations
    set status = 'expired', updated_at = now()
    where id = invitation.id;
    return null;
  end if;

  if invitation.email <> caller_email then raise exception 'invitation email mismatch'; end if;

  if exists (
    select 1
    from public.institution_members membership
    where membership.user_id = (select auth.uid())
      and membership.status = 'active'::public.membership_status
      and membership.institution_id <> invitation.institution_id
  ) then
    raise exception 'account already assigned to an active institution'
      using errcode = '23514';
  end if;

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

revoke execute on function public.create_pending_invitation(uuid, text, uuid, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.accept_invitation(uuid)
  from public, anon;
grant execute on function public.create_pending_invitation(uuid, text, uuid, timestamptz)
  to service_role;
grant execute on function public.accept_invitation(uuid)
  to authenticated;
