-- Make the workflow boundary and turn finalization one database transaction.
-- The older commit_agent_workflow_boundary function remains available for
-- migration-contract compatibility; new application code uses the v2 RPC.

create or replace function public.commit_agent_workflow_boundary_v2(
  p_conversation_id uuid,
  p_turn_id uuid,
  p_expected_version integer,
  p_state text,
  p_gate_state jsonb,
  p_run_state text,
  p_messages jsonb,
  p_event_type text,
  p_event_outcome text,
  p_event_metadata jsonb,
  p_correlation_id uuid,
  p_turn_status text,
  p_final_state text,
  p_message_id uuid,
  p_safe_error_code text
)
returns table (
  new_version integer,
  message_ids uuid[]
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conversation record;
  v_turn record;
  v_new_version integer;
  v_message_ids uuid[] := '{}'::uuid[];
  v_message_record record;
  v_ordinal integer;
  v_event_type text;
  v_event_outcome text;
  v_attachment_ids uuid[];
begin
  if p_turn_status not in ('completed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_TURN_FINAL_STATUS';
  end if;

  select c.version, c.public_state
  into v_conversation
  from public.agent_conversations c
  where c.id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND';
  end if;

  select t.status::text, t.final_version, t.message_id, t.safe_error_code
  into v_turn
  from public.agent_turns t
  where t.id = p_turn_id
    and t.conversation_id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND';
  end if;

  -- A repeated request after a lost response is read-only once the turn is
  -- terminal. This is the database-side idempotency guard.
  if v_turn.status <> 'running' then
    return query select coalesce(v_turn.final_version, v_conversation.version),
      case when v_turn.message_id is null
        then '{}'::uuid[]
        else array[v_turn.message_id]
      end;
    return;
  end if;

  if v_conversation.version <> p_expected_version then
    raise exception using errcode = '23514', message = 'VERSION_CONFLICT';
  end if;

  if jsonb_typeof(p_messages) <> 'array' then
    raise exception using errcode = '22023', message = 'INVALID_MESSAGES';
  end if;

  -- Attachment ownership is checked inside the same transaction as the
  -- message insert, so a partial boundary cannot escape the conversation.
  if exists (
    select 1
    from jsonb_to_recordset(p_messages) as x(attachment_ids jsonb)
    cross join lateral jsonb_array_elements_text(coalesce(x.attachment_ids, '[]'::jsonb)) as a(id)
    where not exists (
      select 1
      from public.agent_attachments a2
      where a2.id = a.id::uuid
        and a2.conversation_id = p_conversation_id
    )
  ) then
    raise exception using errcode = '42501', message = 'ATTACHMENT_SCOPE_VIOLATION';
  end if;

  v_new_version := v_conversation.version + 1;

  select coalesce(max(m.ordinal) + 1, 0)
  into v_ordinal
  from public.agent_messages m
  where m.conversation_id = p_conversation_id;

  for v_message_record in
    select * from jsonb_to_recordset(p_messages) as x(
      id uuid,
      role text,
      content text,
      citations jsonb,
      attachment_ids jsonb
    )
  loop
    if v_message_record.role not in ('user', 'assistant')
      or v_message_record.content is null then
      raise exception using errcode = '22023', message = 'INVALID_MESSAGE';
    end if;

    v_attachment_ids := case
      when jsonb_typeof(v_message_record.attachment_ids) = 'array' then
        array(
          select value::uuid
          from jsonb_array_elements_text(v_message_record.attachment_ids) as ids(value)
        )
      else '{}'::uuid[]
    end;

    insert into public.agent_messages (
      id, conversation_id, ordinal, role, content, status, citations, attachment_ids
    ) values (
      v_message_record.id,
      p_conversation_id,
      v_ordinal,
      v_message_record.role::public.agent_message_role,
      v_message_record.content,
      'committed'::public.agent_message_status,
      case when jsonb_typeof(v_message_record.citations) = 'array'
        then v_message_record.citations else '[]'::jsonb end,
      v_attachment_ids
    );
    v_message_ids := array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  insert into public.agent_workflow_snapshots (
    conversation_id, gate_state, run_state, schema_version, conversation_version
  ) values (
    p_conversation_id, p_gate_state, p_run_state, 1, v_new_version
  )
  on conflict (conversation_id) do update set
    gate_state = excluded.gate_state,
    run_state = excluded.run_state,
    schema_version = excluded.schema_version,
    conversation_version = excluded.conversation_version,
    updated_at = now();

  update public.agent_conversations
  set version = v_new_version,
      public_state = p_state,
      updated_at = now()
  where id = p_conversation_id;

  v_event_type := case
    when p_event_type in (
      'routing', 'retrieval', 'consent', 'confirmation', 'tool_execution',
      'fallback', 'error', 'unknown', 'handoff'
    ) then p_event_type
    else 'error'
  end;
  v_event_outcome := case
    when p_event_outcome in ('success', 'failure', 'retryable', 'unknown', 'handoff')
      then p_event_outcome
    else 'success'
  end;

  insert into public.agent_events (
    conversation_id, correlation_id, event_type, public_state, outcome,
    metadata, expires_at
  ) values (
    p_conversation_id,
    p_correlation_id,
    v_event_type,
    p_state,
    v_event_outcome,
    case when jsonb_typeof(p_event_metadata) = 'object'
      then p_event_metadata else '{}'::jsonb end,
    now() + interval '30 days'
  );

  update public.agent_turns
  set status = p_turn_status::public.agent_turn_status,
      final_state = p_final_state,
      final_version = v_new_version,
      message_id = p_message_id,
      safe_error_code = p_safe_error_code,
      updated_at = now()
  where id = p_turn_id;

  return query select v_new_version, v_message_ids;
end;
$$;

create or replace function public.finish_agent_turn_v2(
  p_turn_id uuid,
  p_status text,
  p_final_state text,
  p_final_version integer,
  p_message_id uuid,
  p_safe_error_code text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_turn record;
begin
  if p_status not in ('completed', 'failed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_TURN_STATUS';
  end if;

  select t.status::text, t.final_state, t.final_version, t.message_id, t.safe_error_code
  into v_turn
  from public.agent_turns t
  where t.id = p_turn_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND';
  end if;

  if v_turn.status <> 'running' then
    if v_turn.status = p_status
      and v_turn.final_state is not distinct from p_final_state
      and v_turn.final_version is not distinct from p_final_version
      and v_turn.message_id is not distinct from p_message_id
      and v_turn.safe_error_code is not distinct from p_safe_error_code then
      return true;
    end if;
    raise exception using errcode = '40001', message = 'TURN_ALREADY_FINALIZED';
  end if;

  update public.agent_turns
  set status = p_status::public.agent_turn_status,
      final_state = p_final_state,
      final_version = p_final_version,
      message_id = p_message_id,
      safe_error_code = p_safe_error_code,
      updated_at = now()
  where id = p_turn_id;

  return true;
end;
$$;

revoke execute on function public.commit_agent_workflow_boundary_v2(
  uuid, uuid, integer, text, jsonb, text, jsonb, text, text, jsonb, uuid,
  text, text, uuid, text
) from public, anon, authenticated;
grant execute on function public.commit_agent_workflow_boundary_v2(
  uuid, uuid, integer, text, jsonb, text, jsonb, text, text, jsonb, uuid,
  text, text, uuid, text
) to service_role;

revoke execute on function public.finish_agent_turn_v2(
  uuid, text, text, integer, uuid, text
) from public, anon, authenticated;
grant execute on function public.finish_agent_turn_v2(
  uuid, text, text, integer, uuid, text
) to service_role;;
