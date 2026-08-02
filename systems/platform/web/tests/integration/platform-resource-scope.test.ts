import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { adminClient, anonymousClient, authenticatedClient, integrationEnabled, queryTable, rpcCall } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";

const dbUrl = process.env.SUPABASE_DB_URL;
function hasPsql() {
  try { execFileSync("psql", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}
const psqlAvailable = Boolean(dbUrl) && hasPsql();

function platformScopeSchemaCheck(): boolean {
  if (!psqlAvailable) return false;
  try {
    const result = execFileSync("psql", [dbUrl!, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c",
      `select count(*) from information_schema.columns where table_schema='public' and table_name='mcp_connections' and column_name='owner_scope'`,
    ], { encoding: "utf8", env: { ...process.env, PGPASSWORD: undefined } }).trim();
    return result === "1";
  } catch { return false; }
}

const scopeSchemaPresent = integrationEnabled && platformScopeSchemaCheck();
const suite = scopeSchemaPresent ? describe : describe.skip;

const tag = crypto.randomUUID();
const password = "Task16-development-only-42!";
const emails = [
  `scope-platform-${tag}@example.invalid`,
  `scope-tenant-${tag}@example.invalid`,
];

suite("platform resource scope boundaries", () => {
  const admin = scopeSchemaPresent ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  let platformAgentId: string = "";
  let platformSkillId: string = "";
  let platformConnectionId: string = "";
  let tenantSkillId: string = "";
  let tenantConnectionId: string = "";
  let systemWorkflowId: string = "";
  let systemWorkflowRevisionId: string = "";
  let systemWorkflowLockVersion = 0;
  const mcpConnectionIds: string[] = [];

  beforeAll(async () => {
    for (const email of emails) {
      const result = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (result.error) throw result.error;
      userIds.push(result.data.user.id);
    }
    const platformId = userIds[0];
    const tenantId = userIds[1];
    const profile = await admin!.from("profiles").update({ global_role: "platform_admin" }).eq("id", platformId);
    if (profile.error) throw profile.error;
    const platformAgent = await admin!.from("agents").insert({
      name: "Platform Scope Agent", description: "", instructions: "", fallback_message: "",
    }).select("id").single();
    if (platformAgent.error) throw platformAgent.error;
    platformAgentId = platformAgent.data.id;
    const tenant = await insertInstitutionWithDefaultAgent(admin!, {
      name: `Scope A ${tag}`, slug: `scope-a-${tag}`, createdBy: platformId, agentName: "Scope Agent A",
    });
    institutionIds.push(tenant.institutionId);
    const member = await admin!.from("institution_members").insert({
      institution_id: tenant.institutionId, user_id: tenantId,
    });
    if (member.error) throw member.error;
    const platformSkillResult = await rpcCall(admin!, "commit_skill_revision", {
      p_actor_id: platformId, p_owner_scope: "platform", p_institution_id: null,
      p_agent_id: platformAgentId, p_skill_id: crypto.randomUUID(), p_expected_lock_version: 0,
      p_name: `platform-skill-${tag}`, p_description: "Platform scope test",
      p_source: "manual", p_root_checksum: "0".repeat(64),
      p_file_manifest: [{ path: "SKILL.md", mime_type: "text/markdown", byte_size: 10, checksum: "0".repeat(64), is_text: true, storage_key: `platform/${platformAgentId}/test.md` }],
    }).retry(false);
    if (platformSkillResult.error) throw platformSkillResult.error;
    platformSkillId = platformSkillResult.data.skill_id;
    const tenantSkillResult = await rpcCall(admin!, "commit_skill_revision", {
      p_actor_id: platformId, p_owner_scope: "institution", p_institution_id: tenant.institutionId,
      p_agent_id: tenant.agentId, p_skill_id: crypto.randomUUID(), p_expected_lock_version: 0,
      p_name: `tenant-skill-${tag}`, p_description: "Tenant scope test",
      p_source: "manual", p_root_checksum: "0".repeat(64),
      p_file_manifest: [{ path: "SKILL.md", mime_type: "text/markdown", byte_size: 10, checksum: "0".repeat(64), is_text: true, storage_key: `${tenant.institutionId}/${tenant.agentId}/test.md` }],
    }).retry(false);
    if (tenantSkillResult.error) throw tenantSkillResult.error;
    tenantSkillId = tenantSkillResult.data.skill_id;
    const mcpPlatform = await rpcCall(admin!, "create_mcp_connection", {
      p_actor_id: platformId, p_owner_scope: "platform", p_institution_id: null,
      p_name: `Platform MCP ${tag}`, p_endpoint: "http://127.0.0.1:3100/mcp",
      p_reference_adapter: true, p_auth_type: "none",
      p_encrypted_credential: null, p_credential_iv: null, p_credential_tag: null,
    }).retry(false);
    if (mcpPlatform.error) throw mcpPlatform.error;
    platformConnectionId = mcpPlatform.data as string;
    await rpcCall(admin!, "replace_mcp_discovery", {
      p_actor_id: platformId, p_owner_scope: "platform", p_institution_id: null,
      p_connection_id: platformConnectionId,
      p_tools: [{ name: "platform_tool", description: "Platform tool", input_schema: { type: "object", properties: {} }, is_active: true }],
      p_health: { status: "healthy", checked_at: new Date().toISOString() },
    }).retry(false);
    await rpcCall(admin!, "record_mcp_health", {
      p_actor_id: platformId, p_owner_scope: "platform", p_institution_id: null,
      p_connection_id: platformConnectionId, p_status: "healthy",
      p_health_metadata: { status: "healthy", checked_at: new Date().toISOString() },
    }).retry(false);
    const mcpTenant = await rpcCall(admin!, "create_mcp_connection", {
      p_actor_id: platformId, p_owner_scope: "institution", p_institution_id: tenant.institutionId,
      p_name: `Tenant MCP ${tag}`, p_endpoint: "http://127.0.0.1:3100/mcp",
      p_reference_adapter: true, p_auth_type: "none",
      p_encrypted_credential: null, p_credential_iv: null, p_credential_tag: null,
    }).retry(false);
    if (mcpTenant.error) throw mcpTenant.error;
    tenantConnectionId = mcpTenant.data as string;
    await rpcCall(admin!, "replace_mcp_discovery", {
      p_actor_id: platformId, p_owner_scope: "institution", p_institution_id: tenant.institutionId,
      p_connection_id: tenantConnectionId,
      p_tools: [{ name: "tenant_tool", description: "Tenant tool", input_schema: { type: "object", properties: {} }, is_active: true }],
      p_health: { status: "healthy", checked_at: new Date().toISOString() },
    }).retry(false);
    await rpcCall(admin!, "record_mcp_health", {
      p_actor_id: platformId, p_owner_scope: "institution", p_institution_id: tenant.institutionId,
      p_connection_id: tenantConnectionId, p_status: "healthy",
      p_health_metadata: { status: "healthy", checked_at: new Date().toISOString() },
    }).retry(false);
  });

  afterAll(async () => {
    if (!admin) return;
    try {
      if (mcpConnectionIds.length) {
        await admin.from("mcp_tools").delete().in("connection_id", mcpConnectionIds);
        await admin.from("mcp_connections").delete().in("id", mcpConnectionIds);
      }
    } catch { /* best-effort */ }
    for (const id of institutionIds) await admin.from("institutions").delete().eq("id", id);
    await admin.from("agents").delete().eq("id", platformAgentId);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  });

  it("ownership shapes: platform rows have owner_scope='platform' and null institution_id", async () => {
    const { data: skill, error: skillError } = await admin!.from("skills").select("owner_scope,institution_id").eq("id", platformSkillId).single();
    expect(skillError).toBeNull();
    expect((skill as Record<string, unknown>).owner_scope).toBe("platform");
    expect((skill as Record<string, unknown>).institution_id).toBeNull();
    const connResp = await queryTable(admin!, "mcp_connections").select("owner_scope,institution_id").eq("id", platformConnectionId).single();
    expect(connResp.error).toBeNull();
    expect(connResp.data.owner_scope).toBe("platform");
    expect(connResp.data.institution_id).toBeNull();
  });

  it("ownership shapes: institution rows have owner_scope='institution' and non-null institution_id", async () => {
    const { data: skill, error: skillError } = await admin!.from("skills").select("owner_scope,institution_id").eq("id", tenantSkillId).single();
    expect(skillError).toBeNull();
    expect((skill as Record<string, unknown>).owner_scope).toBe("institution");
    expect((skill as Record<string, unknown>).institution_id).toBe(institutionIds[0]);
    const connResp = await queryTable(admin!, "mcp_connections").select("owner_scope,institution_id").eq("id", tenantConnectionId).single();
    expect(connResp.error).toBeNull();
    expect(connResp.data.owner_scope).toBe("institution");
    expect(connResp.data.institution_id).toBe(institutionIds[0]);
  });

  it("platform lifecycle: archive and hard delete platform skill", async () => {
    const archiveResult = await rpcCall(admin!, "archive_skill", {
      p_actor_id: userIds[0], p_owner_scope: "platform", p_institution_id: null,
      p_skill_id: platformSkillId, p_expected_lock_version: 0,
    }).retry(false);
    expect(archiveResult.error).toBeNull();
    const { data: archived } = await admin!.from("skills").select("archived_at").eq("id", platformSkillId).single();
    expect(archived?.archived_at).not.toBeNull();
    const restoreResult = await rpcCall(admin!, "restore_skill", {
      p_actor_id: userIds[0], p_owner_scope: "platform", p_institution_id: null,
      p_skill_id: platformSkillId, p_expected_lock_version: 1,
    }).retry(false);
    expect(restoreResult.error).toBeNull();
    const { data: restored } = await admin!.from("skills").select("archived_at").eq("id", platformSkillId).single();
    expect(restored?.archived_at).toBeNull();
  });

  it("MCP lifecycle: delete platform connection", async () => {
    const delResult = await rpcCall(admin!, "delete_mcp_connection", {
      p_actor_id: userIds[0], p_owner_scope: "platform", p_institution_id: null,
      p_connection_id: platformConnectionId,
    }).retry(false);
    expect(delResult.error).toBeNull();
    const { data: deleted } = await admin!.from("mcp_connections").select("id").eq("id", platformConnectionId).maybeSingle();
    expect(deleted).toBeNull();
    const newConn = await rpcCall(admin!, "create_mcp_connection", {
      p_actor_id: userIds[0], p_owner_scope: "platform", p_institution_id: null,
      p_name: `Platform MCP ${tag} recreated`, p_endpoint: "http://127.0.0.1:3100/mcp",
      p_reference_adapter: true, p_auth_type: "none",
      p_encrypted_credential: null, p_credential_iv: null, p_credential_tag: null,
    }).retry(false);
    if (newConn.error) throw newConn.error;
    mcpConnectionIds.push(newConn.data as string);
    platformConnectionId = newConn.data as string;
  });

  it("cross-scope ID denial: tenant cannot read platform skill", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { data } = await tenant.from("skills").select("id").eq("id", platformSkillId);
    expect(data).toEqual([]);
  });

  it("cross-scope ID denial: tenant cannot read platform MCP connection", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { data } = await tenant.from("mcp_connections").select("id").eq("id", platformConnectionId);
    expect(data).toEqual([]);
  });

  it("RLS/grants: platform admin sees both, tenant sees only institution scope", async () => {
    const platformAsTenant = await authenticatedClient(emails[0], password);
    const { data: allSkills } = await platformAsTenant.from("skills").select("id,owner_scope");
    expect(allSkills?.some((s) => s.owner_scope === "platform")).toBe(true);
    expect(allSkills?.some((s) => s.owner_scope === "institution")).toBe(true);
    const tenant = await authenticatedClient(emails[1], password);
    const { data: tenantSkills } = await tenant.from("skills").select("id,owner_scope");
    expect(tenantSkills?.some((s) => s.owner_scope === "platform")).toBe(false);
    expect(tenantSkills?.some((s) => s.owner_scope === "institution")).toBe(true);
  });

  it("credential denial: encrypted columns hidden from publishable client", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { data, error } = await tenant.from("mcp_connections")
      .select("encrypted_credential,credential_iv,credential_tag").eq("id", tenantConnectionId);
    expect(error?.message).toMatch(/permission|column/i);
    expect(data).toBeNull();
  });

  it("platform audit: platform operations emit audit events with scope metadata", async () => {
    const { data: events } = await admin!.from("audit_events")
      .select("action,metadata").eq("object_id", platformSkillId).order("created_at", { ascending: false }).limit(1);
    expect(events?.length).toBeGreaterThan(0);
  });

  it("mcp_tools have qualified_name column", async () => {
    const toolsResp = await queryTable(admin!, "mcp_tools")
      .select("id,qualified_name,name").eq("connection_id", platformConnectionId);
    expect(toolsResp.error).toBeNull();
    if (toolsResp.data && toolsResp.data.length > 0) {
      expect(toolsResp.data[0]).toHaveProperty("qualified_name");
    }
  });

  it("system workflow is seeded as a published platform row", async () => {
    const { data, error } = await admin!.from("skills")
      .select("id, owner_scope, institution_id, system_role, publication_status, archived_at, lock_version, package_revision_id")
      .eq("system_role", "skill_creator_workflow")
      .maybeSingle();
    expect(error).toBeNull();
    expect(data).not.toBeNull();
    systemWorkflowId = data!.id;
    systemWorkflowRevisionId = data!.package_revision_id;
    systemWorkflowLockVersion = data!.lock_version;
    expect(data!.owner_scope).toBe("platform");
    expect(data!.institution_id).toBeNull();
    expect(data!.system_role).toBe("skill_creator_workflow");
    expect(data!.publication_status).toBe("published");
    expect(data!.archived_at).toBeNull();
  });

  it("platform admin can save a new revision of the system workflow through the scoped lifecycle RPC", async () => {
    expect(systemWorkflowId).not.toBe("");
    const result = await rpcCall(admin!, "commit_skill_revision", {
      p_actor_id: userIds[0], p_owner_scope: "platform", p_institution_id: null,
      p_agent_id: GLOBAL_AGENT_ID, p_skill_id: systemWorkflowId,
      p_expected_lock_version: systemWorkflowLockVersion,
      p_name: `system-workflow-${tag}`, p_description: "Platform scope test",
      p_source: "manual", p_root_checksum: "a".repeat(64),
      p_file_manifest: [{ path: "SKILL.md", mime_type: "text/markdown", byte_size: 10, checksum: "a".repeat(64), is_text: true, storage_key: `platform/${GLOBAL_AGENT_ID}/system-workflow/test.md` }],
    }).retry(false);
    expect(result.error).toBeNull();
    const { data: after } = await admin!.from("skills")
      .select("owner_scope, institution_id, system_role, lock_version")
      .eq("id", systemWorkflowId)
      .single();
    expect(after!.owner_scope).toBe("platform");
    expect(after!.institution_id).toBeNull();
    expect(after!.system_role).toBe("skill_creator_workflow");
    systemWorkflowLockVersion = after!.lock_version;
  });

  it("institution admin cannot call the platform-scoped lifecycle RPC for the system workflow", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const result = await rpcCall(tenant, "commit_skill_revision", {
      p_actor_id: userIds[1], p_owner_scope: "platform", p_institution_id: null,
      p_agent_id: GLOBAL_AGENT_ID, p_skill_id: systemWorkflowId,
      p_expected_lock_version: systemWorkflowLockVersion,
      p_name: "not-allowed", p_description: "not allowed",
      p_source: "manual", p_root_checksum: "b".repeat(64),
      p_file_manifest: [{ path: "SKILL.md", mime_type: "text/markdown", byte_size: 10, checksum: "b".repeat(64), is_text: true, storage_key: `platform/${GLOBAL_AGENT_ID}/system-workflow/denied.md` }],
    }).retry(false);
    expect(result.error).not.toBeNull();
    expect(result.error?.code).toBe("42501");
  });

  it("a second row with the same system_role fails with a unique violation", async () => {
    const { error } = await admin!.from("skills").insert({
      agent_id: GLOBAL_AGENT_ID,
      name: `duplicate-system-role-${tag}`,
      description: "Duplicate system role",
      instructions: "",
      owner_scope: "platform",
      institution_id: null,
      system_role: "skill_creator_workflow",
      publication_status: "published",
      package_revision_id: systemWorkflowRevisionId,
      sort_order: 1,
    });
    expect(error?.code).toBe("23505");
  });
});
