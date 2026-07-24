# Firecrawl Candidate Worker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated scheduler/scraping worker that executes Scrape, Batch scrape, Map, Crawl, scheduled synchronization, and manual Rescrape while persisting recoverable run state and processing only new or changed content in isolated candidate workspaces.

**Architecture:** A small orchestration core depends on explicit database, storage, Firecrawl, downloader, and LightRAG ports so run recovery is unit-testable. Run/config leases and upstream job IDs are durable; every acquired result is independently validated, stored, checksummed, compared, and either recorded as unchanged or uploaded to the run-scoped candidate workspace.

**Tech Stack:** Node.js 22, TypeScript 6, Supabase JS, Firecrawl v2 adapter, Undici, Cheerio/Turndown normalization, LightRAG adapter v1, `cron-parser` 5.3, Vitest.

## Global Constraints

- This worker is separate from `worker/knowledge-worker.ts`.
- Map records `discovered` items and never invokes LightRAG.
- Batch/crawl item failures do not fail successful siblings.
- Only new or changed normalized content creates a candidate revision.
- Candidate workspace is exactly `HMAC(secret, "candidate:" + institution_id + ":" + run_id)`.
- Candidate document keys are server-derived and opaque.
- Every service-role read rechecks institution/config/run/item/revision/agent scope.
- Cancellation stops new discovery/dispatch, asks Firecrawl to cancel, and lets in-flight atomic work settle.
- Orphaned leases resume from persisted boundaries without duplicate upstream or LightRAG mutations.
- Retry uses exponential backoff with jitter and a maximum attempt count.

---

### Task 1: Add candidate workspace and document identity

**Files:**
- Modify: `systems/platform/web/lib/lightrag/keys.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-keys.test.ts`

**Interfaces:**
- Consumes: existing 32-byte base64 `LIGHTRAG_WORKSPACE_SECRET`.
- Produces:
  - `deriveCandidateWorkspaceKey({ secret, institutionId, runId }): string`
  - `deriveCandidateDocumentKey({ secret, institutionId, runId, revisionId }): string`

- [ ] **Step 1: Add failing key derivation tests**

Append to `systems/platform/web/tests/unit/lightrag-keys.test.ts`:

```typescript
import {
  deriveCandidateDocumentKey,
  deriveCandidateWorkspaceKey,
} from "@/lib/lightrag/keys";

const runId = "00000000-0000-4000-8000-000000000006";

it("implements the approved candidate workspace formula exactly", () => {
  const expected = createHmac("sha256", Buffer.from(secret, "base64"))
    .update(`candidate:${institutionId}:${runId}`)
    .digest("hex");
  expect(deriveCandidateWorkspaceKey({ secret, institutionId, runId })).toBe(expected);
  expect(expected).not.toBe(deriveWorkspaceKey({ secret, institutionId, agentId }));
});

it("domain-separates candidate documents by run and revision", () => {
  const key = deriveCandidateDocumentKey({
    secret, institutionId, runId, revisionId,
  });
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(key).not.toBe(deriveDocumentKey({
    secret, institutionId, agentId, sourceId, revisionId,
  }));
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-keys.test.ts
```

Expected: FAIL because the candidate functions are not exported.

- [ ] **Step 3: Implement the exact derivations**

Append to `systems/platform/web/lib/lightrag/keys.ts`:

```typescript
export function deriveCandidateWorkspaceKey(input: {
  secret: string;
  institutionId: string;
  runId: string;
}) {
  const institutionId = uuid.parse(input.institutionId);
  const runId = uuid.parse(input.runId);
  return createHmac("sha256", key(input.secret))
    .update(`candidate:${institutionId}:${runId}`)
    .digest("hex");
}

export function deriveCandidateDocumentKey(input: {
  secret: string;
  institutionId: string;
  runId: string;
  revisionId: string;
}) {
  const fields = [
    uuid.parse(input.institutionId),
    uuid.parse(input.runId),
    uuid.parse(input.revisionId),
  ];
  return createHmac("sha256", key(input.secret))
    .update(`candidate-document:v1:${fields.join(":")}`)
    .digest("hex");
}
```

- [ ] **Step 4: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/lightrag-keys.test.ts
```

Expected: PASS.

```bash
git add systems/platform/web/lib/lightrag/keys.ts \
  systems/platform/web/tests/unit/lightrag-keys.test.ts
