import { createHash } from "node:crypto";
import { classifyKnowledgeFailure } from "@/lib/knowledge/retry";
import type {
  FirecrawlCrawlInput,
  FirecrawlDocument,
  FirecrawlMapInput,
  FirecrawlScrapeInput,
} from "@/lib/firecrawl/contracts";
import type {
  ClaimedScrapeAttempt,
  LegacyBatchJobOptions,
  ScrapeAcquisitionPorts,
  ScrapeAttemptNextState,
} from "./worker-types";
import type {
  CrawlOptions,
  MapOptions,
  ScrapeJobRequestOptions,
  ScrapeOptions,
} from "./job-schema";
import { clampOptionsForExecution } from "./job-policy";
import {
  isCrawlCandidateInScope,
  isPpidDocumentListingSourceUrl,
  isPpidDownloadAssetUrl,
  isPpidDipSetiapSaatSourceUrl,
  isPpidDirectDownloadUrl,
  isPpidNewsSourceUrl,
  ppidDocumentExcludePaths,
} from "./document-scope";

const POLL_MS = 1_000;
const LEASE_RENEW_INTERVAL_MS = 30_000;
const DEPENDENCY_RETRY_BACKOFF_MS = [250, 500, 1_000];

export class ScrapeLeaseLostError extends Error {
  constructor() {
    super("WEB_SCRAPE_LEASE_LOST");
    this.name = "ScrapeLeaseLostError";
  }
}

export class ScrapeCancelledError extends Error {
  constructor() {
    super("SCRAPE_JOB_CANCELLED");
    this.name = "ScrapeCancelledError";
  }
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("Scrape attempt aborted");
}

function signalAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

function isLeaseLostError(error: unknown): boolean {
  return (
    error instanceof ScrapeLeaseLostError ||
    (error instanceof Error && /WEB_SCRAPE_LEASE_LOST|WEB_SCRAPE_LEASE_INVALID/.test(error.message))
  );
}

function isCancelledError(error: unknown): boolean {
  return (
    error instanceof ScrapeCancelledError ||
    (error instanceof Error && /SCRAPE_JOB_CANCELLED/.test(error.message))
  );
}

type AttemptContext = {
  cancelled: boolean;
  leaseLost: boolean;
};

/** Reads the mutable attempt flags behind a function boundary so control-flow
 * narrowing cannot elide the re-checks that run after an await. */
function leaseLost(context: AttemptContext): boolean {
  return context.leaseLost;
}

/** Cancellation may be signalled by the lease observer or by the caller's
 * AbortSignal; read both behind a boundary so the check is always evaluated. */
function cancellationRequested(context: AttemptContext, signal: AbortSignal): boolean {
  return context.cancelled || signal.aborted;
}

async function observeLease(
  attempt: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  controller: AbortController,
  context: AttemptContext,
  signal: AbortSignal,
): Promise<void> {
  if (leaseLost(context) || context.cancelled) return;
  try {
    const { cancelRequestedAt } = await ports.renewLease(attempt.attemptId, signal);
    if (cancelRequestedAt) {
      context.cancelled = true;
      controller.abort(new ScrapeCancelledError());
    }
  } catch {
    context.leaseLost = true;
    controller.abort(new ScrapeLeaseLostError());
  }
}

async function withDependencyRetry<T>(
  attempt: ClaimedScrapeAttempt,
  context: AttemptContext,
  signal: AbortSignal,
  action: () => Promise<T>,
): Promise<T> {
  let retries = 0;
  for (;;) {
    if (signalAborted(signal)) throw abortReason(signal);
    try {
      return await action();
    } catch (error) {
      if (signalAborted(signal)) throw error;
      const failure = classifyKnowledgeFailure(error);
      if (!failure.retryable) throw error;
      if (context.leaseLost) throw error;
      if (retries >= attempt.maxAutomaticRetries) throw error;
      const backoff =
        DEPENDENCY_RETRY_BACKOFF_MS[Math.min(retries, DEPENDENCY_RETRY_BACKOFF_MS.length - 1)];
      retries++;
      await sleep(backoff, signal);
    }
  }
}

