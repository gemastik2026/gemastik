create table public.mcp_tool_access_policies (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  tool_id uuid not null references public.mcp_tools(id) on delete cascade,
  access_policy jsonb not null check (jsonb_typeof(access_policy) = 'object'),
  created_at timestamptz not null default now(),
  unique (institution_id, tool_id)
);

create index mcp_tool_access_policies_institution_idx
  on public.mcp_tool_access_policies (institution_id);

create index mcp_tool_access_policies_tool_idx
  on public.mcp_tool_access_policies (tool_id);

alter table public.mcp_tool_access_policies enable row level security;

revoke all on public.mcp_tool_access_policies from public, anon, authenticated;
grant select, insert, update, delete on public.mcp_tool_access_policies to service_role;

alter table public.agent_conversations
  alter column agent_version_id drop not null;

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

  update public.agent_conversations conversation
  set session_status = 'cleanup_pending', updated_at = now()
  where conversation.binding_hash = resume_or_create_agent_conversation.binding_hash
    and conversation.session_status = 'active'
    and conversation.expires_at <= now()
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

revoke execute on function public.resume_or_create_agent_conversation(text, uuid, uuid, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.resume_or_create_agent_conversation(text, uuid, uuid, timestamptz, uuid)
  to service_role;
