-- A platform-level creation failure has no tenant yet, but it must remain auditable.
alter table public.audit_events
  alter column institution_id drop not null;

-- This server-only RPC takes an advisory transaction lock for the same tenant/email
-- pair, expires abandoned pending invitations, and then creates the replacement.
-- It is deliberately security invoker and unavailable to Data API roles.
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
    set status = 'expired', updated_at = now()
    where institution_id = p_institution_id
      and email = p_email
      and status = 'pending'
      and expires_at <= now();

  if exists (
    select 1
    from public.invitations
    where institution_id = p_institution_id
      and email = p_email
      and status = 'pending'
  ) then
    raise exception 'a pending invitation already exists' using errcode = 'unique_violation';
  end if;

  insert into public.invitations (institution_id, email, invited_by, expires_at)
  values (p_institution_id, p_email, p_invited_by, p_expires_at)
  returning id into new_invitation_id;

  return new_invitation_id;
end;
$$;

revoke all on function public.create_pending_invitation(uuid, text, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.create_pending_invitation(uuid, text, uuid, timestamptz)
  to service_role;
