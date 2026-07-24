# Firecrawl Admin Scraping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add controlled, self-hosted Firecrawl acquisition, scheduled synchronization, candidate review, bulk moderation, and multimodal LightRAG ingestion for institution administrators without allowing unapproved content to affect Gov-Agent.

**Architecture:** Supabase remains the authoritative control plane for configurations, schedules, runs, durable URL identities, candidate revisions, bulk operations, leases, and audit state. A dedicated scraping worker talks to an internal-only Firecrawl deployment and uploads new or changed content into one HMAC-derived LightRAG candidate workspace per immutable run; Keep reuses cached normalization artifacts but re-ingests into the existing institution-agent serving workspace before atomically activating the new knowledge revision.

**Tech Stack:** Node.js 22, TypeScript 6, Next.js 16 App Router, React 19, Supabase/PostgreSQL/Storage, Vitest 4, Playwright 1.61, self-hosted Firecrawl v2.11.0 commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`, Docker Compose, Python 3.13, FastAPI, LightRAG commit `950161873b5b6f133cc9c2913a0fd0e61120c207`, MinerU, Ollama VLM, LibreOffice headless, Pytest, and k6.

## Global Constraints

- The normative product design is `docs/superpowers/specs/2026-07-25-firecrawl-admin-scraping-design.md`.
- Firecrawl is self-hosted inside the platform deployment boundary; Firecrawl Cloud is not an MVP fallback.
- Firecrawl v2.11.0 is pinned to commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`; an upgrade requires adapter fixtures, SSRF tests, real-stack E2E, recovery tests, and a renewed AGPL-3.0 review.
- Firecrawl API, workers, Redis/queues, PostgreSQL queue state, RabbitMQ,
  Playwright, and the DNS-pinning egress proxy publish no host ports; only the
  scraping worker may call the Firecrawl API, and only the egress proxy has
  public network egress.
- Supabase is authoritative; Firecrawl and LightRAG states are dependency observations only.
- Every configuration belongs to exactly one institution and one target agent.
- Only active `institution_admin` members of the owning institution may create, edit, run, cancel, review, or bulk-mutate scraping state.
- Service-role worker paths revalidate institution, agent, run, item, revision, and object-key scope in application code.
- MVP authentication mode is exactly `public`; browser input contains no credentials, raw Firecrawl options, workspace keys, serving keys, object keys, or hidden agent scope.
- Scrape operations are `scrape`, `batch_scrape`, `map`, and `crawl`; Map creates discoveries and does not invoke LightRAG.
- Initial collection synchronization requires at least one explicit maximum page count, item count, crawl depth, or oldest content date.
- Only HTTP and HTTPS are allowed; credentials in URLs, non-safe ports, private/loopback/link-local/multicast/reserved/cloud-metadata addresses, disallowed redirects, DNS rebinding, domain escape, and path escape fail closed.
- Firecrawl respects robots, sends the server-owned platform crawler user
  agent, and applies fixed per-host rate/concurrency limits; admins cannot
  request a robots or anti-bot bypass.
