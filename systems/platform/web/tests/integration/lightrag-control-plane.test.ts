import { afterEach, describe, expect, it } from "vitest";
import {
  adminClient,
  integrationEnabled,
  seedKnowledgeFixture,
} from "./helpers/supabase";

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
});
