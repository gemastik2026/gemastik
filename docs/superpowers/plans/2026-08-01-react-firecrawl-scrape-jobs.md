# React Firecrawl Scrape Jobs and Knowledge Items Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace reusable web-scraping configurations, runs, and candidate results with native React Scrape Jobs, and expose only successfully indexed content as independently Publishable or Unpublishable Knowledge Items.

**Architecture:** The existing authenticated Next.js application owns the React playground and same-origin JSON API. Supabase owns tenant-scoped jobs, attempts, results, idempotency, publication state, and transactional state changes; the existing scraping and knowledge workers remain the only long-running executors. Firecrawl acquisition stores normalized artifacts without serving them, approval indexes into an isolated workspace before atomically materializing an Unpublished Knowledge Item, and Publish/Unpublish alone copy content into or remove it from the serving LightRAG workspace.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, Zod 4, shadcn/Base UI, Tailwind CSS 4, Supabase/Postgres/Storage, Firecrawl v2, LightRAG, Vitest, pgTAP, Playwright, Docker Compose.

## Global Constraints

- Work from `/home/faishal/gemastik`.
- Preserve all pre-existing dirty and untracked user files. Stage only the files listed by the current task.
- The approved design is `docs/superpowers/specs/2026-07-31-react-firecrawl-scrape-jobs-design.md`; do not restore decisions from the superseded manual-playground plan.
- Scrape Job is the only user-facing execution aggregate. Do not create reusable configurations, schedules, recurring jobs, or a Batch Scrape operation in the public API or UI.
- Knowledge Items exist in the collection only after successful review and isolated indexing. Their only lifecycle actions are Publish and Unpublish.
- Keep the full request only in `web_scrape_jobs.request_options`. Attempts, results, audit events, logs, browser storage, exports, and API responses must never copy it.
- Retain `source_url` as identity and provenance after options are purged. Failed and cancelled jobs retain options for Retry; successful jobs cannot reach `completed` until options and legacy snapshots are purged.
- A Scrape/Crawl job may purge only after at least one result is indexed and every other result is indexed or explicitly rejected. An all-rejected job retains options in `failed` until Retry or Delete.
- A Map job never creates a Knowledge Item directly and purges options immediately after durable discovery persistence.
- Strict schemas must reject Firecrawl API keys, configurable base URLs, credentials, arbitrary headers or JavaScript, TLS bypass, proxy/location settings, external-domain crawling, webhooks, cloud-only controls, Extract, Search, and every unknown key.
- Derive institution, actor, global agent, Firecrawl address, storage keys, LightRAG workspaces, and internal identifiers on the server. Every management route and mutation requires institution-admin authorization.
- Revalidate the source URL, redirects, discovered URLs, selected Map URLs, and retry targets against the public-URL/SSRF policy. Keep delay, concurrency, retry count, and polling cadence server-owned.
- Preview HTML and Markdown must be sanitized. Downloads contain result data only; safe errors contain stable codes and bounded summaries only.
- Use the existing Next.js service, scraping worker, knowledge worker, Firecrawl tunnel, Supabase, Storage, and LightRAG adapter. Add no Vue runtime, iframe, frontend server, Nginx service, container, public route to Firecrawl, Compose service, or published port.
- The untracked `firecrawl-ui/` checkout is a design reference only. Do not import, build, copy, stage, or ship files from it.
- Use current project primitives and semantic tokens. The project uses shadcn `base-nova` with Base UI: use `render`, not `asChild`; compose fields with `FieldGroup`/`Field`; use `gap-*`, not `space-y-*`; and keep Server Component props small and serializable.
- Create migrations through the repository's Supabase migration workflow, keep RLS enabled, revoke privileged RPCs from `public`, `anon`, and `authenticated`, and grant them only to `service_role`.
- For each exact migration path in this plan, run `npx supabase migration new <name>` to create the empty file, rename that still-empty/unapplied file once to the stated versioned path if the CLI timestamp differs, then add SQL. Never rename or edit a migration that has been applied outside this feature branch.
- Every task follows red-green-refactor: add the stated failing test, run it and observe the expected failure, add the minimum implementation, rerun focused tests, then commit only that task's files.

## Target Architecture and File Structure

### Domain and server boundary

- Create `systems/platform/web/lib/web-scraping/job-types.ts` for public job/result/action view types and retained internal option types.
- Create `systems/platform/web/lib/web-scraping/job-schema.ts` for strict discriminated request schemas, route-query schemas, and the UUID idempotency header schema.
- Create `systems/platform/web/lib/web-scraping/job-policy.ts` for server limits, Firecrawl capability mapping, URL/subdomain checks, and current-policy retry validation.
- Create `systems/platform/web/lib/web-scraping/job-state.ts` for job/result transition matrices, aggregate-state derivation, retry target selection, purge eligibility, and allowed actions.
- Create `systems/platform/web/lib/web-scraping/job-repository.ts` for service-role mutations and worker claims. No method in this file returns `request_options` to a browser-facing caller.
- Replace `systems/platform/web/lib/web-scraping/queries.ts` with safe collection/detail projections and artifact reads that never select request options.
- Create `systems/platform/web/lib/web-scraping/job-service.ts` for admin-scoped creation, retry, cancellation, failure, deletion, review, Map selection, and safe response assembly.
- Create `systems/platform/web/lib/api/idempotency.ts` for strict `Idempotency-Key` parsing and safe route error mapping shared by scrape and publication endpoints.

### Database and workers

- Create `systems/platform/web/supabase/migrations/20260801090100_web_scrape_jobs_additive.sql` for job, result, artifact, selection, idempotency, state-transition, claim, review, purge, and deletion structures while legacy ownership remains readable.
- Create `systems/platform/web/supabase/migrations/20260801100000_knowledge_item_publication.sql` for indexed-versus-serving knowledge state and idempotent publication jobs/RPCs.
- Create `systems/platform/web/supabase/migrations/20260801110100_web_scrape_jobs_cleanup.sql` for the verified final ownership constraints and removal of configuration/scheduler structures.
- Create `systems/platform/web/supabase/tests/web_scrape_jobs.test.sql` and `systems/platform/web/supabase/tests/knowledge_item_publication.test.sql` for database transition, RLS, idempotency, purge, and publication invariants.
- Refactor `systems/platform/web/worker/scraping-worker.ts` to claim attempts and work items from jobs, including indexing and purge work.
- Refactor `systems/platform/web/worker/knowledge-worker.ts` to separate isolated indexing from serving publication and unpublication.
- Split `systems/platform/web/lib/lightrag/lifecycle.ts` into isolated indexing, serving staging, activation, deletion, and reconciliation helpers without changing adapter credentials or network topology.

### Same-origin API

- Create the exact route handlers under `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/**/route.ts` and `systems/platform/web/app/api/workspaces/[slug]/knowledge/[sourceId]/{publish,unpublish}/route.ts` specified in the design.
- `GET /api/workspaces/[slug]/scrape-jobs/[jobId]` returns the safe detail envelope by default. With validated `resultId` and `artifact` query parameters, the same handler returns one sanitized/stored result artifact or generated result-only JSON export, so no additional public artifact contract is required.

### React surfaces

- Replace the current base route with `ScrapeJobsPage` composition and create `jobs/[jobId]/page.tsx`.
- Create `FirecrawlPlayground`, `ScrapeRequestForm`, `CrawlRequestForm`, `MapRequestForm`, `PlaygroundResponse`, `ScrapeJobCollection`, `ScrapeJobDetail`, and `JobResultReview` under `components/web-scraping/`.
- Rename the knowledge presentation boundary to `KnowledgeItemCollection` and `KnowledgeItemDetail`; keep upload/review intake as a separate pre-item workflow, while the item collection filters out rows that have not completed indexing.
- Redirect `/new`, `/runs`, `/results`, and `/runs/[runId]` to the Scrape Jobs base route and remove configuration/schedule navigation.

### Test layers

- Unit tests cover schemas, policy, states/actions, retry/purge logic, safe projections, publication state, migration reconciliation, telemetry redaction, and route helpers.
- Component tests cover forms, responsive composition, progress/results, state-correct actions, review, Map selections, and publication-only Knowledge Item actions.
- Contract tests cover the typed Firecrawl payload/response boundary, capability rejection, pagination, partial failures, cancellation, response size, and timeouts.
- pgTAP/integration/security tests cover tenant isolation, privileged mutation boundaries, concurrency, purge, migration, and two-phase publication.
- Playwright covers the five lifecycle journeys and the desktop/mobile absence checks from the design.

---

### Task 1: Lock the public contracts, limits, transitions, and safe view model

**Files:**

- Create: `systems/platform/web/lib/web-scraping/job-types.ts`
- Create: `systems/platform/web/lib/web-scraping/job-schema.ts`
- Create: `systems/platform/web/lib/web-scraping/job-policy.ts`
- Create: `systems/platform/web/lib/web-scraping/job-state.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-schema.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-policy.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-state.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-actions.test.ts`

**Interfaces:**

- Consumes: existing `AdapterMediaType` values from `lib/lightrag/contracts.ts` and the repository's public-document URL validator; this task adds no database or browser calls.
- Produces: `ScrapeJobRequest = z.infer<typeof scrapeJobCreateSchema>`, `ScrapeJobRequestOptions`, `ScrapeJobSummary`, `ScrapeJobDetailView`, `ScrapeResultSummary`, `ScrapeResultDetail`, `KnowledgeItemLink`, `parseScrapeJobRequest(value: unknown): ScrapeJobRequest`, `validatePublicJobUrl(url: string, policy: { allowedHosts: readonly string[] }): Promise<URL>`, `deriveJobState(results: ReadonlyArray<{ kind: ScrapeResultKind; state: ScrapeResultState }>): ScrapeJobState`, `derivePurgeEligibility(input: { operation: ScrapeJobOperation; acquisitionComplete: boolean; resultStates: ScrapeResultState[] }): { eligible: boolean; reason: string | null }`, `allowedActionsForJob(state: ScrapeJobState): ScrapeJobAction[]`, and `selectRetryTargets(results: ScrapeResultSummary[]): ScrapeResultSummary[]`.

- [ ] **Step 1: Write strict-schema tests first**

Test one valid request for each operation, every numerical boundary, selector/path/domain validation, nested Crawl scrape controls, attribute-format coupling, and `.strict()` rejection. Use this forbidden-key matrix in `web-scrape-job-schema.test.ts`:

```ts
const forbiddenKeys = [
  "apiKey", "baseUrl", "authorization", "headers", "actions",
  "skipTlsVerification", "proxy", "location", "allowExternalLinks",
  "webhook", "summary", "branding", "changeTracking", "cache",
  "pii", "lockdown", "zeroRetention", "extract", "searchEndpoint",
] as const;

for (const key of forbiddenKeys) {
  it(`rejects unsupported ${key}`, () => {
    const parsed = scrapeJobCreateSchema.safeParse({
      operation: "scrape",
      sourceUrl: "https://example.go.id/informasi",
      options: { ...validScrapeOptions, [key]: true },
    });
    expect(parsed.success).toBe(false);
  });
}
```

Assert that Markdown is absent from `additionalFormats` because it is always internal, that `attributes` requires the `attributes` format, and that `fullPageScreenshot` and `screenshot` cannot both be selected.

- [ ] **Step 2: Write transition, aggregate, retry, and action tests**

Cover every allowed and forbidden job/result transition, plus these exact aggregate cases:

```ts
expect(deriveJobState([{ kind: "content", state: "needs_review" }])).toBe("needs_review");
expect(deriveJobState([
  { kind: "content", state: "indexing" },
  { kind: "content", state: "needs_review" },
])).toBe("needs_review");
expect(deriveJobState([
  { kind: "content", state: "indexed" },
  { kind: "content", state: "rejected" },
])).toBe("purging");
expect(deriveJobState([{ kind: "content", state: "rejected" }])).toBe("failed");
expect(derivePurgeEligibility({
  operation: "crawl",
  acquisitionComplete: true,
  resultStates: ["rejected"],
}).eligible).toBe(false);
expect(derivePurgeEligibility({
  operation: "map",
  acquisitionComplete: true,
  resultStates: [],
}).eligible).toBe(true);
```

Assert the action table exactly: queued/scraping/retrying expose Cancel; needs_review exposes Review and Fail; failed/cancelled expose Retry and Delete; indexing/purging expose none; completed exposes Open Knowledge Items. Assert retry targets include failed or newly discovered canonical URLs and exclude an already indexed or rejected `(canonicalUrl, normalizedChecksum)` pair. An all-rejected retry may discover a changed checksum/new Crawl URL, but it never reopens the terminal rejected result for the same checksum.

- [ ] **Step 3: Run the focused tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-job-schema.test.ts \
  tests/unit/web-scrape-job-policy.test.ts \
  tests/unit/web-scrape-job-state.test.ts \
  tests/unit/web-scrape-job-actions.test.ts
```

Expected: FAIL because the four job-domain modules do not exist.

- [ ] **Step 4: Implement the exact public request vocabulary**

Define these public domain types in `job-types.ts`:

```ts
export type ScrapeJobOperation = "scrape" | "crawl" | "map";
export type ScrapeJobState =
  | "queued" | "scraping" | "needs_review" | "failed" | "cancelled"
  | "retrying" | "indexing" | "purging" | "completed";
export type ScrapeResultKind = "content" | "discovery";
export type ScrapeResultState =
  | "discovered" | "processing" | "needs_review" | "failed"
  | "retrying" | "indexing" | "indexed" | "rejected";
export type ScrapeJobAction =
  | "cancel" | "review" | "fail" | "retry" | "delete"
  | "open_knowledge_items";
export type ScrapeJobCounts = {
  discovered: number;
  acquired: number;
  failed: number;
  needsReview: number;
  indexing: number;
  indexed: number;
  rejected: number;
};

export type ScrapeAttemptState =
  | "queued" | "scraping" | "retrying" | "failed" | "cancelled" | "completed";
export type ResultArtifactKind =
  | "preview" | "markdown" | "html" | "raw_html" | "screenshot" | "json";
export type SafeFailure = { code: string; summary: string };
export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};
export type KnowledgeItemLink = {
  sourceId: string;
  title: string;
  href: string;
  publicationState: "unpublished" | "published";
};
export type ScrapeJobAttemptSummary = {
  id: string;
  attempt: number;
  state: ScrapeAttemptState;
  counts: ScrapeJobCounts;
  failure: SafeFailure | null;
  startedAt: string | null;
  completedAt: string | null;
};
export type ScrapeResultSummary = {
  id: string;
  kind: ScrapeResultKind;
  state: ScrapeResultState;
  canonicalUrl: string;
  finalUrl: string | null;
  title: string | null;
  description: string | null;
  mediaType: string | null;
  byteSize: number | null;
  normalizedChecksum: string | null;
  availableArtifacts: ResultArtifactKind[];
  retryable: boolean;
  failure: SafeFailure | null;
  knowledgeItem: KnowledgeItemLink | null;
  createdAt: string;
  updatedAt: string;
};
export type ScrapeResultDetail = ScrapeResultSummary & {
  markdownExcerpt: string | null;
  links: string[];
  images: string[];
  attributes: Array<Record<string, string>>;
  metadata: Record<string, string | number | boolean | null>;
};
export type ScrapeJobSummary = {
  id: string;
  operation: ScrapeJobOperation;
  sourceUrl: string;
  state: ScrapeJobState;
  counts: ScrapeJobCounts;
  attemptCount: number;
  allowedActions: ScrapeJobAction[];
  failure: SafeFailure | null;
  optionsPurgedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type ScrapeJobDetailView = ScrapeJobSummary & {
  attempts: ScrapeJobAttemptSummary[];
  results: CursorPage<ScrapeResultSummary>;
  knowledgeLinks: KnowledgeItemLink[];
  reviewedAt: string | null;
  terminalAt: string | null;
};
```

Keep all fields camel-case and safe. Do not put `requestOptions`, storage keys, workspace keys, Firecrawl IDs, or raw upstream errors in any `*View` or `*Summary` type.

- [ ] **Step 5: Implement strict Zod schemas and policy constants**

Use one common scrape-options schema and a strict discriminated union:

```ts
export const SCRAPE_JOB_POLICY = {
  waitMs: { min: 0, max: 10_000 },
  timeoutMs: { min: 1_000, max: 30_000 },
  selectors: { maxItems: 50, maxLength: 120 },
  attributes: { maxItems: 20 },
  paths: { maxItems: 100 },
  depth: { min: 0, max: 10 },
  crawlLimit: { min: 1, max: 1_000 },
  mapLimit: { min: 1, max: 5_000 },
  allowedSubdomains: { maxItems: 20 },
  reviewBatch: { maxItems: 100 },
} as const;

export const DEFAULT_SCRAPE_OPTIONS = {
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

export const DEFAULT_CRAWL_OPTIONS = {
  includePaths: [],
  excludePaths: [],
  maxPathDepth: 2,
  maxDiscoveryDepth: 2,
  limit: 100,
  sitemap: "include",
  ignoreQueryParameters: false,
  allowedSubdomains: [],
  scrape: DEFAULT_SCRAPE_OPTIONS,
} as const;

export const DEFAULT_MAP_OPTIONS = {
  search: "",
  sitemap: "include",
  includeSubdomains: false,
  limit: 5_000,
  timeoutMs: 30_000,
} as const;

export const scrapeAdditionalFormatSchema = z.enum([
  "html", "rawHtml", "links", "images", "screenshot",
  "fullPageScreenshot", "attributes", "metadata",
]);

const publicHttpUrlSchema = z.url().max(4_096).superRefine((value, ctx) => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) {
    ctx.addIssue({ code: "custom", message: "Only HTTP(S) URLs are allowed." });
  }
  if (url.username || url.password || url.port) {
    ctx.addIssue({ code: "custom", message: "Credentials and custom ports are not allowed." });
  }
});
const selectorSchema = z.string().trim().min(1).max(120);
const pathPatternSchema = z.string().trim().min(1).max(500).regex(/^\//);
const hostnameSchema = z.string().trim().toLowerCase().max(253).regex(
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/,
);
const sitemapModeSchema = z.enum(["include", "skip", "only"]);
const attributeSchema = z.object({
  selector: selectorSchema,
  attribute: z.string().trim().min(1).max(100),
}).strict();

const scrapeOptionsSchema = z.object({
  additionalFormats: z.array(scrapeAdditionalFormatSchema).max(8),
  onlyMainContent: z.boolean(),
  includeSelectors: z.array(selectorSchema).max(SCRAPE_JOB_POLICY.selectors.maxItems),
  excludeSelectors: z.array(selectorSchema).max(SCRAPE_JOB_POLICY.selectors.maxItems),
  waitMs: z.number().int().min(SCRAPE_JOB_POLICY.waitMs.min).max(SCRAPE_JOB_POLICY.waitMs.max),
  timeoutMs: z.number().int().min(SCRAPE_JOB_POLICY.timeoutMs.min).max(SCRAPE_JOB_POLICY.timeoutMs.max),
  mobile: z.boolean(),
  blockAds: z.boolean(),
  parsePdf: z.boolean(),
  attributes: z.array(attributeSchema).max(SCRAPE_JOB_POLICY.attributes.maxItems),
}).strict().superRefine((value, ctx) => {
  const formats = new Set(value.additionalFormats);
  if (formats.has("screenshot") && formats.has("fullPageScreenshot")) {
    ctx.addIssue({ code: "custom", path: ["additionalFormats"], message: "Choose one screenshot mode." });
  }
  if (value.attributes.length > 0 && !formats.has("attributes")) {
    ctx.addIssue({ code: "custom", path: ["attributes"], message: "Enable the attributes format." });
  }
});

const crawlOptionsSchema = z.object({
  includePaths: z.array(pathPatternSchema).max(SCRAPE_JOB_POLICY.paths.maxItems),
  excludePaths: z.array(pathPatternSchema).max(SCRAPE_JOB_POLICY.paths.maxItems),
  maxPathDepth: z.number().int().min(SCRAPE_JOB_POLICY.depth.min).max(SCRAPE_JOB_POLICY.depth.max),
  maxDiscoveryDepth: z.number().int().min(SCRAPE_JOB_POLICY.depth.min).max(SCRAPE_JOB_POLICY.depth.max),
  limit: z.number().int().min(SCRAPE_JOB_POLICY.crawlLimit.min).max(SCRAPE_JOB_POLICY.crawlLimit.max),
  sitemap: sitemapModeSchema,
  ignoreQueryParameters: z.boolean(),
  allowedSubdomains: z.array(hostnameSchema).max(SCRAPE_JOB_POLICY.allowedSubdomains.maxItems),
  scrape: scrapeOptionsSchema,
}).strict();

const mapOptionsSchema = z.object({
  search: z.string().trim().max(200),
  sitemap: sitemapModeSchema,
  includeSubdomains: z.boolean(),
  limit: z.number().int().min(SCRAPE_JOB_POLICY.mapLimit.min).max(SCRAPE_JOB_POLICY.mapLimit.max),
  timeoutMs: z.number().int().min(SCRAPE_JOB_POLICY.timeoutMs.min).max(SCRAPE_JOB_POLICY.timeoutMs.max),
}).strict();

export const scrapeJobCreateSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("scrape"),
    sourceUrl: publicHttpUrlSchema,
    options: scrapeOptionsSchema,
  }).strict(),
  z.object({
    operation: z.literal("crawl"),
    sourceUrl: publicHttpUrlSchema,
    options: crawlOptionsSchema,
  }).strict(),
  z.object({
    operation: z.literal("map"),
    sourceUrl: publicHttpUrlSchema,
    options: mapOptionsSchema,
  }).strict(),
]);

