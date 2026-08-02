import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  runWebScrapeCutover,
  setWebScrapeCutoverStore,
  WebScrapeCutoverError,
  type CutoverConfig,
  type CutoverIndexedDocument,
  type CutoverItem,
  type CutoverJob,
  type CutoverKnowledgeRevision,
  type CutoverKnowledgeSource,
  type CutoverReport,
  type CutoverRevision,
  type CutoverRun,
  type WebScrapeCutoverStore,
} from "@/lib/web-scraping/cutover";

const INST_A = "10000000-0000-4000-8000-000000000001";
const INST_B = "10000000-0000-4000-8000-000000000002";
const ADMIN = "20000000-0000-4000-8000-000000000001";

const ACTIVE_STATES = new Set([
  "queued", "claiming", "submitted", "acquiring", "processing", "cancelling",
]);

const checksumOf = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

class FakeCutoverStore implements WebScrapeCutoverStore {
  configs: CutoverConfig[] = [];
  runs: CutoverRun[] = [];
  items: CutoverItem[] = [];
  revisions: CutoverRevision[] = [];
  jobs: CutoverJob[] = [];
  knowledgeSources: CutoverKnowledgeSource[] = [];
  knowledgeRevisions: CutoverKnowledgeRevision[] = [];
  indexedDocuments: CutoverIndexedDocument[] = [];
  results: Array<{
    revisionId: string;
    institutionId: string;
    jobId: string;
    attemptId: string;
    resultKind: "content" | "discovery";
    resultState: string;
    knowledgeSourceId: string | null;
  }> = [];
  snapshots: Array<{
    institutionId: string;
    sourceId: string;
    revisionId: string;
    artifactBucket: string;
    artifactStorageKey: string;
    artifactMediaType: string;
    artifactChecksum: string;
  }> = [];
  conflicts: Array<{ institutionId: string; canonicalUrl: string; itemIds: string[]; actorId: string; result: "success" | "failure" | "unknown" }> = [];
  knownActors = new Set<string>();
  scrubbed: Array<{ institutionId: string; jobId: string }> = [];
  sanitizedAudits: Array<{ runId: string; institutionId: string }> = [];
  storage = new Map<string, Map<string, Uint8Array>>();
  advisoryLockHeld = false;
  finalizedProbe = { legacyModelPresent: false, schedulerPresent: false };
  fetchResponses = new Map<string, { bytes: Uint8Array; mediaType: string }>();
  private snapshotDocCounter = 0;

  private bucket(name: string): Map<string, Uint8Array> {
    let bucket = this.storage.get(name);
    if (!bucket) {
      bucket = new Map();
      this.storage.set(name, bucket);
    }
    return bucket;
  }

