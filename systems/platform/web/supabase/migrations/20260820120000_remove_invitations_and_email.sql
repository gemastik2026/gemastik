-- Retire institution invitations from the hosted schema used by the Platform
-- tests. Historical invitation rows stay for audit, but pending invitations
-- are revoked, token material is gone, and application roles cannot read the
-- history or call the removed invitation functions.

update public.invitations
   set status = 'revoked',
       updated_at = now()
 where status = 'pending';

alter table public.invitations
  drop column if exists token_hash;

drop function if exists public.create_pending_invitation(uuid, text, uuid, timestamptz);
drop function if exists public.mark_invitation_email_sent(uuid);
drop function if exists public.revoke_undelivered_invitation(uuid);
drop function if exists public.accept_invitation(uuid);

drop policy if exists invitations_select_platform on public.invitations;
revoke all on table public.invitations from public, anon, authenticated;
