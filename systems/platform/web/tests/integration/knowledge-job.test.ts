import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID(); const password = "Only-for-confirmed-development-42!";
const emailPlatform = `knowledge-platform-${suffix}@example.invalid`; const emailAdmin = `knowledge-admin-${suffix}@example.invalid`;
const embedding = `[${Array.from({ length: 768 }, (_, index) => index === 0 ? 1 : 0).join(",")}]`;
const pipelineHash = "a".repeat(64);

suite("hosted knowledge job leasing and activation", () => {
  const admin = integrationEnabled ? adminClient() : null; const users: string[] = []; let institutionId = ""; let actorId = ""; let agentId = ""; let agentVersionId = "";
  const source = () => crypto.randomUUID();
  async function createSource(title: string, active = false) {
    const id = source();
    const { error } = await admin!.from("knowledge_sources").insert({ id, institution_id: institutionId, kind: "text", title, content_text: title, created_by: actorId, status: active ? "ready" : "pending" });
    if (error) throw error; return id;
  }
  async function revision(sourceId: string, number: number, status: "pending" | "ready" = "pending") {
    const { data, error } = await admin!.from("knowledge_source_revisions").insert({ institution_id: institutionId, source_id: sourceId, revision_number: number, status }).select("id").single();
    if (error || !data) throw error ?? new Error("Revision was not created"); return data.id;
  }
  async function addBatch(sourceId: string, revisionId: string, batchStatus: "validated" | "active" = "validated") {
    const batchId = crypto.randomUUID();
    const { error: batchError } = await admin!.from("knowledge_ingestion_batches").insert({
      id: batchId, institution_id: institutionId, agent_id: agentId, agent_version_id: agentVersionId,
      skill_id: null, source_id: sourceId, revision_id: revisionId, pipeline_hash: pipelineHash,
      status: batchStatus, node_count: 1, embedding_dimensions: 768,
    });
    if (batchError) throw batchError;
    const { error: nodeError } = await admin!.from("llamaindex_nodes").insert({
      id: crypto.randomUUID(), content: `Evidence ${sourceId} ${revisionId}`,
      metadata: { institution_id: institutionId, agent_id: agentId, agent_version_id: agentVersionId, skill_scope: "agent-wide", source_id: sourceId, revision_id: revisionId, source_title: "Evidence", document_location: "{}", publication_status: "published", ingestion_batch_id: batchId },
      embedding, ingestion_batch_id: batchId,
    });
    if (nodeError) throw nodeError;
    return batchId;
  }
  async function job(sourceId: string, revisionId: string, status: "pending" | "processing" = "pending", attempt = 0) {
    const { data, error } = await admin!.from("knowledge_jobs").insert({ institution_id: institutionId, source_id: sourceId, revision_id: revisionId, status, attempt, lease_owner: status === "processing" ? "expired-worker" : null, lease_expires_at: status === "processing" ? new Date(Date.now() - 1_000).toISOString() : null }).select("id").single();
    if (error || !data) throw error ?? new Error("Job was not created"); return data.id;
  }
  async function retrievedSourceIds() {
    const { data, error } = await admin!.rpc("match_documents", {
      query_embedding: embedding, match_count: 6,
      filter: { institution_id: institutionId, agent_version_id: agentVersionId, publication_status: "published" },
    });
    expect(error).toBeNull(); return data?.map((row) => (row.metadata as Record<string, string>).source_id ?? "") ?? [];
  }

  beforeAll(async () => {
    for (const email of [emailPlatform, emailAdmin]) { const { data, error } = await admin!.auth.admin.createUser({ email, password, email_confirm: true }); if (error) throw error; users.push(data.user.id); }
    actorId = users[1];
    await admin!.from("profiles").upsert([{ id: users[0], email: emailPlatform, global_role: "platform_admin" }, { id: actorId, email: emailAdmin }]);
    const { data, error } = await admin!.from("institutions").insert({ name: `Knowledge ${suffix}`, slug: `knowledge-${suffix}`, created_by: users[0] }).select("id").single();
    if (error || !data) throw error ?? new Error("Institution was not created"); institutionId = data.id;
    const { error: memberError } = await admin!.from("institution_members").insert({ institution_id: institutionId, user_id: actorId, role: "institution_admin", status: "active" }); if (memberError) throw memberError;
    const { data: agent, error: agentError } = await admin!.from("agents").insert({ institution_id: institutionId, name: "Knowledge retrieval agent", created_by: actorId, updated_by: actorId }).select("id").single();
    if (agentError || !agent) throw agentError ?? new Error("Agent was not created"); agentId = agent.id;
    const { data: version, error: versionError } = await admin!.from("agent_versions").insert({ institution_id: institutionId, agent_id: agentId, version_number: 1, snapshot: "{}", published_by: actorId }).select("id").single();
    if (versionError || !version) throw versionError ?? new Error("Version was not created"); agentVersionId = version.id;
    await admin!.from("agents").update({ active_version_id: agentVersionId }).eq("id", agentId).eq("institution_id", institutionId);
  });
  afterAll(async () => { if (institutionId) { await admin!.from("audit_events").delete().eq("institution_id", institutionId); await admin!.from("institutions").delete().eq("id", institutionId); } for (const id of users) await admin!.auth.admin.deleteUser(id); });

  it("claims different jobs concurrently and reclaims an expired lease with an incremented attempt", async () => {
    const sourceA = await createSource("Concurrent A"); const revisionA = await revision(sourceA, 1); await job(sourceA, revisionA);
    const sourceB = await createSource("Concurrent B"); const revisionB = await revision(sourceB, 1); await job(sourceB, revisionB);
    const [first, second] = await Promise.all([admin!.rpc("claim_knowledge_job", { worker_id: "worker-a", lease_seconds: 90 }), admin!.rpc("claim_knowledge_job", { worker_id: "worker-b", lease_seconds: 90 })]);
    expect(first.error).toBeNull(); expect(second.error).toBeNull(); expect(first.data?.[0]?.id).not.toBe(second.data?.[0]?.id);
    const expiredSource = await createSource("Expired"); const expiredRevision = await revision(expiredSource, 1); const expiredJob = await job(expiredSource, expiredRevision, "processing");
    const { data: claimed, error } = await admin!.rpc("claim_knowledge_job", { worker_id: "worker-c", lease_seconds: 90 });
    expect(error).toBeNull(); expect(claimed?.[0]).toMatchObject({ id: expiredJob, attempt: 1, lease_owner: "worker-c" });
    const { data: renewed, error: renewError } = await admin!.rpc("renew_knowledge_job_lease", { job_id: expiredJob, worker_id: "worker-c", lease_seconds: 90 });
    expect(renewError).toBeNull(); expect(renewed).toBe(true);
  });

  it("retries a transient failure at most three times and does not retry input failure", async () => {
    const transientSource = await createSource("Retry"); const transientRevision = await revision(transientSource, 1); const transientJob = await job(transientSource, transientRevision);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const { data: claimed, error: claimError } = await admin!.rpc("claim_knowledge_job", { worker_id: `retry-${attempt}`, lease_seconds: 90 }); expect(claimError).toBeNull(); expect(claimed?.[0]?.id).toBe(transientJob);
      const { error } = await admin!.rpc("fail_knowledge_job", { job_id: transientJob, worker_id: `retry-${attempt}`, retryable: true, failure: { code: "NETWORK", message: "transient" } }); expect(error).toBeNull();
      if (attempt < 3) await admin!.from("knowledge_jobs").update({ available_at: new Date(Date.now() - 1_000).toISOString() }).eq("id", transientJob);
    }
    const { data: retryStatus } = await admin!.from("knowledge_jobs").select("status,attempt").eq("id", transientJob).single(); expect(retryStatus).toEqual({ status: "failed", attempt: 3 });
    const inputSource = await createSource("Input"); const inputRevision = await revision(inputSource, 1); const inputJob = await job(inputSource, inputRevision);
    const { data: inputClaim } = await admin!.rpc("claim_knowledge_job", { worker_id: "input", lease_seconds: 90 }); expect(inputClaim?.[0]?.id).toBe(inputJob);
    await admin!.rpc("fail_knowledge_job", { job_id: inputJob, worker_id: "input", retryable: false, failure: { code: "PDF_TEXT_LAYER_REQUIRED", message: "input" } });
    const { data: inputStatus } = await admin!.from("knowledge_jobs").select("status,attempt").eq("id", inputJob).single(); expect(inputStatus).toEqual({ status: "failed", attempt: 1 });
  });

  it("keeps old active batch retrievable through pending and failed reindex, then removes them after deletion", async () => {
    const sourceId = await createSource("Atomic", true); const oldRevision = await revision(sourceId, 1, "ready");
    await addBatch(sourceId, oldRevision, "active"); await admin!.from("knowledge_sources").update({ active_revision_id: oldRevision }).eq("id", sourceId);
    await admin!.from("agent_knowledge_scopes").insert({ institution_id: institutionId, agent_id: agentId, source_id: sourceId });
    const failedRevision = await revision(sourceId, 2); const failedJob = await job(sourceId, failedRevision);
    expect(await retrievedSourceIds()).toEqual([sourceId]);
    const { data: claimed } = await admin!.rpc("claim_knowledge_job", { worker_id: "failed", lease_seconds: 90 }); expect(claimed?.[0]?.id).toBe(failedJob);
    await admin!.rpc("fail_knowledge_job", { job_id: failedJob, worker_id: "failed", retryable: false, failure: { code: "INVALID_FILE_CONTENT", message: "bad" } });
    const { data: afterFailure } = await admin!.from("knowledge_sources").select("active_revision_id,status").eq("id", sourceId).single(); expect(afterFailure).toEqual({ active_revision_id: oldRevision, status: "ready" });
    expect(await retrievedSourceIds()).toEqual([sourceId]);
    const nextRevision = await revision(sourceId, 3); const nextBatchId = await addBatch(sourceId, nextRevision, "validated"); const nextJob = await job(sourceId, nextRevision);
    expect(await retrievedSourceIds()).toEqual([sourceId]);
    const { data: processing } = await admin!.rpc("claim_knowledge_job", { worker_id: "complete", lease_seconds: 90 }); expect(processing?.[0]?.id).toBe(nextJob);
    const { error: activateError } = await admin!.rpc("activate_knowledge_ingestion_batches", { revision_id: nextRevision, expected_batch_ids: [nextBatchId] }); expect(activateError).toBeNull();
    const { data: activated } = await admin!.from("knowledge_sources").select("active_revision_id,status").eq("id", sourceId).single(); expect(activated).toEqual({ active_revision_id: nextRevision, status: "ready" });
    const { error: deactivateError } = await admin!.rpc("deactivate_knowledge_source", { actor_id: actorId, target_institution_id: institutionId, source_id: sourceId }); expect(deactivateError).toBeNull();
    expect(await retrievedSourceIds()).toEqual([]);
  });
});
