create index agent_knowledge_scopes_agent_institution_idx
  on public.agent_knowledge_scopes (agent_id, institution_id);
create index agent_knowledge_scopes_skill_institution_idx
  on public.agent_knowledge_scopes (skill_id, institution_id);
create index agent_knowledge_scopes_source_institution_idx
  on public.agent_knowledge_scopes (source_id, institution_id);
create index agent_test_scenarios_agent_institution_idx
  on public.agent_test_scenarios (agent_id, institution_id);
create index agent_test_scenarios_last_run_institution_idx
  on public.agent_test_scenarios (last_run_id, institution_id);
create index agent_versions_agent_institution_idx
  on public.agent_versions (agent_id, institution_id);
create index agent_versions_published_by_idx on public.agent_versions (published_by);
create index agents_active_version_institution_idx
  on public.agents (active_version_id, institution_id);
create index agents_created_by_idx on public.agents (created_by);
create index agents_updated_by_idx on public.agents (updated_by);
create index institutions_created_by_idx on public.institutions (created_by);
create index invitations_accepted_by_idx on public.invitations (accepted_by);
create index invitations_invited_by_idx on public.invitations (invited_by);
create index knowledge_chunks_revision_institution_idx
  on public.knowledge_chunks (revision_id, institution_id);
create index knowledge_chunks_source_institution_idx
  on public.knowledge_chunks (source_id, institution_id);
create index knowledge_jobs_revision_institution_idx
  on public.knowledge_jobs (revision_id, institution_id);
create index knowledge_jobs_source_institution_idx
  on public.knowledge_jobs (source_id, institution_id);
create index knowledge_source_revisions_source_institution_idx
  on public.knowledge_source_revisions (source_id, institution_id);
create index knowledge_sources_active_revision_institution_idx
  on public.knowledge_sources (active_revision_id, institution_id);
create index knowledge_sources_created_by_idx on public.knowledge_sources (created_by);
create index mcp_connections_created_by_idx on public.mcp_connections (created_by);
create index mcp_tools_connection_institution_idx
  on public.mcp_tools (connection_id, institution_id);
create index sandbox_runs_agent_institution_idx
  on public.sandbox_runs (agent_id, institution_id);
create index sandbox_runs_created_by_idx on public.sandbox_runs (created_by);
create index sandbox_runs_scenario_institution_idx
  on public.sandbox_runs (scenario_id, institution_id);
create index sandbox_runs_version_institution_idx
  on public.sandbox_runs (version_id, institution_id);
create index skill_fields_skill_institution_idx
  on public.skill_fields (skill_id, institution_id);
create index skill_mcp_tools_skill_institution_idx
  on public.skill_mcp_tools (skill_id, institution_id);
create index skill_mcp_tools_tool_institution_idx
  on public.skill_mcp_tools (tool_id, institution_id);
create index skills_agent_institution_idx
  on public.skills (agent_id, institution_id);
