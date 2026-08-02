import { createHash } from "node:crypto";

export type CutoverCommand = "status" | "prepare" | "finalize";

export type CutoverBlocker = { code: string; count: number };

export type CutoverReport = {
  sourceCounts: Record<string, number>;
  targetCounts: Record<string, number>;
  checksumAggregates: Record<string, string>;
  blockers: CutoverBlocker[];
  readyForCleanup: boolean;
};

export type CutoverJobState =
  | "queued" | "scraping" | "needs_review" | "failed" | "cancelled"
  | "retrying" | "indexing" | "purging" | "completed";

export type CutoverResultState =
  | "discovered" | "processing" | "needs_review" | "failed"
  | "retrying" | "indexing" | "indexed" | "rejected";

export type CutoverLegacyOperation = "scrape" | "batch_scrape" | "map" | "crawl";
export type CutoverJobOperation = "scrape" | "crawl" | "map";

const LEGACY_TERMINAL_RUN_STATES = new Set([
  "completed", "completed_with_errors", "failed", "cancelled",
]);

export type CutoverConfig = {
  id: string;
  institutionId: string;
  operation: CutoverLegacyOperation;
  seedUrls: string[];
  scheduleCron: string | null;
  state: string;
  createdBy: string;
  createdAt: string;
};

export type CutoverRun = {
  id: string;
  institutionId: string;
  configId: string | null;
  configSnapshot: Record<string, unknown> | null;
  operation: CutoverLegacyOperation;
  trigger: string;
  triggerActorId: string | null;
  state: string;
  inputUrls: string[] | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  counts: Record<string, number>;
  failureCode: string | null;
  failureSummary: string | null;
  attempt: number;
  createdAt: string;
  jobId: string | null;
};

export type CutoverItem = {
  id: string;
  institutionId: string;
  configId: string;
  canonicalUrl: string;
  createdAt: string;
};

export type CutoverRevision = {
  id: string;
  institutionId: string;
  itemId: string;
  runId: string;
  canonicalUrl: string;
  state: string;
  rawChecksum: string | null;
  normalizedChecksum: string | null;
  originalStorageKey: string | null;
  normalizedStorageKey: string | null;
  promotedRevisionId: string | null;
  knowledgeSourceId: string | null;
  jobId: string | null;
  createdAt: string;
};

export type CutoverJob = {
  id: string;
  institutionId: string;
  createdBy: string;
  operation: CutoverJobOperation;
  sourceUrl: string;
  state: CutoverJobState;
  requestOptions: Record<string, unknown> | null;
  optionsPurgedAt: string | null;
  attemptCount: number;
};

export type CutoverKnowledgeSource = {
  id: string;
  institutionId: string;
  kind: string;
  sourceUrl: string;
  status: string;
  contentText: string | null;
  activeRevisionId: string | null;
  indexedRevisionId: string | null;
  servingState: string | null;
};

export type CutoverKnowledgeRevision = {
  id: string;
  institutionId: string;
  sourceId: string;
  status: string;
  servingState: string | null;
  contentChecksum: string | null;
};

export type CutoverIndexedDocument = {
  id: string;
  institutionId: string;
  sourceId: string;
  revisionId: string;
  contentChecksum: string;
  artifactBucket: string | null;
  artifactStorageKey: string | null;
  artifactMediaType: string | null;
  artifactChecksum: string | null;
};

export type CutoverStorageObject = { key: string; bytes: Uint8Array };

