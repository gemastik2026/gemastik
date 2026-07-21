-- Trigger depth cannot authenticate why a nested mutation occurred. Audit rows are
-- therefore always append-only. Version deletion is allowed only after its owning
-- agent is absent, which is the state produced by the declared agent FK cascade.
create or replace function private.reject_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception using errcode = '55000', message = 'IMMUTABLE_ROW';
end;
$$;

create or replace function private.reject_agent_version_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (
    select 1
    from public.agents agent
    where agent.id = old.agent_id
      and agent.institution_id = old.institution_id
  ) then
    return old;
  end if;

  raise exception using errcode = '55000', message = 'IMMUTABLE_ROW';
end;
$$;

revoke all on function private.reject_agent_version_mutation()
  from public, anon, authenticated, service_role;

drop trigger agent_versions_reject_mutation on public.agent_versions;
create trigger agent_versions_reject_mutation
before update or delete on public.agent_versions
for each row execute function private.reject_agent_version_mutation();
