-- ============================================================
-- Migration: Add 24-hour sliding session to agent_conversations
-- ============================================================

alter table public.agent_conversations
  add column session_status text not null default 'active'
  check (session_status in ('active', 'cleanup_pending', 'cleanup_failed'));

create unique index agent_conversations_one_active_binding_idx
  on public.agent_conversations(binding_hash)
  where session_status = 'active';

-- ============================================================
-- Function: resume_or_create_agent_conversation
-- Atomically grab or create the active conversation for a binding.
-- Uses pg_advisory_xact_lock to serialise concurrent access.
-- ============================================================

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
    'routing',
    resume_or_create_agent_conversation.expires_at,
    'active'
  )
  returning id, version, session_status, created_at
  into v_id, v_version, v_session_status, v_created_at;

  return query select v_id, v_version, v_session_status, v_created_at;
end;
$$;

-- ============================================================
-- Function: begin_agent_turn
-- Locks the conversation row, checks expected_version,
-- and returns existing only when both idempotency_key and
-- request_hash match.
-- ============================================================

create or replace function public.begin_agent_turn(
  conversation_id uuid,
  expected_version integer,
  idempotency_key text,
  request_hash text
) returns table (
  kind text,
  turn_id uuid,
  actual_version integer
)
language plpgsql security definer set search_path = ''
as $$
declare
  v_version integer;
  v_existing_id uuid;
  v_existing_request_hash text;
  v_existing_status text;
begin
  select c.version into v_version
  from public.agent_conversations c
  where c.id = begin_agent_turn.conversation_id
  for update;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;

  if v_version != begin_agent_turn.expected_version then
    return query select 'conflict'::text, null::uuid, v_version;
    return;
  end if;

  select t.id, t.request_hash, t.status
  into v_existing_id, v_existing_request_hash, v_existing_status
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

-- ============================================================
-- Function: touch_agent_session
-- Slides the 24-hour window forward.
-- ============================================================

create or replace function public.touch_agent_session(
  conversation_id uuid,
  binding_hash text
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.agent_conversations
  set updated_at = now(),
      expires_at = now() + interval '24 hours'
  where id = touch_agent_session.conversation_id
    and binding_hash = touch_agent_session.binding_hash
    and session_status = 'active';
  if not found then
    raise exception using errcode = '02000', message = 'SESSION_NOT_FOUND_OR_EXPIRED';
  end if;
end;
$$;

-- ============================================================
-- Function: request_agent_conversation_cleanup
-- Marks a conversation for cleanup by setting session_status.
-- ============================================================

create or replace function public.request_agent_conversation_cleanup(
  conversation_id uuid,
  binding_hash text
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.agent_conversations
  set session_status = 'cleanup_pending', updated_at = now()
  where id = request_agent_conversation_cleanup.conversation_id
    and binding_hash = request_agent_conversation_cleanup.binding_hash
    and session_status = 'active';
  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND_OR_ALREADY_CLEANING';
  end if;
end;
$$;

-- ============================================================
-- Grants & Revocations
-- ============================================================

revoke execute on function public.resume_or_create_agent_conversation(text, uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
revoke execute on function public.begin_agent_turn(uuid, integer, text, text)
  from public, anon, authenticated;
revoke execute on function public.touch_agent_session(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.request_agent_conversation_cleanup(uuid, text)
  from public, anon, authenticated;

grant execute on function public.resume_or_create_agent_conversation(text, uuid, uuid, uuid, timestamptz)
  to service_role;
grant execute on function public.begin_agent_turn(uuid, integer, text, text)
  to service_role;
grant execute on function public.touch_agent_session(uuid, text)
  to service_role;
grant execute on function public.request_agent_conversation_cleanup(uuid, text)
  to service_role;
