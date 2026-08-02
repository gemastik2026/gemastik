import { afterEach, describe, expect, it, vi } from "vitest";
import type { LightRagClient } from "@/lib/lightrag/client";
import { KnowledgeWorker } from "@/worker/knowledge-worker";
import {
  adminClient,
  integrationEnabled,
  seedKnowledgeFixture,
} from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("LightRAG control-plane lifecycle", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  const workerId = "latest-wins-worker";
  const db = integrationEnabled ? adminClient() : null;
  const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

  async function activate(jobId: string, mappingId: string): Promise<boolean> {
    const { data, error } = await (db!.rpc as any)("activate_lightrag_revision", {
      job_id: jobId,
      worker_id: workerId,
      expected_mapping_ids: [mappingId],
    });
    if (error) throw error;
    return data === true;
  }

  async function readActiveRevision(sourceId: string): Promise<string | null> {
    const { data, error } = await db!
      .from("knowledge_sources")
      .select("active_revision_id")
      .eq("id", sourceId)
      .single();
    if (error) throw error;
    return data.active_revision_id;
  }

  async function readJobStatus(jobId: string): Promise<string> {
    const { data, error } = await db!
      .from("knowledge_jobs")
      .select("status")
      .eq("id", jobId)
      .single();
    if (error) throw error;
    return data.status;
  }

  async function readMappingState(mappingId: string): Promise<string> {
    const { data, error } = await db!
      .from("lightrag_document_mappings")
      .select("state")
      .eq("id", mappingId)
      .single();
    if (error) throw error;
    return data.state;
  }

  async function readSourceStatus(sourceId: string): Promise<string> {
    const { data, error } = await db!
      .from("knowledge_sources")
      .select("status")
      .eq("id", sourceId)
      .single();
    if (error) throw error;
    return data.status;
  }

  async function failIndexJob(
    jobId: string,
    failure: { code: string; message: string },
  ): Promise<void> {
    const { error } = await db!.rpc("fail_knowledge_job", {
      job_id: jobId,
      worker_id: workerId,
      failure,
      retryable: true,
    });
    if (error) throw error;
  }

  it("activates the new revision before scheduling old document deletion", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const oldMapping = crypto.randomUUID();
    const newMapping = crypto.randomUUID();

    await db.from("lightrag_document_mappings").insert([
      {
        id: oldMapping,
        institution_id: fixture.institutionId,
        agent_id: fixture.agentId,
        source_id: fixture.sourceId,
        revision_id: fixture.activeRevisionId,
        workspace_key: "a".repeat(64),
        document_key: "b".repeat(64),
        content_checksum: "c".repeat(64),
        pipeline_hash: "d".repeat(64),
        state: "serving",
      },
      {
        id: newMapping,
        institution_id: fixture.institutionId,
        agent_id: fixture.agentId,
        source_id: fixture.sourceId,
        revision_id: fixture.pendingRevisionId,
        workspace_key: "a".repeat(64),
        document_key: "e".repeat(64),
        content_checksum: "f".repeat(64),
        pipeline_hash: "1".repeat(64),
        state: "processed",
      },
    ]);

    const { data: claimed } = await db.rpc("claim_knowledge_job", {
      worker_id: "test-worker",
      lease_seconds: 90,
    });
    const job = claimed?.find((row) => row.revision_id === fixture.pendingRevisionId);
    expect(job).toBeDefined();

    const { error } = await db.rpc("activate_lightrag_revision", {
      job_id: job!.id,
      worker_id: "test-worker",
      expected_mapping_ids: [newMapping],
    });
    expect(error).toBeNull();

    const { data: rows } = await db.from("lightrag_document_mappings")
      .select("id,state").in("id", [oldMapping, newMapping]).order("id");
    expect(rows).toEqual(expect.arrayContaining([
      { id: oldMapping, state: "deleting" },
      { id: newMapping, state: "serving" },
    ]));
    const { count } = await db.from("knowledge_jobs")
      .select("id", { count: "exact", head: true })
      .eq("mapping_id", oldMapping)
      .eq("operation", "delete_document");
    expect(count).toBe(1);
  });

  it("keeps a pending deactivation serving until its last delete completes", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const mappingId = crypto.randomUUID();
    await db.from("lightrag_document_mappings").insert({
      id: mappingId,
      institution_id: fixture.institutionId,
      agent_id: fixture.agentId,
      source_id: fixture.sourceId,
      revision_id: fixture.activeRevisionId,
      workspace_key: "2".repeat(64),
      document_key: "3".repeat(64),
      content_checksum: "4".repeat(64),
      pipeline_hash: "5".repeat(64),
      state: "serving",
    });

    expect((await db.rpc("request_lightrag_source_deactivation", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      source_id: fixture.sourceId,
    })).error).toBeNull();

    const pending = await db.from("knowledge_sources")
      .select("is_active,serving_state").eq("id", fixture.sourceId).single();
    expect(pending.data).toEqual({ is_active: true, serving_state: "pending_deactivation" });

    const { data: claimed } = await db.rpc("claim_knowledge_job", {
      worker_id: "delete-worker",
      lease_seconds: 90,
    });
    const job = claimed?.find((row) => row.mapping_id === mappingId);
    expect(job).toBeDefined();
    expect((await db.rpc("complete_lightrag_document_delete", {
      job_id: job!.id,
      worker_id: "delete-worker",
      mapping_id: mappingId,
    })).error).toBeNull();

    const complete = await db.from("knowledge_sources")
      .select("is_active,serving_state,active_revision_id")
      .eq("id", fixture.sourceId).single();
    expect(complete.data).toEqual({
      is_active: false,
      serving_state: "deactivated",
      active_revision_id: null,
    });
  });

  it("enforces latest-wins activation and propagates index failure", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const { institutionId, agentId, sourceId } = fixture;
    const revisionServing = fixture.activeRevisionId;
    const revisionN = fixture.pendingRevisionId;
    const { data: jobNRow } = await db!
      .from("knowledge_jobs").select("id").eq("revision_id", revisionN).single();
    const jobN = jobNRow!.id;
    const revisionNPlusOne = crypto.randomUUID();
    const revisionNPlusTwo = crypto.randomUUID();
    const mappingServing = crypto.randomUUID();
    const mappingN = crypto.randomUUID();
    const mappingNPlusOne = crypto.randomUUID();
    const mappingNPlusTwo = crypto.randomUUID();

    await db!.from("lightrag_document_mappings").insert({
      id: mappingServing, institution_id: institutionId, agent_id: agentId,
      source_id: sourceId, revision_id: revisionServing,
      workspace_key: hex64(), document_key: hex64(),
      content_checksum: hex64(), pipeline_hash: hex64(), state: "serving",
    });

    // A prior edit superseded the old index job and left a processed mapping.
    await db!.from("knowledge_jobs").update({
      status: "superseded",
      superseded_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    }).eq("id", jobN);
    await db!.from("knowledge_source_revisions").update({
      status: "superseded",
      superseded_at: new Date().toISOString(),
    }).eq("id", revisionN);
    await db!.from("lightrag_document_mappings").insert({
      id: mappingN, institution_id: institutionId, agent_id: agentId,
      source_id: sourceId, revision_id: revisionN,
      workspace_key: hex64(), document_key: hex64(),
      content_checksum: hex64(), pipeline_hash: hex64(), state: "processed",
    });

    // The newest edit: revision N+1 with a processed mapping and pending job.
    await db!.from("knowledge_source_revisions").insert({
      id: revisionNPlusOne, institution_id: institutionId, source_id: sourceId,
      revision_number: 3, status: "ready", title_snapshot: `Latest ${revisionNPlusOne}`,
      content_storage_bucket: "knowledge-files",
      content_storage_path: `${institutionId}/${sourceId}/revisions/${revisionNPlusOne}/9${"9".repeat(63)}.md`,
      content_checksum: "9".repeat(64),
    });
    await db!.from("lightrag_document_mappings").insert({
      id: mappingNPlusOne, institution_id: institutionId, agent_id: agentId,
      source_id: sourceId, revision_id: revisionNPlusOne,
      workspace_key: hex64(), document_key: hex64(),
      content_checksum: hex64(), pipeline_hash: hex64(), state: "processed",
    });
    const jobNPlusOne = crypto.randomUUID();
    await db!.from("knowledge_jobs").insert({
      id: jobNPlusOne, institution_id: institutionId, source_id: sourceId,
      revision_id: revisionNPlusOne, operation: "index_revision",
      status: "pending", max_attempts: 3,
    });
    await db!.from("knowledge_sources").update({ latest_revision_id: revisionNPlusOne })
      .eq("id", sourceId).eq("institution_id", institutionId);

    // The superseded job cannot be activated.
    expect(await activate(jobN, mappingN)).toBe(false);
    expect(await readActiveRevision(sourceId)).toBe(revisionServing);
    expect(await readJobStatus(jobN)).toBe("superseded");

    // The latest job activates: pointer moves, new mapping serves, old deletes.
    const { data: claimed } = await db!.rpc("claim_knowledge_job", {
      worker_id: workerId, lease_seconds: 90,
    });
    expect(claimed?.some((row) => row.id === jobNPlusOne)).toBe(true);

    expect(await activate(jobNPlusOne, mappingNPlusOne)).toBe(true);
    expect(await readActiveRevision(sourceId)).toBe(revisionNPlusOne);
    expect(await readMappingState(mappingNPlusOne)).toBe("serving");
    expect(await readMappingState(mappingServing)).toBe("deleting");

    // A newer edit fails; the active revision is preserved but the source fails.
    await db!.from("knowledge_source_revisions").insert({
      id: revisionNPlusTwo, institution_id: institutionId, source_id: sourceId,
      revision_number: 4, status: "ready", title_snapshot: `Latest ${revisionNPlusTwo}`,
      content_storage_bucket: "knowledge-files",
      content_storage_path: `${institutionId}/${sourceId}/revisions/${revisionNPlusTwo}/e${"e".repeat(63)}.md`,
      content_checksum: "e".repeat(64),
    });
    await db!.from("lightrag_document_mappings").insert({
      id: mappingNPlusTwo, institution_id: institutionId, agent_id: agentId,
      source_id: sourceId, revision_id: revisionNPlusTwo,
      workspace_key: hex64(), document_key: hex64(),
      content_checksum: hex64(), pipeline_hash: hex64(), state: "processed",
    });
    const jobNPlusTwo = crypto.randomUUID();
    await db!.from("knowledge_jobs").insert({
      id: jobNPlusTwo, institution_id: institutionId, source_id: sourceId,
      revision_id: revisionNPlusTwo, operation: "index_revision",
      status: "pending", max_attempts: 1,
    });
    await db!.from("knowledge_sources").update({ latest_revision_id: revisionNPlusTwo })
      .eq("id", sourceId).eq("institution_id", institutionId);

    const { data: claimedTwo } = await db!.rpc("claim_knowledge_job", {
      worker_id: workerId, lease_seconds: 90,
    });
    expect(claimedTwo?.some((row) => row.id === jobNPlusTwo)).toBe(true);

    await failIndexJob(jobNPlusTwo, { code: "LIGHTRAG_FAILED", message: "Indeks gagal." });
    expect(await readActiveRevision(sourceId)).toBe(revisionNPlusOne);
    expect(await readSourceStatus(sourceId)).toBe("index_failed");
  });

  it("deactivates a source during indexing without deleting audit or snapshot rows", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const { institutionId, agentId, sourceId, adminId } = fixture;
    const mappingServing = crypto.randomUUID();
    await db!.from("lightrag_document_mappings").insert({
      id: mappingServing, institution_id: institutionId, agent_id: agentId,
      source_id: sourceId, revision_id: fixture.activeRevisionId,
      workspace_key: hex64(), document_key: hex64(),
      content_checksum: hex64(), pipeline_hash: hex64(), state: "serving",
    });
    await db!.from("knowledge_sources").update({ latest_revision_id: fixture.activeRevisionId })
      .eq("id", sourceId).eq("institution_id", institutionId);
    const { data: pendingJobRow } = await db!
      .from("knowledge_jobs").select("id").eq("revision_id", fixture.pendingRevisionId).single();
    const pendingJobId = pendingJobRow!.id;

    const { error } = await db!.rpc("deactivate_knowledge_source", {
      actor_id: adminId,
      target_institution_id: institutionId,
      source_id: sourceId,
    });
    expect(error).toBeNull();

    const source = await db!.from("knowledge_sources")
      .select("is_active,status,content_text").eq("id", sourceId).single();
    expect(source.data?.is_active).toBe(false);
    expect(source.data?.content_text).toBe("Serving policy");

    expect(await readJobStatus(pendingJobId)).toBe("superseded");
    const { data: guard } = await (db!.rpc as any)("activate_lightrag_revision", {
      job_id: pendingJobId, worker_id: workerId, expected_mapping_ids: [],
    });
    expect(guard).toBe(false);

    expect(await readMappingState(mappingServing)).toBe("deleting");
    const { count } = await db!.from("knowledge_jobs")
      .select("id", { count: "exact", head: true })
      .eq("mapping_id", mappingServing).eq("operation", "delete_document");
    expect(count).toBe(1);

    const { count: revisionCount } = await db!.from("knowledge_source_revisions")
      .select("id", { count: "exact", head: true })
      .eq("source_id", sourceId);
    expect(revisionCount).toBeGreaterThanOrEqual(2);

    const { data: audit } = await db!.from("audit_events")
      .select("id").eq("institution_id", institutionId).limit(1);
    expect(audit).not.toBeNull();
  });

  it("finalizes a superseded index job when its lease is lost and activates only the newest", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { institutionId, agentId, sourceId, adminId } = fixture;
    const revisionN = fixture.pendingRevisionId;

    const { data: claimedN } = await db.rpc("claim_knowledge_job", {
      worker_id: workerId, lease_seconds: 90,
    });
    const jobN = claimedN?.find((row) => row.revision_id === revisionN);
    expect(jobN).toBeDefined();

    let releaseUpload: (() => void) | undefined;
    const uploadBarrier = new Promise<void>((resolve) => { releaseUpload = resolve; });
    const signals: AbortSignal[] = [];
    const lightRagClient = {
      getReadiness: vi.fn(async (_workspaceKey: string, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return { pipelineHash: "d".repeat(64) };
      }),
      uploadDocument: vi.fn(async (
        _workspaceKey: string, _metadata: unknown, _bytes: Uint8Array, _key: string, signal?: AbortSignal,
      ) => {
        if (signal) signals.push(signal);
        await uploadBarrier;
        return { status: "pending" };
      }),
      getDocument: vi.fn(async (_workspaceKey: string, _documentKey: string, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return { status: "processed", failure: null };
      }),
      deleteDocument: vi.fn(async (_workspaceKey: string, _documentKey: string, _key: string, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        return { status: "deleting" };
      }),
    } as unknown as LightRagClient;

    const worker = new KnowledgeWorker({
      workerId,
      env: { LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 4).toString("base64") },
      db: () => db,
      storage: {
        download: async () => ({ data: null, error: { message: "unused" } }),
        upload: async () => ({ error: null as { message: string } | null }),
      },
      fetchPublicDocument: (async () => { throw new Error("unused"); }) as never,
      lightRagClient: () => lightRagClient,
      parseClient: (() => { throw new Error("unused"); }) as never,
      downloadSnapshot: async () => `# Policy ${revisionN}`,
      log: () => {},
      renewalIntervalMs: 30,
    });

    const processingN = worker.process(jobN!);
    await vi.waitFor(() => expect(lightRagClient.uploadDocument).toHaveBeenCalled());

    const { data: sourceRow } = await db.from("knowledge_sources")
      .select("edit_version").eq("id", sourceId).single();
    const revisionNPlusOne = crypto.randomUUID();
    const nextChecksum = "1".repeat(64);
    const nextPath = `${institutionId}/${sourceId}/revisions/${revisionNPlusOne}/${nextChecksum}.md`;
    const { error: saveError } = await db.rpc("save_knowledge_source_revision", {
      p_actor_id: adminId,
      p_target_institution_id: institutionId,
      p_source_id: sourceId,
      p_revision_id: revisionNPlusOne,
      p_expected_edit_version: sourceRow!.edit_version,
      p_title_snapshot: `Latest ${revisionNPlusOne}`,
      p_content_storage_bucket: "knowledge-files",
      p_content_storage_path: nextPath,
      p_content_checksum: nextChecksum,
    });
    expect(saveError).toBeNull();

    expect(await readJobStatus(jobN!.id)).toBe("superseded");
    const { data: renewedN } = await db.rpc("renew_knowledge_job_lease", {
      job_id: jobN!.id, worker_id: workerId, lease_seconds: 90,
    });
    expect(renewedN).toBe(false);
    await vi.waitFor(() => expect(signals.some((signal) => signal.aborted)).toBe(true));

    releaseUpload!();
    await processingN;

    const { data: mappingN } = await db.from("lightrag_document_mappings")
      .select("id,state").eq("revision_id", revisionN).single();
    expect(mappingN?.state).toBe("deleting");
    const { count: deleteJobs } = await db.from("knowledge_jobs")
      .select("id", { count: "exact", head: true })
      .eq("mapping_id", mappingN!.id).eq("operation", "delete_document");
    expect(deleteJobs).toBe(1);

    await db.from("knowledge_jobs").delete()
      .eq("mapping_id", mappingN!.id).eq("operation", "delete_document");

    const { data: claimedN1 } = await db.rpc("claim_knowledge_job", {
      worker_id: workerId, lease_seconds: 90,
    });
    const jobN1 = claimedN1?.find((row) => row.revision_id === revisionNPlusOne);
    expect(jobN1).toBeDefined();

    const fastClient = {
      getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
      uploadDocument: vi.fn(async () => ({ status: "pending" })),
      getDocument: vi.fn(async () => ({ status: "processed", failure: null })),
      deleteDocument: vi.fn(async () => ({ status: "deleting" })),
    } as unknown as LightRagClient;
    const worker2 = new KnowledgeWorker({
      workerId,
      env: { LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 4).toString("base64") },
      db: () => db,
      storage: {
        download: async () => ({ data: null, error: { message: "unused" } }),
        upload: async () => ({ error: null as { message: string } | null }),
      },
      fetchPublicDocument: (async () => { throw new Error("unused"); }) as never,
      lightRagClient: () => fastClient,
      parseClient: (() => { throw new Error("unused"); }) as never,
      downloadSnapshot: async () => `# Policy ${revisionNPlusOne}`,
      log: () => {},
    });
    await worker2.process(jobN1!);

    expect(await readActiveRevision(sourceId)).toBe(revisionNPlusOne);
    const { data: states } = await db.from("lightrag_document_mappings")
      .select("id,state").in("revision_id", [revisionN, revisionNPlusOne]).order("id");
    expect(states).toEqual(expect.arrayContaining([
      { id: mappingN!.id, state: "deleting" },
    ]));
    const { data: servingN1 } = await db.from("lightrag_document_mappings")
      .select("state").eq("revision_id", revisionNPlusOne).single();
    expect(servingN1?.state).toBe("serving");
  });
});
