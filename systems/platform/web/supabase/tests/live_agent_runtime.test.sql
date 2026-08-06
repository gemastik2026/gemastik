begin;
select plan(33);

-- Exactly one global Agent; no extra Agents or citizen-selected selectors.
select is(
  (select count(*)::int from public.agents),
  1,
  'exactly one global Agent exists'
);
select is(
  (select id::text from public.agents limit 1),
  '00000000-0000-4000-8000-000000000001',
  'the global Agent sentinel id is fixed'
);

-- Owner-scoped runtime aggregation tables exist.
select has_table('public', 'institutions', 'institutions gate runtime eligibility');
select has_table('public', 'mcp_connections', 'connections carry owner and health');
select has_table('public', 'mcp_tools', 'tools are runtime resources');
select has_table('public', 'lightrag_document_mappings', 'serving Knowledge mappings feed citations');
select has_table('public', 'knowledge_sources', 'mapping sources resolve citations');
select has_table('public', 'knowledge_source_revisions', 'mapping revisions resolve citations');

-- Inactive exclusion: institutions.status is mandatory and binary.
select col_not_null('institutions', 'status');
select col_type_is('institutions', 'status', 'public.institution_status');
select is(
  (select count(*)::int
   from pg_enum e join pg_type t on e.enumtypid = t.oid
   where t.typname = 'institution_status'
     and e.enumlabel in ('active', 'inactive')),
  2,
  'institution_status allows exactly active and inactive'
);

-- One-unhealthy-connection isolation: connection health is tracked per row.
select is(
  (select count(*)::int
   from pg_enum e join pg_type t on e.enumtypid = t.oid
   where t.typname = 'connection_status'
     and e.enumlabel = 'healthy'),
  1,
  'connection_status allows healthy'
);
select col_not_null('mcp_connections', 'status');
select col_not_null('mcp_tools', 'is_active');
select col_not_null('mcp_tools', 'connection_id');
select has_trigger('mcp_tools', 'mcp_tools_connection_immutable');

-- Platform + active-institution aggregation: every resource declares an owner.
select col_not_null('skills', 'owner_scope');
select col_not_null('mcp_connections', 'owner_scope');
select col_not_null('knowledge_spaces', 'owner_scope');
select col_type_is('skills', 'owner_scope', 'public.skill_owner_scope');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.skills'::regclass
    and conname = 'skills_owner_shape_check'
), 'skills enforce owner shape');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.mcp_connections'::regclass
    and conname = 'mcp_connections_owner_shape_check'
), 'connections enforce owner shape');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.knowledge_spaces'::regclass
    and conname = 'knowledge_spaces_owner_shape'
), 'spaces enforce owner shape');

-- Conversation/session binding stays on the one global Agent sentinel.
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.skills'::regclass
    and conname = 'skills_global_agent_fkey'
), 'skills attach only to the global Agent');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.agent_conversations'::regclass
    and conname = 'agent_conversations_global_agent_fkey'
), 'conversations bind to the global Agent');

-- Serving citations: mappings require agent, serving state, and a real Space.
select is(
  (select count(*)::int
   from pg_enum e join pg_type t on e.enumtypid = t.oid
   where t.typname = 'lightrag_document_state'
     and e.enumlabel = 'serving'),
  1,
  'lightrag_document_state allows serving'
);
select col_not_null('lightrag_document_mappings', 'state');
select col_not_null('lightrag_document_mappings', 'agent_id');
select col_not_null('lightrag_document_mappings', 'knowledge_space_id');
select col_not_null('knowledge_sources', 'serving_state');
select col_not_null('knowledge_source_revisions', 'serving_state');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.lightrag_document_mappings'::regclass
    and conname = 'lightrag_mappings_source_space_fkey'
), 'mapping sources enforce same-Space identity');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.lightrag_document_mappings'::regclass
    and conname = 'lightrag_mappings_revision_space_fkey'
), 'mapping revisions enforce same-Space identity');

select * from finish();
rollback;
