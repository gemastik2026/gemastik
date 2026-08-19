-- Progressive-disclosure Skill activation state and atomic workflow boundary.

alter table public.agent_workflow_snapshots
  add column if not exists skill_state jsonb not null
    default '{"schemaVersion":1,"activations":[]}'::jsonb;

alter table public.agent_workflow_snapshots
  drop constraint if exists agent_workflow_snapshots_skill_state_object;
alter table public.agent_workflow_snapshots
  add constraint agent_workflow_snapshots_skill_state_object
  check (
    jsonb_typeof(skill_state) = 'object'
    and skill_state->>'schemaVersion' = '1'
    and jsonb_typeof(skill_state->'activations') = 'array'
    and jsonb_array_length(skill_state->'activations') <= 32
  );

alter table public.skills
  drop constraint if exists skills_description_check,
  drop constraint if exists skills_instructions_check;
alter table public.skills
  add constraint skills_description_check check (char_length(description) <= 1024),
  add constraint skills_instructions_check check (char_length(instructions) <= 26214400);

drop function if exists public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, text, jsonb, text, text, jsonb, uuid
);

create function public.commit_agent_workflow_boundary(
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
begin
  if p_messages is null or jsonb_typeof(p_messages) <> 'array' then
    raise exception using errcode = '22023', message = 'MESSAGES_INVALID';
  end if;
  if p_skill_state is null
    or jsonb_typeof(p_skill_state) <> 'object'
    or jsonb_typeof(p_skill_state->'activations') <> 'array'
    or jsonb_array_length(p_skill_state->'activations') > 32 then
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

  select coalesce(max(ordinal) + 1, 0) into v_ordinal
  from public.agent_messages where conversation_id = p_conversation_id;

  for v_message_record in select * from jsonb_to_recordset(p_messages) as x(
    id uuid, role text, content text, citations jsonb, attachment_ids uuid[]
  )
  loop
    if exists (
      select 1
      from unnest(coalesce(v_message_record.attachment_ids, '{}'::uuid[])) as attachment_id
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
      v_message_record.role::agent_message_role, v_message_record.content,
      'committed', v_message_record.citations,
      coalesce(v_message_record.attachment_ids, '{}'::uuid[])
    );
    v_message_ids := array_append(v_message_ids, v_message_record.id);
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
    updated_at = now();

  update public.agent_conversations
  set version = v_new_version, public_state = p_state, updated_at = now()
  where id = p_conversation_id;

  insert into public.agent_events (
    conversation_id, correlation_id, event_type, public_state, outcome, metadata, expires_at
  )
  values (
    p_conversation_id, p_correlation_id, p_event_type, p_state, p_event_outcome,
    p_event_metadata, now() + interval '30 days'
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
