import type { FirecrawlDocument, FirecrawlDiscovery, FirecrawlJobPage } from "@/lib/firecrawl/contracts";
import type { AcquiredAsset } from "./assets";
import type { CandidateArtifact, ScrapeOperation } from "./types";

export type ClaimedScrapeRun = {
  id: string;
  institutionId: string;
  configId: string;
  targetAgentId: string;
  operation: ScrapeOperation;
  seedUrls: string[];
  inputUrls: string[] | null;
  allowedDomains: string[];
  includePaths: string[];
  excludePaths: string[];
  maxPages: number | null;
  maxDepth: number | null;
  maxItems: number | null;
  maxDocumentBytes: number;
  oldestContentDate: string | null;
  assetTypes: string[];
  noiseSelectors: string[];
  candidateRetentionDays: number;
  firecrawlJobId: string | null;
  cancelRequestedAt: string | null;
  attempt: number;
  maxAttempts: number;
};

export type FirecrawlAcquisitionFailure = {
  url: string;
  code: string;
  retryable: boolean;
};

export type FirecrawlAcquisition = {
  documents: AcquiredDocument[];
  failures: FirecrawlAcquisitionFailure[];
};

export type ScrapingWorkerDependencies = {
  checkFirecrawl(): Promise<{ status: "healthy" | "unhealthy"; latencyMs?: number }>;
  sleep(milliseconds: number): Promise<void>;
  processRun?: (
    run: ClaimedScrapeRun,
    signal: AbortSignal,
  ) => Promise<RunSummary>;
};

export class ScrapeDependencyError extends Error {
  readonly retryable = true;

  constructor(
    readonly code: "FIRECRAWL_UNAVAILABLE" | "FIRECRAWL_JOB_MISSING" | "PLAYWRIGHT_UNAVAILABLE",
    readonly dependency: "firecrawl" | "playwright",
    readonly clearFirecrawlJobId: boolean,
    readonly summary?: RunSummary,
  ) {
    super(code);
    this.name = "ScrapeDependencyError";
  }
}

export type WorkerPorts = {
  firecrawl: {
    scrape(input: { url: string; excludeTags: string[] }, signal: AbortSignal): Promise<FirecrawlDocument>;
    map(input: { url: string; limit: number }, signal: AbortSignal): Promise<FirecrawlDiscovery[]>;
    startBatch(input: { urls: string[] }, signal: AbortSignal): Promise<{ jobId: string }>;
    startCrawl(input: { url: string; limit: number; maxDiscoveryDepth: number; includePaths: string[]; excludePaths: string[] }, signal: AbortSignal): Promise<{ jobId: string }>;
    getJobPage(operation: "batch_scrape" | "crawl", jobId: string, cursor: string | null, signal: AbortSignal): Promise<FirecrawlJobPage>;
    cancel(jobId: string, signal: AbortSignal): Promise<void>;
  };
  assets: {
    fetch(input: { url: string; run: ClaimedScrapeRun; publicationDate: string | null }, signal: AbortSignal): Promise<AcquiredAsset>;
  };
  database: {
    setRunState(runId: string, state: string, fields?: Record<string, unknown>): Promise<void>;
    upsertDiscovery(input: { run: ClaimedScrapeRun; canonicalUrl: string; metadata: Record<string, unknown> }): Promise<{ itemId: string }>;
    findChecksum(itemId: string, normalizedChecksum: string): Promise<boolean>;
    recordSkipped(input: { runId: string; itemId: string; reason: "UNCHANGED" | "OUTSIDE_DATE_BOUND" }): Promise<void>;
    createRevision(input: { run: ClaimedScrapeRun; itemId: string; document: AcquiredDocument; prepared: PreparedCandidate }): Promise<{ revisionId: string; workspaceKey: string; documentKey: string; artifact: CandidateArtifact }>;
    markReady(input: { revisionId: string; pipelineHash: string; expiresAt: string }): Promise<void>;
    markItemFailed(input: { runId: string; itemId: string; code: string; retryable: boolean; phase: string }): Promise<void>;
    completeRun(runId: string, summary: RunSummary): Promise<void>;
  };
  storage: {
    prepare(input: { run: ClaimedScrapeRun; document: AcquiredDocument }): Promise<PreparedCandidate>;
    persist(input: { artifact: CandidateArtifact; prepared: PreparedCandidate }): Promise<void>;
    persistDerivative(input: { artifact: CandidateArtifact; bytes: Uint8Array }): Promise<void>;
  };
  candidate: {
    ingest(input: { run: ClaimedScrapeRun; revisionId: string; artifact: CandidateArtifact; bytes: Uint8Array; signal: AbortSignal }): Promise<{ workspaceKey: string; documentKey: string; pipelineHash: string; derivativeBytes: Uint8Array | null }>;
  };
};

export type RunSummary = {
  discovered: number;
  fetched: number;
  processed: number;
  unchanged: number;
  failed: number;
};

export type PreparedCandidate = {
  mediaType: string;
  rawBytes: Uint8Array;
  normalizedBytes: Uint8Array | null;
  candidateBytes: Uint8Array;
  rawChecksum: string;
  normalizedChecksum: string;
  byteSize: number;
  extension: string;
};

export type AcquiredDocument =
  | { kind: "page"; page: FirecrawlDocument }
  | AcquiredAsset;
