# React Firecrawl Scrape Jobs and Knowledge Items Design

**Date:** 2026-07-31
**Status:** Approved conversational design; awaiting written-spec review
**Supersedes:** `2026-07-30-firecrawl-ui-manual-playground-design.md`

## Summary

Replace the current scraping configuration, run, and result management surface
with a native React experience inspired by `obeone/firecrawl-ui`. The new
experience runs entirely inside the existing Next.js platform application and
uses the existing scraping worker and internal Firecrawl deployment. It does
not introduce a Vue runtime, iframe, frontend server, Nginx service, or
additional container.

The product exposes two separate concepts:

- **Scrape Jobs** contain request options, Firecrawl execution, progress,
  review, cancellation, failure, and retry.
- **Knowledge Items** contain only successfully reviewed and indexed content.
  Their only lifecycle actions are Publish and Unpublish.

Administrators never create or manage reusable scrape configurations. Request
options are temporary job data: failed or cancelled jobs retain them so Retry
requires no reconfiguration, while successful jobs permanently purge all
options after their accepted results are indexed.

## Goals

1. Recreate the useful Scrape, Crawl, and Map capabilities and two-panel
   request/result interaction from Firecrawl UI in native React.
2. Keep browser traffic on authenticated, same-origin Next.js endpoints.
3. Make Scrape Job the only user-facing execution aggregate.
4. Separate execution review from Knowledge Item publication.
5. Preserve one-click retry for failed jobs.
6. Remove all request options after successful indexing.
7. Preserve tenant isolation, public-URL policy, SSRF protection, candidate
   isolation, and explicit publication.
8. Reuse the existing Next.js application, scraping worker, Firecrawl tunnel,
   Supabase, storage, and LightRAG infrastructure.

## Non-Goals

- Running the upstream Vue application or a separate frontend service.
- Supporting Extract or Search in this phase.
- Exposing Firecrawl credentials, its base URL, or the internal tunnel.
- Supporting reusable configurations, scheduled scraping, or recurring jobs.
- Supporting authenticated/private web scraping.
- Supporting arbitrary headers, arbitrary JavaScript, webhooks, external-domain
  crawling, or cloud-only Firecrawl controls.
- Deleting a Knowledge Item when it is unpublished.
- Migrating historical scrape configurations into reusable configuration UI.

## Existing Context

The current application exposes:

- `/knowledge/web-scraping` for configurations;
- `/knowledge/web-scraping/new` for the four-step configuration wizard;
- `/knowledge/web-scraping/runs` for run history;
- `/knowledge/web-scraping/results` for candidates and Map discoveries.

Execution currently depends on `web_scrape_configs`. Runs copy a configuration
snapshot, items are keyed by configuration and canonical URL, and the current
Keep operation activates serving knowledge immediately. Those boundaries do
not match the approved product model and must be migrated.

The existing platform already provides the critical infrastructure to retain:

- institution-admin authorization;
- tenant-scoped Supabase state and service-role mutations;
- Firecrawl v2 access through the AI-plane tunnel;
- a long-running scraping worker with leases and bounded retry;
- URL canonicalization and SSRF controls;
- candidate storage, normalization, checksum deduplication, and LightRAG
  ingestion.

## Product Model

### Scrape Job

A Scrape Job is the only execution object an administrator manages. It owns:

- one operation: Scrape, Crawl, or Map;
- one retained source URL;
- temporary request options;
- one or more execution attempts;
- zero or more acquired results;
- aggregate progress and the last safe failure;
- review decisions;
- links to Knowledge Items created from accepted results.

A Retry creates a new attempt under the same job. The administrator never
re-enters options and never sees a separate configuration.

### Job Attempt

A Job Attempt records one execution against Firecrawl:

- attempt number;
- internal Firecrawl job identifier when applicable;
- execution state and timestamps;
- aggregate counts;
- safe failure code and summary.

Attempts do not copy request options. The job owns the only application-level
copy so successful purge has one verifiable target.

### Job Result

A Job Result represents one page or asset acquired by Scrape/Crawl, or one URL
discovered by Map. Scrape/Crawl results progress independently through:

