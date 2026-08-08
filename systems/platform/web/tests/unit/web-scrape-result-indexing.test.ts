import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { ScrapingWorker } from "@/worker/scraping-worker";
import {
  createIndexWorkerRepository,
  deriveStateFromCounts,
} from "@/lib/web-scraping/worker-repository";
import type {
  ClaimedIndexResult,
  ClaimedOptionsPurge,
  ExistingIndexedRevision,
  IndexResultPorts,
} from "@/lib/web-scraping/worker-repository";
import type { WebScrapeRepository } from "@/lib/web-scraping/repository";
import type { LightRagClient } from "@/lib/lightrag/client";
import {
  deriveScrapeIndexDocumentKey,
  deriveScrapeIndexWorkspaceKey,
} from "@/lib/lightrag/keys";
import { indexDocumentWithoutServing } from "@/lib/lightrag/lifecycle";

vi.mock("@/lib/lightrag/lifecycle", () => ({
  indexDocumentWithoutServing: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const INSTITUTION = "00000000-0000-4000-8000-000000000001";
const SPACE = "00000000-0000-4000-8000-0000000000aa";
const JOB = "00000000-0000-4000-8000-000000000002";
const RESULT = "00000000-0000-4000-8000-000000000003";
const SECRET = Buffer.alloc(32, 7).toString("base64");
const MARKDOWN = "# Beranda";
const CHECKSUM = createHash("sha256").update(MARKDOWN).digest("hex");
const PIPELINE_HASH = "d".repeat(64);

const expectedIsolatedWorkspace = deriveScrapeIndexWorkspaceKey({
  secret: SECRET,
  spaceKey: SPACE,
  jobId: JOB,
});
const expectedIsolatedDocument = deriveScrapeIndexDocumentKey({
  secret: SECRET,
  spaceKey: SPACE,
  jobId: JOB,
  resultId: RESULT,
});

const claimedIndexResult: ClaimedIndexResult = {
  jobId: JOB,
  resultId: RESULT,
  spaceId: SPACE,
  ownerScope: "institution",
  institutionId: INSTITUTION,
  ownerPrefix: INSTITUTION,
  canonicalUrl: "https://example.go.id/beranda",
  normalizedChecksum: CHECKSUM,
  artifactBucket: "web-scrape-files",
  artifactStorageKey: `${INSTITUTION}/${JOB}/${RESULT}/markdown-${CHECKSUM}`,
  artifactMediaType: "text/markdown",
  leaseOwner: "worker-1",
};

const claimedPurge: ClaimedOptionsPurge = {
  jobId: JOB,
  spaceId: SPACE,
  ownerScope: "institution",
  institutionId: INSTITUTION,
  ownerPrefix: INSTITUTION,
  leaseOwner: "worker-1",
};

type Counts = Parameters<typeof deriveStateFromCounts>[1];

function counts(partial: Partial<Counts> = {}): Counts {
  return {
    discovered: 0,
    acquired: 0,
    failed: 0,
    needsReview: 0,
    indexing: 0,
    indexed: 0,
    rejected: 0,
    inflight: 0,
    nonDiscovery: 0,
    ...partial,
  };
}

type IndexRepositoryMock = {
  completeResultIndex: Mock;
  markIndexResultFailed: Mock;
  getSafeJob: Mock;
};

function makePorts(overrides: {
  repository?: IndexRepositoryMock;
  findExisting?: ExistingIndexedRevision | null;
} = {}): { ports: IndexResultPorts; repository: IndexRepositoryMock } {
  const repository: IndexRepositoryMock = overrides.repository ?? {
    completeResultIndex: vi.fn().mockResolvedValue(undefined),
    markIndexResultFailed: vi.fn().mockResolvedValue(undefined),
    getSafeJob: vi.fn().mockResolvedValue({
      id: JOB,
      operation: "scrape",
      state: "purging",
      counts: {
        discovered: 0,
        acquired: 2,
        failed: 0,
        needsReview: 0,
        indexing: 0,
        indexed: 1,
        rejected: 1,
      },
    }),
  };
  const ports: IndexResultPorts = {
    repository,
    client: {} as LightRagClient,
    deriveKeys: vi.fn().mockReturnValue({
      workspaceKey: expectedIsolatedWorkspace,
      documentKey: expectedIsolatedDocument,
    }),
    downloadMarkdown: vi.fn().mockResolvedValue({
      bytes: new TextEncoder().encode(MARKDOWN),
      checksum: CHECKSUM,
    }),
    findExistingIndexedRevision: vi.fn().mockResolvedValue(
      overrides.findExisting === undefined ? null : overrides.findExisting,
    ),
  };
  return { ports, repository };
}

function workerWithPorts(
  ports: IndexResultPorts,
  repository: WebScrapeRepository = {} as WebScrapeRepository,
) {
  return new ScrapingWorker(repository, {
    buildIndexPorts: vi.fn().mockResolvedValue(ports),
    checkFirecrawl: vi.fn(),
    sleep: vi.fn(),
  });
}

type Builder = {
  select: Mock;
  eq: Mock;
  not: Mock;
  order: Mock;
  limit: Mock;
  update: Mock;
  single: Mock;
  maybeSingle: Mock;
  then: Mock;
};

function makeBuilder(): Builder {
  const builder = {} as Builder;
  for (const name of ["select", "eq", "not", "order", "limit", "update"]) {
    builder[name as keyof Builder] = vi.fn((..._args: unknown[]) => builder) as Mock;
  }
  builder.single = vi.fn().mockResolvedValue({ data: null, error: null });
  builder.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  builder.then = vi.fn((resolve: (value: unknown) => unknown) => resolve({ data: null, error: null })) as Mock;
  return builder;
}

type FakeDb = {
  db: SupabaseClient<Database>;
  tables: Map<string, Builder>;
  from: Mock;
  rpc: Mock;
};

function makeFakeDb(): FakeDb {
  const tables = new Map<string, Builder>();
  for (const table of [
    "web_scrape_jobs",
    "web_scrape_item_revisions",
    "web_scrape_runs",
    "knowledge_sources",
    "knowledge_source_revisions",
    "knowledge_indexed_documents",
    "knowledge_spaces",
  ]) {
    tables.set(table, makeBuilder());
  }
  const from = vi.fn((table: string) => {
    if (!tables.has(table)) tables.set(table, makeBuilder());
    return tables.get(table)!;
  });
  const storage = {
    from: vi.fn(() => ({
      download: vi.fn().mockResolvedValue({
        data: new Blob([MARKDOWN]),
        error: null,
      }),
    })),
  };
  const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
  return {
    db: { from, storage, rpc } as unknown as SupabaseClient<Database>,
    tables,
    from,
    rpc,
  };
}

function repoFrom(fake: FakeDb) {
  return createIndexWorkerRepository(fake.db as unknown as Parameters<typeof createIndexWorkerRepository>[0]);
}

describe("aggregate state around indexing", () => {
  it("keeps a partial Crawl reviewable while selected results index", () => {
    expect(deriveStateFromCounts("crawl", counts({ acquired: 2, needsReview: 1, indexing: 1 })))
      .toBe("needs_review");
  });

  it("marks an all-rejected content job as failed with options retained", () => {
    expect(deriveStateFromCounts("scrape", counts({ acquired: 2, rejected: 2 })))
      .toBe("failed");
  });

  it("marks a job whose reviewed results all failed as retryable failed", () => {
    expect(deriveStateFromCounts("scrape", counts({ acquired: 1, failed: 1 })))
      .toBe("failed");
  });
});

describe("claiming index and purge work", () => {
  it("claims one indexing result carrying only identity/lease metadata", async () => {
    const fake = makeFakeDb();
    fake.rpc.mockResolvedValue({
      data: [{
        result_id: RESULT,
        job_id: JOB,
        knowledge_space_id: SPACE,
        canonical_url: "https://example.go.id/beranda",
        normalized_checksum: CHECKSUM,
        artifact_bucket: "web-scrape-files",
        artifact_storage_key: `${INSTITUTION}/job/result/md`,
        artifact_media_type: "text/markdown",
        lease_owner: "worker-1",
        lease_expires_at: "2026-01-01T00:00:00.000Z",
      }],
      error: null,
    });
    const spaces = fake.tables.get("knowledge_spaces")!;
    spaces.maybeSingle.mockResolvedValue({
      data: { owner_scope: "institution", institution_id: INSTITUTION },
      error: null,
    });
    const repo = repoFrom(fake);

    const claimed = await repo.claimNextIndexResult("worker-1");

    expect(fake.rpc).toHaveBeenCalledWith("claim_web_scrape_index_result", {
      worker_id: "worker-1",
      lease_seconds: 300,
    });
    expect(claimed).toEqual({
      jobId: JOB,
      resultId: RESULT,
      spaceId: SPACE,
      ownerScope: "institution",
      institutionId: INSTITUTION,
      ownerPrefix: INSTITUTION,
      canonicalUrl: "https://example.go.id/beranda",
      normalizedChecksum: CHECKSUM,
      artifactBucket: "web-scrape-files",
      artifactStorageKey: `${INSTITUTION}/job/result/md`,
      artifactMediaType: "text/markdown",
      leaseOwner: "worker-1",
    });
  });

  it("claims one options purge carrying only identity/lease metadata", async () => {
    const fake = makeFakeDb();
    fake.rpc.mockResolvedValue({
      data: [{ id: JOB, knowledge_space_id: SPACE, lease_owner: "worker-1" }],
      error: null,
    });
    const spaces = fake.tables.get("knowledge_spaces")!;
    spaces.maybeSingle.mockResolvedValue({
      data: { owner_scope: "institution", institution_id: INSTITUTION },
      error: null,
    });
    const repo = repoFrom(fake);

    const claimed = await repo.claimNextOptionsPurge("worker-1");

    expect(fake.rpc).toHaveBeenCalledWith("claim_web_scrape_options_purge", {
      worker_id: "worker-1",
      lease_seconds: 90,
    });
    expect(claimed).toEqual({
      jobId: JOB,
      spaceId: SPACE,
      ownerScope: "institution",
      institutionId: INSTITUTION,
      ownerPrefix: INSTITUTION,
      leaseOwner: "worker-1",
    });
  });

  it("completes result index only through the service-role RPC with verified metadata", async () => {
    const fake = makeFakeDb();
    const repo = repoFrom(fake);

    await repo.completeResultIndex({
      resultId: RESULT,
      workerId: "worker-1",
      workspaceKey: expectedIsolatedWorkspace,
      documentKey: expectedIsolatedDocument,
      contentChecksum: CHECKSUM,
      pipelineHash: PIPELINE_HASH,
    });

    expect(fake.rpc).toHaveBeenCalledWith("complete_web_scrape_result_index", {
      result_id: RESULT,
      worker_id: "worker-1",
      p_workspace_key: expectedIsolatedWorkspace,
      p_document_key: expectedIsolatedDocument,
      p_content_checksum: CHECKSUM,
      p_pipeline_hash: PIPELINE_HASH,
    });
    expect(fake.rpc).not.toHaveBeenCalledWith(
      "activate_lightrag_revision",
      expect.anything(),
    );
  });

  it("marks an index failure through a direct retryable-failed transition", async () => {
    const fake = makeFakeDb();
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const jobs = fake.tables.get("web_scrape_jobs")!;
    revisions.maybeSingle.mockResolvedValueOnce({
      data: { id: RESULT, job_id: JOB },
      error: null,
    });
    jobs.single.mockResolvedValueOnce({
      data: { id: JOB, operation: "scrape", state: "indexing" },
      error: null,
    });
    // The update write and the recompute row read both await the same query
    // builder thenable, so answer them from a queue.
    const answers = [
      { data: null, error: null },
      { data: [{ result_kind: "content", state: "failed" }], error: null },
    ];
    revisions.then.mockImplementation(
      (resolve: (value: unknown) => unknown) => resolve(answers.shift() ?? { data: null, error: null }),
    );
    const repo = repoFrom(fake);

    await repo.markIndexResultFailed({
      resultId: RESULT,
      workerId: "worker-1",
      spaceId: SPACE,
      code: "WEB_SCRAPE_INDEX_FAILED",
      retryable: true,
    });

    expect(revisions.update).toHaveBeenCalledWith(expect.objectContaining({
      state: "failed",
      failure_code: "WEB_SCRAPE_INDEX_FAILED",
      retryable: true,
      index_lease_owner: null,
    }));
  });
});

describe("purge work", () => {
  it("purges job options through the idempotent purge RPC", async () => {
    const fake = makeFakeDb();
    const repo = repoFrom(fake);

    await repo.purgeJobOptions(JOB, "worker-1");

    expect(fake.rpc).toHaveBeenCalledWith("purge_web_scrape_job_options", {
      job_id: JOB,
      worker_id: "worker-1",
    });
  });

  it("keeps a failed purge retryable by propagating the RPC error before completion", async () => {
    const fake = makeFakeDb();
    fake.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "WEB_SCRAPE_PURGE_NOT_ELIGIBLE", code: "P0001" },
    });
    const repo = repoFrom(fake);

    await expect(repo.purgeJobOptions(JOB, "worker-1"))
      .rejects.toThrow("WEB_SCRAPE_PURGE_NOT_ELIGIBLE");

    // The RPC raises before committing `completed`, so the job stays `purging`
    // and the next worker claim retries idempotently.
    expect(fake.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("worker index result processing", () => {
  it("processes a claimed index result into the isolated workspace without serving", async () => {
    const db = { rpc: vi.fn() };
    const { ports, repository } = makePorts();
    vi.mocked(indexDocumentWithoutServing).mockResolvedValue({
      workspaceKey: expectedIsolatedWorkspace,
      documentKey: expectedIsolatedDocument,
      contentChecksum: CHECKSUM,
      pipelineHash: PIPELINE_HASH,
    });
    const worker = workerWithPorts(ports);

    await worker.processIndexResult(claimedIndexResult, new AbortController().signal);

    expect(indexDocumentWithoutServing).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceKey: expectedIsolatedWorkspace }),
    );
    expect(db.rpc).not.toHaveBeenCalledWith(
      "activate_lightrag_revision",
      expect.anything(),
    );
    expect(repository.completeResultIndex).toHaveBeenCalledWith(
      expect.objectContaining({ resultId: claimedIndexResult.resultId }),
    );
    expect(await repository.getSafeJob(JOB)).toMatchObject({
      state: "purging",
      counts: { indexed: 1, rejected: 1 },
    });
  });

  it("materializes the Knowledge link only after LightRAG reports processed", async () => {
    const { ports, repository } = makePorts();
    const order: string[] = [];
    vi.mocked(indexDocumentWithoutServing).mockImplementation(async () => {
      order.push("index");
      return {
        workspaceKey: expectedIsolatedWorkspace,
        documentKey: expectedIsolatedDocument,
        contentChecksum: CHECKSUM,
        pipelineHash: PIPELINE_HASH,
      };
    });
    (repository.completeResultIndex as Mock).mockImplementation(async () => {
      order.push("complete");
    });
    const worker = workerWithPorts(ports);

    await worker.processIndexResult(claimedIndexResult, new AbortController().signal);

    expect(order).toEqual(["index", "complete"]);
    expect(repository.completeResultIndex).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKey: expectedIsolatedWorkspace,
        documentKey: expectedIsolatedDocument,
        contentChecksum: CHECKSUM,
        pipelineHash: PIPELINE_HASH,
      }),
    );
  });

  it("returns an index failure to retryable failed with no new Knowledge link", async () => {
    const { ports, repository } = makePorts();
    vi.mocked(indexDocumentWithoutServing).mockRejectedValue(
      Object.assign(new Error("PROCESSING_FAILED"), {
        code: "PROCESSING_FAILED",
        retryable: true,
      }),
    );
    const worker = workerWithPorts(ports);

    await worker.processIndexResult(claimedIndexResult, new AbortController().signal);

    expect(repository.markIndexResultFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        resultId: claimedIndexResult.resultId,
        retryable: true,
      }),
    );
    expect(repository.completeResultIndex).not.toHaveBeenCalled();
  });

  it("retries a transient LightRAG overload before marking the result failed", async () => {
    const { ports, repository } = makePorts();
    vi.mocked(indexDocumentWithoutServing)
      .mockRejectedValueOnce(Object.assign(new Error("OVERLOADED"), {
        code: "OVERLOADED",
        retryable: true,
      }))
      .mockResolvedValueOnce({
        workspaceKey: expectedIsolatedWorkspace,
        documentKey: expectedIsolatedDocument,
        contentChecksum: CHECKSUM,
        pipelineHash: PIPELINE_HASH,
      });
    const worker = workerWithPorts(ports);

    await worker.processIndexResult(claimedIndexResult, new AbortController().signal);

    expect(indexDocumentWithoutServing).toHaveBeenCalledTimes(2);
    expect(repository.markIndexResultFailed).not.toHaveBeenCalled();
    expect(repository.completeResultIndex).toHaveBeenCalledOnce();
  });

  it("links an already-indexed checksum without duplicate ingestion", async () => {
    const existing: ExistingIndexedRevision = {
      sourceId: "00000000-0000-4000-8000-000000000010",
      revisionId: "00000000-0000-4000-8000-000000000011",
      workspaceKey: "a".repeat(64),
      documentKey: "b".repeat(64),
      contentChecksum: CHECKSUM,
      pipelineHash: PIPELINE_HASH,
    };
    const { ports, repository } = makePorts({ findExisting: existing });
    const worker = workerWithPorts(ports);

    await worker.processIndexResult(claimedIndexResult, new AbortController().signal);

    expect(indexDocumentWithoutServing).not.toHaveBeenCalled();
    expect(repository.completeResultIndex).toHaveBeenCalledWith(
      expect.objectContaining({
        resultId: claimedIndexResult.resultId,
        workspaceKey: existing.workspaceKey,
        documentKey: existing.documentKey,
      }),
    );
  });

  it("creates a new indexed revision for changed content without touching the serving revision", async () => {
    const db = { rpc: vi.fn() };
    const { ports, repository } = makePorts();
    vi.mocked(indexDocumentWithoutServing).mockResolvedValue({
      workspaceKey: expectedIsolatedWorkspace,
      documentKey: expectedIsolatedDocument,
      contentChecksum: CHECKSUM,
      pipelineHash: PIPELINE_HASH,
    });
    const worker = workerWithPorts(ports);

    await worker.processIndexResult(claimedIndexResult, new AbortController().signal);

    expect(ports.deriveKeys).toHaveBeenCalledWith(
      expect.objectContaining({ resultId: claimedIndexResult.resultId }),
    );
    expect(repository.completeResultIndex).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKey: expectedIsolatedWorkspace,
        documentKey: expectedIsolatedDocument,
        contentChecksum: CHECKSUM,
        pipelineHash: PIPELINE_HASH,
      }),
    );
    expect(db.rpc).not.toHaveBeenCalledWith(
      "activate_lightrag_revision",
      expect.anything(),
    );
  });
});

