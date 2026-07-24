# Firecrawl Operations and Acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove every approved operation, isolation boundary, multimodal path, recovery behavior, and acceptance criterion against deterministic fixtures and document a safe production rollout/rollback.

**Architecture:** A test-only Compose profile hosts a deterministic website and real pinned Firecrawl stack; the production URL policy remains unchanged and narrowly injected platform/proxy resolvers permit only the exact fixture hostname under `NODE_ENV=test`. Release evidence combines unit/contract/integration/E2E/security/load/recovery outputs with a traceability matrix and operations runbook.

**Tech Stack:** Playwright, Vitest, Pytest, k6, Docker Compose, deterministic Node fixture server, Supabase development project, real Firecrawl v2.11.0, real LightRAG AI-plane integration.

## Global Constraints

- CI never depends on the live PPID site.
- The test-only private fixture exception is impossible when `NODE_ENV !== "test"`.
  It is enabled independently in the platform URL resolver and Firecrawl egress
  proxy, and both accept only the exact fixture hostname/origin.
- Real SSRF tests still prove private/loopback/link-local/metadata/redirect/DNS-rebinding rejection.
- Logs/evidence contain no content, credentials, signed URLs, object keys, or raw workspace keys.
- A skipped live/credentialed gate is `NOT RUN`.
- Rollback disables new mutations/schedule claims and preserves serving knowledge.
- Production enablement requires AGPL-3.0 review, backup implications review, resource sizing, and two consecutive green full gates.

---

### Task 1: Add safe telemetry and operational health

**Files:**
- Create: `systems/platform/web/lib/web-scraping/telemetry.ts`
- Modify: `systems/platform/web/lib/health/service.ts`
- Modify: `systems/platform/web/lib/health/types.ts`
- Modify: `systems/platform/web/app/api/health/route.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-telemetry.test.ts`
- Modify: `systems/platform/web/tests/unit/health-service.test.ts`

**Interfaces:**
- Consumes: aggregate counts/timings and dependency status only.
- Produces: content-free structured events and health projection for Firecrawl/scraping worker queues.

- [ ] **Step 1: Write failing redaction/health tests**

Create `web-scrape-telemetry.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { safeScrapeEvent } from "@/lib/web-scraping/telemetry";

describe("scraping telemetry", () => {
  it("allows counters and rejects content-bearing or secret fields", () => {
    expect(safeScrapeEvent({
      event: "web_scrape.run_completed",
      correlationId: "00000000-0000-4000-8000-000000000001",
      durationMs: 1200,
      discovered: 12,
      unchanged: 8,
      failed: 1,
    })).toEqual(expect.objectContaining({ discovered: 12, unchanged: 8 }));
    for (const forbidden of [
      { content: "page body" },
      { url: "https://example.go.id/secret" },
      { objectKey: "tenant/path" },
      { workspaceKey: "a".repeat(64) },
      { authorization: "Bearer secret" },
    ]) expect(() => safeScrapeEvent({
      event: "web_scrape.invalid",
      correlationId: "00000000-0000-4000-8000-000000000001",
      ...forbidden,
    })).toThrow("UNSAFE_TELEMETRY_FIELD");
  });
});
```

Extend health tests to assert dependency states for `firecrawl`, `scrapingWorker`, `candidateQueue`, and `promotionQueue` without URLs/secrets.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-telemetry.test.ts \
  tests/unit/health-service.test.ts
```

Expected: telemetry module/health fields missing.

- [ ] **Step 3: Implement an allowlist telemetry projection**

Create `telemetry.ts`:

```typescript
import { z } from "zod";

const eventSchema = z.object({
  event: z.string().regex(/^web_scrape\.[a-z_]+$/),
  correlationId: z.uuid(),
  durationMs: z.number().int().nonnegative().optional(),
  queueDepth: z.number().int().nonnegative().optional(),
  discovered: z.number().int().nonnegative().optional(),
  allowed: z.number().int().nonnegative().optional(),
  rejected: z.number().int().nonnegative().optional(),
  fetched: z.number().int().nonnegative().optional(),
  processed: z.number().int().nonnegative().optional(),
  unchanged: z.number().int().nonnegative().optional(),
  failed: z.number().int().nonnegative().optional(),
  bytes: z.number().int().nonnegative().optional(),
  retryCount: z.number().int().nonnegative().optional(),
  candidateAgeSeconds: z.number().int().nonnegative().optional(),
  dependency: z.enum([
    "firecrawl", "playwright", "office_converter", "mineru", "lightrag",
  ]).optional(),
  status: z.enum(["healthy", "unhealthy", "completed", "completed_with_errors"]).optional(),
}).strict();