- Canonicalization removes fragments and known tracking parameters, keeps meaningful parameters such as `page=2`, orders retained parameters deterministically, and accepts a page canonical only when it remains allowed.
- Raw checksums protect artifact integrity; normalized main-content checksums decide semantic change.
- Unchanged content updates last-seen/run metadata, records `skipped`, creates no candidate revision, and invokes no MinerU, VLM, embedding, reranking, or graph work.
- Exactly one run may be active per configuration; schedules use the institution timezone, obey a server-owned minimum interval, coalesce missed executions, and use atomic leases.
- Candidate workspace identity is exactly `HMAC(workspace_secret, "candidate:" + institution_id + ":" + run_id)`.
- A candidate workspace belongs to one institution and one immutable run and is never queryable through Gov-Agent.
- Serving workspace identity remains exactly `HMAC(workspace_secret, institution_id + ":" + agent_id)`.
- Candidate states follow `discovered -> fetching -> processing -> ready_for_review -> kept | discarded`, with `processing -> failed -> retrying` and retention expiry to `expired`.
- Keep is availability-first: the previous serving revision stays active until the new serving document is processed, probed, and atomically activated.
- Discard and candidate expiry never delete a previously kept serving revision.
- Reprocess uses the current pipeline profile and returns to review; Retry resumes from the earliest safe incomplete boundary without replaying completed mutations.
- Bulk Keep, Discard, Reprocess, and Retry resolve an immutable revision-ID snapshot, require an idempotency key, report per-item outcomes, and support `completed_with_errors`.
- Original HTML/binaries and normalized/converted derivatives use institution-prefixed keys in the private `knowledge-files` bucket; signed URLs are short-lived and server-authorized.
- Supported media are HTML/Markdown, PDF, PNG, JPEG, WebP, DOCX, XLSX, and PPTX within mandatory byte/page/image/pixel/archive/parser-time limits.
- Office conversion runs as a non-root, read-only, resource-limited service with `network_mode: none`; macros, scripts, remote templates, active content, and external retrieval are disabled.
- Scraped content and metadata are untrusted data and are never concatenated into system instructions.
- Logs and telemetry contain no page/document content, credentials, signed URLs, object keys, raw workspace keys, prompts, or secret metadata.
- Interactive Gov-Agent admission keeps priority over ingestion; candidate and serving ingestion share the existing bounded AI-plane admission control.
- Existing file/text workflows remain unchanged; existing URL sources migrate only when an administrator explicitly invokes Rescrape.
- Rollback disables schedule claims and configuration mutations, lets in-flight atomic work settle, and never removes already serving knowledge.
- Credentialed or live-stack suites that are skipped are recorded as `NOT RUN`, never as passing.

---

## File Structure

- `systems/platform/web/supabase/migrations/2026072510*_web_scrape_*.sql` owns authoritative scraping schema, actor mutations, leases, lifecycle transitions, and promotion transactions.
- `systems/platform/web/lib/firecrawl/` owns only the pinned upstream HTTP contract and error normalization.
- `systems/platform/web/lib/web-scraping/` owns URL identity, normalization,
  egress address policy, typed repositories, acquisition orchestration,
  candidate ingestion, moderation, retention, and safe telemetry.
- `systems/platform/web/worker/scraping-worker.ts` is the only long-running
  platform process allowed to call Firecrawl;
  `worker/scraping-egress-proxy.ts` is the only Firecrawl component allowed to
  open public sockets and pins validated DNS answers.
- `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/` and `components/web-scraping/` own the three-tab administration experience.
- `systems/ai-plane/app/documents.py` owns media validation/routing; `systems/ai-plane/app/office.py` and `systems/ai-plane/converter/` own filesystem conversion IPC and the networkless LibreOffice service.
- `systems/platform/web/tests/fixtures/firecrawl/` locks upstream API responses; `systems/ai-plane/tests/fixtures/firecrawl-multimodal/` locks golden media.
- `docs/operations/firecrawl-admin-scraping.md` and `docs/quality/firecrawl-admin-scraping-acceptance.md` own rollout/rollback and release evidence.

---

## Plan Set

| Order | Plan | Independently testable result | Depends on |
| --- | --- | --- | --- |
| 00 | [`2026-07-25-firecrawl-admin-scraping-00-control-plane.md`](./2026-07-25-firecrawl-admin-scraping-00-control-plane.md) | Closed-by-default schema, lifecycle RPCs, schedules, immutable bulk snapshots, typed repositories | Existing platform migrations |
| 01 | [`2026-07-25-firecrawl-admin-scraping-01-acquisition.md`](./2026-07-25-firecrawl-admin-scraping-01-acquisition.md) | Canonical URL policy, normalized checksums, strict Firecrawl v2 adapter, DNS-pinned egress, internal pinned deployment | Plan 00 contracts |
| 02 | [`2026-07-25-firecrawl-admin-scraping-02-candidate-worker.md`](./2026-07-25-firecrawl-admin-scraping-02-candidate-worker.md) | Dedicated scheduler/worker executes all operation kinds, skips unchanged content, recovers leases, and isolates candidates | Plans 00–01 |
| 03 | [`2026-07-25-firecrawl-admin-scraping-03-multimodal-ai-plane.md`](./2026-07-25-firecrawl-admin-scraping-03-multimodal-ai-plane.md) | Images and isolated Office conversion reach MinerU/VLM with traceable evidence and bounded failures | Plan 00 media contract; parallel with 01–02 |
| 04 | [`2026-07-25-firecrawl-admin-scraping-04-review-promotion.md`](./2026-07-25-firecrawl-admin-scraping-04-review-promotion.md) | Keep/Discard/Reprocess/Retry, bulk replay, retention, serving promotion, explicit URL Rescrape | Plans 00, 02, 03 |
| 05 | [`2026-07-25-firecrawl-admin-scraping-05-admin-ui.md`](./2026-07-25-firecrawl-admin-scraping-05-admin-ui.md) | Configurations/Runs/Results UI, wizard, previews, diff, selection, persistent bulk progress | Plans 00 and 04 public services |
| 06 | [`2026-07-25-firecrawl-admin-scraping-06-operations-acceptance.md`](./2026-07-25-firecrawl-admin-scraping-06-operations-acceptance.md) | Real-stack E2E, isolation/security/load/recovery evidence, operations and rollback runbook | Plans 00–05 |

