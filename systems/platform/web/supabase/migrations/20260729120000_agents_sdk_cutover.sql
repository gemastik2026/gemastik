-- Agents SDK cutover (spec: docs/superpowers/specs/2026-07-29-agents-sdk-gov-agent-design.md)
--
-- Conversation data is chat-lifecycle-bound and ephemeral (24h TTL); clear
-- in-flight conversations instead of migrating them. Cascades remove
-- messages, snapshots, attachments (+ artifacts/links/deliveries/jobs),
-- turns, events, and vault rows.
delete from public.agent_conversations;

-- 1. Reduced public state enum (routing/collecting_fields/answering removed).
alter table public.agent_conversations
  drop constraint agent_conversations_public_state_check;
alter table public.agent_conversations
  add constraint agent_conversations_public_state_check
  check (public_state in (
    'active', 'awaiting_consent', 'awaiting_review', 'awaiting_confirmation',
    'executing_tool', 'completed', 'handoff', 'failed'
  ));

-- 2. Snapshot schema swap: GateState + serialized RunState.
alter table public.agent_workflow_snapshots
  drop column workflow_snapshot,
  drop column workflow_engine_snapshot,
  add column gate_state jsonb not null check (jsonb_typeof(gate_state) = 'object'),
  add column run_state text;

-- 3. Drop the per-field encrypted vault (posture removed).
drop table public.agent_sensitive_values;

-- 4. purge_expired_agent_data without the vault table.
create or replace function public.purge_expired_agent_data(now_at timestamptz default now())
returns void
language plpgsql set search_path = '' as $$
begin
  delete from public.agent_conversations where expires_at < now_at;
  delete from public.agent_events where expires_at < now_at;
  delete from public.agent_rate_limits where window_started_at < now_at - interval '1 hour';
end;
$$;

-- 5. New conversations start 'active' (was 'routing').
create or replace function public.resume_or_create_agent_conversation(
  binding_hash text,
  institution_id uuid,
  agent_id uuid,
  agent_version_id uuid,
  expires_at timestamptz
) returns table (
  id uuid,
  version integer,
  session_status text,
  created_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_version integer;
  v_session_status text;
  v_created_at timestamptz;
  v_lock_key bigint;
begin
  v_lock_key := hashtextextended(binding_hash, 0);
  perform pg_advisory_xact_lock(v_lock_key);

  select c.id, c.version, c.session_status, c.created_at
  into v_id, v_version, v_session_status, v_created_at
  from public.agent_conversations c
  where c.binding_hash = resume_or_create_agent_conversation.binding_hash
    and c.session_status = 'active'
    and c.expires_at > now();

  if v_id is not null then
    return query select v_id, v_version, v_session_status, v_created_at;
    return;
  end if;

  update public.agent_conversations
  set session_status = 'cleanup_pending', updated_at = now()
  where binding_hash = resume_or_create_agent_conversation.binding_hash
    and session_status = 'active'
    and expires_at <= now()
  returning id, version, session_status, created_at
  into v_id, v_version, v_session_status, v_created_at;

  insert into public.agent_conversations (
    binding_hash, institution_id, agent_id, agent_version_id,
    public_state, expires_at, session_status
  ) values (
    resume_or_create_agent_conversation.binding_hash,
    resume_or_create_agent_conversation.institution_id,
    resume_or_create_agent_conversation.agent_id,
    resume_or_create_agent_conversation.agent_version_id,
    'active',
    resume_or_create_agent_conversation.expires_at,
    'active'
  )
  returning id, version, session_status, created_at
  into v_id, v_version, v_session_status, v_created_at;

  return query select v_id, v_version, v_session_status, v_created_at;
end;
$$;

-- 6. Boundary commit with gate_state + run_state.
drop function public.commit_agent_workflow_boundary(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text, text, jsonb, uuid);

create function public.commit_agent_workflow_boundary(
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
    id uuid, role text, content text, citations jsonb
  )
  loop
    insert into public.agent_messages (id, conversation_id, ordinal, role, content, status, citations)
    values (v_message_record.id, p_conversation_id, v_ordinal, v_message_record.role::agent_message_role,
            v_message_record.content, 'committed', v_message_record.citations);
    v_message_ids := array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  insert into public.agent_workflow_snapshots
    (conversation_id, gate_state, run_state, schema_version, conversation_version)
  values (p_conversation_id, p_gate_state, p_run_state, 1, v_new_version)
  on conflict (conversation_id) do update set
    gate_state = excluded.gate_state,
    run_state = excluded.run_state,
    conversation_version = excluded.conversation_version,
    updated_at = now();

  update public.agent_conversations
  set version = v_new_version, public_state = p_state, updated_at = now()
  where id = p_conversation_id;

  insert into public.agent_events
    (conversation_id, correlation_id, event_type, public_state, outcome, metadata, expires_at)
  values (
    p_conversation_id, p_correlation_id, p_event_type, p_state, p_event_outcome,
    p_event_metadata, now() + interval '30 days'
  );

  return query select v_new_version, v_message_ids;
end;
$$;

revoke execute on function public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, text, jsonb, text, text, jsonb, uuid
) from public, anon, authenticated;
grant execute on function public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, text, jsonb, text, text, jsonb, uuid
) to service_role;

-- 7. Institution admins must not read platform-side citizen data (defensive).
revoke all on public.agent_messages from anon, authenticated;
revoke all on public.agent_attachments from anon, authenticated;
revoke all on public.agent_workflow_snapshots from anon, authenticated;
grant all on public.agent_messages to service_role;
grant all on public.agent_attachments to service_role;
grant all on public.agent_workflow_snapshots to service_role;