function buildScrapeInput(sourceUrl: string, options: ScrapeOptions): FirecrawlScrapeInput {
  const requested = new Set(options.additionalFormats);
  const formats: FirecrawlScrapeInput["formats"] = ["markdown"];
  for (const format of options.additionalFormats) {
    if (format === "metadata" || format === "screenshot" || format === "fullPageScreenshot")
      continue;
    formats.push(format);
  }
  let screenshot: "none" | "viewport" | "fullPage" = "none";
  if (requested.has("screenshot")) screenshot = "viewport";
  if (requested.has("fullPageScreenshot")) screenshot = "fullPage";
  return {
    url: sourceUrl,
    formats,
    screenshot,
    attributes: options.attributes,
    onlyMainContent: options.onlyMainContent,
    includeTags: options.includeSelectors,
    excludeTags: options.excludeSelectors,
    waitFor: options.waitMs,
    timeout: options.timeoutMs,
    mobile: options.mobile,
    blockAds: options.blockAds,
  };
}

function buildCrawlInput(
  attempt: ClaimedScrapeAttempt,
  options: CrawlOptions,
): FirecrawlCrawlInput {
  const scrape = buildScrapeInput(attempt.sourceUrl, options.scrape);
  const formats = new Set<FirecrawlScrapeInput["formats"][number]>([...scrape.formats, "links"]);
  if (isPpidNewsSourceUrl(attempt.sourceUrl)) formats.add("images");
  if (isPpidDipSetiapSaatSourceUrl(attempt.sourceUrl)) formats.add("html");
  const excludePaths = [
    ...new Set([...ppidDocumentExcludePaths(attempt.sourceUrl), ...options.excludePaths]),
  ].slice(0, 100);
  return {
    url: attempt.sourceUrl,
    includePaths: options.includePaths,
    excludePaths,
    maxPathDepth: options.maxPathDepth,
    maxDiscoveryDepth: options.maxDiscoveryDepth,
    limit: options.limit,
    sitemap: options.sitemap,
    ignoreQueryParameters: options.ignoreQueryParameters,
    allowedSubdomains: options.allowedSubdomains,
    scrape: {
      ...scrape,
      formats: [...formats],
    },
  };
}

function buildMapInput(sourceUrl: string, options: MapOptions): FirecrawlMapInput {
  return {
    url: sourceUrl,
    search: options.search,
    sitemap: options.sitemap,
    includeSubdomains: options.includeSubdomains,
    limit: options.limit,
    timeout: options.timeoutMs,
  };
}

async function cancelRemoteJob(
  attempt: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  signal: AbortSignal,
): Promise<void> {
  if (!attempt.firecrawlJobId) return;
  const operation = "legacyBatch" in attempt.requestOptions ? "legacy_batch" : "crawl";
  if (signal.aborted && !isCancelledError(signal.reason)) {
    throw signal.reason ?? new ScrapeLeaseLostError();
  }
  const cancelSignal = new AbortController().signal;
  for (let retry = 0; retry < 3; retry++) {
    try {
      await ports.firecrawl.cancel(operation, attempt.firecrawlJobId, cancelSignal);
      return;
    } catch (error) {
      if (retry === 2) throw error;
      await sleep(500, cancelSignal);
    }
  }
}

async function safeCanonicalUrl(
  url: string,
  ports: ScrapeAcquisitionPorts,
): Promise<string | null> {
  try {
    return (await ports.validatePublicUrl(url, [])).toString();
  } catch {
    return null;
  }
}