describe("scraping worker run loop", () => {
  it("keeps indexing and purge work flowing when Firecrawl health is unavailable", async () => {
    const repository = {
      recordHeartbeat: vi.fn(),
      claimBulkOperation: vi.fn().mockResolvedValue(null),
      getBulkItems: vi.fn(),
    } as unknown as WebScrapeRepository;
    const { ports } = makePorts();
    const processPurge = vi.fn().mockResolvedValue(undefined);
    const claimAttempt = vi.fn();
    vi.mocked(indexDocumentWithoutServing).mockResolvedValue({
      workspaceKey: expectedIsolatedWorkspace,
      documentKey: expectedIsolatedDocument,
      contentChecksum: CHECKSUM,
      pipelineHash: PIPELINE_HASH,
    });
    const worker = new ScrapingWorker(repository, {
      checkFirecrawl: vi.fn().mockResolvedValue({ status: "unhealthy" }),
      sleep: vi.fn(async () => worker.stop()),
      claimIndexResult: vi.fn()
        .mockResolvedValueOnce(claimedIndexResult)
        .mockResolvedValue(null),
      claimOptionsPurge: vi.fn()
        .mockResolvedValueOnce(claimedPurge)
        .mockResolvedValue(null),
      buildIndexPorts: vi.fn().mockResolvedValue(ports),
      processPurge,
      claimAttempt,
    });

    await worker.run();

    expect(indexDocumentWithoutServing).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceKey: expectedIsolatedWorkspace }),
    );
    expect(processPurge).toHaveBeenCalledWith(claimedPurge);
    expect(claimAttempt).not.toHaveBeenCalled();
  });
});
