import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDraft } from "@/lib/agents/types";
import type { Json } from "@/lib/supabase/database.types";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";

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
  let institutionBId = "";
  let agentAId = "";
  let agentBId = "";
  let packageSkillId = "";
  let packageUploadId = "";

  beforeAll(async () => {
    for (const email of [emailPlatform, emailAdminA, emailAdminB]) {
      const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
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

    const { data: institutions, error: institutionError } = await admin!.from("institutions").insert([
      { name: `Sec Tenant A ${suffix}`, slug: `sec-a-${suffix}`, created_by: platformId },
      { name: `Sec Tenant B ${suffix}`, slug: `sec-b-${suffix}`, created_by: platformId },
    ]).select("id");
    if (institutionError || !institutions) throw institutionError ?? new Error("Tenant tidak dibuat.");
    institutionIds.push(...institutions.map((i) => i.id));
    [institutionAId, institutionBId] = institutionIds;

    const { error: membershipError } = await admin!.from("institution_members").insert([
      { institution_id: institutionAId, user_id: adminAId, role: "institution_admin", status: "active" },
      { institution_id: institutionBId, user_id: adminBId, role: "institution_admin", status: "active" },
    ]);
    if (membershipError) throw membershipError;

    const { data: agents, error: agentError } = await admin!.from("agents").insert([
      { institution_id: institutionAId, name: "Sec Agent A", created_by: adminAId, updated_by: adminAId },
      { institution_id: institutionBId, name: "Sec Agent B", created_by: adminBId, updated_by: adminBId },
    ]).select("id");
    if (agentError || !agents) throw agentError ?? new Error("Agent tidak dibuat.");
    agentIds.push(...agents.map((a) => a.id));
    [agentAId, agentBId] = agentIds;
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("skill_package_files").delete().in("revision_id", [crypto.randomUUID()]);
    await admin.from("skill_package_revisions").delete().in("package_id", [crypto.randomUUID()]);
    await admin.from("skill_packages").delete().in("institution_id", institutionIds);
    await admin.from("skill_package_uploads").delete().in("institution_id", institutionIds);
    await admin.from("skills").delete().in("agent_id", agentIds);
    await admin.from("audit_events").delete().in("object_id", agentIds);
    for (const institutionId of institutionIds) await admin.from("institutions").delete().eq("id", institutionId);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("prevents cross-tenant commit_skill_package_revision", async () => {
    packageSkillId = crypto.randomUUID();
    packageUploadId = crypto.randomUUID();
    await admin!.from("skills").insert({
      id: packageSkillId, institution_id: institutionAId, agent_id: agentAId,
      name: "paket-aman", description: "", instructions: "",
    });
    await admin!.from("skill_package_uploads").insert({
      id: packageUploadId, institution_id: institutionAId, agent_id: agentAId, skill_id: packageSkillId,
      actor_id: adminAId, expires_at: new Date(Date.now() + 3600000).toISOString(),
    });
    await admin!.from("skill_package_upload_files").insert({
      upload_id: packageUploadId, path: "SKILL.md", storage_key: `${institutionAId}/${packageUploadId}/SKILL.md`,
      mime_type: "text/markdown", byte_size: 20, checksum: "sec123", is_text: true,
    });

    const { error: crossTenantError } = await admin!.rpc("commit_skill_package_revision", {
      actor_id: adminBId,
      target_institution_id: institutionAId,
      expected_lock_version: 1,
      target_agent_id: agentAId,
      upload_id: packageUploadId,
      skill_name: "cross-tenant-test",
    }).retry(false);
    expect(crossTenantError).toMatchObject({ code: "42501", message: "INSTITUTION_ADMIN_REQUIRED" });

    const { error: wrongAgentError } = await admin!.rpc("commit_skill_package_revision", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 1,
      target_agent_id: agentBId,
      upload_id: packageUploadId,
      skill_name: "wrong-agent-test",
    }).retry(false);
    expect(wrongAgentError).toMatchObject({ code: "42501" });
  });

  it("preserves package projection in save_agent_draft", async () => {
    const { error: commitError } = await admin!.rpc("commit_skill_package_revision", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 1,
      target_agent_id: agentAId,
      upload_id: packageUploadId,
      skill_name: "paket-dipertahankan",
    }).retry(false);
    expect(commitError).toBeNull();
    const packageSkillIdCommitted = packageSkillId;

    const packageAwareDraft = {
      id: agentAId,
      institutionId: institutionAId,
      name: "Agent Paket Dipertahankan",
      description: "Draf yang mempertahankan paket.",
      instructions: "Ikuti paket.",
      fallbackMessage: "Tidak tersedia.",
      lockVersion: 2,
      skills: [{
        id: packageSkillIdCommitted,
        name: "paket-dipertahankan",
        description: "diedit",
        instructions: "",
        active: true,
        sortOrder: 1,
        fields: [],
        knowledge: [],
        tools: [],
      }],
      agentKnowledge: [],
      scenarios: [],
    } as unknown as AgentDraft;

    const { data: newLockVersion, error: saveError } = await admin!.rpc("save_agent_draft", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 2,
      draft: packageAwareDraft as unknown as Json,
    }).retry(false);
    expect(saveError).toBeNull();
    expect(newLockVersion).toBe(3);

    const { data: skill, error: skillError } = await admin!.from("skills")
      .select("package_id,package_revision_id,package_root_checksum")
      .eq("id", packageSkillIdCommitted)
      .single();
    expect(skillError).toBeNull();
    expect(skill!.package_id).toBeTruthy();
    expect(skill!.package_revision_id).toBeTruthy();
    expect(skill!.package_root_checksum).toBe("sec123");
  });

  it("schedules cleanup jobs when a package-bearing skill is removed from draft", async () => {
    const removalDraft = {
      id: agentAId,
      institutionId: institutionAId,
      name: "Agent Tanpa Paket",
      description: "Menghapus skill paket dari draf.",
      instructions: "",
      fallbackMessage: "Tidak tersedia.",
      lockVersion: 3,
      skills: [],
      agentKnowledge: [],
      scenarios: [],
    } as unknown as AgentDraft;

    const { error: saveError } = await admin!.rpc("save_agent_draft", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 3,
      draft: removalDraft as unknown as Json,
    }).retry(false);
    expect(saveError).toBeNull();

    const { data: jobs, error: jobsError } = await admin!.from("skill_package_cleanup_jobs")
      .select("reason,object_keys")
      .eq("institution_id", institutionAId);
    expect(jobsError).toBeNull();
    expect(jobs!.length).toBeGreaterThanOrEqual(1);
    const removalJob = jobs!.find((j) => j.reason === "skill_removed_from_draft");
    expect(removalJob).toBeTruthy();
    expect(removalJob!.object_keys).toContain("sec123");
  });

  it("rejects RLS-bypass attempts on skill-package tables by authenticated role", async () => {
    const tenantA = await authenticatedClient(emailAdminA, password);

    const { error: directSelectError } = await tenantA.from("skill_packages").select("id").limit(1);
    expect(directSelectError).not.toBeNull();

    const { error: directInsertError } = await tenantA.from("skill_package_revisions").insert({
      institution_id: institutionAId, package_id: crypto.randomUUID(),
      source: "upload", root_checksum: "test", entrypoint: "SKILL.md", created_by: adminAId,
    });
    expect(directInsertError).not.toBeNull();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error: rpcExecError } = await (tenantA.rpc as any)("commit_skill_package_revision", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 4,
      target_agent_id: agentAId,
      upload_id: crypto.randomUUID(),
      skill_name: "rls-bypass",
    });
    expect(rpcExecError).not.toBeNull();
  });
});
