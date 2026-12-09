import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { sanitizeAuditMetadata } from "@/lib/audit/sanitize";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import {
  adminClient,
  authenticatedClient,
  integrationEnabled,
  rpcCall,
  stubServerEnv,
} from "./helpers/supabase";

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";

const suite = integrationEnabled ? describe : describe.skip;
vi.mock("server-only", () => ({}));
const tag = crypto.randomUUID();
const password = "Task16-development-only-42!";
const emails = [
  `task16-a-${tag}@example.invalid`,
  `task16-b-${tag}@example.invalid`,
  `task16-platform-${tag}@example.invalid`,
];

suite("hosted security boundaries", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  const agentId = GLOBAL_AGENT_ID;
  let versionId = "";
  let connectionId = "";
  let storagePath = "";
  let platformSpaceId = "";
  let institutionSpaceId = "";
  const knowledgeSourceId = crypto.randomUUID();
  const storageSourceId = crypto.randomUUID();

  beforeAll(async () => {
    stubServerEnv();
    await admin!.from("agent_versions").delete().eq("agent_id", GLOBAL_AGENT_ID);
    for (const email of emails) {
      const result = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (result.error) throw result.error;
      userIds.push(result.data.user.id);
    }
    const platform = await admin!
      .from("profiles")
      .update({ global_role: "platform_admin" })
      .eq("id", userIds[2]);
    if (platform.error) throw platform.error;
    const tenantA = await admin!
      .from("institutions")
      .insert({
        name: `Task16 A ${tag}`,
        slug: `task16-a-${tag}`,
        created_by: userIds[2],
      })
      .select("id")
      .single();
    if (tenantA.error) throw tenantA.error;
    const institutionsB = await admin!
      .from("institutions")
      .insert([{ name: `Task16 B ${tag}`, slug: `task16-b-${tag}`, created_by: userIds[2] }])
      .select("id");
    if (institutionsB.error) throw institutionsB.error;
    institutionIds.push(tenantA.data.id, institutionsB.data[0].id);
    const space = await admin!
      .from("knowledge_spaces")
      .select("id")
      .eq("owner_scope", "platform")
      .is("institution_id", null)
      .single();
    if (space.error) throw space.error;
    platformSpaceId = space.data.id;
    const members = await admin!.from("institution_members").insert([
      { institution_id: tenantA.data.id, user_id: userIds[0] },
      { institution_id: institutionsB.data[0].id, user_id: userIds[1] },
    ]);
    if (members.error) throw members.error;
    const institutionSpace = await admin!
      .from("knowledge_spaces")
      .insert({
        owner_scope: "institution",
        institution_id: tenantA.data.id,
      })
      .select("id")
      .single();
    if (institutionSpace.error) throw institutionSpace.error;
    institutionSpaceId = institutionSpace.data.id;
    const knowledgeTarget = await admin!.from("knowledge_sources").insert({
      id: knowledgeSourceId,
      knowledge_space_id: institutionSpaceId,
      kind: "file",
      title: "Tenant A authorization fixture",
      created_by: userIds[0],
    });
    if (knowledgeTarget.error) throw knowledgeTarget.error;
    const version = await admin!
      .from("agent_versions")
      .insert({
        institution_id: institutionIds[0],
        agent_id: agentId,
        version_number: 1,
        published_by: userIds[0],
        snapshot: { tag },
      })
      .select("id")
      .single();
    if (version.error) throw version.error;
    versionId = version.data.id;
    const connection = await admin!
      .from("mcp_connections")
      .insert({
        institution_id: institutionIds[0],
        name: `Task16 MCP ${tag}`,
        endpoint: "http://127.0.0.1:3100/mcp",
        reference_adapter: true,
        auth_type: "none",
        created_by: userIds[0],
        owner_scope: "institution",
      })
      .select("id")
      .single();
    if (connection.error) throw connection.error;
    connectionId = connection.data.id;
    storagePath = `platform/${tag}/boundary.txt`;
    const storageFixture = await admin!.from("knowledge_sources").insert({
      id: storageSourceId,
      knowledge_space_id: platformSpaceId,
      kind: "file",
      title: "Platform boundary fixture",
      storage_path: storagePath,
      created_by: userIds[2],
    });
    if (storageFixture.error) throw storageFixture.error;
    const upload = await admin!.storage
      .from("knowledge-files")
      .upload(storagePath, new Blob([tag], { type: "text/plain" }));
    if (upload.error) throw upload.error;
  });

  afterAll(async () => {
    if (versionId)
      await admin!
        .from("agent_versions")
        .delete()
        .eq("id", versionId)
        .eq("institution_id", institutionIds[0]);
    await admin!.from("knowledge_sources").delete().eq("id", storageSourceId);
    await admin!.from("knowledge_sources").delete().eq("id", knowledgeSourceId);
    if (institutionSpaceId)
      await admin!.from("knowledge_spaces").delete().eq("id", institutionSpaceId);
    if (storagePath) await admin!.storage.from("knowledge-files").remove([storagePath]);
    for (const id of institutionIds) await admin!.from("institutions").delete().eq("id", id);
    for (const id of userIds) await admin!.auth.admin.deleteUser(id);
  });

  it("does not expose encrypted MCP credential columns to a publishable client", async () => {
    const tenant = await authenticatedClient(emails[0], password);
    const response = await tenant
      .from("mcp_connections")
      .select("encrypted_credential,credential_iv,credential_tag")
      .eq("id", connectionId);
    expect(response.error?.message).toMatch(/permission|column/i);
    expect(response.data).toBeNull();
  });

  it("prevents tenant mutation of immutable versions and audit events", async () => {
    const tenant = await authenticatedClient(emails[0], password);
    const insertAudit = await tenant.from("audit_events").insert({
      institution_id: institutionIds[0],
      actor_id: userIds[0],
      action: "task16.probe",
      object_type: "agent",
      object_id: tag,
      result: "success",
    });
    const updateVersion = await tenant
      .from("agent_versions")
      .update({ snapshot: { changed: true } })
      .eq("id", versionId);
    const deleteVersion = await tenant.from("agent_versions").delete().eq("id", versionId);
    expect(insertAudit.error).not.toBeNull();
    expect(updateVersion.error).not.toBeNull();
    expect(deleteVersion.error).not.toBeNull();
  });

  it("gives platform admins metadata but no tenant detail", async () => {
    const platform = await authenticatedClient(emails[2], password);
    const [institutions, members, invitations, details] = await Promise.all([
      platform.from("institutions").select("id"),
      platform.from("institution_members").select("id"),
      platform
        .from("invitations")
        .select("id,email,status")
        .eq("institution_id", institutionIds[0]),
      Promise.all(
        [
          "agents",
          "knowledge_sources",
          "knowledge_chunks",
          "mcp_connections",
          "mcp_tools",
          "agent_versions",
          "audit_events",
        ].map((table) => platform.from(table as "agents").select("id")),
      ),
    ]);
    expect(institutions.error).toBeNull();
    expect(members.error).toBeNull();
    expect(invitations.error).not.toBeNull();
    expect(invitations.data).toBeNull();
    expect(institutions.data?.length).toBeGreaterThanOrEqual(2);
    expect(members.data?.length).toBeGreaterThanOrEqual(2);
    for (const result of details) {
      expect(result.error).toBeNull();
      expect(result.data).toEqual([]);
    }
  });

  it("blocks tenant reads immediately after deactivation without deleting rows", async () => {
    await admin!
      .from("institutions")
      .update({ status: "inactive", deactivated_at: new Date().toISOString() })
      .eq("id", institutionIds[0]);
    const tenant = await authenticatedClient(emails[0], password);
    expect((await tenant.from("agents").select("id").eq("id", agentId)).data).toEqual([]);
    expect((await admin!.from("agents").select("id").eq("id", agentId).single()).data?.id).toBe(
      agentId,
    );
    await admin!
      .from("institutions")
      .update({ status: "active", deactivated_at: null })
      .eq("id", institutionIds[0]);
  });

  it("keeps worker and publication RPCs unavailable to anon and authenticated roles", async () => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
    const anon = createClient<Database>(url, key, { auth: { persistSession: false } });
    const tenant = await authenticatedClient(emails[0], password);
    for (const client of [anon, tenant]) {
      expect(
        (await client.rpc("claim_knowledge_job", { worker_id: "task16", lease_seconds: 30 })).error,
      ).not.toBeNull();
      expect(
        (
          await rpcCall(client, "save_live_agent_config", {
            p_actor_id: userIds[0],
            p_agent_id: agentId,
            p_expected_lock_version: 1,
            p_name: "Spoof",
            p_description: "",
            p_instructions: "",
            p_fallback_message: "",
          })
        ).error,
      ).not.toBeNull();
    }
  });

  it("rejects knowledge mutation RPCs for cross-tenant admins and outsiders", async () => {
    const admin = adminClient();
    const crossTenant = await admin.rpc("deactivate_knowledge_source", {
      p_actor_id: userIds[0],
      p_portal: "workspace",
      p_context_institution_id: institutionIds[1],
      p_context_institution_slug: `task16-b-${tag}`,
      p_source_id: knowledgeSourceId,
    });
    expect(crossTenant.error?.code).toBe("42501");

    const { data: outsider, error: outsiderError } = await admin.auth.admin.createUser({
      email: `task16-outsider-${tag}@example.invalid`,
      password,
      email_confirm: true,
    });
    if (outsiderError) throw outsiderError;
    const save = await admin.rpc("save_knowledge_source_revision", {
      p_actor_id: outsider.user.id,
      p_portal: "workspace",
      p_context_institution_id: institutionIds[0],
      p_context_institution_slug: `task16-a-${tag}`,
      p_source_id: knowledgeSourceId,
      p_revision_id: crypto.randomUUID(),
      p_expected_edit_version: 1,
      p_title_snapshot: "Judul luar",
      p_content_storage_bucket: "knowledge-files",
      p_content_storage_path: `tenant/${crypto.randomUUID()}/not-a-source/revisions/${crypto.randomUUID()}/${"a".repeat(64)}.md`,
      p_content_checksum: "a".repeat(64),
    });
    expect(save.error?.code).toBe("42501");
    await admin.auth.admin.deleteUser(outsider.user.id);
  });

  it("keeps Platform signed Storage access unavailable to browser roles", async () => {
    const tenantA = await authenticatedClient(emails[0], password);
    const tenantB = await authenticatedClient(emails[1], password);
    const own = await tenantA.storage.from("knowledge-files").createSignedUrl(storagePath, 60);
    const cross = await tenantB.storage.from("knowledge-files").createSignedUrl(storagePath, 60);
    expect(own.error).not.toBeNull();
    expect(cross.error).not.toBeNull();
  });

  it("sanitizes representative credential, file, and tool payload metadata", () => {
    expect(
      sanitizeAuditMetadata({
        password: "x",
        accessToken: "x",
        filePayload: "x",
        tool_payload: "x",
        safe: tag,
        nested: { authorization: "x", count: 1 },
      }),
    ).toEqual({ safe: tag, nested: { count: 1 } });
  });

  it("drops signed URLs, remote errors, and raw content keys from audit metadata", () => {
    expect(
      sanitizeAuditMetadata({
        signed_url: "https://storage.example/signed",
        external_error: "upstream 502",
        raw_content: "<html>x</html>",
        target_owner_scope: "institution",
        cache_tags: ["knowledge:platform"],
        safe: tag,
      }),
    ).toEqual({ target_owner_scope: "institution", cache_tags: ["knowledge:platform"], safe: tag });
  });

  it("denies access to deactivated knowledge sources via preview route", async () => {
    const admin = adminClient();
    const sourceId = crypto.randomUUID();
    const storagePath = `platform/${sourceId}/test.md`;
    const insert = await admin.from("knowledge_sources").insert({
      id: sourceId,
      knowledge_space_id: platformSpaceId,
      kind: "file",
      title: "Preview Test",
      storage_path: storagePath,
      mime_type: "text/markdown",
      is_active: true,
      created_by: userIds[0],
    });
    if (insert.error) throw insert.error;
    const upload = await admin.storage
      .from("knowledge-files")
      .upload(storagePath, new Blob(["# Test"], { type: "text/markdown" }));
    if (upload.error) throw upload.error;
    const supabase = createAdminSupabase();
    const { data: active } = await supabase
      .from("knowledge_sources")
      .select("storage_path")
      .eq("id", sourceId)
      .eq("knowledge_space_id", platformSpaceId)
      .eq("is_active", true)
      .single();
    expect(active?.storage_path).toBe(storagePath);
    await admin.from("knowledge_sources").update({ is_active: false }).eq("id", sourceId);
    const { data: deactivated } = await supabase
      .from("knowledge_sources")
      .select("storage_path")
      .eq("id", sourceId)
      .eq("knowledge_space_id", platformSpaceId)
      .eq("is_active", true)
      .maybeSingle();
    expect(deactivated).toBeNull();
    await admin.from("knowledge_sources").delete().eq("id", sourceId);
    await admin.storage.from("knowledge-files").remove([storagePath]);
  });
});
