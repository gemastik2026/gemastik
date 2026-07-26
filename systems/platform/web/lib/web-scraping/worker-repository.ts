import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env";
import { deriveCandidateDocumentKey, deriveCandidateWorkspaceKey } from "@/lib/lightrag/keys";
import type { Json } from "@/lib/supabase/database.types";
import type { ClaimedScrapeRun, RunSummary, AcquiredDocument, PreparedCandidate } from "./worker-types";
import type { CandidateArtifact } from "./types";

export function createWorkerDatabasePort() {
  const db = createAdminSupabase();

  return {
    async setRunState(runId: string, state: string, fields?: Record<string, unknown>): Promise<void> {
      const { error } = await db.from("web_scrape_runs").update({
        state: state as "queued",
        ...(fields ?? {}),
      }).eq("id", runId);
      if (error) throw error;
    },

    async upsertDiscovery(input: { run: ClaimedScrapeRun; canonicalUrl: string; metadata: Record<string, unknown> }): Promise<{ itemId: string }> {
      const { data, error } = await db.from("web_scrape_items").upsert({
        institution_id: input.run.institutionId,
        config_id: input.run.configId,
        canonical_url: input.canonicalUrl,
        last_seen_at: new Date().toISOString(),
      }, { onConflict: "config_id,canonical_url" }).select("id").single();
      if (error || !data) throw error ?? new Error("Discovery was not persisted.");
      return { itemId: data.id };
    },

    async findChecksum(itemId: string, normalizedChecksum: string): Promise<boolean> {
      const { data, error } = await db.from("web_scrape_item_revisions")
        .select("id").eq("item_id", itemId).eq("normalized_checksum", normalizedChecksum).maybeSingle();
      if (error) throw error;
      return Boolean(data);
    },

    async recordSkipped(input: { runId: string; itemId: string; reason: "UNCHANGED" | "OUTSIDE_DATE_BOUND" }): Promise<void> {
      const { data: run, error: runError } = await db.from("web_scrape_runs")
        .select("institution_id").eq("id", input.runId).single();
      if (runError) throw runError;
      const { error } = await db.from("web_scrape_run_items").insert({
        institution_id: run.institution_id,
        run_id: input.runId,
        item_id: input.itemId,
        outcome: "skipped",
        failure_code: input.reason,
      });
      if (error) throw error;
    },

    async createRevision(input: { run: ClaimedScrapeRun; itemId: string; document: AcquiredDocument; prepared: PreparedCandidate }): Promise<{ revisionId: string; workspaceKey: string; documentKey: string; artifact: CandidateArtifact }> {
      const mediaType = input.prepared.mediaType;
      const revisionId = randomUUID();
      const env = serverEnv();
      const workspaceKey = deriveCandidateWorkspaceKey({
        secret: env.LIGHTRAG_WORKSPACE_SECRET,
        institutionId: input.run.institutionId,
        runId: input.run.id,
      });
      const documentKey = deriveCandidateDocumentKey({
        secret: env.LIGHTRAG_WORKSPACE_SECRET,
        institutionId: input.run.institutionId,
        runId: input.run.id,
        revisionId,
      });
      const originalStorageKey = `web-scrape/${input.run.institutionId}/${input.run.id}/${revisionId}/original.${input.prepared.extension}`;
      const normalizedStorageKey = input.prepared.normalizedBytes
        ? `web-scrape/${input.run.institutionId}/${input.run.id}/${revisionId}/normalized.md` : null;
      const canonicalUrl = input.document.kind === "page" ? input.document.page.finalUrl : input.document.sourceUrl;
      const metadata = input.document.kind === "page" ? input.document.page.metadata : {};
      const { error } = await db.from("web_scrape_item_revisions").insert({
        id: revisionId,
        institution_id: input.run.institutionId,
        item_id: input.itemId,
        run_id: input.run.id,
        canonical_url: canonicalUrl,
        final_url: canonicalUrl,
        media_type: mediaType,
        byte_size: input.prepared.byteSize,
        raw_checksum: input.prepared.rawChecksum,
        normalized_checksum: input.prepared.normalizedChecksum,
        original_storage_key: originalStorageKey,
        normalized_storage_key: normalizedStorageKey,
        candidate_workspace_key: workspaceKey,
        candidate_document_key: documentKey,
        firecrawl_metadata: metadata as Json,
        state: "processing",
      });
      if (error) throw error;
      const { error: runItemError } = await db.from("web_scrape_run_items").insert({
        institution_id: input.run.institutionId,
        run_id: input.run.id,
        item_id: input.itemId,
        revision_id: revisionId,
        outcome: "processed",
      });
      if (runItemError) throw runItemError;
      return {
        revisionId,
        workspaceKey,
        documentKey,
        artifact: {
          originalStorageKey,
          normalizedStorageKey,
          derivativeStorageKey: null,
          mediaType,
          rawChecksum: input.prepared.rawChecksum,
          normalizedChecksum: input.prepared.normalizedChecksum,
          byteSize: input.prepared.byteSize,
        },
      };
    },

    async markReady(input: { revisionId: string; pipelineHash: string; expiresAt: string }): Promise<void> {
      const { error } = await db.from("web_scrape_item_revisions").update({
        state: "ready_for_review",
        pipeline_hash: input.pipelineHash,
        expires_at: input.expiresAt,
      }).eq("id", input.revisionId);
      if (error) throw error;
    },

    async markItemFailed(input: { runId: string; itemId: string; code: string; retryable: boolean; phase: string }): Promise<void> {
      const { data: run, error: runError } = await db.from("web_scrape_runs")
        .select("institution_id").eq("id", input.runId).single();
      if (runError) throw runError;
      const { error } = await db.from("web_scrape_run_items").insert({
        institution_id: run.institution_id,
        run_id: input.runId,
        item_id: input.itemId,
        outcome: "failed",
        failure_code: `${input.phase}:${input.code}`,
      });
      if (error) throw error;
    },

    async completeRun(runId: string, summary: RunSummary): Promise<void> {
      const terminalState = summary.failed > 0 ? "completed_with_errors" : "completed";
      const { error } = await db.from("web_scrape_runs").update({
        state: terminalState,
        counts: {
          discovered: summary.discovered,
          fetched: summary.fetched,
          processed: summary.processed,
          unchanged: summary.unchanged,
          failed: summary.failed,
          kept: 0,
          discarded: 0,
        },
        completed_at: new Date().toISOString(),
        lease_owner: null,
        lease_expires_at: null,
      }).eq("id", runId);
      if (error) throw error;
    },
  };
}
