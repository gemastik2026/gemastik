-- Keep the deployed function aligned with the enum-typed expression used in
-- the original migration. PostgreSQL otherwise infers the CASE result as text.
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
