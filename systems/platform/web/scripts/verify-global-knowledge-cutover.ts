import { createAdminSupabase } from "@/lib/supabase/admin";
import { verifyGlobalKnowledgeCutover, type CutoverState } from "@/lib/knowledge/cutover";

// The verifier intentionally checks the complete cutover table inventory.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = createAdminSupabase() as any;
const resources = [
  "web_scrape_item_revisions", "web_scrape_run_items", "web_scrape_items", "web_scrape_runs",
  "web_scrape_result_artifacts", "web_scrape_map_selections", "web_scrape_idempotency_keys",
  "web_scrape_jobs", "knowledge_chunks", "knowledge_indexed_documents",
  "knowledge_parse_drafts", "knowledge_publication_jobs", "knowledge_jobs", "knowledge_upload_batches",
  "knowledge_source_revisions", "lightrag_reindex_campaign_items", "lightrag_reindex_campaigns",
  "lightrag_document_mappings", "knowledge_sources",
];

function isMissingTableError(error: unknown): boolean {
  return typeof error === "object"
    && error !== null
    && (error as { code?: unknown }).code === "PGRST205";
}

async function main(): Promise<void> {
  await verifyGlobalKnowledgeCutover({
    async readState(): Promise<CutoverState> {
      const { data, error } = await db.from("knowledge_cutover_state").select("mode, checkpoint").eq("id", "global").single();
      if (error) throw error;
      return data;
    },
    async verifySchema() {
      const { data, error } = await db.from("knowledge_spaces").select("id").eq("id", "global").single();
      if (error || data?.id !== "global") throw new Error("GLOBAL_SPACE_NOT_SEEDED");
    },
    async verifyClean() {
      for (const table of resources) {
        const { count, error } = await db.from(table).select("id", { count: "exact", head: true });
        if (isMissingTableError(error)) continue;
        if (error) throw error;
        if ((count ?? 0) !== 0) throw new Error(`GLOBAL_CUTOVER_NOT_CLEAN:${table}`);
      }
      // Audit rows are intentionally immutable and the synthetic smoke itself
      // records one. The cutover runner verifies audit emptiness before smoke;
      // this post-activation verifier checks only mutable resource/storage
      // cleanliness so it remains valid after normal use begins.
    },
  });
  console.log("Global Knowledge cutover verification passed.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Global cutover verification failed");
  process.exitCode = 1;
});