export type ScrapeJobRequest = z.infer<typeof scrapeJobCreateSchema>;
export type ScrapeJobRequestOptions = ScrapeJobRequest["options"];
export type ScrapeOptions = Extract<ScrapeJobRequest, { operation: "scrape" }>["options"];
export type CrawlOptions = Extract<ScrapeJobRequest, { operation: "crawl" }>["options"];
export type MapOptions = Extract<ScrapeJobRequest, { operation: "map" }>["options"];

export type ScrapeJobListQuery = {
  operation: ScrapeJobOperation | null;
  state: ScrapeJobState | null;
  search: string | null;
  cursor: string | null;
  limit: number;
};

export type ScrapeJobDetailQuery = {
  cursor: string | null;
  resultId: string | null;
  artifact: ResultArtifactKind | null;
  download: boolean;
};

const scrapeJobOperationSchema = z.enum(["scrape", "crawl", "map"]);
const scrapeJobStateSchema = z.enum([
  "queued", "scraping", "needs_review", "failed", "cancelled",
  "retrying", "indexing", "purging", "completed",
]);
const resultArtifactKindSchema = z.enum([
  "preview", "markdown", "html", "raw_html", "screenshot", "json",
]);
export const scrapeJobListQuerySchema = z.object({
  operation: scrapeJobOperationSchema.nullable().default(null),
  state: scrapeJobStateSchema.nullable().default(null),
  search: z.string().trim().max(200).nullable().default(null),
  cursor: z.string().max(512).nullable().default(null),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();
export const scrapeJobDetailQuerySchema = z.object({
  cursor: z.string().max(512).nullable().default(null),
  resultId: z.uuid().nullable().default(null),
  artifact: resultArtifactKindSchema.nullable().default(null),
  download: z.enum(["true", "false"]).transform((value) => value === "true").default("false"),
}).strict().superRefine((value, ctx) => {
  if ((value.resultId === null) !== (value.artifact === null)) {
    ctx.addIssue({ code: "custom", message: "resultId and artifact are required together." });
  }
});

export const reviewScrapeResultsSchema = z.object({
  decisions: z.array(z.object({
    resultId: z.uuid(),
    decision: z.enum(["approve", "reject"]),
  }).strict()).min(1).max(SCRAPE_JOB_POLICY.reviewBatch.maxItems),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.decisions.map(({ resultId }) => resultId)).size !== value.decisions.length) {
    ctx.addIssue({ code: "custom", path: ["decisions"], message: "Result IDs must be unique." });
  }
});
export const mapSelectionSchema = z.object({
  resultIds: z.array(z.uuid()).min(1).max(100),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.resultIds).size !== value.resultIds.length) {
    ctx.addIssue({ code: "custom", path: ["resultIds"], message: "Result IDs must be unique." });
  }
});
export const idempotencyKeySchema = z.uuid();

export function parseScrapeJobRequest(value: unknown): ScrapeJobRequest {
  return scrapeJobCreateSchema.parse(value);
}
```

The concrete option fields are:

- Scrape: `additionalFormats`, `onlyMainContent`, `includeSelectors`, `excludeSelectors`, `waitMs`, `timeoutMs`, `mobile`, `blockAds`, `parsePdf`, and bounded `{ selector, attribute }[]`.
- Crawl: `includePaths`, `excludePaths`, `maxPathDepth`, `maxDiscoveryDepth`, `limit`, `sitemap`, `ignoreQueryParameters`, `allowedSubdomains`, and nested `scrape`.
- Map: `search`, `sitemap`, `includeSubdomains`, `limit`, and `timeoutMs`.

Export strict `reviewScrapeResultsSchema`, `mapSelectionSchema`, `scrapeJobDetailQuerySchema`, and `idempotencyKeySchema`. Review accepts one to 100 unique `{ resultId, decision: "approve" | "reject" }` entries; Map selection accepts one to 100 unique discovery result IDs.

`job-policy.ts` must also export `clampOptionsForExecution`. Public requests outside policy fail validation; retained migrated options are reduced to current limits before Firecrawl invocation, never expanded. Tests must prove timeout, wait, depth, result limits, selector/path counts, and allowed-subdomain counts cannot exceed `SCRAPE_JOB_POLICY` even when stored legacy JSON is larger.

- [ ] **Step 6: Implement deterministic state and action derivation**

Keep transition maps data-driven and exhaustive:

```ts
export const JOB_TRANSITIONS: Record<ScrapeJobState, readonly ScrapeJobState[]> = {
  queued: ["scraping", "cancelled"],
  scraping: ["needs_review", "failed", "cancelled", "purging"],
  needs_review: ["indexing", "failed"],
  failed: ["retrying"],
  cancelled: ["retrying"],
  retrying: ["scraping", "cancelled"],
  indexing: ["needs_review", "failed", "purging"],
  purging: ["completed"],
  completed: [],
};

export const RESULT_TRANSITIONS: Record<ScrapeResultState, readonly ScrapeResultState[]> = {
  discovered: ["processing"],
  processing: ["needs_review", "failed"],
  needs_review: ["indexing", "rejected", "failed"],
  failed: ["retrying"],
  retrying: ["processing", "failed"],
  indexing: ["indexed", "failed"],
  indexed: [],
  rejected: [],
};
```

`deriveJobState` must prioritize reviewable results over indexing results so partial Crawl review remains available. If every Scrape/Crawl result is rejected and none is indexed, it returns `failed`. `derivePurgeEligibility` accepts an explicit acquisition-complete flag, requires one indexed content result for Scrape/Crawl with every other content result terminal indexed/rejected, and permits a completed Map with zero or more durably persisted discoveries. `allowedActionsForJob` must return a frozen list from job state, not infer actions in React.

Treat `RESULT_TRANSITIONS.discovered -> processing` as content-only. A `discovery` result is immutable/terminal once its Map attempt has durably completed; database transition RPCs reject every state change or review/index request for `result_kind = 'discovery'`.

- [ ] **Step 7: Run focused tests and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-job-schema.test.ts \
  tests/unit/web-scrape-job-policy.test.ts \
  tests/unit/web-scrape-job-state.test.ts \
  tests/unit/web-scrape-job-actions.test.ts
npm run typecheck
```

Expected: all focused tests pass and TypeScript reports no errors.

- [ ] **Step 8: Commit the domain contract**

```bash
git add \
  systems/platform/web/lib/web-scraping/job-types.ts \
  systems/platform/web/lib/web-scraping/job-schema.ts \
  systems/platform/web/lib/web-scraping/job-policy.ts \
  systems/platform/web/lib/web-scraping/job-state.ts \
  systems/platform/web/tests/unit/web-scrape-job-schema.test.ts \
  systems/platform/web/tests/unit/web-scrape-job-policy.test.ts \
  systems/platform/web/tests/unit/web-scrape-job-state.test.ts \
  systems/platform/web/tests/unit/web-scrape-job-actions.test.ts
git commit -m "feat(web-scraping): define scrape job contracts"
```

---

### Task 2: Add the job/attempt/result database model and privileged state machine

**Files:**

- Create: `systems/platform/web/supabase/migrations/20260801090100_web_scrape_jobs_additive.sql`
- Create: `systems/platform/web/supabase/tests/web_scrape_jobs.test.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-migration.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-recovery.test.ts`

**Interfaces:**

- Consumes: Task 1's operation/job/result enums and transition rules, represented as the identically named Postgres enums and checked inside RPC transactions.
- Produces: tables `web_scrape_jobs`, job-owned `web_scrape_runs`, job-owned `web_scrape_item_revisions`, `web_scrape_result_artifacts`, `web_scrape_map_selections`, `web_scrape_idempotency_keys`, and `knowledge_indexed_documents`; plus service-role RPCs `create_web_scrape_job`, `claim_web_scrape_attempt`, `renew_web_scrape_attempt_lease`, `transition_web_scrape_result`, `request_web_scrape_review`, `request_web_scrape_retry`, `request_web_scrape_cancel`, `fail_web_scrape_job`, `delete_web_scrape_job`, `claim_web_scrape_index_result`, `complete_web_scrape_result_index`, `claim_web_scrape_options_purge`, and `purge_web_scrape_job_options`. Every mutation takes the target identifiers plus actor/idempotency/expected-state or lease-owner arguments named in its step and returns only IDs, enums, bounded counts, and safe failure codes.

- [ ] **Step 1: Write migration-shape and database behavior tests first**

In the unit migration test, assert the migration contains the new enums/tables, tenant policies, service-role-only RPC grants, one-active-attempt index, completed-option constraint, and no public grant. In pgTAP and integration tests, cover:

```sql
select plan(11);
select throws_ok(
  $$ select request_options from public.web_scrape_jobs limit 1 $$,
  '42501',
  null,
  'authenticated cannot select retained options'
);
select throws_ok(
  $$ select public.request_web_scrape_retry(
    :'member_id'::uuid, :'institution_id'::uuid, :'failed_job_id'::uuid,
    gen_random_uuid(), repeat('a', 64)
  ) $$,
  null,
  'institution admin required'
);
select is(
  (select count(*) from public.web_scrape_runs where job_id = :'job_id'::uuid and state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling')),
  1::bigint,
  'one active attempt per job'
);
```

1. tenant members can select only their institution's jobs/results while anon sees none;
2. direct authenticated insert/update/delete is denied;
3. one active attempt per job and unique `(job_id, attempt)`;
4. attempts contain no duplicate option column after final cleanup;
5. transition RPCs reject stale expected states and cross-tenant IDs;
6. duplicate creation/retry/review idempotency keys converge;
7. Crawl cannot purge with zero indexed results or a failed/unreviewed result;
8. Map can purge only after discovery rows are durable;
9. completion requires `request_options IS NULL` and `options_purged_at IS NOT NULL`;
10. successful purge/Delete nulls the option-derived creation idempotency checksum while preserving an idempotent resource tombstone; and
11. deleting a failed/cancelled job deletes non-promoted artifacts but preserves linked Knowledge rows.

- [ ] **Step 2: Run tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run tests/unit/web-scrape-job-migration.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/web-scrape-control-plane.test.ts \
  tests/integration/web-scrape-recovery.test.ts
npx supabase test db --local supabase/tests/web_scrape_jobs.test.sql
```

Expected: FAIL because the migration and pgTAP file do not exist and the old control plane remains configuration-owned.

- [ ] **Step 3: Create the additive migration with new enums and tables**

Create the migration with the repository's Supabase CLI workflow, then make its core shape:

```sql
create type public.web_scrape_job_state as enum (
  'queued', 'scraping', 'needs_review', 'failed', 'cancelled',
  'retrying', 'indexing', 'purging', 'completed'
);
create type public.web_scrape_result_kind as enum ('content', 'discovery');
create type public.web_scrape_result_state as enum (
  'discovered', 'processing', 'needs_review', 'failed',
  'retrying', 'indexing', 'indexed', 'rejected'
);

create table public.web_scrape_jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  created_by uuid not null references public.profiles(id),
  operation public.web_scrape_operation not null
    check (operation in ('scrape', 'crawl', 'map')),
  source_url text not null check (char_length(source_url) between 8 and 4096),
  state public.web_scrape_job_state not null default 'queued',
  request_options jsonb check (
    request_options is null or jsonb_typeof(request_options) = 'object'
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  counts jsonb not null default
    '{"discovered":0,"acquired":0,"failed":0,"needsReview":0,"indexing":0,"indexed":0,"rejected":0}'::jsonb
    check (jsonb_typeof(counts) = 'object'),
  last_error_code text check (
    last_error_code is null or char_length(last_error_code) between 1 and 100
  ),
  last_error_summary text check (
    last_error_summary is null or char_length(last_error_summary) between 1 and 500
  ),
  state_changed_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  cancel_requested_at timestamptz,
  options_purged_at timestamptz,
  terminal_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  check (
    state <> 'completed'
    or (request_options is null and options_purged_at is not null)
  ),
  check (
    request_options is not null
    or state = 'completed'
    or deleted_at is not null
  )
);
```

Add `job_id` to `web_scrape_runs` as nullable during the additive phase. Make legacy `config_id` and `config_snapshot` nullable so the single-copy migration and purge can clear snapshots. Repurpose `attempt` as the one-based user-visible attempt ordinal and add `automatic_retry_count` plus `max_automatic_retries`; cutover moves the old claim count into `automatic_retry_count` and gives each historical run ordinal one. Automatic dependency retry requeues the same attempt row and increments only `automatic_retry_count`; administrator Retry inserts the next `(job_id, attempt)` row.

Add `job_id`, `attempt_id`, `result_kind`, `result_state`, `knowledge_source_id`, and explicit safe result metadata columns to `web_scrape_item_revisions`. Keep the legacy `state public.web_scrape_candidate_state` column during the additive phase and make the new column nullable only for coexistence with the old worker:

```sql
alter table public.web_scrape_item_revisions
  add column job_id uuid,
  add column attempt_id uuid,
  add column result_kind public.web_scrape_result_kind,
  add column result_state public.web_scrape_result_state,
  add column knowledge_source_id uuid;

update public.web_scrape_item_revisions
set result_kind = 'content',
    result_state = case state
      when 'discovered' then 'discovered'::public.web_scrape_result_state
      when 'fetching' then 'processing'::public.web_scrape_result_state
      when 'processing' then 'processing'::public.web_scrape_result_state
      when 'ready_for_review' then 'needs_review'::public.web_scrape_result_state
      when 'kept' then 'indexed'::public.web_scrape_result_state
      when 'discarded' then 'rejected'::public.web_scrape_result_state
      when 'failed' then 'failed'::public.web_scrape_result_state
      when 'retrying' then 'retrying'::public.web_scrape_result_state
      when 'expired' then 'rejected'::public.web_scrape_result_state
    end