export async function processScrapeAttempt(
  attempt: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  signal: AbortSignal,
  context: AttemptContext,
  controller: AbortController,
): Promise<ScrapeAttemptNextState> {
  if ("legacyBatch" in attempt.requestOptions) {
    throw new TypeError("Legacy batch attempts must run through the crawl path.");
  }
  const options = clampOptionsForExecution(attempt.requestOptions);
  const canonicalSourceUrl = await safeCanonicalUrl(attempt.sourceUrl, ports);
  if (!canonicalSourceUrl) {
    return "failed";
  }

  // A direct PPID document is an input asset, not a web page. Sending it to
  // Firecrawl would make Firecrawl parse the PDF before MinerU sees the
  // original bytes. Acquire and parse it through the worker-owned asset path.
  if (isPpidDownloadAssetUrl(canonicalSourceUrl)) {
    const acquireDocument = ports.acquireDocument?.bind(ports);
    if (!acquireDocument) {
      await ports.persistSafeFailure({
        attemptId: attempt.attemptId,
        canonicalUrl: canonicalSourceUrl,
        code: "ASSET_ACQUISITION_UNAVAILABLE",
        retryable: false,
      });
      return "failed";
    }
    try {
      const document = await withDependencyRetry(attempt, context, signal, () =>
        acquireDocument({ attempt, url: canonicalSourceUrl, signal }),
      );
      await ports.persistAcquiredDocument({ attempt, document, signal });
      return "needs_review";
    } catch (error) {
      if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
      if (cancellationRequested(context, signal)) return "cancelled";
      const failure = classifyKnowledgeFailure(error);
      await ports.persistSafeFailure({
        attemptId: attempt.attemptId,
        canonicalUrl: canonicalSourceUrl,
        code: failure.code,
        retryable: failure.retryable,
      });
      return "failed";
    }
  }
  let document: FirecrawlDocument;
  try {
    document = await withDependencyRetry(attempt, context, signal, () =>
      ports.firecrawl.scrape(buildScrapeInput(attempt.sourceUrl, options as ScrapeOptions), signal),
    );
  } catch (error) {
    if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
    if (cancellationRequested(context, signal)) return "cancelled";
    const failure = classifyKnowledgeFailure(error);
    const canonical = await safeCanonicalUrl(attempt.sourceUrl, ports);
    if (canonical) {
      await ports.persistSafeFailure({
        attemptId: attempt.attemptId,
        canonicalUrl: canonical,
        code: failure.code,
        retryable: failure.retryable,
      });
    }
    return "failed";
  }
  if (leaseLost(context)) throw new ScrapeLeaseLostError();
  if (cancellationRequested(context, signal)) return "cancelled";
  await observeLease(attempt, ports, controller, context, signal);
  if (leaseLost(context)) throw new ScrapeLeaseLostError();
  if (cancellationRequested(context, signal)) return "cancelled";
  try {
    await ports.persistAcquiredDocument({ attempt, document, signal });
  } catch (error) {
    if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
    const failure = classifyKnowledgeFailure(error);
    const canonical = await safeCanonicalUrl(document.finalUrl || attempt.sourceUrl, ports);
    if (canonical) {
      await ports.persistSafeFailure({
        attemptId: attempt.attemptId,
        canonicalUrl: canonical,
        code: failure.code,
        retryable: failure.retryable,
      });
    }
    return "failed";
  }
  return "needs_review";
}

async function startLegacyBatch(
  attempt: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  signal: AbortSignal,
): Promise<{ jobId: string }> {
  const options = attempt.requestOptions as LegacyBatchJobOptions;
  const firecrawl = ports.firecrawl as typeof ports.firecrawl & {
    startBatch(input: { urls: string[] }, signal: AbortSignal): Promise<{ jobId: string }>;
  };
  return firecrawl.startBatch({ urls: options.urls }, signal);
}

