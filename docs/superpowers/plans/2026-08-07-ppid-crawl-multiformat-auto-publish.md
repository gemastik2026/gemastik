# PPID Crawl Multi-format dan Auto-publish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the existing Scrape Jobs Crawl flow so the PPID document listing discovers every pagination and approved download format, parses non-HTML files through LightRAG, indexes each successful item, and queues publication automatically.

**Architecture:** Keep the current Firecrawl Crawl job, worker lease loop, web-scrape result/artifact pipeline, index worker, and knowledge publication worker. Force Firecrawl to return links, admit only the narrow same-host PPID `/dokumen/<slug>/download` exception outside the listing path, fetch those links with the existing SSRF-safe asset fetcher, parse PDF/DOCX/XLSX/PPTX through the existing LightRAG Parse API, convert every acquired asset to the existing Markdown result contract, and enqueue publication from the indexed-result database boundary when `options.autoPublish` is true.

**Tech Stack:** TypeScript, Next.js/React, Vitest, Firecrawl client contracts, LightRAG Parse API, Supabase PostgreSQL migrations/RPCs, existing web-scrape and knowledge workers.

## Global Constraints

- Crawl uses the existing Scrape Jobs page and `operation: "crawl"`.
- Pagination query parameters remain enabled with `ignoreQueryParameters: false`.
- Approved media types are PDF, DOCX, XLSX, PPTX, plain text, Markdown, and HTML.
- `.doc`, `.xls`, `.ppt`, ODT, ODS, ZIP, external domains, schedulers, and authenticated documents remain unsupported.
- Public URL, DNS, redirect, host, path, content-type, magic-byte, timeout, and byte-size checks remain mandatory.
- One failed document records a safe item failure and does not stop other documents in the same Crawl job.
- Publication is queued only after the indexed revision and checksum have been verified; the existing publication worker performs serving publication.
- Use existing LightRAG media contracts and do not add a new adapter media type.

---

## File Map

### URL, request policy, and UI

- Create: `systems/platform/web/lib/web-scraping/document-scope.ts` — narrow PPID download-link matching and Crawl candidate scope.
- Modify: `systems/platform/web/lib/web-scraping/job-schema.ts` — defaulted `autoPublish` Crawl option.
- Modify: `systems/platform/web/lib/web-scraping/job-policy.ts` — preserve the boolean through execution clamping.
- Modify: `systems/platform/web/components/web-scraping/firecrawl-playground.tsx` — include the default in the Crawl draft payload.
- Modify: `systems/platform/web/components/web-scraping/crawl-request-form.tsx` — communicate that Crawl publishes successful indexed documents automatically.
- Test: `systems/platform/web/tests/unit/web-scrape-document-scope.test.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-job-schema.test.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-job-policy.test.ts`.
- Test: `systems/platform/web/tests/components/firecrawl-playground.test.tsx`.

### Asset acquisition and parsing

- Modify: `systems/platform/web/lib/web-scraping/assets.ts` — approve text media types and validate UTF-8 content in addition to existing binary magic checks.
- Create: `systems/platform/web/lib/web-scraping/asset-document.ts` — fetch an approved public download and return a Firecrawl-compatible Markdown document, using LightRAG Parse for binary formats.
- Modify: `systems/platform/web/lib/knowledge/parse-client.ts` — accept the existing optional `parseProfile` metadata field.
- Test: `systems/platform/web/tests/unit/web-scrape-assets.test.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-asset-document.test.ts`.

### Crawl pipeline and worker wiring

- Modify: `systems/platform/web/lib/web-scraping/worker-types.ts` — add the optional direct-document acquisition port without breaking existing test fixtures.
- Modify: `systems/platform/web/lib/web-scraping/pipeline.ts` — force `links`, accept the PPID path exception, fetch discovered download links, retry Firecrawl failures through the direct asset path, and keep partial-failure semantics.
- Modify: `systems/platform/web/worker/scraping-worker.ts` — construct the LightRAG Parse client and wire the direct acquisition port with the claimed attempt's host policy.
- Modify: `systems/platform/web/tests/unit/web-scrape-worker.test.ts` — prove links are forced, pagination is preserved, direct PDF/Office links are acquired, and unrelated URLs are rejected.

### Automatic publication boundary

