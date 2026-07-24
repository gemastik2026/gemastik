grant select on public.profiles, public.institutions, public.institution_members, public.invitations
  to authenticated;
grant update (display_name) on public.profiles to authenticated;

grant select on public.agents, public.skills, public.skill_fields,
  public.agent_knowledge_scopes, public.skill_mcp_tools, public.agent_test_scenarios,
  public.knowledge_sources, public.agent_versions, public.knowledge_source_revisions,
  public.knowledge_chunks, public.knowledge_jobs, public.mcp_tools,
  public.sandbox_runs, public.audit_events
to authenticated;

grant select (
  id, institution_id, name, endpoint, reference_adapter, auth_type, status, health_metadata,
  discovery_revision, last_checked_at, created_by, created_at, updated_at
) on public.mcp_connections to authenticated;

grant execute on function public.accept_invitation(uuid) to authenticated;
