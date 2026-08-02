-- Restore authenticated management reads after 20260725140000_session_attachment_hub
-- revoked all public-table grants without re-granting the base tenant metadata.
-- The authenticated role needs SELECT on these tables to evaluate the storage
-- policies (the knowledge-files tenant subquery) and to read management metadata.

grant select on public.profiles, public.institutions, public.institution_members, public.invitations
  to authenticated;
grant update (display_name) on public.profiles to authenticated;

grant select on public.agents, public.skills, public.skill_fields,
  public.agent_test_scenarios,
  public.knowledge_sources, public.agent_versions, public.knowledge_source_revisions,
  public.knowledge_chunks, public.knowledge_jobs, public.mcp_tools,
  public.sandbox_runs, public.audit_events
to authenticated;

grant select (
  id, institution_id, name, endpoint, reference_adapter, auth_type, status, health_metadata,
  discovery_revision, last_checked_at, created_by, created_at, updated_at, owner_scope
) on public.mcp_connections to authenticated;