- Create: `systems/platform/web/supabase/migrations/20260807100000_web_scrape_auto_publish.sql` — enqueue an idempotent publication job after an auto-publish scrape result becomes indexed.
- Modify: `systems/platform/web/tests/unit/web-scrape-job-migration.test.ts` — assert the migration watches `autoPublish`, uses indexed source/revision data, and creates the publication queue entry.

### End-to-end verification

- Create: `systems/platform/web/tests/integration/ppid-crawl-multiformat.test.ts` — fixture-backed Crawl integration covering listing pagination, direct PDF/Office fallback, partial failure, indexed boundary, and publication enqueue contract.
- Modify: `docs/superpowers/specs/2026-08-07-ppid-crawl-multiformat-auto-publish-design.md` only if implementation evidence requires a contract clarification.

---

### Task 1: Add the approved Crawl policy and narrow PPID URL scope

**Files:**
- Create: `systems/platform/web/lib/web-scraping/document-scope.ts`.
- Modify: `systems/platform/web/lib/web-scraping/job-schema.ts`.
- Modify: `systems/platform/web/lib/web-scraping/job-policy.ts`.
- Modify: `systems/platform/web/components/web-scraping/firecrawl-playground.tsx`.
- Modify: `systems/platform/web/components/web-scraping/crawl-request-form.tsx`.
- Test: `systems/platform/web/tests/unit/web-scrape-document-scope.test.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-job-schema.test.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-job-policy.test.ts`.
- Test: `systems/platform/web/tests/components/firecrawl-playground.test.tsx`.

**Interfaces:**
- Produces `isPpidDocumentDownloadUrl(sourceUrl: string, candidateUrl: string): boolean`.
- Produces `isCrawlCandidateInScope(sourceUrl: string, candidateUrl: string, maxPathDepth: number): boolean`.
- Produces `CrawlOptions.autoPublish: boolean`, defaulting to `true`.

- [ ] **Step 1: Write the failing URL-scope tests.**

```ts
it("accepts same-host PPID download paths from the listing page", () => {
  expect(isPpidDocumentDownloadUrl(
    "https://ppid.bojonegorokab.go.id/dokumen-publik",
    "https://ppid.bojonegorokab.go.id/dokumen/masterplan/download?page=1",
  )).toBe(true);
});

it("rejects external, lookalike, and non-download paths", () => {
  expect(isPpidDocumentDownloadUrl(
    "https://ppid.bojonegorokab.go.id/dokumen-publik",
    "https://evil.example/dokumen/masterplan/download",
  )).toBe(false);
  expect(isPpidDocumentDownloadUrl(
    "https://ppid.bojonegorokab.id/dokumen-publik",
    "https://ppid.bojonegorokab.id/dokumen-publik/download",
  )).toBe(false);
  expect(isCrawlCandidateInScope(
    "https://ppid.bojonegorokab.go.id/dokumen-publik",
    "https://ppid.bojonegorokab.go.id/dokumen-publik?page=2",
    0,
  )).toBe(true);
});
```

- [ ] **Step 2: Run the focused test and confirm it fails because the scope helpers do not exist.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-document-scope.test.ts`

Expected: FAIL with an import or missing-export error for `document-scope.ts`.

- [ ] **Step 3: Implement the scope helper with exact host and path checks.**

```ts
const PPID_LIST_PATH = "/dokumen-publik";
const PPID_DOWNLOAD_PATH = /^\/dokumen\/[^/]+\/download\/?$/;

export function isPpidDocumentDownloadUrl(sourceUrl: string, candidateUrl: string): boolean {
  const source = new URL(sourceUrl);
  const candidate = new URL(candidateUrl, source);
  return source.protocol === candidate.protocol
    && source.hostname === candidate.hostname
    && source.pathname.replace(/\/$/, "") === PPID_LIST_PATH
    && PPID_DOWNLOAD_PATH.test(candidate.pathname);
}

