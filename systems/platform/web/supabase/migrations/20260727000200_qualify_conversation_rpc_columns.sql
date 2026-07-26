create or replace function public.resume_or_create_agent_conversation(
  binding_hash text,
  institution_id uuid,
  agent_id uuid,
  expires_at timestamptz,
  agent_version_id uuid default null
) returns table (
  id uuid,
  version integer,
  session_status text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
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

  select
    conversation.id,
    conversation.version,
    conversation.session_status,
    conversation.created_at
  into v_id, v_version, v_session_status, v_created_at
  from public.agent_conversations conversation
  where conversation.binding_hash =
      resume_or_create_agent_conversation.binding_hash
    and conversation.session_status = 'active'
    and conversation.expires_at > now();

  if v_id is not null then
    return query
    select v_id, v_version, v_session_status, v_created_at;
    return;
  end if;

  update public.agent_conversations conversation
  set session_status = 'cleanup_pending',
      updated_at = now()
  where conversation.binding_hash =
      resume_or_create_agent_conversation.binding_hash
    and conversation.session_status = 'active'
    and conversation.expires_at <= now();

  insert into public.agent_conversations (
    binding_hash,
    institution_id,
    agent_id,
    agent_version_id,
    public_state,
    expires_at,
    session_status
  ) values (
    resume_or_create_agent_conversation.binding_hash,
    resume_or_create_agent_conversation.institution_id,
    resume_or_create_agent_conversation.agent_id,
    resume_or_create_agent_conversation.agent_version_id,
    'routing',
    resume_or_create_agent_conversation.expires_at,
    'active'
  )
  returning
    agent_conversations.id,
    agent_conversations.version,
    agent_conversations.session_status,
    agent_conversations.created_at
  into v_id, v_version, v_session_status, v_created_at;

  return query
  select v_id, v_version, v_session_status, v_created_at;
end;
$$;

revoke execute on function public.resume_or_create_agent_conversation(
  text,
  uuid,
  uuid,
  timestamptz,
  uuid
) from public, anon, authenticated;
grant execute on function public.resume_or_create_agent_conversation(
  text,
  uuid,
  uuid,
  timestamptz,
  uuid
) to service_role;

create or replace function public.touch_agent_session(
  conversation_id uuid,
  binding_hash text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.agent_conversations conversation
  set updated_at = now(),
      expires_at = now() + interval '24 hours'
  where conversation.id = touch_agent_session.conversation_id
    and conversation.binding_hash = touch_agent_session.binding_hash
    and conversation.session_status = 'active';

  if not found then
    raise exception using errcode = '02000', message = 'SESSION_NOT_FOUND_OR_EXPIRED';
  end if;
end;
$$;

revoke execute on function public.touch_agent_session(uuid, text)
  from public, anon, authenticated;
grant execute on function public.touch_agent_session(uuid, text)
  to service_role;

create or replace function public.request_agent_conversation_cleanup(
  conversation_id uuid,
  binding_hash text
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.agent_conversations conversation
  set session_status = 'cleanup_pending',
      updated_at = now()
  where conversation.id = request_agent_conversation_cleanup.conversation_id
    and conversation.binding_hash =
      request_agent_conversation_cleanup.binding_hash
    and conversation.session_status = 'active';

  if not found then
    raise exception using errcode = '02000',
      message = 'CONVERSATION_NOT_FOUND_OR_ALREADY_CLEANING';
  end if;
end;
$$;

revoke execute on function public.request_agent_conversation_cleanup(uuid, text)
  from public, anon, authenticated;
grant execute on function public.request_agent_conversation_cleanup(uuid, text)
  to service_role;
