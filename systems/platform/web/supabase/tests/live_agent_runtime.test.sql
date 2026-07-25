begin;
select plan(8);

-- agent_conversations can have null agent_version_id
select has_column('agent_conversations', 'agent_version_id');
select col_is_nullable('agent_conversations', 'agent_version_id');

-- mcp_tool_access_policies table exists with correct structure
select has_table('mcp_tool_access_policies');
select has_column('mcp_tool_access_policies', 'id');
select has_column('mcp_tool_access_policies', 'institution_id');
select has_column('mcp_tool_access_policies', 'tool_id');
select has_column('mcp_tool_access_policies', 'access_policy');

-- legacy version tables remain immutable
select has_trigger('skill_package_revisions', 'skill_package_revisions_immutable');
select has_trigger('skill_package_files', 'skill_package_files_immutable');

select * from finish();
rollback;
