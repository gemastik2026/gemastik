-- PostgREST exposes public, not private. Keep the implementation in the
-- private schema and provide a service-role-only adapter for the cutover
-- runner, which uses the normal Supabase admin client.
create or replace function private.set_knowledge_cutover_state(
  p_mode text,
  p_checkpoint text
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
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
$body$;

create or replace function public.set_knowledge_cutover_state(
  p_mode text,
  p_checkpoint text
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  perform private.set_knowledge_cutover_state(p_mode, p_checkpoint);
end;
$body$;

revoke all on function public.set_knowledge_cutover_state(text, text) from public, anon, authenticated;
grant execute on function public.set_knowledge_cutover_state(text, text) to service_role;
