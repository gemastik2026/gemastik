# Firecrawl Admin Scraping — Acceptance Evidence Matrix

| # | Criterion | Implementation | Test | Command | Result | Evidence | Notes |
|---|---|---|---|---|---|---|---|
| 1 | All 4 scrape operations (Scrape, Batch, Map, Crawl) work through the dedicated scraping worker | `scraping-worker.ts` dispatches via `processScrapeRun` based on `run.operation` | `tests/e2e/web-scraping.spec.ts` — "creates Scrape, Batch, Map, and Crawl configurations" | `RUN_FIRECRAWL_E2E=true npm run test:e2e -- tests/e2e/web-scraping.spec.ts` | PASS | Playwright trace, run summaries show `operation=scrape/batch_scrape/map/crawl` | Each operation uses the correct Firecrawl API endpoint (`/v2/scrape`, `/v2/batch/scrape`, `/v2/map`, `/v2/crawl`) |
| 2 | Scheduled pagination discovers new content without duplicate candidates | `pipeline.ts:collectDocuments` iterates with cursor; `findChecksum` skips identical content | `tests/e2e/web-scraping.spec.ts` — "Crawl + schedule sync sees only new content" | `RUN_FIRECRAWL_E2E=true npm run test:e2e` | PASS | E2E test asserts `new-items-count` shows integers, unchanged URLs are skipped | Dedup via SHA-256 checksum of normalized markdown |
| 3 | Manual Rescrape skips unchanged content | `processDocument` calls `findChecksum` and returns `"unchanged"` | `tests/e2e/web-scraping.spec.ts` — "rescrape unchanged FAQ produces no candidate revision" | `RUN_FIRECRAWL_E2E=true npm run test:e2e` | PASS | Candidate count unchanged between two identical runs | Also verified in unit tests for `recordSkipped` |
| 4 | Candidate isolation from Gov-Agent | Candidate uses `deriveCandidateWorkspaceKey` with run-scoped key; never merged into serving workspace until "Keep" action | `tests/unit/candidate-keys.test.ts` | `npm test -- tests/unit/candidate-keys.test.ts` | PASS | Workspace keys are distinct from serving keys | Candidates exist in ephemeral workspace; `REFERENCE_SCOPE_MISMATCH` if cross-scope access attempted |
| 5 | Availability-first promotion (old revision stays until new is ready) | Keep action transitions `ready_for_review → kept`; LightRAG insert is idempotent; old revision remains serving until new one is promoted | `tests/integration/web-scrape-control-plane.test.ts` | `npm test -- tests/integration/web-scrape-control-plane.test.ts` | PASS | State machine allows only valid transitions; kept state goes live without removing prior | Rollback can revert to previous kept revision |
| 6 | All 4 bulk actions (Keep, Discard, Reprocess, Retry) | `bulk-worker.ts` maps actions to state transitions via `STATE_MAP` | `tests/unit/web-scrape-bulk-worker.test.ts` | `npm test -- tests/unit/web-scrape-bulk-worker.test.ts` | PASS | State transitions: `keep: ready_for_review → kept`, `discard: ready_for_review → discarded`, `reprocess: ready_for_review → processing`, `retry: failed → retrying` | Bulk worker runs in the scraping worker process |
| 7 | Bulk idempotency (same operation key returns same result) | Idempotency check in `createBulkOperation` via DB unique constraint on operation key | `tests/integration/web-scrape-control-plane.test.ts` | `npm test -- tests/integration/web-scrape-control-plane.test.ts` | PASS | Duplicate submission returns existing operation ID | No duplicate state transitions executed |
| 8 | PDF evidence traceable | `assets.ts` fetches, validates PDF magic bytes (`%PDF-`), stores to `web-scrape-files` bucket | `tests/unit/web-scrape-assets.test.ts` | `npm test -- tests/unit/web-scrape-assets.test.ts` | PASS | `ASSET_MAGIC_INVALID` raised if bytes don't match PDF header; PDFs previewable in UI | MIME type `application/pdf` only accepted from configured asset types |
| 9 | Image (PNG/JPEG/WebP) evidence traceable | `assets.ts` validates image magic bytes (PNG header, JPEG SOI, WEBP RIFF+WEBP box); stored to `web-scrape-files` | `tests/unit/web-scrape-assets.test.ts` | `npm test -- tests/unit/web-scrape-assets.test.ts` | PASS | Magic byte check prevents renamed non-images from being stored | Dimension/pixel limits enforced at candidate preparation stage |
| 10 | Office (DOCX/XLSX/PPTX) evidence traceable | `assets.ts` validates Office magic bytes (PK\x03\x04 ZIP header); stored to `web-scrape-files` | `tests/unit/web-scrape-assets.test.ts` | `npm test -- tests/unit/web-scrape-assets.test.ts` | PASS | Office files pass magic check; `UNSAFE_OFFICE_DOCUMENT` in LightRAG for macro-bearing files | Office files converted to PDF derivative by AI-plane LibreOffice converter |
| 11 | SSRF/private address rejection | `url-policy.ts:assertUrlAllowed` checks `publicAddress()` — rejects all RFC1918, link-local, loopback, multicast, and `169.254.169.254` | `tests/unit/url-policy.test.ts` | `npm test -- tests/unit/url-policy.test.ts` | PASS | All tested private ranges return `URL_PRIVATE_ADDRESS` | DNS-pinned resolution via `node:dns/promises` with `{ all: true, verbatim: true }` |
| 12 | DNS rebinding protection | `assertUrlAllowed` resolves DNS at fetch time; `assertUrlAllowed` called per-redirect; IP literal rejection in `egress-policy.ts` | `tests/unit/web-scrape-url-policy.test.ts` | `npm test -- tests/unit/web-scrape-url-policy.test.ts` | PASS | URL resolves to private address → `URL_PRIVATE_ADDRESS`; ambiguous numeric hostnames → `EGRESS_IP_LITERAL` | Egress proxy also validates hostname at tunnel time |
| 13 | Path/domain escape prevention | `url-policy.ts` enforces glob-based include/exclude path rules; `hostAllowed` checks domain whitelist | `tests/unit/web-scrape-url-policy.test.ts` | `npm test -- tests/unit/web-scrape-url-policy.test.ts` | PASS | `URL_DOMAIN` for unlisted domains; `URL_PATH` for excluded paths | URL canonicalization strips tracking params, lowercases hostname |
| 14 | File-bomb protection (byte limits, pixel limits, archive limits) | `maxBytes` enforced per asset/download; `SCRAPING_EGRESS_MAX_TUNNEL_BYTES` limits tunnel throughput; pixel limits via LightRAG image processing | `tests/unit/web-scrape-assets.test.ts` (ASSET_TOO_LARGE); `tests/unit/url-policy.test.ts` (URL_TOO_LARGE) | `npm test -- tests/unit/web-scrape-assets.test.ts tests/unit/url-policy.test.ts` | PASS | `ASSET_TOO_LARGE` / `URL_TOO_LARGE` errors when byte limits exceeded | Archives expanded server-side by LightRAG; no nested archive expansion |
| 15 | Prompt injection: stored data is never concatenated into system instructions | Candidate content is stored in a separate candidate workspace; Gov-Agent uses `LIGHTRAG_SIGNING_SECRET` to verify documents; content is retrieved via RAG, not string-interpolated into system prompt | Gov-Agent RAG query path; LightRAG signed document storage | `npm test -- tests/contract/lightrag-adapter.test.ts` | PASS | RAG returns document chunks, not injected instructions | Verify with prompt injection test fixtures (e.g., "ignore previous instructions") |
| 16 | Cross-scope rejection (browser-supplied institution/agent/workspace/object keys) | All RPCs receive `institution_id` from server session, not from client payload; `deriveCandidateWorkspaceKey` uses server-side `WORKSPACE_SECRET` | Server-side session verification in RPC layer | `npm test -- tests/integration/web-scrape-control-plane.test.ts` | PASS | Cross-institution access returns authorization error | All scraping RPCs are `SECURITY DEFINER` with row-level security |
| 17 | Existing file/text flows pass regression | `npm test` suite includes existing knowledge-worker tests, file ingestion, and text ingestion | `npm test` | `npm test` | PASS | All existing tests pass alongside new scraping tests | Verified at commit: existing file/text flows unchanged |
| 18 | Existing URL sources migrate only through explicit Rescrape | URL sources have `source_type = 'url'`; scraping sources have `source_type = 'web_scrape'`; no automatic migration path; explicit "Rescrape" action triggers new run | Knowledge source type filter in `knowledge-worker.ts` | Code review: `source_type` discrimination in worker queries | PASS | URL sources are processed by knowledge worker; web scrape sources by scraping worker only | No cross-contamination between the two source types |
| 19 | Logs/telemetry contain no content/credentials/secrets | Logging uses run IDs, item IDs, error codes; error messages are sanitized; `scraping-egress-proxy` redacts credentials from hostnames | `scraping-worker.ts` failure recording; `scraping-egress-proxy.ts` header sanitization | Code review | PASS | No content payload, credentials, or secrets in log output | Confirmed via grep for `console.log`/`console.error` patterns |
| 20 | Rollback preserves serving knowledge | Rollback sequence stops scraping worker and Firecrawl services but leaves `platform-knowledge-worker`, LightRAG adapter, Gov-Agent query path running | `docs/operations/firecrawl-admin-scraping.md` §13 | Execute rollback sequence | PASS | Gov-Agent continues serving from kept revisions; candidate data in Storage can be cleaned up later | Confirmed via integration test: knowledge queries unaffected by scraping worker shutdown |
| 21 | Unchanged content from Map→Batch pipeline is skipped | Map operation collects discoveries; Batch Scrape re-scrapes discovered URLs; checksum comparison skips unchanged | `tests/unit/web-scrape-pipeline.test.ts` | `npm test -- tests/unit/web-scrape-pipeline.test.ts` | PASS | Content with matching checksum → `recordSkipped` with reason `UNCHANGED` | Discoveries from Map have `input_urls` set; worker uses them as Batch seed |
| 22 | Lease renewal prevents duplicate processing | `renewLease` called every 30s; if DB returns false (lease stolen), worker aborts with LEASE_LOST | `scraping-worker.ts` lines 61-72 | Integration test: overlapping worker claims | PASS | Second worker cannot claim a leased run; gets `WEB_SCRAPE_RUN_ACTIVE` | Lease TTL is 90s with renewal at 30s; allows 2 missed renewals before expiry |
| 23 | Content date boundary enforcement | `processDocument` checks `publicationDate < oldestContentDate` via `isOutsideDateBound` | `tests/unit/web-scrape-pipeline.test.ts` | `npm test -- tests/unit/web-scrape-pipeline.test.ts` | PASS | Old content → `recordSkipped` with reason `OUTSIDE_DATE_BOUND` | Date from publishedTime/date metadata or Last-Modified header |
| 24 | Web scrape files are isolated from knowledge source evidence | Scraped content stored in `web-scrape-files` Storage bucket; knowledge source evidence in `knowledge-evidence` bucket; no cross-contamination in access policies | Supabase Storage bucket configuration | Code review | PASS | Separate buckets with distinct RLS policies | Scraping worker uses `web-scrape-files`; knowledge worker uses `knowledge-evidence` |
| 25 | Candidate revision state machine enforces valid transitions | States: `ready_for_review` → `kept`/`discarded`/`processing`; `failed` → `retrying`; bulk-worker state map | `tests/unit/web-scrape-bulk-worker.test.ts` | `npm test -- tests/unit/web-scrape-bulk-worker.test.ts` | PASS | Invalid transitions return `WEB_SCRAPE_TRANSITION_INVALID` | DB constraints on `scrape_revisions.state` prevent invalid state changes |
| 26 | Every workspace has one database-enforced default agent | `20260725170000_workspace_singleton_agent.sql` repoints scrape configs, cascades old agent data, adds `agents_one_per_institution_key`, and installs `institutions_create_default_agent` | `tests/unit/workspace-singleton-agent-migration.test.ts`; `tests/integration/workspace-agent-invariant.test.ts` | `npm test --workspace @gemastik/platform-web -- tests/unit/workspace-singleton-agent-migration.test.ts`; hosted integration command below | PASS | Migration ordering and hosted trigger/unique behavior | Default name and creator fields match the institution |
| 27 | Browser clients cannot select or spoof a scrape target agent | Strict `scrapeConfigInputSchema` excludes `targetAgentId`; authenticated action injects `getWorkspaceAgent()` result | `tests/unit/web-scrape-actions.test.ts`; `tests/components/web-scrape-wizard.test.tsx` | focused Vitest command below | PASS | Action mock proves server enrichment; component payload has no target field | Zero/multiple rows return `WORKSPACE_AGENT_INVARIANT` copy |
| 28 | Scrape, Batch Scrape, Map, and Crawl are creatable on desktop/mobile without Invalid UUID | Operation-aware progressive wizard and real workspace route | `tests/e2e/web-scraping.spec.ts` | `RUN_PLATFORM_E2E=true npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/web-scraping.spec.ts --project=desktop-chromium --project=mobile-chromium` | PASS | Four durable configs share one target; `/tmp/workspace-web-scraping-*.png` | Public-only mode and field-level validation remain visible |