export async function processCrawlAttempt(
  attempt: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  signal: AbortSignal,
  context: AttemptContext,
  controller: AbortController,
): Promise<ScrapeAttemptNextState> {
  const isLegacyBatch = "legacyBatch" in attempt.requestOptions;
  const options = isLegacyBatch
    ? (attempt.requestOptions as LegacyBatchJobOptions).scrape
    : clampOptionsForExecution(attempt.requestOptions as ScrapeJobRequestOptions);
  if (!(await safeCanonicalUrl(attempt.sourceUrl, ports)) && !isLegacyBatch) {
    return "failed";
  }

  let jobId = attempt.firecrawlJobId;
  const operation = isLegacyBatch ? "legacy_batch" : "crawl";
  let persistedAny = false;
  let cursor: string | null = null;

  type DirectAcquisitionResult = { handled: boolean; persisted: boolean };
  const directUrls = new Set<string>();

  const persistSafeFailure = async (url: string, code: string, retryable: boolean) => {
    const canonical = await safeCanonicalUrl(url, ports);
    if (!canonical) return;
    await ports.persistSafeFailure({
      attemptId: attempt.attemptId,
      canonicalUrl: canonical,
      code,
      retryable,
    });
  };

  const acquireDirectDocument = async (url: string): Promise<DirectAcquisitionResult> => {
    if (isLegacyBatch || !isPpidDirectDownloadUrl(attempt.sourceUrl, url)) {
      return { handled: false, persisted: false };
    }
    const canonical = await safeCanonicalUrl(url, ports);
    if (!canonical) return { handled: false, persisted: false };
    if (directUrls.has(canonical)) return { handled: true, persisted: false };
    directUrls.add(canonical);
    const acquireDocument = ports.acquireDocument?.bind(ports);
    if (!acquireDocument) {
      await persistSafeFailure(canonical, "ASSET_ACQUISITION_UNAVAILABLE", false);
      return { handled: true, persisted: false };
    }
    try {
      const document = await withDependencyRetry(attempt, context, signal, () =>
        acquireDocument({ attempt, url: canonical, signal }),
      );
      await ports.persistAcquiredDocument({ attempt, document, signal });
      return { handled: true, persisted: true };
    } catch (error) {
      if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
      const failure = classifyKnowledgeFailure(error);
      await persistSafeFailure(canonical, failure.code, failure.retryable);
      return { handled: true, persisted: false };
    }
  };

  // The self-hosted Firecrawl crawl endpoint can hang forever on PPID's
  // document indexes before it returns its first batch. A single bounded
  // scrape is enough to discover the links; binary links still go through
  // acquireDocument, which downloads the original bytes and sends them to
  // MinerU.
  if (!isLegacyBatch && isPpidDocumentListingSourceUrl(attempt.sourceUrl)) {
    if (attempt.firecrawlJobId) {
      await cancelRemoteJob(attempt, ports, signal).catch(() => undefined);
    }
    try {
      const scrapeInput = buildScrapeInput(attempt.sourceUrl, (options as CrawlOptions).scrape);
      scrapeInput.formats = [
        ...new Set([...scrapeInput.formats, "links"]),
      ] as FirecrawlScrapeInput["formats"];
      const listing = await withDependencyRetry(attempt, context, signal, () =>
        ports.firecrawl.scrape(scrapeInput, signal),
      );
      await observeLease(attempt, ports, controller, context, signal);
      if (leaseLost(context)) throw new ScrapeLeaseLostError();
      if (cancellationRequested(context, signal)) return "cancelled";

      for (const link of listing.links) {
        await observeLease(attempt, ports, controller, context, signal);
        if (leaseLost(context)) throw new ScrapeLeaseLostError();
        if (cancellationRequested(context, signal)) return "cancelled";
        const direct = await acquireDirectDocument(link);
        if (direct.persisted) persistedAny = true;
      }
      return persistedAny ? "needs_review" : "failed";
    } catch (error) {
      if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
      if (cancellationRequested(context, signal) || isCancelledError(error)) return "cancelled";
      const failure = classifyKnowledgeFailure(error);
      await persistSafeFailure(attempt.sourceUrl, failure.code, failure.retryable);
      return persistedAny ? "needs_review" : "failed";
    }
  }

  try {
    if (!jobId) {
      const started = await withDependencyRetry(attempt, context, signal, () =>
        isLegacyBatch
          ? startLegacyBatch(attempt, ports, signal)
          : ports.firecrawl.startCrawl(buildCrawlInput(attempt, options as CrawlOptions), signal),
      );
      jobId = started.jobId;
      attempt.firecrawlJobId = jobId;
    }

    for (;;) {
      await observeLease(attempt, ports, controller, context, signal);
      if (leaseLost(context)) throw new ScrapeLeaseLostError();
      if (cancellationRequested(context, signal)) {
        await cancelRemoteJob(attempt, ports, signal);
        return "cancelled";
      }
      const page = await withDependencyRetry(attempt, context, signal, () =>
        ports.firecrawl.getJobPage(operation, jobId as string, cursor, signal),
      );
      for (const document of page.documents) {
        await observeLease(attempt, ports, controller, context, signal);
        if (leaseLost(context)) throw new ScrapeLeaseLostError();
        if (cancellationRequested(context, signal)) {
          await cancelRemoteJob(attempt, ports, signal);
          return "cancelled";
        }
        const directDocumentUrl = !isLegacyBatch
          ? [document.sourceUrl, document.finalUrl].find((candidate) =>
              isPpidDirectDownloadUrl(attempt.sourceUrl, candidate),
            )
          : undefined;
        if (
          !isLegacyBatch &&
          !directDocumentUrl &&
          !isCrawlCandidateInScope(
            attempt.sourceUrl,
            document.finalUrl || document.sourceUrl,
            (options as CrawlOptions).maxPathDepth,
          )
        )
          continue;
        const canonical = await safeCanonicalUrl(
          directDocumentUrl ?? (document.finalUrl || document.sourceUrl),
          ports,
        );
        if (!canonical) continue;
        if (directDocumentUrl) {
          const direct = await acquireDirectDocument(canonical);
          if (direct.persisted) persistedAny = true;
          continue;
        }
        try {
          await ports.persistAcquiredDocument({ attempt, document, signal });
          persistedAny = true;
        } catch (error) {
          if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
          const failure = classifyKnowledgeFailure(error);
          await persistSafeFailure(canonical, failure.code, failure.retryable);
        }
        for (const link of document.links) {
          await observeLease(attempt, ports, controller, context, signal);
          if (leaseLost(context)) throw new ScrapeLeaseLostError();
          if (cancellationRequested(context, signal)) {
            await cancelRemoteJob(attempt, ports, signal);
            return "cancelled";
          }
          const direct = await acquireDirectDocument(link);
          if (direct.persisted) persistedAny = true;
        }
      }
      for (const failure of page.failures) {
        await observeLease(attempt, ports, controller, context, signal);
        if (leaseLost(context)) throw new ScrapeLeaseLostError();
        if (cancellationRequested(context, signal)) {
          await cancelRemoteJob(attempt, ports, signal);
          return "cancelled";
        }
        if (
          !isLegacyBatch &&
          !isCrawlCandidateInScope(
            attempt.sourceUrl,
            failure.url,
            (options as CrawlOptions).maxPathDepth,
          )
        )
          continue;
        const direct = await acquireDirectDocument(failure.url);
        if (direct.handled) {
          if (direct.persisted) persistedAny = true;
          continue;
        }
        const failureCode = classifyKnowledgeFailure({
          code: failure.code,
          retryable: failure.retryable,
        }).code;
        await persistSafeFailure(failure.url, failureCode, failure.retryable);
      }
      if (page.status !== "scraping") break;
      const total = page.total;
      const completed = page.completed;
      if (
        total !== undefined &&
        total !== null &&
        total > 0 &&
        completed !== undefined &&
        completed !== null &&
        completed >= total
      )
        break;
      cursor = page.nextCursor;
      await sleep(POLL_MS, signal);
    }
  } catch (error) {
    if (leaseLost(context) || isLeaseLostError(error)) throw new ScrapeLeaseLostError();
    if (cancellationRequested(context, signal) || isCancelledError(error)) {
      await cancelRemoteJob(attempt, ports, signal);
      return "cancelled";
    }
    const failure = classifyKnowledgeFailure(error);
    await persistSafeFailure(attempt.sourceUrl, failure.code, failure.retryable);
    return persistedAny ? "needs_review" : "failed";
  }

  return persistedAny ? "needs_review" : "failed";
}

