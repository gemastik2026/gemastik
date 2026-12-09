import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  claimNextAttempt,
  createAttemptDatabase,
  deriveStateFromCounts,
  storageKeyForScrape,
  validateRetainedJobOptions,
} from "@/lib/web-scraping/worker-repository";
import { safeFailureSummary } from "@/lib/web-scraping/worker-types";
import type { ClaimedScrapeAttempt } from "@/lib/web-scraping/worker-types";
import type { FirecrawlDiscovery } from "@/lib/firecrawl/contracts";
import type { ScrapeJobRequestOptions } from "@/lib/web-scraping/job-schema";

const { createAdminSupabaseMock } = vi.hoisted(() => ({ createAdminSupabaseMock: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));

function scrapeOptions(): ScrapeJobRequestOptions {
  return {
    additionalFormats: ["html"],
    onlyMainContent: true,
    includeSelectors: [],
    excludeSelectors: [],
    waitMs: 0,
    timeoutMs: 30_000,
    mobile: false,
    blockAds: true,
    parsePdf: true,
    attributes: [],
  };
}

const SPACE = "00000000-0000-4000-8000-0000000000aa";
const INSTITUTION = "00000000-0000-4000-8000-000000000010";

function attemptFixture(operation: "scrape" | "crawl" | "map" = "scrape"): ClaimedScrapeAttempt {
  return {
    jobId: "job-1",
    attemptId: "attempt-1",
    attempt: 1,
    spaceId: SPACE,
    ownerScope: "institution",
    institutionId: INSTITUTION,
    ownerPrefix: INSTITUTION,
    operation,
    sourceUrl: "https://example.go.id/beranda",
    requestOptions: scrapeOptions(),
    firecrawlJobId: null,
    cancelRequestedAt: null,
    leaseOwner: "worker-1",
    maxAutomaticRetries: 2,
  };
}

type Builder = {
  select: Mock;
  eq: Mock;
  in: Mock;
  is: Mock;
  order: Mock;
  limit: Mock;
  insert: Mock;
  upsert: Mock;
  update: Mock;
  delete: Mock;
  single: Mock;
  maybeSingle: Mock;
  then: Mock;
};

function makeBuilder(): Builder {
  const builder = {} as Builder;
  for (const name of [
    "select",
    "eq",
    "in",
    "is",
    "order",
    "limit",
    "insert",
    "upsert",
    "update",
    "delete",
  ]) {
    builder[name as keyof Builder] = vi.fn((..._args: unknown[]) => builder) as Mock;
  }
  builder.single = vi.fn().mockResolvedValue({ data: null, error: null });
  builder.maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
  builder.then = vi.fn((resolve: (value: unknown) => unknown) =>
    resolve({ data: null, error: null }),
  ) as Mock;
  return builder;
}

type FakeDb = {
  db: SupabaseClient<Database>;
  tables: Map<string, Builder>;
  from: Mock;
  upload: Mock;
  rpc: Mock;
};

function makeFakeDb(): FakeDb {
  const tables = new Map<string, Builder>();
  for (const table of [
    "web_scrape_item_revisions",
    "web_scrape_runs",
    "web_scrape_result_artifacts",
    "web_scrape_configs",
    "web_scrape_items",
    "web_scrape_jobs",
    "agents",
    "knowledge_spaces",
  ]) {
    tables.set(table, makeBuilder());
  }
  const from = vi.fn((table: string) => {
    if (!tables.has(table)) tables.set(table, makeBuilder());
    return tables.get(table)!;
  });
  const upload = vi.fn().mockResolvedValue({ data: { path: "artifact" }, error: null });
  const storage = { from: vi.fn(() => ({ upload })) };
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  return {
    db: { from, storage, rpc } as unknown as SupabaseClient<Database>,
    tables,
    from,
    upload,
    rpc,
  };
}

function dbLayer(fake: FakeDb) {
  return createAttemptDatabase(fake.db);
}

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

describe("storageKeyForScrape (owner prefixes)", () => {
  it("prefixes an institution artifact with the institution id and the job", () => {
    expect(
      storageKeyForScrape({
        ownerScope: "institution",
        institutionId: INSTITUTION,
        jobId: "job-1",
        artifactPath: "result.md",
      }),
    ).toBe(`${INSTITUTION}/job-1/result.md`);
  });

  it("prefixes a Platform artifact with platform and the job", () => {
    expect(
      storageKeyForScrape({
        ownerScope: "platform",
        institutionId: null,
        jobId: "job-2",
        artifactPath: "result.md",
      }),
    ).toBe("platform/job-2/result.md");
  });

  it("rejects an institution artifact without an institution id", () => {
    expect(() =>
      storageKeyForScrape({
        ownerScope: "institution",
        institutionId: null,
        jobId: "job-3",
        artifactPath: "result.md",
      }),
    ).toThrow("WEB_SCRAPE_OWNER_PREFIX_MISSING");
  });
});

describe("claimNextAttempt (claimed owner prefix)", () => {
  it("derives ownerScope, institutionId and ownerPrefix from the claimed Space", async () => {
    const fake = makeFakeDb();
    fake.rpc.mockResolvedValue({
      data: [
        {
          id: "attempt-1",
          job_id: "job-1",
          knowledge_space_id: SPACE,
          operation: "scrape",
          attempt: 1,
          max_automatic_retries: 2,
          firecrawl_job_id: null,
          lease_owner: "worker-1",
        },
      ],
      error: null,
    });
    const spaces = fake.tables.get("knowledge_spaces")!;
    spaces.maybeSingle.mockResolvedValue({
      data: { owner_scope: "institution", institution_id: INSTITUTION },
      error: null,
    });
    const jobs = fake.tables.get("web_scrape_jobs")!;
    jobs.single.mockResolvedValue({
      data: {
        source_url: "https://example.go.id/beranda",
        request_options: scrapeOptions(),
        cancel_requested_at: null,
      },
      error: null,
    });
    createAdminSupabaseMock.mockReturnValue(fake.db);

    const claimed = await claimNextAttempt({ workerId: "worker-1", leaseSeconds: 90 });

    expect(claimed).toMatchObject({
      jobId: "job-1",
      attemptId: "attempt-1",
      spaceId: SPACE,
      ownerScope: "institution",
      institutionId: INSTITUTION,
      ownerPrefix: INSTITUTION,
      operation: "scrape",
      leaseOwner: "worker-1",
      maxAutomaticRetries: 2,
    });
    expect(jobs.eq).toHaveBeenCalledWith("knowledge_space_id", SPACE);
  });
});

describe("validateRetainedJobOptions", () => {
  it("unwraps a retained full scrape request payload", () => {
    expect(
      validateRetainedJobOptions({
        operation: "scrape",
        options: {
          operation: "scrape",
          sourceUrl: "https://example.go.id/beranda",
          options: scrapeOptions(),
        },
      }),
    ).toEqual(scrapeOptions());
  });
});

describe("deriveStateFromCounts (migration recompute semantics)", () => {
  it("returns needs_review whenever any result is awaiting review", () => {
    expect(deriveStateFromCounts("scrape", counts({ needsReview: 1, acquired: 1 }))).toBe(
      "needs_review",
    );
    expect(deriveStateFromCounts("scrape", counts({ needsReview: 1, indexing: 1 }))).toBe(
      "needs_review",
    );
    expect(
      deriveStateFromCounts("map", counts({ needsReview: 1, discovered: 2, nonDiscovery: 0 })),
    ).toBe("needs_review");
  });

  it("returns indexing when indexing is in progress and nothing is awaiting review", () => {
    expect(deriveStateFromCounts("scrape", counts({ indexing: 1 }))).toBe("indexing");
  });

  it("keeps a map job queued until every result is a durable discovery, then purging", () => {
    expect(deriveStateFromCounts("map", counts({ discovered: 3, nonDiscovery: 0 }))).toBe(
      "purging",
    );
    expect(deriveStateFromCounts("map", counts({ discovered: 3, nonDiscovery: 1 }))).toBe("queued");
    expect(deriveStateFromCounts("map", counts({ discovered: 0, nonDiscovery: 0 }))).toBe(
      "purging",
    );
    expect(
      deriveStateFromCounts("map", counts({ discovered: 2, failed: 1, nonDiscovery: 1 })),
    ).toBe("queued");
  });

  it("reaches purging for a content job once every content result is terminal with at least one indexed", () => {
    expect(deriveStateFromCounts("scrape", counts({ acquired: 3, indexed: 2, rejected: 1 }))).toBe(
      "purging",
    );
    expect(
      deriveStateFromCounts("scrape", counts({ acquired: 3, indexed: 2, rejected: 1, failed: 1 })),
    ).toBe("purging");
  });

  it("does not purge while content is still unreviewed", () => {
    const withInflight = counts({ acquired: 3, indexed: 1, inflight: 2 });
    expect(deriveStateFromCounts("scrape", withInflight)).toBe("queued");
  });

  it("fails a content job when everything is failed and nothing is still being acquired", () => {
    expect(deriveStateFromCounts("scrape", counts({ acquired: 1, failed: 1 }))).toBe("failed");
  });

  it("stays queued while any content result is still being acquired", () => {
    const inFlight = counts({ acquired: 2, failed: 1, inflight: 1 });
    expect(deriveStateFromCounts("scrape", inFlight)).toBe("queued");
  });

  it("fails a content job whose results were all rejected", () => {
    expect(deriveStateFromCounts("scrape", counts({ acquired: 2, rejected: 2 }))).toBe("failed");
  });

  it("stays queued when only some results were rejected", () => {
    expect(deriveStateFromCounts("scrape", counts({ acquired: 2, rejected: 1 }))).toBe("queued");
  });

  it("returns queued when there is nothing conclusive", () => {
    expect(deriveStateFromCounts("scrape", counts())).toBe("queued");
    expect(deriveStateFromCounts("scrape", counts({ discovered: 2 }))).toBe("queued");
    expect(deriveStateFromCounts("crawl", counts({ failed: 1, inflight: 1 }))).toBe("queued");
  });
});

describe("createAttemptDatabase.createContentResult", () => {
  it("deduplicates to an existing indexed/rejected row without inserting or transitioning", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const runs = fake.tables.get("web_scrape_runs")!;
    revisions.maybeSingle
      .mockResolvedValueOnce({ data: { id: "existing-indexed" }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    runs.maybeSingle.mockResolvedValueOnce({ data: { counts: { unchanged: 0 } }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result).toEqual({ resultId: "existing-indexed", outcome: "deduplicated" });
    expect(revisions.insert).not.toHaveBeenCalled();
    expect(revisions.delete).not.toHaveBeenCalled();
    expect(runs.update).toHaveBeenCalledWith(expect.objectContaining({ counts: { unchanged: 1 } }));
  });

  it("initializes a missing unchanged counter without dropping other counters", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const runs = fake.tables.get("web_scrape_runs")!;
    revisions.maybeSingle
      .mockResolvedValueOnce({ data: { id: "existing-indexed" }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    runs.maybeSingle.mockResolvedValueOnce({
      data: { counts: { acquired: 3, indexed: 2, failed: 1 } },
      error: null,
    });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result).toEqual({ resultId: "existing-indexed", outcome: "deduplicated" });
    expect(revisions.insert).not.toHaveBeenCalled();
    expect(runs.update).toHaveBeenCalledWith({
      counts: { acquired: 3, indexed: 2, failed: 1, unchanged: 1 },
    });
  });

  it("removes the unpromoted transient failure row and its artifacts when deduplicating", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const artifacts = fake.tables.get("web_scrape_result_artifacts")!;
    const runs = fake.tables.get("web_scrape_runs")!;
    revisions.maybeSingle
      .mockResolvedValueOnce({ data: { id: "existing-indexed" }, error: null })
      .mockResolvedValueOnce({ data: { id: "transient-1" }, error: null });
    runs.maybeSingle.mockResolvedValueOnce({ data: { counts: { unchanged: 1 } }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result.outcome).toBe("deduplicated");
    expect(artifacts.delete).toHaveBeenCalled();
    expect(revisions.delete).toHaveBeenCalled();
    expect(revisions.eq).toHaveBeenCalledWith("id", "transient-1");
    expect(runs.update).toHaveBeenCalledWith(expect.objectContaining({ counts: { unchanged: 2 } }));
  });

  it("updates a prior-attempt failed/retrying row in place instead of inserting a duplicate", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    revisions.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { id: "reopened-1" }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result).toEqual({ resultId: "reopened-1", outcome: "created" });
    expect(revisions.update).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt_id: "attempt-1",
        run_id: "attempt-1",
        item_id: "item-1",
        result_kind: "content",
        state: "processing",
        normalized_checksum: "b".repeat(64),
        failure_code: null,
        retryable: false,
      }),
    );
    expect(revisions.eq).toHaveBeenCalledWith("id", "reopened-1");
    expect(revisions.insert).not.toHaveBeenCalled();
  });

  it("deduplicating clears the superseded reopened row from a prior attempt", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const artifacts = fake.tables.get("web_scrape_result_artifacts")!;
    const runs = fake.tables.get("web_scrape_runs")!;
    revisions.maybeSingle
      .mockResolvedValueOnce({ data: { id: "existing-indexed" }, error: null })
      .mockResolvedValueOnce({ data: { id: "reopened-1" }, error: null });
    runs.maybeSingle.mockResolvedValueOnce({ data: { counts: { unchanged: 1 } }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result.outcome).toBe("deduplicated");
    expect(artifacts.delete).toHaveBeenCalled();
    expect(revisions.delete).toHaveBeenCalled();
    expect(revisions.eq).toHaveBeenCalledWith("id", "reopened-1");
    expect(revisions.eq).toHaveBeenCalledWith("job_id", "job-1");
    expect(revisions.in).toHaveBeenCalledWith("state", ["failed", "retrying"]);
    expect(runs.update).toHaveBeenCalledWith(expect.objectContaining({ counts: { unchanged: 2 } }));
  });

  it("reopening an artifact-bearing failed/retrying row clears stale artifacts so fresh ones can be stored", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const artifacts = fake.tables.get("web_scrape_result_artifacts")!;

    const staleFormatsByResult = new Map<string, string[]>([["reopened-1", ["markdown"]]]);
    const artifactQuery = makeBuilder();
    artifacts.delete.mockImplementation(() => {
      artifactQuery.eq.mockImplementation((column: string, value: unknown) => {
        if (column === "result_id") staleFormatsByResult.delete(value as string);
        return artifactQuery;
      });
      return artifactQuery;
    });
    artifacts.insert.mockImplementation((row: { result_id: string; format: string }) => {
      const formats = staleFormatsByResult.get(row.result_id) ?? [];
      if (formats.includes(row.format)) {
        return {
          then: (resolve: (value: unknown) => unknown) =>
            resolve({
              data: null,
              error: {
                code: "23505",
                message:
                  'duplicate key value violates unique constraint "web_scrape_result_artifacts_result_id_format_key"',
              },
            }),
        };
      }
      staleFormatsByResult.set(row.result_id, [...formats, row.format]);
      return {
        then: (resolve: (value: unknown) => unknown) => resolve({ data: null, error: null }),
      };
    });

    revisions.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { id: "reopened-1" }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result).toEqual({ resultId: "reopened-1", outcome: "created" });
    expect(staleFormatsByResult.has("reopened-1")).toBe(false);

    await layer.storeArtifact({
      attempt: attemptFixture(),
      resultId: "reopened-1",
      format: "markdown",
      mediaType: "text/markdown",
      bytes: new Uint8Array([1, 2, 3]),
      checksum: "b".repeat(64),
    });
    expect(artifacts.delete).toHaveBeenCalled();
    expect(artifacts.insert).toHaveBeenCalled();
  });

  it("deduplicating also clears a checksum-bearing superseded failed/retrying row", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    const artifacts = fake.tables.get("web_scrape_result_artifacts")!;
    const runs = fake.tables.get("web_scrape_runs")!;
    revisions.maybeSingle
      .mockResolvedValueOnce({ data: { id: "existing-indexed" }, error: null })
      .mockResolvedValueOnce({ data: { id: "checksum-transient" }, error: null });
    runs.maybeSingle.mockResolvedValueOnce({ data: { counts: { unchanged: 1 } }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: [],
      images: [],
      attributes: [],
      metadata: {},
      availableArtifacts: ["markdown"],
    });

    expect(result.outcome).toBe("deduplicated");
    expect(artifacts.delete).toHaveBeenCalled();
    expect(revisions.delete).toHaveBeenCalled();
    expect(revisions.eq).toHaveBeenCalledWith("id", "checksum-transient");
    expect(revisions.is).not.toHaveBeenCalled();
    expect(runs.update).toHaveBeenCalledWith(expect.objectContaining({ counts: { unchanged: 2 } }));
  });

  it("creates a processing content result when no terminal row matches", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    revisions.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    revisions.single.mockResolvedValueOnce({ data: { id: "new-result" }, error: null });

    const result = await layer.createContentResult({
      attempt: attemptFixture(),
      itemId: "item-1",
      canonicalUrl: "https://example.go.id/beranda",
      finalUrl: "https://example.go.id/beranda",
      mediaType: "text/markdown",
      byteSize: 10,
      rawChecksum: "a".repeat(64),
      normalizedChecksum: "b".repeat(64),
      markdown: "# Beranda",
      markdownExcerpt: "# Beranda",
      links: ["https://example.go.id/link"],
      images: [],
      attributes: [{ key: "lang", value: "id" }],
      metadata: { title: "Beranda" },
      availableArtifacts: ["markdown"],
    });

    expect(result).toEqual({ resultId: "new-result", outcome: "created" });
    expect(revisions.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        result_kind: "content",
        state: "processing",
        attempt_id: "attempt-1",
        run_id: "attempt-1",
        canonical_url: "https://example.go.id/beranda",
        normalized_checksum: "b".repeat(64),
        title: "Beranda",
        links: ["https://example.go.id/link"],
        attributes: [{ key: "lang", value: "id" }],
        metadata: { title: "Beranda" },
        available_artifacts: ["markdown"],
      }),
    );
  });
});