where result_state is null;
```

New job RPCs and workers read/write `result_state`; compatibility code writing a row before scheduler shutdown also supplies the mapped legacy `state`. Drop `NOT NULL` from content-only artifact columns and replace them with a check that requires checksums/storage/candidate keys only once a `content` result reaches `needs_review`, `indexing`, `indexed`, or `rejected`. Content identity is `(job_id, canonical_url, normalized_checksum)` after normalization; pre-checksum failures are unique within an attempt; Map discoveries are unique by `(job_id, canonical_url)`. This lets Retry reuse a failed row, ignore the exact checksum of an indexed/rejected result, and create a new result only when the canonical URL has changed content.

Establish the shared indexed-but-not-serving boundary in the same additive migration so result approval is implementable before publication endpoints:

```sql
alter table public.knowledge_sources
  add column indexed_revision_id uuid,
  add constraint knowledge_sources_indexed_revision_fkey
    foreign key (indexed_revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete restrict;

create table public.knowledge_indexed_documents (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  source_id uuid not null,
  revision_id uuid not null,
  workspace_key text not null check (workspace_key ~ '^[a-f0-9]{64}$'),
  document_key text not null check (document_key ~ '^[a-f0-9]{64}$'),
  content_checksum text not null check (content_checksum ~ '^[a-f0-9]{64}$'),
  pipeline_hash text not null check (pipeline_hash ~ '^[a-f0-9]{64}$'),
  artifact_bucket text check (
    artifact_bucket is null
    or artifact_bucket in ('knowledge-files', 'web-scrape-files')
  ),
  artifact_storage_key text,
  artifact_media_type text,
  artifact_checksum text check (
    artifact_checksum is null or artifact_checksum ~ '^[a-f0-9]{64}$'
  ),
  constraint knowledge_indexed_documents_artifact_shape_check check (
    (
      artifact_bucket is null and artifact_storage_key is null
      and artifact_media_type is null and artifact_checksum is null
    ) or (
      artifact_bucket is not null and artifact_storage_key is not null
      and artifact_media_type is not null and artifact_checksum is not null
    )
  ),
  created_at timestamptz not null default now(),
  unique (revision_id),
  unique (workspace_key, document_key),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete cascade
);
```

Add an all-null-or-all-present check across the four artifact fields. Backfill `indexed_revision_id = active_revision_id` and one indexed-document record from each existing serving mapping; link existing immutable file and Scrape artifacts immediately, while cutover must snapshot legacy text/direct-URL content before cleanup makes the artifact fields mandatory. New index completions always write all four fields. Publication never refetches a live website. Keep `knowledge_indexed_documents` service-role-only; its workspace/document/storage keys never enter authenticated column grants.

- [ ] **Step 4: Add result artifacts, selections, and option-free idempotency records**

Use a separate storage manifest instead of adding bodies to result rows:

```sql
create table public.web_scrape_result_artifacts (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  result_id uuid not null,
  format text not null check (
    format in ('markdown', 'html', 'raw_html', 'screenshot')
  ),
  storage_key text not null,
  media_type text not null,
  checksum text not null check (checksum ~ '^[a-f0-9]{64}$'),
  byte_size bigint not null check (byte_size >= 0),
  created_at timestamptz not null default now(),
  unique (result_id, format),
  foreign key (result_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete cascade
);

create table public.web_scrape_map_selections (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  parent_result_id uuid not null,
  target_canonical_url text not null,
  created_job_id uuid not null,
  created_at timestamptz not null default now(),
  unique (parent_result_id, target_canonical_url),
  foreign key (parent_result_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete cascade,
  foreign key (created_job_id, institution_id)
    references public.web_scrape_jobs(id, institution_id) on delete restrict
);

create table public.web_scrape_idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  actor_id uuid not null references public.profiles(id),
  operation text not null,
  idempotency_key uuid not null,
  request_checksum text check (
    request_checksum is null or request_checksum ~ '^[a-f0-9]{64}$'
  ),
  resource_id uuid,
  checksum_purged_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, actor_id, operation, idempotency_key),
  check (
    (request_checksum is not null and checksum_purged_at is null)
    or (request_checksum is null and checksum_purged_at is not null)
  )
);
```

The idempotency table stores only a checksum and resource identifier; it must never store a request body, option fragment, scraped content, or browser response. Creation checksum is retained only while the job options are retained. Successful purge/Delete sets the creation record's `request_checksum` to null and stamps `checksum_purged_at`; a later replay returns the existing resource tombstone without reconstructing or comparing purged options. Insert the existing private `web-scrape-files` Storage bucket in this migration with the current server size policy. Grant browser roles no object policy; workers and same-origin artifact handlers use service-role storage access.

- [ ] **Step 5: Add transactional RPCs and worker claims**

Implement service-role-only functions with `security definer set search_path = ''`:

```text
create_web_scrape_job(
  actor_id uuid,
  target_institution_id uuid,
  payload jsonb,
  idempotency_key uuid,
  request_checksum text
) -> uuid
SECURITY DEFINER
SET search_path = ''

claim_web_scrape_attempt(worker_id text, lease_seconds integer)
  -> web_scrape_runs
transition_web_scrape_result(
  result_id uuid, expected_state web_scrape_result_state,
  next_state web_scrape_result_state, worker_id text
) -> web_scrape_item_revisions
```

```sql
revoke all on function public.create_web_scrape_job(uuid, uuid, jsonb, uuid, text)
  from public, anon, authenticated;
grant execute on function public.create_web_scrape_job(uuid, uuid, jsonb, uuid, text)
  to service_role;
```

- `create_web_scrape_job(actor_id, target_institution_id, payload, idempotency_key, request_checksum)` validates the admin, inserts the single option copy, creates attempt 1, and returns the job ID. A replay returns the recorded job only when its checksum matches; otherwise it raises the stable idempotency-conflict error.
- `claim_web_scrape_attempt(worker_id, lease_seconds)` claims queued/retrying jobs with `FOR UPDATE SKIP LOCKED`, advances job/attempt to acquisition, and returns retained options only to the worker.
- `transition_web_scrape_result(result_id, expected_state, next_state, worker_id)` enforces the result matrix and lease ownership.
- `request_web_scrape_review(actor_id, target_institution_id, job_id, decisions, idempotency_key, request_checksum)` applies bounded approve/reject transitions atomically and records reviewer metadata.
- `request_web_scrape_retry`, `request_web_scrape_cancel`, `fail_web_scrape_job`, and `delete_web_scrape_job` accept idempotency key/checksum arguments and enforce the action table under row locks.
- `complete_web_scrape_result_index` creates/links Knowledge records only after the isolated LightRAG document is processed.
- `purge_web_scrape_job_options(job_id, worker_id)` verifies eligibility, clears `request_options`, scrubs the option-derived creation idempotency checksum, clears every linked `config_snapshot`, removes the remaining ephemeral configuration during final cutover, stamps `options_purged_at`, and moves `purging` to `completed`.

Revoke execution from `public`, `anon`, and `authenticated`, then grant only `service_role`. Enable RLS on every new table. For jobs, attempts, results, and selections, grant authenticated users only an explicit safe column list under the institution-member policy; exclude `request_options`, `config_snapshot`, Firecrawl IDs, leases, storage keys, candidate keys, and raw metadata. Keep artifact manifests, idempotency records, LightRAG identifiers, and the Storage bucket service-role-only. Add tests that a tenant member can read safe state/count fields but receives a privilege error when selecting `request_options` or an internal key.

- [ ] **Step 6: Add indexes and database-maintained counts**

Add:

```sql
create unique index web_scrape_runs_job_attempt_key
  on public.web_scrape_runs(job_id, attempt)
  where job_id is not null;

create unique index web_scrape_runs_one_active_job_idx
  on public.web_scrape_runs(job_id)
  where job_id is not null
    and state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

create index web_scrape_jobs_collection_idx
  on public.web_scrape_jobs(institution_id, created_at desc, id desc);

create index web_scrape_results_review_idx
  on public.web_scrape_item_revisions(job_id, result_state, created_at, id)
  where job_id is not null;

create unique index web_scrape_results_content_checksum_key
  on public.web_scrape_item_revisions(job_id, canonical_url, normalized_checksum)
  where job_id is not null
    and result_kind = 'content'
    and normalized_checksum is not null;

create unique index web_scrape_results_attempt_failure_key
  on public.web_scrape_item_revisions(attempt_id, canonical_url)
  where attempt_id is not null
    and result_kind = 'content'
    and normalized_checksum is null;

create unique index web_scrape_results_discovery_url_key
  on public.web_scrape_item_revisions(job_id, canonical_url)
  where job_id is not null and result_kind = 'discovery';
```

Implement `private.recompute_web_scrape_job(job_id)` to derive all seven count keys and aggregate state inside the same transaction as result changes. It updates `state_changed_at` only when the aggregate state actually changes, enabling stuck-state alerts without an option-bearing history table. Do not trust counts or next state supplied by TypeScript or the browser.

- [ ] **Step 7: Regenerate Supabase types and complete tests**

Reset the local database, run pgTAP/integration tests, and regenerate the checked-in database type file:

```bash
cd systems/platform/web
npx supabase db reset --local
npx supabase test db --local supabase/tests/web_scrape_jobs.test.sql
npx vitest run tests/unit/web-scrape-job-migration.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/web-scrape-control-plane.test.ts \
  tests/integration/web-scrape-recovery.test.ts
npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-web-database.types.ts
cp /tmp/gemastik-web-database.types.ts lib/supabase/database.types.ts
npx supabase db lint --local --level warning --fail-on error
```

Inspect the generated diff and confirm `request_options` appears only on `web_scrape_jobs`, while attempts/results do not have a new option-bearing field.

- [ ] **Step 8: Commit the additive control plane**

```bash
git add \
  systems/platform/web/supabase/migrations/20260801090100_web_scrape_jobs_additive.sql \
  systems/platform/web/supabase/tests/web_scrape_jobs.test.sql \
  systems/platform/web/lib/supabase/database.types.ts \
  systems/platform/web/tests/unit/web-scrape-job-migration.test.ts \
  systems/platform/web/tests/integration/web-scrape-control-plane.test.ts \
  systems/platform/web/tests/integration/web-scrape-recovery.test.ts
git commit -m "feat(web-scraping): add scrape job control plane"
```

---

### Task 3: Build safe repositories, browser projections, and idempotent services

**Files:**

- Create: `systems/platform/web/lib/api/idempotency.ts`
- Create: `systems/platform/web/lib/web-scraping/job-repository.ts`
- Create: `systems/platform/web/lib/web-scraping/job-service.ts`
- Modify: `systems/platform/web/lib/web-scraping/queries.ts`
- Modify: `systems/platform/web/lib/web-scraping/repository.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-queries.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-service.test.ts`
- Create: `systems/platform/web/tests/unit/api-idempotency.test.ts`

**Interfaces:**

- Consumes: Task 1's schemas/view types/action helpers and Task 2's safe columns and service-role RPCs.
- Produces: `parseIdempotencyKey(headers: Headers): string`, `getScrapeJobCollection(input: { institutionId: string; query: ScrapeJobListQuery }): Promise<CursorPage<ScrapeJobSummary>>`, `getScrapeJobDetail(input: { institutionId: string; jobId: string; query: ScrapeJobDetailQuery }): Promise<ScrapeJobDetailView | null>`, `loadResultArtifact(input: { institutionId: string; jobId: string; resultId: string; artifact: ResultArtifactKind }): Promise<Response>`, and the exact `createScrapeJob`, `mutateScrapeJob`, `reviewScrapeJob`, and `createScrapeJobsFromMapSelections` service signatures defined in Steps 4–5. `CursorPage<T>`, `ScrapeJobListQuery`, `ScrapeJobDetailQuery`, and `ResultArtifactKind` come from Task 1.

- [ ] **Step 1: Write safe-projection and service tests first**

Use a fake Supabase query builder to assert the browser-facing paths never select these columns:

```ts
const forbiddenProjectionColumns = [
  "request_options", "config_snapshot", "firecrawl_job_id",
  "storage_key", "original_storage_key", "normalized_storage_key",
  "candidate_workspace_key", "candidate_document_key",
] as const;
```

Test admin scoping, stable not-found behavior, action derivation, cursor bounds, artifact ownership, idempotency-key validation, duplicate-key replay, pre-purge request-checksum conflict, post-purge creation tombstone replay, Map selection convergence, and safe error mapping. Assert `JSON.stringify(detail)` contains neither a submitted selector nor the string `requestOptions` after creation and after purge.

- [ ] **Step 2: Run tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-job-queries.test.ts \
  tests/unit/web-scrape-job-service.test.ts \
  tests/unit/api-idempotency.test.ts
```

Expected: FAIL because the new repository/service/helper modules do not exist.

- [ ] **Step 3: Implement safe list/detail and artifact projections**

Make `getScrapeJobCollection` return cursor-paginated summaries ordered by `(created_at, id)` and support operation/state/search filters. Make `getScrapeJobDetail` fetch independent job, attempt, result, and Knowledge-link queries in parallel:

```ts
const [job, attempts, results, knowledgeLinks] = await Promise.all([
  loadSafeJob(institutionId, jobId),
  loadSafeAttempts(institutionId, jobId),
  loadSafeResults(institutionId, jobId, query.cursor),
  loadKnowledgeLinks(institutionId, jobId),
]);
```

Select explicit columns rather than `*`. Return `allowedActions: allowedActionsForJob(job.state)` and `optionsPurgedAt`; return only safe attempt counts/error codes and result metadata. `loadResultArtifact` resolves the manifest server-side, downloads from the private `web-scrape-files` bucket, verifies checksum/size, sanitizes HTML/Markdown before inline preview, sets `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff` for raw/download modes, and generates JSON from `ScrapeResultDetail` only. Sanitized HTML preview responses also set `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:`.

- [ ] **Step 4: Implement service-role mutations behind admin authorization**

`job-service.ts` must expose:

```ts
export async function createScrapeJob(input: {
  slug: string;
  actorId: string;
  idempotencyKey: string;
  body: unknown;
}): Promise<ScrapeJobDetailView>;

export async function mutateScrapeJob(input: {
  slug: string;
  actorId: string;
  jobId: string;
  action: "retry" | "cancel" | "fail" | "delete";
  idempotencyKey: string;
}): Promise<ScrapeJobDetailView | null>;

export async function reviewScrapeJob(input: {
  slug: string;
  actorId: string;
  jobId: string;
  idempotencyKey: string;
  body: unknown;
}): Promise<ScrapeJobDetailView>;

export async function createScrapeJobsFromMapSelections(input: {
  slug: string;
  actorId: string;
  jobId: string;
  idempotencyKey: string;
  body: unknown;
}): Promise<{ jobs: Array<{ id: string; sourceUrl: string; href: string }> }>;
```

Parse before calling RPCs, call `requireInstitutionAdmin(slug)` in the route-facing boundary, derive the institution/actor/global agent internally, re-run URL/subdomain policy, hash the canonical parsed request for idempotency conflict detection, and fetch a fresh safe view after mutation. Delete returns `null` only after the RPC confirms the target was failed/cancelled and non-promoted artifacts were removed.

- [ ] **Step 5: Implement Map selection as one job per canonical URL**

Within one service call, load only discovery results belonging to the parent Map job, canonicalize and revalidate every URL, then invoke a transaction/RPC that inserts one default Scrape job per unique canonical URL and one `web_scrape_map_selections` row. Replaying the same idempotency key or selecting the same target again returns the existing job IDs. New jobs retain only their own canonical `source_url` and default Scrape options; they do not copy the parent Map search/options.

```ts
const discoveries = await loadOwnedDiscoveries(
  membership.institutionId,
  input.jobId,
  parsed.resultIds,
);
const targets = await Promise.all(discoveries.map(async ({ canonicalUrl }) =>
  (await validatePublicJobUrl(canonicalUrl, { allowedHosts: [] })).toString(),
));
return repository.createJobsFromMapSelections({
  institutionId: membership.institutionId,
  actorId: input.actorId,
  parentJobId: input.jobId,
  targets: [...new Set(targets)],
  idempotencyKey: input.idempotencyKey,
  requestChecksum: createHash("sha256")
    .update(JSON.stringify({ resultIds: [...parsed.resultIds].sort() }))
    .digest("hex"),
});
```

- [ ] **Step 6: Rerun tests and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-job-queries.test.ts \
  tests/unit/web-scrape-job-service.test.ts \
  tests/unit/api-idempotency.test.ts
npm run typecheck
```

Expected: all focused tests pass and browser-facing types contain no secret/internal option fields.

- [ ] **Step 7: Commit the server domain boundary**

```bash
git add \
  systems/platform/web/lib/api/idempotency.ts \
  systems/platform/web/lib/web-scraping/job-repository.ts \
  systems/platform/web/lib/web-scraping/job-service.ts \
  systems/platform/web/lib/web-scraping/queries.ts \
  systems/platform/web/lib/web-scraping/repository.ts \
  systems/platform/web/tests/unit/web-scrape-job-queries.test.ts \
  systems/platform/web/tests/unit/web-scrape-job-service.test.ts \
  systems/platform/web/tests/unit/api-idempotency.test.ts
git commit -m "feat(web-scraping): add safe scrape job services"
```

---

### Task 4: Expand the typed Firecrawl adapter for approved capabilities

**Files:**

- Modify: `systems/platform/web/lib/firecrawl/contracts.ts`
- Modify: `systems/platform/web/lib/firecrawl/client.ts`
- Modify: `systems/platform/web/lib/web-scraping/worker-types.ts`
- Modify: `systems/platform/web/tests/contract/firecrawl-adapter.test.ts`
- Modify: `systems/platform/web/tests/fixtures/firecrawl/scrape.json`
- Modify: `systems/platform/web/tests/fixtures/firecrawl/job-page.json`
- Modify: `systems/platform/web/tests/fixtures/firecrawl/job-partial-error.json`
- Modify: `systems/platform/web/tests/fixtures/firecrawl/map.json`
- Create: `systems/platform/web/tests/fixtures/firecrawl/scrape-all-formats.json`
- Create: `systems/platform/web/tests/fixtures/firecrawl/crawl-partial-page-2.json`

**Interfaces:**

- Consumes: Task 1's parsed `ScrapeJobRequestOptions`; the adapter never accepts `unknown` browser input.
- Produces: `FirecrawlScrapeInput`, `FirecrawlCrawlInput`, `FirecrawlMapInput`, `FirecrawlDocument`, `FirecrawlDiscovery`, and `FirecrawlJobPage`; `FirecrawlClient.scrape(input: FirecrawlScrapeInput, signal: AbortSignal): Promise<FirecrawlDocument>`, `startCrawl(input: FirecrawlCrawlInput, signal: AbortSignal): Promise<{ jobId: string }>`, `getJobPage(operation: "crawl" | "legacy_batch", jobId: string, cursor: string | null, signal: AbortSignal): Promise<FirecrawlJobPage>`, `map(input: FirecrawlMapInput, signal: AbortSignal): Promise<FirecrawlDiscovery[]>`, and `cancel(operation: "crawl" | "legacy_batch", jobId: string, signal: AbortSignal): Promise<void>`.

- [ ] **Step 1: Extend contract tests before the adapter**

Assert exact outgoing JSON for Scrape, Crawl, and Map; response normalization for raw HTML, links, images, screenshots, attributes, metadata, pagination, and partial failures; operation-aware Crawl and internal legacy Batch cancellation; same-origin pagination enforcement; the 1 MiB response boundary; 30-second timeout; and safe Firecrawl error codes. Assert user input can never control headers, `delay`, `maxConcurrency`, Firecrawl base URL, `allowExternalLinks`, or `ignoreRobotsTxt`.

```ts
const input: FirecrawlScrapeInput = {
  url: "https://example.go.id/informasi",
  formats: ["markdown", "html"],
  screenshot: "none",
  attributes: [],
  onlyMainContent: true,
  includeTags: [],
  excludeTags: [],
  waitFor: 0,
  timeout: 30_000,
  mobile: false,
  blockAds: true,
  parsePdf: true,
};
await client.scrape(input, AbortSignal.timeout(1_000));
expect(fetchMock).toHaveBeenCalledWith(
  "http://firecrawl.internal/v2/scrape",
  expect.objectContaining({ redirect: "error" }),
);
expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
  url: input.url,
  formats: ["markdown", "html"],
  onlyMainContent: true,
  includeTags: [],
  excludeTags: [],
  waitFor: 0,
  timeout: 30_000,
  mobile: false,
  blockAds: true,
  parsers: [{ type: "pdf", mode: "auto" }],
  headers: { "User-Agent": "GemastikPublicKnowledgeBot/1.0" },
});
```

- [ ] **Step 2: Run the contract test and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run tests/contract/firecrawl-adapter.test.ts
```

Expected: FAIL because the adapter only accepts the legacy fixed Scrape/Crawl/Map shapes.

- [ ] **Step 3: Define capability-aware adapter inputs and normalized documents**

Replace legacy method arguments with server-validated types:

```ts
export type FirecrawlScrapeInput = {
  url: string;
  formats: Array<
    "markdown" | "html" | "rawHtml" | "links" | "images" |
    "screenshot" | "attributes"
  >;
  screenshot: "none" | "viewport" | "fullPage";
  attributes: Array<{ selector: string; attribute: string }>;
  onlyMainContent: boolean;
  includeTags: string[];
  excludeTags: string[];
  waitFor: number;
  timeout: number;
  mobile: boolean;
  blockAds: boolean;
  parsePdf: boolean;
};

export type FirecrawlCrawlInput = {
  url: string;
  includePaths: string[];
  excludePaths: string[];
  maxPathDepth: number;
  maxDiscoveryDepth: number;
  limit: number;
  sitemap: "include" | "skip" | "only";
  ignoreQueryParameters: boolean;
  allowedSubdomains: string[];
  scrape: FirecrawlScrapeInput;
};

export type FirecrawlMapInput = {
  url: string;
  search: string;
  sitemap: "include" | "skip" | "only";
  includeSubdomains: boolean;
  limit: number;
  timeout: number;
};

export type FirecrawlDocument = {
  sourceUrl: string;
  finalUrl: string;
  title: string | null;
  publicationDate: string | null;
  markdown: string;
  html: string | null;
  rawHtml: string | null;
  links: string[];
  images: string[];
  screenshot: string | null;
  attributes: Array<Record<string, string>>;
  metadata: Record<string, unknown>;
};

export type FirecrawlDiscovery = {
  url: string;
  title: string | null;
  description: string | null;
};

export type FirecrawlJobPage = {
  status: "scraping" | "completed" | "failed" | "cancelled";
  documents: FirecrawlDocument[];
  failures: Array<{ url: string; code: string; retryable: boolean }>;
  nextCursor: string | null;
};
```

Schemas remain strict for the known response envelope but allow bounded metadata passthrough. Normalize absent optional formats to `null` or empty arrays, never fabricate them.

Immediately reduce passthrough metadata to the result allowlist `title`, `description`, `language`, `statusCode`, `contentType`, `publishedTime`, `modifiedTime`, and canonical/final public URL. Drop upstream request IDs, worker/proxy/debug fields, echoed request configuration, and unknown nested objects before persistence or API serialization.

- [ ] **Step 4: Map approved requests while retaining server-owned controls**

Always add Markdown internally. Map screenshots to Firecrawl's screenshot format object and PDF parsing to `parsers: [{ type: "pdf", mode: "auto" }]`. Map Crawl `maxPathDepth` and `maxDiscoveryDepth` separately, pass `sitemap`, `ignoreQueryParameters`, `allowSubdomains: allowedSubdomains.length > 0`, and the nested scrape options. Map Map search/sitemap/subdomain/limit/timeout only. Add a strict contract test that Map rejects `ignoreQueryParameters`. Keep these values hard-coded inside the client:

```ts
const CRAWLER_HEADERS = { "User-Agent": "GemastikPublicKnowledgeBot/1.0" } as const;
const FIRECRAWL_DOMAIN_CONCURRENCY = 2;
const FIRECRAWL_DOMAIN_DELAY_SECONDS = 1;
```

Continue rejecting cross-origin `next` cursors, redirects at the fetch layer, oversized responses, and raw upstream error bodies. Change cancellation to `cancel(operation, jobId, signal)`, mapping public Crawl to `/v2/crawl/:id` and migrated Batch retry to `/v2/batch/scrape/:id`; synchronous Scrape cancellation is the worker `AbortSignal` plus cancellation intent and never invents a remote job ID.

- [ ] **Step 5: Rerun contract tests and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run tests/contract/firecrawl-adapter.test.ts
npm run typecheck
```

Expected: all adapter fixtures pass, exact payload assertions prove unsupported controls remain server-owned, and TypeScript reports no errors.

- [ ] **Step 6: Commit the Firecrawl adapter**

```bash
git add \
  systems/platform/web/lib/firecrawl/contracts.ts \
  systems/platform/web/lib/firecrawl/client.ts \
  systems/platform/web/lib/web-scraping/worker-types.ts \
  systems/platform/web/tests/contract/firecrawl-adapter.test.ts \
  systems/platform/web/tests/fixtures/firecrawl/scrape.json \
  systems/platform/web/tests/fixtures/firecrawl/job-page.json \
  systems/platform/web/tests/fixtures/firecrawl/job-partial-error.json \
  systems/platform/web/tests/fixtures/firecrawl/map.json \
  systems/platform/web/tests/fixtures/firecrawl/scrape-all-formats.json \
  systems/platform/web/tests/fixtures/firecrawl/crawl-partial-page-2.json
