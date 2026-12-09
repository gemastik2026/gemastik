import { createWebScrapeRepository, type WebScrapeRepository } from "@/lib/web-scraping/repository";
import type {
  ClaimedScrapeAttempt,
  ClaimedScrapeRun,
  ScrapeAcquisitionPorts,
  ScrapingWorkerDependencies,
} from "@/lib/web-scraping/worker-types";
import {
  claimNextAttempt,
  createAttemptDatabase,
  renewAttemptLease,
} from "@/lib/web-scraping/worker-repository";
import {
  claimNextIndexResult,
  claimNextOptionsPurge,
  createIndexWorkerRepository,
  processIndexResultWork,
  purgeJobOptions,
} from "@/lib/web-scraping/worker-repository";
import type {
  ClaimedIndexResult,
  ClaimedOptionsPurge,
  IndexResultPorts,
  IndexScrapingDependencies,
} from "@/lib/web-scraping/worker-repository";
import { processClaimedAttempt } from "@/lib/web-scraping/pipeline";
import { stableFailureCode } from "@/lib/audit/sanitize";
import {
  safeWebScrapeEvent,
  scrapeMetricLines,
  type ScrapeAuditActionName,
  type ScrapeTelemetryEvent,
} from "@/lib/web-scraping/telemetry";
import type { CrawlOptions } from "@/lib/web-scraping/job-schema";
import type {
  AssetDocumentDependencies,
  acquireAssetDocument,
} from "@/lib/web-scraping/asset-document";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import { deriveScrapeIndexDocumentKey, deriveScrapeIndexWorkspaceKey } from "@/lib/lightrag/keys";

const LEASE_SECONDS = 90;
const POLL_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEALTH_POLL_MS = 5_000;
const INDEX_TRANSIENT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000] as const;

function indexFailureDetail(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const value = error as { detail?: unknown; message?: unknown };
  const detail =
    typeof value.detail === "string" && value.detail.length > 0
      ? value.detail
      : typeof value.message === "string"
        ? value.message
        : "";
  return detail.replace(/[\r\n]+/g, " ").slice(0, 240);
}

type WorkerDependencies = ScrapingWorkerDependencies & IndexScrapingDependencies;

/** Exact hosts or strict DNS descendants of the canonical source hostname.
 * Sibling/external-domain authority is never inferred. */
export function allowedHostsForSource(
  sourceHostname: string,
  subdomains: readonly string[],
): string[] {
  const root = sourceHostname.toLowerCase();
  const allowed = [root];
  for (const entry of subdomains) {
    const candidate = entry.toLowerCase();
    if (candidate === root) continue;
    if (candidate.endsWith(`.${root}`)) allowed.push(candidate);
  }
  return allowed;
}

function logMetricLines(action: ScrapeAuditActionName, event: ScrapeTelemetryEvent): void {
  for (const line of scrapeMetricLines(action, event)) console.info(line);
}

function logStableFailure(phase: string, error: unknown): void {
  const code = stableFailureCode((error as { code?: string }).code) ?? `WEB_SCRAPE_${phase}_FAILED`;
  console.error(`scraping-worker ${phase.toLowerCase()} telemetry failure ${code}`);
}

/** Host allowlist for a claimed attempt: the canonical source hostname plus
 * only the explicitly allowed subdomains that are strict DNS descendants of
 * it. Sibling and external authorities are never inferred. */
