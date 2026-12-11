-- Conversation-level service plan for multi-need (petugas virtual) flows.
--
-- A plan records only public service identity, order, step status, and
-- operation references. It never copies NIK, document contents, or form
-- values. The registry still permits at most one active service and one
-- pending offer per conversation.

create table if not exists public.agent_service_plan_items (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null
    references public.agent_conversations(id) on delete cascade,
  skill_id uuid not null,
  position integer not null,
  service_name text not null,
  institution_name text not null,
  status text not null default 'planned',
  draft_operation_id uuid,
  evidence_operation_id uuid,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint agent_service_plan_items_position_check check (position >= 0),
  constraint agent_service_plan_items_status_check
    check (status in ('planned', 'offered', 'active', 'completed', 'skipped', 'unavailable')),
  constraint agent_service_plan_items_conversation_skill_key
    unique (conversation_id, skill_id)
);

create index if not exists agent_service_plan_items_order_idx
  on public.agent_service_plan_items (conversation_id, position);

-- Replace the planned order. Active and completed items keep their status and
-- operation references; items the citizen removed are deleted unless they are
-- already active or completed. Every service is revalidated by the caller
-- before this function runs.
create or replace function public.replace_agent_service_plan(
  p_conversation_id uuid,
  p_items jsonb
) returns setof public.agent_service_plan_items
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_ids uuid[];
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) < 2
     or jsonb_array_length(p_items) > 8 then
    raise exception 'SERVICE_PLAN_INVALID';
  end if;

  select array_agg((item->>'skillId')::uuid order by (item->>'position')::integer)
    into v_ids
    from jsonb_array_elements(p_items) item;

  if v_ids is null or array_position(v_ids, null) is not null then
    raise exception 'SERVICE_PLAN_INVALID';
  end if;

  delete from public.agent_service_plan_items
   where conversation_id = p_conversation_id
     and not (skill_id = any(v_ids))
     and status not in ('active', 'completed');

  insert into public.agent_service_plan_items (
    conversation_id, skill_id, position, service_name, institution_name, status
  )
  select p_conversation_id,
         (item->>'skillId')::uuid,
         (item->>'position')::integer,
         item->>'serviceName',
         item->>'institutionName',
         'planned'
    from jsonb_array_elements(p_items) item
  on conflict (conversation_id, skill_id) do update set
    position = excluded.position,
    service_name = excluded.service_name,
    institution_name = excluded.institution_name,
    updated_at = now();

  return query
    select * from public.agent_service_plan_items
     where conversation_id = p_conversation_id
     order by position, created_at;
end;
$$;

create or replace function public.set_agent_service_plan_status(
  p_conversation_id uuid,
  p_skill_id uuid,
  p_status text,
  p_operation_id uuid default null,
  p_operation_kind text default null
) returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if p_status not in ('planned', 'offered', 'active', 'completed', 'skipped', 'unavailable') then
    raise exception 'SERVICE_PLAN_STATUS_INVALID';
  end if;
  if p_operation_kind is not null and p_operation_kind not in ('draft', 'evidence') then
    raise exception 'SERVICE_PLAN_REFERENCE_INVALID';
  end if;

  update public.agent_service_plan_items
     set status = p_status,
         draft_operation_id = case
           when p_operation_kind = 'draft' then p_operation_id
           else draft_operation_id
         end,
         evidence_operation_id = case
           when p_operation_kind = 'evidence' then p_operation_id
           else evidence_operation_id
         end,
         updated_at = now()
   where conversation_id = p_conversation_id
     and skill_id = p_skill_id;
end;
$$;