```text
discovered
  -> processing
  -> needs_review
  -> indexing
  -> indexed
```

Failure and review exits are:

```text
processing -> failed -> retrying
needs_review -> rejected
```

An indexed result points to exactly one Knowledge Item and its indexed
revision. A rejected result never creates a Knowledge Item.

### Knowledge Item

A Knowledge Item exists only after an administrator accepts a result and its
content is indexed successfully. Its user-facing publication state is:

- **Unpublished**: indexed but not available to the serving Gov-Agent.
- **Published**: indexed and available to the serving Gov-Agent.

The Knowledge Items UI offers only Publish and Unpublish. Retry, Cancel, Fail,
and Review never appear there.

## Navigation and Routes

### Knowledge Items

The existing workspace knowledge route remains the Knowledge Items surface:

```text
/workspace/[institutionSlug]/knowledge
/workspace/[institutionSlug]/knowledge/[sourceId]
```

The list supports Published/Unpublished filtering. The detail page provides
content and provenance preview plus the one valid publication action.

### Scrape Jobs

The current web-scraping route becomes the Scrape Jobs surface:

```text
/workspace/[institutionSlug]/knowledge/web-scraping
/workspace/[institutionSlug]/knowledge/web-scraping/jobs/[jobId]
```

The base route contains the operation launcher and responsive job collection.
The detail route contains progress, result tabs, review, and valid job actions.

Legacy user-facing routes redirect to the Scrape Jobs base route:

```text
/knowledge/web-scraping/new
/knowledge/web-scraping/runs
/knowledge/web-scraping/results
/knowledge/web-scraping/runs/[runId]
```

Historical database records are migrated or retained for reconciliation, but
there is no configuration or schedule navigation.

## React UI Architecture

The authenticated page remains a Next.js Server Component. It calls
`requireInstitutionAdmin(institutionSlug)` before rendering a client-side
React playground.

Proposed component boundaries:

- `ScrapeJobsPage`: authenticated route composition and initial collection.
- `FirecrawlPlayground`: operation tabs and request/result layout.
- `ScrapeRequestForm`: single-page request controls.
- `CrawlRequestForm`: bounded crawl controls.
- `MapRequestForm`: URL discovery controls.
- `PlaygroundResponse`: loading, error, empty, progress, and result tabs.
- `ScrapeJobCollection`: paginated and filterable job list.
- `ScrapeJobDetail`: attempt history, aggregate state, and valid actions.
- `JobResultReview`: per-result preview and approve/reject actions.
- `KnowledgeItemCollection`: Published/Unpublished knowledge list.
- `KnowledgeItemDetail`: provenance, content preview, and publication action.

Desktop uses a two-panel request/result layout. The request panel has a stable
width while the result panel consumes remaining space. Below the platform
breakpoint, the panels stack with the request before the result. All controls
use platform tokens and existing React UI primitives rather than upstream
Firecrawl branding or aurora styling.

## Supported Firecrawl Capabilities

### Scrape

Request controls:

- public URL;
- additional output formats;
- only-main-content mode;
- include and exclude CSS selectors;
- wait duration and bounded timeout;
- mobile emulation;
- ad blocking;
- PDF parsing.

Markdown is always requested internally because normalized Markdown is the
knowledge ingestion format. Administrators may additionally request:

- HTML;
- raw HTML;
- links;
- images;
- viewport or full-page screenshot;
- attributes;
- result metadata.

Result tabs are derived from available data:

- Preview;
- Markdown;
- HTML;
- Links;
- Images;
- Screenshot;
- Metadata;
- JSON.

### Crawl

Request controls:

- public base URL;
- include and exclude path patterns;
- maximum path and discovery depth;
- page limit within server policy;
- sitemap mode: include, skip, or only;
- ignore-query-parameters behavior;
- optional allowed subdomains within server policy;
- the supported nested Scrape controls.

The response shows Firecrawl progress, acquired/failed counts, individual page
results, cancellation, and per-result review. Delay, concurrency, worker retry,
and polling cadence remain server-owned.

### Map

Request controls:

