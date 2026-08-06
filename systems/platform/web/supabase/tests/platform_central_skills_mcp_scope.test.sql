begin;
select plan(43);

select has_column('mcp_connections', 'owner_scope');
select col_not_null('mcp_connections', 'owner_scope');
select col_is_null('mcp_connections', 'institution_id');
select col_type_is('mcp_connections', 'owner_scope', 'public.skill_owner_scope');
select has_column('skill_package_revisions', 'source');
select hasnt_column('skill_package_revisions', 'revision_number');
select has_column('skill_package_files', 'mime_type');
select hasnt_column('skill_package_files', 'package_id');
select has_column('mcp_tools', 'qualified_name');
select col_not_null('mcp_tools', 'qualified_name');
select hasnt_column('mcp_tools', 'institution_id');
select has_index('mcp_tools', 'mcp_tools_active_qualified_name_key');
select has_index('mcp_connections', 'mcp_connections_platform_name_key');
select has_index('mcp_connections', 'mcp_connections_institution_name_key');
select has_trigger('mcp_tools', 'mcp_tools_connection_immutable');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.mcp_connections'::regclass
    and conname = 'mcp_connections_owner_shape_check'
), 'MCP ownership shape is constrained');

select has_function('private', 'assert_resource_admin', array['uuid', 'public.skill_owner_scope', 'uuid']);
select ok(has_function_privilege('service_role', 'private.assert_resource_admin(uuid, public.skill_owner_scope, uuid)', 'EXECUTE'), 'service_role can call the scope authorization helper');
select ok(not has_function_privilege('authenticated', 'private.assert_resource_admin(uuid, public.skill_owner_scope, uuid)', 'EXECUTE'), 'authenticated cannot call the scope authorization helper');

select has_function('public', 'create_mcp_connection', array['uuid', 'text', 'uuid', 'text', 'text', 'text', 'boolean', 'public.mcp_auth_type', 'bytea', 'bytea', 'bytea']);
select has_function('public', 'update_mcp_connection', array['uuid', 'uuid', 'text', 'text', 'boolean', 'public.mcp_auth_type', 'boolean', 'bytea', 'bytea', 'bytea']);
select has_function('public', 'delete_mcp_connection', array['uuid', 'uuid']);
select has_function('public', 'replace_mcp_discovery', array['uuid', 'uuid', 'jsonb', 'jsonb']);
select has_function('public', 'set_mcp_tool_active', array['uuid', 'uuid', 'uuid', 'boolean']);
select has_function('public', 'record_mcp_health', array['uuid', 'uuid', 'public.connection_status', 'jsonb']);
select has_function('public', 'commit_skill_revision', array['uuid', 'text', 'uuid', 'text', 'uuid', 'uuid', 'integer', 'text', 'text', 'text', 'text', 'text', 'jsonb', 'text', 'text', 'jsonb', 'text']);
select has_function('public', 'set_skill_publication', array['uuid', 'uuid', 'integer', 'public.skill_publication_status']);
select has_function('public', 'archive_skill', array['uuid', 'uuid', 'integer']);
select has_function('public', 'restore_skill', array['uuid', 'uuid', 'integer']);
select has_function('public', 'hard_delete_skill', array['uuid', 'uuid', 'integer']);
select has_function('public', 'save_live_agent_config', array['uuid', 'uuid', 'integer', 'text', 'text', 'text', 'text', 'jsonb']);

select ok(has_function_privilege('service_role', 'public.commit_skill_revision(uuid, text, uuid, text, uuid, uuid, integer, text, text, text, text, text, jsonb, text, text, jsonb, text)', 'EXECUTE'), 'service_role can commit a context-derived skill revision');
select ok(not has_function_privilege('authenticated', 'public.commit_skill_revision(uuid, text, uuid, text, uuid, uuid, integer, text, text, text, text, text, jsonb, text, text, jsonb, text)', 'EXECUTE'), 'authenticated cannot commit a context-derived skill revision');
select ok(has_function_privilege('service_role', 'public.save_live_agent_config(uuid, uuid, integer, text, text, text, text, jsonb)', 'EXECUTE'), 'service_role can save target agent config');
select ok(not has_function_privilege('authenticated', 'public.save_live_agent_config(uuid, uuid, integer, text, text, text, text, jsonb)', 'EXECUTE'), 'authenticated cannot save target agent config');
select ok(has_function_privilege('service_role', 'public.set_skill_publication(uuid, uuid, integer, public.skill_publication_status)', 'EXECUTE'), 'service_role can publish a target skill');
select ok(not has_function_privilege('authenticated', 'public.set_skill_publication(uuid, uuid, integer, public.skill_publication_status)', 'EXECUTE'), 'authenticated cannot publish a target skill');
select ok(has_function_privilege('service_role', 'public.archive_skill(uuid, uuid, integer)', 'EXECUTE'), 'service_role can archive a target skill');
select ok(not has_function_privilege('authenticated', 'public.archive_skill(uuid, uuid, integer)', 'EXECUTE'), 'authenticated cannot archive a target skill');
select ok(has_function_privilege('service_role', 'public.restore_skill(uuid, uuid, integer)', 'EXECUTE'), 'service_role can restore a target skill');
select ok(not has_function_privilege('authenticated', 'public.restore_skill(uuid, uuid, integer)', 'EXECUTE'), 'authenticated cannot restore a target skill');
select ok(has_function_privilege('service_role', 'public.hard_delete_skill(uuid, uuid, integer)', 'EXECUTE'), 'service_role can hard-delete a target skill');
select ok(not has_function_privilege('authenticated', 'public.hard_delete_skill(uuid, uuid, integer)', 'EXECUTE'), 'authenticated cannot hard-delete a target skill');

select * from finish();
rollback;