describe("createAttemptDatabase.storeArtifact", () => {
  it("derives the deterministic storage key and writes the artifact row", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const artifacts = fake.tables.get("web_scrape_result_artifacts")!;
    const bytes = new Uint8Array([1, 2, 3]);
    const checksum = "c".repeat(64);

    await layer.storeArtifact({
      attempt: attemptFixture(),
      resultId: "result-1",
      format: "markdown",
      mediaType: "text/markdown",
      bytes,
      checksum,
    });

    const key = `${INSTITUTION}/job-1/result-1/markdown-` + checksum;
    expect(fake.upload).toHaveBeenCalledWith(key, bytes, {
      contentType: "text/markdown",
      upsert: true,
    });
    expect(artifacts.insert).toHaveBeenCalledWith({
      knowledge_space_id: SPACE,
      result_id: "result-1",
      format: "markdown",
      storage_key: key,
      media_type: "text/markdown",
      checksum,
      byte_size: 3,
    });
  });
});

describe("createAttemptDatabase.persistDiscovery", () => {
  it("inserts a discovered result for a new canonical URL", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const items = fake.tables.get("web_scrape_items")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    items.single.mockResolvedValueOnce({ data: { id: "item-1" }, error: null });
    revisions.maybeSingle.mockResolvedValueOnce({ data: null, error: null });

    const discovery: FirecrawlDiscovery = {
      url: "https://example.go.id/kebijakan",
      title: "Kebijakan",
      description: "Kebijakan privasi",
    };
    await layer.persistDiscovery(attemptFixture("map"), discovery);

    expect(items.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ knowledge_space_id: SPACE, canonical_url: discovery.url }),
      { onConflict: "knowledge_space_id,canonical_url" },
    );
    expect(revisions.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        result_kind: "discovery",
        state: "discovered",
        canonical_url: discovery.url,
        title: "Kebijakan",
        description: "Kebijakan privasi",
        item_id: "item-1",
      }),
    );
  });

  it("does not duplicate an already-persisted discovery URL", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const items = fake.tables.get("web_scrape_items")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    items.single.mockResolvedValueOnce({ data: { id: "item-1" }, error: null });
    revisions.maybeSingle.mockResolvedValueOnce({
      data: { id: "existing-discovery" },
      error: null,
    });

    await layer.persistDiscovery(attemptFixture("map"), {
      url: "https://example.go.id/kebijakan",
      title: null,
      description: null,
    });

    expect(revisions.insert).not.toHaveBeenCalled();
  });
});

