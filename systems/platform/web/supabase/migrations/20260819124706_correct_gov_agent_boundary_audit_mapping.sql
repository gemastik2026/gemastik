-- Preserve the bounded agent_events taxonomy without treating workflow
-- lifecycle labels as successful or error events by default.

create or replace function public.commit_agent_workflow_boundary(
  p_conversation_id uuid,
  p_turn_id uuid,
  p_expected_version integer,
  p_state text,
  p_gate_state jsonb,
  p_run_state text,
  p_skill_state jsonb,
  p_messages jsonb,
  p_event_type text,
  p_event_outcome text,
  p_event_metadata jsonb,
  p_correlation_id uuid
)
returns table (
  new_version integer,
  message_ids uuid[]
)
language plpgsql security definer set search_path = '' as $$
declare
  v_conversation record;
  v_new_version integer;
  v_message_ids uuid[];
  v_message_record record;
  v_ordinal integer;
  v_event_type text;
  v_event_outcome text;
begin
  if p_messages is null or pg_catalog.jsonb_typeof(p_messages) <> 'array' then
    raise exception using errcode = '22023', message = 'MESSAGES_INVALID';
  end if;
  if p_skill_state is null
    or pg_catalog.jsonb_typeof(p_skill_state) <> 'object'
    or pg_catalog.jsonb_typeof(p_skill_state->'activations') <> 'array'
    or pg_catalog.jsonb_array_length(p_skill_state->'activations') > 32 then
    raise exception using errcode = '22023', message = 'SKILL_STATE_INVALID';
  end if;

  select version, public_state into v_conversation
  from public.agent_conversations
  where id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND';
  end if;
  if v_conversation.version != p_expected_version then
    raise exception using errcode = '23514', message = 'VERSION_CONFLICT';
  end if;

  if not exists (
    select 1 from public.agent_turns
    where id = p_turn_id and conversation_id = p_conversation_id and status = 'running'
  ) then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND_OR_NOT_RUNNING';
  end if;

  v_new_version := v_conversation.version + 1;

  select coalesce(pg_catalog.max(ordinal) + 1, 0) into v_ordinal
  from public.agent_messages where conversation_id = p_conversation_id;

  for v_message_record in select * from pg_catalog.jsonb_to_recordset(p_messages) as x(
    id uuid, role text, content text, citations jsonb, attachment_ids uuid[]
  )
  loop
    if exists (
      select 1
      from pg_catalog.unnest(coalesce(v_message_record.attachment_ids, '{}'::uuid[])) as attachment_id
      where not exists (
        select 1
        from public.agent_attachments attachment
        where attachment.id = attachment_id
          and attachment.conversation_id = p_conversation_id
      )
    ) then
      raise exception using errcode = '42501', message = 'ATTACHMENT_SCOPE_VIOLATION';
    end if;
    insert into public.agent_messages (
      id, conversation_id, ordinal, role, content, status, citations, attachment_ids
    )
    values (
      v_message_record.id, p_conversation_id, v_ordinal,
      v_message_record.role::public.agent_message_role, v_message_record.content,
      'committed', v_message_record.citations,
      coalesce(v_message_record.attachment_ids, '{}'::uuid[])
    );
    v_message_ids := pg_catalog.array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  insert into public.agent_workflow_snapshots (
    conversation_id, gate_state, run_state, skill_state,
    schema_version, conversation_version
  )
  values (
    p_conversation_id, p_gate_state, p_run_state, p_skill_state,
    1, v_new_version
  )
  on conflict (conversation_id) do update set
    gate_state = excluded.gate_state,
    run_state = excluded.run_state,
    skill_state = excluded.skill_state,
    conversation_version = excluded.conversation_version,
    updated_at = pg_catalog.now();

  update public.agent_conversations
  set version = v_new_version, public_state = p_state, updated_at = pg_catalog.now()
  where id = p_conversation_id;

  v_event_type := case
    when p_event_type in (
      'routing', 'retrieval', 'consent', 'confirmation',
      'tool_execution', 'fallback', 'error', 'unknown', 'handoff'
    ) then p_event_type
    when p_event_type = 'turn_terminal' and p_event_outcome = 'failed' then 'error'
    when p_event_outcome = 'failed' then 'error'
    when p_event_outcome = 'handoff' then 'handoff'
    else 'unknown'
  end;
  v_event_outcome := case
    when p_event_outcome in ('success', 'failure', 'retryable', 'unknown', 'handoff')
      then p_event_outcome
    when p_event_outcome = 'completed' then 'success'
    when p_event_outcome = 'failed' then 'failure'
    else 'unknown'
  end;

  insert into public.agent_events (
    conversation_id, correlation_id, event_type, public_state, outcome, metadata, expires_at
  )
  values (
    p_conversation_id, p_correlation_id, v_event_type, p_state, v_event_outcome,
    p_event_metadata, pg_catalog.now() + interval '30 days'
  );

  return query select v_new_version, v_message_ids;
end;
$$;

revoke execute on function public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, text, jsonb, jsonb, text, text, jsonb, uuid
) from public, anon, authenticated;
grant execute on function public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, text, jsonb, jsonb, text, text, jsonb, uuid
) to service_role;