git commit -m "feat(firecrawl): support approved scrape job controls"
```

---

### Task 5: Refactor acquisition into job attempts and durable result artifacts

**Files:**

- Modify: `systems/platform/web/lib/web-scraping/worker-types.ts`
- Modify: `systems/platform/web/lib/web-scraping/worker-repository.ts`
- Modify: `systems/platform/web/lib/web-scraping/pipeline.ts`
- Modify: `systems/platform/web/lib/web-scraping/normalize.ts`
- Modify: `systems/platform/web/lib/web-scraping/assets.ts`
- Modify: `systems/platform/web/worker/scraping-worker.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-worker.test.ts`
- Modify: `systems/platform/web/tests/unit/scraping-worker-heartbeat.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-recovery.test.ts`

**Interfaces:**

- Consumes: Task 1 request-policy contracts, Task 2 attempt/result/artifact RPCs, and Task 4's typed Firecrawl methods.
- Produces: worker-only `ClaimedScrapeAttempt`, `claimNextAttempt(input: { workerId: string; leaseSeconds: number }): Promise<ClaimedScrapeAttempt | null>`, `renewAttemptLease(input: { attemptId: string; workerId: string; leaseSeconds: number }): Promise<{ cancelRequestedAt: string | null }>`, and `processClaimedAttempt(claimed: ClaimedScrapeAttempt, ports: ScrapeAcquisitionPorts, signal: AbortSignal): Promise<void>`. `ScrapeAcquisitionPorts` contains the typed Firecrawl client, artifact store, URL validator, clock, and Task 2 repository mutations; it deliberately has no LightRAG or Knowledge mutation port.

- [ ] **Step 1: Write job-attempt acquisition tests first**

Add tests for:

1. Scrape persisting Markdown plus only the requested optional formats;
2. Crawl polling all pages, preserving successes beside partial failures, and recording failed canonical URLs for Retry;
3. Map persisting discovery results only and entering `purging` after the complete discovery set is durable;
4. source, redirect, discovery, link, image, and screenshot URL revalidation;
5. cancellation intent recorded before Firecrawl cancellation and observed by an already-running lease;
6. a lost lease preventing result/state writes;
7. bounded dependency retries remaining inside one attempt;
8. current-policy validation rejecting stale retained options before Retry executes;
9. aggregate counts being read back from the database rather than calculated from uncommitted worker memory; and
10. acquisition never calling LightRAG or creating `knowledge_sources`.

The most important isolation assertion is:

```ts
const candidateIngest = vi.fn();
const legacyCompatiblePorts = { ...ports, candidate: { ingest: candidateIngest } };
await processClaimedAttempt(
  claimed,
  legacyCompatiblePorts,
  AbortSignal.timeout(5_000),
);

expect(candidateIngest).not.toHaveBeenCalled();
expect(ports.finishAcquisition).toHaveBeenCalledWith(
  claimed.jobId,
  expect.objectContaining({ nextState: "needs_review" }),
);
```

- [ ] **Step 2: Run focused worker tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/scraping-worker-heartbeat.test.ts
```

Expected: FAIL because the worker still claims configuration-owned runs and performs candidate ingestion during acquisition.

- [ ] **Step 3: Replace the claimed-run contract with an internal claimed attempt**

Use this worker-only shape; it may contain the one retained option copy because it never crosses the worker boundary:

```ts
export type ClaimedScrapeAttempt = {
  jobId: string;
  attemptId: string;
  attempt: number;
  institutionId: string;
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

export type ScrapeAcquisitionPorts = {
  firecrawl: Pick<
    FirecrawlClient,
    "scrape" | "startCrawl" | "getJobPage" | "map" | "cancel"
  >;
  persistAcquiredDocument(input: {
    attempt: ClaimedScrapeAttempt;
    document: FirecrawlDocument;
    signal: AbortSignal;
  }): Promise<void>;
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
  finishAcquisition(
    jobId: string,
    input: { nextState: "needs_review" | "failed" | "purging" | "cancelled" },
  ): Promise<void>;
  renewLease(attemptId: string, signal: AbortSignal): Promise<{
    cancelRequestedAt: string | null;
  }>;
  validatePublicUrl(url: string, allowedHosts: readonly string[]): Promise<URL>;
  now(): Date;
};
```

`claimNextAttempt` calls the new RPC and immediately parses `requestOptions` through `validateRetainedJobOptions`. Normal user-created options use `scrapeJobCreateSchema`; only rows marked `legacyBatch` by the cutover use the internal legacy schema. Neither schema accepts Firecrawl credentials or network controls. Lease renewal returns the current `cancel_requested_at`; if it becomes non-null, the renewal loop aborts the local signal before another remote or persistence operation.

- [ ] **Step 4: Split acquisition persistence from indexing**

Refactor `pipeline.ts` so `persistAcquiredDocument` performs only:

1. public URL/redirect revalidation;
2. canonical URL derivation;
3. bounded normalization and SHA-256 checksums;
4. tenant/canonical page upsert;
5. result row creation or checksum deduplication;
6. artifact upload and manifest creation; and
7. result transition from `processing` to `needs_review`.

Remove the current candidate LightRAG insert from this path. Store result artifacts beneath deterministic server-derived keys:

```ts
const artifactKey = [
  input.institutionId,
  input.jobId,
  input.resultId,
  `${input.format}-${input.checksum}`,
].join("/");
```

The worker uploads Markdown, HTML, raw HTML, and screenshot bytes to the private `web-scrape-files` bucket; it stores links, images, attributes, bounded metadata, and the available-format list on the result. If Firecrawl returns a screenshot URL instead of bytes, download it through the same public-document policy with size/type limits before storage; never persist or return the remote screenshot URL.

If a retried pre-checksum failure normalizes to an existing indexed/rejected `(job_id, canonical_url, normalized_checksum)`, keep that terminal row unchanged, remove the unpromoted transient failure row/artifacts, and increment the attempt's deduplicated count. Do not transition a rejected result back to processing or create a duplicate result.

- [ ] **Step 5: Implement operation-specific attempt processing**

```ts
switch (claimed.operation) {
  case "scrape":
    await processScrapeAttempt(claimed, ports, signal);
    break;
  case "crawl":
    await processCrawlAttempt(claimed, ports, signal);
    break;
  case "map":
    await processMapAttempt(claimed, ports, signal);
    break;
  default:
    const exhaustive: never = claimed.operation;
    throw new TypeError(`Unsupported operation: ${exhaustive}`);
}
```

- Scrape performs one acquisition and records a retryable result failure when Firecrawl or normalization fails.
- Crawl starts/resumes its Firecrawl job, polls at the server cadence, consumes every validated page/cursor exactly once, preserves successful result rows beside failures, and marks only failed/missing canonical URLs as retry targets.
- Map persists one `discovery` result per validated canonical URL with title/description metadata. It never creates content artifacts, a Knowledge source, or an index task. On durable completion, it requests option purge.
- All operations check freshly read cancellation intent between remote calls and before persistence. Queued cancellation commits `cancelled` directly. Active Crawl/internal Batch cancellation records intent first, aborts local work, retries the operation-aware Firecrawl cancel if needed, then commits `cancelled`; synchronous Scrape aborts locally. Cancellation is idempotent when Firecrawl already reports cancelled or missing.

Keep hostname concurrency at two, per-domain delay at one second, lease renewal at the existing cadence, and dependency retry/backoff in worker code rather than request options.

Persist failures through a closed `safeFailureSummary(code)` mapping. Never slice and store `error.message`, because upstream validation/Firecrawl/storage errors can echo URLs, selectors, response fragments, or internal addresses.

- [ ] **Step 6: Rerun unit and recovery tests**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/scraping-worker-heartbeat.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/web-scrape-recovery.test.ts
npm run typecheck
```

Expected: Scrape/Crawl results stop at `needs_review`, Map stops at durable discovery/purge, partial failures remain retryable, and no acquisition test observes LightRAG serving/index calls.

- [ ] **Step 7: Commit the acquisition refactor**

```bash
git add \
  systems/platform/web/lib/web-scraping/worker-types.ts \
  systems/platform/web/lib/web-scraping/worker-repository.ts \
  systems/platform/web/lib/web-scraping/pipeline.ts \
  systems/platform/web/lib/web-scraping/normalize.ts \
  systems/platform/web/lib/web-scraping/assets.ts \
  systems/platform/web/worker/scraping-worker.ts \
  systems/platform/web/tests/unit/web-scrape-worker.test.ts \
  systems/platform/web/tests/unit/scraping-worker-heartbeat.test.ts \
  systems/platform/web/tests/integration/web-scrape-recovery.test.ts
git commit -m "refactor(web-scraping): acquire job results before review"
```

---

### Task 6: Add review indexing, Knowledge materialization, retry, deletion, and purge work

**Files:**

- Modify: `systems/platform/web/lib/lightrag/keys.ts`
- Modify: `systems/platform/web/lib/lightrag/lifecycle.ts`
- Modify: `systems/platform/web/lib/web-scraping/candidate.ts`
- Modify: `systems/platform/web/lib/web-scraping/moderation.ts`
- Modify: `systems/platform/web/lib/web-scraping/retention.ts`
- Modify: `systems/platform/web/lib/web-scraping/worker-repository.ts`
- Modify: `systems/platform/web/worker/scraping-worker.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-candidate.test.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-moderation.test.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-retention.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-result-indexing.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-recovery.test.ts`

**Interfaces:**

- Consumes: Task 2 index/purge/review RPCs and indexed-document table, Task 3 review/retry services, and Task 5's normalized Markdown artifact manifests.
- Produces: `deriveScrapeIndexWorkspaceKey(input: { secret: string; institutionId: string; jobId: string }): string`, `deriveScrapeIndexDocumentKey(input: { secret: string; institutionId: string; jobId: string; resultId: string }): string`, `indexDocumentWithoutServing(input: { client: LightRagClient; workspaceKey: string; documentKey: string; mediaType: AdapterMediaType; bytes: Uint8Array; signal: AbortSignal }): Promise<IndexedDocument>`, `claimNextIndexResult(workerId: string): Promise<ClaimedIndexResult | null>`, and `claimNextOptionsPurge(workerId: string): Promise<ClaimedOptionsPurge | null>`. `IndexedDocument` is the exact four-field contract repeated in Task 7; the claimed work types contain only tenant/job/result/artifact IDs, checksums, media type, and lease metadata.

- [ ] **Step 1: Write approval/index/purge tests first**

Cover:

```ts
await worker.processIndexResult(claimedIndexResult, signal);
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
expect(await repository.getSafeJob(jobId)).toMatchObject({
  state: "purging",
  counts: { indexed: 1, rejected: 1 },
});
```

1. Approve changing only `needs_review` to `indexing` and Reject changing only `needs_review` to terminal `rejected`;
2. isolated LightRAG workspace keys differing from serving workspace keys;
3. no `knowledge_sources` row becoming collection-visible until LightRAG reports processed;
4. index failure returning the result to retryable `failed` with no new Knowledge link;
5. checksum dedup linking an existing indexed revision without duplicate ingestion;
6. a changed checksum creating a new indexed revision on the canonical page's source without replacing a currently serving revision;
7. partial Crawl remaining reviewable while selected results index;
8. job Fail marking every unreviewed result `failed`/retryable while preserving indexed/rejected results;
9. all-rejected Scrape/Crawl retaining options and becoming `failed`;
10. purge clearing request options and legacy snapshots before `completed`;
11. purge failure staying `purging` and retrying idempotently; and
12. Delete soft-hiding the failed/cancelled job, clearing its options, removing only non-promoted artifacts, and retaining Knowledge provenance; and
13. retention never deleting an indexed result's normalized artifact or isolated LightRAG document, because Unpublish/Publish depends on them; and
14. result indexing and purge continuing when Firecrawl health is unavailable, because neither work type depends on acquisition.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-candidate.test.ts \
  tests/unit/web-scrape-moderation.test.ts \
  tests/unit/web-scrape-retention.test.ts \
  tests/unit/web-scrape-result-indexing.test.ts
```

Expected: FAIL because Keep currently activates serving content and the worker has no result-index or job-purge work claims.

- [ ] **Step 3: Introduce explicitly isolated index keys and lifecycle helper**

Add server-only derivation functions:

```ts
export function deriveScrapeIndexWorkspaceKey(input: {
  secret: string;
  institutionId: string;
  jobId: string;
}) {
  return keyedDigest(
    input.secret,
    `scrape-index:v1:${uuid.parse(input.institutionId)}:${uuid.parse(input.jobId)}`,
  );
}

export function deriveScrapeIndexDocumentKey(input: {
  secret: string;
  institutionId: string;
  jobId: string;
  resultId: string;
}) {
  return keyedDigest(
    input.secret,
    `scrape-result:v1:${uuid.parse(input.institutionId)}:${uuid.parse(input.jobId)}:${uuid.parse(input.resultId)}`,
  );
}

export type IndexedDocument = {
  workspaceKey: string;
  documentKey: string;
  contentChecksum: string;
  pipelineHash: string;
};

export type ClaimedIndexResult = {
  jobId: string;
  resultId: string;
  institutionId: string;
  canonicalUrl: string;
  normalizedChecksum: string;
  artifactBucket: "web-scrape-files";
  artifactStorageKey: string;
  artifactMediaType: "text/markdown";
  leaseOwner: string;
};

export type ClaimedOptionsPurge = {
  jobId: string;
  institutionId: string;
  leaseOwner: string;
};
```

Extract `indexDocumentWithoutServing` in `lifecycle.ts`. It inserts bytes into the isolated workspace with a deterministic idempotency key, polls to `processed`, and returns `workspaceKey`, `documentKey`, `contentChecksum`, and `pipelineHash`. It must not insert `lightrag_document_mappings`, call `activate_lightrag_revision`, or use the global serving workspace.

- [ ] **Step 4: Queue and process approved results in the scraping worker**

Add `claim_web_scrape_index_result(worker_id, lease_seconds)` and repository methods to claim one `indexing` result with `FOR UPDATE SKIP LOCKED`. The worker:

```ts
export declare function claimNextIndexResult(
  workerId: string,
): Promise<ClaimedIndexResult | null>;

export declare function claimNextOptionsPurge(
  workerId: string,
): Promise<ClaimedOptionsPurge | null>;
```

1. downloads the normalized Markdown artifact and verifies checksum;
2. checks `(institution_id, canonical_url, normalized_checksum)` for an existing indexed Knowledge revision;
3. otherwise calls `indexDocumentWithoutServing` in the job-scoped workspace;
4. calls `complete_web_scrape_result_index` with only verified index metadata; and
5. lets the RPC transaction create or update the Knowledge source/revision, set `indexed_revision_id`, link the result, and recompute the job.

If a canonical Knowledge source is already Published and changed content is approved, keep its old `active_revision_id` serving while moving only `indexed_revision_id` to the new revision. The detail UI will explain that Unpublish followed by Publish switches to the latest indexed revision; it does not add a third action.

In the run loop, claim result-index and purge work before checking Firecrawl health. Only acquisition-attempt claims are gated on `checkFirecrawl`; a Firecrawl outage must not strand accepted results or jobs whose only remaining work is permanent option purge.

- [ ] **Step 5: Replace Keep/Discard semantics with approve/reject/fail**

Remove the Keep path from `moderation.ts`. Make the review service send bounded decisions to the review RPC. Reject is terminal and non-retryable for its exact canonical URL/checksum. Job-level Fail transitions every remaining `needs_review` result to `failed` with a stable `ADMIN_FAILED_REVIEW` code and `retryable = true`. A retry creates one new attempt, revalidates retained options, and targets failed rows plus newly discovered/missing URLs while preserving indexed/rejected checksum identities. If an all-rejected Retry returns the same checksums, it remains failed with options retained; changed content or a newly discovered Crawl URL creates a new reviewable result.

```ts
const decisions = reviewScrapeResultsSchema.parse(input.body).decisions.map(
  ({ resultId, decision }) => ({
    resultId,
    nextState: decision === "approve" ? "indexing" as const : "rejected" as const,
  }),
);
await repository.requestReview({
  institutionId,
  actorId: input.actorId,
  jobId: input.jobId,
  decisions,
  idempotencyKey: input.idempotencyKey,
});
```

- [ ] **Step 6: Make purge and Delete explicit worker/database operations**

The worker claims jobs in `purging` and calls the idempotent purge RPC. The RPC locks the job/results, re-derives eligibility, clears `request_options`, clears every linked historical `config_snapshot`, stamps `options_purged_at`, and only then commits `completed`.

```ts
const indexResult = await claimNextIndexResult(workerId);
if (indexResult) return processIndexResult(indexResult, signal);
const purge = await claimNextOptionsPurge(workerId);
if (purge) return repository.purgeJobOptions(purge.jobId, purge.leaseOwner);
if (!(await checkFirecrawl())) return;
const attempt = await claimNextAttempt({ workerId, leaseSeconds: LEASE_SECONDS });
if (attempt) return processClaimedAttempt(attempt, ports, signal);
```

Add `deleted_at` to `web_scrape_jobs` in the additive migration and exclude it from collection/detail lookups. Delete is a soft delete for provenance: it is accepted only from `failed`/`cancelled`, clears options and the option-derived creation idempotency checksum, stamps `options_purged_at`/`checksum_purged_at`/`deleted_at`, deletes non-promoted result artifacts/results, retains indexed result links and Knowledge revisions, and makes later job mutations return not found.

Update retention so only unpromoted failed/rejected acquisition artifacts are eligible. An `indexed` result, its normalized bytes, and its `knowledge_indexed_documents` record have no candidate-expiry deadline; they are the preserved non-serving index needed for later Publish after Unpublish.

- [ ] **Step 7: Rerun focused, integration, and type tests**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-candidate.test.ts \
  tests/unit/web-scrape-moderation.test.ts \
  tests/unit/web-scrape-retention.test.ts \
  tests/unit/web-scrape-result-indexing.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/web-scrape-control-plane.test.ts \
  tests/integration/web-scrape-recovery.test.ts
npm run typecheck
```

Expected: approval creates only indexed/not-serving Knowledge content, retries preserve successes, all purge constraints hold, and Delete preserves promoted provenance.

- [ ] **Step 8: Commit the review/index/purge lifecycle**

```bash
git add \
  systems/platform/web/lib/lightrag/keys.ts \
  systems/platform/web/lib/lightrag/lifecycle.ts \
  systems/platform/web/lib/web-scraping/candidate.ts \
  systems/platform/web/lib/web-scraping/moderation.ts \
  systems/platform/web/lib/web-scraping/retention.ts \
  systems/platform/web/lib/web-scraping/worker-repository.ts \
  systems/platform/web/worker/scraping-worker.ts \
  systems/platform/web/tests/unit/web-scrape-candidate.test.ts \
  systems/platform/web/tests/unit/web-scrape-moderation.test.ts \
  systems/platform/web/tests/unit/web-scrape-retention.test.ts \
  systems/platform/web/tests/unit/web-scrape-result-indexing.test.ts \
  systems/platform/web/tests/integration/web-scrape-control-plane.test.ts \
  systems/platform/web/tests/integration/web-scrape-recovery.test.ts
git commit -m "feat(web-scraping): index reviewed results before serving"
```

---

### Task 7: Separate indexed Knowledge Items from idempotent Publish/Unpublish

**Files:**

- Create: `systems/platform/web/supabase/migrations/20260801100000_knowledge_item_publication.sql`
- Create: `systems/platform/web/supabase/tests/knowledge_item_publication.test.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `systems/platform/web/lib/knowledge/types.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/lib/knowledge/review.ts`
- Modify: `systems/platform/web/lib/lightrag/keys.ts`
- Modify: `systems/platform/web/lib/lightrag/lifecycle.ts`
- Modify: `systems/platform/web/lib/lightrag/reindex-sources.ts`
- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Create: `systems/platform/web/tests/unit/knowledge-publication.test.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-service.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-lifecycle.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-reindex-sources.test.ts`
- Modify: `systems/platform/web/tests/contract/knowledge-worker.test.ts`
- Modify: `systems/platform/web/tests/integration/lightrag-control-plane.test.ts`
- Create: `systems/platform/web/tests/integration/knowledge-item-publication.test.ts`

**Interfaces:**

- Consumes: Task 2's `knowledge_indexed_documents`, Task 6's `IndexedDocument`/isolated indexing contract, existing `LightRagClient`, stored approved artifacts, and serving agent scopes derived on the server.
- Produces: `KnowledgePublicationState = "unpublished" | "published"`, `KnowledgePublicationAction = "publish" | "unpublish"`, `requestKnowledgePublication(input: { slug: string; actorId: string; sourceId: string; action: KnowledgePublicationAction; idempotencyKey: string }): Promise<{ sourceId: string; publicationState: KnowledgePublicationState; pendingAction: KnowledgePublicationAction | null }>`, `claimPublicationJob(db: SupabaseClient<Database>, workerId: string): Promise<ClaimedPublicationJob | null>`, and the exact `IndexedDocument`, `ServingMapping`, lifecycle input types, and lifecycle functions defined in Step 5.

- [ ] **Step 1: Write database and worker tests first**

Test these invariants:

```sql
select plan(12);
select is(
  (select active_revision_id from public.knowledge_sources where id = :'source_id'),
  null::uuid,
  'isolated indexing does not publish'
);
select is(
  (select indexed_revision_id from public.knowledge_sources where id = :'source_id'),
  :'revision_id'::uuid,
  'indexed revision is retained independently'
);
select throws_ok(
  $$ select * from public.knowledge_publication_jobs $$,
  '42501', null, 'publication jobs are service-only'
);
```