export async function processMapAttempt(
  attempt: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  signal: AbortSignal,
  context: AttemptContext,
): Promise<ScrapeAttemptNextState> {
  if ("legacyBatch" in attempt.requestOptions) {
    throw new TypeError("Legacy batch attempts cannot run Map.");
  }
  const options = clampOptionsForExecution(attempt.requestOptions);
  const discoveries = await withDependencyRetry(attempt, context, signal, () =>
    ports.firecrawl.map(buildMapInput(attempt.sourceUrl, options as MapOptions), signal),
  );
  let durable = 0;
  for (const discovery of discoveries) {
    if (leaseLost(context)) throw new ScrapeLeaseLostError();
    if (cancellationRequested(context, signal)) return "cancelled";
    const canonical = await safeCanonicalUrl(discovery.url, ports);
    if (!canonical) continue;
    await ports.persistDiscovery({
      attempt,
      discovery: {
        url: canonical,
        title: discovery.title,
        description: discovery.description,
      },
    });
    durable++;
  }
  if (discoveries.length > 0 && durable === 0) return "failed";
  return "purging";
}

export async function processClaimedAttempt(
  claimed: ClaimedScrapeAttempt,
  ports: ScrapeAcquisitionPorts,
  signal: AbortSignal,
): Promise<void> {
  const controller = new AbortController();
  const context: AttemptContext = { cancelled: false, leaseLost: false };
  const onAbort = () => {
    controller.abort(signal.reason);
  };
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  const localSignal = controller.signal;

  const renewal = setInterval(() => {
    void observeLease(claimed, ports, controller, context, localSignal);
  }, LEASE_RENEW_INTERVAL_MS);

  try {
    await observeLease(claimed, ports, controller, context, localSignal);
    if (leaseLost(context)) return;
    if (context.cancelled) {
      await ports.finishAcquisition(claimed.jobId, { nextState: "cancelled" });
      return;
    }

    let nextState: ScrapeAttemptNextState;
    switch (claimed.operation) {
      case "scrape":
        nextState = await processScrapeAttempt(claimed, ports, localSignal, context, controller);
        break;
      case "crawl":
        nextState = await processCrawlAttempt(claimed, ports, localSignal, context, controller);
        break;
      case "map":
        nextState = await processMapAttempt(claimed, ports, localSignal, context);
        break;
      default: {
        const exhaustive: never = claimed.operation;
        throw new TypeError(`Unsupported operation: ${String(exhaustive)}`);
      }
    }

    if (leaseLost(context)) return;
    await ports.finishAcquisition(claimed.jobId, { nextState });
  } catch (error) {
    if (leaseLost(context) || isLeaseLostError(error)) return;
    if (context.cancelled || isCancelledError(error)) {
      try {
        await ports.finishAcquisition(claimed.jobId, { nextState: "cancelled" });
      } catch {
        // best-effort terminal write; a lost lease leaves the job reclaimable.
      }
      return;
    }
    console.error(`scrape attempt ${claimed.attemptId} failed`, error);
  } finally {
    clearInterval(renewal);
    signal.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

const ARTIFACT_MEDIA_TYPES: Record<string, string> = {
  markdown: "text/markdown",
  html: "text/html",
  raw_html: "text/html",
  screenshot: "image/png",
};

const LINK_IMAGE_REVALIDATION_LIMIT = 100;

function checksumOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const STORED_METADATA_ALLOWLIST = [
  "title",
  "description",
  "language",
  "statusCode",
  "contentType",
  "publishedTime",
  "modifiedTime",
  "canonicalURL",
  "url",
] as const;

function reduceStoredMetadata(document: FirecrawlDocument): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of STORED_METADATA_ALLOWLIST) {
    const value = document.metadata[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export type PersistAcquiredDocumentPorts = {
  validatePublicUrl(url: string, allowedHosts: readonly string[]): Promise<URL>;
  normalize(input: { html: string; markdown: string; selectors: string[] }): {
    markdown: string;
    rawChecksum: string;
    normalizedChecksum: string;
  };
  downloadScreenshot(url: string, signal: AbortSignal): Promise<Uint8Array>;
  upsertPage(input: {
    attempt: ClaimedScrapeAttempt;
    canonicalUrl: string;
    finalUrl: string;
    title: string | null;
    description: string | null;
    metadata: Record<string, unknown>;
  }): Promise<{ itemId: string }>;
  createResult(input: {
    attempt: ClaimedScrapeAttempt;
    itemId: string;
    canonicalUrl: string;
    finalUrl: string;
    mediaType: string;
    byteSize: number;
    rawChecksum: string;
    normalizedChecksum: string;
    markdown: string;
    markdownExcerpt: string | null;
    links: string[];
    images: string[];
    attributes: Array<Record<string, string>>;
    metadata: Record<string, unknown>;
    availableArtifacts: string[];
  }): Promise<{ resultId: string; outcome: "created" | "deduplicated" }>;
  storeArtifact(input: {
    attempt: ClaimedScrapeAttempt;
    resultId: string;
    format: "markdown" | "html" | "raw_html" | "screenshot";
    mediaType: string;
    bytes: Uint8Array;
    checksum: string;
  }): Promise<void>;
  transitionToNeedsReview(resultId: string, workerId: string): Promise<void>;
};

async function revalidateReferences(
  urls: string[],
  ports: PersistAcquiredDocumentPorts,
): Promise<string[]> {
  const result: string[] = [];
  for (const url of urls.slice(0, LINK_IMAGE_REVALIDATION_LIMIT)) {
    try {
      result.push((await ports.validatePublicUrl(url, [])).toString());
    } catch {
      // drop invalid references rather than persisting them.
    }
  }
  return result;
}

export async function persistAcquiredDocument(
  input: { attempt: ClaimedScrapeAttempt; document: FirecrawlDocument; signal: AbortSignal },
  ports: PersistAcquiredDocumentPorts,
): Promise<void> {
  const { attempt, document, signal } = input;
  if (signal.aborted) throw signal.reason ?? new Error("Scrape attempt aborted");

  const source = document.sourceUrl || document.finalUrl || attempt.sourceUrl;
  let validated: URL;
  try {
    validated = await ports.validatePublicUrl(document.finalUrl || source, []);
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    throw Object.assign(new Error(failure.code), {
      code: failure.code,
      retryable: failure.retryable,
    });
  }
  const canonicalUrl = validated.toString();

  const requestOptions = attempt.requestOptions;
  const additionalFormats =
    "legacyBatch" in requestOptions
      ? requestOptions.scrape.additionalFormats
      : "additionalFormats" in requestOptions
        ? requestOptions.additionalFormats
        : "scrape" in requestOptions
          ? requestOptions.scrape.additionalFormats
          : [];
  const requested = new Set(additionalFormats);

  let normalized: { markdown: string; rawChecksum: string; normalizedChecksum: string };
  try {
    normalized = ports.normalize({
      html: document.html ?? "",
      markdown: document.markdown,
      selectors: [],
    });
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    throw Object.assign(new Error(failure.code), {
      code: failure.code,
      retryable: failure.retryable,
    });
  }

  const metadata = reduceStoredMetadata(document);
  const { itemId } = await ports.upsertPage({
    attempt,
    canonicalUrl,
    finalUrl: document.finalUrl || canonicalUrl,
    title: document.title,
    description: typeof metadata.description === "string" ? metadata.description : null,
    metadata,
  });

  const links = await revalidateReferences(document.links, ports);
  const images = await revalidateReferences(document.images, ports);

  const markdownBytes = new TextEncoder().encode(normalized.markdown);
  const availableArtifacts: string[] = ["markdown"];
  const artifactBytes: Array<{
    format: "markdown" | "html" | "raw_html" | "screenshot";
    bytes: Uint8Array;
    checksum: string;
  }> = [
    {
      format: "markdown",
      bytes: markdownBytes,
      checksum: normalized.normalizedChecksum,
    },
  ];
  if (requested.has("html") && document.html) {
    availableArtifacts.push("html");
    artifactBytes.push({
      format: "html",
      bytes: new TextEncoder().encode(document.html),
      checksum: normalized.rawChecksum,
    });
  }
  if (requested.has("rawHtml") && document.rawHtml) {
    availableArtifacts.push("raw_html");
    artifactBytes.push({
      format: "raw_html",
      bytes: new TextEncoder().encode(document.rawHtml),
      checksum: normalized.rawChecksum,
    });
  }
  if ((requested.has("screenshot") || requested.has("fullPageScreenshot")) && document.screenshot) {
    availableArtifacts.push("screenshot");
    const screenshotBytes = await ports.downloadScreenshot(document.screenshot, signal);
    artifactBytes.push({
      format: "screenshot",
      bytes: screenshotBytes,
      checksum: checksumOf(screenshotBytes),
    });
  }

  const { resultId, outcome } = await ports.createResult({
    attempt,
    itemId,
    canonicalUrl,
    finalUrl: document.finalUrl || canonicalUrl,
    mediaType: "text/markdown",
    byteSize: markdownBytes.byteLength,
    rawChecksum: normalized.rawChecksum,
    normalizedChecksum: normalized.normalizedChecksum,
    markdown: normalized.markdown,
    markdownExcerpt: normalized.markdown.trim().slice(0, 1_000) || null,
    links,
    images,
    attributes: document.attributes,
    metadata,
    availableArtifacts,
  });

  if (outcome === "deduplicated") {
    return;
  }

  for (const artifact of artifactBytes) {
    await ports.storeArtifact({
      attempt,
      resultId,
      format: artifact.format,
      mediaType: ARTIFACT_MEDIA_TYPES[artifact.format],
      bytes: artifact.bytes,
      checksum: artifact.checksum,
    });
  }

  await ports.transitionToNeedsReview(resultId, attempt.leaseOwner);
}