export function isCrawlCandidateInScope(
  sourceUrl: string,
  candidateUrl: string,
  maxPathDepth: number,
): boolean {
  if (isPpidDocumentDownloadUrl(sourceUrl, candidateUrl)) return true;
  const source = new URL(sourceUrl);
  const candidate = new URL(candidateUrl, source);
  if (source.hostname !== candidate.hostname) return false;
  const sourceSegments = source.pathname.split("/").filter(Boolean);
  const candidateSegments = candidate.pathname.split("/").filter(Boolean);
  return candidateSegments.length >= sourceSegments.length
    && sourceSegments.every((segment, index) => candidateSegments[index] === segment)
    && candidateSegments.length - sourceSegments.length <= maxPathDepth;
}
```

Invalid URLs must return `false` through a `try/catch`; they must never escape this helper as an exception.

- [ ] **Step 4: Add `autoPublish` to the strict Crawl schema and defaults.**

Add `autoPublish: z.boolean().default(true)` to `crawlOptionsSchema` and `autoPublish: true` to `DEFAULT_CRAWL_OPTIONS`. Copy it in `clampCrawlOptions` and in `makeDrafts()` so the submitted payload contains the persisted policy explicitly.

- [ ] **Step 5: Add the UI contract copy and assertions.**

Render a `FieldDescription` in the Crawl form with the exact message `Successful Crawl documents are indexed and published automatically.`. Assert the default Crawl payload has `autoPublish: true` and the existing Scrape/Map payloads do not gain that key.

- [ ] **Step 6: Run the policy, schema, and component tests.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-document-scope.test.ts tests/unit/web-scrape-job-schema.test.ts tests/unit/web-scrape-job-policy.test.ts tests/components/firecrawl-playground.test.tsx`

Expected: PASS, including existing strict-option and no-secret tests.

- [ ] **Step 7: Commit the policy boundary.**

```bash
git add systems/platform/web/lib/web-scraping/document-scope.ts systems/platform/web/lib/web-scraping/job-schema.ts systems/platform/web/lib/web-scraping/job-policy.ts systems/platform/web/components/web-scraping/firecrawl-playground.tsx systems/platform/web/components/web-scraping/crawl-request-form.tsx systems/platform/web/tests/unit/web-scrape-document-scope.test.ts systems/platform/web/tests/unit/web-scrape-job-schema.test.ts systems/platform/web/tests/unit/web-scrape-job-policy.test.ts systems/platform/web/tests/components/firecrawl-playground.test.tsx
git commit -m "feat: add PPID crawl scope and auto-publish policy"
```

### Task 2: Add content-aware asset acquisition and LightRAG parsing

**Files:**
- Modify: `systems/platform/web/lib/web-scraping/assets.ts`.
- Create: `systems/platform/web/lib/web-scraping/asset-document.ts`.
- Modify: `systems/platform/web/lib/knowledge/parse-client.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-assets.test.ts`.
- Test: `systems/platform/web/tests/unit/web-scrape-asset-document.test.ts`.

**Interfaces:**
- Produces `SUPPORTED_PUBLIC_DOCUMENT_MEDIA_TYPES: readonly MediaMimeType[]` containing PDF, DOCX, XLSX, PPTX, `text/plain`, `text/markdown`, `text/x-markdown`, and `text/html`.
- Produces `acquireAssetDocument(input, dependencies): Promise<FirecrawlDocument>`.
- `acquireAssetDocument` consumes the existing `fetchOriginalAsset`, a `LightRagParseClient`-compatible object, a parse workspace key, and an abort signal.

- [ ] **Step 1: Write failing MIME/magic and parser tests.**

```ts
it("accepts UTF-8 Markdown and rejects a disabled legacy Office MIME", async () => {
  const markdown = new TextEncoder().encode("# PPID\n\nIsi dokumen");
  const asset = await fetchOriginalAsset({
    url: "https://ppid.example/dokumen/a/download",
    policy,
    maxBytes: 1024,
    enabledTypes: ["text/markdown"],
  }, { dnsLookup, fetchImpl: responseWith(markdown, "text/markdown") });
  expect(asset.mediaType).toBe("text/markdown");
  await expect(fetchOriginalAsset({
    url: "https://ppid.example/dokumen/a/download",
    policy,
    maxBytes: 1024,
    enabledTypes: ["application/msword"],
  }, { dnsLookup, fetchImpl: responseWith(markdown, "application/msword") })).rejects.toMatchObject({
    code: "ASSET_TYPE_DISABLED",
  });
});

it("parses a DOCX fallback and returns a Firecrawl-compatible Markdown document", async () => {
  const parseClient = fakeParseClient("# Hasil DOCX");
  const document = await acquireAssetDocument({
    url: "https://ppid.example/dokumen/sop/download",
    allowedHosts: ["ppid.example"],
    workspaceKey: "a".repeat(64),
    signal: new AbortController().signal,
  }, { fetchAsset: fakeDocxAsset, parseClient, wait: vi.fn() });
  expect(document.markdown).toBe("# Hasil DOCX");
  expect(document.metadata.contentType).toContain("wordprocessingml.document");
  expect(parseClient.createParseJob).toHaveBeenCalledWith(
    "a".repeat(64),
    expect.objectContaining({ parseProfile: "knowledge", mediaType: expect.stringContaining("wordprocessingml") }),
    expect.any(Uint8Array),
    expect.stringMatching(/^[a-f0-9]{64}$/),
    expect.any(AbortSignal),
  );
});
```