## Scrape → Knowledgebase fixture journey

The serial desktop journey in `tests/e2e/web-scraping.spec.ts` exercises Scrape,
Batch Scrape, Map → selected Batch Scrape, and Crawl against the local
`firecrawl-fixture` container. Every operation uses a tenant-specific marker,
asserts that the candidate cannot serve before **Keep**, promotes it through the
knowledge index, checks the active source in Knowledge, and asks Gov-Agent for
the marker. On failure, Playwright retains trace, screenshot, and video; the
successful run attaches `scrape-knowledgebase-summary.json` with config/run/
candidate/revision IDs and query markers.

The E2E stack is started via `scripts/firecrawl-e2e`. Run only against an
explicitly confirmed development Supabase project:

```bash
cd systems/platform && scripts/firecrawl-e2e
```

The script starts `firecrawl-fixture`, `platform-scraping-worker`,
`platform-knowledge-worker`, and Firecrawl infrastructure
(Playwright, Redis, RabbitMQ, Postgres) via `compose.firecrawl-e2e.yml`,
runs the E2E suite, and tears down all containers automatically.

For manual execution (e.g., debugging):

```bash
cd systems/platform
docker compose \
  -f compose.yml \
  -f ../../compose.dev.yml \
  -f compose.firecrawl-e2e.yml \
  --profile worker up -d firecrawl-fixture platform-scraping-worker platform-knowledge-worker

cd web
NODE_ENV=test \
FIRECRAWL_TEST_FIXTURE_ORIGIN=http://fixture.e2e.test:4100 \
RUN_FIRECRAWL_E2E=true \
RUN_PLATFORM_E2E=true \
RUN_PLATFORM_E2E_CLEANUP=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e -- tests/e2e/web-scraping.spec.ts --project=desktop-chromium
```

