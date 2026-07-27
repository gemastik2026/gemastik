begin;
select plan(31);

-- Schema: mcp_connections ownership columns
select has_column('public', 'mcp_connections', 'owner_scope');
select col_not_null('public', 'mcp_connections', 'owner_scope');
select col_is_null('public', 'mcp_connections', 'institution_id');

select col_type_is('public', 'mcp_connections', 'owner_scope', 'public.skill_owner_scope');

-- Schema: mcp_tools qualified_name (no more institution_id)
select has_column('public', 'mcp_tools', 'qualified_name');
select col_not_null('public', 'mcp_tools', 'qualified_name');
select hasnt_column('public', 'mcp_tools', 'institution_id');

-- Unique indexes
select has_index('public', 'mcp_tools', 'mcp_tools_active_qualified_name_key');
select has_index('public', 'mcp_connections', 'mcp_connections_platform_name_key');
select has_index('public', 'mcp_connections', 'mcp_connections_institution_name_key');

-- Immutable connection_id trigger
select has_trigger('public', 'mcp_tools', 'mcp_tools_connection_immutable');

-- Ownership shape constraints
select lives_ok(
  $$insert into public.mcp_connections
    (id, owner_scope, institution_id, name, endpoint, created_by)
    values (
      '10000000-0000-4000-8000-000000000001',
      'platform', null, 'Platform MCP', 'https://example.invalid/mcp',
      '00000000-0000-4000-8000-000000000001'
    )$$,
  'platform MCP permits null institution'
);

select throws_ok(
  $$insert into public.mcp_connections
    (owner_scope, institution_id, name, endpoint, created_by)
    values (
      'platform', '00000000-0000-4000-8000-000000000002',
      'Invalid platform MCP', 'https://example.invalid/mcp',
      '00000000-0000-4000-8000-000000000001'
    )$$,
  '23514', null,
  'platform MCP rejects institution ownership'
);

select throws_ok(
  $$insert into public.mcp_connections
    (owner_scope, institution_id, name, endpoint, created_by)
    values (
      'institution', null, 'Invalid institution MCP',
      'https://example.invalid/mcp',
      '00000000-0000-4000-8000-000000000001'
    )$$,
  '23514', null,
  'institution MCP requires institution ownership'
);

-- connection_id is immutable after insert
select throws_ok(
  $$update public.mcp_tools
    set connection_id = '20000000-0000-4000-8000-000000000002'
    where id = '00000000-0000-4000-8000-000000000010'$$,
  'P0001', 'MCP_TOOL_CONNECTION_IMMUTABLE',
  'move to another connection is rejected'
);

-- Fixture: a second connection for collision test
select lives_ok(
  $$insert into public.mcp_connections
    (id, owner_scope, institution_id, name, endpoint, created_by)
    values (
      '10000000-0000-4000-8000-000000000002',
      'platform', null, 'Platform MCP 2', 'https://example.invalid/mcp2',
      '00000000-0000-4000-8000-000000000001'
    )$$,
  'second platform connection created for collision fixture'
);

-- Active qualified names are globally unique
select throws_ok(
  $$insert into public.mcp_tools
    (connection_id, name, qualified_name, input_schema,
     capability_metadata, discovery_revision, is_active)
    values
      ('10000000-0000-4000-8000-000000000001',
       'search', 'platform/search', '{}'::jsonb, '{}'::jsonb, 1, true),
      ('10000000-0000-4000-8000-000000000002',
       'search', 'platform/search', '{}'::jsonb, '{}'::jsonb, 1, true)$$,
  '23505', null,
  'active qualified names are globally unique'
);

-- Valid platform MCP connection
select lives_ok(
  $$insert into public.mcp_connections
    (id, owner_scope, institution_id, name, endpoint, created_by)
    values (
      '20000000-0000-4000-8000-000000000002',
      'institution', '00000000-0000-4000-8000-000000000002',
      'Institution MCP', 'https://example.invalid/mcp',
      '00000000-0000-4000-8000-000000000001'
    )$$,
  'institution MCP permits valid institution'
);

-- Authorization helper exists
select has_function('private', 'assert_resource_admin',
  array['uuid', 'public.skill_owner_scope', 'uuid']);

-- Lifecycle RPCs with scope signatures
select has_function('public', 'create_mcp_connection',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'text', 'text', 'boolean', 'public.mcp_auth_type', 'bytea', 'bytea', 'bytea']);

select has_function('public', 'update_mcp_connection',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'text', 'text', 'boolean', 'public.mcp_auth_type', 'boolean', 'bytea', 'bytea', 'bytea']);

select has_function('public', 'delete_mcp_connection',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid']);

select has_function('public', 'replace_mcp_discovery',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'jsonb', 'jsonb']);

select has_function('public', 'set_mcp_tool_active',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'uuid', 'boolean']);

select has_function('public', 'record_mcp_health',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'public.connection_status', 'jsonb']);

-- Skill lifecycle RPCs accept scope params
select has_function('public', 'commit_skill_revision',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'uuid', 'integer', 'text', 'text', 'text', 'text', 'text', 'jsonb', 'text', 'text', 'jsonb', 'text']);

select has_function('public', 'set_skill_publication',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'integer', 'public.skill_publication_status']);

select has_function('public', 'archive_skill',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'integer']);

select has_function('public', 'restore_skill',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'integer']);

select has_function('public', 'hard_delete_skill',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'integer']);

select has_function('public', 'save_live_agent_config',
  array['uuid', 'public.skill_owner_scope', 'uuid', 'uuid', 'integer', 'text', 'text', 'text', 'text', 'jsonb']);



select * from finish();
rollback;