export type WebScrapeCutoverStore = {
  acquireAdvisoryLock(): Promise<boolean>;
  releaseAdvisoryLock(): Promise<void>;

  listActiveRuns(): Promise<CutoverRun[]>;
  listScheduledConfigs(): Promise<CutoverConfig[]>;

  listConfigs(): Promise<CutoverConfig[]>;
  listRuns(): Promise<CutoverRun[]>;
  listItems(): Promise<CutoverItem[]>;
  listRevisions(): Promise<CutoverRevision[]>;
  listJobs(): Promise<CutoverJob[]>;
  listKnowledgeSources(): Promise<CutoverKnowledgeSource[]>;
  listKnowledgeRevisions(): Promise<CutoverKnowledgeRevision[]>;
  listIndexedDocuments(): Promise<CutoverIndexedDocument[]>;

  insertJob(input: CutoverJob): Promise<"created" | "exists">;
  linkRunAsAttempt(input: { runId: string; institutionId: string; jobId: string }): Promise<void>;
  clearRunConfigSnapshot(input: { runId: string; institutionId: string }): Promise<void>;
  backfillResult(input: {
    revisionId: string;
    institutionId: string;
    jobId: string;
    attemptId: string;
    resultKind: "content" | "discovery";
    resultState: CutoverResultState;
    knowledgeSourceId: string | null;
  }): Promise<void>;
  rekeyItem(input: { keepItemId: string; institutionId: string; canonicalUrl: string; movedRevisionIds: string[] }): Promise<void>;
  recordSourceConflict(input: { institutionId: string; canonicalUrl: string; itemIds: string[]; actorId: string; result: "success" | "failure" | "unknown" }): Promise<void>;
  countRecordedSourceConflicts(): Promise<number>;
  setIndexedRevision(input: { sourceId: string; institutionId: string; revisionId: string }): Promise<void>;
  snapshotIndexedBytes(input: {
    institutionId: string;
    sourceId: string;
    revisionId: string;
    artifactBucket: string;
    artifactStorageKey: string;
    artifactMediaType: string;
    artifactChecksum: string;
  }): Promise<void>;
  scrubJobIdempotencyChecksum(input: { institutionId: string; jobId: string }): Promise<void>;
  sanitizeRunAudit(input: { runId: string; institutionId: string }): Promise<void>;

  readStorageObject(input: { bucket: string; key: string }): Promise<{ bytes: Uint8Array; checksum: string } | null>;
  writeStorageObject(input: { bucket: string; key: string; bytes: Uint8Array; mediaType: string }): Promise<string>;
  fetchPublicUrl(input: { url: string }): Promise<{ bytes: Uint8Array; checksum: string; mediaType: string } | null>;
  listStorageObjects(bucket: string): Promise<CutoverStorageObject[]>;

  finalizeProbe(): Promise<{ legacyModelPresent: boolean; schedulerPresent: boolean }>;
  countUnlinkedRuns(): Promise<number>;
  countConfigSnapshotsRemaining(): Promise<number>;
};

let activeStore: WebScrapeCutoverStore | null = null;

export function setWebScrapeCutoverStore(store: WebScrapeCutoverStore | null): void {
  activeStore = store;
}

function getStore(): WebScrapeCutoverStore {
  if (!activeStore) throw new Error("CUTOVER_STORE_UNAVAILABLE");
  return activeStore;
}

export class WebScrapeCutoverError extends Error {
  readonly code: string;
  readonly blockers: CutoverBlocker[];

