import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled, seedKnowledgeFixture } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("LightRAG control-plane lifecycle", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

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

    const { data: rows } = await db
      .from("lightrag_document_mappings")
      .select("id,state")
      .in("id", [oldMapping, newMapping])
      .order("id");
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: oldMapping, state: "deleting" },
        { id: newMapping, state: "serving" },
      ]),
    );
    const { count } = await db
      .from("knowledge_jobs")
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

    expect(
      (
        await db.rpc("request_lightrag_source_deactivation", {
          actor_id: fixture.adminId,
          target_institution_id: fixture.institutionId,
          source_id: fixture.sourceId,
        })
      ).error,
    ).toBeNull();

    const pending = await db
      .from("knowledge_sources")
      .select("is_active,serving_state")
      .eq("id", fixture.sourceId)
      .single();
    expect(pending.data).toEqual({ is_active: true, serving_state: "pending_deactivation" });

    const { data: claimed } = await db.rpc("claim_knowledge_job", {
      worker_id: "delete-worker",
      lease_seconds: 90,
    });
    const job = claimed?.find((row) => row.mapping_id === mappingId);
    expect(job).toBeDefined();
    expect(
      (
        await db.rpc("complete_lightrag_document_delete", {
          job_id: job!.id,
          worker_id: "delete-worker",
          mapping_id: mappingId,
        })
      ).error,
    ).toBeNull();

    const complete = await db
      .from("knowledge_sources")
      .select("is_active,serving_state,active_revision_id")
      .eq("id", fixture.sourceId)
      .single();
    expect(complete.data).toEqual({
      is_active: false,
      serving_state: "deactivated",
      active_revision_id: null,
    });
  });

  it("publishes an indexed item only after every serving mapping is processed", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const sourceId = crypto.randomUUID();
    await db.from("knowledge_sources").insert({
      id: sourceId,
      institution_id: fixture.institutionId,
      kind: "text",
      title: `Unpublished ${crypto.randomUUID()}`,
      content_text: "Indexed but not serving",
      created_by: fixture.adminId,
      status: "ready",
      is_active: true,
    });
    const { data: revision, error: revisionError } = await db
      .from("knowledge_source_revisions")
      .insert({
        institution_id: fixture.institutionId,
        source_id: sourceId,
        revision_number: 1,
        status: "ready",
        content_checksum: "a".repeat(64),
      })
      .select("id")
      .single();
    expect(revisionError).toBeNull();
    await db
      .from("knowledge_sources")
      .update({ indexed_revision_id: revision!.id })
      .eq("id", sourceId);
    await db.from("knowledge_indexed_documents").insert({
      institution_id: fixture.institutionId,
      source_id: sourceId,
      revision_id: revision!.id,
      workspace_key: "1".repeat(64),
      document_key: "2".repeat(64),
      content_checksum: "a".repeat(64),
      pipeline_hash: "3".repeat(64),
      artifact_bucket: "knowledge-files",
      artifact_storage_key: `indexed/${fixture.institutionId}/${sourceId}/${revision!.id}/a`,
      artifact_media_type: "text/plain",
      artifact_checksum: "a".repeat(64),
    });

    const { data: requested } = await db.rpc("request_knowledge_publication", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      p_source_id: sourceId,
      p_action: "publish",
      idempotency_key: crypto.randomUUID(),
      request_checksum: "a".repeat(64),
    });
    expect(requested?.[0]?.publication_state).toBe("unpublished");

    const { data: claimed } = await db.rpc("claim_knowledge_publication_job", {
      worker_id: "it-worker",
      lease_seconds: 90,
    });
    const job = claimed?.find((row) => row.source_id === sourceId);
    expect(job).toBeDefined();

    const pendingMappingId = crypto.randomUUID();
    await db.from("lightrag_document_mappings").insert({
      id: pendingMappingId,
      institution_id: fixture.institutionId,
      agent_id: fixture.agentId,
      source_id: sourceId,
      revision_id: revision!.id,
      workspace_key: "4".repeat(64),
      document_key: "5".repeat(64),
      content_checksum: "a".repeat(64),
      pipeline_hash: "6".repeat(64),
      state: "pending",
    });
    const { error: gateError } = await db.rpc("complete_knowledge_publish", {
      job_id: job!.id,
      worker_id: "it-worker",
      expected_mapping_ids: [pendingMappingId],
    });
    expect(gateError).not.toBeNull();

    await db
      .from("lightrag_document_mappings")
      .update({ state: "processed", updated_at: new Date().toISOString() })
      .eq("id", pendingMappingId);
    const { error: completeError } = await db.rpc("complete_knowledge_publish", {
      job_id: job!.id,
      worker_id: "it-worker",
      expected_mapping_ids: [pendingMappingId],
    });
    expect(completeError).toBeNull();

    const published = await db
      .from("knowledge_sources")
      .select("active_revision_id,serving_state,publication_action")
      .eq("id", sourceId)
      .single();
    expect(published.data).toEqual({
      active_revision_id: revision!.id,
      serving_state: "serving",
      publication_action: null,
    });
  });
});
