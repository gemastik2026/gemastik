-- ---------------------------------------------------------------------------
-- A retry with the same idempotency key must be recognised before the version
-- check. After a lost response, the client still holds the old expected
-- version; replaying a terminal turn must be read-only rather than executing
-- the turn (and any transaction) a second time.
-- ---------------------------------------------------------------------------

create or replace function public.begin_agent_turn(
  conversation_id uuid,
  expected_version integer,
  idempotency_key text,
  request_hash text
) returns table(kind text, turn_id uuid, actual_version integer)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_version integer;
  v_existing_id uuid;
  v_existing_request_hash text;
begin
  select c.version into v_version
  from public.agent_conversations c
  where c.id = begin_agent_turn.conversation_id
  for update;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;

  select t.id, t.request_hash
  into v_existing_id, v_existing_request_hash
  from public.agent_turns t
  where t.conversation_id = begin_agent_turn.conversation_id
    and t.idempotency_key = begin_agent_turn.idempotency_key
  order by t.created_at desc
  limit 1;

  if v_existing_id is not null then
    if v_existing_request_hash = begin_agent_turn.request_hash then
      return query select 'existing'::text, v_existing_id, v_version;
    else
      return query select 'idempotency_conflict'::text, null::uuid, v_version;
    end if;
    return;
  end if;

  if v_version != begin_agent_turn.expected_version then
    return query select 'conflict'::text, null::uuid, v_version;
    return;
  end if;

  insert into public.agent_turns (
    conversation_id, idempotency_key, request_hash,
    expected_version, status
  ) values (
    begin_agent_turn.conversation_id,
    begin_agent_turn.idempotency_key,
    begin_agent_turn.request_hash,
    begin_agent_turn.expected_version,
    'running'
  )
  returning id into v_existing_id;

  return query select 'started'::text, v_existing_id, v_version;
end;
$$;