- public base URL;
- optional search terms;
- sitemap mode;
- bounded subdomain inclusion;
- result limit;
- bounded timeout.

The response shows discovered URLs with copy/open actions, Copy All, and JSON
download. Selecting URLs creates one Scrape Job per selected canonical URL.
Map never creates a Knowledge Item directly.

### Deliberately Unsupported Controls

The UI and API reject:

- Firecrawl API key or configurable base URL;
- custom authorization or arbitrary HTTP headers;
- arbitrary JavaScript/browser execution;
- skip-TLS-verification;
- proxy and location selection;
- external-domain crawling;
- webhooks;
- cloud-only summary, branding, change tracking, cache, PII, lockdown, and
  zero-retention controls;
- standalone Extract and Search.

Unsupported keys are rejected by strict server schemas instead of silently
ignored.

## UI Actions by Domain and State

### Scrape Jobs

| State | Available actions |
|---|---|
| `queued` | Cancel |
| `scraping` | Cancel |
| `needs_review` | Review, Fail |
| `failed` | Retry, Delete |
| `cancelled` | Retry, Delete |
| `retrying` | Cancel |
| `indexing` | None |
| `purging` | None |
| `completed` | Open Knowledge Items |

Review happens per acquired Scrape/Crawl result. The detail page may approve or
reject selected results in a bounded batch. Failing a job marks its remaining
unreviewed results as failed and retains options so Retry remains possible. More
precisely, the job-level Fail action marks those results `failed` and
retryable; only an explicit per-result Reject is terminal and non-retryable.
Deleting a failed or cancelled job removes its options and non-promoted
artifacts.

### Knowledge Items

| Publication state | Available action |
|---|---|
| Unpublished | Publish |
| Published | Unpublish |

No job lifecycle action is rendered or accepted on Knowledge Item endpoints.

## Job Lifecycle

The aggregate job state machine is:

```text
queued
  -> scraping
  -> needs_review
  -> indexing
  -> purging
  -> completed
```

Failure paths are:

```text
queued/scraping/retrying -> cancelled
scraping/indexing -> failed
failed/cancelled -> retrying -> scraping
```

Rules:

1. Only one active attempt may exist per job.
2. Automatic dependency retries happen inside the current attempt up to the
   server limit. An administrator sees Retry only after that attempt becomes
   terminal.
3. Retry revalidates the retained URL and every option against current policy.
4. Retry processes failed or missing results and deduplicates successful
   results using canonical URL and normalized checksum.
5. Crawl remains nonterminal while any result needs review, indexing, or retry.
6. A Scrape/Crawl job reaches `purging` only when at least one result is
   indexed and every other result is indexed or explicitly rejected. A job
   with no indexed result remains failed/cancelled with options retained until
   Retry or Delete.
7. A job reaches `completed` only after option purge succeeds.

## Review, Indexing, and Publication

The current Keep flow indexes and activates serving content in one user-facing
action. It is replaced with two distinct boundaries.

### Review and Index

Approving a Scrape/Crawl result:

1. validates the result is still `needs_review`;
2. prepares a staged tenant-scoped Knowledge Item revision;
3. indexes the revision in LightRAG without serving it;
4. commits the result as `indexed` and materializes the Knowledge Item as
   Unpublished;
5. makes no Knowledge Item visible if indexing fails.

Rejecting a result marks it terminal without creating or changing a Knowledge
Item.

### Publish

Publish is an idempotent two-phase operation: mark the item as publishing,
activate the indexed revision for the institution's serving scope, then commit
the database state. The item becomes Published only after both systems succeed;
an interrupted activation is repaired or safely retried without exposing a
partially published item.

### Unpublish

Unpublish is the inverse idempotent two-phase operation. It removes the active
serving mappings, commits the item as Unpublished, and preserves the source,
revision, stored artifacts, and indexed content required for later publication.
It is not deleted or sent back to Scrape Jobs.

## Temporary Option Storage and Permanent Purge

### Single-Copy Rule

The full request is stored only once as `web_scrape_jobs.request_options`.
Attempts, results, audit events, structured logs, error summaries, browser
storage, and API responses must not duplicate it.