  constructor(code: string, blockers: CutoverBlocker[] = []) {
    super(code);
    this.name = "WebScrapeCutoverError";
    this.code = code;
    this.blockers = blockers;
  }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function checksumAggregate(values: Array<string | null>): string {
  const sorted = [...new Set(values.filter((value): value is string => Boolean(value)))].sort();
  return sha256Hex(sorted.join("\n"));
}

const DEFAULT_SCRAPE_OPTIONS = {
  additionalFormats: [],
  onlyMainContent: true,
  includeSelectors: [],
  excludeSelectors: [],
  waitMs: 0,
  timeoutMs: 30_000,
  mobile: false,
  blockAds: true,
  parsePdf: true,
  attributes: [],
} as const;

function snapshotOptionArrays(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
): string[] {
  const value = snapshot?.[key];
  return Array.isArray(value) ? value.map(String) : [];
}

function nullableSnapshotNumber(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
): number | null {
  const value = snapshot?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function buildScrapeOptions(): Record<string, unknown> {
  return { ...DEFAULT_SCRAPE_OPTIONS };
}

function buildCrawlOptions(snapshot: Record<string, unknown> | null): Record<string, unknown> {
  const maxDepth = nullableSnapshotNumber(snapshot, "max_depth") ?? 2;
  const maxPages = nullableSnapshotNumber(snapshot, "max_pages") ?? 100;
  return {
    includePaths: snapshotOptionArrays(snapshot, "include_paths"),
    excludePaths: snapshotOptionArrays(snapshot, "exclude_paths"),
    maxPathDepth: maxDepth,
    maxDiscoveryDepth: maxDepth,
    limit: Math.min(Math.max(maxPages, 1), 1000),
    sitemap: "include",
    ignoreQueryParameters: false,
    allowedSubdomains: [],
    scrape: buildScrapeOptions(),
  };
}

function buildMapOptions(snapshot: Record<string, unknown> | null): Record<string, unknown> {
  const maxItems = nullableSnapshotNumber(snapshot, "max_items") ?? 5000;
  return {
    search: "",
    sitemap: "include",
    includeSubdomains: false,
    limit: Math.min(Math.max(maxItems, 1), 5000),
    timeoutMs: 30_000,
  };
}

export function buildRetainedOptions(
  operation: CutoverLegacyOperation,
  snapshot: Record<string, unknown> | null,
  urls: string[],
): Record<string, unknown> {
  if (operation === "batch_scrape") {
    return {
      legacyBatch: true,
      urls,
      scrape: buildScrapeOptions(),
    };
  }
  if (operation === "crawl") return buildCrawlOptions(snapshot);
  if (operation === "map") return buildMapOptions(snapshot);
  return buildScrapeOptions();
}

export function mapRunToJobState(run: CutoverRun, revisions: CutoverRevision[]): CutoverJobState {
  if (run.state === "failed") return "failed";
  if (run.state === "cancelled") return "cancelled";
  if (LEGACY_TERMINAL_RUN_STATES.has(run.state)) {
    const reviewable = revisions.some((revision) => revision.state === "ready_for_review");
    return reviewable ? "needs_review" : "completed";
  }
  return "queued";
}

export function mapRevisionToResultState(state: string): CutoverResultState {
  switch (state) {
    case "kept": return "indexed";
    case "ready_for_review": return "needs_review";
    case "discarded": return "rejected";
    case "expired": return "rejected";
    case "failed": return "failed";
    case "retrying": return "retrying";
    case "discovered": return "discovered";
    case "fetching":
    case "processing": return "processing";
    default: return "failed";
  }
}

function isRetryableJobState(state: CutoverJobState): boolean {
  return state === "failed" || state === "cancelled" || state === "needs_review";
}

function sourceUrlForRun(run: CutoverRun, config: CutoverConfig | undefined): string {
  if (run.inputUrls && run.inputUrls.length > 0) return run.inputUrls[0];
  if (config && config.seedUrls.length > 0) return config.seedUrls[0];
  throw new WebScrapeCutoverError("CUTOVER_SOURCE_URL_MISSING");
}

function jobOperationForRun(run: CutoverRun): CutoverJobOperation {
  if (run.operation === "batch_scrape") return "scrape";
  return run.operation;
}

function revisionsByRun(revisions: CutoverRevision[]): Map<string, CutoverRevision[]> {
  const byRun = new Map<string, CutoverRevision[]>();
  for (const revision of revisions) {
    const list = byRun.get(revision.runId) ?? [];
    list.push(revision);
    byRun.set(revision.runId, list);
  }
  return byRun;
}

function sourceConflictActorId(
  keep: CutoverItem,
  configById: Map<string, CutoverConfig>,
  runById: Map<string, CutoverRun>,
  revisions: CutoverRevision[],
): string {
  const createdBy = configById.get(keep.configId)?.createdBy;
  if (createdBy) return createdBy;
  const runId = revisions.find((revision) => revision.itemId === keep.id)?.runId;
  const triggerActorId = runId ? runById.get(runId)?.triggerActorId : undefined;
  if (triggerActorId) return triggerActorId;
  throw new WebScrapeCutoverError("CUTOVER_SOURCE_CONFLICT_ACTOR_MISSING");
}

function resolveJobCreatedBy(config: CutoverConfig | undefined, run: CutoverRun): string {
  const createdBy = config?.createdBy;
  if (createdBy) return createdBy;
  const triggerActorId = run.triggerActorId;
  if (triggerActorId) return triggerActorId;
  // web_scrape_jobs.created_by is NOT NULL and references profiles(id), so a
  // scheduled run with a cleared config and no trigger actor must fail loudly
  // rather than write an FK-violating zero UUID.
  throw new WebScrapeCutoverError("CUTOVER_JOB_ACTOR_MISSING");
}

export async function runWebScrapeCutover(command: CutoverCommand): Promise<CutoverReport> {
  const store = getStore();
  switch (command) {
    case "status": return runStatus(store);
    case "prepare": return runPrepare(store);
    case "finalize": return runFinalize(store);
  }
}

async function runStatus(store: WebScrapeCutoverStore): Promise<CutoverReport> {
  const [configs, runs, items, revisions, jobs, knowledgeSources, knowledgeRevisions, indexedDocs, activeRuns, scheduledConfigs] = await Promise.all([
    store.listConfigs(),
    store.listRuns(),
    store.listItems(),
    store.listRevisions(),
    store.listJobs(),
    store.listKnowledgeSources(),
    store.listKnowledgeRevisions(),
    store.listIndexedDocuments(),
    store.listActiveRuns(),
    store.listScheduledConfigs(),
  ]);

  const blockers: CutoverBlocker[] = [];
  if (activeRuns.length > 0) blockers.push({ code: "CUTOVER_ACTIVE_WORK_BLOCKED", count: activeRuns.length });
  if (scheduledConfigs.length > 0) blockers.push({ code: "CUTOVER_SCHEDULED_CONFIGS", count: scheduledConfigs.length });

  const unlinkedRuns = runs.filter((run) => run.jobId === null);
  const snapshotsRemaining = runs.filter((run) => run.configSnapshot !== null);

  return buildReport({
    store,
    configs,
    runs,
    items,
    revisions,
    jobs,
    knowledgeSources,
    knowledgeRevisions,
    indexedDocs,
    blockers: blockers.concat(
      unlinkedRuns.length > 0 ? [{ code: "CUTOVER_UNLINKED_RUNS", count: unlinkedRuns.length }] : [],
      snapshotsRemaining.length > 0 ? [{ code: "CUTOVER_CONFIG_SNAPSHOT_RETAINED", count: snapshotsRemaining.length }] : [],
    ),
  });
}

async function runPrepare(store: WebScrapeCutoverStore): Promise<CutoverReport> {
  const acquired = await store.acquireAdvisoryLock();
  if (!acquired) throw new WebScrapeCutoverError("CUTOVER_ADVISORY_LOCK_HELD");
  try {
    const [activeRuns, scheduledConfigs] = await Promise.all([
      store.listActiveRuns(),
      store.listScheduledConfigs(),
    ]);
    const blockers: CutoverBlocker[] = [];
    if (activeRuns.length > 0) blockers.push({ code: "CUTOVER_ACTIVE_WORK_BLOCKED", count: activeRuns.length });
    if (scheduledConfigs.length > 0) blockers.push({ code: "CUTOVER_SCHEDULED_CONFIGS", count: scheduledConfigs.length });
    if (blockers.length > 0) {
      throw new WebScrapeCutoverError(blockers[0].code, blockers);
    }

    const [configs, runs, items, revisions, knowledgeSources, knowledgeRevisions, indexedDocs] = await Promise.all([
      store.listConfigs(),
      store.listRuns(),
      store.listItems(),
      store.listRevisions(),
      store.listKnowledgeSources(),
      store.listKnowledgeRevisions(),
      store.listIndexedDocuments(),
    ]);
    const configById = new Map(configs.map((config) => [config.id, config]));
    const revisionsForRun = revisionsByRun(revisions);

    // 2-7: one deterministic job per historical run, linked as attempt 1.
    for (const run of runs) {
      const config = run.configId ? configById.get(run.configId) : undefined;
      const jobState = mapRunToJobState(run, revisionsForRun.get(run.id) ?? []);
      const operation = jobOperationForRun(run);
      const sourceUrl = sourceUrlForRun(run, config);
      const retryable = isRetryableJobState(jobState);
      const job: CutoverJob = {
        id: run.id,
        institutionId: run.institutionId,
        createdBy: resolveJobCreatedBy(config, run),
        operation,
        sourceUrl,
        state: jobState,
        requestOptions: retryable
          ? buildRetainedOptions(run.operation, run.configSnapshot, run.inputUrls ?? [])
          : null,
        optionsPurgedAt: retryable ? null : new Date().toISOString(),
        attemptCount: 1,
      };
      await store.insertJob(job);
      await store.linkRunAsAttempt({ runId: run.id, institutionId: run.institutionId, jobId: job.id });
      await store.clearRunConfigSnapshot({ runId: run.id, institutionId: run.institutionId });
      await store.sanitizeRunAudit({ runId: run.id, institutionId: run.institutionId });
    }

    // 5, 10: backfill results and re-key page identity to (institution_id, canonical_url).
    const runById = new Map(runs.map((run) => [run.id, run]));
    for (const revision of revisions) {
      const run = runById.get(revision.runId);
      if (!run) continue;
      const isDiscovery = run.operation === "map";
      const resultState = isDiscovery ? "discovered" : mapRevisionToResultState(revision.state);
      const resultKind = isDiscovery ? "discovery" : "content";
      await store.backfillResult({
        revisionId: revision.id,
        institutionId: revision.institutionId,
        jobId: run.id,
        attemptId: run.id,
        resultKind,
        resultState,
        knowledgeSourceId: revision.knowledgeSourceId ?? null,
      });
    }

    const itemsByKey = new Map<string, CutoverItem[]>();
    for (const item of items) {
      const key = `${item.institutionId}:${item.canonicalUrl}`;
      const list = itemsByKey.get(key) ?? [];
      list.push(item);
      itemsByKey.set(key, list);
    }
    for (const [, group] of itemsByKey) {
      if (group.length < 2) continue;
      const sorted = [...group].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
      const keep = sorted[0];
      const moved = sorted.slice(1);
      const movedRevisionIds = revisions
        .filter((revision) => moved.some((item) => item.id === revision.itemId))
        .map((revision) => revision.id);
      await store.rekeyItem({
        keepItemId: keep.id,
        institutionId: keep.institutionId,
        canonicalUrl: keep.canonicalUrl,
        movedRevisionIds,
      });
      await store.recordSourceConflict({
        institutionId: keep.institutionId,
        canonicalUrl: keep.canonicalUrl,
        itemIds: moved.map((item) => item.id),
        actorId: sourceConflictActorId(keep, configById, runById, revisions),
        result: "failure",
      });
    }

    // 10: report the cumulative number of recorded source conflicts. The audit
    // trail persists even after rekeyItem removes the duplicate page rows, so
    // this is a stable statement about the store state across re-prepares.
    const sourceConflicts = await store.countRecordedSourceConflicts();

    // 8-9: backfill indexed_revision_id and guarantee immutable approved bytes.
    const missingSnapshots: string[] = [];
    for (const source of knowledgeSources) {
      const indexedRevisionId = source.activeRevisionId ?? source.indexedRevisionId;
      if (!indexedRevisionId) continue;
      if (source.indexedRevisionId !== indexedRevisionId) {
        await store.setIndexedRevision({
          sourceId: source.id,
          institutionId: source.institutionId,
          revisionId: indexedRevisionId,
        });
      }
      const doc = indexedDocs.find((candidate) =>
        candidate.sourceId === source.id
        && candidate.revisionId === indexedRevisionId
        && candidate.institutionId === source.institutionId);
      if (doc && doc.artifactBucket && doc.artifactStorageKey && doc.artifactChecksum) continue;
      const snapshot = await snapshotImmutableBytes(store, source);
      if (!snapshot) {
        missingSnapshots.push(`${source.institutionId}:${source.id}`);
        continue;
      }
      await store.snapshotIndexedBytes({
        institutionId: source.institutionId,
        sourceId: source.id,
        revisionId: indexedRevisionId,
        artifactBucket: "knowledge-files",
        artifactStorageKey: snapshot.storageKey,
        artifactMediaType: snapshot.mediaType,
        artifactChecksum: snapshot.checksum,
      });
    }
    if (missingSnapshots.length > 0) {
      blockers.push({ code: "WEB_SCRAPE_SNAPSHOT_MISSING", count: missingSnapshots.length });
    }

    // 11: scan storage for a serialized configuration snapshot.
    const serializedSnapshots = await countSerializedConfigSnapshots(store);
    if (serializedSnapshots > 0) {
      blockers.push({ code: "WEB_SCRAPE_CONFIG_SNAPSHOT_IN_STORAGE", count: serializedSnapshots });
    }

    // 11: scrub creation idempotency checksums for already completed jobs.
    const jobsAfter = await store.listJobs();
    for (const job of jobsAfter) {
      if (job.state !== "completed") continue;
      await store.scrubJobIdempotencyChecksum({ institutionId: job.institutionId, jobId: job.id });
    }

    const [finalConfigs, finalRuns, finalItems, finalRevisions, finalJobs, finalKnowledgeSources, finalIndexedDocs] = await Promise.all([
      store.listConfigs(),
      store.listRuns(),
      store.listItems(),
      store.listRevisions(),
      store.listJobs(),
      store.listKnowledgeSources(),
      store.listIndexedDocuments(),
    ]);

    const unlinkedRuns = finalRuns.filter((run) => run.jobId === null);
    const snapshotsRemaining = finalRuns.filter((run) => run.configSnapshot !== null);
    const allBlockers = blockers.concat(
      unlinkedRuns.length > 0 ? [{ code: "CUTOVER_UNLINKED_RUNS", count: unlinkedRuns.length }] : [],
      snapshotsRemaining.length > 0 ? [{ code: "CUTOVER_CONFIG_SNAPSHOT_RETAINED", count: snapshotsRemaining.length }] : [],
    );

    // 9: report the cumulative number of immutable cutover snapshots present
    // (knowledge-files artifacts under the cutover/ key), a stable statement
    // about the store state rather than a count of this run's writes.
    const snapshotBytesStored = finalIndexedDocs.filter((doc) =>
      doc.artifactBucket === "knowledge-files"
      && doc.artifactStorageKey !== null
      && doc.artifactStorageKey.startsWith("cutover/")).length;

    return buildReport({
      store,
      configs: finalConfigs,
      runs: finalRuns,
      items: finalItems,
      revisions: finalRevisions,
      jobs: finalJobs,
      knowledgeSources: finalKnowledgeSources,
      knowledgeRevisions,
      indexedDocs: finalIndexedDocs,
      blockers: allBlockers,
      extraTargets: { snapshotBytesStored, sourceConflicts },
    });
  } finally {
    await store.releaseAdvisoryLock();
  }
}

async function runFinalize(store: WebScrapeCutoverStore): Promise<CutoverReport> {
  const [probe, unlinkedRuns, snapshotsRemaining, runs, jobs] = await Promise.all([
    store.finalizeProbe(),
    store.countUnlinkedRuns(),
    store.countConfigSnapshotsRemaining(),
    store.listRuns(),
    store.listJobs(),
  ]);

  const blockers: CutoverBlocker[] = [];
  if (probe.legacyModelPresent) blockers.push({ code: "CUTOVER_LEGACY_MODEL_PRESENT", count: 1 });
  if (probe.schedulerPresent) blockers.push({ code: "CUTOVER_SCHEDULER_PRESENT", count: 1 });
  if (unlinkedRuns > 0) blockers.push({ code: "CUTOVER_UNLINKED_RUNS", count: unlinkedRuns });
  if (snapshotsRemaining > 0) blockers.push({ code: "CUTOVER_CONFIG_SNAPSHOT_RETAINED", count: snapshotsRemaining });

  return buildReport({
    store,
    configs: [],
    runs,
    items: [],
    revisions: [],
    jobs,
    knowledgeSources: [],
    knowledgeRevisions: [],
    indexedDocs: [],
    blockers,
  });
}

async function snapshotImmutableBytes(
  store: WebScrapeCutoverStore,
  source: CutoverKnowledgeSource,
): Promise<{ storageKey: string; mediaType: string; checksum: string } | null> {
  if (source.kind === "file") return null;
  if (source.kind === "text") {
    if (!source.contentText) return null;
    const bytes = new TextEncoder().encode(source.contentText);
    const checksum = sha256Hex(source.contentText);
    const storageKey = `cutover/${source.institutionId}/${source.id}/approved.md`;
    const storedChecksum = await store.writeStorageObject({
      bucket: "knowledge-files",
      key: storageKey,
      bytes,
      mediaType: "text/markdown",
    });
    if (storedChecksum !== checksum) return null;
    return { storageKey, mediaType: "text/markdown", checksum };
  }
  if (source.kind === "url") {
    const fetched = await store.fetchPublicUrl({ url: source.sourceUrl });
    if (!fetched) return null;
    const storageKey = `cutover/${source.institutionId}/${source.id}/approved.${extensionForMediaType(fetched.mediaType)}`;
    const storedChecksum = await store.writeStorageObject({
      bucket: "knowledge-files",
      key: storageKey,
      bytes: fetched.bytes,
      mediaType: fetched.mediaType,
    });
    if (storedChecksum !== fetched.checksum) return null;
    return { storageKey, mediaType: fetched.mediaType, checksum: fetched.checksum };
  }
  return null;
}

function extensionForMediaType(mediaType: string): string {
  if (mediaType.includes("markdown")) return "md";
  if (mediaType.includes("html")) return "html";
  if (mediaType.includes("pdf")) return "pdf";
  if (mediaType.includes("json")) return "json";
  return "txt";
}

async function countSerializedConfigSnapshots(store: WebScrapeCutoverStore): Promise<number> {
  const buckets = ["web-scrape-files", "knowledge-files"];
  let matches = 0;
  for (const bucket of buckets) {
    const objects = await store.listStorageObjects(bucket);
    for (const object of objects) {
      if (isSerializedConfigSnapshot(object.bytes)) matches += 1;
    }
  }
  return matches;
}

function isSerializedConfigSnapshot(bytes: Uint8Array): boolean {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return typeof record.name === "string"
      && (record.operation === "scrape" || record.operation === "batch_scrape" || record.operation === "map" || record.operation === "crawl")
      && Array.isArray(record.seed_urls);
  } catch {
    return false;
  }
}

function buildReport(input: {
  store: WebScrapeCutoverStore;
  configs: CutoverConfig[];
  runs: CutoverRun[];
  items: CutoverItem[];
  revisions: CutoverRevision[];
  jobs: CutoverJob[];
  knowledgeSources: CutoverKnowledgeSource[];
  knowledgeRevisions: CutoverKnowledgeRevision[];
  indexedDocs: CutoverIndexedDocument[];
  blockers: CutoverBlocker[];
  extraTargets?: Record<string, number>;
}): CutoverReport {
  const sourceCounts: Record<string, number> = {
    configs: input.configs.length,
    runs: input.runs.length,
    items: input.items.length,
    revisions: input.revisions.length,
    knowledgeSources: input.knowledgeSources.length,
    knowledgeRevisions: input.knowledgeRevisions.length,
    indexedDocuments: input.indexedDocs.length,
  };

  const runsLinked = input.runs.filter((run) => run.jobId !== null).length;
  const resultsBackfilled = input.revisions.filter((revision) => revision.jobId !== null).length;
  const indexedBackfilled = input.knowledgeSources.filter((source) => source.indexedRevisionId !== null).length;
  const optionsPurged = input.jobs.filter((job) => job.optionsPurgedAt !== null).length;

  const targetCounts: Record<string, number> = {
    jobs: input.jobs.length,
    runsLinked,
    resultsBackfilled,
    indexedRevisionsBackfilled: indexedBackfilled,
    optionsPurged,
    ...(input.extraTargets ?? {}),
  };

  const resultChecksums = input.revisions.map((revision) => revision.normalizedChecksum);
  const artifactChecksums = input.indexedDocs.map((doc) => doc.artifactChecksum);
  const retainedOptionBodies = input.jobs
    .filter((job) => job.requestOptions !== null)
    .map((job) => JSON.stringify(job.requestOptions));

  const checksumAggregates: Record<string, string> = {
    resultChecksums: checksumAggregate(resultChecksums),
    artifactChecksums: checksumAggregate(artifactChecksums),
    retainedOptions: checksumAggregate(retainedOptionBodies),
  };

  const readyForCleanup = input.blockers.every((blocker) => blocker.count === 0)
    && runsLinked === input.runs.length
    && input.runs.every((run) => run.configSnapshot === null);

  return {
    sourceCounts,
    targetCounts,
    checksumAggregates,
    blockers: input.blockers,
    readyForCleanup,
  };
}