function policyHostsFor(attempt: ClaimedScrapeAttempt): string[] | null {
  if ("legacyBatch" in attempt.requestOptions) return null;
  let sourceHostname = "";
  try {
    sourceHostname = new URL(attempt.sourceUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (attempt.operation === "scrape") {
    return allowedHostsForSource(sourceHostname, []);
  }
  if (attempt.operation === "crawl") {
    const options = attempt.requestOptions as CrawlOptions;
    return allowedHostsForSource(sourceHostname, options.allowedSubdomains);
  }
  return allowedHostsForSource(sourceHostname, []);
}

export function createDirectDocumentAcquisitionPort(input: {
  attempt: ClaimedScrapeAttempt;
  workspaceKey: string;
  parseClient: NonNullable<AssetDocumentDependencies["parseClient"]>;
  parseAssetDocument?: typeof acquireAssetDocument;
}): NonNullable<ScrapeAcquisitionPorts["acquireDocument"]> {
  const parseAssetDocument =
    input.parseAssetDocument ??
    (async (...args: Parameters<typeof acquireAssetDocument>) =>
      (await import("@/lib/web-scraping/asset-document")).acquireAssetDocument(...args));
  return ({ attempt, url, signal }) =>
    parseAssetDocument(
      {
        url,
        allowedHosts: policyHostsFor(input.attempt) ?? [],
        workspaceKey: input.workspaceKey,
        idempotencyScope: attempt.attemptId,
        signal,
      },
      { parseClient: input.parseClient },
    );
}

function attemptOperation(attempt: ClaimedScrapeAttempt): "scrape" | "crawl" | "map" {
  if ("legacyBatch" in attempt.requestOptions) return "scrape";
  return attempt.operation;
}

function emitJobTransitionMetric(
  attempt: ClaimedScrapeAttempt,
  startedAt: number,
  nextState: string,
): void {
  const durationMs = Date.now() - startedAt;
  const toState =
    nextState === "failed"
      ? "failed"
      : nextState === "cancelled"
        ? "cancelled"
        : nextState === "purging"
          ? "purging"
          : "needs_review";
  try {
    const event = safeWebScrapeEvent({
      portal: "platform",
      contextInstitutionId: null,
      resourceId: attempt.jobId,
      operation: attemptOperation(attempt),
      fromState: "scraping",
      toState,
      outcome: toState === "failed" ? "failure" : "success",
      durationMs,
    });
    logMetricLines("web_scrape.job_transitioned", event);
  } catch (error) {
    logStableFailure("transition", error);
  }
}

export class ScrapingWorker {
  readonly workerId: string;
  private stopping = false;
  private active: Promise<void> | undefined;
  private nextHeartbeatAt = 0;
  private dependencies: WorkerDependencies;

  constructor(
    private repository: WebScrapeRepository,
    dependencies?: Partial<WorkerDependencies>,
  ) {
    this.workerId = `scraping-${String(process.pid)}-${crypto.randomUUID()}`;
    this.dependencies = {
      checkFirecrawl:
        dependencies?.checkFirecrawl ??
        (async () => {
          const { checkFirecrawlHealth } = await import("@/lib/firecrawl/health");
          return checkFirecrawlHealth();
        }),
      sleep:
        dependencies?.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))),
      claimAttempt: dependencies?.claimAttempt,
      processAttempt: dependencies?.processAttempt,
      processRun: dependencies?.processRun,
      claimIndexResult: dependencies?.claimIndexResult,
      claimOptionsPurge: dependencies?.claimOptionsPurge,
      buildIndexPorts: dependencies?.buildIndexPorts,
      processIndexResult: dependencies?.processIndexResult,
      processPurge: dependencies?.processPurge,
    };
  }

  stop() {
    this.stopping = true;
  }
  async drain() {
    await this.active;
  }

  async run() {
    while (!this.stopping) {
      await this.recordHeartbeatIfDue();
      let indexResult: ClaimedIndexResult | null = null;
      try {
        indexResult = await this.claimIndexWork();
      } catch (error) {
        console.warn("scraping-worker index claim failed", error);
      }
      if (indexResult) {
        try {
          await this.processIndexResult(indexResult, new AbortController().signal);
        } catch (error) {
          console.error("scraping-worker index processing failed", error);
        }
        continue;
      }
      let purge: ClaimedOptionsPurge | null = null;
      try {
        purge = await this.claimPurgeWork();
      } catch (error) {
        console.warn("scraping-worker purge claim failed", error);
      }
      if (purge) {
        try {
          await this.processPurgeWork(purge);
        } catch (error) {
          console.error("scraping-worker purge failed", error);
        }
        continue;
      }
      const firecrawl = await this.dependencies.checkFirecrawl();
      if (firecrawl.status !== "healthy") {
        await this.dependencies.sleep(HEALTH_POLL_MS);
        continue;
      }
      const claimAttempt = this.dependencies.claimAttempt ?? claimNextAttempt;
      const attempt = await claimAttempt({ workerId: this.workerId, leaseSeconds: LEASE_SECONDS });
      if (!attempt) {
        await this.dependencies.sleep(POLL_MS);
        continue;
      }
      this.active = this.processWithLease(attempt);
      await this.active.finally(() => {
        this.active = undefined;
      });
    }
  }

  private claimIndexWork(): Promise<ClaimedIndexResult | null> {
    const claim = this.dependencies.claimIndexResult ?? claimNextIndexResult;
    return claim(this.workerId);
  }

  private claimPurgeWork(): Promise<ClaimedOptionsPurge | null> {
    const claim = this.dependencies.claimOptionsPurge ?? claimNextOptionsPurge;
    return claim(this.workerId);
  }

  private async processPurgeWork(purge: ClaimedOptionsPurge): Promise<void> {
    if (this.dependencies.processPurge) {
      await this.dependencies.processPurge(purge);
      return;
    }
    await purgeJobOptions(purge.jobId, purge.leaseOwner);
    try {
      const job = await createIndexWorkerRepository().getSafeJob(purge.jobId);
      const operation =
        job?.operation === "crawl" || job?.operation === "map" ? job.operation : "scrape";
      logMetricLines(
        "web_scrape.options_purged",
        safeWebScrapeEvent({
          portal: "platform",
          contextInstitutionId: null,
          resourceId: purge.jobId,
          operation,
          outcome: "success",
          count: 1,
        }),
      );
    } catch (error) {
      logStableFailure("purge", error);
    }
  }

  async processIndexResult(claimed: ClaimedIndexResult, signal: AbortSignal): Promise<void> {
    if (this.dependencies.processIndexResult) {
      await this.dependencies.processIndexResult(claimed, signal);
      return;
    }
    const ports = await this.buildIndexPorts(claimed);
    for (let retry = 0; ; retry += 1) {
      try {
        await processIndexResultWork(
          claimed,
          ports,
          signal,
          `${claimed.leaseOwner}:${String(retry)}`,
        );
        return;
      } catch (error) {
        const err = error as { code?: string; retryable?: boolean };
        const transient =
          err.retryable === true &&
          [
            "OVERLOADED",
            "DEPENDENCY_UNAVAILABLE",
            "ADAPTER_REQUEST_FAILED",
            "PROCESSING_TIMEOUT",
          ].includes(err.code ?? "");
        const delay = transient ? INDEX_TRANSIENT_RETRY_DELAYS_MS[retry] : undefined;
        if (delay !== undefined) {
          await this.dependencies.sleep(delay);
          continue;
        }
        await ports.repository.markIndexResultFailed({
          resultId: claimed.resultId,
          workerId: claimed.leaseOwner,
          spaceId: claimed.spaceId,
          code:
            typeof err.code === "string" && err.code.length > 0
              ? err.code.slice(0, 100)
              : "WEB_SCRAPE_INDEX_FAILED",
          retryable: err.retryable ?? true,
        });
        const failureCode = stableFailureCode(err.code) ?? "WEB_SCRAPE_INDEX_FAILED";
        const detail = indexFailureDetail(error);
        console.info(`web-scrape index failed ${failureCode}${detail ? `: ${detail}` : ""}`);
        return;
      }
    }
  }

  private async buildIndexPorts(claimed: ClaimedIndexResult): Promise<IndexResultPorts> {
    if (this.dependencies.buildIndexPorts) {
      return this.dependencies.buildIndexPorts(claimed);
    }
    const env = serverEnv();
    const repository = createIndexWorkerRepository();
    const client = new LightRagClient({
      baseUrl: env.LIGHTRAG_ADAPTER_URL,
      token: env.LIGHTRAG_SERVICE_TOKEN,
      signingSecret: env.LIGHTRAG_SIGNING_SECRET,
      timeoutMs: 120_000,
    });
    return {
      repository,
      client,
      deriveKeys: (input) => ({
        workspaceKey: deriveScrapeIndexWorkspaceKey({
          secret: env.LIGHTRAG_WORKSPACE_SECRET,
          spaceKey: claimed.spaceId,
          jobId: input.jobId,
        }),
        documentKey: deriveScrapeIndexDocumentKey({
          secret: env.LIGHTRAG_WORKSPACE_SECRET,
          spaceKey: claimed.spaceId,
          jobId: input.jobId,
          resultId: input.resultId,
        }),
      }),
      downloadMarkdown: (input) => repository.downloadMarkdown(input),
      findExistingIndexedRevision: (input) => repository.findExistingIndexedRevision(input),
    };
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

  private async processWithLease(attempt: ClaimedScrapeAttempt) {
    const controller = new AbortController();
    try {
      if (this.dependencies.processAttempt) {
        await this.dependencies.processAttempt(
          attempt,
          {} as unknown as ScrapeAcquisitionPorts,
          controller.signal,
        );
      } else {
        const ports = await this.buildAcquisitionPorts(attempt);
        await processClaimedAttempt(attempt, ports, controller.signal);
      }
    } catch (error) {
      console.error(`scrape attempt ${attempt.attemptId} failed`, error);
    } finally {
      controller.abort();
    }
  }

  private async buildAcquisitionPorts(
    attempt: ClaimedScrapeAttempt,
  ): Promise<ScrapeAcquisitionPorts> {
    const { FirecrawlClient } = await import("@/lib/firecrawl/client");
    const firecrawlClient = new FirecrawlClient({
      baseUrl: process.env.FIRECRAWL_BASE_URL ?? "http://127.0.0.1:13002",
    });
    const db = createAttemptDatabase();
    const workerId = this.workerId;
    const startedAt = Date.now();
    const { persistAcquiredDocument } = await import("@/lib/web-scraping/pipeline");
    const { normalizeAcquiredContent } = await import("@/lib/web-scraping/normalize");
    const { fetchPublicDocumentBytes } = await import("@/lib/web-scraping/assets");
    const { LightRagParseClient } = await import("@/lib/knowledge/parse-client");
    const { acquireAssetDocument } = await import("@/lib/web-scraping/asset-document");
    const { validatePublicJobUrl } = await import("@/lib/web-scraping/job-policy");
    const env = serverEnv();
    const parseClient = new LightRagParseClient({
      baseUrl: env.LIGHTRAG_ADAPTER_URL,
      token: env.LIGHTRAG_SERVICE_TOKEN,
      signingSecret: env.LIGHTRAG_SIGNING_SECRET,
      timeoutMs: 300_000,
    });
    const parseWorkspaceKey = deriveWorkspaceKey({
      secret: env.LIGHTRAG_WORKSPACE_SECRET,
      agentId: GLOBAL_AGENT_ID,
    });

    const validatePublicUrlPort = (url: string, hosts: readonly string[]) => {
      const derived = hosts.length > 0 ? [...hosts] : policyHostsFor(attempt);
      return validatePublicJobUrl(url, { allowedHosts: derived ?? [] });
    };

    const firecrawl = {
      scrape: (input: Parameters<typeof firecrawlClient.scrape>[0], signal: AbortSignal) =>
        firecrawlClient.scrape(input, signal),
      startCrawl: async (
        input: Parameters<typeof firecrawlClient.startCrawl>[0],
        signal: AbortSignal,
      ) => {
        const result = await firecrawlClient.startCrawl(input, signal);
        await db.setAttemptFirecrawlJobId(attempt.attemptId, result.jobId);
        return result;
      },
      startBatch: async (input: { urls: string[] }, signal: AbortSignal) => {
        const result = await firecrawlClient.startBatch(input, signal);
        await db.setAttemptFirecrawlJobId(attempt.attemptId, result.jobId);
        return result;
      },
      getJobPage: (
        operation: "crawl" | "legacy_batch",
        jobId: string,
        cursor: string | null,
        signal: AbortSignal,
      ) => firecrawlClient.getJobPage(operation, jobId, cursor, signal),
      map: (input: Parameters<typeof firecrawlClient.map>[0], signal: AbortSignal) =>
        firecrawlClient.map(input, signal),
      cancel: (operation: "crawl" | "legacy_batch", jobId: string, signal: AbortSignal) =>
        firecrawlClient.cancel(operation, jobId, signal),
    };

    return {
      firecrawl,
      persistAcquiredDocument: async (input) => {
        await persistAcquiredDocument(input, {
          validatePublicUrl: (url, hosts) => validatePublicUrlPort(url, hosts),
          normalize: (value) => normalizeAcquiredContent(value),
          downloadScreenshot: (url, _signal) =>
            fetchPublicDocumentBytes({ url }, {}).then((bytes) => bytes),
          upsertPage: (page) =>
            db.upsertJobPage({
              ref: {
                jobId: attempt.jobId,
                spaceId: attempt.spaceId,
                sourceUrl: attempt.sourceUrl,
              },
              canonicalUrl: page.canonicalUrl,
            }),
          createResult: (result) => db.createContentResult(result),
          storeArtifact: (artifact) => db.storeArtifact(artifact),
          transitionToNeedsReview: (resultId, leaseOwner) =>
            db.transitionResultToNeedsReview(resultId, leaseOwner),
        });
      },
      acquireDocument: createDirectDocumentAcquisitionPort({
        attempt,
        workspaceKey: parseWorkspaceKey,
        parseClient,
        parseAssetDocument: acquireAssetDocument,
      }),
      persistDiscovery: (input) => db.persistDiscovery(input.attempt, input.discovery),
      persistSafeFailure: (input) => db.persistSafeFailure(input),
      finishAcquisition: async (jobId, input) => {
        await db.finishAcquisition(jobId, input);
        emitJobTransitionMetric(attempt, startedAt, input.nextState);
      },
      renewLease: async (attemptId: string) =>
        renewAttemptLease({
          attemptId,
          workerId,
          leaseSeconds: LEASE_SECONDS,
        }),
      validatePublicUrl: (url, hosts) => validatePublicUrlPort(url, hosts),
      now: () => new Date(),
    };
  }
}

if (process.argv[1]?.includes("scraping-worker")) {
  const repo = createWebScrapeRepository();
  const worker = new ScrapingWorker(repo);
  const shutdown = () => {
    worker.stop();
    void worker.drain().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  void worker.run().catch((error: unknown) => {
    console.error("scraping-worker terminated", error);
    process.exitCode = 1;
  });
}

export type { ClaimedScrapeRun };