export function safeScrapeEvent(input: unknown) {
  const result = eventSchema.safeParse(input);
  if (!result.success) throw new Error("UNSAFE_TELEMETRY_FIELD");
  return result.data;
}
```

Use this function before JSON logging. Health reads only bounded queue counts and last heartbeat timestamps; failure responses use safe codes.

- [ ] **Step 4: Run tests and commit**

Run the Step 2 command.

Expected: PASS.

```bash
git add systems/platform/web/lib/web-scraping/telemetry.ts \
  systems/platform/web/lib/health/service.ts \
  systems/platform/web/lib/health/types.ts \
  systems/platform/web/app/api/health/route.ts \
  systems/platform/web/tests/unit/web-scrape-telemetry.test.ts \
  systems/platform/web/tests/unit/health-service.test.ts
git commit -m "feat(scraping): expose content-free health telemetry"
```

### Task 2: Build deterministic real-stack fixtures and E2E journeys

**Files:**
- Create: `systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts`
- Create: `systems/platform/web/tests/e2e/web-scraping.spec.ts`
- Create: `systems/platform/compose.firecrawl-e2e.yml`
- Modify: `systems/platform/web/playwright.config.ts`
- Modify: `systems/platform/web/lib/web-scraping/url-policy.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-test-fixture-policy.test.ts`

**Interfaces:**
- Consumes: explicit `RUN_FIRECRAWL_E2E=true`.
- Produces: deterministic news pagination, changing FAQ, redirects, documents, images, and fault controls.

- [ ] **Step 1: Lock the test-only URL exception**

Create `web-scrape-test-fixture-policy.test.ts`:

```typescript
it("permits only the exact fixture host in test and never in production", async () => {
  await expect(assertUrlAllowed("http://firecrawl-fixture:4100/berita", policy, {
    runtime: "test",
    fixtureOrigin: "http://firecrawl-fixture:4100",
    dnsLookup: privateDns,
  })).resolves.toBeDefined();
  for (const runtime of ["development", "production"] as const) {
    await expect(assertUrlAllowed("http://firecrawl-fixture:4100/berita", policy, {
      runtime,
      fixtureOrigin: "http://firecrawl-fixture:4100",
      dnsLookup: privateDns,
    })).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
  }
  await expect(assertUrlAllowed("http://other-private:4100/berita", policy, {
    runtime: "test",
    fixtureOrigin: "http://firecrawl-fixture:4100",
    dnsLookup: privateDns,
  })).rejects.toMatchObject({ code: "URL_PRIVATE_ADDRESS" });
});
```

Implement the exception before the normal safe-port/address checks and require
all three predicates: `runtime === "test"`, exact `new URL(rawUrl).origin ===
fixtureOrigin`, and exact hostname equality. The exception skips only the
private-address and port-4100 checks; protocol, credentials, domain, and path
policy still run.

- [ ] **Step 2: Implement the deterministic fixture server**

Create a Node HTTP server on port 4100 with:

```text
GET /berita?page=1       article links 1 and 2 plus page=2
GET /berita?page=2       article link 3
GET /berita/:id          stable article HTML, publication date, PDF/image/Office links
GET /layanan/faq         versioned FAQ controlled by POST /__control/faq
POST /__control/article  adds article 4
POST /__control/faq      switches stable/changed body
GET /redirect/private    redirects to http://169.254.169.254/latest/meta-data/
GET /redirect/external   redirects outside the configured domain
GET /files/*             committed multimodal fixtures with correct MIME/magic
GET /fault/429            deterministic transient response
GET /fault/500            deterministic transient response
```

Control endpoints accept a process-local random token from `FIRECRAWL_FIXTURE_CONTROL_TOKEN`, bind only inside the E2E network, and never ship in production Compose.

- [ ] **Step 3: Add the E2E Compose overlay**

`compose.firecrawl-e2e.yml` adds `firecrawl-fixture`, joins it only to
`firecrawl-egress` and the test worker network, sets `NODE_ENV=test` and the
exact `FIRECRAWL_TEST_FIXTURE_ORIGIN` on both the scraping worker and egress
proxy, and publishes no fixture port. The egress proxy's test resolver maps only
that hostname to the fixture container; every other private address still
fails. Playwright controls fixture state through an `exec` helper or a
test-only loopback proxy.

- [ ] **Step 4: Write the complete Playwright journey**

`web-scraping.spec.ts` must:

1. create Scrape, Batch scrape, Map, and Crawl configurations;
2. confirm unbounded Crawl is rejected;
3. run Map, select discoveries, and create its child batch run;
4. crawl paginated news, add article 4, run schedule synchronization, and see only article 4 as new;
5. Rescrape unchanged FAQ and see no candidate revision;
6. switch FAQ, Rescrape, and see Changed while the old source remains serving;
7. preview HTML, PDF, image, DOCX, XLSX, and PPTX evidence;
8. prove Gov-Agent has no candidate reference before Keep;
9. execute Keep, Discard, Reprocess, and Retry with per-item outcomes;
10. prove kept content is serving after Keep and failed promotion retains the old revision;
11. cancel an active crawl and observe terminal cancellation;
12. reload during a bulk operation and retain progress.

- [ ] **Step 5: Run E2E**

Run:

```bash
docker compose -f systems/platform/compose.yml \
  -f systems/platform/compose.firecrawl-e2e.yml \
  --env-file systems/platform/.env up -d --build
RUN_FIRECRAWL_E2E=true RUN_PLATFORM_E2E=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/web-scraping.spec.ts
```

Expected: desktop and mobile projects pass; absent explicit flags is `NOT RUN`.

- [ ] **Step 6: Commit E2E fixtures**

```bash
git add systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts \
  systems/platform/web/tests/e2e/web-scraping.spec.ts \
  systems/platform/compose.firecrawl-e2e.yml \
  systems/platform/web/playwright.config.ts \
  systems/platform/web/lib/web-scraping/url-policy.ts \
  systems/platform/web/tests/unit/web-scrape-test-fixture-policy.test.ts
git commit -m "test(scraping): add deterministic real-stack journeys"
```

### Task 3: Add security, load, and recovery suites

**Files:**
- Create: `systems/platform/web/tests/security/web-scraping-security.test.ts`
- Create: `systems/platform/web/tests/load/web-scraping-load.js`
- Create: `systems/platform/web/tests/integration/web-scrape-recovery.test.ts`
- Create: `systems/ai-plane/tests/security/test_office_active_content.py`
- Create: `systems/ai-plane/tests/security/test_candidate_isolation.py`

**Interfaces:**
- Consumes: real test stack and credentialed development Supabase.
- Produces: machine-readable security/recovery/load evidence.

- [ ] **Step 1: Add security matrix**

The platform security suite uses table-driven cases for:

- loopback/private/link-local/multicast/reserved/cloud metadata IPv4/IPv6;
- DNS rebinding and every redirect hop;
- external-domain/path/port escape;
- malformed MIME/magic;
- oversized body, decompression/archive/parser bomb;
- prompt injection stored as data and absent from system instructions/logs;
- cross-institution/config/run/item/revision/agent IDs;
- guessed candidate workspace/object keys;
- candidate absence from serving query;
- logs/telemetry free of secrets/content.

The AI-plane suite must test Office macros, external relationships/templates, encrypted ZIPs, image pixel bombs, and converter timeout.

- [ ] **Step 2: Add recovery matrix**

`web-scrape-recovery.test.ts` kills/restarts the scraping worker and Firecrawl workers at each durable boundary:

- before Firecrawl submit;
- after job ID persistence;
- mid-pagination;
- after storage upload;
- after candidate upload;
- after processed status;
- during reference probe;
- after activation before candidate cleanup.

Assert no duplicate upstream jobs where an ID was persisted, no duplicate candidate/serving document keys, correct lease reclaim, old serving continuity, and eventual terminal state.

- [ ] **Step 3: Add k6 load profile**

Create `web-scraping-load.js` with scenarios for:

- maximum configured crawl size;
- 20 simultaneous due schedules across institutions;
- 5,000-item bulk snapshot;
- candidate retention batch;
- AI-plane backpressure while Gov-Agent queries continue.

Thresholds:

```javascript
export const options = {
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{kind:gov_query}": ["p(95)<20000"],
    "http_req_duration{kind:admin_read}": ["p(95)<2000"],
  },
};
```

Assert ingestion queues rather than exceeding configured concurrency and query admission retains priority.

- [ ] **Step 4: Run security/recovery/load gates**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/security/web-scraping-security.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-recovery.test.ts
cd systems/ai-plane && python -m pytest \
  tests/security/test_office_active_content.py \
  tests/security/test_candidate_isolation.py -q
k6 run systems/platform/web/tests/load/web-scraping-load.js
```

Expected: PASS for provisioned gates; otherwise each is `NOT RUN`.

- [ ] **Step 5: Commit quality suites**

```bash
git add systems/platform/web/tests/security/web-scraping-security.test.ts \
  systems/platform/web/tests/load/web-scraping-load.js \
  systems/platform/web/tests/integration/web-scrape-recovery.test.ts \
  systems/ai-plane/tests/security/test_office_active_content.py \
  systems/ai-plane/tests/security/test_candidate_isolation.py
git commit -m "test(scraping): cover security load and recovery"
```

### Task 4: Write operations, rollout, rollback, and evidence documentation

**Files:**
- Create: `docs/operations/firecrawl-admin-scraping.md`
- Modify: `docs/operations/monorepo-compose.md`
- Modify: `docs/operations/lightrag-ai-plane.md`
- Modify: `systems/platform/README.md`
- Create: `docs/quality/firecrawl-admin-scraping-acceptance.md`
- Modify: `scripts/verify-compose-paths.mjs`
- Modify: `scripts/verify-dockerfiles.mjs`

**Interfaces:**
- Consumes: all implementation/test commands from Plans 00–06.
- Produces: operator runbook and 20-criterion evidence matrix.

- [ ] **Step 1: Write the runbook**

Document exact:

- environment variables and secret generation;
- pinned Firecrawl build/upgrade process and upstream lock update;
- AGPL-3.0 review checklist for deployment, network use, distribution, and local modifications;
- CPU/RAM/process/storage starting sizes and concurrency knobs;
- internal network/port verification;
- scheduler enable/pause/disable;
- queue/lease/retry/cancel/reconciliation behavior;
- candidate retention and manual cleanup;
- Firecrawl/Postgres/Redis/RabbitMQ/Playwright/converter/MinerU/LightRAG monitoring;
- safe failure-code/operator-action table;
- backup implications for Firecrawl queue state, Supabase control state, object storage, and AI-plane data;
- upgrade order and rollback.

Rollback sequence:

```text
1. Disable configuration mutations in the web service.
2. Stop new schedule claims.
3. Request cancellation for long Firecrawl runs.
4. Let in-flight Storage/LightRAG/activation transactions settle.
5. Stop platform-scraping-worker and Firecrawl candidate services.
6. Leave platform-knowledge-worker, LightRAG serving adapter, and Gov-Agent query path running.
7. Verify every active knowledge source still has a serving mapping.
```

- [ ] **Step 2: Create the acceptance matrix**

Create one row for each design criterion 1–20 with:

- implementation file/RPC;
- unit/contract/integration/E2E/security/load test;
- exact command;
- latest result (`PASS`, `FAIL`, or `NOT RUN`);
- evidence timestamp;
- operator notes.

- [ ] **Step 3: Extend repository verification**

Verify the upstream lock commit is a 40-character SHA, Firecrawl build contexts contain it, no Firecrawl service has `ports`, converter has `network_mode: none`, and the scraping worker is the only service with `FIRECRAWL_BASE_URL`.

- [ ] **Step 4: Run two consecutive release gates**

Run twice:

```bash
npm run verify
npm run test:integration --workspace @gemastik/platform-web
RUN_FIRECRAWL_E2E=true npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/web-scraping.spec.ts
cd systems/ai-plane && AI_PLANE_INTEGRATION=1 python -m pytest \
  tests/acceptance tests/security
```

Expected: two consecutive green runs; every unavailable external gate remains `NOT RUN` in the matrix and blocks production enablement.

- [ ] **Step 5: Commit documentation and evidence**

```bash
git add docs/operations/firecrawl-admin-scraping.md \
  docs/operations/monorepo-compose.md \
  docs/operations/lightrag-ai-plane.md \
  systems/platform/README.md \
  docs/quality/firecrawl-admin-scraping-acceptance.md \
  scripts/verify-compose-paths.mjs scripts/verify-dockerfiles.mjs
git commit -m "docs(scraping): add operations and acceptance evidence"
```