1. `indexed_revision_id` can exist while `active_revision_id` is null;
2. collection-visible items always have an indexed revision;
3. duplicate Publish/Unpublish idempotency keys converge;
4. only one active publication job exists per source;
5. Publish leaves the stable item Unpublished until every serving mapping is processed and the completion transaction succeeds;
6. Publish failure cleans partial serving documents and leaves Unpublished;
7. Unpublish leaves the stable item Published until remote deletion and database completion both succeed;
8. pre-deletion Unpublish failure clears the pending action and preserves Published;
9. after confirmed remote deletion, database finalization retries instead of reporting a failed Published item;
10. Unpublish preserves source, revision, normalized artifact, isolated index metadata, and scrape provenance;
11. later Publish recreates serving mappings from stored approved bytes; and
12. anon/authenticated roles cannot read publication jobs or execute publication RPCs.

- [ ] **Step 2: Run tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/knowledge-publication.test.ts \
  tests/unit/knowledge-service.test.ts \
  tests/unit/lightrag-lifecycle.test.ts \
  tests/unit/lightrag-reindex-sources.test.ts \
  tests/contract/knowledge-worker.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/lightrag-control-plane.test.ts \
  tests/integration/knowledge-item-publication.test.ts
npx supabase test db --local supabase/tests/knowledge_item_publication.test.sql
```

Expected: FAIL because current indexing activates serving immediately and deactivation is destructive.

- [ ] **Step 3: Add indexed-versus-serving schema without overloading stable state**

Use a separate publication job table so the existing ingestion enum remains backward compatible:

```sql
create type public.knowledge_publication_action as enum ('publish', 'unpublish');
create type public.knowledge_publication_job_state as enum (
  'pending', 'processing', 'completed', 'failed'
);

alter table public.knowledge_sources
  add column publication_action public.knowledge_publication_action,
  add column publication_failure_code text;

create table public.knowledge_publication_jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  source_id uuid not null,
  revision_id uuid not null,
  action public.knowledge_publication_action not null,
  status public.knowledge_publication_job_state not null default 'pending',
  idempotency_key uuid not null,
  request_checksum text not null check (request_checksum ~ '^[a-f0-9]{64}$'),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 20),
  lease_owner text,
  lease_expires_at timestamptz,
  available_at timestamptz not null default now(),
  remote_mutation_started_at timestamptz,
  failure_code text,
  failure_summary text check (
    failure_summary is null or char_length(failure_summary) <= 500
  ),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (institution_id, idempotency_key),
  foreign key (source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete restrict
);
```

Verify the additive migration already backfilled `indexed_revision_id` and `knowledge_indexed_documents` for existing Published sources and retained their serving mappings. Add indexes on `knowledge_sources(institution_id, indexed_revision_id)`, `knowledge_indexed_documents(source_id, revision_id)`, and `knowledge_publication_jobs(institution_id, available_at, created_at)` plus a partial unique index for one pending/processing publication job per source. Both indexed-document and publication-job tables remain service-role-only with no authenticated select policy, so workspace/document keys cannot be queried through the browser Supabase role.

- [ ] **Step 4: Add request/claim/complete/failure RPCs**

Implement:

- `request_knowledge_publication(actor_id, institution_id, source_id, action, idempotency_key, request_checksum)`; it derives the current indexed revision, returns success immediately if already at the target stable state, and records `publication_action` without changing `active_revision_id` or `serving_state`.
- `claim_knowledge_publication_job(worker_id, lease_seconds)` and `renew_knowledge_publication_lease` with source/revision row locks.
- `mark_knowledge_publication_remote_started(job_id, worker_id)` immediately before the first serving-workspace mutation, so recovery can distinguish safe terminal failure from an outcome that must be reconciled.
- `complete_knowledge_publish(job_id, worker_id, expected_mapping_ids)`; it verifies every expected mapping is `processed`, switches them to `serving`, changes `active_revision_id` to `indexed_revision_id`, and commits Published atomically.
- `complete_knowledge_publish_rollback(job_id, worker_id, expected_mapping_ids, failure)`; it verifies every partially staged mapping is remotely absent/deleted before recording failed publication, clearing `publication_action`, and leaving the item Unpublished.
- `complete_knowledge_unpublish(job_id, worker_id, expected_mapping_ids)`; it verifies every serving mapping is remotely deleted, clears `active_revision_id`, commits Unpublished, and retains `indexed_revision_id` plus its `knowledge_indexed_documents` row and stored artifacts.
- `fail_knowledge_publication(job_id, worker_id, failure)`; before remote mutation it retries to `max_attempts`, then clears the pending action and preserves the stable state. Once `remote_mutation_started_at` is set, uncertainty remains pending for reconciliation until cleanup/activation/deletion is confirmed.

All functions assert tenant/admin or worker lease as appropriate, use an empty search path, and are executable only by `service_role`.

Expose the claimed row to the worker through this server-only shape:

```ts
export type ClaimedPublicationJob = {
  id: string;
  institutionId: string;
  sourceId: string;
  revisionId: string;
  action: "publish" | "unpublish";
  artifactBucket: "knowledge-files" | "web-scrape-files";
  artifactStorageKey: string;
  artifactMediaType: AdapterMediaType;
  artifactChecksum: string;
  expectedMappingIds: string[];
  attempt: number;
  maxAttempts: number;
  leaseOwner: string;
  remoteMutationStartedAt: string | null;
};
```

- [ ] **Step 5: Split isolated indexing from serving staging in LightRAG lifecycle**

Complete the lifecycle split begun for scraped-result indexing: retain `indexDocumentWithoutServing` from Task 6 and replace the remaining activate-on-index path with these explicit helpers:

```ts
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type { AdapterMediaType, LightRagClient } from "./client";

export type IndexedDocument = {
  workspaceKey: string;
  documentKey: string;
  contentChecksum: string;
  pipelineHash: string;
};

export type ServingMapping = IndexedDocument & {
  id: string;
  agentId: string;
  state: "processed";
};

export type DeletedServingMapping = Pick<ServingMapping, "id" | "agentId"> & {
  state: "deleted";
};

export type IndexRevisionWithoutServingInput = {
  db: SupabaseClient<Database>;
  client: LightRagClient;
  workspaceSecret: string;
  institutionId: string;
  sourceId: string;
  revisionId: string;
  ingestionId: string;
  mediaType: AdapterMediaType;
  bytes: Uint8Array;
  signal: AbortSignal;
};

export type StageRevisionForServingScopesInput = {
  db: SupabaseClient<Database>;
  clientForAgent(agentId: string): LightRagClient;
  workspaceSecret: string;
  institutionId: string;
  sourceId: string;
  revisionId: string;
  publicationJobId: string;
  mediaType: AdapterMediaType;
  bytes: Uint8Array;
  agentIds: string[];
  signal: AbortSignal;
};

export type DeleteRevisionFromServingScopesInput = {
  db: SupabaseClient<Database>;
  clientForAgent(agentId: string): LightRagClient;
  mappings: ServingMapping[];
  publicationJobId: string;
  signal: AbortSignal;
};

export declare function indexRevisionWithoutServing(
  input: IndexRevisionWithoutServingInput,
): Promise<IndexedDocument>;

export declare function stageRevisionForServingScopes(
  input: StageRevisionForServingScopesInput,
): Promise<ServingMapping[]>;

export declare function deleteRevisionFromServingScopes(
  input: DeleteRevisionFromServingScopesInput,
): Promise<DeletedServingMapping[]>;
```

Add `deriveKnowledgeIndexWorkspaceKey(secret, institutionId)` using the HMAC domain `knowledge-index:v1` and `deriveKnowledgeIndexDocumentKey(secret, institutionId, sourceId, revisionId)` using `knowledge-index-document:v1`. These tenant-isolated keys must never equal `deriveWorkspaceKey` for the serving global agent.

For manual file/text/URL intake, `index_revision` writes the approved bytes once to `knowledge-files/indexed/{institutionId}/{sourceId}/{revisionId}/{checksum}`, indexes those bytes into the tenant-isolated non-serving workspace, inserts one service-only `knowledge_indexed_documents` row with the immutable artifact reference, sets `indexed_revision_id`, and leaves `active_revision_id` null. Superseded-file cleanup must preserve every artifact referenced by that table. Queries hide the staging source until this completion. For scraped content, `complete_web_scrape_result_index` copies the verified job-isolated index metadata and normalized artifact reference into the same table when it materializes the Knowledge Item. Update `reloadWebCandidate` to resolve the linked result's verified normalized Markdown manifest from `web_scrape_result_artifacts`; publication/reindex must not fall back to refetching the live website.

Publish loads the immutable artifact referenced by `knowledge_indexed_documents`, verifies `artifact_checksum`, stages those exact bytes in the global-agent serving workspace, and calls `complete_knowledge_publish` only after adapter processing. A terminal pre-activation failure deletes any staged mappings/documents before clearing `publication_action`, so the item remains Unpublished.

Unpublish deletes the current active revision's serving mappings. Once remote deletion is confirmed, completion is retried until the database commits Unpublished; it is never terminally reported as failed Published after bytes have been removed. Before remote deletion begins, a definitive failure safely restores the prior Published state.

- [ ] **Step 6: Update Knowledge services and worker scheduling**

Expose `requestKnowledgePublication` with strict action/idempotency inputs and safe `{ sourceId, publicationState, pendingAction }` output. Change Knowledge collection queries to require `indexed_revision_id IS NOT NULL`.

In `KnowledgeWorker.run`, prefer one claimed publication job, then fall back to existing parse/index ingestion work. Keep one worker process and existing leases:

```ts
const publication = await claimPublicationJob(supabase, this.workerId);
if (publication) {
  await this.processPublication(publication);
  continue;
}
const ingestion = await claimKnowledgeJob(supabase, this.workerId);
if (ingestion) await this.processIngestion(ingestion);
```

Do not add a process, queue service, Compose profile, or client-side LightRAG call.

- [ ] **Step 7: Reset, regenerate types, and run the publication suite**

Run:

```bash
cd systems/platform/web
npx supabase db reset --local
npx supabase test db --local supabase/tests/knowledge_item_publication.test.sql
npx vitest run \
  tests/unit/knowledge-publication.test.ts \
  tests/unit/knowledge-service.test.ts \
  tests/unit/lightrag-lifecycle.test.ts \
  tests/unit/lightrag-reindex-sources.test.ts \
  tests/contract/knowledge-worker.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/lightrag-control-plane.test.ts \
  tests/integration/knowledge-item-publication.test.ts
npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-web-database.types.ts
cp /tmp/gemastik-web-database.types.ts lib/supabase/database.types.ts
npm run typecheck
```

Expected: Unpublished is fully indexed but has no serving mapping; Published appears only after remote processing plus DB commit; Unpublish preserves the indexed revision and can be reversed by Publish.

- [ ] **Step 8: Commit the publication boundary**

```bash
git add \
  systems/platform/web/supabase/migrations/20260801100000_knowledge_item_publication.sql \
  systems/platform/web/supabase/tests/knowledge_item_publication.test.sql \
  systems/platform/web/lib/supabase/database.types.ts \
  systems/platform/web/lib/knowledge/types.ts \
  systems/platform/web/lib/knowledge/service.ts \
  systems/platform/web/lib/knowledge/review.ts \
  systems/platform/web/lib/lightrag/keys.ts \
  systems/platform/web/lib/lightrag/lifecycle.ts \
  systems/platform/web/lib/lightrag/reindex-sources.ts \
  systems/platform/web/worker/knowledge-worker.ts \
  systems/platform/web/tests/unit/knowledge-publication.test.ts \
  systems/platform/web/tests/unit/knowledge-service.test.ts \
  systems/platform/web/tests/unit/lightrag-lifecycle.test.ts \
  systems/platform/web/tests/unit/lightrag-reindex-sources.test.ts \
  systems/platform/web/tests/contract/knowledge-worker.test.ts \
  systems/platform/web/tests/integration/lightrag-control-plane.test.ts \
  systems/platform/web/tests/integration/knowledge-item-publication.test.ts
git commit -m "feat(knowledge): separate indexing from publication"
```

---

### Task 8: Expose the exact authenticated same-origin API

**Files:**

- Modify: `systems/platform/web/lib/auth/access.ts`
- Create: `systems/platform/web/lib/api/auth.ts`
- Create: `systems/platform/web/lib/api/request.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/[jobId]/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/[jobId]/retry/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/[jobId]/cancel/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/[jobId]/fail/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/[jobId]/review/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/scrape-jobs/[jobId]/selections/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/knowledge/[sourceId]/publish/route.ts`
- Create: `systems/platform/web/app/api/workspaces/[slug]/knowledge/[sourceId]/unpublish/route.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-job-routes.test.ts`
- Create: `systems/platform/web/tests/unit/knowledge-publication-routes.test.ts`
- Create: `systems/platform/web/tests/unit/api-request.test.ts`
- Modify: `systems/platform/web/tests/unit/auth-access.test.ts`

**Interfaces:**

- Consumes: Task 3's safe query/mutation services, Task 7's `requestKnowledgePublication`, Next.js `NextRequest`/`NextResponse`, and the existing verified-actor/session boundary.
- Produces: `authorizeInstitutionAdmin(actor: VerifiedActor, slug: string): InstitutionAdminMembership`, `requireApiInstitutionAdmin(slug: string): Promise<AuthorizedInstitutionAdmin>`, `assertSameOriginMutation(request: NextRequest): void`, `readBoundedJson(request: NextRequest, maxBytes: number): Promise<unknown>`, and the exact GET/POST/DELETE route handlers listed above. `RouteContext` is `{ params: Promise<{ slug: string; jobId?: string; sourceId?: string }> }`; all successful JSON responses are safe Task 1/Task 7 views and every response is private/no-store.

- [ ] **Step 1: Write route-contract tests first**

Call handlers with `NextRequest` objects and mock only authorization/services. Assert:

```ts
const request = new NextRequest(
  "https://app.example/api/workspaces/acme/scrape-jobs",
  {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": "7ac0fd2c-0be3-4c6e-a0d8-25d46e6887c0",
      origin: "https://app.example",
    },
    body: JSON.stringify(validScrapeRequest),
  },
);
const response = await POST(request, {
  params: Promise.resolve({ slug: "acme" }),
});
expect(response.status).toBe(201);
expect(await response.json()).not.toEqual(
  expect.objectContaining({ requestOptions: expect.anything() }),
);
```

- creation returns `201` and a safe job view;
- detail returns `200`, `404`, bounded cursor results, and validated artifact responses;
- retry/cancel/fail/review/selections/publish/unpublish require a UUID `Idempotency-Key` header;
- delete also requires the header and returns `204` only after confirmed deletion;
- every mutation rejects a missing/malformed/cross-site `Origin` instead of relying only on cookie SameSite behavior;
- unknown JSON fields, unsupported operations/options, invalid UUIDs, malformed query parameters, wrong media types, and oversized bodies return stable `400` errors;
- tenant mismatch and non-admin access return the established API authorization response;
- duplicate keys replay the original resource, while the same key with a different request checksum returns `409` before purge; after the option-derived checksum is purged, the tombstone always replays the existing safe resource and never recreates options;
- responses contain `allowedActions` and never contain options, credentials, storage/workspace keys, upstream bodies, or internal Firecrawl IDs.

Add a regression assertion that a regular active institution member is rejected by `requireInstitutionAdmin`; the current helper name must become true in behavior, not merely at the database RPC layer.

- [ ] **Step 2: Run route tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-job-routes.test.ts \
  tests/unit/knowledge-publication-routes.test.ts \
  tests/unit/api-request.test.ts
```

Expected: FAIL because none of the exact route handlers exists.

- [ ] **Step 3: Implement shared route handling and job creation/detail**

Add `authorizeInstitutionAdmin(actor, slug)` in `lib/auth/access.ts`; it calls `authorizeWorkspace` and then requires `membership.role === "institution_admin"`. Make the existing page helper use it. `lib/api/auth.ts` uses `getVerifiedActor` plus the same pure authorization function and returns stable 401/403 API errors instead of Next navigation redirects. `lib/api/request.ts` compares the request `Origin` to server `APP_URL`, rejects a missing origin on mutations, requires `application/json` when a body is expected, and caps JSON at 64 KiB before parsing.

Use Node runtime for server-only Supabase/Storage access and no cache for mutable details:

```ts
import { z } from "zod";
import type { VerifiedActor, VerifiedMembership } from "@/lib/auth/types";

export type InstitutionAdminMembership = VerifiedMembership & {
  role: "institution_admin";
};

export type AuthorizedInstitutionAdmin = {
  actor: VerifiedActor;
  membership: InstitutionAdminMembership;
};

export const emptyMutationSchema = z.object({}).strict();
export const uuidSchema = z.uuid();
export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ slug: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  assertSameOriginMutation(request);
  const { actor } = await requireApiInstitutionAdmin(slug);
  const idempotencyKey = parseIdempotencyKey(request.headers);
  const body = await readBoundedJson(request, 64 * 1024);
  const job = await createScrapeJob({
    slug,
    actorId: actor.id,
    idempotencyKey,
    body,
  });
  return NextResponse.json(job, { status: 201 });
}
```

The detail GET parses `cursor`, `resultId`, `artifact`, and `download`. Without artifact parameters it returns `ScrapeJobDetailView`; with them it verifies tenant/job/result ownership and emits only the requested result artifact. Set `Cache-Control: private, no-store` on every job/publication response.

- [ ] **Step 4: Implement mutation handlers as thin service adapters**

Each action handler performs only: params/auth, idempotency header, bounded body parsing where needed, service call, safe response. Do not duplicate transition logic in routes. The review handler accepts `reviewScrapeResultsSchema`; selections accepts `mapSelectionSchema`; retry/cancel/fail have an empty strict JSON object; publish/unpublish have no caller-controlled serving scope.

```ts
type JobRouteContext = {
  params: Promise<{ slug: string; jobId: string }>;
};

export async function POST(request: NextRequest, context: JobRouteContext) {
  const { slug, jobId } = await context.params;
  assertSameOriginMutation(request);
  const { actor } = await requireApiInstitutionAdmin(slug);
  emptyMutationSchema.parse(await readBoundedJson(request, 64 * 1024));
  const job = await mutateScrapeJob({
    slug,
    actorId: actor.id,
    jobId: uuidSchema.parse(jobId),
    action: "retry",
    idempotencyKey: parseIdempotencyKey(request.headers),
  });
  return NextResponse.json(job, { headers: PRIVATE_NO_STORE_HEADERS });
}
```

The DELETE handler invokes `mutateScrapeJob({ action: "delete" })`; Publish and Unpublish invoke `requestKnowledgePublication` with the action fixed by the route file, never by JSON.

- [ ] **Step 5: Rerun route tests, lint, and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-job-routes.test.ts \
  tests/unit/knowledge-publication-routes.test.ts \
  tests/unit/api-request.test.ts \
  tests/unit/auth-access.test.ts
npm run lint -- \
  app/api/workspaces \
  lib/api/idempotency.ts \
  lib/web-scraping/job-service.ts
npm run typecheck
```

Expected: all exact endpoints pass, all mutations require idempotency, and static checks report no server/client boundary violations.

- [ ] **Step 6: Commit the same-origin API**

```bash
git add \
  systems/platform/web/lib/auth/access.ts \
  systems/platform/web/lib/api/auth.ts \
  systems/platform/web/lib/api/request.ts \
  'systems/platform/web/app/api/workspaces/[slug]/scrape-jobs' \
  'systems/platform/web/app/api/workspaces/[slug]/knowledge/[sourceId]/publish/route.ts' \
  'systems/platform/web/app/api/workspaces/[slug]/knowledge/[sourceId]/unpublish/route.ts' \
  systems/platform/web/tests/unit/web-scrape-job-routes.test.ts \
  systems/platform/web/tests/unit/knowledge-publication-routes.test.ts \
  systems/platform/web/tests/unit/api-request.test.ts \
  systems/platform/web/tests/unit/auth-access.test.ts