The retained `source_url` is item identity and provenance, not reusable
configuration. It remains after purge. Allowed retained job metadata is:

- job identifier and operation;
- institution and actor references;
- source URL;
- aggregate state and counts;
- attempt count;
- safe last-error code and summary;
- timestamps;
- result and Knowledge Item references;
- normalized checksums;
- `options_purged_at`.

### Successful Scrape/Crawl Purge

After all accepted results are indexed and all remaining results are rejected,
an idempotent database operation:

1. locks the job and verifies it is eligible for purge;
2. sets `request_options` to `NULL`;
3. clears every legacy `config_snapshot` associated with migrated attempts;
4. removes any remaining ephemeral configuration record;
5. writes `options_purged_at`;
6. advances the job from `purging` to `completed`.

A database constraint requires completed Scrape/Crawl jobs to have
`request_options IS NULL` and `options_purged_at IS NOT NULL`.

If purge fails, the job stays in `purging`. The existing worker retries the
idempotent cleanup; the UI never reports completion early.

### Failed or Cancelled Jobs

Failed and cancelled jobs retain `request_options` so Retry requires one click.
The options remain until:

- a later attempt completes the successful indexing and purge path; or
- an administrator deletes the failed/cancelled job.

Deleting such a job removes request options and non-promoted candidate
artifacts. It never deletes an existing Knowledge Item.

### Map Purge

Map has no knowledge-indexing stage. Its options are purged immediately after
discoveries are durably stored. A failed or cancelled Map job retains options
for Retry. Selected URLs are copied only as the source identity of newly
created Scrape Jobs.

### Deletion Boundary

Permanent purge means request options are absent from all live
application-controlled database rows, storage objects, caches, logs, audit
metadata, browser storage, API responses, and exports. Infrastructure backup
retention is governed by the platform backup policy and is not used by the
application after purge.

## Data Model

### `web_scrape_jobs`

New user-facing aggregate:

- `id`, `institution_id`, `created_by`;
- `operation`;
- `source_url`;
- `state`;
- nullable `request_options`;
- `attempt_count`;
- aggregate `counts`;
- safe `last_error_code`, `last_error_summary`;
- `reviewed_by`, `reviewed_at`;
- `options_purged_at`;
- creation, update, and terminal timestamps.

RLS permits tenant members to read their institution's jobs. All mutations
remain service-role operations behind institution-admin authorization.

### `web_scrape_runs`

Existing runs become attempt records:

- add non-null `job_id` after migration;
- use unique `(job_id, attempt)`;
- retain Firecrawl identifier, lease, heartbeat, counts, failure, and
  timestamps;
- make legacy `config_id` nullable during migration;
- remove request-option ownership after migration.

### `web_scrape_items`

Items become tenant-scoped canonical page identities:

- remove configuration ownership;
- enforce unique `(institution_id, canonical_url)`;
- preserve links to active scrape revision and Knowledge Item.

### `web_scrape_item_revisions`

Revisions are Job Results:

- add `job_id` and `attempt_id`;
- retain canonical/final URL, media type, checksums, artifacts, metadata, and
  failure;
- use explicit review/index states;
- point to the resulting Knowledge Item and revision after successful index.

### Knowledge Tables

Existing `knowledge_sources`, revisions, LightRAG mappings, and
`knowledge_serving_state` remain authoritative. The lifecycle is changed so
reviewed scrape content first reaches indexed/not-serving, while separate
Publish and Unpublish operations control serving state.

## Server Interfaces

All browser operations use same-origin endpoints. Exact handler composition may
share service functions, but the external contract is:

```text
POST   /api/workspaces/[slug]/scrape-jobs
GET    /api/workspaces/[slug]/scrape-jobs/[jobId]
POST   /api/workspaces/[slug]/scrape-jobs/[jobId]/retry
POST   /api/workspaces/[slug]/scrape-jobs/[jobId]/cancel
POST   /api/workspaces/[slug]/scrape-jobs/[jobId]/fail
DELETE /api/workspaces/[slug]/scrape-jobs/[jobId]
POST   /api/workspaces/[slug]/scrape-jobs/[jobId]/review
POST   /api/workspaces/[slug]/scrape-jobs/[jobId]/selections

POST   /api/workspaces/[slug]/knowledge/[sourceId]/publish
POST   /api/workspaces/[slug]/knowledge/[sourceId]/unpublish
```

