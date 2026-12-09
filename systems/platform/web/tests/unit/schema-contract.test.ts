// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function foundationSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_platform_foundation.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function foreignKeyIndexesSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_foreign_key_indexes.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function policyPrivilegeFixSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_policy_privilege_and_lease_fix.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function invitationReliabilitySql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs
        .readdirSync(directory)
        .find((name) => name.endsWith("_invitation_delivery_reliability.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function mcpIdempotencyIndexSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs
        .readdirSync(directory)
        .find((name) => name.endsWith("_index_mcp_mutation_idempotency_foreign_key.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function removeManagementSandboxSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_remove_management_sandbox.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function singleActiveInstitutionMembershipSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs
        .readdirSync(directory)
        .find((name) => name.endsWith("_single_active_institution_membership.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function removeInvitationsSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_remove_invitations_and_email.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

describe("platform schema", () => {
  it("defines every required domain table with tenant columns", () => {
    const sql = foundationSql();
    const tenantTables = [
      "institution_members",
      "invitations",
      "agents",
      "skills",
      "skill_fields",
      "agent_knowledge_scopes",
      "agent_test_scenarios",
      "agent_versions",
      "knowledge_sources",
      "knowledge_source_revisions",
      "knowledge_chunks",
      "knowledge_jobs",
      "mcp_connections",
      "mcp_tools",
      "sandbox_runs",
      "audit_events",
    ];
    for (const table of tenantTables) {
      expect(sql).toContain(`create table public.${table}`);
      const body = sql.split(`create table public.${table}`)[1]?.split(");")[0];
      expect(body, table).toContain("institution_id uuid not null");
    }
  });

  it("clean-cuts the management Sandbox schema and scenario RPC arguments", () => {
    const sql = removeManagementSandboxSql();
    expect(sql).toMatch(
      /alter table public\.agent_test_scenarios\s+drop constraint if exists agent_test_scenarios_last_run_fk/,
    );
    expect(sql).toContain("drop table if exists public.sandbox_runs");
    expect(sql).toContain("drop table if exists public.agent_test_scenarios");
    expect(sql).toContain("drop type if exists public.run_status");
    expect(sql).toContain("drop type if exists public.run_target");
    expect(sql).not.toContain("p_scenarios");
  });

  it("locks vector size and creates a private knowledge bucket", () => {
    const sql = foundationSql();
    expect(sql).toContain("embedding extensions.vector(768) not null");
    expect(sql).toContain("values ('knowledge-files', 'knowledge-files', false");
  });

  it("does not grant tenant tables before RLS exists", () => {
    const sql = foundationSql();
    expect(sql).toContain("revoke all on all tables in schema public from anon, authenticated;");
  });

  it("adds covering indexes for every remaining foreign key", () => {
    const sql = foreignKeyIndexesSql();
    for (const index of [
      "agent_knowledge_scopes_agent_institution_idx",
      "agent_knowledge_scopes_skill_institution_idx",
      "agent_knowledge_scopes_source_institution_idx",
      "agent_test_scenarios_agent_institution_idx",
      "agent_test_scenarios_last_run_institution_idx",
      "agent_versions_agent_institution_idx",
      "agent_versions_published_by_idx",
      "agents_active_version_institution_idx",
      "agents_created_by_idx",
      "agents_updated_by_idx",
      "institutions_created_by_idx",
      "invitations_accepted_by_idx",
      "invitations_invited_by_idx",
      "knowledge_chunks_revision_institution_idx",
      "knowledge_chunks_source_institution_idx",
      "knowledge_jobs_revision_institution_idx",
      "knowledge_jobs_source_institution_idx",
      "knowledge_source_revisions_source_institution_idx",
      "knowledge_sources_active_revision_institution_idx",
      "knowledge_sources_created_by_idx",
      "mcp_connections_created_by_idx",
      "mcp_tools_connection_institution_idx",
      "sandbox_runs_agent_institution_idx",
      "sandbox_runs_created_by_idx",
      "sandbox_runs_scenario_institution_idx",
      "sandbox_runs_version_institution_idx",
      "skill_fields_skill_institution_idx",
      "skills_agent_institution_idx",
    ]) {
      expect(sql).toContain(`create index ${index}`);
    }
  });

  it("covers the MCP mutation idempotency composite foreign key", () => {
    expect(mcpIdempotencyIndexSql()).toContain(
      "on public.mcp_mutation_idempotency (tool_id, institution_id);",
    );
  });

  it("permits authenticated RLS helpers without exposing other private routines", () => {
    const sql = policyPrivilegeFixSql();
    expect(sql).toContain("grant usage on schema private to authenticated;");
    expect(sql).toContain(
      "grant execute on function private.is_platform_admin() to authenticated;",
    );
    expect(sql).toContain(
      "grant execute on function private.is_active_institution_member(uuid) to authenticated;",
    );
  });

  it("rejects expired leases when a worker reports a failed knowledge job", () => {
    const sql = policyPrivilegeFixSql();
    expect(sql).toContain("or job.lease_expires_at <= now()");
    expect(sql).toContain("raise exception 'invalid or expired lease';");
  });

  it("limits null audit scope to failed platform institution creation", () => {
    const sql = invitationReliabilitySql();
    expect(sql).toContain("constraint audit_events_institution_scope_check");
    expect(sql).toContain("action = 'institution.created'");
    expect(sql).toContain("result = 'failure'");
    expect(sql).toContain("object_type = 'institution'");
  });

  it("enforces one active institution membership per account", () => {
    const sql = singleActiveInstitutionMembershipSql();
    expect(sql).toContain(
      "create unique index if not exists institution_members_one_active_user_idx",
    );
    expect(sql).toContain("row_number() over");
    expect(sql).toContain("create or replace function public.accept_invitation");
    expect(sql).toContain("account already assigned to an active institution");
  });
});

describe("invitation retirement migration", () => {
  it("revokes pending history, drops tokens and invitation functions, and closes app access", () => {
    const sql = removeInvitationsSql();
    expect(sql).toContain("set status = 'revoked'");
    expect(sql).toContain("drop column if exists token_hash");
    expect(sql).toContain("drop function if exists public.create_pending_invitation");
    expect(sql).toContain("drop function if exists public.mark_invitation_email_sent");
    expect(sql).toContain("drop function if exists public.revoke_undelivered_invitation");
    expect(sql).toContain("drop function if exists public.accept_invitation");
    expect(sql).toContain("drop policy if exists invitations_select_platform");
    expect(sql).toContain(
      "revoke all on table public.invitations from public, anon, authenticated",
    );
  });
});

function unifiedSkillLifecycleSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_unified_skill_lifecycle.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

describe("unified skill lifecycle migration", () => {
  it("defines the publication_status enum", () => {
    expect(unifiedSkillLifecycleSql()).toContain(
      "create type public.skill_publication_status as enum",
    );
  });

  it("adds lifecycle columns to skills", () => {
    const sql = unifiedSkillLifecycleSql();
    expect(sql).toContain("add column publication_status");
    expect(sql).toContain("add column archived_at");
    expect(sql).toContain("add column lock_version");
  });

  it("backfills existing skills", () => {
    expect(unifiedSkillLifecycleSql()).toContain("update public.skills\nset publication_status");
  });

  it("creates lifecyle indexes", () => {
    const sql = unifiedSkillLifecycleSql();
    expect(sql).toContain("create index skills_institution_lifecycle_idx");
    expect(sql).toContain("create index skills_agent_runtime_idx");
  });

  it("creates immutable triggers", () => {
    const sql = unifiedSkillLifecycleSql();
    expect(sql).toContain("reject_skill_package_update");
    expect(sql).toContain("create trigger skill_package_revisions_immutable");
    expect(sql).toContain("create trigger skill_package_files_immutable");
  });

  it("defines all lifecycle RPCs", () => {
    const sql = unifiedSkillLifecycleSql();
    expect(sql).toContain("create or replace function public.commit_skill_revision");
    expect(sql).toContain("create or replace function public.save_live_agent_config");
    expect(sql).toContain("create or replace function public.set_skill_publication");
    expect(sql).toContain("create or replace function public.archive_skill");
    expect(sql).toContain("create or replace function public.restore_skill");
    expect(sql).toContain("create or replace function public.hard_delete_skill");
  });

  it("grants execute to service_role only", () => {
    const sql = unifiedSkillLifecycleSql();
    expect(sql).toContain(
      "revoke execute on function public.commit_skill_revision from public, anon, authenticated",
    );
    expect(sql).toContain("grant execute on function public.commit_skill_revision to service_role");
  });
});

function centralScopeSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs
        .readdirSync(directory)
        .find((name) => name.endsWith("_platform_central_skills_mcp_scope.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

describe("platform central skills and MCP scope migration", () => {
  it("adds owner_scope to mcp_connections", () => {
    expect(centralScopeSql()).toContain(
      "add column if not exists owner_scope public.skill_owner_scope",
    );
  });

  it("makes mcp_connections.institution_id nullable", () => {
    expect(centralScopeSql()).toContain("alter column institution_id drop not null");
  });

  it("adds qualified_name to mcp_tools and removes institution_id", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("add column if not exists qualified_name text");
    expect(sql).toContain("drop column institution_id");
  });

  it("creates ownership shape check constraint", () => {
    expect(centralScopeSql()).toContain("mcp_connections_owner_shape_check");
    expect(centralScopeSql()).toContain("owner_scope = 'platform' and institution_id is null");
    expect(centralScopeSql()).toContain(
      "owner_scope = 'institution' and institution_id is not null",
    );
  });

  it("creates unique partial indexes for qualified names and connection names", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("mcp_tools_active_qualified_name_key");
    expect(sql).toContain("mcp_connections_platform_name_key");
    expect(sql).toContain("mcp_connections_institution_name_key");
  });

  it("creates reject_mcp_tool_connection_move trigger", () => {
    expect(centralScopeSql()).toContain("create trigger mcp_tools_connection_immutable");
    expect(centralScopeSql()).toContain("MCP_TOOL_CONNECTION_IMMUTABLE");
  });

  it("creates private.assert_resource_admin authorization helper", () => {
    expect(centralScopeSql()).toContain("create or replace function private.assert_resource_admin");
  });

  it("rewrites scope into Skill lifecycle RPC signatures", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("p_owner_scope public.skill_owner_scope");
    expect(sql).toContain("create or replace function public.commit_skill_revision");
    expect(sql).toContain("create or replace function public.set_skill_publication");
    expect(sql).toContain("create or replace function public.archive_skill");
    expect(sql).toContain("create or replace function public.restore_skill");
    expect(sql).toContain("create or replace function public.hard_delete_skill");
    expect(sql).toContain("create or replace function public.save_live_agent_config");
  });

  it("defines MCP lifecycle RPCs with scope authorization", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("create or replace function public.create_mcp_connection");
    expect(sql).toContain("create or replace function public.update_mcp_connection");
    expect(sql).toContain("create or replace function public.delete_mcp_connection");
    expect(sql).toContain("create or replace function public.replace_mcp_discovery");
    expect(sql).toContain("create or replace function public.set_mcp_tool_active");
    expect(sql).toContain("create or replace function public.record_mcp_health");
  });

  it("calls assert_resource_admin in every scope RPC", () => {
    const sql = centralScopeSql();
    const occurrences = sql.match(/private\.assert_resource_admin/g)?.length ?? 0;
    expect(occurrences).toBeGreaterThanOrEqual(8);
  });

  it("adds RLS policies for platform and institution scoped rows", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("mcp_connections_platform_select");
    expect(sql).toContain("mcp_connections_institution_select");
    expect(sql).toContain("mcp_tools_platform_select");
    expect(sql).toContain("mcp_tools_institution_select");
  });

  it("adds Storage policies for skill-packages bucket", () => {
    expect(centralScopeSql()).toContain("skill_packages_platform_all");
    expect(centralScopeSql()).toContain("skill_packages_institution_all");
  });

  it("relaxes audit_events null institution_id for platform operations", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("drop constraint if exists audit_events_institution_scope_check");
    expect(sql).toContain("metadata ? 'owner_scope'");
  });

  it("reserves 'platform' from institution slugs", () => {
    expect(centralScopeSql()).toContain("institutions_slug_platform_reserved");
    expect(centralScopeSql()).toContain("slug::text <> 'platform'");
  });

  it("adds institution slug update trigger for qualified names", () => {
    expect(centralScopeSql()).toContain("institutions_slug_update_mcp_tools");
    expect(centralScopeSql()).toContain("recompute_mcp_tool_qualified_names");
  });

  it("drops composite FK and replaces with simple FK", () => {
    const sql = centralScopeSql();
    expect(sql).toContain("drop constraint if exists mcp_tools_connection_id_institution_id_fkey");
    expect(sql).toContain("add constraint mcp_tools_connection_id_fkey");
  });
});
