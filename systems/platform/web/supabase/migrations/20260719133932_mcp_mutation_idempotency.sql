create table public.mcp_mutation_idempotency (
  institution_id uuid not null references public.institutions(id) on delete cascade,
  tool_id uuid not null,
  idempotency_key uuid not null,
  created_at timestamptz not null default now(),
  primary key (institution_id, tool_id, idempotency_key),
  foreign key (tool_id, institution_id) references public.mcp_tools(id, institution_id) on delete cascade
);
alter table public.mcp_mutation_idempotency enable row level security;

create or replace function public.claim_mcp_mutation_idempotency(target_institution_id uuid, target_tool_id uuid, idempotency_key uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.mcp_mutation_idempotency (institution_id, tool_id, idempotency_key)
  values (target_institution_id, target_tool_id, idempotency_key)
  on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.claim_mcp_mutation_idempotency(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_mcp_mutation_idempotency(uuid, uuid, uuid) to service_role;
