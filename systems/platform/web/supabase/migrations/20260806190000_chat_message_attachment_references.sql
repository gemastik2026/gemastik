alter table public.agent_messages
  add column if not exists attachment_ids uuid[] not null default '{}'::uuid[];

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'agent_messages_attachment_ids_array_check'
      and conrelid = 'public.agent_messages'::regclass
  ) then
    alter table public.agent_messages
      add constraint agent_messages_attachment_ids_array_check
      check (attachment_ids is not null);
  end if;
end
$$;