Creation and review requests use strict discriminated Zod schemas. Institution,
actor, target agent, Firecrawl base URL, storage keys, serving scope, and
internal identifiers are derived server-side.

Mutations require an idempotency key. Responses expose safe job/result data and
an explicit set of currently allowed actions. They do not return request
options after creation and never return them after purge.

The React client polls the job endpoint while a job is active, with bounded
backoff and paused polling while the document is hidden. No WebSocket, SSE
service, or additional process is required.

## Worker and Firecrawl Adapter

The existing scraping worker remains the sole long-running executor. It is
updated to claim job attempts rather than configuration-owned runs.

The Firecrawl adapter gains typed, capability-aware requests for the approved
Scrape, Crawl, and Map controls. Server policy clamps limits, timeouts, depth,
and subdomain scope regardless of UI validation.

The worker:

1. loads and validates the job's temporary options;
2. marks the attempt active;
3. invokes Firecrawl through the existing AI-plane tunnel;
4. revalidates every returned or redirected URL;
5. normalizes and persists candidate output;
6. updates per-result and aggregate progress;
7. moves completed acquisition to `needs_review`;
8. performs indexing and purge work queued by review decisions;
9. retries idempotent purge work while a job is `purging`.

## Security

- `requireInstitutionAdmin` protects every management page and mutation.
- Institution and serving scope are derived server-side.
- Strict schemas reject unknown or forbidden fields.
- URL and redirect policy is re-applied on every attempt and every discovered
  result.
- Private, loopback, link-local, metadata, multicast, and nonstandard target
  destinations remain blocked.
- External links and subdomains are bounded by server policy.
- Firecrawl credentials and tunnel addresses remain server-only.
- Preview HTML and Markdown are sanitized before browser rendering.
- Downloads contain result data only, never request options or internal keys.
- Error messages expose stable safe codes rather than upstream payloads.
- Logs and audit events record identifiers, transitions, counts, and outcomes,
  never request options or scraped page bodies.
- State transitions and publication changes are enforced in database
  transactions/RPCs, not trusted to client state.

## Error Handling and Recovery

- Firecrawl dependency failures use the existing bounded automatic retry
  policy before exposing Retry to the administrator.
- A retryable terminal job retains its options and successful results.
- Duplicate Retry requests converge on one active attempt.
- Cancellation records intent first, then cancels the internal Firecrawl job
  where supported.
- Partial Crawl failures preserve reviewable successful results and retry only
  failed/missing canonical URLs.
- Indexing failure leaves the result retryable in Scrape Jobs and does not
  create a visible Knowledge Item.
- Purge failure leaves the job in `purging` and cannot regress indexed content.
- Publish failure leaves the Knowledge Item Unpublished.
- Unpublish failure preserves the prior Published state.
- Map selection is idempotent per parent result and target canonical URL.

## Migration and Cutover

The cutover is additive before legacy cleanup:

1. Add job schema, attempt/result relations, publication operations, constraints,
   indexes, RLS, and privileged RPCs.
2. Backfill one Scrape Job per historical run.
3. Copy request options only for failed, cancelled, or reviewable jobs that must
   remain retryable.
4. Set successful historical jobs' options to `NULL` and mark
   `options_purged_at`.
5. Link historical attempts, item revisions, and promoted Knowledge Items.
6. Re-key page identity to institution and canonical URL, resolving duplicates
   by normalized checksum and preserving all Knowledge Item references.
7. Verify row counts, terminal-state counts, checksums, tenant ownership,
   result links, and Knowledge Item links.
8. Remove configuration foreign-key ownership and delete migrated
   `web_scrape_configs`.
9. Deploy the React routes, same-origin handlers, and worker changes.
10. Redirect legacy configuration/run/result routes.
11. Confirm no scheduler creates configuration-owned work.

Scheduled and recurring scraping are discontinued. A configuration with no
historical run does not become a Scrape Job.