describe("createAttemptDatabase.persistSafeFailure", () => {
  it("inserts a failed result carrying the closed failure code, never a raw message", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const runs = fake.tables.get("web_scrape_runs")!;
    const items = fake.tables.get("web_scrape_items")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    runs.single.mockResolvedValueOnce({
      data: { job_id: "job-1", knowledge_space_id: SPACE },
      error: null,
    });
    revisions.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    items.single.mockResolvedValueOnce({ data: { id: "item-1" }, error: null });

    const rawMessage = "FIRECRAWL_UNAVAILABLE: Firecrawl tidak tersedia " + "x".repeat(500);
    await layer.persistSafeFailure({
      attemptId: "attempt-1",
      canonicalUrl: "https://example.go.id/beranda",
      code: rawMessage,
      retryable: true,
    });

    expect(revisions.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        result_kind: "content",
        state: "failed",
        attempt_id: "attempt-1",
        run_id: "attempt-1",
        canonical_url: "https://example.go.id/beranda",
        failure_code: rawMessage.slice(0, 100),
        retryable: true,
      }),
    );
  });

  it("updates the existing transient failure row in place instead of inserting a duplicate", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const runs = fake.tables.get("web_scrape_runs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    runs.single.mockResolvedValueOnce({
      data: { job_id: "job-1", knowledge_space_id: SPACE },
      error: null,
    });
    revisions.maybeSingle.mockResolvedValueOnce({ data: { id: "transient-1" }, error: null });

    await layer.persistSafeFailure({
      attemptId: "attempt-1",
      canonicalUrl: "https://example.go.id/beranda",
      code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });

    expect(revisions.update).toHaveBeenCalledWith({
      state: "failed",
      failure_code: "FIRECRAWL_UNAVAILABLE",
      retryable: true,
    });
    expect(revisions.insert).not.toHaveBeenCalled();
  });

  it("reopens a prior-attempt retrying failure in place instead of inserting a duplicate", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const runs = fake.tables.get("web_scrape_runs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    runs.single.mockResolvedValueOnce({
      data: { job_id: "job-1", knowledge_space_id: SPACE },
      error: null,
    });
    revisions.maybeSingle.mockResolvedValueOnce({ data: { id: "reopened-1" }, error: null });

    await layer.persistSafeFailure({
      attemptId: "attempt-2",
      canonicalUrl: "https://example.go.id/beranda",
      code: "SCRAPE_FAILED",
      retryable: true,
    });

    expect(revisions.update).toHaveBeenCalledWith({
      state: "failed",
      failure_code: "SCRAPE_FAILED",
      retryable: true,
    });
    expect(revisions.eq).toHaveBeenCalledWith("id", "reopened-1");
    expect(revisions.eq).toHaveBeenCalledWith("job_id", "job-1");
    expect(revisions.in).toHaveBeenCalledWith("state", ["failed", "retrying"]);
    expect(revisions.insert).not.toHaveBeenCalled();
  });
});