git commit -m "feat(scraping): derive isolated candidate keys"
```

### Task 2: Add candidate ingestion without serving activation

**Files:**
- Create: `systems/platform/web/lib/web-scraping/candidate.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-candidate.test.ts`

**Interfaces:**
- Consumes: `LightRagClient`, candidate key derivation, and one persisted candidate revision.
- Produces:
  - `ingestCandidate(input): Promise<CandidateIngestionResult>`
  - `deleteCandidate(input): Promise<void>`
- Does not call `activate_lightrag_revision` or write `lightrag_document_mappings`.

- [ ] **Step 1: Write the failing isolation test**

Create `systems/platform/web/tests/unit/web-scrape-candidate.test.ts`:

```typescript
import { describe, expect, it, vi } from "vitest";
import { ingestCandidate } from "@/lib/web-scraping/candidate";

const ids = {
  institutionId: "00000000-0000-4000-8000-000000000001",
  runId: "00000000-0000-4000-8000-000000000002",
  revisionId: "00000000-0000-4000-8000-000000000003",
};

describe("candidate ingestion", () => {
  it("waits for processing in a run workspace without serving activation", async () => {
    const states = ["pending", "processing", "processed"];
    const client = {
      getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
      uploadDocument: vi.fn(async () => ({ status: "pending" })),
      getDocument: vi.fn(async () => ({
        status: states.shift() ?? "processed",
        failure: null,
      })),
    };
    const result = await ingestCandidate({
      ...ids,
      workspaceSecret: Buffer.alloc(32, 7).toString("base64"),
      bytes: new TextEncoder().encode("# FAQ"),
      mediaType: "text/markdown",
      client: client as never,
      signal: AbortSignal.timeout(5_000),
      pollMilliseconds: 0,
    });
    expect(result).toMatchObject({
      pipelineHash: "d".repeat(64),
      state: "processed",
    });
    expect(client.uploadDocument).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-candidate.test.ts
```

Expected: FAIL with missing candidate module.

- [ ] **Step 3: Implement idempotent candidate ingestion**

Create `systems/platform/web/lib/web-scraping/candidate.ts`:

```typescript
import "server-only";
import { createHash } from "node:crypto";
import type { LightRagClient } from "@/lib/lightrag/client";
import {
  deriveCandidateDocumentKey,
  deriveCandidateWorkspaceKey,
} from "@/lib/lightrag/keys";
import { mutationIdempotencyKey } from "@/lib/lightrag/lifecycle";

const wait = (milliseconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });

export async function ingestCandidate(input: {
  workspaceSecret: string;
  institutionId: string;
  runId: string;
  revisionId: string;
  mediaType:
    | "application/pdf" | "text/plain" | "text/markdown" | "text/x-markdown"
    | "text/html" | "image/png" | "image/jpeg" | "image/webp"
    | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    | "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  bytes: Uint8Array;
  client: LightRagClient;
  signal: AbortSignal;
  pollMilliseconds?: number;
}) {
  const workspaceKey = deriveCandidateWorkspaceKey(input);
  const documentKey = deriveCandidateDocumentKey(input);
  const contentChecksum = createHash("sha256").update(input.bytes).digest("hex");
  const readiness = await input.client.getReadiness(workspaceKey, input.signal);
  await input.client.uploadDocument(
    workspaceKey,
    {
      documentKey,
      filename: documentKey,
      mediaType: input.mediaType,
      contentChecksum,
      pipelineHash: readiness.pipelineHash,
    },
    input.bytes,
    mutationIdempotencyKey(
      "insert",
      input.revisionId,
      contentChecksum,
      readiness.pipelineHash,
    ),
    input.signal,
  );
  for (;;) {
    const status = await input.client.getDocument(
      workspaceKey,
      documentKey,
      input.signal,
    );
    if (status.status === "processed") {
      const derivativeBytes = status.derivative
        ? await input.client.downloadDerivative(
            workspaceKey,
            documentKey,
            input.signal,
          )
        : null;
      return {
        workspaceKey,
        documentKey,
        contentChecksum,
        pipelineHash: readiness.pipelineHash,
        state: "processed" as const,
        derivativeBytes,
      };
    }
    if (status.status === "failed") {
      throw Object.assign(
        new Error(status.failure?.code ?? "PROCESSING_FAILED"),
        {
          code: status.failure?.code ?? "PROCESSING_FAILED",
          retryable: status.failure?.retryable ?? true,
        },
      );
    }
    await wait(input.pollMilliseconds ?? 1_000, input.signal);
  }
}

export async function deleteCandidate(input: {
  client: LightRagClient;
  workspaceKey: string;
  documentKey: string;
  revisionId: string;
  checksum: string;
  pipelineHash: string;
  signal: AbortSignal;
}) {
  await input.client.deleteDocument(
    input.workspaceKey,
    input.documentKey,
    mutationIdempotencyKey(
      "delete",
      input.revisionId,
      input.checksum,
      input.pipelineHash,
    ),
    input.signal,
  );
  for (;;) {
    const status = await input.client.getDocument(
      input.workspaceKey,
      input.documentKey,
      input.signal,
    );
    if (status.status === "deleted") return;
    if (status.status === "failed") {
      throw Object.assign(new Error("DELETE_FAILED"), {
        code: "DELETE_FAILED",
        retryable: true,
      });
    }
    await wait(1_000, input.signal);
  }
}
```

- [ ] **Step 4: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-candidate.test.ts \
  tests/unit/lightrag-lifecycle.test.ts
```

Expected: PASS; serving lifecycle tests are unchanged.

```bash
git add systems/platform/web/lib/web-scraping/candidate.ts \
  systems/platform/web/tests/unit/web-scrape-candidate.test.ts
git commit -m "feat(scraping): ingest isolated candidates"
```

### Task 3: Build the acquisition pipeline as a pure orchestration service

**Files:**
- Create: `systems/platform/web/lib/web-scraping/pipeline.ts`
- Create: `systems/platform/web/lib/web-scraping/worker-types.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-worker.test.ts`

**Interfaces:**
- Consumes: `WorkerPorts`, a claimed immutable run/config snapshot, and an abort signal.
- Produces: `processScrapeRun(run, ports, signal): Promise<RunSummary>`.

- [ ] **Step 1: Define the worker ports**

Create `systems/platform/web/lib/web-scraping/worker-types.ts`:

```typescript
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
};

export type WorkerPorts = {
  firecrawl: {
    scrape(input: { url: string; excludeTags: string[] }, signal: AbortSignal): Promise<FirecrawlDocument>;
    map(input: { url: string; limit: number }, signal: AbortSignal): Promise<FirecrawlDiscovery[]>;
    startBatch(input: { urls: string[] }, signal: AbortSignal): Promise<{ jobId: string }>;
    startCrawl(input: {
      url: string; limit: number; maxDiscoveryDepth: number;
      includePaths: string[]; excludePaths: string[];
    }, signal: AbortSignal): Promise<{ jobId: string }>;
    getJobPage(jobId: string, cursor: string | null, signal: AbortSignal): Promise<FirecrawlJobPage>;
    cancel(jobId: string, signal: AbortSignal): Promise<void>;
  };
  assets: {
    fetch(input: {
      url: string;
      run: ClaimedScrapeRun;
      publicationDate: string | null;
    }, signal: AbortSignal): Promise<AcquiredAsset>;
  };
  database: {
    setRunState(runId: string, state: string, fields?: Record<string, unknown>): Promise<void>;
    upsertDiscovery(input: {
      run: ClaimedScrapeRun; canonicalUrl: string; metadata: Record<string, unknown>;
    }): Promise<{ itemId: string }>;
    findChecksum(itemId: string, normalizedChecksum: string): Promise<boolean>;
    recordSkipped(input: {
      runId: string;
      itemId: string;
      reason: "UNCHANGED" | "OUTSIDE_DATE_BOUND";
    }): Promise<void>;
    createRevision(input: {
      run: ClaimedScrapeRun; itemId: string; document: AcquiredDocument;
      prepared: PreparedCandidate;
    }): Promise<{
      revisionId: string;
      workspaceKey: string;
      documentKey: string;
      artifact: CandidateArtifact;
    }>;
    markReady(input: {
      revisionId: string; pipelineHash: string; expiresAt: string;
    }): Promise<void>;
    markItemFailed(input: {
      runId: string; itemId: string; code: string; retryable: boolean; phase: string;
    }): Promise<void>;
    completeRun(runId: string, summary: RunSummary): Promise<void>;
  };
  storage: {
    prepare(input: {
      run: ClaimedScrapeRun; document: AcquiredDocument;
    }): Promise<PreparedCandidate>;
    persist(input: {
      artifact: CandidateArtifact; prepared: PreparedCandidate;
    }): Promise<void>;
    persistDerivative(input: {
      artifact: CandidateArtifact; bytes: Uint8Array;
    }): Promise<void>;
  };
  candidate: {
    ingest(input: {
      run: ClaimedScrapeRun; revisionId: string; artifact: CandidateArtifact;
      bytes: Uint8Array; signal: AbortSignal;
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

export type AcquiredDocument =
  | { kind: "page"; page: FirecrawlDocument }
  | AcquiredAsset;
```

- [ ] **Step 2: Write failing operation tests**

Create `systems/platform/web/tests/unit/web-scrape-worker.test.ts` with this
table-driven assertion:

```typescript
it.each(["scrape", "batch_scrape", "crawl"] as const)(
  "%s processes siblings independently and skips an unchanged checksum",
  async (operation) => {
    const ports = workerPortsFixture({
      operation,
      documents: [changedDocument, unchangedDocument, failedDocument],
      existingChecksums: new Set([unchangedChecksum]),
    });
    const summary = await processScrapeRun(
      runFixture(operation),
      ports,
      AbortSignal.timeout(5_000),
    );
    expect(summary).toEqual({
      discovered: 3,
      fetched: 2,
      processed: 1,
      unchanged: 1,
      failed: 1,
    });
    expect(ports.candidate.ingest).toHaveBeenCalledOnce();
  },
);

it("map stores discoveries without storage or candidate work", async () => {
  const ports = workerPortsFixture({
    operation: "map",
    discoveries: [{ url: "https://example.go.id/berita/1", title: "One", description: null }],
  });
  await processScrapeRun(runFixture("map"), ports, AbortSignal.timeout(5_000));
  expect(ports.storage.persist).not.toHaveBeenCalled();
  expect(ports.candidate.ingest).not.toHaveBeenCalled();
});
```

Define `workerPortsFixture`, `runFixture`, and the three document fixtures in the same test file as typed `vi.fn()` ports; no network or Supabase credentials are used.

- [ ] **Step 3: Run tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-worker.test.ts
```

Expected: FAIL because `pipeline.ts` does not exist.

- [ ] **Step 4: Implement operation dispatch and per-item isolation**

Create `systems/platform/web/lib/web-scraping/pipeline.ts` with this operation
dispatch:

```typescript
export async function processScrapeRun(
  run: ClaimedScrapeRun,
  ports: WorkerPorts,
  signal: AbortSignal,
): Promise<RunSummary> {
  const summary: RunSummary = {
    discovered: 0, fetched: 0, processed: 0, unchanged: 0, failed: 0,
  };
  await ports.database.setRunState(run.id, "acquiring");

  if (run.operation === "map") {
    const discoveries = await ports.firecrawl.map({
      url: run.seedUrls[0],
      limit: run.maxItems ?? run.maxPages ?? 100,
    }, signal);
    for (const discovery of discoveries) {
      const validated = await assertUrlAllowed(discovery.url, run);
      await ports.database.upsertDiscovery({
        run,
        canonicalUrl: validated.canonicalUrl,
        metadata: { title: discovery.title, description: discovery.description },
      });
      summary.discovered += 1;
    }
    await ports.database.completeRun(run.id, summary);
    return summary;
  }

  const documents = await collectDocuments(
    run,
    ports.firecrawl,
    ports.assets,
    signal,
  );
  for await (const result of documents) {
    if (signal.aborted) throw signal.reason;
    let itemId = "";
    try {
      const validated = await assertUrlAllowed(
        result.document.kind === "page"
          ? result.document.page.finalUrl
          : result.document.finalUrl,
        run,
      );
      const item = await ports.database.upsertDiscovery({
        run,
        canonicalUrl: validated.canonicalUrl,
        metadata: result.document.kind === "page"
          ? result.document.page.metadata
          : {
              sourceURL: result.document.sourceUrl,
              url: result.document.finalUrl,
            },
      });
      itemId = item.itemId;
      summary.discovered += 1;
      const publicationDate = result.document.kind === "page"
        ? result.document.page.publicationDate
        : result.document.publicationDate;
      if (
        run.oldestContentDate
        && (
          publicationDate === null
          || publicationDate < run.oldestContentDate
        )
      ) {
        await ports.database.recordSkipped({
          runId: run.id,
          itemId,
          reason: "OUTSIDE_DATE_BOUND",
        });
        continue;
      }
      const prepared = await ports.storage.prepare({
        run, document: result.document,
      });
      summary.fetched += 1;
      if (await ports.database.findChecksum(
        itemId,
        prepared.normalizedChecksum,
      )) {
        await ports.database.recordSkipped({
          runId: run.id,
          itemId,
          reason: "UNCHANGED",
        });
        summary.unchanged += 1;
        continue;
      }
      const provisional = await ports.database.createRevision({
        run,
        itemId,
        document: result.document,
        prepared,
      });
      await ports.storage.persist({
        artifact: provisional.artifact,
        prepared,
      });
      const candidate = await ports.candidate.ingest({
        run,
        revisionId: provisional.revisionId,
        artifact: provisional.artifact,
        bytes: prepared.candidateBytes,
        signal,
      });
      if (
        candidate.workspaceKey !== provisional.workspaceKey
        || candidate.documentKey !== provisional.documentKey
      ) throw Object.assign(new Error("CANDIDATE_SCOPE_MISMATCH"), {
        code: "CANDIDATE_SCOPE_MISMATCH",
        retryable: false,
      });
      if (candidate.derivativeBytes) {
        await ports.storage.persistDerivative({
          artifact: provisional.artifact,
          bytes: candidate.derivativeBytes,
        });
      }
      await ports.database.markReady({
        revisionId: provisional.revisionId,
        pipelineHash: candidate.pipelineHash,
        expiresAt: new Date(
          Date.now() + run.candidateRetentionDays * 86_400_000,
        ).toISOString(),
      });
      summary.processed += 1;
    } catch (error) {
      summary.failed += 1;
      const failure = classifyKnowledgeFailure(error);
      if (itemId) await ports.database.markItemFailed({
        runId: run.id,
        itemId,
        code: failure.code,
        retryable: failure.retryable,
        phase: summary.fetched ? "processing" : "fetching",
      });
    }
  }
  await ports.database.completeRun(run.id, summary);
  return summary;
}
```

`completeRun` is one institution-scoped transaction: it writes the terminal
state and exact `counts`, clears the lease, stamps `completed_at`, and inserts
an `audit_events` row with action `web_scrape.run_completed`, run ID, terminal
state, and aggregate counts only. The Runs page treats the newest unseen
terminal run for the current admin session as the completion notification and
links to its durable detail; there is no email, scraped content, URL, or object
key in the notification/audit payload.

In the same file, implement `collectDocuments()` as an async generator:

- `scrape`: one `firecrawl.scrape`.
- `batch_scrape`: start once when `firecrawlJobId` is null, persist the ID through `setRunState`, then page `getJobPage`.
- `crawl`: the same durable start/poll/page flow with configured bounds.
- A partial job page yields successful documents and converts each upstream failure into an item failure.
- `cancelled` stops pagination; `failed` after partial pages preserves yielded successes.

For every page yielded by Firecrawl, first yield
`{ kind: "page", page: document }`, then inspect `document.links` in
deterministic URL order. For each link whose extension maps to an enabled
`assetTypes` entry, call `assets.fetch` with the page's normalized
`publicationDate` and yield the returned asset as its own durable item. If the
seed/final URL itself is an enabled binary type, fetch and yield the original
asset instead of treating Firecrawl Markdown as the cited original.

When `oldestContentDate` is configured, a page/direct asset with an unknown date
fails closed as `OUTSIDE_DATE_BOUND`; a linked asset inherits its parent page's
validated date. The adapter still applies a hard server limit of 1,000 pages
and 5,000 items even when date is the administrator's only explicit collection
bound, so unreliable upstream dates cannot create an unbounded traversal.

The production `createRevision` port allocates the revision UUID, derives both
keys immediately, and persists the revision plus exact keys in one database
transaction before candidate upload.

- [ ] **Step 5: Run focused tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/web-scrape-candidate.test.ts \
  tests/contract/firecrawl-adapter.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS for all four operation kinds and partial failures.

```bash
git add systems/platform/web/lib/web-scraping/pipeline.ts \
  systems/platform/web/lib/web-scraping/worker-types.ts \
  systems/platform/web/tests/unit/web-scrape-worker.test.ts
git commit -m "feat(scraping): orchestrate candidate acquisition"
```

### Task 4: Add production ports, scheduler, cancellation, and reconciliation

**Files:**
- Create: `systems/platform/web/lib/web-scraping/worker-repository.ts`
- Create: `systems/platform/web/lib/web-scraping/schedule.ts`
- Create: `systems/platform/web/lib/web-scraping/hostname-limiter.ts`
- Create: `systems/platform/web/worker/scraping-worker.ts`
- Modify: `systems/platform/web/package.json`
- Modify: `package-lock.json`
- Modify: `systems/platform/web/Dockerfile`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Create: `systems/platform/web/tests/unit/web-scrape-schedule.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-hostname-limiter.test.ts`
- Create: `systems/platform/web/tests/integration/web-scrape-worker.test.ts`

**Interfaces:**
- Consumes: Plan 00 lease RPCs, Task 3 orchestration ports, and `scrapingWorkerEnv()`.
- Produces: `npm run worker:scraping` and Compose service `platform-scraping-worker`.

- [ ] **Step 1: Add exact scheduler tests**

Create `systems/platform/web/tests/unit/web-scrape-schedule.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { nextSchedule } from "@/lib/web-scraping/schedule";

describe("institution schedule", () => {
  it("uses the institution timezone, enforces 15 minutes, and coalesces misses", () => {
    expect(nextSchedule({
      cron: "0 8 * * *",
      timezone: "Asia/Jakarta",
      now: new Date("2026-07-25T02:00:00Z"),
    }).toISOString()).toBe("2026-07-26T01:00:00.000Z");
    expect(() => nextSchedule({
      cron: "*/5 * * * *",
      timezone: "Asia/Jakarta",
      now: new Date("2026-07-25T02:00:00Z"),
    })).toThrow("WEB_SCRAPE_SCHEDULE_TOO_FREQUENT");
  });
});
```

- [ ] **Step 2: Add and implement the schedule dependency**

Run:

```bash
npm install --workspace @gemastik/platform-web cron-parser@5.3.0
```

Create `systems/platform/web/lib/web-scraping/schedule.ts`:

```typescript
import { CronExpressionParser } from "cron-parser";

export function nextSchedule(input: {
  cron: string;
  timezone: string;
  now: Date;
}) {
  const expression = CronExpressionParser.parse(input.cron, {
    currentDate: input.now,
    tz: input.timezone,
  });
  const first = expression.next().toDate();
  const second = expression.next().toDate();
  if (second.getTime() - first.getTime() < 15 * 60_000) {
    throw new Error("WEB_SCRAPE_SCHEDULE_TOO_FREQUENT");
  }
  return first;
}
```

- [ ] **Step 3: Add the server-owned hostname limiter**

Create `hostname-limiter.ts` with:

```typescript
export type HostnameLimiter = {
  withPermit<T>(
    hostname: string,
    operation: () => Promise<T>,
  ): Promise<T>;
};

export function createHostnameLimiter(input: {
  maxActivePerHostname: 2;
  minimumStartIntervalMs: 1_000;
  now?: () => number;
  wait?: (milliseconds: number) => Promise<void>;
}): HostnameLimiter;
```

The implementation keeps a FIFO queue and independent active/start timestamps
per canonical lowercase hostname. It releases in `finally`, deletes idle host
state, and never accepts limits from a run/config/browser value. In
`web-scrape-hostname-limiter.test.ts`, use injected `now`/`wait` to prove:

```typescript
expect(maxObservedActiveFor("example.go.id")).toBe(2);
expect(startTimesFor("example.go.id")).toEqual([0, 1_000, 2_000]);
expect(startTimesFor("other.go.id")[0]).toBe(0);
```

- [ ] **Step 4: Implement scoped production ports**

Create `systems/platform/web/lib/web-scraping/worker-repository.ts` with a `createWorkerPorts()` factory. Every query must include `.eq("institution_id", run.institutionId)` and the appropriate parent IDs. `storage.prepare` performs normalization/checksumming in memory; only changed content reaches `createRevision` and `storage.persist`. Storage paths must be:

```typescript
const base = `${run.institutionId}/web-scraping/${run.configId}/${itemId}/${revisionId}`;
const originalStorageKey = `${base}/original.${extensionFor(mediaType)}`;
const normalizedStorageKey = mediaType === "text/html" ? `${base}/normalized.md` : null;
const derivativeStorageKey = null;
```

For binaries, `normalizedChecksum` equals `rawChecksum`. Since canonical assets
upsert to one durable item per `(institution_id, config_id, canonical_url)`, the
checksum lookup skips repeated storage and parsing when the same binary is
rediscovered through multiple pages or later runs. It intentionally does not
deduplicate across configurations/target agents or institutions, so neither
existence nor object keys cross an authorization boundary.

The `createRevision` transaction must allocate `revisionId`, derive its candidate workspace/document keys, insert the revision, and return all three IDs. The persistence port uploads with `upsert: false`, verifies SHA-256 after download in the integration test, and removes uploaded objects if the database transaction fails.

- [ ] **Step 5: Implement the long-running worker**

Create `systems/platform/web/worker/scraping-worker.ts` with:

```typescript
const LEASE_SECONDS = 90;
const POLL_MS = 1_000;

export class ScrapingWorker {
  readonly workerId = `scraping-${process.pid}-${crypto.randomUUID()}`;
  private stopping = false;
  private active: Promise<void> | undefined;

  stop() { this.stopping = true; }
  async drain() { await this.active; }

  async run() {
    while (!this.stopping) {
      await this.claimSchedule();
      const claimed = await this.repository.claimRun(this.workerId, LEASE_SECONDS);
      if (!claimed) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        continue;
      }
      this.active = this.processWithLease(claimed);
      await this.active.finally(() => { this.active = undefined; });
    }
  }
}
```

`processWithLease` renews every 30 seconds, aborts on lease loss, checks `cancel_requested_at` before each dispatch, calls Firecrawl cancel once when an upstream job exists, classifies failure, and requeues with `min(3600, 10 * 2^attempt) + random(0..9)` seconds. A run with successes plus failures completes `completed_with_errors`; no successes and a permanent run failure completes `failed`.

Before an upstream start/scrape or direct asset fetch, `processWithLease`
acquires a server-owned hostname permit. The limiter allows at most two active
requests per hostname and spaces starts by at least one second; the global and
institution semaphores wrap it. Batch and Crawl additionally use the adapter's
fixed Firecrawl `maxConcurrency`/`delay` settings. These limits and the crawler
user agent are deployment policy, not configuration fields.

- [ ] **Step 6: Add the script and Compose service**

Add to `systems/platform/web/package.json`:

```json
"worker:scraping": "tsx --env-file-if-exists=.env.local --conditions=react-server worker/scraping-worker.ts"
```

Add a `scraping-worker` Dockerfile target using the same production dependencies as the existing worker target and command:

```dockerfile
CMD ["npm", "run", "worker:scraping", "--workspace", "@gemastik/platform-web"]
```

Add `platform-scraping-worker` to Platform Compose. It uses profile `worker`, depends on healthy `firecrawl-api` and `ai-plane-tunnel`, joins `platform-scraping` plus the AI tunnel network, receives Firecrawl and LightRAG secrets, and has global/institution concurrency limits. It does not publish a port.

- [ ] **Step 7: Add recovery integration tests**

Create `systems/platform/web/tests/integration/web-scrape-worker.test.ts` to prove:

1. an expired run lease is reclaimed with the same `firecrawl_job_id`;
2. a second worker cannot claim an unexpired run;
3. cancellation invokes upstream cancel once and prevents later pages;
4. unchanged content creates a run-item skip but no revision;
5. storage checksum mismatch fails permanently;
6. a restarted candidate upload reuses the same workspace/document/idempotency keys.

- [ ] **Step 8: Run worker gates and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-schedule.test.ts \
  tests/unit/web-scrape-hostname-limiter.test.ts \
  tests/unit/web-scrape-worker.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-worker.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS; hosted integration is `NOT RUN` without explicit credentials.

```bash
git add systems/platform/web/lib/web-scraping/worker-repository.ts \
  systems/platform/web/lib/web-scraping/schedule.ts \
  systems/platform/web/lib/web-scraping/hostname-limiter.ts \
  systems/platform/web/worker/scraping-worker.ts \
  systems/platform/web/package.json package-lock.json \
  systems/platform/web/Dockerfile systems/platform/compose.yml \
  systems/platform/compose.dev.yml \
  systems/platform/web/tests/unit/web-scrape-schedule.test.ts \
  systems/platform/web/tests/unit/web-scrape-hostname-limiter.test.ts \
  systems/platform/web/tests/integration/web-scrape-worker.test.ts
git commit -m "feat(scraping): run recoverable scheduled acquisitions"
```