  async acquireAdvisoryLock(): Promise<boolean> {
    if (this.advisoryLockHeld) return false;
    this.advisoryLockHeld = true;
    return true;
  }
  async releaseAdvisoryLock(): Promise<void> {
    this.advisoryLockHeld = false;
  }
  async listActiveRuns(): Promise<CutoverRun[]> {
    return this.runs.filter((run) => ACTIVE_STATES.has(run.state));
  }
  async listScheduledConfigs(): Promise<CutoverConfig[]> {
    return this.configs.filter((config) => Boolean(config.scheduleCron));
  }
  async listConfigs(): Promise<CutoverConfig[]> {
    return [...this.configs];
  }
  async listRuns(): Promise<CutoverRun[]> {
    return [...this.runs];
  }
  async listItems(): Promise<CutoverItem[]> {
    return [...this.items];
  }
  async listRevisions(): Promise<CutoverRevision[]> {
    return [...this.revisions];
  }
  async listJobs(): Promise<CutoverJob[]> {
    return [...this.jobs];
  }
  async listKnowledgeSources(): Promise<CutoverKnowledgeSource[]> {
    return [...this.knowledgeSources];
  }
  async listKnowledgeRevisions(): Promise<CutoverKnowledgeRevision[]> {
    return [...this.knowledgeRevisions];
  }
  async listIndexedDocuments(): Promise<CutoverIndexedDocument[]> {
    return [...this.indexedDocuments];
  }
  async insertJob(input: CutoverJob): Promise<"created" | "exists"> {
    // Mirror the real store's schema: created_by is NOT NULL and references
    // public.profiles(id), so an unknown actor (e.g. the zero UUID fallback)
    // must be rejected like the real FK would.
    if (!this.knownActors.has(input.createdBy)) {
      throw new Error(`web_scrape_jobs FK violation: created_by ${input.createdBy} is not a real profile`);
    }
    // Mirror `.upsert(..., { onConflict: "id", ignoreDuplicates: true })`: a
    // repeated deterministic id is left untouched (ON CONFLICT DO NOTHING) and
    // reports "exists", so a second prepare is a no-op and cannot overwrite the
    // retained request_options derived from the first run's config_snapshot.
    const existing = this.jobs.find((job) => job.id === input.id);
    if (existing) {
      return "exists";
    }
    this.jobs.push({ ...input });
    return "created";
  }
  async linkRunAsAttempt(input: { runId: string; institutionId: string; jobId: string }): Promise<void> {
    const run = this.runs.find((candidate) => candidate.id === input.runId);
    if (run) {
      run.jobId = input.jobId;
      run.attempt = 1;
    }
  }
  async clearRunConfigSnapshot(input: { runId: string; institutionId: string }): Promise<void> {
    const run = this.runs.find((candidate) => candidate.id === input.runId);
    if (run) run.configSnapshot = null;
  }
  async backfillResult(input: {
    revisionId: string;
    institutionId: string;
    jobId: string;
    attemptId: string;
    resultKind: "content" | "discovery";
    resultState: string;
    knowledgeSourceId: string | null;
  }): Promise<void> {
    const existing = this.results.find((candidate) => candidate.revisionId === input.revisionId);
    if (existing) {
      existing.jobId = input.jobId;
      existing.attemptId = input.attemptId;
      existing.resultKind = input.resultKind;
      existing.resultState = input.resultState;
      existing.knowledgeSourceId = input.knowledgeSourceId;
    } else {
      this.results.push({ ...input });
    }
    const revision = this.revisions.find((candidate) => candidate.id === input.revisionId);
    if (revision) revision.jobId = input.jobId;
  }
  async rekeyItem(input: { keepItemId: string; institutionId: string; canonicalUrl: string; movedRevisionIds: string[] }): Promise<void> {
    for (const revision of this.revisions) {
      if (input.movedRevisionIds.includes(revision.id)) revision.itemId = input.keepItemId;
    }
    // Mirror the real store: the now-empty duplicate page rows are removed.
    this.items = this.items.filter(
      (itemRow) =>
        !(itemRow.institutionId === input.institutionId
          && itemRow.canonicalUrl === input.canonicalUrl
          && itemRow.id !== input.keepItemId),
    );
  }
  async recordSourceConflict(input: { institutionId: string; canonicalUrl: string; itemIds: string[]; actorId: string; result: "success" | "failure" | "unknown" }): Promise<void> {
    if (!["success", "failure", "unknown"].includes(input.result)) {
      throw new Error(`audit_events CHECK violation: result ${input.result}`);
    }
    if (!this.knownActors.has(input.actorId)) {
      throw new Error(`audit_events FK violation: actor_id ${input.actorId}`);
    }
    this.conflicts.push({ ...input });
  }
  async countRecordedSourceConflicts(): Promise<number> {
    return this.conflicts.length;
  }
  async setIndexedRevision(input: { sourceId: string; institutionId: string; revisionId: string }): Promise<void> {
    const source = this.knowledgeSources.find((candidate) => candidate.id === input.sourceId);
    if (source) source.indexedRevisionId = input.revisionId;
  }
  async snapshotIndexedBytes(input: {
    institutionId: string;
    sourceId: string;
    revisionId: string;
    artifactBucket: string;
    artifactStorageKey: string;
    artifactMediaType: string;
    artifactChecksum: string;
  }): Promise<void> {
    this.snapshots.push({ ...input });
    // Mirror the real store: the artifact row is inserted or refreshed so
    // later listIndexedDocuments reads see the snapshot as a present artifact.
    const existing = this.indexedDocuments.find((document) => document.revisionId === input.revisionId);
    if (existing) {
      existing.artifactBucket = input.artifactBucket;
      existing.artifactStorageKey = input.artifactStorageKey;
      existing.artifactMediaType = input.artifactMediaType;
      existing.artifactChecksum = input.artifactChecksum;
      return;
    }
    this.indexedDocuments.push({
      id: `b0000000-0000-4000-8000-${(++this.snapshotDocCounter).toString(16).padStart(12, "0")}`,
      institutionId: input.institutionId,
      sourceId: input.sourceId,
      revisionId: input.revisionId,
      contentChecksum: input.artifactChecksum,
      artifactBucket: input.artifactBucket,
      artifactStorageKey: input.artifactStorageKey,
      artifactMediaType: input.artifactMediaType,
      artifactChecksum: input.artifactChecksum,
    });
  }
  async scrubJobIdempotencyChecksum(input: { institutionId: string; jobId: string }): Promise<void> {
    this.scrubbed.push({ ...input });
  }
  async sanitizeRunAudit(input: { runId: string; institutionId: string }): Promise<void> {
    this.sanitizedAudits.push({ ...input });
  }
  async readStorageObject(input: { bucket: string; key: string }): Promise<{ bytes: Uint8Array; checksum: string } | null> {
    const bytes = this.bucket(input.bucket).get(input.key);
    if (!bytes) return null;
    return { bytes, checksum: checksumOf(bytes) };
  }
  async writeStorageObject(input: { bucket: string; key: string; bytes: Uint8Array; mediaType: string }): Promise<string> {
    this.bucket(input.bucket).set(input.key, input.bytes);
    return checksumOf(input.bytes);
  }
  async fetchPublicUrl(input: { url: string }): Promise<{ bytes: Uint8Array; checksum: string; mediaType: string } | null> {
    const response = this.fetchResponses.get(input.url);
    if (!response) return null;
    return { bytes: response.bytes, checksum: checksumOf(response.bytes), mediaType: response.mediaType };
  }
  async listStorageObjects(bucket: string): Promise<Array<{ key: string; bytes: Uint8Array }>> {
    return [...this.bucket(bucket).entries()].map(([key, bytes]) => ({ key, bytes }));
  }
  async finalizeProbe(): Promise<{ legacyModelPresent: boolean; schedulerPresent: boolean }> {
    return { ...this.finalizedProbe };
  }
  async countUnlinkedRuns(): Promise<number> {
    return this.runs.filter((run) => run.jobId === null).length;
  }
  async countConfigSnapshotsRemaining(): Promise<number> {
    return this.runs.filter((run) => run.configSnapshot !== null).length;
  }
}

