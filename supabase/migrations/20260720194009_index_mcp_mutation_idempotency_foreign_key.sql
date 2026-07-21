-- PostgreSQL does not create an index for the referencing side of a foreign
-- key.  The primary key starts with institution_id, so it cannot efficiently
-- support deletes or joins for the (tool_id, institution_id) foreign key.
create index mcp_mutation_idempotency_tool_institution_idx
  on public.mcp_mutation_idempotency (tool_id, institution_id);