- [ ] **Step 2: Run the focused asset tests and confirm the new cases fail.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-assets.test.ts tests/unit/web-scrape-asset-document.test.ts`

Expected: existing asset tests pass or reach the new assertions, while the new text/parser assertions fail before implementation.

- [ ] **Step 3: Extend the asset MIME union and validators.**

Add the four text media types to `MediaMimeType`. Add a UTF-8 validator to the `magic` table for text types; use `TextDecoder("utf-8", { fatal: true })` and reject malformed bytes with `ASSET_MAGIC_INVALID`. Keep the existing PDF/image/Office signatures unchanged. Export the 10 MB limit as `MAX_PUBLIC_DOCUMENT_BYTES` and pass the approved list to the direct fetcher.

- [ ] **Step 4: Allow `parseProfile` in the Parse client metadata type.**

Change the `createParseJob` metadata parameter to include `parseProfile?: "knowledge" | "chat-fast"`; leave the wire format and `parseJobMetadataSchema` validation unchanged because the schema already accepts the field.

- [ ] **Step 5: Implement `acquireAssetDocument` with deterministic parse jobs and checksums.**

Use this sequence:

```ts
const asset = await fetchAsset({
  url: input.url,
  policy: { allowedDomains: [...input.allowedHosts], includePaths: [], excludePaths: [] },
  maxBytes: MAX_PUBLIC_DOCUMENT_BYTES,
  enabledTypes: [...SUPPORTED_PUBLIC_DOCUMENT_MEDIA_TYPES],
});
const parseJobKey = sha256(
  `ppid-crawl-parse:v1:${input.workspaceKey}:${asset.finalUrl}:${asset.rawChecksum}`,
);
```

For text media, decode the bytes and return a document with the text in `markdown` (`html` receives the bytes only for `text/html`). For PDF and Office media, call `createParseJob` with `parseProfile: "knowledge"`, poll `queued`/`parsing` every two seconds, map parser failure code/retryability onto the thrown error, verify the manifest input checksum, download the Markdown artifact, verify its checksum, and return the decoded Markdown. Set `sourceUrl`, `finalUrl`, `title` from the safe URL basename, `publicationDate` from the asset, empty links/images/attributes, and allowlisted metadata containing URL and content type.

Use a dependency-injected `wait(milliseconds, signal)` in tests and production; always propagate the caller signal. Delete completed parse jobs in a best-effort `finally` after the Markdown artifact has been verified.

- [ ] **Step 6: Run the focused asset/parser tests.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-assets.test.ts tests/unit/web-scrape-asset-document.test.ts tests/unit/knowledge-parse-client.test.ts`

Expected: PASS with MIME, magic-byte, deterministic key, parser polling, checksum, and failure assertions.

- [ ] **Step 7: Commit the acquisition boundary.**

```bash
git add systems/platform/web/lib/web-scraping/assets.ts systems/platform/web/lib/web-scraping/asset-document.ts systems/platform/web/lib/knowledge/parse-client.ts systems/platform/web/tests/unit/web-scrape-assets.test.ts systems/platform/web/tests/unit/web-scrape-asset-document.test.ts
git commit -m "feat: parse approved PPID document assets"
```

### Task 3: Wire direct links and partial-failure behavior into Crawl

**Files:**
- Modify: `systems/platform/web/lib/web-scraping/worker-types.ts`.
- Modify: `systems/platform/web/lib/web-scraping/pipeline.ts`.
- Modify: `systems/platform/web/tests/unit/web-scrape-worker.test.ts`.

**Interfaces:**
- Adds optional `ScrapeAcquisitionPorts.acquireDocument(input: { attempt: ClaimedScrapeAttempt; url: string; signal: AbortSignal }): Promise<FirecrawlDocument>`.
- `processCrawlAttempt` consumes `isCrawlCandidateInScope` and `isPpidDocumentDownloadUrl` from Task 1.

- [ ] **Step 1: Add failing Crawl pipeline tests.**

