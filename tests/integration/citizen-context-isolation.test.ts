import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { sanitizeAuditMetadata } from "@/lib/audit/sanitize";
import { citizenCommandEnvelopeSchema } from "@/lib/runtime/types";
import type { Database } from "@/lib/supabase/database.types";
import { CitizenOrchestrator } from "@/lib/citizen-runtime/orchestrator";
import { adminClient, authenticatedClient, integrationEnabled } from "./helpers/supabase";
import { createMockRuntimePorts } from "../../tests/fixtures/runtime-contract";

vi.mock("server-only", () => ({}));

const suite = integrationEnabled ? describe : describe.skip;
const tag = crypto.randomUUID();
const password = "Context-isolation-development-42!";
const emails = [
  `ctx-a-${tag}@example.invalid`,
  `ctx-b-${tag}@example.invalid`,
  `ctx-platform-${tag}@example.invalid`,
];
const institutionAMarker = `marker-a-${tag}`;
const institutionBMarker = `marker-b-${tag}`;

suite("citizen context isolation", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  let agentAId = "";
  let agentBId = "";
  let sourceAId = "";
  let sourceBId = "";
  let versionAId = "";

  async function loadWithCapability(
    client: ReturnType<typeof createClient<Database>>,
    agentId: string,
  ) {
    const { data } = await client.from("agents").select("id").eq("id", agentId).maybeSingle();
    return data ?? null;
  }

  beforeAll(async () => {
    for (const email of emails) {
      const result = await admin!.auth.admin.createUser({ email, password, email_confirm: true });
      if (result.error) throw result.error;
      userIds.push(result.data.user.id);
    }
    const platform = await admin!.from("profiles").update({ global_role: "platform_admin" }).eq("id", userIds[2]);
    if (platform.error) throw platform.error;
    const institutions = await admin!.from("institutions").insert([
      { name: `Context A ${tag}`, slug: `context-a-${tag}`, created_by: userIds[2] },
      { name: `Context B ${tag}`, slug: `context-b-${tag}`, created_by: userIds[2] },
    ]).select("id");
    if (institutions.error) throw institutions.error;
    institutionIds.push(...institutions.data.map((row) => row.id));
    const members = await admin!.from("institution_members").insert([
      { institution_id: institutionIds[0], user_id: userIds[0] },
      { institution_id: institutionIds[1], user_id: userIds[1] },
    ]);
    if (members.error) throw members.error;
    const agentA = await admin!.from("agents").insert({
      institution_id: institutionIds[0], name: `PPID Agent ${tag}`, created_by: userIds[0], updated_by: userIds[0],
    }).select("id").single();
    if (agentA.error) throw agentA.error;
    agentAId = agentA.data.id;
    const agentB = await admin!.from("agents").insert({
      institution_id: institutionIds[1], name: `Other Agent ${tag}`, created_by: userIds[1], updated_by: userIds[1],
    }).select("id").single();
    if (agentB.error) throw agentB.error;
    agentBId = agentB.data.id;
    const versionA = await admin!.from("agent_versions").insert({
      institution_id: institutionIds[0], agent_id: agentAId, version_number: 1, published_by: userIds[0], snapshot: { tag },
    }).select("id").single();
    if (versionA.error) throw versionA.error;
    versionAId = versionA.data.id;
    const versionBResult = await admin!.from("agent_versions").insert({
      institution_id: institutionIds[1], agent_id: agentBId, version_number: 1, published_by: userIds[1], snapshot: { tag },
    }).select("id").single();
    if (versionBResult.error) throw versionBResult.error;
    const sourceA = await admin!.from("knowledge_sources").insert({
      institution_id: institutionIds[0], title: `Knowledge A ${tag}`,
      kind: "text", content_text: institutionAMarker, created_by: userIds[0],
    }).select("id").single();
    if (sourceA.error) throw sourceA.error;
    sourceAId = sourceA.data.id;
    const sourceB = await admin!.from("knowledge_sources").insert({
      institution_id: institutionIds[1], title: `Knowledge B ${tag}`,
      kind: "text", content_text: institutionBMarker, created_by: userIds[1],
    }).select("id").single();
    if (sourceB.error) throw sourceB.error;
    sourceBId = sourceB.data.id;
  }, 30_000);

  afterAll(async () => {
    if (admin) {
      for (const id of [sourceAId, sourceBId]) {
        if (id) await admin.from("knowledge_sources").delete().eq("id", id);
      }
      for (const id of institutionIds) {
        await admin.from("institutions").delete().eq("id", id);
      }
      for (const id of userIds) {
        await admin.auth.admin.deleteUser(id);
      }
    }
  });

  it("prevents cross-tenant agent access via authenticated client", async () => {
    const sessionA = await authenticatedClient(emails[0], password);
    const sessionB = await authenticatedClient(emails[1], password);
    expect(await loadWithCapability(sessionA, agentBId)).toBeNull();
    expect(await loadWithCapability(sessionB, agentAId)).toBeNull();
  });

  it("isolates knowledge sources between tenants", async () => {
    const sessionA = await authenticatedClient(emails[0], password);
    const sessionB = await authenticatedClient(emails[1], password);
    const ppidKnowledge = await sessionA.from("knowledge_sources").select("title,content_text").eq("id", sourceAId);
    const otherKnowledge = await sessionB.from("knowledge_sources").select("title,content_text").eq("id", sourceBId);
    expect(JSON.stringify(ppidKnowledge.data)).not.toContain(institutionBMarker);
    expect(JSON.stringify(otherKnowledge.data)).not.toContain(institutionAMarker);
  });

  it("prevents cross-tenant admin writes", async () => {
    const adminB = await authenticatedClient(emails[1], password);
    const result = await adminB.from("agents").update({ name: "forbidden" }).eq("id", agentAId);
    expect(result.data).toEqual([]);
  });

  it("rejects extra browser-sent fields in the command envelope schema", () => {
    const extras = ["institutionId", "agentId", "versionId", "skillId", "toolName", "draftId"];
    for (const extra of extras) {
      const envelope = {
        expectedRevision: 0,
        command: { type: "message.send", text: "halo" },
        [extra]: "should-be-rejected",
      };
      const result = citizenCommandEnvelopeSchema.safeParse(envelope);
      expect(result.success).toBe(false);
    }
  });

  it("declined confirmation returns to review state", async () => {
    const ports = createMockRuntimePorts();
    const orchestrator = new CitizenOrchestrator(ports);
    const collectedFields: Record<string, unknown> = {};
    for (const f of ["nama_lengkap", "nik", "alamat", "pekerjaan", "no_telpon", "email", "rincian_informasi", "tujuan_penggunaan", "cara_memperoleh", "cara_mendapatkan_salinan"]) {
      collectedFields[f] = f === "nik" ? "1234567890123456" : `test-${f}`;
    }
    const result = await orchestrator.processTurn(
      agentAId, institutionIds[0], "confirmation_pending",
      "confirm:idem-001:no",
      { collectedFields },
    );
    expect(result.state).not.toBe("handoff_pending");
    expect(result.state).not.toBe("human_handoff");
    expect(result.prompt?.type).not.toBe("handoff");
    expect(result.state).toBe("reviewing");
    expect(result.prompt?.type).toBe("review");
  });

  it("sanitizes audit metadata on cross-tenant boundaries", () => {
    const result = sanitizeAuditMetadata({
      institutionBMarker, safe: tag, nested: { authorization: "bearer-token", count: 1 },
    });
    expect(result.institutionBMarker).toBe(institutionBMarker);
    expect(result.safe).toBe(tag);
    expect((result as Record<string, unknown>).authorization).toBeUndefined();
    expect((result.nested as Record<string, unknown>).count).toBe(1);
  });
});
