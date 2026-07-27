import { assertUrlAllowed } from "@/lib/web-scraping/url-policy";
import type { UrlScopePolicy } from "@/lib/web-scraping/url-policy";
import { classifyKnowledgeFailure } from "@/lib/knowledge/retry";
import type { ClaimedScrapeRun, WorkerPorts, RunSummary, AcquiredDocument, PreparedCandidate, FirecrawlAcquisition } from "./worker-types";
import { ScrapeDependencyError } from "./worker-types";
import type { FirecrawlDocument } from "@/lib/firecrawl/contracts";
import type { AcquiredAsset } from "./assets";

const ASSET_EXT_MAP: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function urlPolicy(run: ClaimedScrapeRun): UrlScopePolicy {
  return {
    allowedDomains: run.allowedDomains,
    includePaths: run.includePaths,
    excludePaths: run.excludePaths,
  };
}

function isOutsideDateBound(publicationDate: string | null, oldestContentDate: string | null): boolean {
  if (!oldestContentDate) return false;
  if (!publicationDate) return true;
  return publicationDate < oldestContentDate;
}

function getUrlFromDocument(doc: AcquiredDocument): string {
  if (doc.kind === "page") return doc.page.finalUrl;
  return doc.sourceUrl;
}

function getPublicationDate(doc: AcquiredDocument): string | null {
  if (doc.kind === "page") return doc.page.publicationDate;
  return doc.publicationDate;
}

type DocumentResult = "processed" | "unchanged" | "outside_date_bound";