```ts
it("always asks Firecrawl Crawl for links and preserves pagination query parameters", async () => {
  const ports = portsFixture();
  const claimed = attemptFixture("crawl", {
    sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen-publik",
    firecrawlJobId: null,
  });
  (ports.firecrawl.startCrawl as ReturnType<typeof vi.fn>).mockResolvedValue({ jobId: "fc-1" });
  (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(completeCrawlPage([]));
  await processClaimedAttempt(claimed, ports, new AbortController().signal);
  expect(ports.firecrawl.startCrawl).toHaveBeenCalledWith(
    expect.objectContaining({ ignoreQueryParameters: false, scrape: expect.objectContaining({ formats: expect.arrayContaining(["links"]) }) }),
    expect.any(AbortSignal),
  );
});

it("fetches a PPID Office download link even when Firecrawl only returns the listing page", async () => {
  const ports = portsFixture();
  const claimed = attemptFixture("crawl", { sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen-publik", firecrawlJobId: "fc-1" });
  const listing = makeDoc({
    finalUrl: claimed.sourceUrl,
    links: [
      "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
      "https://other.example/dokumen/nope/download",
    ],
  });
  (ports.firecrawl.getJobPage as ReturnType<typeof vi.fn>).mockResolvedValue(completeCrawlPage([listing]));
  (ports.acquireDocument as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc({
    sourceUrl: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
    finalUrl: "https://ppid.bojonegorokab.go.id/dokumen/sop/download",
    title: "SOP",
    markdown: "# SOP",
  }));
  await processClaimedAttempt(claimed, ports, new AbortController().signal);
  expect(ports.acquireDocument).toHaveBeenCalledTimes(1);
  expect(ports.persistAcquiredDocument).toHaveBeenCalledWith(expect.objectContaining({ document: expect.objectContaining({ title: "SOP" }) }));
});
```

- [ ] **Step 2: Run the worker tests and confirm the new cases fail.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-worker.test.ts`

Expected: FAIL because Crawl does not yet force `links` and `ScrapeAcquisitionPorts` has no direct acquisition path.

- [ ] **Step 3: Add the optional direct acquisition port and force links in Crawl input.**

Extend `ScrapeAcquisitionPorts` with the optional method so old fixtures remain valid. In `buildCrawlInput`, build the nested scrape input once and return `formats: [...new Set([...scrape.formats, "links"])]`; do not add `autoPublish` to the Firecrawl payload.

- [ ] **Step 4: Replace the old path predicate with the Task 1 scope helper.**

Use `isCrawlCandidateInScope(attempt.sourceUrl, finalOrSourceUrl, options.maxPathDepth)` for Firecrawl documents and failures. This admits listing pagination and the exact PPID download exception while rejecting other hosts and paths before persistence.

- [ ] **Step 5: Process discovered PPID links with deduplication and safe failure recording.**

For every in-scope Firecrawl document, canonicalize its `links`, select only `isPpidDocumentDownloadUrl(attempt.sourceUrl, link)`, and process each URL once per attempt. Call `acquireDocument` when present, pass the returned document to `persistAcquiredDocument`, set `persistedAny = true` on success, and classify/persist failures without aborting the page loop. If the port is absent, record non-retryable `ASSET_ACQUISITION_UNAVAILABLE` for that link.

- [ ] **Step 6: Recover Firecrawl failures for PPID download URLs.**

Before recording a Firecrawl page failure, if its URL is a PPID download URL and the direct port exists, run the same direct acquisition helper. Only persist the Firecrawl failure when the direct path also fails. Keep non-PPID failure handling unchanged.

- [ ] **Step 7: Run the worker suite and verify all old behavior remains green.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-worker.test.ts tests/integration/web-scrape-recovery.test.ts`

Expected: PASS for depth filtering, lease loss, cancellation, pagination polling, partial failures, direct-link fallback, and legacy batch behavior.

- [ ] **Step 8: Commit the Crawl pipeline.**

```bash
git add systems/platform/web/lib/web-scraping/worker-types.ts systems/platform/web/lib/web-scraping/pipeline.ts systems/platform/web/tests/unit/web-scrape-worker.test.ts
git commit -m "feat: acquire PPID document links during crawl"
```

### Task 4: Wire the production scraping worker to LightRAG Parse

