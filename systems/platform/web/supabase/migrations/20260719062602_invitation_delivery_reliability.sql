-- A NULL tenant is valid only before an institution can exist: the exact failed
-- platform creation event. All other audit events must stay tenant-scoped.
alter table public.audit_events
  add constraint audit_events_institution_scope_check
  check (
    institution_id is not null
    or (
      action = 'institution.created'
      and result = 'failure'
      and object_type = 'institution'
    )
  );

-- A send attempt is not an actionable invitation until Auth has accepted the
-- email request. That leaves a durable, reissuable state if compensation fails.
create type public.invitation_delivery_status as enum ('sending', 'sent');

alter table public.invitations
  add column delivery_status public.invitation_delivery_status not null default 'sent';

drop index public.invitations_one_pending_idx;
create unique index invitations_one_delivered_pending_idx
  on public.invitations (institution_id, email)
  where status = 'pending' and delivery_status = 'sent';

-- Reissue is serialized per tenant/email. It retires failed or interrupted send
-- attempts, while a successfully delivered pending invitation remains exclusive.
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
    raise exception 'a delivered pending invitation already exists' using errcode = 'unique_violation';
  end if;

  insert into public.invitations (
    institution_id, email, invited_by, expires_at, delivery_status
  )
  values (p_institution_id, p_email, p_invited_by, p_expires_at, 'sending')
  returning id into new_invitation_id;

  return new_invitation_id;
end;
$$;

create or replace function public.mark_invitation_email_sent(p_invitation_id uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  update public.invitations
    set delivery_status = 'sent', updated_at = now()
    where id = p_invitation_id
      and status = 'pending'
      and delivery_status = 'sending';

  if not found then
    raise exception 'invitation is no longer awaiting email delivery';
  end if;
end;
$$;

create or replace function public.revoke_undelivered_invitation(p_invitation_id uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  update public.invitations
    set status = 'revoked', updated_at = now()
    where id = p_invitation_id
      and status = 'pending'
      and delivery_status = 'sending';

  if not found then
    raise exception 'invitation is no longer awaiting email delivery';
  end if;
end;
$$;

-- A link sent before the delivery transition completed cannot be accepted.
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

revoke all on function public.create_pending_invitation(uuid, text, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.mark_invitation_email_sent(uuid)
  from public, anon, authenticated;
revoke all on function public.revoke_undelivered_invitation(uuid)
  from public, anon, authenticated;
grant execute on function public.create_pending_invitation(uuid, text, uuid, timestamptz)
  to service_role;
grant execute on function public.mark_invitation_email_sent(uuid)
  to service_role;
grant execute on function public.revoke_undelivered_invitation(uuid)
  to service_role;
