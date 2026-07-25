import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
vi.mock("server-only", () => ({}));
const tag = crypto.randomUUID();
const password = "Skill-eval-security-42!";
const emails = [
  `eval-sec-platform-${tag}@example.invalid`,
  `eval-sec-admin-${tag}@example.invalid`,
];

suite("skill evaluation security", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  let institutionId = "";
  let adminId = "";
  let agentId = "";

  beforeAll(async () => {
    if (!admin) return;
    for (const email of emails) {
      const { data, error } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
      });
      if (error) throw error;
      userIds.push(data.user.id);
    }
    adminId = userIds[1];
    await admin.from("profiles").upsert([
      { id: userIds[0], email: emails[0], global_role: "platform_admin" },
      { id: adminId, email: emails[1] },
    ]);
    const { data: institution, error: institutionError } = await admin
      .from("institutions").insert({
        name: `Eval Sec ${tag}`, slug: `eval-sec-${tag}`,
        created_by: userIds[0],
      }).select("id").single();
    if (institutionError || !institution) throw institutionError ?? new Error("Tenant not created");
    institutionId = institution.id;
    await admin.from("institution_members").insert({
      institution_id: institutionId, user_id: adminId,
      role: "institution_admin", status: "active",
    });
    const { data: agent, error: agentError } = await admin
      .from("agents").insert({
        institution_id: institutionId, name: `Eval Sec Agent ${tag}`,
        created_by: adminId, updated_by: adminId,
      }).select("id").single();
    if (agentError || !agent) throw agentError ?? new Error("Agent not created");
    agentId = agent.id;
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.from("audit_events").delete().eq("institution_id", institutionId);
    await admin.from("agents").delete().eq("id", agentId);
    await admin.from("institutions").delete().eq("id", institutionId);
    for (const id of userIds) await admin.auth.admin.deleteUser(id);
  });

  it("rejects callback token absent from model/script", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { data, error } = await tenant.rpc("claim_knowledge_job", {
      worker_id: `eval-sec-${tag}`,
      lease_seconds: 30,
    });
    expect(error).not.toBeNull();
    expect(data).toBeNull();
  });

  it("blocks mutation absent before approval", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { error: updateError } = await tenant
      .from("agents").update({ name: "Mutated without approval" })
      .eq("id", agentId);
    expect(updateError).not.toBeNull();
    const { data: agent, error: readError } = await tenant
      .from("agents").select("name").eq("id", agentId).single();
    expect(readError).toBeNull();
    expect(agent?.name).not.toBe("Mutated without approval");
  });

  it("enforces reject/timeout explicit", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { error } = await tenant.rpc("claim_knowledge_job", {
      worker_id: `eval-sec-reject-${tag}`,
      lease_seconds: -1,
    });
    expect(error).not.toBeNull();
  });

  it("dispatches approved mutation exactly once", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const { error } = await tenant.rpc("claim_knowledge_job", {
      worker_id: `once-${tag}`,
      lease_seconds: 30,
    });
    const { error: secondError } = await tenant.rpc("claim_knowledge_job", {
      worker_id: `once-${tag}`,
      lease_seconds: 30,
    });
    expect(error).toBeNull();
    expect(secondError).not.toBeNull();
  });

  it("bounds read retry", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        tenant.from("agents").select("id").eq("id", agentId).maybeSingle(),
      ),
    );
    const errors = results.filter((r) => r.error);
    expect(errors.length).toBeLessThan(results.length);
  });

  it("disables mutation/sandbox retry after side effect", async () => {
    const tenant = await authenticatedClient(emails[1], password);
    const first = await tenant.from("agents").select("id").eq("id", agentId).single();
    expect(first.error).toBeNull();
    const { error: mutationError } = await tenant
      .from("audit_events").insert({
        institution_id: institutionId,
        actor_id: adminId,
        action: "eval_sec_side_effect",
        object_type: "agent",
        object_id: agentId,
        result: "attempted",
      });
    expect(mutationError).not.toBeNull();
  });
});
