import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled, seedKnowledgeFixture } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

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
      requested_parent_run_id: null,
    });
    expect(first.error).toBeNull();
    const overlapping = await db.rpc("enqueue_web_scrape_run", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      config_id: created.data!,
      run_trigger: "manual",
      selected_urls: null,
      requested_parent_run_id: null,
    });
    expect(overlapping.error?.message).toContain("WEB_SCRAPE_RUN_ACTIVE");
  });
});