**Files:**
- Modify: `systems/platform/web/worker/scraping-worker.ts`.
- Modify: `systems/platform/web/tests/unit/web-scrape-worker.test.ts` only when a production port type assertion requires a fixture update.

**Interfaces:**
- Production `buildAcquisitionPorts(attempt)` supplies `acquireDocument` using `acquireAssetDocument`.
- The parse workspace is `deriveWorkspaceKey({ secret: env.LIGHTRAG_WORKSPACE_SECRET, agentId: GLOBAL_AGENT_ID })`.

- [ ] **Step 1: Write the production wiring contract assertion.**

Add a test or static contract assertion that the scraping worker imports `LightRagParseClient`, `deriveWorkspaceKey`, `GLOBAL_AGENT_ID`, and `acquireAssetDocument`, and that the returned ports object has `acquireDocument`.

- [ ] **Step 2: Implement worker wiring with the existing server environment.**

Inside `buildAcquisitionPorts`, create `LightRagParseClient` with `env.LIGHTRAG_ADAPTER_URL`, `env.LIGHTRAG_SERVICE_TOKEN`, `env.LIGHTRAG_SIGNING_SECRET`, and `timeoutMs: 300_000`. Add:

```ts
acquireDocument: ({ url, signal }) => acquireAssetDocument(
  {
    url,
    allowedHosts: policyHostsFor(attempt) ?? [],
    workspaceKey: parseWorkspaceKey,
    signal,
  },
  { parseClient },
),
```

Keep the existing `validatePublicUrlPort` host derivation so redirects are independently checked by the asset fetcher and by persistence.

- [ ] **Step 3: Run the worker typecheck and focused tests.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-worker.test.ts` and `npm run typecheck --workspace @gemastik/platform-web`.

Expected: PASS with no `ScrapeAcquisitionPorts` or LightRAG metadata type errors.

- [ ] **Step 4: Commit the production wiring.**

```bash
git add systems/platform/web/worker/scraping-worker.ts systems/platform/web/tests/unit/web-scrape-worker.test.ts
git commit -m "feat: wire scraping worker document parser"
```

### Task 5: Queue automatic publication after indexed revisions

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260807100000_web_scrape_auto_publish.sql`.
- Modify: `systems/platform/web/tests/unit/web-scrape-job-migration.test.ts`.

**Interfaces:**
- The migration creates `private.enqueue_web_scrape_auto_publication()` and an `AFTER UPDATE OF state` trigger on `public.web_scrape_item_revisions`.
- The trigger reads `web_scrape_jobs.request_options ->> 'autoPublish'`, `NEW.knowledge_source_id`, `NEW.promoted_revision_id`, and `knowledge_space_id`.

- [ ] **Step 1: Add the failing migration contract test.**

```ts
it("enqueues publish after an auto-publish result is indexed", () => {
  expect(migration).toContain("request_options ->> 'autoPublish'");
  expect(migration).toContain("after update of state on public.web_scrape_item_revisions");
  expect(migration).toContain("insert into public.knowledge_publication_jobs");
  expect(migration).toContain("NEW.promoted_revision_id");
  expect(migration).toContain("publication_action = 'publish'");
});
```

- [ ] **Step 2: Run the migration contract test and confirm the new migration is absent.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-job-migration.test.ts`

Expected: FAIL until the migration and contract test are added.

- [ ] **Step 3: Implement the trigger function and trigger.**

The function must return immediately unless `OLD.state` is not `indexed`, `NEW.state = 'indexed'`, `request_options ->> 'autoPublish' = 'true'`, and both source/revision IDs are present. It must lock/read the source, skip if that revision is already active or an active publication job exists, then insert:

```sql
insert into public.knowledge_publication_jobs (
  source_id, revision_id, action, idempotency_key, request_checksum, knowledge_space_id
) values (
  new.knowledge_source_id,
  new.promoted_revision_id,
  'publish',
  md5(v_source.knowledge_space_id::text || ':publish:' || new.knowledge_source_id::text || ':' || new.promoted_revision_id::text)::uuid,
  encode(sha256(convert_to(new.knowledge_source_id::text || ':' || new.promoted_revision_id::text, 'UTF8')), 'hex'),
  v_source.knowledge_space_id
)
on conflict (idempotency_key, knowledge_space_id) do update
set revision_id = excluded.revision_id, request_checksum = excluded.request_checksum;
```

Then set `knowledge_sources.publication_action = 'publish'` and clear `publication_failure_code`. The trigger must be idempotent, remain inside the indexing transaction, and never recreate a completed job for an already-active revision.

- [ ] **Step 4: Run the migration contract test and SQL formatting checks.**

Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/web-scrape-job-migration.test.ts` and `git diff --check`.

