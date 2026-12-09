import type {
  FirecrawlCrawlInput,
  FirecrawlDiscovery,
  FirecrawlDocument,
  FirecrawlJobPage,
  FirecrawlMapInput,
  FirecrawlScrapeInput,
} from "@/lib/firecrawl/contracts";
import type { FirecrawlClient } from "@/lib/firecrawl/client";
import type { AcquiredAsset } from "./assets";
import type { CandidateArtifact, ScrapeOperation } from "./job-types";
import type { ScrapeJobRequestOptions, ScrapeOptions } from "./job-schema";

/** Owner identity carried by every claimed scrape resource. There is no
 * global prefix or fallback; the owner prefix is derived from the Space. */
export type ClaimedOwner = {
  spaceId: string;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  ownerPrefix: string;
};

export type ClaimedScrapeRun = ClaimedOwner & {
  id: string;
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

export type ClaimedScrapeAttempt = ClaimedOwner & {
  jobId: string;
  attemptId: string;
  attempt: number;
  operation: "scrape" | "crawl" | "map";
  sourceUrl: string;
  requestOptions: ScrapeJobRequestOptions | LegacyBatchJobOptions;
  firecrawlJobId: string | null;
  cancelRequestedAt: string | null;
  leaseOwner: string;
  maxAutomaticRetries: number;
};

export type LegacyBatchJobOptions = {
  legacyBatch: true;
  urls: string[];
  scrape: ScrapeOptions;
};

export type ScrapeAttemptNextState = "needs_review" | "failed" | "purging" | "cancelled";

export type ScrapeAcquisitionPorts = {
  firecrawl: Pick<FirecrawlClient, "scrape" | "startCrawl" | "getJobPage" | "map" | "cancel">;
  persistAcquiredDocument(input: {
    attempt: ClaimedScrapeAttempt;
    document: FirecrawlDocument;
    signal: AbortSignal;
  }): Promise<void>;
  acquireDocument?(input: {
    attempt: ClaimedScrapeAttempt;
    url: string;
    signal: AbortSignal;
  }): Promise<FirecrawlDocument>;
  persistDiscovery(input: {
    attempt: ClaimedScrapeAttempt;
    discovery: FirecrawlDiscovery;
  }): Promise<void>;
  persistSafeFailure(input: {
    attemptId: string;
    canonicalUrl: string;
    code: string;
    retryable: boolean;
  }): Promise<void>;
  finishAcquisition(jobId: string, input: { nextState: ScrapeAttemptNextState }): Promise<void>;
  renewLease(
    attemptId: string,
    signal: AbortSignal,
  ): Promise<{
    cancelRequestedAt: string | null;
  }>;
  validatePublicUrl(url: string, allowedHosts: readonly string[]): Promise<URL>;
  now(): Date;
};

const SAFE_FAILURE_SUMMARIES: Record<string, string> = {
  FIRECRAWL_UNAVAILABLE: "Firecrawl tidak tersedia untuk sementara.",
  FIRECRAWL_REJECTED: "Firecrawl menolak permintaan.",
  FIRECRAWL_JOB_MISSING: "Pekerjaan Firecrawl tidak ditemukan.",
  FIRECRAWL_CONTRACT: "Respons Firecrawl tidak sesuai kontrak.",
  FIRECRAWL_BINARY_URL: "Dokumen binary diteruskan ke MinerU, bukan diproses Firecrawl.",
  URL_INVALID: "URL tidak valid.",
  URL_PROTOCOL: "URL harus menggunakan HTTP atau HTTPS.",
  URL_CREDENTIALS: "Kredensial pada URL tidak diizinkan.",
  URL_PORT: "Port kustom pada URL tidak diizinkan.",
  URL_DOMAIN: "URL berada di luar cakupan yang diizinkan.",
  URL_PATH: "Jalur URL berada di luar kebijakan.",
  URL_DNS: "Hostname URL tidak dapat diurai.",
  URL_PRIVATE_ADDRESS: "URL menunjuk alamat privat.",
  SCRAPE_FAILED: "Pengambilan konten gagal.",
  CRAWL_FAILED: "Crawl tidak menyelesaikan semua halaman.",
  MAP_FAILED: "Pemetaan tautan gagal.",
  NORMALIZATION_FAILED: "Normalisasi konten gagal.",
  STORAGE_UPLOAD_FAILED: "Penyimpanan artefak gagal.",
  SCREENSHOT_DOWNLOAD_FAILED: "Unduhan tangkapan layar gagal.",
  UNKNOWN_FAILURE: "Kegagalan akuisisi tidak dikenal.",
};

export function safeFailureSummary(code: string): string {
  return SAFE_FAILURE_SUMMARIES[code] ?? SAFE_FAILURE_SUMMARIES.UNKNOWN_FAILURE;
}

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
  claimAttempt?: (input: {
    workerId: string;
    leaseSeconds: number;
  }) => Promise<ClaimedScrapeAttempt | null>;
  processAttempt?: (
    claimed: ClaimedScrapeAttempt,
    ports: ScrapeAcquisitionPorts,
    signal: AbortSignal,
  ) => Promise<void>;
  processRun?: (run: ClaimedScrapeRun, signal: AbortSignal) => Promise<RunSummary>;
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
    scrape(input: FirecrawlScrapeInput, signal: AbortSignal): Promise<FirecrawlDocument>;
    map(input: FirecrawlMapInput, signal: AbortSignal): Promise<FirecrawlDiscovery[]>;
    startBatch(input: { urls: string[] }, signal: AbortSignal): Promise<{ jobId: string }>;
    startCrawl(input: FirecrawlCrawlInput, signal: AbortSignal): Promise<{ jobId: string }>;
    getJobPage(
      operation: "crawl" | "legacy_batch",
      jobId: string,
      cursor: string | null,
      signal: AbortSignal,
    ): Promise<FirecrawlJobPage>;
    cancel(operation: "crawl" | "legacy_batch", jobId: string, signal: AbortSignal): Promise<void>;
  };
  assets: {
    fetch(
      input: { url: string; run: ClaimedScrapeRun; publicationDate: string | null },
      signal: AbortSignal,
    ): Promise<AcquiredAsset>;
  };
  database: {
    setRunState(runId: string, state: string, fields?: Record<string, unknown>): Promise<void>;
    upsertDiscovery(input: {
      run: ClaimedScrapeRun;
      canonicalUrl: string;
      metadata: Record<string, unknown>;
    }): Promise<{ itemId: string }>;
    findChecksum(itemId: string, normalizedChecksum: string): Promise<boolean>;
    recordSkipped(input: {
      runId: string;
      itemId: string;
      reason: "UNCHANGED" | "OUTSIDE_DATE_BOUND";
    }): Promise<void>;
    createRevision(input: {
      run: ClaimedScrapeRun;
      itemId: string;
      document: AcquiredDocument;
      prepared: PreparedCandidate;
    }): Promise<{
      revisionId: string;
      workspaceKey: string;
      documentKey: string;
      artifact: CandidateArtifact;
    }>;
    markReady(input: {
      revisionId: string;
      pipelineHash: string;
      expiresAt: string;
    }): Promise<void>;
    markItemFailed(input: {
      runId: string;
      itemId: string;
      code: string;
      retryable: boolean;
      phase: string;
    }): Promise<void>;
    completeRun(runId: string, summary: RunSummary): Promise<void>;
  };
  storage: {
    prepare(input: {
      run: ClaimedScrapeRun;
      document: AcquiredDocument;
    }): Promise<PreparedCandidate>;
    persist(input: { artifact: CandidateArtifact; prepared: PreparedCandidate }): Promise<void>;
    persistDerivative(input: { artifact: CandidateArtifact; bytes: Uint8Array }): Promise<void>;
  };
  candidate: {
    ingest(input: {
      run: ClaimedScrapeRun;
      revisionId: string;
      artifact: CandidateArtifact;
      bytes: Uint8Array;
      signal: AbortSignal;
    }): Promise<{
      workspaceKey: string;
      documentKey: string;
      pipelineHash: string;
      derivativeBytes: Uint8Array | null;
    }>;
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

export type AcquiredDocument = { kind: "page"; page: FirecrawlDocument } | AcquiredAsset;
