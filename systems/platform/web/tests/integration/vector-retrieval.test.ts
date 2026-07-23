import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip; const suffix = crypto.randomUUID(); const password = "Only-for-confirmed-development-42!";
const vector = `[${Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0).join(",")}]`;

suite("hosted document retrieval isolation via match_documents", () => {
  const admin = integrationEnabled ? adminClient() : null; const users: string[] = []; const institutions: string[] = []; let institutionA = ""; let agentVersionA = ""; let batchA = "";
  async function setupTenant(label: string) {
    const email = `v2-vector-${label}-${suffix}@example.invalid`; const { data: user, error: userError } = await admin!.auth.admin.createUser({ email, password, email_confirm: true }); if (userError) throw userError; users.push(user.user.id);
    await admin!.from("profiles").upsert({ id: user.user.id, email }); const { data: institution, error } = await admin!.from("institutions").insert({ name: `V2 Vector ${label} ${suffix}`, slug: `v2-vector-${label.toLowerCase()}-${suffix}`, created_by: user.user.id }).select("id").single(); if (error || !institution) throw error ?? new Error("Institution missing"); institutions.push(institution.id);
    await admin!.from("institution_members").insert({ institution_id: institution.id, user_id: user.user.id, role: "institution_admin", status: "active" });
    const { data: agent, error: agentError } = await admin!.from("agents").insert({ institution_id: institution.id, name: `V2 Agent ${label}`, created_by: user.user.id, updated_by: user.user.id }).select("id").single(); if (agentError || !agent) throw agentError ?? new Error("Agent missing");
    const { data: version, error: versionError } = await admin!.from("agent_versions").insert({ institution_id: institution.id, agent_id: agent.id, version_number: 1, snapshot: "{}", published_by: user.user.id }).select("id").single(); if (versionError || !version) throw versionError ?? new Error("Version missing");
    await admin!.from("agents").update({ active_version_id: version.id }).eq("id", agent.id).eq("institution_id", institution.id);
    const sourceId = crypto.randomUUID(); await admin!.from("knowledge_sources").insert({ id: sourceId, institution_id: institution.id, kind: "text", title: `V2 Source ${label}`, content_text: "Evidence", created_by: user.user.id, status: "ready" });
    const { data: revision, error: revisionError } = await admin!.from("knowledge_source_revisions").insert({ institution_id: institution.id, source_id: sourceId, revision_number: 1, status: "ready" }).select("id").single(); if (revisionError || !revision) throw revisionError ?? new Error("Revision missing");
    const batchId = crypto.randomUUID();
    await admin!.from("knowledge_ingestion_batches").insert({ id: batchId, institution_id: institution.id, agent_id: agent.id, agent_version_id: version.id, skill_id: null, source_id: sourceId, revision_id: revision.id, pipeline_hash: "a".repeat(64), status: "active", node_count: 7, embedding_dimensions: 768 });
    const embeddingArr = vector.replace(/^\[|\]$/g, "").split(",").map(Number);
    for (let index = 0; index < 7; index++) {
      await admin!.from("llamaindex_nodes").insert({ id: crypto.randomUUID(), content: `V2 Evidence ${label} ${index}`, metadata: { institution_id: institution.id, agent_id: agent.id, agent_version_id: version.id, skill_scope: "agent-wide", source_id: sourceId, revision_id: revision.id, source_title: `V2 Source ${label}`, document_location: JSON.stringify({ title: `V2 Source ${label}`, index }), publication_status: "published", ingestion_batch_id: batchId }, embedding: vector, ingestion_batch_id: batchId });
    }
    await admin!.from("knowledge_sources").update({ active_revision_id: revision.id }).eq("id", sourceId);
    return { institutionId: institution.id, agentVersionId: version.id, batchId };
  }
  beforeAll(async () => { const a = await setupTenant("A"); await setupTenant("B"); institutionA = a.institutionId; agentVersionA = a.agentVersionId; batchA = a.batchId; });
  afterAll(async () => { for (const id of institutions) await admin!.from("institutions").delete().eq("id", id); for (const id of users) await admin!.auth.admin.deleteUser(id); });
  it("returns at most six 768-dimensional matches above threshold without another tenant's nodes", async () => {
    const { data, error } = await admin!.rpc("match_documents", {
      query_embedding: vector,
      match_count: 99,
      filter: { institution_id: institutionA, agent_version_id: agentVersionA, ingestion_batch_id: batchA, publication_status: "published" },
    });
    expect(error).toBeNull(); expect(data).toHaveLength(6);
    expect(data?.every((row) => (row.metadata as Record<string, string>)?.source_title === "V2 Source A" && row.similarity >= 0.55)).toBe(true);
  });
});