describe("createAttemptDatabase.upsertJobPage", () => {
  it("upserts the page row keyed by (knowledge_space_id, canonical_url)", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const items = fake.tables.get("web_scrape_items")!;
    items.single.mockResolvedValueOnce({ data: { id: "item-1" }, error: null });

    const result = await layer.upsertJobPage({
      ref: { jobId: "job-1", spaceId: SPACE, sourceUrl: "https://example.go.id/beranda" },
      canonicalUrl: "https://example.go.id/beranda",
    });

    expect(result).toEqual({ itemId: "item-1" });
    expect(items.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledge_space_id: SPACE,
        canonical_url: "https://example.go.id/beranda",
      }),
      { onConflict: "knowledge_space_id,canonical_url" },
    );
    expect(fake.tables.get("web_scrape_configs")!.insert).not.toHaveBeenCalled();
  });
});

describe("createAttemptDatabase.finishAcquisition", () => {
  it("derives the state from fresh DB counts and persists the closed 7-key counts JSON", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const jobs = fake.tables.get("web_scrape_jobs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    jobs.single.mockResolvedValueOnce({
      data: { operation: "scrape", state: "scraping", cancel_requested_at: null, deleted_at: null },
      error: null,
    });
    revisions.then.mockImplementationOnce((resolve: (value: unknown) => unknown) =>
      resolve({
        data: [{ result_kind: "content", state: "failed" }],
        error: null,
      }),
    );

    await layer.finishAcquisition("job-1", { nextState: "failed" });

    expect(jobs.update).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "failed",
        counts: {
          discovered: 0,
          acquired: 1,
          failed: 1,
          needsReview: 0,
          indexing: 0,
          indexed: 0,
          rejected: 0,
        },
        last_error_code: "ACQUISITION_FAILED",
        last_error_summary: safeFailureSummary("ACQUISITION_FAILED"),
        terminal_at: expect.any(String),
      }),
    );
  });

  it("derives purging for a map job whose complete discovery set is durable", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const jobs = fake.tables.get("web_scrape_jobs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    jobs.single.mockResolvedValueOnce({
      data: { operation: "map", state: "scraping", cancel_requested_at: null, deleted_at: null },
      error: null,
    });
    revisions.then.mockImplementationOnce((resolve: (value: unknown) => unknown) =>
      resolve({
        data: [
          { result_kind: "discovery", state: "discovered" },
          { result_kind: "discovery", state: "discovered" },
        ],
        error: null,
      }),
    );

    await layer.finishAcquisition("job-1", { nextState: "purging" });

    expect(jobs.update).toHaveBeenCalledWith(expect.objectContaining({ state: "purging" }));
  });

  it("commits cancelled when the job already records cancellation intent", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const jobs = fake.tables.get("web_scrape_jobs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    jobs.single.mockResolvedValueOnce({
      data: {
        operation: "scrape",
        state: "scraping",
        cancel_requested_at: "2026-07-25T12:00:00.000Z",
        deleted_at: null,
      },
      error: null,
    });
    revisions.then.mockImplementationOnce((resolve: (value: unknown) => unknown) =>
      resolve({ data: [], error: null }),
    );

    await layer.finishAcquisition("job-1", { nextState: "needs_review" });

    expect(jobs.update).toHaveBeenCalledWith(expect.objectContaining({ state: "cancelled" }));
  });

  it("keeps the prior non-queued state when derivation is queued, mirroring the recompute wrapper", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const jobs = fake.tables.get("web_scrape_jobs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    jobs.single.mockResolvedValueOnce({
      data: { operation: "map", state: "scraping", cancel_requested_at: null, deleted_at: null },
      error: null,
    });
    revisions.then.mockImplementationOnce((resolve: (value: unknown) => unknown) =>
      resolve({
        data: [
          { result_kind: "discovery", state: "discovered" },
          { result_kind: "content", state: "failed" },
        ],
        error: null,
      }),
    );

    await layer.finishAcquisition("job-1", { nextState: "purging" });

    expect(jobs.update).toHaveBeenCalledWith(expect.objectContaining({ state: "scraping" }));
  });

  it("keeps a content job scraping while any result is still in flight", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const jobs = fake.tables.get("web_scrape_jobs")!;
    const revisions = fake.tables.get("web_scrape_item_revisions")!;
    jobs.single.mockResolvedValueOnce({
      data: { operation: "scrape", state: "scraping", cancel_requested_at: null, deleted_at: null },
      error: null,
    });
    revisions.then.mockImplementationOnce((resolve: (value: unknown) => unknown) =>
      resolve({
        data: [{ result_kind: "content", state: "processing" }],
        error: null,
      }),
    );

    await layer.finishAcquisition("job-1", { nextState: "needs_review" });

    expect(jobs.update).toHaveBeenCalledWith(expect.objectContaining({ state: "scraping" }));
  });
});

describe("createAttemptDatabase.transitionResultToNeedsReview", () => {
  it("invokes the transition RPC from processing to needs_review under the attempt lease", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);

    await layer.transitionResultToNeedsReview("result-1", "worker-1");

    expect(fake.rpc).toHaveBeenCalledWith("transition_web_scrape_result", {
      result_id: "result-1",
      expected_state: "processing",
      next_state: "needs_review",
      worker_id: "worker-1",
    });
  });
});

describe("createAttemptDatabase.setAttemptFirecrawlJobId", () => {
  it("persists the Firecrawl job id on the attempt row", async () => {
    const fake = makeFakeDb();
    const layer = dbLayer(fake);
    const runs = fake.tables.get("web_scrape_runs")!;

    await layer.setAttemptFirecrawlJobId("attempt-1", "fc-1");

    expect(runs.update).toHaveBeenCalledWith({ firecrawl_job_id: "fc-1" });
    expect(runs.eq).toHaveBeenCalledWith("id", "attempt-1");
  });
});
