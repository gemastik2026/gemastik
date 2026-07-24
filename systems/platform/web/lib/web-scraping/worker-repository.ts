import "server-only";
import { createAdminSupabase } from "@/lib/supabase/admin";
import type { ClaimedScrapeRun, RunSummary, AcquiredDocument, PreparedCandidate } from "./worker-types";
import type { CandidateArtifact } from "./types";
import type { ScrapeOperation } from "./types";

function mapRowToRun(row: Record<string, unknown>): ClaimedScrapeRun {
  return {
    id: row.id as string,
    institutionId: row.institution_id as string,
    configId: row.config_id as string,
    targetAgentId: row.target_agent_id as string,
    operation: row.operation as ScrapeOperation,
    seedUrls: row.seed_urls as string[],
    inputUrls: (row.input_urls as string[]) ?? null,
    allowedDomains: row.allowed_domains as string[],
    includePaths: row.include_paths as string[],
    excludePaths: row.exclude_paths as string[],
    maxPages: (row.max_pages as number) ?? null,
    maxDepth: (row.max_depth as number) ?? null,
    maxItems: (row.max_items as number) ?? null,
    maxDocumentBytes: row.max_document_bytes as number,
    oldestContentDate: (row.oldest_content_date as string) ?? null,
    assetTypes: row.asset_types as string[],
    noiseSelectors: row.noise_selectors as string[],
    candidateRetentionDays: row.candidate_retention_days as number,
    firecrawlJobId: (row.firecrawl_job_id as string) ?? null,
    cancelRequestedAt: (row.cancel_requested_at as string) ?? null,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = ReturnType<typeof createAdminSupabase>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rpc(db: Db, name: string, args: Record<string, unknown>) {
  return (db.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(name, args);
}

export function createWorkerDatabasePort() {
  const db = createAdminSupabase();

  return {
    async setRunState(runId: string, state: string, fields?: Record<string, unknown>): Promise<void> {
      const { error } = await rpc(db, "set_web_scrape_run_state", {
        run_id: runId,
        run_state: state,
        extra_fields: fields ?? null,
      });
      if (error) throw error;
    },

    async upsertDiscovery(input: { run: ClaimedScrapeRun; canonicalUrl: string; metadata: Record<string, unknown> }): Promise<{ itemId: string }> {
      const { data, error } = await rpc(db, "upsert_web_scrape_discovery", {
        run_id: input.run.id,
        canonical_url: input.canonicalUrl,
        metadata: input.metadata,
      });
      if (error || !data) throw error;
      return { itemId: (data as { item_id: string }).item_id };
    },

    async findChecksum(itemId: string, normalizedChecksum: string): Promise<boolean> {
      const { data, error } = await rpc(db, "find_web_scrape_checksum", {
        item_id: itemId,
        normalized_checksum: normalizedChecksum,
      });
      if (error) throw error;
      return (data as boolean) ?? false;
    },

    async recordSkipped(input: { runId: string; itemId: string; reason: "UNCHANGED" | "OUTSIDE_DATE_BOUND" }): Promise<void> {
      const { error } = await rpc(db, "record_web_scrape_skipped", {
        run_id: input.runId,
        item_id: input.itemId,
        skip_reason: input.reason,
      });
      if (error) throw error;
    },

    async createRevision(input: { run: ClaimedScrapeRun; itemId: string; document: AcquiredDocument; prepared: PreparedCandidate }): Promise<{ revisionId: string; workspaceKey: string; documentKey: string; artifact: CandidateArtifact }> {
      const mediaType = input.prepared.mediaType;
      const { data, error } = await rpc(db, "create_web_scrape_revision", {
        run_id: input.run.id,
        item_id: input.itemId,
        media_type: mediaType,
        raw_checksum: input.prepared.rawChecksum,
        normalized_checksum: input.prepared.normalizedChecksum,
        byte_size: input.prepared.byteSize,
        extension: input.prepared.extension,
      });
      if (error || !data) throw error;
      const result = data as {
        revision_id: string;
        workspace_key: string;
        document_key: string;
        original_storage_key: string;
        normalized_storage_key: string | null;
        derivative_storage_key: string | null;
      };
      return {
        revisionId: result.revision_id,
        workspaceKey: result.workspace_key,
        documentKey: result.document_key,
        artifact: {
          originalStorageKey: result.original_storage_key,
          normalizedStorageKey: result.normalized_storage_key,
          derivativeStorageKey: result.derivative_storage_key,
          mediaType,
          rawChecksum: input.prepared.rawChecksum,
          normalizedChecksum: input.prepared.normalizedChecksum,
          byteSize: input.prepared.byteSize,
        },
      };
    },

    async markReady(input: { revisionId: string; pipelineHash: string; expiresAt: string }): Promise<void> {
      const { error } = await rpc(db, "mark_web_scrape_ready", {
        revision_id: input.revisionId,
        pipeline_hash: input.pipelineHash,
        expires_at: input.expiresAt,
      });
      if (error) throw error;
    },

    async markItemFailed(input: { runId: string; itemId: string; code: string; retryable: boolean; phase: string }): Promise<void> {
      const { error } = await rpc(db, "mark_web_scrape_item_failed", {
        run_id: input.runId,
        item_id: input.itemId,
        failure_code: input.code,
        retryable: input.retryable,
        failure_phase: input.phase,
      });
      if (error) throw error;
    },

    async completeRun(runId: string, summary: RunSummary): Promise<void> {
      const terminalState = summary.failed > 0 ? "completed_with_errors" : "completed";
      const { error } = await rpc(db, "complete_web_scrape_run", {
        run_id: runId,
        terminal_state: terminalState,
        discovered: summary.discovered,
        fetched: summary.fetched,
        processed: summary.processed,
        unchanged: summary.unchanged,
        failed: summary.failed,
      });
      if (error) throw error;
    },
  };
}