git commit -m "feat(web-scraping): expose same-origin scrape job API"
```

---

### Task 9: Build the native React Scrape/Crawl/Map playground and polling client

**Files:**

- Create: `systems/platform/web/components/web-scraping/firecrawl-playground.tsx`
- Create: `systems/platform/web/components/web-scraping/scrape-request-form.tsx`
- Create: `systems/platform/web/components/web-scraping/crawl-request-form.tsx`
- Create: `systems/platform/web/components/web-scraping/map-request-form.tsx`
- Create: `systems/platform/web/components/web-scraping/playground-response.tsx`
- Create: `systems/platform/web/components/web-scraping/use-scrape-job-polling.ts`
- Create: `systems/platform/web/hooks/use-visibility-polling.ts`
- Modify: `systems/platform/web/components/web-scraping/multi-value-field.tsx`
- Create: `systems/platform/web/tests/components/firecrawl-playground.test.tsx`
- Create: `systems/platform/web/tests/components/playground-response.test.tsx`

**Interfaces:**

- Consumes: Task 1 form defaults/request types and safe views, plus Task 8's create/detail/artifact endpoints.
- Produces: `FirecrawlPlayground(props: { institutionSlug: string; onJobCreated?: (job: ScrapeJobDetailView) => void }): JSX.Element`, form components with `{ value; errors; disabled; onChange }` props typed to their operation options, `PlaygroundResponse(props: { state: PlaygroundResponseState }): JSX.Element`, `readSafeApiError(response: Response): Promise<SafeApiError>`, `useVisibilityPolling<T>(input: { enabled: boolean; fetcher(signal: AbortSignal): Promise<T>; fingerprint(value: T): string; delaysMs: readonly number[] }): VisibilityPollingResult<T>`, and `useScrapeJobPolling(input: { institutionSlug: string; jobId: string | null; initial: ScrapeJobDetailView | null }): VisibilityPollingResult<ScrapeJobDetailView>`.

- [ ] **Step 1: Write accessible form/layout/polling tests first**

Use Testing Library and fake timers to cover:

- Scrape, Crawl, and Map tabs render only their approved controls;
- Markdown is explained as always included and cannot be disabled;
- selector/path/subdomain repeaters retain values across operation-tab switches;
- unsupported credentials, headers, scripts, external domains, Extract, Search, schedules, and retention controls do not render;
- client validation mirrors server bounds but server errors remain visible and associated with fields;
- submit sends only the strict operation payload and a fresh UUID idempotency header;
- desktop composition has stable request/flexible response columns, while source order keeps request before response when stacked;
- response states cover idle, submitting, queued/progress, empty, partial success, safe error, and completed/purged;
- result tabs derive from available formats and omit absent formats;
- polling uses bounded backoff, resets after a state/count change, aborts stale requests, pauses while `document.hidden`, and stops in terminal states.

Use this timer expectation:

```ts
expect(POLL_DELAYS_MS).toEqual([1_000, 1_500, 2_500, 4_000, 8_000]);
document.dispatchEvent(new Event("visibilitychange"));
await vi.advanceTimersByTimeAsync(8_000);
expect(fetchJob).not.toHaveBeenCalled();
```

- [ ] **Step 2: Run component tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/components/firecrawl-playground.test.tsx \
  tests/components/playground-response.test.tsx
```

Expected: FAIL because the native playground components and polling hook do not exist.

- [ ] **Step 3: Build the three forms from project primitives**

Use `Tabs`, `FieldSet`, `FieldGroup`, `Field`, `Input`, `Textarea`, `Checkbox`, `Switch`, `Select`, `ToggleGroup`, and `Button`; do not add a form dependency. Each form receives a typed value, field-error map, disabled flag, and `onChange` callback. Keep options explicit:

```tsx
export type ScrapeRequestFormProps = {
  value: ScrapeRequestDraft;
  errors: Record<string, string[]>;
  disabled: boolean;
  onChange(value: ScrapeRequestDraft): void;
};

export type ScrapeRequestDraft = Extract<
  ScrapeJobRequest,
  { operation: "scrape" }
>;

export function ScrapeRequestForm(props: ScrapeRequestFormProps) {
  return <FieldSet disabled={props.disabled}>
    <FieldGroup className="gap-4">
      <Field data-invalid={Boolean(props.errors.sourceUrl)}>
        <FieldLabel htmlFor="scrape-source-url">Public URL</FieldLabel>
        <Input
          id="scrape-source-url"
          value={props.value.sourceUrl}
          onChange={(event) => props.onChange({
            ...props.value,
            sourceUrl: event.currentTarget.value,
          })}
          aria-describedby="scrape-source-url-description"
        />
        <FieldDescription id="scrape-source-url-description">
          Markdown is always included in the stored result.
        </FieldDescription>
        <FieldError errors={(props.errors.sourceUrl ?? []).map((message) => ({ message }))} />
      </Field>
    </FieldGroup>
  </FieldSet>;
}
```

- `ScrapeRequestForm`: URL, additional formats, main-content toggle, include/exclude selectors, wait/timeout, mobile, ad blocking, PDF parsing, and attribute selector/name rows.
- `CrawlRequestForm`: base URL, include/exclude paths, path/discovery depth, page limit, sitemap, ignore query parameters, allowed subdomains, and a nested supported Scrape section.
- `MapRequestForm`: base URL, search, sitemap, bounded subdomain toggle, limit, and timeout.

Use semantic tokens and `gap-*` spacing. Labels, descriptions, errors, and control IDs must remain connected through the existing `Field` API.

- [ ] **Step 4: Compose the responsive two-panel playground**

`FirecrawlPlayground` owns only transient in-memory draft state and the latest safe job response. It must not use localStorage, sessionStorage, IndexedDB, URL query serialization, cookies, or analytics payloads for request options. Define `OperationRequestPanel` as a non-exported component in the same file that switches among the three typed form components. Compose the layout as:

```tsx
export type SafeApiError = {
  status: number;
  code: string;
  message: string;
  fieldErrors: Record<string, string[]>;
};

export type PlaygroundResponseState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "job"; job: ScrapeJobDetailView; selectedResultId: string | null }
  | { kind: "error"; error: SafeApiError };

<div className="grid items-start gap-6 lg:grid-cols-[minmax(20rem,24rem)_minmax(0,1fr)]">
  <Card className="min-w-0">
    <CardHeader>
      <CardTitle>Start a Scrape Job</CardTitle>
      <CardDescription>Choose Scrape, Crawl, or Map for a public URL.</CardDescription>
    </CardHeader>
    <CardContent>
      <OperationRequestPanel />
    </CardContent>
  </Card>
  <PlaygroundResponse state={responseState} />
</div>
```

On a successful `POST`, keep the job ID/safe view, reset sensitive option drafts to operation defaults, begin detail polling, and notify the surrounding page so the collection refreshes. No Firecrawl branding, logo, aurora, iframe, or upstream CSS is copied.

- [ ] **Step 5: Implement bounded visibility-aware polling**

Export:

```ts
export const POLL_DELAYS_MS = [1_000, 1_500, 2_500, 4_000, 8_000] as const;
export const ACTIVE_JOB_STATES = new Set([
  "queued", "scraping", "retrying", "indexing", "purging",
]);
```

Implement the timer/listener/abort machinery once in `use-visibility-polling.ts`, and make `useScrapeJobPolling` a typed wrapper that compares `{ state, counts, updatedAt }`; reset the delay index on change, otherwise advance to the cap. The generic hook uses one effect with an `AbortController`, recursive `setTimeout`, and one `visibilitychange` listener per mounted surface. Do not install a listener per row, interval-poll inactive jobs, open WebSocket/SSE, or update state after unmount.

```ts
export type VisibilityPollingResult<T> = {
  data: T | null;
  error: SafeApiError | null;
  refresh(): void;
};
```

- [ ] **Step 6: Render safe response tabs and exports**

`PlaygroundResponse` renders Preview, Markdown, HTML, Links, Images, Screenshot, Metadata, and JSON triggers only when the selected result advertises that data. Preview and stored screenshots use sanitized/private same-origin artifact responses; raw downloads use same-origin URLs. The Images tab lists validated image URLs with Copy/Open controls and does not embed remote `<img>` resources, so merely opening a result never makes the browser contact the scraped site. External result URLs use `target="_blank" rel="noopener noreferrer"`. Copy actions use the Clipboard API with an inline accessible success message. Never render upstream HTML via unsanitized `dangerouslySetInnerHTML`.

```tsx
const safeApiErrorSchema = z.object({
  code: z.string().min(1).max(100),
  message: z.string().min(1).max(500),
  fieldErrors: z.record(z.string(), z.array(z.string().max(300)).max(20)).default({}),
}).strict();

export async function readSafeApiError(response: Response): Promise<SafeApiError> {
  const parsed = safeApiErrorSchema.parse(await response.json());
  return { status: response.status, ...parsed };
}

const artifactHref = (kind: ResultArtifactKind) => {
  const query = new URLSearchParams({ resultId: result.id, artifact: kind });
  return `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs/${jobId}?${query}`;
};

{result.images.map((url) => <div key={url} className="flex gap-2">
  <span className="min-w-0 flex-1 truncate">{url}</span>
  <Button type="button" variant="outline" onClick={() => copyText(url)}>Copy</Button>
  <Button render={<a href={url} target="_blank" rel="noopener noreferrer" />}>Open</Button>
</div>)}
```

- [ ] **Step 7: Rerun component tests, lint, and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/components/firecrawl-playground.test.tsx \
  tests/components/playground-response.test.tsx
npm run lint -- components/web-scraping
npm run typecheck
```

Expected: all operation controls, responsive source order, result states, sanitization boundaries, and polling behavior pass.

- [ ] **Step 8: Commit the playground**

```bash
git add \
  systems/platform/web/components/web-scraping/firecrawl-playground.tsx \
  systems/platform/web/components/web-scraping/scrape-request-form.tsx \
  systems/platform/web/components/web-scraping/crawl-request-form.tsx \
  systems/platform/web/components/web-scraping/map-request-form.tsx \
  systems/platform/web/components/web-scraping/playground-response.tsx \
  systems/platform/web/components/web-scraping/use-scrape-job-polling.ts \
  systems/platform/web/hooks/use-visibility-polling.ts \
  systems/platform/web/components/web-scraping/multi-value-field.tsx \
  systems/platform/web/tests/components/firecrawl-playground.test.tsx \
  systems/platform/web/tests/components/playground-response.test.tsx
git commit -m "feat(web-scraping): build native scrape job playground"
```

---

### Task 10: Build Scrape Job collection, detail, review, Map selection, and routes

**Files:**

- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/jobs/[jobId]/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/new/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/results/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/runs/[runId]/page.tsx`
- Create: `systems/platform/web/components/web-scraping/scrape-job-collection.tsx`
- Create: `systems/platform/web/components/web-scraping/scrape-job-detail.tsx`
- Create: `systems/platform/web/components/web-scraping/job-result-review.tsx`
- Create: `systems/platform/web/components/web-scraping/scrape-job-actions.tsx`
- Modify: `systems/platform/web/components/knowledge/knowledge-navigation.tsx`
- Modify: `systems/platform/web/components/admin/breadcrumbs.tsx`
- Create: `systems/platform/web/tests/components/scrape-job-collection.test.tsx`
- Create: `systems/platform/web/tests/components/scrape-job-detail.test.tsx`
- Create: `systems/platform/web/tests/components/job-result-review.test.tsx`
- Create: `systems/platform/web/tests/unit/web-scrape-legacy-routes.test.ts`

**Interfaces:**

- Consumes: Task 3 collection/detail queries, Task 8 mutation endpoints, Task 9 playground/polling hook, and existing `ResponsiveCollection`, `CollectionToolbar`, and `CursorPagination` primitives.
- Produces: `ScrapeJobCollection(props: { institutionSlug: string; page: CursorPage<ScrapeJobSummary>; counts: Record<ScrapeJobState, number> }): JSX.Element`, `ScrapeJobDetail(props: { institutionSlug: string; job: ScrapeJobDetailView }): JSX.Element`, `ScrapeJobActions(props: { institutionSlug: string; job: ScrapeJobDetailView }): JSX.Element`, and `JobResultReview(props: { institutionSlug: string; jobId: string; results: ScrapeResultSummary[] }): JSX.Element`; plus the base/detail server pages and four authorized legacy redirects.

- [ ] **Step 1: Write collection/detail/action/review tests first**

Cover:

```tsx
render(<ScrapeJobDetail institutionSlug="acme" job={failedJob} />);
expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
expect(screen.getByRole("button", { name: "Delete" })).toBeVisible();
expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();

render(<JobResultReview institutionSlug="acme" jobId={job.id} results={mixedResults} />);
expect(screen.getAllByRole("checkbox", { name: /select result/i })).toHaveLength(2);
expect(screen.getByText("Indexed")).toBeVisible();
```

- paginated collection filtering by operation/state/search and accessible desktop table/mobile cards;
- state, progress counts, attempt history, safe failure, timestamps, purge confirmation, and Knowledge links;
- the exact allowed action set supplied by the server, with no client-invented action;
- bounded multi-result Approve/Reject submission and per-result errors;
- Fail confirmation explaining that unreviewed results remain retryable;
- Retry requiring no option controls;
- Delete confirmation appearing only for failed/cancelled jobs;
- Map copy/open/copy-all/JSON export and selected discovery submission;
- one created Scrape Job link per selected canonical URL;
- active-state polling and refresh without per-row intervals; and
- all four legacy route components calling `redirect` to the base route.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/components/scrape-job-collection.test.tsx \
  tests/components/scrape-job-detail.test.tsx \
  tests/components/job-result-review.test.tsx \
  tests/unit/web-scrape-legacy-routes.test.ts
```

Expected: FAIL because the base page still lists configurations and the detail route/components do not exist.

- [ ] **Step 3: Compose the authenticated Scrape Jobs Server Component**

The base page must authorize before data access, load independent initial data in parallel, and pass only safe serializable views:

```tsx
type PageProps = {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ScrapeJobsPage({ params, searchParams }: PageProps) {
  const [{ institutionSlug }, rawQuery] = await Promise.all([params, searchParams]);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const query = parseScrapeJobCollectionQuery(rawQuery);
  const [page, counts] = await Promise.all([
    getScrapeJobCollection(membership.institutionId, query),
    getScrapeJobStateCounts(membership.institutionId),
  ]);

  return <div className="flex flex-col gap-6">
    <PageHeader title="Scrape Jobs" description="Acquire public web content, review it, and create indexed Knowledge Items." />
    <FirecrawlPlayground institutionSlug={institutionSlug} />
    <ScrapeJobCollection institutionSlug={institutionSlug} page={page} counts={counts} />
  </div>;
}
```

Do not query `web_scrape_configs` or expose New Configuration/Schedule/Run/Result tabs.

- [ ] **Step 4: Build collection and detail presentation**

`ScrapeJobCollection` uses `ResponsiveCollection`, `CollectionToolbar`, and `CursorPagination`. Show operation, source host/path, aggregate state, counts, attempt count, created/updated times, and a detail link. It may poll the collection only when at least one page item is active; pause while hidden.

```tsx
export function ScrapeJobDetail({ institutionSlug, job }: {
  institutionSlug: string;
  job: ScrapeJobDetailView;
}) {
  return <div className="flex flex-col gap-6">
    <JobProgress state={job.state} counts={job.counts} />
    {job.failure ? <SafeFailureAlert failure={job.failure} /> : null}
    <ScrapeJobActions institutionSlug={institutionSlug} job={job} />
    <AttemptHistory attempts={job.attempts} />
    <JobResultReview institutionSlug={institutionSlug} jobId={job.id} results={job.results.items} />
    <KnowledgeItemLinks links={job.knowledgeLinks} />
  </div>;
}
```

The detail page authorizes and calls `getScrapeJobDetail`. `ScrapeJobDetail` renders aggregate progress, safe failure/recovery copy, attempt history, results, and `ScrapeJobActions`. Actions call same-origin APIs with a fresh UUID key, disable during submission, announce outcomes, and refresh from the returned safe detail.

For `open_knowledge_items`, use the safe `knowledgeLinks` already in the detail envelope: navigate to the Knowledge Items collection when there are none (the normal completed Map case), navigate directly when there is one, or open an accessible menu/dialog of item links when there are several. Do not invent a publication mutation or expose internal source/revision identifiers beyond the same-origin Knowledge Item URLs.

- [ ] **Step 5: Build per-result review and Map discovery actions**

`JobResultReview` supports selecting up to 100 `needs_review` content results, previewing one result, and sending explicit decisions. Results in indexing/indexed/rejected/failed states are read-only. Show the Knowledge link only after indexed.

```ts
const decisions = selectedResultIds.map((resultId) => ({
  resultId,
  decision: decisionByResultId[resultId],
}));
const response = await fetch(
  `/api/workspaces/${encodeURIComponent(institutionSlug)}/scrape-jobs/${jobId}/review`,
  {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({ decisions }),
  },
);
if (!response.ok) throw await readSafeApiError(response);
```

For Map, render discovery URL/title/description with Copy and Open. Copy All and JSON download operate on the currently loaded safe discoveries. Selection calls `/selections`; after success, render each returned Scrape Job link. No selection calls review/index or creates a Knowledge Item.

- [ ] **Step 6: Redirect every legacy route and relabel navigation**

Replace each legacy page body with the same server redirect pattern:

```tsx
import { redirect } from "next/navigation";

type LegacyProps = { params: Promise<{ institutionSlug: string }> };

export default async function LegacyWebScrapingRoute({ params }: LegacyProps) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);
  redirect(`/workspace/${institutionSlug}/knowledge/web-scraping`);
}
```

Change Knowledge navigation labels to `Knowledge Items` and `Scrape Jobs`; keep their routes unchanged. Add `jobs: "Jobs"` to breadcrumb labels while UUID job/source segments remain `Detail`.

- [ ] **Step 7: Rerun component/route tests, lint, and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/components/scrape-job-collection.test.tsx \
  tests/components/scrape-job-detail.test.tsx \
  tests/components/job-result-review.test.tsx \
  tests/unit/web-scrape-legacy-routes.test.ts
npm run lint -- \
  'app/(management)/workspace/[institutionSlug]/knowledge/web-scraping' \
  components/web-scraping \
  components/knowledge/knowledge-navigation.tsx \
  components/admin/breadcrumbs.tsx
npm run typecheck
```

Expected: the base/detail routes render the new job domain, action/review tests pass, and every legacy route redirects after authorization.

- [ ] **Step 8: Commit the Scrape Jobs surfaces**

```bash
git add \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping' \
  systems/platform/web/components/web-scraping/scrape-job-collection.tsx \
  systems/platform/web/components/web-scraping/scrape-job-detail.tsx \
  systems/platform/web/components/web-scraping/job-result-review.tsx \
  systems/platform/web/components/web-scraping/scrape-job-actions.tsx \
  systems/platform/web/components/knowledge/knowledge-navigation.tsx \
  systems/platform/web/components/admin/breadcrumbs.tsx \
  systems/platform/web/tests/components/scrape-job-collection.test.tsx \
  systems/platform/web/tests/components/scrape-job-detail.test.tsx \
  systems/platform/web/tests/components/job-result-review.test.tsx \
  systems/platform/web/tests/unit/web-scrape-legacy-routes.test.ts
git commit -m "feat(web-scraping): add scrape job collection and review"
```

---

### Task 11: Convert the Knowledge collection/detail into publication-only Items

**Files:**

- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Create: `systems/platform/web/components/knowledge/knowledge-item-collection.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-item-detail.tsx`
- Create: `systems/platform/web/components/knowledge/knowledge-intake-queue.tsx`
- Modify: `systems/platform/web/lib/knowledge/types.ts`
- Modify: `systems/platform/web/lib/knowledge/queries.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-queries.test.ts`
- Modify: `systems/platform/web/tests/unit/knowledge-service.test.ts`
- Create: `systems/platform/web/tests/components/knowledge-items.test.tsx`
- Create: `systems/platform/web/tests/components/knowledge-item-detail.test.tsx`
- Create: `systems/platform/web/tests/components/knowledge-intake-queue.test.tsx`

**Interfaces:**

- Consumes: Task 7 publication state/service, Task 8 publication endpoints, Task 9's generic visibility polling, and existing intake parse/review routes.
- Produces: `KnowledgeItemListItem`, `KnowledgeItemDetailView`, `KnowledgeIntakeListItem`, `getKnowledgeItems(input: { institutionId: string; status: KnowledgePublicationState | null; cursor: string | null }): Promise<CursorPage<KnowledgeItemListItem>>`, `getKnowledgeItemDetail(institutionId: string, sourceId: string): Promise<KnowledgeItemDetailView>`, `getKnowledgeIntakeQueue(institutionId: string): Promise<KnowledgeIntakeListItem[]>`, `KnowledgeItemCollection`, `KnowledgeItemDetail`, and `KnowledgeIntakeQueue` components with safe serializable props only.

- [ ] **Step 1: Write item query and UI tests first**

Assert:

