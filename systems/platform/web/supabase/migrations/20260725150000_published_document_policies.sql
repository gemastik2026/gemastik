-- ============================================================
-- Migration: Published document policy mappings & snapshot v5
-- ============================================================

-- ============================================================
-- Table: mcp_document_policy_mappings
-- Stores document policy metadata extracted from MCP tool
-- discovery metadata (tool._meta["gov.gemastik/documentPolicy"])
-- ============================================================
create table public.mcp_document_policy_mappings (
  id uuid default gen_random_uuid() primary key,
  institution_id uuid not null references public.institutions(id) on delete cascade,
  tool_id uuid not null references public.mcp_tools(id) on delete cascade,
  operation text not null check (char_length(operation) between 1 and 120),
  document_policy jsonb not null,
  created_at timestamptz not null default now(),
  unique(institution_id, tool_id, operation)
);

create index mcp_document_policy_mappings_institution_id_idx
  on public.mcp_document_policy_mappings(institution_id);
create index mcp_document_policy_mappings_tool_id_idx
  on public.mcp_document_policy_mappings(tool_id);

-- Service role can read mappings for publication checks
grant select on public.mcp_document_policy_mappings to service_role;

alter table public.mcp_document_policy_mappings enable row level security;