function config(overrides: Partial<CutoverConfig> = {}): CutoverConfig {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    operation: "scrape",
    seedUrls: ["https://example.go.id/seed"],
    scheduleCron: null,
    state: "active",
    createdBy: ADMIN,
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function run(overrides: Partial<CutoverRun> = {}): CutoverRun {
  return {
    id: "40000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    configId: "30000000-0000-4000-8000-000000000001",
    configSnapshot: {
      name: "Config",
      operation: "scrape",
      seed_urls: ["https://example.go.id/seed"],
      allowed_domains: ["example.go.id"],
      include_paths: [],
      exclude_paths: [],
      max_pages: null,
      max_depth: null,
      max_items: null,
      max_document_bytes: 20971520,
      timezone: "UTC",
    },
    operation: "scrape",
    trigger: "manual",
    triggerActorId: ADMIN,
    state: "completed",
    inputUrls: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    counts: {},
    failureCode: null,
    failureSummary: null,
    attempt: 1,
    createdAt: "2026-07-01T00:00:00.000Z",
    jobId: null,
    ...overrides,
  };
}

function item(overrides: Partial<CutoverItem> = {}): CutoverItem {
  return {
    id: "50000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    configId: "30000000-0000-4000-8000-000000000001",
    canonicalUrl: "https://example.go.id/seed",
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function revision(overrides: Partial<CutoverRevision> = {}): CutoverRevision {
  return {
    id: "60000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    itemId: "50000000-0000-4000-8000-000000000001",
    runId: "40000000-0000-4000-8000-000000000001",
    canonicalUrl: "https://example.go.id/seed",
    state: "kept",
    rawChecksum: "a".repeat(64),
    normalizedChecksum: "b".repeat(64),
    originalStorageKey: "original.md",
    normalizedStorageKey: "normalized.md",
    promotedRevisionId: null,
    knowledgeSourceId: null,
    jobId: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function knowledgeSource(overrides: Partial<CutoverKnowledgeSource> = {}): CutoverKnowledgeSource {
  return {
    id: "70000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    kind: "file",
    sourceUrl: "https://example.go.id/source",
    status: "ready",
    contentText: null,
    activeRevisionId: "80000000-0000-4000-8000-000000000001",
    indexedRevisionId: null,
    servingState: "serving",
    ...overrides,
  };
}

type SeedLegacyWebScrapeFixture = {
  configurations?: Partial<CutoverConfig>[];
  runs?: Partial<CutoverRun>[];
  items?: Partial<CutoverItem>[];
  revisions?: Partial<CutoverRevision>[];
  knowledgeSources?: Partial<CutoverKnowledgeSource>[];
  knowledgeRevisions?: Partial<CutoverKnowledgeRevision>[];
  indexedDocuments?: Partial<CutoverIndexedDocument>[];
  fetchResponses?: Record<string, { bytes: Uint8Array; mediaType: string }>;
};

function seedLegacyWebScrapeFixture(input: SeedLegacyWebScrapeFixture = {}): FakeCutoverStore {
  const store = new FakeCutoverStore();
  store.configs = (input.configurations ?? []).map(config);
  store.runs = (input.runs ?? []).map(run);
  store.items = (input.items ?? []).map(item);
  store.revisions = (input.revisions ?? []).map(revision);
  store.knowledgeSources = (input.knowledgeSources ?? []).map(knowledgeSource);
  store.knowledgeRevisions = (input.knowledgeRevisions ?? []).map((revisionRow) => ({
    id: "90000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    sourceId: "70000000-0000-4000-8000-000000000001",
    status: "ready",
    servingState: "serving",
    contentChecksum: "b".repeat(64),
    ...revisionRow,
  }));
  store.indexedDocuments = (input.indexedDocuments ?? []).map((document) => ({
    id: "a0000000-0000-4000-8000-000000000001",
    institutionId: INST_A,
    sourceId: "70000000-0000-4000-8000-000000000001",
    revisionId: "80000000-0000-4000-8000-000000000001",
    contentChecksum: "b".repeat(64),
    artifactBucket: "knowledge-files",
    artifactStorageKey: "file/storage.md",
    artifactMediaType: "text/markdown",
    artifactChecksum: "b".repeat(64),
    ...document,
  }));
  for (const [url, response] of Object.entries(input.fetchResponses ?? {})) {
    store.fetchResponses.set(url, response);
  }
  for (const configRow of store.configs) store.knownActors.add(configRow.createdBy);
  for (const runRow of store.runs) {
    if (runRow.triggerActorId) store.knownActors.add(runRow.triggerActorId);
  }
  store.knownActors.add(ADMIN);
  return store;
}

function releaseLegacyLease(store: FakeCutoverStore, runId: string): void {
  const target = store.runs.find((candidate) => candidate.id === runId);
  if (!target) throw new Error(`No such legacy run: ${runId}`);
  target.state = "cancelled";
  target.leaseOwner = null;
  target.leaseExpiresAt = null;
}

function seedFullFixture(): FakeCutoverStore {
  const dupUrl = "https://example.go.id/dup";
  return seedLegacyWebScrapeFixture({
    configurations: [
      config({ id: "30000000-0000-4000-8000-000000000010", seedUrls: ["https://example.go.id/noruns"] }),
      config({ id: "30000000-0000-4000-8000-000000000011", seedUrls: [dupUrl] }),
      config({ id: "30000000-0000-4000-8000-000000000012", seedUrls: [dupUrl] }),
      config({ id: "30000000-0000-4000-8000-000000000013", operation: "batch_scrape", seedUrls: ["https://example.go.id/batch"] }),
      config({ id: "30000000-0000-4000-8000-000000000014", operation: "map", seedUrls: ["https://example.go.id/map"] }),
      config({ id: "30000000-0000-4000-8000-000000000015", operation: "crawl", seedUrls: ["https://example.go.id/crawl"] }),
    ],
    runs: [
      run({
        id: "40000000-0000-4000-8000-000000000011",
        configId: "30000000-0000-4000-8000-000000000011",
        state: "completed",
        configSnapshot: { operation: "scrape", seed_urls: [dupUrl], name: "Dup1" },
      }),
      run({
        id: "40000000-0000-4000-8000-000000000012",
        configId: "30000000-0000-4000-8000-000000000015",
        operation: "crawl",
        state: "completed_with_errors",
        configSnapshot: { operation: "crawl", seed_urls: ["https://example.go.id/crawl"], name: "Crawl" },
      }),
      run({
        id: "40000000-0000-4000-8000-000000000013",
        configId: "30000000-0000-4000-8000-000000000012",
        state: "failed",
        configSnapshot: { operation: "scrape", seed_urls: [dupUrl], name: "Dup2" },
      }),
      run({
        id: "40000000-0000-4000-8000-000000000014",
        configId: "30000000-0000-4000-8000-000000000013",
        operation: "batch_scrape",
        state: "cancelled",
        inputUrls: ["https://example.go.id/batch/a", "https://example.go.id/batch/b"],
        configSnapshot: { operation: "batch_scrape", seed_urls: ["https://example.go.id/batch"], name: "Batch" },
      }),
      run({
        id: "40000000-0000-4000-8000-000000000015",
        configId: "30000000-0000-4000-8000-000000000014",
        operation: "map",
        state: "completed",
        configSnapshot: { operation: "map", seed_urls: ["https://example.go.id/map"], name: "Map" },
      }),
      run({
        id: "40000000-0000-4000-8000-000000000016",
        configId: "30000000-0000-4000-8000-000000000015",
        operation: "crawl",
        state: "processing",
        leaseOwner: "worker-1",
        leaseExpiresAt: "2099-01-01T00:00:00.000Z",
        configSnapshot: { operation: "crawl", seed_urls: ["https://example.go.id/crawl"], name: "CrawlActive" },
      }),
      run({
        id: "40000000-0000-4000-8000-000000000017",
        institutionId: INST_B,
        configId: "30000000-0000-4000-8000-000000000015",
        state: "completed",
        configSnapshot: { operation: "crawl", seed_urls: ["https://example.go.id/crawl"], name: "CrawlB" },
      }),
    ],
    items: [
      item({ id: "50000000-0000-4000-8000-000000000011", configId: "30000000-0000-4000-8000-000000000011", canonicalUrl: dupUrl, createdAt: "2026-07-01T00:00:00.000Z" }),
      item({ id: "50000000-0000-4000-8000-000000000012", configId: "30000000-0000-4000-8000-000000000012", canonicalUrl: dupUrl, createdAt: "2026-07-02T00:00:00.000Z" }),
      item({ id: "50000000-0000-4000-8000-000000000013", configId: "30000000-0000-4000-8000-000000000013", canonicalUrl: "https://example.go.id/batch/a", createdAt: "2026-07-01T00:00:00.000Z" }),
      item({ id: "50000000-0000-4000-8000-000000000014", configId: "30000000-0000-4000-8000-000000000014", canonicalUrl: "https://example.go.id/map", createdAt: "2026-07-01T00:00:00.000Z" }),
      item({ id: "50000000-0000-4000-8000-000000000015", institutionId: INST_B, configId: "30000000-0000-4000-8000-000000000015", canonicalUrl: "https://example.go.id/crawl", createdAt: "2026-07-01T00:00:00.000Z" }),
    ],
    revisions: [
      revision({
        id: "60000000-0000-4000-8000-000000000011",
        itemId: "50000000-0000-4000-8000-000000000011",
        runId: "40000000-0000-4000-8000-000000000011",
        canonicalUrl: dupUrl,
        state: "kept",
        normalizedChecksum: "a".repeat(64),
        knowledgeSourceId: "70000000-0000-4000-8000-000000000001",
        promotedRevisionId: "80000000-0000-4000-8000-000000000001",
      }),
      revision({
        id: "60000000-0000-4000-8000-000000000012",
        itemId: "50000000-0000-4000-8000-000000000012",
        runId: "40000000-0000-4000-8000-000000000013",
        canonicalUrl: dupUrl,
        state: "discarded",
        normalizedChecksum: "c".repeat(64),
      }),
      revision({
        id: "60000000-0000-4000-8000-000000000013",
        itemId: "50000000-0000-4000-8000-000000000012",
        runId: "40000000-0000-4000-8000-000000000013",
        canonicalUrl: dupUrl,
        state: "failed",
        normalizedChecksum: null,
      }),
      revision({
        id: "60000000-0000-4000-8000-000000000014",
        itemId: "50000000-0000-4000-8000-000000000011",
        runId: "40000000-0000-4000-8000-000000000012",
        canonicalUrl: "https://example.go.id/crawl",
        state: "ready_for_review",
        normalizedChecksum: "d".repeat(64),
      }),
      revision({
        id: "60000000-0000-4000-8000-000000000015",
        itemId: "50000000-0000-4000-8000-000000000013",
        runId: "40000000-0000-4000-8000-000000000014",
        canonicalUrl: "https://example.go.id/batch/a",
        state: "retrying",
        normalizedChecksum: "e".repeat(64),
      }),
      revision({
        id: "60000000-0000-4000-8000-000000000016",
        itemId: "50000000-0000-4000-8000-000000000014",
        runId: "40000000-0000-4000-8000-000000000015",
        canonicalUrl: "https://example.go.id/map",
        state: "discovered",
        normalizedChecksum: null,
      }),
      revision({
        id: "60000000-0000-4000-8000-000000000017",
        institutionId: INST_B,
        itemId: "50000000-0000-4000-8000-000000000015",
        runId: "40000000-0000-4000-8000-000000000017",
        canonicalUrl: "https://example.go.id/crawl",
        state: "kept",
        normalizedChecksum: "f".repeat(64),
      }),
    ],
    knowledgeSources: [
      knowledgeSource({
        id: "70000000-0000-4000-8000-000000000001",
        kind: "web",
        sourceUrl: dupUrl,
        activeRevisionId: "80000000-0000-4000-8000-000000000001",
        servingState: "serving",
      }),
      knowledgeSource({
        id: "70000000-0000-4000-8000-000000000002",
        kind: "text",
        sourceUrl: "",
        contentText: "Approved legacy text body for snapshotting.",
        activeRevisionId: "80000000-0000-4000-8000-000000000002",
        servingState: "serving",
      }),
    ],
    knowledgeRevisions: [
      {
        id: "80000000-0000-4000-8000-000000000001",
        sourceId: "70000000-0000-4000-8000-000000000001",
        servingState: "serving",
        contentChecksum: "a".repeat(64),
      },
      {
        id: "80000000-0000-4000-8000-000000000002",
        sourceId: "70000000-0000-4000-8000-000000000002",
        servingState: "serving",
        contentChecksum: "9".repeat(64),
      },
    ],
    indexedDocuments: [
      {
        revisionId: "80000000-0000-4000-8000-000000000001",
        artifactBucket: "knowledge-files",
        artifactStorageKey: "web/normalized.md",
        artifactMediaType: "text/markdown",
        artifactChecksum: "a".repeat(64),
      },
    ],
  });
}

function jobStateById(store: FakeCutoverStore, id: string): CutoverJob | undefined {
  return store.jobs.find((job) => job.id === id);
}

function resultStateById(store: FakeCutoverStore, id: string): string | undefined {
  return store.results.find((result) => result.revisionId === id)?.resultState;
}

describe("runWebScrapeCutover prepare", () => {
  afterEach(() => {
    setWebScrapeCutoverStore(null);
  });

  it("blocks while any legacy run is active and refuses scheduled configs", async () => {
    const store = seedFullFixture();
    setWebScrapeCutoverStore(store);

    await expect(runWebScrapeCutover("prepare")).rejects.toMatchObject({
      code: "CUTOVER_ACTIVE_WORK_BLOCKED",
    });
    expect(store.jobs).toHaveLength(0);
  });

  it("reconciles one deterministic job per historical run with exact state/source/option mapping", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);

    const first = await runWebScrapeCutover("prepare");
    const second = await runWebScrapeCutover("prepare");
    expect(second).toEqual(first);
    expect(first.readyForCleanup).toBe(true);

    // One job per historical run, zero jobs for a configuration without runs.
    expect(store.jobs).toHaveLength(7);
    expect(store.jobs.some((job) => job.id === "40000000-0000-4000-8000-000000000011")).toBe(true);
    expect(store.jobs.every((job) => !job.sourceUrl.includes("noruns"))).toBe(true);

    // Completed kept run -> completed job with purged options.
    const completed = jobStateById(store, "40000000-0000-4000-8000-000000000011");
    expect(completed).toMatchObject({
      operation: "scrape",
      sourceUrl: "https://example.go.id/dup",
      state: "completed",
      requestOptions: null,
    });
    expect(completed?.optionsPurgedAt).not.toBeNull();

    // Reviewable run -> needs_review job with retained options.
    const reviewable = jobStateById(store, "40000000-0000-4000-8000-000000000012");
    expect(reviewable).toMatchObject({ state: "needs_review" });
    expect(reviewable?.requestOptions).not.toBeNull();

    // Failed run -> failed job with retained options.
    const failed = jobStateById(store, "40000000-0000-4000-8000-000000000013");
    expect(failed).toMatchObject({ state: "failed" });
    expect(failed?.requestOptions).not.toBeNull();

    // Batch scrape -> user-facing scrape with internal legacyBatch retained shape.
    const batch = jobStateById(store, "40000000-0000-4000-8000-000000000014");
    expect(batch).toMatchObject({ operation: "scrape", state: "cancelled", sourceUrl: "https://example.go.id/batch/a" });
    expect(batch?.requestOptions).toMatchObject({ legacyBatch: true, urls: ["https://example.go.id/batch/a", "https://example.go.id/batch/b"] });

    // Completed Map run -> completed job.
    const mapJob = jobStateById(store, "40000000-0000-4000-8000-000000000015");
    expect(mapJob).toMatchObject({ operation: "map", state: "completed" });
    expect(mapJob?.optionsPurgedAt).not.toBeNull();

    // Every run is linked as attempt 1 and every config snapshot is cleared.
    for (const historical of store.runs) {
      expect(historical.jobId).toBe(historical.id);
      expect(historical.attempt).toBe(1);
      expect(historical.configSnapshot).toBeNull();
    }
  });

  it("re-prepares on a populated store without throwing on the job primary key", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    // Retryable crawl run whose tuned snapshot must survive a re-prepare. The
    // first prepare derives limit/maxPathDepth from the snapshot's max_pages /
    // max_depth; once config_snapshot is cleared, a re-prepare recomputes from
    // null (the defaults), so preserving the first row is what keeps the report
    // byte-identical instead of clobbering the retained options.
    store.runs.push(run({
      id: "40000000-0000-4000-8000-000000000041",
      configId: "30000000-0000-4000-8000-000000000015",
      operation: "crawl",
      state: "failed",
      configSnapshot: {
        operation: "crawl",
        seed_urls: ["https://example.go.id/crawl"],
        name: "CrawlTuned",
        max_pages: 250,
        max_depth: 4,
      },
    }));
    setWebScrapeCutoverStore(store);

    const first = await runWebScrapeCutover("prepare");
    const jobCount = store.jobs.length;
    expect(jobCount).toBeGreaterThan(0);
    expect(jobStateById(store, "40000000-0000-4000-8000-000000000041")?.requestOptions).toMatchObject({
      maxPathDepth: 4,
      maxDiscoveryDepth: 4,
      limit: 250,
    });

    const second = await runWebScrapeCutover("prepare");
    expect(second).toEqual(first);
    expect(store.jobs).toHaveLength(jobCount);
    expect(jobStateById(store, "40000000-0000-4000-8000-000000000041")?.requestOptions).toMatchObject({
      maxPathDepth: 4,
      maxDiscoveryDepth: 4,
      limit: 250,
    });
  });

  it("rejects a run with no config creator and no trigger actor instead of writing a zero UUID", async () => {
    const store = seedLegacyWebScrapeFixture({
      runs: [
        run({
          id: "40000000-0000-4000-8000-000000000031",
          configId: null,
          triggerActorId: null,
          inputUrls: ["https://example.go.id/source"],
          state: "completed",
        }),
      ],
    });
    setWebScrapeCutoverStore(store);

    await expect(runWebScrapeCutover("prepare")).rejects.toMatchObject({
      code: "CUTOVER_JOB_ACTOR_MISSING",
    });
    expect(store.jobs).toHaveLength(0);
  });

  it("maps legacy revision states to the approved result vocabulary", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);
    await runWebScrapeCutover("prepare");

    expect(resultStateById(store, "60000000-0000-4000-8000-000000000011")).toBe("indexed");
    expect(resultStateById(store, "60000000-0000-4000-8000-000000000012")).toBe("rejected");
    expect(resultStateById(store, "60000000-0000-4000-8000-000000000013")).toBe("failed");
    expect(resultStateById(store, "60000000-0000-4000-8000-000000000014")).toBe("needs_review");
    expect(resultStateById(store, "60000000-0000-4000-8000-000000000015")).toBe("retrying");
    // Completed Map rows become discovery results.
    expect(resultStateById(store, "60000000-0000-4000-8000-000000000016")).toBe("discovered");
    const discovery = store.results.find((result) => result.revisionId === "60000000-0000-4000-8000-000000000016");
    expect(discovery?.resultKind).toBe("discovery");

    // Every result is linked to its run's job within the same tenant.
    for (const result of store.results) {
      const source = store.runs.find((candidate) => candidate.id === result.jobId);
      expect(source).toBeDefined();
      expect(source?.institutionId).toBe(result.institutionId);
    }
  });

  it("preserves promoted Knowledge links and never loses a checksum", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);
    const first = await runWebScrapeCutover("prepare");

    const promoted = store.results.find((result) => result.revisionId === "60000000-0000-4000-8000-000000000011");
    expect(promoted?.knowledgeSourceId).toBe("70000000-0000-4000-8000-000000000001");

    const source = store.knowledgeSources.find((candidate) => candidate.id === "70000000-0000-4000-8000-000000000001");
    expect(source?.indexedRevisionId).toBe("80000000-0000-4000-8000-000000000001");
    expect(source?.servingState).toBe("serving");

    const allChecksums = store.revisions
      .map((revisionRow) => revisionRow.normalizedChecksum)
      .filter((value): value is string => Boolean(value))
      .sort();
    const expectedAggregate = createHash("sha256").update(allChecksums.join("\n")).digest("hex");
    expect(first.checksumAggregates.resultChecksums).toBe(expectedAggregate);
    expect(secondPrepareAggregate(store)).toBe(first.checksumAggregates.resultChecksums);
  });

  it("never writes option bodies into the cutover report", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);
    const report = await runWebScrapeCutover("prepare");
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("legacyBatch");
    expect(serialized).not.toContain("https://example.go.id/batch/b");
    expect(serialized).not.toContain("onlyMainContent");
  });

  it("re-keys duplicate (institution_id, canonical_url) items to the oldest page and records conflicts", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);
    await runWebScrapeCutover("prepare");

    const kept = store.items.find((candidate) => candidate.id === "50000000-0000-4000-8000-000000000011");
    expect(kept).toBeDefined();
    for (const revisionRow of store.revisions) {
      if (revisionRow.canonicalUrl === "https://example.go.id/dup") {
        expect(revisionRow.itemId).toBe(kept?.id);
      }
    }
    expect(store.conflicts.length).toBeGreaterThan(0);
  });

  it("records source conflicts as audit events with an allowed result and a real actor", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);
    await runWebScrapeCutover("prepare");

    expect(store.conflicts.length).toBeGreaterThan(0);
    for (const conflict of store.conflicts) {
      expect(["success", "failure", "unknown"]).toContain(conflict.result);
      expect(conflict.actorId).not.toBe("00000000-0000-0000-0000-000000000000");
      expect(store.knownActors.has(conflict.actorId)).toBe(true);
    }
  });

  it("snapshots immutable approved bytes for published legacy text sources", async () => {
    const store = seedFullFixture();
    releaseLegacyLease(store, "40000000-0000-4000-8000-000000000016");
    setWebScrapeCutoverStore(store);
    const report = await runWebScrapeCutover("prepare");

    const textSource = store.knowledgeSources.find((source) => source.kind === "text");
    expect(textSource?.indexedRevisionId).toBe("80000000-0000-4000-8000-000000000002");

    const snapshot = store.snapshots.find((candidate) => candidate.sourceId === textSource?.id);
    expect(snapshot).toBeDefined();
    expect(snapshot?.artifactBucket).toBe("knowledge-files");
    expect(snapshot?.artifactStorageKey.startsWith("cutover/")).toBe(true);

    const doc = store.indexedDocuments.find((candidate) => candidate.revisionId === "80000000-0000-4000-8000-000000000002");
    expect(doc).toBeDefined();
    expect(doc?.artifactBucket).toBe("knowledge-files");
    expect(doc?.artifactStorageKey?.startsWith("cutover/")).toBe(true);
    expect(doc?.artifactChecksum).toMatch(/^[a-f0-9]{64}$/);

    expect(report.readyForCleanup).toBe(true);
    expect(report.blockers.some((blocker) => blocker.code === "WEB_SCRAPE_SNAPSHOT_MISSING")).toBe(false);
    expect(report.targetCounts.snapshotBytesStored).toBeGreaterThan(0);
  });
});