## Dependency Graph

```mermaid
flowchart LR
  P00[00 Control plane] --> P01[01 Acquisition]
  P00 --> P03[03 Multimodal AI plane]
  P01 --> P02[02 Candidate worker]
  P03 --> P04[04 Review and promotion]
  P02 --> P04
  P00 --> P05[05 Admin UI with typed fixtures]
  P04 --> P05
  P05 --> P06[06 Operations and acceptance]
  P02 --> P06
  P03 --> P06
  P04 --> P06
```

The critical path is `00 -> 01 -> 02 -> 04 -> 05 -> 06`. Plan 03 can run after the media contract in Plan 00 and must join before Office/image candidates or promotion are enabled.

## Shared Interfaces

The following names are contract-locked in Plan 00 and consumed unchanged later:

```typescript
type ScrapeOperation = "scrape" | "batch_scrape" | "map" | "crawl";
type ScrapeRunTrigger = "manual" | "schedule" | "map_selection" | "rescrape";
type CandidateState =
  | "discovered" | "fetching" | "processing" | "ready_for_review"
  | "kept" | "discarded" | "failed" | "retrying" | "expired";
type BulkAction = "keep" | "discard" | "reprocess" | "retry";

type CandidateArtifact = {
  originalStorageKey: string;
  normalizedStorageKey: string | null;
  derivativeStorageKey: string | null;
  mediaType: string;
  rawChecksum: string;
  normalizedChecksum: string;
  byteSize: number;
};

function deriveCandidateWorkspaceKey(input: {
  secret: string;
  institutionId: string;
  runId: string;
}): string;
```

The candidate worker owns acquisition and candidate documents. It does not activate serving revisions. The moderation worker path consumes immutable bulk items and uses the existing `indexRevisionForScopes()`/`activate_lightrag_revision` serving lifecycle only after candidate authorization.

## Execution Waves

### Wave 0 — Baseline and contract lock

- [ ] Run `npm test --workspace @gemastik/platform-web`, `npm run typecheck --workspace @gemastik/platform-web`, and `python -m pytest` from `systems/ai-plane`.
- [ ] Record any environment-gated suites as `NOT RUN`.
- [ ] Execute Plan 00 and regenerate `systems/platform/web/lib/supabase/database.types.ts` once.

### Wave 1 — Parallel foundations

- [ ] Execute Plan 01 on platform acquisition files and Platform Compose.
- [ ] Execute Plan 03 on `contracts/lightrag-adapter-v1.openapi.yaml` and `systems/ai-plane/**`.
- [ ] Do not edit shared contract/generated type files concurrently.

### Wave 2 — Candidate vertical slice

- [ ] Execute Plan 02 for one manual `scrape` from configuration through `ready_for_review`.
- [ ] Add `batch_scrape`, `map` child runs, `crawl`, scheduler, cancellation, reconciliation, and retention only after the single-page slice is green.
- [ ] Prove unchanged Rescrape produces a skipped run item and no LightRAG upload.

### Wave 3 — Moderation and serving

- [ ] Execute Plan 04.
- [ ] Prove candidate query isolation before implementing Keep.
- [ ] Prove failed Keep preserves the old serving revision before adding bulk Keep.

### Wave 4 — Admin UI

