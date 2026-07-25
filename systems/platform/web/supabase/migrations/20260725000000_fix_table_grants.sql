-- Re-apply grants that may have been lost or overridden by cloud defaults
grant select on public.profiles to authenticated;
grant select on public.institutions to authenticated;
grant select on public.institution_members to authenticated;
grant select on public.invitations to authenticated;
grant update (display_name) on public.profiles to authenticated;

grant select on public.agents to authenticated;
grant select on public.skills to authenticated;
grant select on public.skill_fields to authenticated;
grant select on public.agent_knowledge_scopes to authenticated;
grant select on public.skill_mcp_tools to authenticated;
grant select on public.agent_test_scenarios to authenticated;
grant select on public.knowledge_sources to authenticated;
grant select on public.agent_versions to authenticated;
grant select on public.knowledge_source_revisions to authenticated;
grant select on public.knowledge_chunks to authenticated;
grant select on public.knowledge_jobs to authenticated;
grant select on public.mcp_tools to authenticated;
grant select on public.sandbox_runs to authenticated;
grant select on public.audit_events to authenticated;

grant select (
  id, institution_id, name, endpoint, reference_adapter, auth_type, status, health_metadata,
  discovery_revision, last_checked_at, created_by, created_at, updated_at
) on public.mcp_connections to authenticated;