function secondPrepareAggregate(store: FakeCutoverStore): string {
  const checksums = store.revisions
    .map((revisionRow) => revisionRow.normalizedChecksum)
    .filter((value): value is string => Boolean(value))
    .sort();
  return createHash("sha256").update(checksums.join("\n")).digest("hex");
}

describe("runWebScrapeCutover status and finalize", () => {
  afterEach(() => {
    setWebScrapeCutoverStore(null);
  });

  it("status reports active-work blockers without mutating state", async () => {
    const store = seedFullFixture();
    setWebScrapeCutoverStore(store);
    const report = await runWebScrapeCutover("status");
    expect(report.blockers.some((blocker) => blocker.code === "CUTOVER_ACTIVE_WORK_BLOCKED")).toBe(true);
    expect(report.readyForCleanup).toBe(false);
    expect(store.jobs).toHaveLength(0);
  });

  it("finalize verifies the cleanup migration removed the legacy model", async () => {
    const store = seedLegacyWebScrapeFixture({
      runs: [run({ id: "40000000-0000-4000-8000-000000000021", state: "completed" })],
    });
    store.finalizedProbe = { legacyModelPresent: false, schedulerPresent: false };
    store.runs[0].jobId = "40000000-0000-4000-8000-000000000021";
    store.runs[0].configSnapshot = null;
    setWebScrapeCutoverStore(store);
    const report = await runWebScrapeCutover("finalize");
    expect(report.blockers).toEqual([]);
    expect(report.readyForCleanup).toBe(true);
  });

  it("finalize reports lingering legacy ownership or scheduler grants", async () => {
    const store = seedLegacyWebScrapeFixture({});
    store.finalizedProbe = { legacyModelPresent: true, schedulerPresent: true };
    setWebScrapeCutoverStore(store);
    const report = await runWebScrapeCutover("finalize");
    expect(report.blockers).toEqual([
      { code: "CUTOVER_LEGACY_MODEL_PRESENT", count: 1 },
      { code: "CUTOVER_SCHEDULER_PRESENT", count: 1 },
    ]);
    expect(report.readyForCleanup).toBe(false);
  });
});