```tsx
render(<KnowledgeItemDetail institutionSlug="acme" item={unpublishedItem} />);
expect(screen.getByRole("button", { name: "Publish" })).toBeVisible();
for (const forbidden of ["Retry", "Review", "Cancel", "Fail", "Reindex", "Replace", "Delete"]) {
  expect(screen.queryByRole("button", { name: forbidden })).not.toBeInTheDocument();
}
expect(getKnowledgeItemsQuery).toHaveSelectedColumns(SAFE_KNOWLEDGE_ITEM_COLUMNS);
expect(getKnowledgeItemsQuery).toHaveFilter("indexed_revision_id", "not.is", null);
```

- rows without `indexed_revision_id` never appear in the Knowledge Items collection;
- status filters accept only Published and Unpublished;
- Published means the indexed revision has a serving active revision; Unpublished means indexed but not serving;
- pending Publish/Unpublish is shown as progress while the prior stable state/action remains understandable;
- a scraped item shows job/result URL, canonical/final URL, checksum, indexed revision, timestamps, and a sanitized content preview;
- Unpublished renders only Publish; Published renders only Unpublish;
- Retry, Review, Cancel, Fail, Reindex, Replace, and Delete never render or submit from Knowledge Item components;
- a Published item with a newer indexed revision explains that Unpublish then Publish will serve the latest revision; and
- intake/upload/review controls remain in a separately labelled pending-intake queue and are never passed to `KnowledgeItemCollection`.

- [ ] **Step 2: Run focused tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/knowledge-queries.test.ts \
  tests/unit/knowledge-service.test.ts \
  tests/components/knowledge-items.test.tsx \
  tests/components/knowledge-item-detail.test.tsx \
  tests/components/knowledge-intake-queue.test.tsx
```

Expected: FAIL because the collection currently exposes processing statuses and the detail exposes Reindex/Replace/Delete.

- [ ] **Step 3: Define the publication-only item view**

Replace list/detail presentation types with:

```ts
export type KnowledgePublicationState = "unpublished" | "published";

export type KnowledgeItemListItem = {
  id: string;
  title: string;
  kind: "file" | "text" | "url" | "web";
  publicationState: KnowledgePublicationState;
  pendingAction: "publish" | "unpublish" | null;
  indexedRevisionId: string;
  activeRevisionId: string | null;
  updatedAt: string;
};

export type KnowledgeItemDetailView = KnowledgeItemListItem & {
  checksum: string;
  indexedAt: string;
  sourceJob: { id: string; href: string } | null;
  sourceResultId: string | null;
  canonicalUrl: string | null;
  finalUrl: string | null;
  preview: { mediaType: "text/markdown" | "text/plain"; text: string };
  availableAction: "publish" | "unpublish";
  publicationFailure: { code: string; summary: string } | null;
};

export type KnowledgeIntakeListItem = {
  id: string;
  title: string;
  kind: "file" | "text" | "url";
  processingState: string;
  reviewHref: string | null;
  updatedAt: string;
};
```

`KnowledgeItemDetailView` contains no storage/workspace/document keys or scraped raw HTML. Bound the preview by the repository's existing detail-preview limit before it enters the view.

- [ ] **Step 4: Restrict queries to indexed items and derive stable publication state**

Use explicit columns and `.not("indexed_revision_id", "is", null)`. Parse only `status=published|unpublished`; filter Published by `active_revision_id IS NOT NULL` and Unpublished by `active_revision_id IS NULL`. Fetch item page and counts in parallel. Remove processing-status polling/counts from this collection; publication pending state may poll the detail/collection with the shared bounded visibility-aware hook.

```ts
const SAFE_KNOWLEDGE_ITEM_COLUMNS = [
  "id", "title", "kind", "indexed_revision_id", "active_revision_id",
  "publication_action", "publication_failure_code", "updated_at",
].join(",");

let query = db
  .from("knowledge_sources")
  .select(SAFE_KNOWLEDGE_ITEM_COLUMNS)
  .eq("institution_id", input.institutionId)
  .not("indexed_revision_id", "is", null)
  .order("updated_at", { ascending: false })
  .limit(PAGE_SIZE + 1);
if (input.status === "published") query = query.not("active_revision_id", "is", null);
if (input.status === "unpublished") query = query.is("active_revision_id", null);
```

Keep `AddSourceSurface` in the page header as an intake entry point. Add `getKnowledgeIntakeQueue`, which selects a bounded 25-row set with `indexed_revision_id IS NULL` and returns safe title/kind/processing state plus a review link only when review is available. Render it under a distinct `Pending intake` heading through `KnowledgeIntakeQueue`; it is not counted, filtered, or labelled as Knowledge Items. Upload, parse, and review routes remain pre-item workflows, so an administrator can recover a staged source after reload without exposing Review/Retry on an Item row.

- [ ] **Step 5: Build publication-only collection and detail components**

Use `ResponsiveCollection` for title, type, Published/Unpublished badge, pending action, and updated time. In detail, render:

```tsx
const action = item.publicationState === "published" ? "unpublish" : "publish";
<Button
  type="button"
  disabled={item.pendingAction !== null || isPending}
  onClick={() => startTransition(() => requestPublication(action))}
>
  {action === "publish" ? "Publish" : "Unpublish"}
</Button>
```

- safe content/provenance preview;
- canonical/final URL and originating Scrape Job link for web content;
- indexed checksum/revision and active revision;
- one button derived from `publicationState`; and
- stable error/retry copy for a failed publication request, where retry means pressing the same Publish or Unpublish action again.

Buttons call the exact same-origin publication endpoint with a fresh UUID key, use a transition/loading state, and refresh from the server. There is no generic lifecycle menu.

Remove `reindexSourceAction`, `replaceFileSourceAction`, and `deleteSourceAction` from the exported management actions because Item details no longer expose those lifecycle mutations. Retain parse/review/retry-index actions only for rows still in the explicitly separate intake workflow.

- [ ] **Step 6: Replace the route composition**

Update the list title/description to Knowledge Items, replace the old processing status filter with Published/Unpublished, and load the intake queue, item page, and publication counts in parallel. Render `KnowledgeIntakeQueue` separately above `KnowledgeItemCollection`. Update `[sourceId]/page.tsx` to render `KnowledgeItemDetail` without importing old server actions:

```tsx
const item = await getKnowledgeItemDetail(membership.institutionId, sourceId);
return <div className="flex flex-col gap-6">
  <PageHeader title={item.title} description="Indexed content and publication state." />
  <KnowledgeItemDetail institutionSlug={institutionSlug} item={item} />
</div>;
```

- [ ] **Step 7: Rerun tests, lint, and typecheck**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/knowledge-queries.test.ts \
  tests/unit/knowledge-service.test.ts \
  tests/components/knowledge-items.test.tsx \
  tests/components/knowledge-item-detail.test.tsx \
  tests/components/knowledge-intake-queue.test.tsx
npm run lint -- \
  'app/(management)/workspace/[institutionSlug]/knowledge' \
  components/knowledge \
  lib/knowledge
npm run typecheck
```

Expected: only indexed items appear, action tests expose exactly Publish or Unpublish, and pre-index intake rows remain outside the item collection.

- [ ] **Step 8: Commit the Knowledge Items surfaces**

```bash
git add \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/page.tsx' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/[sourceId]/page.tsx' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts' \
  systems/platform/web/components/knowledge/knowledge-item-collection.tsx \
  systems/platform/web/components/knowledge/knowledge-item-detail.tsx \
  systems/platform/web/components/knowledge/knowledge-intake-queue.tsx \
  systems/platform/web/lib/knowledge/types.ts \
  systems/platform/web/lib/knowledge/queries.ts \
  systems/platform/web/lib/knowledge/service.ts \
  systems/platform/web/tests/unit/knowledge-queries.test.ts \
  systems/platform/web/tests/unit/knowledge-service.test.ts \
  systems/platform/web/tests/components/knowledge-items.test.tsx \
  systems/platform/web/tests/components/knowledge-item-detail.test.tsx \
  systems/platform/web/tests/components/knowledge-intake-queue.test.tsx
git commit -m "feat(knowledge): expose publication-only knowledge items"
```

---

### Task 12: Reconcile historical data, remove configuration ownership, and retire legacy code

**Files:**

- Create: `systems/platform/web/supabase/migrations/20260801110100_web_scrape_jobs_cleanup.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `systems/platform/web/lib/web-scraping/cutover.ts`
- Modify: `systems/platform/web/scripts/firecrawl-cutover.ts`
- Create: `systems/platform/web/scripts/verify-web-scrape-job-cutover.sql`
- Modify: `systems/platform/web/tests/unit/web-scrape-cutover.test.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-migration.test.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-job-migration.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`
- Delete: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions.ts`
- Delete: `systems/platform/web/components/web-scraping/configuration-list.tsx`
- Delete: `systems/platform/web/components/web-scraping/configuration-wizard.tsx`
- Delete: `systems/platform/web/components/web-scraping/run-list.tsx`
- Delete: `systems/platform/web/components/web-scraping/run-detail.tsx`
- Delete: `systems/platform/web/components/web-scraping/result-list.tsx`
- Delete: `systems/platform/web/components/web-scraping/result-preview.tsx`
- Delete: `systems/platform/web/components/web-scraping/map-discovery-list.tsx`
- Delete: `systems/platform/web/components/web-scraping/scraping-tabs.tsx`
- Delete: `systems/platform/web/components/web-scraping/bulk-progress.tsx`
- Delete: `systems/platform/web/components/web-scraping/bulk-toolbar.tsx`
- Delete: `systems/platform/web/components/knowledge/knowledge-collection.tsx`
- Delete: `systems/platform/web/components/knowledge/source-detail.tsx`
- Delete: `systems/platform/web/lib/web-scraping/bulk-worker.ts`
- Delete: `systems/platform/web/lib/web-scraping/schedule.ts`
- Delete: `systems/platform/web/lib/web-scraping/wizard.ts`
- Delete: `systems/platform/web/lib/web-scraping/schema.ts`
- Delete: `systems/platform/web/lib/web-scraping/types.ts`
- Delete: `systems/platform/web/tests/components/web-scrape-wizard.test.tsx`
- Delete: `systems/platform/web/tests/unit/web-scrape-actions.test.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-bulk-worker.test.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-queries.test.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-schema.test.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-schedule.test.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-promotion-migration.test.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-wizard-state.test.ts`

**Interfaces:**

- Consumes: all additive tables/RPCs from Tasks 2 and 7, historical configuration/run/result/source rows, immutable artifact loaders, and the current public-URL/redirect validator.
- Produces: `CutoverCommand = "status" | "prepare" | "finalize"`, `runWebScrapeCutover(command: CutoverCommand): Promise<CutoverReport>`, and `CutoverReport = { sourceCounts: Record<string, number>; targetCounts: Record<string, number>; checksumAggregates: Record<string, string>; blockers: Array<{ code: string; count: number }>; readyForCleanup: boolean }`; the cleanup migration then leaves only job-owned attempts/results and final `web_scrape_item_revisions.state public.web_scrape_result_state`.

- [ ] **Step 1: Write deterministic reconciliation and cleanup tests first**

Build fixtures for:

```ts
await seedLegacyWebScrapeFixture({
  configurations: [configWithoutRuns, configWithDuplicateCanonicalUrls],
  runs: [completedKeptRun, reviewableRun, failedRun, cancelledRun, activeLeasedRun],
  knowledgeSources: [publishedFileSource, publishedLegacyTextSource, publishedLegacyUrlSource],
});

await expect(runWebScrapeCutover("prepare")).rejects.toMatchObject({
  code: "CUTOVER_ACTIVE_WORK_BLOCKED",
});
await releaseLegacyLease(activeLeasedRun.id);
const first = await runWebScrapeCutover("prepare");
const second = await runWebScrapeCutover("prepare");
expect(second).toEqual(first);
expect(first.readyForCleanup).toBe(true);
```

- a configuration with no run;
- successful Scrape, partial Crawl, completed Map, failed, and cancelled runs;
- a historical Batch Scrape with multiple URLs;
- ready-for-review, kept, discarded, failed, and duplicate-checksum revisions;
- duplicate `(institution_id, canonical_url)` items across configurations;
- promoted Knowledge sources and active revisions; and
- an active leased run that must block cutover.

Assert one job per historical run, zero jobs for configurations without runs, stable reruns of prepare, exact state/result mapping, source URL retention, retryable-only option retention, completed option purge, promoted Knowledge links, no lost checksums, no cross-tenant links, and cleanup refusal while any legacy run/schedule is active.

- [ ] **Step 2: Run cutover/migration tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-cutover.test.ts \
  tests/unit/web-scrape-migration.test.ts \
  tests/unit/web-scrape-job-migration.test.ts
```

Expected: FAIL because the current cutover understands configurations/runs but not the job reconciliation or cleanup gate.

- [ ] **Step 3: Implement an idempotent prepare/status/finalize cutover tool**

Keep `npm run firecrawl:cutover -- <command>` and support:

```text
status    read-only counts, invariants, active leases, and blockers
prepare   transactional backfill/deduplication with an advisory lock
finalize  read-only verification that the cleanup migration completed
```

`prepare` must:

1. take a named Postgres advisory lock and refuse active/scheduled configuration work;
2. use each historical run ID as its deterministic job ID and link that run as attempt 1;
3. map `batch_scrape` to user-facing `scrape`, while encoding multiple historical URLs only in an internal `legacyBatch` retained option shape for retryable jobs;
4. derive `source_url` from the first `input_urls` entry, otherwise the first configuration seed URL;
5. map completed/kept rows to completed/indexed links, reviewable rows to `needs_review`, failed/cancelled rows to their retryable states, discarded rows to `rejected`, and completed Map rows to discovery results;
6. retain transformed options only for failed, cancelled, or reviewable jobs; clear successful options and set `options_purged_at`;
7. clear option-bearing `config_snapshot` from linked attempts after the job copy is verified;
8. backfill `indexed_revision_id` from existing active Knowledge revisions and preserve them as Published;
9. ensure every indexed revision has immutable approved bytes: retain file/Scrape artifacts, snapshot legacy text bytes, and fetch a legacy direct URL once through the public URL/redirect policy into `knowledge-files`; verify the snapshot checksum before recording it and block cleanup on any missing snapshot;
10. re-key page identity to `(institution_id, canonical_url)` by selecting the oldest page row, moving every result, retaining every promoted revision/source link, and recording source conflicts for operator review without deleting Knowledge Items; and
11. sanitize any historical web-scrape audit metadata down to identifiers/transitions/counts, verify no application Storage object/cache table contains a serialized configuration snapshot, and scrub creation idempotency checksums for already completed jobs; and
12. write a cutover report with source/target row counts and SHA-256 checksum aggregates, never option bodies.

The internal legacy request type is not exported by `job-schema.ts` and is never accepted by POST. Its exact shape is:

```ts
export type LegacyBatchJobOptions = {
  legacyBatch: true;
  urls: string[];
  scrape: ScrapeOptions;
};
```

The worker revalidates every URL and uses the same server limits; after a successful retry, normal purge removes this sole retained copy.

- [ ] **Step 4: Add the final cleanup migration with hard preconditions**

The migration repeats read-only reconciliation assertions and raises before destructive DDL if any count/link/checksum/tenant invariant fails. It must remain self-contained on a fresh empty database so `supabase db reset` can apply the complete migration chain; a non-empty production database succeeds only after the explicit prepare report/snapshots satisfy the same gates. Once verified, it must:

```sql
do $cleanup_gate$
begin
  if exists (
    select 1 from public.web_scrape_runs
    where job_id is null or config_snapshot is not null
  ) then
    raise exception using errcode = 'P0001', message = 'web_scrape_cleanup_unreconciled_attempts';
  end if;
  if exists (
    select 1 from public.knowledge_indexed_documents
    where artifact_bucket is null
       or artifact_storage_key is null
       or artifact_media_type is null
       or artifact_checksum is null
  ) then
    raise exception using errcode = 'P0001', message = 'web_scrape_cleanup_missing_artifact';
  end if;
end
$cleanup_gate$;

alter table public.web_scrape_item_revisions
  alter column job_id set not null,
  alter column attempt_id set not null,
  alter column result_kind set not null,
  alter column result_state set not null;

-- Run these only after the explicit legacy RPC/function drops below.
alter table public.web_scrape_item_revisions drop column state;
drop type public.web_scrape_candidate_state;
alter table public.web_scrape_item_revisions rename column result_state to state;
```

- make `web_scrape_runs.job_id` non-null and keep unique `(job_id, attempt)` plus one-active-attempt constraints;
- drop `config_id`, `config_version`, `config_snapshot`, and `input_urls` from attempts;
- drop configuration ownership from `web_scrape_items` and enforce unique `(institution_id, canonical_url)`;
- remove the legacy `(item_id, normalized_checksum)` uniqueness and retain a non-unique checksum lookup index for deduplication;
- make result `job_id`/`attempt_id` non-null and preserve direct Knowledge source/revision links;
- assert every result has `result_kind` and `result_state`, drop the legacy candidate `state` column and `web_scrape_candidate_state` enum, then rename `result_state` to `state` so the final generated types expose only the approved result vocabulary;
- require every `knowledge_indexed_documents` row to have a complete immutable artifact reference/checksum before later Publish can be accepted;
- drop `web_scrape_run_items`, bulk-operation tables, and `web_scrape_configs` after verified link migration;
- drop configuration creation, enqueue, pause/disable, schedule-claim, old Keep/Discard, and bulk RPCs;
- retain attempts, job results, artifact manifests, selections, and reconciliation records; and
- revoke/drop scheduler grants so no process can create configuration-owned work.

Do not drop historical Knowledge Items, revisions, serving mappings, audit events, or normalized storage artifacts.

- [ ] **Step 5: Remove legacy React/server modules after proving no imports**

Move any still-needed `CandidateArtifact`/normalization types into `job-types.ts`, then run:

```bash
cd systems/platform/web
rg -n "ConfigurationWizard|ConfigurationList|ScrapingTabs|RunList|RunDetail|ResultList|ResultPreview|MapDiscoveryList|claim_due_web_scrape_configs|create_web_scrape_config|scheduleCron|batch_scrape" \
  app components lib worker tests
```

Expected before deletion: matches only in the listed legacy files, cutover compatibility code, historical migration tests, and explicit absence assertions. Delete the listed legacy files, update remaining imports, and ensure public/runtime matches for `batch_scrape` remain only inside cutover/internal legacy retry code.

- [ ] **Step 6: Exercise reset, prepare, cleanup, and final verification**

Run:

```bash
cd systems/platform/web
npx supabase db reset --local --version 20260801100000
npm run firecrawl:cutover -- status
npm run firecrawl:cutover -- prepare
npm run firecrawl:cutover -- prepare
npx supabase migration up --local
npm run firecrawl:cutover -- finalize
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/verify-web-scrape-job-cutover.sql
npx supabase test db --local supabase/tests/web_scrape_jobs.test.sql
npx supabase test db --local supabase/tests/knowledge_item_publication.test.sql
npx vitest run \
  tests/unit/web-scrape-cutover.test.ts \
  tests/unit/web-scrape-migration.test.ts \
  tests/unit/web-scrape-job-migration.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/web-scrape-control-plane.test.ts
```

Expected: reset stops immediately before cleanup, the second prepare is a no-op with identical counts/checksums, the one pending cleanup migration applies, finalize reports no legacy ownership/scheduler, configurations with no run create no job, and all retained jobs/results/Knowledge links reconcile.

- [ ] **Step 7: Regenerate types and prove the retired model is absent**

Run:

```bash
cd systems/platform/web
npx supabase gen types --local --lang typescript --schema public > /tmp/gemastik-web-database.types.ts
cp /tmp/gemastik-web-database.types.ts lib/supabase/database.types.ts
rg -n "web_scrape_configs|web_scrape_bulk_operations|config_snapshot|schedule_cron" \
  lib/supabase/database.types.ts app components lib worker
```

Expected: no runtime/type references remain. Historical migration and cutover test fixtures may still mention the retired identifiers deliberately.

- [ ] **Step 8: Commit the verified cutover and legacy removal**

```bash
git add \
  systems/platform/web/supabase/migrations/20260801110100_web_scrape_jobs_cleanup.sql \
  systems/platform/web/lib/supabase/database.types.ts \
  systems/platform/web/lib/web-scraping/cutover.ts \
  systems/platform/web/scripts/firecrawl-cutover.ts \
  systems/platform/web/scripts/verify-web-scrape-job-cutover.sql \
  systems/platform/web/tests/unit/web-scrape-cutover.test.ts \
  systems/platform/web/tests/unit/web-scrape-migration.test.ts \
  systems/platform/web/tests/unit/web-scrape-job-migration.test.ts \
  systems/platform/web/tests/integration/web-scrape-control-plane.test.ts
