import { afterEach, describe, expect, it } from "vitest";
import {
  adminClient,
  integrationEnabled,
  seedKnowledgeFixture,
} from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("Knowledge Item publication lifecycle", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  async function seedUnpublishedItem(db: ReturnType<typeof adminClient>, fixture: Awaited<ReturnType<typeof seedKnowledgeFixture>>) {
    const sourceId = crypto.randomUUID();
    await db.from("knowledge_sources").insert({
      id: sourceId,
      institution_id: fixture.institutionId,
      kind: "text",
      title: `Publication ${crypto.randomUUID()}`,
      content_text: "Stored approved bytes",
      created_by: fixture.adminId,
      status: "ready",
      is_active: true,
    });
    const { data: revision } = await db.from("knowledge_source_revisions")
      .insert({
        institution_id: fixture.institutionId,
        source_id: sourceId,
        revision_number: 1,
        status: "ready",
        content_checksum: "a".repeat(64),
      })
      .select("id")
      .single();
    await db.from("knowledge_sources")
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
    return { sourceId, revisionId: revision!.id };
  }

  it("unpublish preserves the indexed revision and a later publish recreates serving mappings", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const { sourceId, revisionId } = await seedUnpublishedItem(db, fixture);

    // Publish phase: stage one processed mapping and commit.
    await db.rpc("request_knowledge_publication", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      p_source_id: sourceId,
      p_action: "publish",
      idempotency_key: crypto.randomUUID(),
      request_checksum: "a".repeat(64),
    });
    const { data: claimed } = await db.rpc("claim_knowledge_publication_job", {
      worker_id: "pub-worker",
      lease_seconds: 90,
    });
    const publishJob = claimed?.find((row) => row.source_id === sourceId);
    const mappingId = crypto.randomUUID();
    await db.from("lightrag_document_mappings").insert({
      id: mappingId,
      institution_id: fixture.institutionId,
      agent_id: fixture.agentId,
      source_id: sourceId,
      revision_id: revisionId,
      workspace_key: "4".repeat(64),
      document_key: "5".repeat(64),
      content_checksum: "a".repeat(64),
      pipeline_hash: "6".repeat(64),
      state: "processed",
    });
    expect((await db.rpc("complete_knowledge_publish", {
      job_id: publishJob!.id,
      worker_id: "pub-worker",
      expected_mapping_ids: [mappingId],
    })).error).toBeNull();

    const published = await db.from("knowledge_sources")
      .select("active_revision_id,indexed_revision_id,serving_state")
      .eq("id", sourceId).single();
    expect(published.data).toEqual({
      active_revision_id: revisionId,
      indexed_revision_id: revisionId,
      serving_state: "serving",
    });

    // Unpublish phase: delete the serving mapping then commit.
    await db.rpc("request_knowledge_publication", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      p_source_id: sourceId,
      p_action: "unpublish",
      idempotency_key: crypto.randomUUID(),
      request_checksum: "b".repeat(64),
    });
    const { data: claimedUnpub } = await db.rpc("claim_knowledge_publication_job", {
      worker_id: "unpub-worker",
      lease_seconds: 90,
    });
    const unpubJob = claimedUnpub?.find((row) => row.source_id === sourceId);
    await db.rpc("mark_knowledge_publication_remote_started", {
      job_id: unpubJob!.id,
      worker_id: "unpub-worker",
    });
    await db.from("lightrag_document_mappings")
      .update({ state: "deleted", deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", mappingId);
    expect((await db.rpc("complete_knowledge_unpublish", {
      job_id: unpubJob!.id,
      worker_id: "unpub-worker",
      expected_mapping_ids: [mappingId],
    })).error).toBeNull();

    const unpublished = await db.from("knowledge_sources")
      .select("active_revision_id,indexed_revision_id,serving_state,publication_action")
      .eq("id", sourceId).single();
    expect(unpublished.data).toEqual({
      active_revision_id: null,
      indexed_revision_id: revisionId,
      serving_state: "not_serving",
      publication_action: null,
    });
    const { count } = await db.from("knowledge_indexed_documents")
      .select("id", { count: "exact", head: true })
      .eq("source_id", sourceId);
    expect(count).toBe(1);

    // Re-publish from the preserved artifact.
    await db.rpc("request_knowledge_publication", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      p_source_id: sourceId,
      p_action: "publish",
      idempotency_key: crypto.randomUUID(),
      request_checksum: "c".repeat(64),
    });
    const { data: claimedRepub } = await db.rpc("claim_knowledge_publication_job", {
      worker_id: "pub-worker",
      lease_seconds: 90,
    });
    const repubJob = claimedRepub?.find((row) => row.source_id === sourceId);
    const recreatedId = crypto.randomUUID();
    await db.from("lightrag_document_mappings").insert({
      id: recreatedId,
      institution_id: fixture.institutionId,
      agent_id: fixture.agentId,
      source_id: sourceId,
      revision_id: revisionId,
      workspace_key: "7".repeat(64),
      document_key: "8".repeat(64),
      content_checksum: "a".repeat(64),
      pipeline_hash: "9".repeat(64),
      state: "processed",
    });
    expect((await db.rpc("complete_knowledge_publish", {
      job_id: repubJob!.id,
      worker_id: "pub-worker",
      expected_mapping_ids: [recreatedId],
    })).error).toBeNull();
    const republished = await db.from("knowledge_sources")
      .select("active_revision_id")
      .eq("id", sourceId).single();
    expect(republished.data?.active_revision_id).toBe(revisionId);
  });
});
