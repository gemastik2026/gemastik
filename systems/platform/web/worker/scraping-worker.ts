import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { createHostnameLimiter } from "@/lib/web-scraping/hostname-limiter";
import type { WebScrapeRepository } from "@/lib/web-scraping/repository";
import type { ClaimedScrapeRun, WorkerPorts, RunSummary } from "@/lib/web-scraping/worker-types";
import { processScrapeRun } from "@/lib/web-scraping/pipeline";
import { processBulkItem } from "@/lib/web-scraping/bulk-worker";
import { classifyKnowledgeFailure } from "@/lib/knowledge/retry";

const LEASE_SECONDS = 90;
const RENEW_INTERVAL_MS = 30_000;
const POLL_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

export class ScrapingWorker {
  readonly workerId: string;
  private stopping = false;
  private active: Promise<void> | undefined;
  private nextHeartbeatAt = 0;

  constructor(private repository: WebScrapeRepository) {
    this.workerId = `scraping-${process.pid}-${crypto.randomUUID()}`;
  }

  stop() { this.stopping = true; }
  async drain() { await this.active; }

  async run() {
    while (!this.stopping) {
      await this.recordHeartbeatIfDue();
      await this.processBulkIfPending();
      const claimed = await this.repository.claimRun(this.workerId, LEASE_SECONDS);
      if (!claimed) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        continue;
      }
      this.active = this.processWithLease(claimed);
      await this.active.finally(() => { this.active = undefined; });
    }
  }

  private async recordHeartbeatIfDue() {
    if (Date.now() < this.nextHeartbeatAt) return;
    this.nextHeartbeatAt = Date.now() + HEARTBEAT_INTERVAL_MS;
    try {
      await this.repository.recordHeartbeat(this.workerId);
    } catch (error) {
      console.warn("scraping-worker heartbeat failed", error);
    }
  }

  private async processBulkIfPending() {
    const bulk = await this.repository.claimBulkOperation(this.workerId, LEASE_SECONDS);
    if (!bulk) return;
    const items = await this.repository.getBulkItems(bulk.id);
    for (const item of items) {
      await processBulkItem({
        operationId: bulk.id,
        itemId: item.id,
        revisionId: item.revisionId,
        institutionId: item.institutionId,
        action: bulk.action as "keep" | "discard" | "reprocess" | "retry",
      }, {
        transitionRevision: (input) => this.repository.transitionRevision(input),
        updateBulkItemState: (input) => this.repository.updateBulkItemState(input),
        updateBulkProgress: (input) => this.repository.updateBulkProgress(input.operationId),
      }, new AbortController().signal);
    }
  }

  private async processWithLease(run: ClaimedScrapeRun) {
    const controller = new AbortController();
    let leaseLost = false;

    const renew = async () => {
      try {
        const ok = await this.repository.renewLease(run.id, this.workerId, LEASE_SECONDS);
        if (!ok) {
          leaseLost = true;
          controller.abort(new Error("Scrape run lease lost"));
        }
      } catch {
        leaseLost = true;
        controller.abort(new Error("Scrape run lease renewal failed"));
      }
    };

    const db = createAdminSupabase();
    const renewal = setInterval(() => { void renew(); }, RENEW_INTERVAL_MS);
    try {
      const ports = await this.buildPorts(run, db);
      await processScrapeRun(run, ports, controller.signal);
    } catch (error) {
      if (leaseLost) return;
      const failure = classifyKnowledgeFailure(error);
      try {
        const failed = await (db as unknown as { rpc: (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }> }).rpc("fail_web_scrape_run", {
          run_id: run.id,
          worker_id: this.workerId,
          failure: { code: failure.code, message: error instanceof Error ? error.message : String(error) },
        });
        if (failed.error) {
          await db.from("web_scrape_runs").update({
            state: "failed",
            failure_code: failure.code,
            failure_summary: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
            completed_at: new Date().toISOString(),
            lease_owner: null,
            lease_expires_at: null,
          }).eq("id", run.id).eq("lease_owner", this.workerId);
        }
      } catch {
        // best-effort failure reporting
      }
    } finally {
      clearInterval(renewal);
    }
  }

  private async buildPorts(run: ClaimedScrapeRun, db: ReturnType<typeof createAdminSupabase>): Promise<WorkerPorts> {
    return {
      firecrawl: {
        scrape: async (input, signal) => {
          const { FirecrawlClient } = await import("@/lib/firecrawl/client");
          const client = new FirecrawlClient({ baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl:3002" });
          return client.scrape(input, signal);
        },
        map: async (input, signal) => {
          const { FirecrawlClient } = await import("@/lib/firecrawl/client");
          const client = new FirecrawlClient({ baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl:3002" });
          return client.map(input, signal);
        },
        startBatch: async (input, signal) => {
          const { FirecrawlClient } = await import("@/lib/firecrawl/client");
          const client = new FirecrawlClient({ baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl:3002" });
          return client.startBatch(input, signal);
        },
        startCrawl: async (input, signal) => {
          const { FirecrawlClient } = await import("@/lib/firecrawl/client");
          const client = new FirecrawlClient({ baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl:3002" });
          return client.startCrawl(input, signal);
        },
        getJobPage: async (operation, jobId, cursor, signal) => {
          const { FirecrawlClient } = await import("@/lib/firecrawl/client");
          const client = new FirecrawlClient({ baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl:3002" });
          return client.getJobPage(operation, jobId, cursor, signal);
        },
        cancel: async (jobId, signal) => {
          const { FirecrawlClient } = await import("@/lib/firecrawl/client");
          const client = new FirecrawlClient({ baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://firecrawl:3002" });
          return client.cancel(jobId, signal);
        },
      },
      assets: {
        fetch: async (input, signal) => {
          const { fetchOriginalAsset } = await import("@/lib/web-scraping/assets");
          return fetchOriginalAsset({
            url: input.url,
            policy: {
              allowedDomains: input.run.allowedDomains,
              includePaths: input.run.includePaths,
              excludePaths: input.run.excludePaths,
            },
            maxBytes: input.run.maxDocumentBytes,
            enabledTypes: input.run.assetTypes,
            parentPublicationDate: input.publicationDate ? new Date(input.publicationDate) : undefined,
          });
        },
      },
      database: (await import("@/lib/web-scraping/worker-repository")).createWorkerDatabasePort(),
      storage: {
        prepare: async (input) => {
          const { normalizeAcquiredContent } = await import("@/lib/web-scraping/normalize");
          if (input.document.kind === "asset") {
            const asset = input.document;
            return {
              mediaType: asset.mediaType,
              rawBytes: asset.bytes,
              normalizedBytes: null,
              candidateBytes: asset.bytes,
              rawChecksum: asset.rawChecksum,
              normalizedChecksum: asset.rawChecksum,
              byteSize: asset.bytes.byteLength,
              extension: asset.mediaType.split("/").pop() ?? "bin",
            };
          }
          const page = input.document.page;
          const normalized = normalizeAcquiredContent({
            html: page.html,
            markdown: page.markdown,
            selectors: input.run.noiseSelectors,
          });
          const candidateBytes = new TextEncoder().encode(normalized.markdown);
          return {
            mediaType: "text/markdown",
            rawBytes: normalized.rawBytes,
            normalizedBytes: candidateBytes,
            candidateBytes,
            rawChecksum: normalized.rawChecksum,
            normalizedChecksum: normalized.normalizedChecksum,
            byteSize: candidateBytes.byteLength,
            extension: "md",
          };
        },
        persist: async (input) => {
          const db = createAdminSupabase();
          const bucket = "web-scrape-files";
          await db.storage.from(bucket).upload(
            input.artifact.originalStorageKey,
            input.prepared.rawBytes,
            { contentType: input.prepared.mediaType, upsert: true },
          );
          if (input.prepared.normalizedBytes && input.artifact.normalizedStorageKey) {
            await db.storage.from(bucket).upload(
              input.artifact.normalizedStorageKey,
              input.prepared.normalizedBytes,
              { contentType: "text/markdown", upsert: true },
            );
          }
        },
        persistDerivative: async (input) => {
          const db = createAdminSupabase();
          if (input.artifact.derivativeStorageKey) {
            await db.storage.from("web-scrape-files").upload(
              input.artifact.derivativeStorageKey,
              input.bytes,
              { contentType: "application/octet-stream", upsert: true },
            );
          }
        },
      },
      candidate: {
        ingest: async (input) => {
          const { ingestCandidate } = await import("@/lib/web-scraping/candidate");
          const { LightRagClient } = await import("@/lib/lightrag/client");
          const { serverEnv } = await import("@/lib/env");
          const env = serverEnv();
          const client = new LightRagClient({
            baseUrl: env.LIGHTRAG_ADAPTER_URL,
            token: env.LIGHTRAG_SERVICE_TOKEN,
            signingSecret: env.LIGHTRAG_SIGNING_SECRET,
            timeoutMs: 120_000,
          });
          const result = await ingestCandidate({
            workspaceSecret: env.LIGHTRAG_WORKSPACE_SECRET,
            institutionId: input.run.institutionId,
            runId: input.run.id,
            revisionId: input.revisionId,
            mediaType: input.artifact.mediaType as Parameters<typeof ingestCandidate>[0]["mediaType"],
            bytes: input.bytes,
            client,
            signal: input.signal,
          });
          return {
            workspaceKey: result.workspaceKey,
            documentKey: result.documentKey,
            pipelineHash: result.pipelineHash,
            derivativeBytes: null,
          };
        },
      },
    };
  }
}

if (process.argv[1]?.includes("scraping-worker")) {
  const { createWebScrapeRepository } = require("@/lib/web-scraping/repository");
  const repo = createWebScrapeRepository(createAdminSupabase());
  const worker = new ScrapingWorker(repo);
  const shutdown = () => { worker.stop(); void worker.drain().finally(() => process.exit(0)); };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  void worker.run().catch((error: unknown) => {
    console.error("scraping-worker terminated", error);
    process.exitCode = 1;
  });
}