- [ ] Execute Plan 05 against typed fixtures first.
- [ ] Join server actions to the production repositories after focused component tests pass.
- [ ] Run desktop/mobile keyboard and axe checks before E2E.

### Wave 5 — Release evidence

- [ ] Execute Plan 06 with deterministic local websites and the real pinned Firecrawl stack.
- [ ] Run all credentialed isolation, real AI-plane, load, restart, and rollback gates.
- [ ] Complete the AGPL-3.0 deployment/distribution/network-use/local-modification review before production enablement.

## Integration Gates

### Gate G0 — Baseline

```bash
npm test --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
cd systems/ai-plane && python -m pytest && ruff check app tests
```

Expected: each executed command exits `0`; environment-gated tests state `NOT RUN`.

### Gate G1 — Control plane and adapters

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-migration.test.ts \
  tests/unit/web-scrape-schema.test.ts \
  tests/unit/web-scrape-url-policy.test.ts \
  tests/unit/web-scrape-egress-proxy.test.ts \
  tests/unit/firecrawl-compose.test.ts \
  tests/contract/firecrawl-adapter.test.ts
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-control-plane.test.ts
```

Expected: unit/contract tests pass; hosted integration passes only with explicit development-Supabase confirmation.

### Gate G2 — Candidate and multimodal lifecycle

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/web-scrape-candidate.test.ts
cd systems/ai-plane && python -m pytest \
  tests/unit/test_documents.py \
  tests/unit/test_office_converter.py \
  tests/contract/test_openapi_contract.py
```

Expected: new/changed candidates reach review; unchanged candidates never invoke the AI client; all supported media pass contract validation.

### Gate G3 — Review and UI

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-moderation.test.ts \
  tests/components/web-scrape-wizard.test.tsx \
  tests/components/web-scrape-results.test.tsx
npm run typecheck --workspace @gemastik/platform-web
```

Expected: promotion is availability-first, bulk replay is idempotent, and the three-tab UI is keyboard accessible.

### Gate G4 — Release candidate

```bash
npm run verify
npm run test:integration --workspace @gemastik/platform-web
RUN_FIRECRAWL_E2E=true npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/web-scraping.spec.ts
cd systems/ai-plane && AI_PLANE_INTEGRATION=1 python -m pytest tests/acceptance tests/security
```

Expected: every executed command exits `0`; no candidate reference appears in a serving query before Keep; the evidence matrix records every acceptance criterion.

## Stop-the-Line Conditions

- A browser-supplied institution, agent, workspace, Firecrawl option, or object key reaches a privileged mutation.
- A configuration can run without an explicit collection bound.
- Firecrawl or any queue/browser dependency publishes a host port, or a
  Firecrawl component other than the egress proxy has public egress.
- A discovered, redirect, canonical, or asset URL bypasses scope and address validation.
- An unchanged normalized checksum creates a revision or invokes LightRAG.
- Two active runs exist for one configuration.
- A missed schedule replays every missed interval.
- A candidate workspace or document key appears in Gov-Agent query mappings.
- Keep deactivates an old serving revision before the new revision is processed and probed.
- Discard or expiry deletes serving knowledge.
- Bulk filters are re-evaluated after operation creation.
- Office conversion has network access, runs as root, or can write outside its job directory.
- Logs contain content, credentials, signed URLs, object keys, or raw workspace keys.
- A skipped credentialed/live-stack gate is described as passing.

## Completion Checklist

- [ ] All seven focused plans are complete and their checkboxes updated.
- [ ] All four operation kinds work through the dedicated scraping worker.
- [ ] Scheduled pagination discovers new content without duplicate candidates.
- [ ] Manual Rescrape skips unchanged FAQ content.
- [ ] Candidate isolation and availability-first promotion are proven.
- [ ] All four bulk actions are idempotent and expose per-item outcomes after reload.
- [ ] PDF, image, DOCX, XLSX, and PPTX golden evidence is traceable.
- [ ] SSRF, redirect, DNS rebinding, file-bomb, prompt-injection, and cross-scope tests fail closed.
- [ ] Existing file/text flows pass their unchanged regression suite.
- [ ] Existing URL sources migrate only through explicit Rescrape.
- [ ] Operations documentation covers setup, sizing, upgrades, license review, monitoring, recovery, backup implications, and rollback.
