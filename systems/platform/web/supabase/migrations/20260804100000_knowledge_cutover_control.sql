-- Global Knowledge cutover control.  The row is intentionally separate from
-- the resource tables so maintenance can be asserted before any mutation.
create table public.knowledge_cutover_state (
  id text primary key check (id = 'global'),
  mode text not null check (mode in ('active', 'maintenance')),
  checkpoint text not null check (char_length(trim(checkpoint)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.knowledge_cutover_state (id, mode, checkpoint)
values ('global', 'active', 'initial');

alter table public.knowledge_cutover_state enable row level security;
revoke all on public.knowledge_cutover_state from public, anon, authenticated;
grant select on public.knowledge_cutover_state to service_role;

revoke usage on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create or replace function private.set_knowledge_cutover_state(
  p_mode text,
  p_checkpoint text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('role', true) <> 'service_role' then
    raise exception using errcode = '42501', message = 'KNOWLEDGE_CUTOVER_SERVICE_ROLE_REQUIRED';
  end if;
  if p_mode not in ('active', 'maintenance')
     or p_checkpoint is null
     or char_length(trim(p_checkpoint)) not between 1 and 120 then
    raise exception 'KNOWLEDGE_CUTOVER_STATE_INVALID';
  end if;

  update public.knowledge_cutover_state
  set mode = p_mode, checkpoint = p_checkpoint, updated_at = now()
  where id = 'global';
end;
$$;

revoke all on function private.set_knowledge_cutover_state(text, text) from public, anon, authenticated;
grant execute on function private.set_knowledge_cutover_state(text, text) to service_role;