The cutover does not add Docker services, ports, frontend runtimes, or public
network paths. The untracked upstream `firecrawl-ui` checkout is a design
reference only and is not shipped.

## Testing Strategy

### Unit

- strict per-operation schemas and forbidden-field rejection;
- job and result transition matrices;
- allowed-action derivation;
- retry target selection and checksum deduplication;
- server limit clamping;
- option purge eligibility and postconditions;
- Published/Unpublished state mapping;
- sanitized preview and result-only export.

### Component

- Scrape, Crawl, and Map form behavior;
- two-panel and stacked layouts;
- loading, empty, progress, partial-success, and error states;
- result tabs, copy, open, and download;
- state-correct job actions;
- per-result review;
- Knowledge Items rendering only Publish/Unpublish;
- post-purge message and absence of request options.

### Database and Integration

- tenant isolation and privileged mutation boundaries;
- one active attempt per job;
- failed/cancelled option retention;
- successful option purge across jobs and migrated snapshots;
- no option duplication in attempts, audit, or API projections;
- partial Crawl review and retry;
- Map discovery-only behavior;
- staged index without serving;
- idempotent Publish and Unpublish;
- migration reconciliation and configuration deletion.

### Contract

- Firecrawl Scrape/Crawl/Map request and response fixtures;
- async Crawl polling and cancellation;
- pagination and partial failure;
- capability rejection for unsupported self-hosted options;
- response-size and timeout boundaries.

### End-to-End

1. Scrape -> Review -> indexed Unpublished Knowledge Item -> option purge ->
   Publish -> serving -> Unpublish -> not serving.
2. Failed Scrape -> one-click Retry without reconfiguration -> success -> purge.
3. Crawl with mixed results -> review successes -> retry failures -> multiple
   Knowledge Items -> purge only after every result is terminal.
4. Map -> discovery persistence -> option purge -> selected URLs create Scrape
   Jobs -> no direct Knowledge Item.
5. Cross-tenant access attempts fail for jobs, results, and Knowledge Items.
6. Desktop and mobile routes expose no configurations, schedules, API settings,
   Extract, Search, Retry/Review on Knowledge Items, or Publish/Unpublish on
   Scrape Jobs.

### Build and Deployment

- platform lint, typecheck, unit, integration, security, and Playwright suites;
- Next production build;
- existing platform image build;
- Compose contract asserting no additional service or published port;
- worker/Firecrawl fixture journey through the existing test stack.

## Observability

Metrics:

- jobs by operation and state;
- attempt duration and retry count;
- results acquired, reviewed, indexed, rejected, and failed;
- time in `needs_review`, `indexing`, and `purging`;
- purge retry count;
- Publish/Unpublish success and failure.

Audit events include job/result/source identifiers, actor, transition, outcome,
and counts. They exclude request options and scraped content. Operational alerts
cover jobs stuck in active states, indexing failures, and jobs stuck in
`purging`.

## Acceptance Criteria

1. Administrators never see or manage a Scrape Configuration.
2. Scrape Jobs and Knowledge Items are separate routes and domains.
3. Scrape Jobs support native React Scrape, Crawl, and Map workflows with a
   responsive two-panel experience.
4. Failed/cancelled jobs can be retried without re-entering options.
5. Successful Scrape/Crawl jobs have no request option data after indexing.
6. Completed Map jobs have no request option data after discovery persistence.
7. Crawl options remain until at least one result is indexed and every remaining
   result is indexed or explicitly rejected; an all-rejected job retains options
   for Retry or Delete.
8. Knowledge Items exist only for reviewed, successfully indexed content.
9. Knowledge Items expose only Publish or Unpublish.
10. Unpublished items are indexed but not serving; Published items are serving.
11. No browser response, log, audit event, cache, or export retains purged
    options.
12. Existing tenant, SSRF, redirect, limit, candidate, and publication controls
    remain server-enforced.
13. Legacy routes redirect and legacy configurations are removed after verified
    migration.
14. No Vue runtime, iframe, additional server, container, or public port is
    introduced.
15. All specified unit, component, database, contract, security, E2E, build, and
    deployment checks pass.
