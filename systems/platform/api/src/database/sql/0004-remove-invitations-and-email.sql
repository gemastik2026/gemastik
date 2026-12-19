
update public.invitations
   set status = 'revoked',
       token_hash = null,
       updated_at = now()
 where status = 'pending'
    or token_hash is not null;

alter table public.invitations
  drop column if exists token_hash;

drop function if exists public.create_pending_invitation(uuid, text, uuid, timestamptz);
drop function if exists public.mark_invitation_email_sent(uuid);
drop function if exists public.revoke_undelivered_invitation(uuid);
drop function if exists public.accept_invitation(uuid);

drop policy if exists invitations_select_platform on public.invitations;
revoke all on table public.invitations from public, anon, authenticated;

drop table if exists auth.password_reset_tokens;
drop table if exists auth.email_outbox;
