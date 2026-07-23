import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDraft } from "@/lib/agents/types";
import type { Json } from "@/lib/supabase/database.types";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const password = "Only-for-confirmed-development-42!";
const suffix = crypto.randomUUID();
const emailPlatform = `save-platform-${suffix}@example.invalid`;
const emailAdminA = `save-admin-a-${suffix}@example.invalid`;
const emailAdminB = `save-admin-b-${suffix}@example.invalid`;

function draftFor(agentId: string, institutionId: string, name: string): AgentDraft {
  return {
    id: agentId,
    institutionId,
    name,
    description: "Draf pengujian compare-and-swap.",
    instructions: "Jawab berdasarkan sumber resmi.",
    fallbackMessage: "Informasi belum tersedia.",
    lockVersion: 1,
    skills: [{
      id: crypto.randomUUID(),
      name: "Keahlian pengujian",
      description: "",
      instructions: "",
      active: true,
      sortOrder: 1,
      fields: [],
      knowledge: [],
      tools: [],
      packageRevisionId: null,
    }],
    agentKnowledge: [],
    scenarios: [],
  };
}

suite("hosted save_agent_draft compare-and-swap", () => {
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

  beforeAll(async () => {
    for (const email of [emailPlatform, emailAdminA, emailAdminB]) {
      const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    const [platformId, tenantAdminAId, tenantAdminBId] = userIds;
    adminAId = tenantAdminAId;
    adminBId = tenantAdminBId;

    const { error: profileError } = await admin!.from("profiles").upsert([
      { id: platformId, email: emailPlatform, global_role: "platform_admin" },
      { id: tenantAdminAId, email: emailAdminA },
      { id: tenantAdminBId, email: emailAdminB },
    ]);
    if (profileError) throw profileError;

    const { data: institutions, error: institutionError } = await admin!.from("institutions").insert([
      { name: `Save tenant A ${suffix}`, slug: `save-a-${suffix}`, created_by: platformId },
      { name: `Save tenant B ${suffix}`, slug: `save-b-${suffix}`, created_by: platformId },
    ]).select("id");
    if (institutionError || !institutions) throw institutionError ?? new Error("Instansi pengujian tidak dibuat.");
    institutionIds.push(...institutions.map((institution) => institution.id));
    [institutionAId, institutionBId] = institutionIds;

    const { error: membershipError } = await admin!.from("institution_members").insert([
      { institution_id: institutionAId, user_id: adminAId, role: "institution_admin", status: "active" },
      { institution_id: institutionBId, user_id: adminBId, role: "institution_admin", status: "active" },
    ]);
    if (membershipError) throw membershipError;

    const { data: agents, error: agentError } = await admin!.from("agents").insert([
      { institution_id: institutionAId, name: "Agent save A", created_by: adminAId, updated_by: adminAId },
      { institution_id: institutionBId, name: "Agent save B", created_by: adminBId, updated_by: adminBId },
    ]).select("id");
    if (agentError || !agents) throw agentError ?? new Error("Agent pengujian tidak dibuat.");
    agentIds.push(...agents.map((agent) => agent.id));
    [agentAId, agentBId] = agentIds;
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("audit_events").delete().in("object_id", agentIds);
    for (const institutionId of institutionIds) await admin.from("institutions").delete().eq("id", institutionId);
    for (const userId of userIds) await admin.auth.admin.deleteUser(userId);
  });

  it("saves an authorized draft and rejects cross-tenant admin arguments", async () => {
    const savedDraft = draftFor(agentAId, institutionAId, "Agent tersimpan");
    const { data: newLockVersion, error: saveError } = await admin!.rpc("save_agent_draft", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 1,
      draft: savedDraft as unknown as Json,
    }).retry(false);
    expect(saveError).toBeNull();
    expect(newLockVersion).toBe(2);

    const { data: savedAgent, error: readError } = await admin!.from("agents")
      .select("name,lock_version")
      .eq("id", agentAId)
      .single();
    expect(readError).toBeNull();
    expect(savedAgent).toEqual({ name: "Agent tersimpan", lock_version: 2 });

    const { error: wrongAdminError } = await admin!.rpc("save_agent_draft", {
      actor_id: adminBId,
      target_institution_id: institutionAId,
      expected_lock_version: 2,
      draft: { ...savedDraft, lockVersion: 2 } as unknown as Json,
    }).retry(false);
    expect(wrongAdminError).toMatchObject({ code: "42501", message: "INSTITUTION_ADMIN_REQUIRED" });

    const { error: wrongTenantError } = await admin!.rpc("save_agent_draft", {
      actor_id: adminAId,
      target_institution_id: institutionBId,
      expected_lock_version: 1,
      draft: draftFor(agentBId, institutionBId, "Tidak boleh tersimpan") as unknown as Json,
    }).retry(false);
    expect(wrongTenantError).toMatchObject({ code: "42501", message: "INSTITUTION_ADMIN_REQUIRED" });
  });

  it("preserves packageRevisionId projection when saving an agent draft", async () => {
    const revisionId = crypto.randomUUID();
    const packageDraft = draftFor(agentAId, institutionAId, "Agent paket");
    packageDraft.skills[0] = { ...packageDraft.skills[0], packageRevisionId: revisionId };
    const { data: lockVersion, error: saveError } = await admin!.rpc("save_agent_draft", {
      actor_id: adminAId,
      target_institution_id: institutionAId,
      expected_lock_version: 1,
      draft: { ...packageDraft, lockVersion: 1 } as unknown as Json,
    }).retry(false);
    expect(saveError).toBeNull();
    expect(lockVersion).toBeTypeOf("number");

    const { data: packages, error: readError } = await admin!.from("skill_packages")
      .select("skill_id,active_revision_id")
      .eq("agent_id", agentAId)
      .eq("institution_id", institutionAId);
    expect(readError).toBeNull();
    expect(packages).not.toBeNull();
    expect(packages!.length).toBeGreaterThanOrEqual(1);
    const pkg = packages!.find((p) => p.skill_id === packageDraft.skills[0].id);
    expect(pkg).toBeDefined();
    expect(pkg!.active_revision_id).toBe(revisionId);
  });
});
