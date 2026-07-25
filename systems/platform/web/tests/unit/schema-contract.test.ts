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
    ? fs.readdirSync(directory).find((name) => name.endsWith("_invitation_delivery_reliability.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

function mcpIdempotencyIndexSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs.existsSync(directory)
    ? fs.readdirSync(directory).find((name) => name.endsWith("_index_mcp_mutation_idempotency_foreign_key.sql"))
    : undefined;
  expect(filename).toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

describe("platform schema", () => {
  it("defines every required domain table with tenant columns", () => {
    const sql = foundationSql();
    const tenantTables = [
      "institution_members", "invitations", "agents", "skills", "skill_fields",
      "agent_knowledge_scopes", "agent_test_scenarios",
      "agent_versions", "knowledge_sources", "knowledge_source_revisions",
      "knowledge_chunks", "knowledge_jobs", "mcp_connections", "mcp_tools",
      "sandbox_runs", "audit_events",
    ];
    for (const table of tenantTables) {
      expect(sql).toContain(`create table public.${table}`);
      const body = sql.split(`create table public.${table}`)[1]?.split(");")[0];
      expect(body, table).toContain("institution_id uuid not null");
    }
  });

  it("locks vector size and creates a private knowledge bucket", () => {
    const sql = foundationSql();
    expect(sql).toContain("embedding vector(768) not null");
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
    expect(sql).toContain("grant execute on function private.is_platform_admin() to authenticated;");
    expect(sql).toContain("grant execute on function private.is_active_institution_member(uuid) to authenticated;");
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
    expect(unifiedSkillLifecycleSql()).toContain("create type public.skill_publication_status as enum");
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
    expect(sql).toContain("revoke execute on function public.commit_skill_revision from public, anon, authenticated");
    expect(sql).toContain("grant execute on function public.commit_skill_revision to service_role");
  });
});
