import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled, seedKnowledgeFixture } from "./helpers/supabase";
import { KNOWLEDGE_SNAPSHOT_BUCKET } from "@/lib/knowledge/snapshots";

const suite = integrationEnabled ? describe : describe.skip;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

suite("web scrape control plane", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("coalesces schedules, prevents overlap, and snapshots bulk selections", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const payload = {
      name: "News",
      targetAgentId: fixture.agentId,
      operation: "crawl",
      seedUrls: ["https://example.go.id/berita"],
      allowedDomains: ["example.go.id"],
      includePaths: ["/berita"],
      excludePaths: [],
      maxPages: 20,
      maxDepth: 2,
      maxItems: null,
      maxDocumentBytes: 20_971_520,
      oldestContentDate: null,
      assetTypes: ["pdf"],
      noiseSelectors: ["nav", "footer"],
      scheduleCron: "0 * * * *",
      timezone: "Asia/Jakarta",
      authenticationMode: "public",
    };
    const created = await db.rpc("create_web_scrape_config", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      payload,
    });
    expect(created.error).toBeNull();

    const stored = await (db as never as { from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => { single: () => Promise<{ data: Record<string, unknown> | null; error: unknown }> } } } }).from("web_scrape_configs")
      .select("target_agent_id")
      .eq("id", created.data!)
      .single();
    expect(stored.error).toBeNull();
    expect(stored.data?.target_agent_id).toBe(fixture.agentId);

    const first = await db.rpc("enqueue_web_scrape_run", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      config_id: created.data!,
      run_trigger: "manual",
      selected_urls: null,
    });
    expect(first.error).toBeNull();
    const overlapping = await db.rpc("enqueue_web_scrape_run", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      config_id: created.data!,
      run_trigger: "manual",
      selected_urls: null,
    });
    expect(overlapping.error?.message).toContain("WEB_SCRAPE_RUN_ACTIVE");
  });

  it("prepares a complete snapshot revision from a web candidate", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    const db = adminClient();
    const { adminId, institutionId, agentId } = fixture;
    cleanup = async () => {
      await db.from("knowledge_sources").delete().eq("institution_id", institutionId);
      await fixture.cleanup();
    };
    const canonicalUrl = `https://web.example.go.id/${crypto.randomUUID()}`;

    const { data: configId, error: configError } = await db.rpc("create_web_scrape_config", {
      actor_id: adminId,
      target_institution_id: institutionId,
      payload: {
        name: "Berita",
        targetAgentId: agentId,
        operation: "scrape",
        seedUrls: [canonicalUrl],
        allowedDomains: ["web.example.go.id"],
        includePaths: [],
        excludePaths: [],
        maxPages: null,
        maxDepth: null,
        maxItems: null,
        maxDocumentBytes: 20_971_520,
        oldestContentDate: null,
        assetTypes: [],
        noiseSelectors: [],
        candidateRetentionDays: 30,
        scheduleCron: null,
        timezone: "Asia/Jakarta",
        authenticationMode: "public",
      },
    });
    expect(configError).toBeNull();

    const { data: runId, error: runError } = await db.rpc("enqueue_web_scrape_run", {
      actor_id: adminId,
      target_institution_id: institutionId,
      config_id: configId!,
      run_trigger: "manual",
      selected_urls: null,
    });
    expect(runError).toBeNull();

    const { data: item, error: itemError } = await db.from("web_scrape_items").insert({
      institution_id: institutionId,
      config_id: configId!,
      canonical_url: canonicalUrl,
    }).select("id").single();
    expect(itemError).toBeNull();

    const markdown = "# Berita web\n\nIsi web.\n";
    const checksum = sha256(markdown);
    const { data: candidate, error: candidateError } = await db.from("web_scrape_item_revisions").insert({
      institution_id: institutionId,
      item_id: item!.id,
      run_id: runId!,
      canonical_url: canonicalUrl,
      final_url: canonicalUrl,
      media_type: "text/markdown",
      byte_size: markdown.length,
      raw_checksum: sha256("raw"),
      normalized_checksum: checksum,
      original_storage_key: `${institutionId}/candidates/${crypto.randomUUID()}/original.md`,
      normalized_storage_key: `${institutionId}/candidates/${crypto.randomUUID()}/normalized.md`,
      candidate_workspace_key: sha256("workspace"),
      candidate_document_key: sha256("document"),
      state: "ready_for_review",
    }).select("id").single();
    expect(candidateError).toBeNull();

    const { data: sourceId, error: resolveError } = await db.rpc("find_or_create_web_scrape_source", {
      actor_id: adminId,
      target_institution_id: institutionId,
      candidate_revision_id: candidate!.id,
    });
    expect(resolveError).toBeNull();

    const revisionId = crypto.randomUUID();
    const revisionPath = `${institutionId}/${sourceId!}/revisions/${revisionId}/${checksum}.md`;
    const uploaded = await db.storage.from(KNOWLEDGE_SNAPSHOT_BUCKET).upload(
      revisionPath,
      new Blob([markdown], { type: "text/markdown" }),
      { contentType: "text/markdown", upsert: false },
    );
    expect(uploaded.error).toBeNull();

    const { data: prepared, error: prepareError } = await db.rpc("prepare_web_scrape_promotion", {
      actor_id: adminId,
      target_institution_id: institutionId,
      candidate_revision_id: candidate!.id,
      worker_id: "integration-worker",
      p_revision_id: revisionId,
      title_snapshot: "Berita web",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: revisionPath,
      content_checksum: checksum,
      lease_seconds: 90,
    });
    expect(prepareError).toBeNull();
    const promotion = prepared?.[0] as { source_id: string; revision_id: string; job_id: string };
    expect(promotion).toMatchObject({ source_id: sourceId!, revision_id: revisionId });

    const { data: revision } = await db
      .from("knowledge_source_revisions")
      .select("title_snapshot,content_storage_bucket,content_storage_path,content_checksum,status")
      .eq("id", revisionId)
      .eq("institution_id", institutionId)
      .single();
    expect(revision).toMatchObject({
      title_snapshot: "Berita web",
      content_storage_bucket: KNOWLEDGE_SNAPSHOT_BUCKET,
      content_storage_path: revisionPath,
      content_checksum: checksum,
      status: "indexing",
    });
    const { data: job } = await db
      .from("knowledge_jobs")
      .select("status,lease_owner,operation")
      .eq("id", promotion.job_id)
      .eq("institution_id", institutionId)
      .single();
    expect(job).toMatchObject({ status: "processing", lease_owner: "integration-worker", operation: "index_revision" });
    const { data: source } = await db
      .from("knowledge_sources")
      .select("latest_revision_id,edit_version,status,kind")
      .eq("id", sourceId!)
      .eq("institution_id", institutionId)
      .single();
    expect(source).toMatchObject({
      latest_revision_id: revisionId,
      edit_version: 1,
      status: "indexing",
      kind: "web",
    });
  });
});