Expected: PASS with a migration that uses owner-scoped `knowledge_space_id` columns and no legacy `institution_id` publication insert.

- [ ] **Step 5: Commit the publication boundary.**

```bash
git add systems/platform/web/supabase/migrations/20260807100000_web_scrape_auto_publish.sql systems/platform/web/tests/unit/web-scrape-job-migration.test.ts
git commit -m "feat: auto-queue publication for indexed scrapes"
```

### Task 6: Add fixture-backed end-to-end coverage and finish verification

**Files:**
- Create: `systems/platform/web/tests/integration/ppid-crawl-multiformat.test.ts`.
- Modify: `systems/platform/web/tests/unit/web-scrape-job-schema.test.ts` and `systems/platform/web/tests/unit/web-scrape-worker.test.ts` only for shared fixture shape updates discovered by the test run.

**Interfaces:**
- The integration fixture uses the real `processClaimedAttempt`, `acquireAssetDocument` with fake Firecrawl/Parse transports, and a database-boundary assertion that the migration's publication queue receives the promoted revision.

- [ ] **Step 1: Write the fixture-backed Crawl scenario.**

Use a listing page for `/dokumen-publik`, pages `?page=2` and `?page=3`, one PDF link, one DOCX link, one Markdown link, one HTML link, one unsupported `.doc` link, and one failed Office parse. Assert the successful four documents reach `persistAcquiredDocument`, the unsupported/failing items are isolated safe failures, and every pagination URL is requested with its query preserved.

- [ ] **Step 2: Run the integration test and fix only implementation defects.**

Run: `npm run test:integration --workspace @gemastik/platform-web -- tests/integration/ppid-crawl-multiformat.test.ts`

Expected: PASS with no network access to private hosts and no manual-review transition required for the publication path.

- [ ] **Step 3: Verify the live PPID source contract read-only.**

Run:

```bash
curl --fail --silent --show-error --location 'https://ppid.bojonegorokab.go.id/dokumen-publik' -o /tmp/ppid-dokumen-publik.html
curl --fail --silent --show-error --location 'https://ppid.bojonegorokab.go.id/dokumen-publik?page=2' -o /tmp/ppid-dokumen-publik-2.html
curl --fail --silent --show-error --location 'https://ppid.bojonegorokab.go.id/dokumen-publik?page=3' -o /tmp/ppid-dokumen-publik-3.html
rg -o 'https://ppid\.bojonegorokab\.go\.id/dokumen/[^" ]+/download' /tmp/ppid-dokumen-publik*.html | sort -u
```

Expected: three successful listing responses, preserved page query parameters, and same-host `/dokumen/<slug>/download` links.

- [ ] **Step 4: Run the complete platform verification set.**

Run:

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run test --workspace @gemastik/platform-web
npm run test:integration --workspace @gemastik/platform-web
git diff --check
git status --short
```

Expected: lint, typecheck, unit tests, and available integration tests pass; any environment-gated suites report their existing skip reason; `git diff --check` is clean; only intentional implementation commits are present.

- [ ] **Step 5: Verify the real worker path when local services are available.**

Start the existing platform/AI-plane stack with the repository's configured compose command, submit a Crawl job through the existing PPID Scraping page using `https://ppid.bojonegorokab.go.id/dokumen-publik`, and verify in the job detail/API that:

```text
job.operation = crawl
job.request_options.autoPublish = true before purge
page 2 and page 3 are acquired
approved PDF/DOCX/XLSX/PPTX/TXT/Markdown/HTML results become indexed
knowledge_publication_jobs contains publish jobs for indexed revisions
knowledge_sources.active_revision_id becomes the promoted revision after the publication worker runs
```

Do not claim live completion unless the worker logs and database/API readback show the final serving state; if services are unavailable, report the exact skipped command and retain the fixture-backed evidence.

- [ ] **Step 6: Commit the end-to-end tests and final implementation.**

```bash
git add systems/platform/web/tests/integration/ppid-crawl-multiformat.test.ts systems/platform/web/tests/unit/web-scrape-job-schema.test.ts systems/platform/web/tests/unit/web-scrape-worker.test.ts
git commit -m "test: verify PPID crawl end to end"
```