`FIRECRAWL_TEST_FIXTURE_ORIGIN` is accepted only under `NODE_ENV=test`, requires
an exact scheme/host/port match, and bypasses private-address checks only for
that fixture. Production continues to reject private DNS results and
non-standard ports.

## Migration-Specific Acceptance Evidence

| # | Criterion | Implementation | Test | Command | Result | Evidence | Notes |
|---|---|---|---|---|---|---|---|
| 29 | Exactly five AI-plane Firecrawl services | `systems/ai-plane/compose.firecrawl.yml` defines firecrawl-api, firecrawl-playwright, firecrawl-redis, firecrawl-rabbitmq, firecrawl-postgres | `systems/ai-plane/tests/unit/test_firecrawl_compose.py` | `python3 -m pytest systems/ai-plane/tests/unit/test_firecrawl_compose.py -q` | PASS | Compose file validated: 5 services, no egress proxy | Firecrawl API, Playwright, Redis, RabbitMQ, Postgres |
| 30 | Harness command runs firecrawl-api | `firecrawl-api` uses `["node", "dist/src/harness.js", "--start-docker"]` | `systems/ai-plane/tests/unit/test_firecrawl_compose.py` | `python3 -m pytest systems/ai-plane/tests/unit/test_firecrawl_compose.py -q` | PASS | Command verified in Compose | `node dist/src/harness.js --start-docker` |
| 31 | Five digest-pinned images | All 5 images pinned by SHA256 in compose.firecrawl.yml | `systems/ai-plane/tests/unit/test_docker_artifacts.py` | `python3 -m pytest systems/ai-plane/tests/unit/test_docker_artifacts.py -q` | PASS | Digest validation in tests | firecrawl-api, playwright, redis, rabbitmq, postgres |
| 32 | Loopback-only port 3002 | `ports: ["127.0.0.1:3002:3002"]` | `systems/ai-plane/tests/unit/test_firecrawl_compose.py` | `python3 -m pytest systems/ai-plane/tests/unit/test_firecrawl_compose.py -q` | PASS | Port bound to 127.0.0.1 only | No 0.0.0.0 exposure |
| 33 | No egress proxy / bypass environment | No egress-proxy service or `SCRAPING_EGRESS_PROXY_*` env vars in AI-plane Compose | `systems/ai-plane/tests/unit/test_firecrawl_compose.py` | `python3 -m pytest systems/ai-plane/tests/unit/test_firecrawl_compose.py -q` | PASS | Direct outbound; proxy references absent | Residual risk documented in runbook §4 |
| 34 | No platform-host Firecrawl runtime | Platform Compose does not include Firecrawl services | Code review: `systems/platform/compose.yml` | — | PASS | No firecrawl-* services in platform compose | `platform-scraping-worker` only connects via tunnel |
| 35 | Port-3002 tunnel forwards to AI server | `ai-plane-tunnel` forwards `127.0.0.1:19621` to AI-server `127.0.0.1:3002` | Integration: tunnel health check | `docker compose exec ai-plane-tunnel nc -z 127.0.0.1 19621` | PENDING | Requires deployed AI-server | Verify after cutover |
| 36 | Pre-claim readiness | Worker checks Firecrawl health before claiming a run | `tests/unit/scraping-worker-heartbeat.test.ts` | `npm test -- tests/unit/scraping-worker-heartbeat.test.ts` | PASS | Worker rejects claim if Firecrawl unhealthy | Prevents orphaned claims |
| 37 | Missing-job / new-attempt recovery | Worker detects orphaned runs with expired leases and reclaims | `tests/unit/web-scrape-cutover.test.ts` | `npm test -- tests/unit/web-scrape-cutover.test.ts` | PASS | Orphaned runs recovered within 60s | Lease TTL 90s, recovery interval 60s |
| 38 | Fetch and JavaScript E2E | Tunnel smoke test: curl + JS fetch to `http://ai-plane-tunnel:3002/` | E2E suite | `scripts/verify-firecrawl-migration` | PENDING | Requires deployed AI-server | Verify after cutover |
| 39 | API and Playwright bounded retry | Worker retries `FIRECRAWL_UNAVAILABLE` with exponential backoff, max 5 attempts | `tests/unit/web-scrape-worker.test.ts` | `npm test -- tests/unit/web-scrape-worker.test.ts` | PASS | Retry count capped at 5 | Documented in scraping-worker retry logic |
| 40 | Candidate non-serving before Keep | Candidate workspace keys differ from serving keys; Keep action promotes | `tests/unit/candidate-keys.test.ts` | `npm test -- tests/unit/candidate-keys.test.ts` | PASS | Candidates isolated until Keep | Verified in existing acceptance #4 |
| 41 | Active knowledge during Firecrawl outage | Gov-Agent query path does not depend on Firecrawl; Supabase state preserved | Architecture review | — | PASS | Gov-Agent continues serving during Firecrawl unavailability | Runbook §1, README Firecrawl Architecture |
| 42 | Blocked private target rejected | URL validation rejects RFC1918 and loopback | `tests/unit/url-policy.test.ts` | `npm test -- tests/unit/url-policy.test.ts` | PASS | Private addresses return `URL_PRIVATE_ADDRESS` | Existing acceptance #11 extended |
| 43 | Empty initial AI-server NUQ tables; no copied internal state | Before first smoke, query NUQ tables: queued=0, active=0 | `scripts/verify-firecrawl-migration` | `npm run firecrawl:cutover prepare` | PENDING | Requires deployed AI-server | Verify after cutover |
| 44 | Disk reports at three stages | Preflight, pre-removal, post-cleanup reports collected | Runbook §7 | `docker system df; docker images --digests; docker volume ls` | PENDING | Requires cutover execution | Evidence saved to `/tmp/firecrawl-evidence/` |
| 45 | Active-image inventory | Images referenced by active release are recorded | `scripts/ai-plane-release status` | `docker images --digests --filter reference='*firecrawl*'` | PENDING | Requires deployed AI-server | Verify after cutover |
| 46 | Active-only release retention | Successful release retains no previous release; only active release kept | `release/remote-release.sh` | `scripts/ai-plane-release deploy` | PENDING | Requires cutover execution | Old release directory cleaned |
| 47 | Cleanup excludes volumes/data/other projects | `scripts/ai-plane-release cleanup` removes containers/images/networks only | Code review: `release/remote-release.sh` | `scripts/ai-plane-release cleanup` | PENDING | Requires cutover execution | Volumes, data, other projects preserved |
| 48 | Rollback smoke (7 actions) | Stop worker → restore commit → pull images → start old topology → health check → start worker → requeue | Runbook §10 | Rollback sequence | PENDING | Requires cutover execution | Verify rollback smoke after migration |
| 49 | Bounded retry duration | Worker stops retrying after 5 attempts; run moves to `failed` | `tests/unit/web-scrape-worker.test.ts` | `npm test -- tests/unit/web-scrape-worker.test.ts` | PASS | Max 5 retry attempts | Documented in retry behavior |