git add -u -- \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions.ts' \
  systems/platform/web/components/web-scraping/configuration-list.tsx \
  systems/platform/web/components/web-scraping/configuration-wizard.tsx \
  systems/platform/web/components/web-scraping/run-list.tsx \
  systems/platform/web/components/web-scraping/run-detail.tsx \
  systems/platform/web/components/web-scraping/result-list.tsx \
  systems/platform/web/components/web-scraping/result-preview.tsx \
  systems/platform/web/components/web-scraping/map-discovery-list.tsx \
  systems/platform/web/components/web-scraping/scraping-tabs.tsx \
  systems/platform/web/components/web-scraping/bulk-progress.tsx \
  systems/platform/web/components/web-scraping/bulk-toolbar.tsx \
  systems/platform/web/components/knowledge/knowledge-collection.tsx \
  systems/platform/web/components/knowledge/source-detail.tsx \
  systems/platform/web/lib/web-scraping/bulk-worker.ts \
  systems/platform/web/lib/web-scraping/schedule.ts \
  systems/platform/web/lib/web-scraping/wizard.ts \
  systems/platform/web/lib/web-scraping/schema.ts \
  systems/platform/web/lib/web-scraping/types.ts \
  systems/platform/web/tests/components/web-scrape-wizard.test.tsx \
  systems/platform/web/tests/unit/web-scrape-actions.test.ts \
  systems/platform/web/tests/unit/web-scrape-bulk-worker.test.ts \
  systems/platform/web/tests/unit/web-scrape-queries.test.ts \
  systems/platform/web/tests/unit/web-scrape-schema.test.ts \
  systems/platform/web/tests/unit/web-scrape-schedule.test.ts \
  systems/platform/web/tests/unit/web-scrape-promotion-migration.test.ts \
  systems/platform/web/tests/unit/web-scrape-wizard-state.test.ts
git commit -m "refactor(web-scraping): cut over from configurations to jobs"
```

---

### Task 13: Prove tenant, SSRF, redaction, recovery, Compose, and end-to-end behavior

**Files:**

- Modify: `systems/platform/web/lib/web-scraping/telemetry.ts`
- Modify: `systems/platform/web/lib/web-scraping/job-service.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/lib/audit/sanitize.ts`
- Modify: `systems/platform/web/worker/scraping-worker.ts`
- Modify: `systems/platform/web/worker/knowledge-worker.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-telemetry.test.ts`
- Modify: `systems/platform/web/tests/security/web-scraping-security.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`
- Modify: `systems/platform/web/tests/integration/web-scrape-recovery.test.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts`
- Modify: `systems/platform/web/tests/e2e/web-scraping.spec.ts`
- Modify: `systems/platform/web/tests/e2e/firecrawl-failure.spec.ts`
- Modify: `systems/platform/web/tests/unit/firecrawl-compose.test.ts`
- Modify: `systems/platform/web/tests/unit/firecrawl-e2e-compose.test.ts`
- Modify: `systems/platform/tests/tunnel-compose.test.mjs`
- Modify: `systems/platform/web/tests/load/web-scraping-load.js`

**Interfaces:**

- Consumes: the complete safe API/worker/publication lifecycle from Tasks 1–12, existing deterministic Firecrawl/LightRAG fixtures, and current Compose topology snapshots.
- Produces: allowlist-only `WebScrapeTelemetryEvent`/`KnowledgePublicationTelemetryEvent` builders whose payload is `{ institutionId; resourceId; operation?: ScrapeJobOperation; action?: KnowledgePublicationAction; fromState?: string; toState?: string; outcome; count?: number; durationMs?: number; failureCode?: string }`; security, recovery, load, Compose, and E2E evidence for all five design journeys. This task adds no new public runtime interface.

- [ ] **Step 1: Extend redaction and security tests first**

Use canary option/content strings such as `#secret-selector-7241` and `SCRAPED_BODY_CANARY_9337`. Assert neither appears in safe API JSON, audit metadata, structured logger calls, metric labels, collection/detail HTML, JSON exports, browser storage, or error messages. Assert storage/workspace keys and Firecrawl IDs remain absent too.

```ts
const prohibited = [
  "#secret-selector-7241",
  "SCRAPED_BODY_CANARY_9337",
  "request_options",
  "candidate_workspace_key",
  "firecrawl_job_id",
];
const sinks = [apiJson, auditJson, loggerJson, metricText, renderedHtml, exportJson];
for (const sink of sinks) {
  for (const value of prohibited) expect(sink).not.toContain(value);
}
```

Add cross-tenant page/API/result/artifact/publication attempts; non-admin mutations; private/loopback/link-local/metadata/multicast/nonstandard-port URLs; DNS rebinding and redirect-to-private fixtures; escaped userinfo; disallowed sibling/external domains; malicious HTML/Markdown; spreadsheet-formula-style discovery exports; oversized result/export requests; and forged result/source/job relationships.

- [ ] **Step 2: Run the security-focused tests and confirm RED**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-telemetry.test.ts \
  tests/security/web-scraping-security.test.ts \
  tests/unit/firecrawl-compose.test.ts \
  tests/unit/firecrawl-e2e-compose.test.ts
```

Expected: FAIL until the new events/projections/export paths are allowlisted and the new route matrix is covered.

- [ ] **Step 3: Make telemetry and audit payloads allowlist-only**

Emit only identifiers, enum transitions, bounded counts, durations, attempt numbers, safe failure codes, and outcomes. Use named metrics:

```text
web_scrape_jobs_total{operation,state}
web_scrape_attempt_duration_seconds{operation,outcome}
web_scrape_results_total{operation,state}
web_scrape_state_duration_seconds{state}
web_scrape_purge_retries_total{operation}
knowledge_publication_total{action,outcome}
```

Audit actions are `web_scrape.job_created`, `job_transitioned`, `result_reviewed`, `job_retried`, `job_cancelled`, `job_failed`, `job_deleted`, `options_purged`, `knowledge.published`, and `knowledge.unpublished`. Their metadata schema rejects unknown keys and contains no option, URL query body, scraped content, selector, storage key, workspace key, or upstream response.

Wire service mutations and worker terminal transitions to these allowlisted event builders; do not pass arbitrary metadata through `sanitizeAuditMetadata` and assume filtering is sufficient. Audit/metric failure must follow the repository's existing policy without rolling back an already committed lifecycle transition, and any logged failure object must be reduced to the stable safe code first.

- [ ] **Step 4: Close SSRF, preview, download, and tenant boundaries**

Apply URL policy at request creation, every Retry, each Firecrawl final URL/redirect, every Crawl/Map discovery, screenshot/image fetch, and Map selection. Conservatively require allowed Crawl subdomains and Map subdomain results to be exact hosts or strict DNS descendants of the canonical source hostname; never infer sibling/external-domain authority. Sanitize Preview on the server, removing scripts, styles, forms, frames/objects, event handlers, remote `src`/`srcset`, inline URL styles, and unsafe schemes; anchors may retain only validated HTTP(S) targets with safe external-link attributes. Escape CSV-leading `=`, `+`, `-`, and `@` when text export is used; JSON exports remain typed result-only objects. Require tenant/job/result/source predicates in every service-role query.

```ts
await validatePublicJobUrl(candidateUrl, {
  allowedHosts: [source.hostname, ...allowedSubdomains],
});
const sanitized = sanitizeHtml(html, {
  allowedTags: [
    "p", "br", "strong", "em", "blockquote", "code", "pre",
    "h1", "h2", "h3", "h4", "ul", "ol", "li", "table",
    "thead", "tbody", "tr", "th", "td", "a",
  ],
  allowedAttributes: {},
  allowedSchemes: [],
});
return new Response(sanitized, {
  headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  },
});
```

- [ ] **Step 5: Expand the Firecrawl fixture server and lifecycle E2E tests**

Implement deterministic fixture modes for all-format Scrape, mixed Crawl, retryable failure then success, Map selections, cancellation, pagination, index failure, purge retry, Publish failure, and Unpublish failure/reconciliation. Cover these journeys:

```ts
test("Scrape review, index, publish, and unpublish", async ({ page }) => {
  await openScrapeJobs(page, "acme");
  await submitScrape(page, fixtureUrls.allFormats);
  await expectJobState(page, "needs_review");
  await approveVisibleResults(page);
  await expectJobState(page, "completed");
  await openCreatedKnowledgeItem(page);
  await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  await page.getByRole("button", { name: "Unpublish" }).click();
  await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();
});
```

1. Scrape -> Review -> indexed Unpublished item -> option purge -> Publish -> serving -> Unpublish -> not serving.
2. Failed Scrape -> one-click Retry without options UI -> success -> purge.
3. mixed Crawl -> review successes -> retry failures only -> multiple Knowledge links -> purge after every result is indexed/rejected.
4. Map -> discoveries -> purge -> selected URLs create one Scrape Job each -> no direct Knowledge Item.
5. cross-tenant job/result/artifact/item access denied.
6. desktop and mobile absence of configurations, schedules, API settings, Extract/Search, job actions on Knowledge Items, publication actions on Scrape Jobs, and upstream branding.

Inspect localStorage/sessionStorage during the first four journeys and assert no option field names/canaries are present after submission or completion.

- [ ] **Step 6: Prove unchanged deployment topology and load behavior**

Update Compose tests to snapshot/assert the existing service set and published ports, with no Vue/frontend/Nginx service. Keep `platform-web`, `platform-scraping-worker`, `platform-knowledge-worker`, `ai-plane-tunnel`, and existing dependencies unchanged. Update the load journey to create/poll/review jobs through same-origin endpoints with bounded active-job polling; do not benchmark Firecrawl directly from the browser harness.

```ts
assert.deepEqual(
  compose.services.filter((name) => name.startsWith("platform-") || name === "ai-plane-tunnel").sort(),
  ["ai-plane-tunnel", "platform-knowledge-worker", "platform-scraping-worker", "platform-web"],
);
assert.equal(compose.services.some((name) => /vue|frontend|nginx/i.test(name)), false);
assert.deepEqual(currentPublishedPorts, baselinePublishedPorts);
```

- [ ] **Step 7: Run security, integration, E2E, and Compose checks**

Run:

```bash
cd systems/platform/web
npx vitest run \
  tests/unit/web-scrape-telemetry.test.ts \
  tests/security/web-scraping-security.test.ts \
  tests/unit/firecrawl-compose.test.ts \
  tests/unit/firecrawl-e2e-compose.test.ts
npx vitest run --config vitest.integration.config.ts \
  tests/integration/web-scrape-control-plane.test.ts \
  tests/integration/web-scrape-recovery.test.ts \
  tests/integration/knowledge-item-publication.test.ts
npx playwright test \
  tests/e2e/web-scraping.spec.ts \
  tests/e2e/firecrawl-failure.spec.ts
cd /home/faishal/gemastik
node --test systems/platform/tests/tunnel-compose.test.mjs
docker compose -f systems/platform/compose.yml config --services
```

Expected: every tenant/SSRF/redaction/recovery journey passes, E2E proves the five core lifecycles plus absence checks, and Compose reports no new service or port.

- [ ] **Step 8: Commit the security and journey coverage**

```bash
git add \
  systems/platform/web/lib/web-scraping/telemetry.ts \
  systems/platform/web/lib/web-scraping/job-service.ts \
  systems/platform/web/lib/knowledge/service.ts \
  systems/platform/web/lib/audit/sanitize.ts \
  systems/platform/web/worker/scraping-worker.ts \
  systems/platform/web/worker/knowledge-worker.ts \
  systems/platform/web/tests/unit/web-scrape-telemetry.test.ts \
  systems/platform/web/tests/security/web-scraping-security.test.ts \
  systems/platform/web/tests/integration/web-scrape-control-plane.test.ts \
  systems/platform/web/tests/integration/web-scrape-recovery.test.ts \
  systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts \
  systems/platform/web/tests/e2e/web-scraping.spec.ts \
  systems/platform/web/tests/e2e/firecrawl-failure.spec.ts \
  systems/platform/web/tests/unit/firecrawl-compose.test.ts \
  systems/platform/web/tests/unit/firecrawl-e2e-compose.test.ts \
  systems/platform/tests/tunnel-compose.test.mjs \
  systems/platform/web/tests/load/web-scraping-load.js
git commit -m "test(web-scraping): verify secure scrape job lifecycles"
```

---

### Task 14: Update operations/acceptance documentation and run the complete release gate

**Files:**

- Modify: `docs/operations/firecrawl-admin-scraping.md`
- Modify: `docs/quality/firecrawl-admin-scraping-acceptance.md`
- Modify: `systems/platform/README.md`

**Interfaces:**

- Consumes: the approved design, completed implementation diff, cutover report, test output, build output, and Compose service/port output.
- Produces: operator runbook sections for rollout/rollback/recovery/alerts and a 15-row acceptance evidence matrix with columns `Criterion`, `Automated evidence`, `Manual evidence`, and `Result`; no runtime code or API contract changes.

- [ ] **Step 1: Write the operational and acceptance deltas**

Document:

```markdown
## Scrape Job operations
### Create, Retry, Cancel, Fail, Review, and Delete
### Option retention and permanent purge
### Stuck acquisition, indexing, and purge recovery

## Knowledge Item operations
### Publish recovery
### Unpublish reconciliation

## Cutover
### Pre-cleanup rollback
### Post-cleanup forward repair

## Acceptance evidence
| Criterion | Automated evidence | Manual evidence | Result |
|---|---|---|---|
```

- Scrape Job versus Knowledge Item responsibilities and exact routes/actions;
- same-origin browser boundary and server-owned Firecrawl/LightRAG settings;
- request-option retention/purge rules, including all-rejected Crawl and Map;
- active/terminal states, safe errors, cancellation, Retry, review, purge recovery, and publication recovery;
- migration order: deploy additive migrations, stop old scheduler/worker claims, run status/prepare twice, review counts/checksums, apply cleanup migration, deploy web/workers, run finalize, then resume workers;
- rollback boundary before cleanup, and forward-repair-only handling after legacy ownership is dropped;
- stuck-job, indexing, purge, Publish, and Unpublish metrics/alerts;
- proof that no service, port, credential path, or browser Firecrawl route was added; and
- every acceptance criterion and its automated/manual evidence command.

Do not document request-option values, Firecrawl credentials, tunnel secrets, storage keys, or internal workspace keys.

- [ ] **Step 2: Run formatting/lint/type/unit checks**

Run:

```bash
cd systems/platform/web
npm run lint
npm run typecheck
npm test
```

Expected: zero lint/type errors and the full Vitest unit/component/contract/security suite passes.

- [ ] **Step 3: Run database, integration, and acceptance checks**

Run:

```bash
cd systems/platform/web
npx supabase db reset --local
npx supabase db lint --local --level warning --fail-on error
npx supabase test db --local
npm run test:integration
npm run test:acceptance
npm run firecrawl:cutover -- status
npm run firecrawl:cutover -- finalize
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/verify-web-scrape-job-cutover.sql
```

Expected: migrations reset cleanly, RLS/RPC lint has no unresolved warning, pgTAP/integration/acceptance pass, and cutover verification reports complete reconciliation with no legacy scheduler/configuration ownership.

- [ ] **Step 4: Run browser and production build checks**

Run:

```bash
cd systems/platform/web
npm run test:e2e
npm run build
cd /home/faishal/gemastik
node --test systems/platform/tests/tunnel-compose.test.mjs
docker compose -f systems/platform/compose.yml config
docker compose -f systems/platform/compose.yml build \
  platform-web \
  platform-scraping-worker \
  platform-knowledge-worker
```

Expected: all Playwright journeys pass, Next production build succeeds, the topology contract is unchanged, and the three existing platform images build.

- [ ] **Step 5: Inspect the final diff for forbidden artifacts and scope**

Run:

```bash
cd /home/faishal/gemastik
git status --short
git diff --check
git diff --stat origin/main...HEAD
rg -n "firecrawl-ui|apiKey|scheduleCron|ConfigurationWizard|asChild|space-y-" \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping' \
  systems/platform/web/components/web-scraping \
  systems/platform/web/components/knowledge/knowledge-item-collection.tsx \
  systems/platform/web/components/knowledge/knowledge-item-detail.tsx \
  systems/platform/web/components/knowledge/knowledge-intake-queue.tsx \
  systems/platform/web/lib/web-scraping/job-schema.ts
rg -n "batch_scrape|create_web_scrape_config|claim_due_web_scrape_configs" \
  systems/platform/web/app \
  systems/platform/web/components \
  systems/platform/web/lib/web-scraping/job-schema.ts
! git diff --name-only origin/main...HEAD | rg -q '^firecrawl-ui/'
```

Expected: no whitespace errors, no staged pre-existing user files, no shipped upstream checkout, no public credential/schedule/configuration control, the first two searches return no matches, and historical Batch references are confined to the explicit cutover compatibility module/tests.

- [ ] **Step 6: Perform the 15-point acceptance review**

Read `docs/superpowers/specs/2026-07-31-react-firecrawl-scrape-jobs-design.md` and record evidence for each acceptance criterion in `docs/quality/firecrawl-admin-scraping-acceptance.md`. Verify specifically that:

```markdown
| Criterion | Automated evidence | Manual evidence | Result |
|---|---|---|---|
| 1. No Scrape Configuration management | `rg` absence check; legacy-route unit test | Scrape Jobs desktop/mobile navigation | Pass |
| 2. Separate domains and routes | Route/component tests | Open both collection routes | Pass |
| 3. Native responsive Scrape/Crawl/Map | Component and Playwright tests | Desktop/mobile two-panel review | Pass |
| 4. Retry without re-entry | Retry unit and E2E tests | Retry a failed fixture job | Pass |
| 5. Scrape/Crawl option purge | pgTAP and canary tests | Inspect completed job safe view | Pass |
| 6. Map option purge | pgTAP and Map E2E | Inspect completed Map safe view | Pass |
| 7. Crawl purge/all-rejected rules | State, pgTAP, and recovery tests | Exercise mixed/all-rejected fixtures | Pass |
| 8. Items only after reviewed indexing | Index integration and E2E tests | Approve a result and inspect collection timing | Pass |
| 9. Item actions only Publish/Unpublish | Component absence assertions | Inspect Published/Unpublished detail | Pass |
| 10. Indexed versus serving state | Publication integration tests | Publish and Unpublish a fixture Item | Pass |
| 11. Purged options absent from sinks | Canary security suite | Inspect browser storage and export | Pass |
| 12. Server controls retained | Tenant/SSRF/limit/security tests | Attempt rejected private/cross-tenant targets | Pass |
| 13. Legacy redirect/removal | Migration and legacy-route tests | Open all legacy routes | Pass |
| 14. No new runtime/service/port | Compose topology tests | Review Compose service/port output | Pass |
| 15. Full release gate | Unit/DB/integration/E2E/build commands | Review recorded command output | Pass |
```

1. no configuration UI/API/runtime remains;
2. routes and domains are separate;
3. all three native React workflows work responsively;
4. failed/cancelled Retry needs no re-entry;
5. successful Scrape/Crawl options are absent;
6. completed Map options are absent;
7. Crawl purge/all-rejected rules hold;
8. only reviewed/indexed content becomes an Item;
9. Item actions are only Publish/Unpublish;
10. indexed/not-serving and serving states are distinct;
11. option canaries are absent from every prohibited sink;
12. tenant/SSRF/limit/candidate/publication controls remain server-enforced;
13. legacy routes redirect and configurations are gone;
14. no runtime/service/port was introduced; and
15. all required automated/build/deployment checks passed.

- [ ] **Step 7: Commit documentation and evidence**

```bash
git add \
  docs/operations/firecrawl-admin-scraping.md \
  docs/quality/firecrawl-admin-scraping-acceptance.md \
  systems/platform/README.md
git commit -m "docs(web-scraping): document scrape job operations"
```

- [ ] **Step 8: Request final code review before integration**

Use `superpowers:requesting-code-review` against the complete branch diff. Resolve only findings that are verified against the approved design, rerun the affected focused tests, then rerun Steps 2–5 before choosing the branch integration workflow.

```text
REVIEW_BASE=origin/main
REVIEW_HEAD=HEAD
REVIEW_SPEC=docs/superpowers/specs/2026-07-31-react-firecrawl-scrape-jobs-design.md
REVIEW_PLAN=docs/superpowers/plans/2026-08-01-react-firecrawl-scrape-jobs.md
```