async function waitForFirecrawlProgress(signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", abort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, 1_000);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal.reason ?? new Error("Scrape run cancelled"));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function processDocument(
  document: AcquiredDocument,
  run: ClaimedScrapeRun,
  ports: WorkerPorts,
  signal: AbortSignal,
): Promise<DocumentResult> {
  const url = getUrlFromDocument(document);
  let validated;
  try {
    validated = await assertUrlAllowed(url, urlPolicy(run));
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    throw Object.assign(new Error(failure.code), { code: failure.code, retryable: failure.retryable, phase: "validation" });
  }

  const upserted = await ports.database.upsertDiscovery({
    run,
    canonicalUrl: validated.canonicalUrl,
    metadata: document.kind === "page" ? { title: document.page.title, ...document.page.metadata } : { sourceUrl: document.sourceUrl, mediaType: document.mediaType },
  });
  const itemId = upserted.itemId;

  const publicationDate = getPublicationDate(document);
  if (isOutsideDateBound(publicationDate, run.oldestContentDate)) {
    await ports.database.recordSkipped({ runId: run.id, itemId, reason: "OUTSIDE_DATE_BOUND" });
    return "outside_date_bound";
  }

  let prepared: PreparedCandidate;
  try {
    prepared = await ports.storage.prepare({ run, document });
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    await ports.database.markItemFailed({ runId: run.id, itemId, code: failure.code, retryable: failure.retryable, phase: "prepare" });
    throw error;
  }

  const exists = await ports.database.findChecksum(itemId, prepared.normalizedChecksum);
  if (exists) {
    await ports.database.recordSkipped({ runId: run.id, itemId, reason: "UNCHANGED" });
    return "unchanged";
  }

  let revision: { revisionId: string; workspaceKey: string; documentKey: string; artifact: import("./types").CandidateArtifact };
  try {
    revision = await ports.database.createRevision({ run, itemId, document, prepared });
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    await ports.database.markItemFailed({ runId: run.id, itemId, code: failure.code, retryable: failure.retryable, phase: "revision" });
    throw error;
  }

  try {
    await ports.storage.persist({ artifact: revision.artifact, prepared });
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    await ports.database.markItemFailed({ runId: run.id, itemId, code: failure.code, retryable: failure.retryable, phase: "persist" });
    throw error;
  }

  let ingested: { workspaceKey: string; documentKey: string; pipelineHash: string; derivativeBytes: Uint8Array | null };
  try {
    ingested = await ports.candidate.ingest({
      run,
      revisionId: revision.revisionId,
      artifact: revision.artifact,
      bytes: prepared.candidateBytes,
      signal,
    });
  } catch (error) {
    const failure = classifyKnowledgeFailure(error);
    await ports.database.markItemFailed({ runId: run.id, itemId, code: failure.code, retryable: failure.retryable, phase: "candidate" });
    throw error;
  }

  if (ingested.derivativeBytes) {
    await ports.storage.persistDerivative({ artifact: revision.artifact, bytes: ingested.derivativeBytes });
  }

  const expiresAt = new Date(
    Date.now() + run.candidateRetentionDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  await ports.database.markReady({
    revisionId: revision.revisionId,
    pipelineHash: ingested.pipelineHash,
    expiresAt,
  });
  return "processed";
}

export async function collectDocuments(
  run: ClaimedScrapeRun,
  ports: WorkerPorts,
  signal: AbortSignal,
): Promise<FirecrawlAcquisition> {
  if (run.operation === "scrape") {
    const doc = await ports.firecrawl.scrape(
      { url: run.seedUrls[0], excludeTags: run.noiseSelectors },
      signal,
    );
    return { documents: [{ kind: "page", page: doc }], failures: [] };
  }

  let jobId = run.firecrawlJobId;
  const jobOperation = run.operation === "batch_scrape" ? "batch_scrape" : "crawl";
  if (!jobId) {
    let result: { jobId: string };
    if (run.operation === "batch_scrape") {
      result = await ports.firecrawl.startBatch({ urls: run.seedUrls }, signal);
    } else {
      result = await ports.firecrawl.startCrawl(
        {
          url: run.seedUrls[0],
          limit: run.maxPages ?? 100,
          maxDiscoveryDepth: run.maxDepth ?? 2,
          includePaths: run.includePaths,
          excludePaths: run.excludePaths,
        },
        signal,
      );
    }
    jobId = result.jobId;
    await ports.database.setRunState(run.id, "firecrawl_started", { firecrawl_job_id: jobId });
  }

  const documents: AcquiredDocument[] = [];
  const failures: FirecrawlAcquisition["failures"] = [];
  let cursor: string | null = null;
  while (true) {
    const page = await ports.firecrawl.getJobPage(jobOperation, jobId, cursor, signal);
    for (const doc of page.documents) {
      documents.push({ kind: "page", page: doc });
    }
    for (const failure of page.failures ?? []) {
      failures.push(failure);
    }
    if (page.status !== "scraping" || (page.total !== null && page.total > 0 && page.completed !== null && page.completed >= page.total)) break;
    if (page.documents.length === 0) {
      await waitForFirecrawlProgress(signal);
      cursor = null;
    } else {
      cursor = page.nextCursor;
    }
  }

  if (failures.length > 0) {
    const hasRetryable = failures.some((f) => f.retryable);
    const browserFailure = failures.some((f) => /PLAYWRIGHT|BROWSER|TIMEOUT|CRASH/i.test(f.code));
    if (hasRetryable) {
      throw new ScrapeDependencyError(
        browserFailure ? "PLAYWRIGHT_UNAVAILABLE" : "FIRECRAWL_UNAVAILABLE",
        browserFailure ? "playwright" : "firecrawl",
        true,
      );
    }
    const permanentFailed = failures.filter((f) => !f.retryable).length;
    return { documents, failures: failures.filter((f) => !f.retryable) };
  }

  return { documents, failures };
}

async function extractAssets(
  page: FirecrawlDocument,
  run: ClaimedScrapeRun,
  ports: WorkerPorts,
  signal: AbortSignal,
): Promise<AcquiredAsset[]> {
  const assets: AcquiredAsset[] = [];
  for (const link of page.links) {
    const ext = link.split(".").pop()?.toLowerCase() ?? "";
    if (!run.assetTypes.includes(ext)) continue;
    try {
      const asset = await ports.assets.fetch(
        { url: link, run, publicationDate: page.publicationDate },
        signal,
      );
      assets.push(asset);
    } catch {
      // skip asset fetch failures silently
    }
  }
  return assets;
}

export async function processScrapeRun(
  run: ClaimedScrapeRun,
  ports: WorkerPorts,
  signal: AbortSignal,
): Promise<RunSummary> {
  const summary: RunSummary = { discovered: 0, fetched: 0, processed: 0, unchanged: 0, failed: 0 };

  await ports.database.setRunState(run.id, "acquiring");

  if (run.operation === "map") {
    const discoveries = await ports.firecrawl.map(
      { url: run.seedUrls[0], limit: run.maxPages ?? 1000 },
      signal,
    );
    for (const d of discoveries) {
      try {
        const { canonicalUrl } = await assertUrlAllowed(d.url, urlPolicy(run));
        await ports.database.upsertDiscovery({
          run,
          canonicalUrl,
          metadata: { title: d.title, description: d.description },
        });
        summary.discovered++;
      } catch {
        // skip invalid discoveries
      }
    }
    await ports.database.completeRun(run.id, summary);
    return summary;
  }

  const acquisition = await collectDocuments(run, ports, signal);
  const documents: Array<{ doc: AcquiredDocument; assets: AcquiredAsset[] }> = [];
  for (const doc of acquisition.documents) {
    summary.fetched++;
    const extracted = doc.kind === "page"
      ? await extractAssets(doc.page, run, ports, signal)
      : [];
    documents.push({ doc, assets: extracted });
  }
  summary.failed += acquisition.failures.length;

  for (const { doc, assets } of documents) {
    const result = await processDocument(doc, run, ports, signal).catch((error) => {
      summary.failed++;
      return undefined;
    });
    if (result === "processed") summary.processed++;
    else if (result === "unchanged") summary.unchanged++;
    for (const asset of assets) {
      const assetResult = await processDocument(asset, run, ports, signal).catch(() => {
        summary.failed++;
        return undefined;
      });
      if (assetResult === "processed") summary.processed++;
      else if (assetResult === "unchanged") summary.unchanged++;
    }
  }

  await ports.database.completeRun(run.id, summary);
  return summary;
}
