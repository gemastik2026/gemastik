import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip; const suffix = crypto.randomUUID(); const password = "Only-for-confirmed-development-42!";
const vector = `[${Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0).join(",")}]`;

suite("hosted vector retrieval isolation", () => {
  const admin = integrationEnabled ? adminClient() : null; const users: string[] = []; const institutions: string[] = []; let agentA = ""; let institutionA = "";
  async function setupTenant(label: string) {
    const email = `vector-${label}-${suffix}@example.invalid`; const { data: user, error: userError } = await admin!.auth.admin.createUser({ email, password, email_confirm: true }); if (userError) throw userError; users.push(user.user.id);
    await admin!.from("profiles").upsert({ id: user.user.id, email }); const { data: institution, error } = await admin!.from("institutions").insert({ name: `Vector ${label} ${suffix}`, slug: `vector-${label.toLowerCase()}-${suffix}`, created_by: user.user.id }).select("id").single(); if (error || !institution) throw error ?? new Error("Institution missing"); institutions.push(institution.id);
    await admin!.from("institution_members").insert({ institution_id: institution.id, user_id: user.user.id, role: "institution_admin", status: "active" }); const { data: agent, error: agentError } = await admin!.from("agents").insert({ institution_id: institution.id, name: `Agent ${label}`, created_by: user.user.id, updated_by: user.user.id }).select("id").single(); if (agentError || !agent) throw agentError ?? new Error("Agent missing");
    const sourceId = crypto.randomUUID(); await admin!.from("knowledge_sources").insert({ id: sourceId, institution_id: institution.id, kind: "text", title: `Source ${label}`, content_text: "Evidence", created_by: user.user.id, status: "ready" }); const { data: revision, error: revisionError } = await admin!.from("knowledge_source_revisions").insert({ institution_id: institution.id, source_id: sourceId, revision_number: 1, status: "ready" }).select("id").single(); if (revisionError || !revision) throw revisionError ?? new Error("Revision missing"); await admin!.from("knowledge_sources").update({ active_revision_id: revision.id }).eq("id", sourceId);
    await admin!.from("knowledge_chunks").insert(Array.from({ length: 7 }, (_, index) => ({ institution_id: institution.id, source_id: sourceId, revision_id: revision.id, chunk_index: index, content: `Evidence ${label} ${index}`, checksum: crypto.randomUUID().replaceAll("-", ""), embedding: vector, location: { title: `Source ${label}`, index } })));
    await admin!.from("agent_knowledge_scopes").insert({ institution_id: institution.id, agent_id: agent.id, source_id: sourceId }); return { institutionId: institution.id, agentId: agent.id, sourceId };
  }
  beforeAll(async () => { const a = await setupTenant("A"); await setupTenant("B"); institutionA = a.institutionId; agentA = a.agentId; });
  afterAll(async () => { for (const id of institutions) await admin!.from("institutions").delete().eq("id", id); for (const id of users) await admin!.auth.admin.deleteUser(id); });
  it("returns at most six 768-dimensional HNSW matches above threshold without another tenant's chunks", async () => { const { data, error } = await admin!.rpc("match_knowledge_chunks", { target_institution_id: institutionA, target_agent_id: agentA, target_skill_id: crypto.randomUUID(), query_embedding: vector, similarity_threshold: 0.55, result_limit: 99 }); expect(error).toBeNull(); expect(data).toHaveLength(6); expect(data?.every((row) => row.source_title === "Source A" && row.similarity >= 0.55)).toBe(true); });
});
