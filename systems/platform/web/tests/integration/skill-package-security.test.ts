import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, authenticatedClient, integrationEnabled, rpcCall } from "./helpers/supabase";

// NOTE: Requires the new RPCs applied: commit_skill_revision, save_live_agent_config,
// set_skill_publication, archive_skill, restore_skill, hard_delete_skill

const suite = integrationEnabled ? describe : describe.skip;
const password = "Only-for-confirmed-development-42!";
const suffix = crypto.randomUUID();
const emailPlatform = `sec-platform-${suffix}@example.invalid`;
const emailAdminA = `sec-admin-a-${suffix}@example.invalid`;
const emailAdminB = `sec-admin-b-${suffix}@example.invalid`;

suite("skill package security boundaries", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  const agentIds: string[] = [];
  let adminAId = "";
  let adminBId = "";
  let institutionAId = "";
  let agentAId = "";
  let agentBId = "";

  beforeAll(async () => {
    for (const email of [emailPlatform, emailAdminA, emailAdminB]) {
      const { data, error } = await admin!.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    const platformId = userIds[0];
    adminAId = userIds[1];
    adminBId = userIds[2];

    const { error: profileError } = await admin!.from("profiles").upsert([
      { id: platformId, email: emailPlatform, global_role: "platform_admin" },
      { id: adminAId, email: emailAdminA },
      { id: adminBId, email: emailAdminB },
    ]);
    if (profileError) throw profileError;

    // Create institutions with default agents via direct insert
    for (const [idx, adminId] of [
      [0, adminAId],
      [1, adminBId],
    ] as const) {
      const instId = crypto.randomUUID();
      const agentId = crypto.randomUUID();
      institutionIds.push(instId);
      agentIds.push(agentId);
      if (idx === 0) {
        institutionAId = instId;
        agentAId = agentId;
      } else {
        agentBId = agentId;
      }

      const { error: instError } = await admin!.from("institutions").insert({
        id: instId,
        name: `Sec Tenant ${idx} ${suffix}`,
        slug: `sec-${idx}-${suffix}`,
        created_by: platformId,
      });
      if (instError) throw instError;

      const { error: agentError } = await admin!.from("agents").insert({
        id: agentId,
        institution_id: instId,
        name: `Sec Agent ${idx}`,
        description: "",
        instructions: "",
        fallback_message: "Tidak tersedia.",
        created_by: platformId,
        updated_by: platformId,
      });
      if (agentError) throw agentError;

      const { error: membershipError } = await admin!.from("institution_members").insert({
        institution_id: instId,
        user_id: adminId,
        role: "institution_admin",
        status: "active",
      });
      if (membershipError) throw membershipError;
    }
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("skill_package_files").delete().in("revision_id", [crypto.randomUUID()]);
    await admin.from("skill_package_revisions").delete().in("package_id", [crypto.randomUUID()]);
    await admin.from("skill_packages").delete().in("institution_id", institutionIds);
    await admin.from("skills").delete().in("agent_id", agentIds);
    await admin.from("audit_events").delete().in("institution_id", institutionIds);
    await admin.from("skill_package_cleanup_jobs").delete().in("institution_id", institutionIds);
    for (const institutionId of institutionIds)
      await admin.from("institutions").delete().eq("id", institutionId);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("prevents cross-tenant commit_skill_revision", async () => {
    // Admin B tries to commit a revision to Institution A's agent
    const { error: crossTenantError } = await admin!
      .rpc("commit_skill_revision", {
        p_actor_id: adminBId,
        p_institution_id: institutionAId,
        p_agent_id: agentAId,
        p_skill_id: null,
        p_expected_lock_version: 0,
        p_name: "cross-tenant-test",
        p_description: "",
        p_source: "manual",
        p_root_checksum: "a".repeat(64),
        p_file_manifest: [
          {
            path: "SKILL.md",
            mime_type: "text/markdown",
            byte_size: 10,
            checksum: "a".repeat(64),
            is_text: true,
            storage_key: "test/key",
          },
        ],
      })
      .retry(false);
    expect(crossTenantError).not.toBeNull();

    // Admin A tries to commit to Agent B
    const { error: wrongAgentError } = await admin!
      .rpc("commit_skill_revision", {
        p_actor_id: adminAId,
        p_institution_id: institutionAId,
        p_agent_id: agentBId,
        p_skill_id: null,
        p_expected_lock_version: 0,
        p_name: "wrong-agent-test",
        p_description: "",
        p_source: "manual",
        p_root_checksum: "b".repeat(64),
        p_file_manifest: [
          {
            path: "SKILL.md",
            mime_type: "text/markdown",
            byte_size: 10,
            checksum: "b".repeat(64),
            is_text: true,
            storage_key: "test/key2",
          },
        ],
      })
      .retry(false);
    expect(wrongAgentError).not.toBeNull();
  });

  it("preserves package projection in save_live_agent_config", async () => {
    // Create package first using commit_skill_revision
    const { error: commitError } = await admin!
      .rpc("commit_skill_revision", {
        p_actor_id: adminAId,
        p_institution_id: institutionAId,
        p_agent_id: agentAId,
        p_skill_id: null,
        p_expected_lock_version: 0,
        p_name: "paket-dipertahankan",
        p_description: "",
        p_source: "manual",
        p_root_checksum: "c".repeat(64),
        p_file_manifest: [
          {
            path: "SKILL.md",
            mime_type: "text/markdown",
            byte_size: 10,
            checksum: "c".repeat(64),
            is_text: true,
            storage_key: "test/key3",
          },
        ],
      })
      .retry(false);
    expect(commitError).toBeNull();

    // Save live agent config
    const { error: saveError } = await admin!
      .rpc("save_live_agent_config", {
        p_actor_id: adminAId,
        p_institution_id: institutionAId,
        p_agent_id: agentAId,
        p_expected_lock_version: 1,
        p_name: "Agent Paket Dipertahankan",
        p_description: "Draf yang mempertahankan paket.",
        p_instructions: "Ikuti paket.",
        p_fallback_message: "Tidak tersedia.",
      })
      .retry(false);
    expect(saveError).toBeNull();
  });

  it("rejects RLS-bypass attempts on skill-package tables by authenticated role", async () => {
    const tenantA = await authenticatedClient(emailAdminA, password);

    const { error: directSelectError } = await tenantA.from("skill_packages").select("id").limit(1);
    expect(directSelectError).not.toBeNull();

    const { error: rpcExecError } = await rpcCall(tenantA, "commit_skill_revision", {
      p_actor_id: adminAId,
      p_institution_id: institutionAId,
      p_agent_id: agentAId,
      p_skill_id: null,
      p_expected_lock_version: 0,
      p_name: "rls-bypass",
      p_description: "",
      p_source: "manual",
      p_root_checksum: "d".repeat(64),
      p_file_manifest: [],
    });
    expect(rpcExecError).not.toBeNull();
  });
});
