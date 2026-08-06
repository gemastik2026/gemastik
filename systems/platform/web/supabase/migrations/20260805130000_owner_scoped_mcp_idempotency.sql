-- Task 10: owner-scope the MCP mutation idempotency claim.
--
-- The Task 2 cutover dropped every caller-selected-owner RPC overload but the
-- claim_mcp_mutation_idempotency(target_institution_id, target_tool_id,
-- idempotency_key) signature survived in the live catalog. This forward
-- migration replaces it with the owner-scoped boundary (p_actor_id, p_portal,
-- p_context_institution_id, p_context_institution_slug plus the target tool
-- and idempotency key). The tool's owner is resolved in-DB from its connection
-- and asserted with private.assert_management_target; the claim is recorded
-- against that resolved owner so a browser claim can never choose a target
-- owner.
--
-- The affected table is empty at cutover time (the runbook verifies it) and a
-- tool has exactly one immutable owner via its connection, so the claim is
-- uniquely keyed by (tool_id, idempotency_key). Platform-owned tools store
-- institution_id null.

alter table public.mcp_mutation_idempotency
  drop constraint if exists mcp_mutation_idempotency_pkey,
  alter column institution_id drop not null;

create unique index if not exists mcp_mutation_idempotency_tool_key
  on public.mcp_mutation_idempotency (tool_id, idempotency_key);

-- Keep a covering index for the surviving institution FK after the PK drop.
create index if not exists mcp_mutation_idempotency_institution_idx
  on public.mcp_mutation_idempotency (institution_id);

-- Remove the surviving global-era overload so no caller-selected-owner path
-- remains reachable.
drop function if exists public.claim_mcp_mutation_idempotency(
  target_institution_id uuid, target_tool_id uuid, idempotency_key uuid
);

create or replace function public.claim_mcp_mutation_idempotency(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_target_tool_id uuid,
  p_idempotency_key uuid
) returns boolean
language plpgsql
security definer
set search_path = ''
as $body$
declare
  connection_row public.mcp_connections%rowtype;
begin
  select c.* into connection_row
  from public.mcp_connections c
  join public.mcp_tools t on t.connection_id = c.id
  where t.id = p_target_tool_id;
  if connection_row.id is null then
    raise exception 'MCP_TOOL_NOT_FOUND';
  end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  insert into public.mcp_mutation_idempotency (institution_id, tool_id, idempotency_key)
  values (connection_row.institution_id, p_target_tool_id, p_idempotency_key)
  on conflict do nothing;
  return found;
end;
$body$;

revoke all on function public.claim_mcp_mutation_idempotency(uuid, text, uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_mcp_mutation_idempotency(uuid, text, uuid, text, uuid, uuid) to service_role;
