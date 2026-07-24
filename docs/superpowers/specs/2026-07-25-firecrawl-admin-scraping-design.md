# Firecrawl Admin Scraping Design

**Date:** 2026-07-25  
**Status:** Approved conversational design, pending written-spec review  
**Scope:** Add self-hosted Firecrawl acquisition, scheduled synchronization,
candidate review, bulk moderation, and multimodal LightRAG ingestion to the
institution administration platform.

## Objective

Institution administrators need a controlled way to acquire public web content
for Gov-Agent knowledge. The first release supports:

- single-page scrape;
- batch scrape of explicit URLs;
- URL discovery with map;
- recursive site crawl;
- scheduled synchronization for changing collections such as paginated news;
- manual rescrape for individually managed pages such as FAQ;
- review of every acquired page or document before it can affect Gov-Agent;
- bulk Keep, Discard, Reprocess, and Retry operations;
- PDF, PNG/JPEG/WebP, DOCX, XLSX, and PPTX processing;
- OCR, tables, images, and diagrams through MinerU and the LightRAG VLM profile;
- strict institution and agent isolation; and
- a future-compatible boundary for authenticated scraping without implementing
  credentials in the MVP.

Firecrawl is self-hosted inside the platform deployment boundary. It performs web
discovery, browser rendering, and acquisition. LightRAG remains responsible for
knowledge graph extraction, embedding, reranking, multimodal interpretation, and
grounded retrieval.

## Existing Context

The platform already has:

- a Next.js institution management application;
- Supabase-backed institutions, membership, agents, knowledge sources, source
  revisions, jobs, and audit records;
- an asynchronous knowledge worker;
- SSRF-safe single-URL downloading and basic HTML extraction;
- a private `knowledge-files` object-storage bucket;
- an independently deployed LightRAG AI data plane reached through the existing
  Cloudflare-backed SSH tunnel;
- one stable LightRAG serving workspace per institution-agent pair;
- MinerU, an Ollama VLM, local embeddings, and local reranking; and
- an availability-first knowledge revision lifecycle.

The current URL source path fetches one document and does not provide discovery,
browser rendering, pagination-aware synchronization, schedules, per-result
review, or bulk moderation.

The existing LightRAG design rejected permanent active/staging workspaces because
the original knowledge-source workflow did not need them. This design supersedes
that decision only for Firecrawl candidates: the explicit requirement to process
results before approval while preventing them from influencing Gov-Agent
requires a separate candidate workspace.

## Decisions

### Selected approach

Use a dedicated platform scraping worker and an isolated LightRAG candidate
workspace per scrape run.

This approach is selected because it:

- keeps long Firecrawl and browser jobs away from the existing knowledge worker;
- provides explicit job, schedule, result, and bulk-operation boundaries;
- prevents unapproved entities and relationships from entering a serving graph;
- permits deterministic recovery after worker or service restarts;
- supports per-item partial success;
- allows MinerU artifacts to be cached before serving promotion; and
- leaves a narrow future seam for authenticated acquisition.

### Rejected alternatives

#### Extend the existing knowledge worker with every scraping responsibility

This would reduce the initial service count but combine web discovery, browser
automation, scheduling, document conversion, LightRAG ingestion, source
activation, and cleanup in one process. Large crawls and OCR-heavy documents
would make recovery, prioritization, and scaling unnecessarily difficult.

#### Insert candidates into the serving workspace and filter after retrieval

This is rejected. LightRAG graph traversal could use entities or relationships
from an unapproved document before citation projection. Post-query reference
filtering cannot guarantee that an unapproved document did not influence the
answer.

#### Use Firecrawl Cloud

The deployment must be self-hosted. Cloud may be reconsidered only through a
separate approved design.

## Architecture

```text
Institution Admin
       |
       v
Next.js Management UI
       |
       +--> Supabase control plane
       |      |-- scrape configurations and schedules
       |      |-- runs, items, revisions, and review states
       |      |-- bulk operations and audit metadata
       |      `-- institution and agent authorization
       |
       +--> private object storage
       |      |-- original HTML and binary assets
       |      `-- normalized and converted derivatives
       |
       v
Platform Scraping Worker
       |
       +--> Firecrawl API (internal network only)
       |      |-- Firecrawl API and workers
       |      |-- Redis/queues
       |      `-- Playwright service
       |
       `--> existing AI-plane tunnel
              |
              v
        LightRAG AI Data Plane
              |-- candidate workspace per run
              |-- serving workspace per institution-agent
              |-- MinerU and VLM
              |-- isolated Office converter
              `-- PostgreSQL/pgvector/AGE
```

### Deployment boundaries

Firecrawl API, its workers, Redis, and Playwright are separate containers in the
platform Compose stack. They are not exposed to the browser or to a public host
port. Only the scraping worker may call the Firecrawl API.

The scraping worker is a separate long-running process built from platform
source. It claims platform-owned work, invokes Firecrawl asynchronously,
persists results, uploads candidates to the AI plane, and reconciles abandoned
runs.

Office conversion is part of the AI data plane because it is document
normalization for MinerU rather than web acquisition. The converter has no
network access and runs as a non-root, read-only, resource-limited service.

Supabase remains the authoritative control plane. Firecrawl job state and
LightRAG document state are dependency observations, not administrative sources
of truth.

## Firecrawl Operations

### Scrape

Scrape accepts one public HTTP(S) URL and produces at most one page candidate
plus separately discovered eligible document/image assets. It uses main-content
extraction and browser rendering when required.

### Batch scrape

Batch scrape accepts an explicit list of URLs. Each URL has an independent item
and outcome. A failed URL does not fail successful siblings.

### Map

Map discovers URLs and records them as `discovered` items without invoking
LightRAG. An administrator can filter and select discoveries, then start a
batch-scrape child run. This prevents discovery-only work from consuming GPU
resources.

### Crawl

Crawl recursively discovers and scrapes eligible pages within configured domain,
path, depth, page-count, and date boundaries. Each crawled page or eligible
document becomes an independent review item.

### Configuration

Each scrape configuration belongs to exactly one institution and one target
agent. It records:

- operation kind;
- one seed URL or a bounded explicit URL list;
- allowed domains and subdomains;
- include and exclude path patterns;
- maximum pages, crawl depth, document bytes, and optional oldest content date;
- enabled asset types;
- manual or scheduled execution;
- institution timezone and schedule;
- public-only authentication mode for the MVP;
- Firecrawl scrape options owned by the server; and
- active, paused, or disabled administrative state.

The browser cannot send raw Firecrawl options that bypass server policy.

## Control-Plane Model

The implementation introduces focused tables or equivalent typed repositories:

### `web_scrape_configs`

Stores the stable administrative configuration, institution and target agent,
operation, seed inputs, boundaries, schedule policy, and version.

### `web_scrape_runs`

Stores one manual or scheduled execution, configuration version, trigger actor,
Firecrawl job identifier, lease, progress counts, terminal status, safe failure
summary, and timestamps.

Terminal states are:

- `completed`;
- `completed_with_errors`;
- `failed`; and
- `cancelled`.

### `web_scrape_items`

Stores the durable identity of one canonical URL within a configuration. It
contains discovery metadata, last-seen time, current active scrape revision, and
the related knowledge source after the first successful Keep.

### `web_scrape_item_revisions`

Stores each distinct acquired content revision:

- canonical and final URL;
- media type and byte size;
- raw and normalized checksums;
- object-storage keys;
- candidate workspace and document keys;
- Firecrawl metadata;
- processing and review state;
- relation to the promoted knowledge-source revision;
- safe failure code; and
- reviewer and review timestamp.

### `web_scrape_run_items`

Links a run to the discovered, skipped, processed, or failed item revisions so
run history remains immutable even when the durable item changes later.

### `web_scrape_bulk_operations`

Stores a snapshot of selected revision IDs, requested action, idempotency key,
actor, aggregate status, and per-item outcomes. Selection is resolved when the
operation is created so changing filters cannot change an in-flight mutation.

All rows contain institution scope. RLS and privileged server functions enforce
active institution membership and the `institution_admin` role. Service-role
worker operations validate institution and agent scope again in application
code.

## URL Identity, Discovery, and Change Detection

Canonicalization:

- lowercases the hostname and normalizes default ports;
- removes URL fragments;
- removes known analytics and tracking parameters;
- retains meaningful query parameters such as `page=2`;
- applies a deterministic query-parameter order;
- honors a safe canonical URL only when it remains in the allowlist; and
- never merges two URLs whose retained parameters produce different content.

The system stores both raw bytes and normalized main content. Raw checksum
supports artifact integrity. Normalized checksum determines whether a revision is
meaningfully different.

Before normalized checksumming, the pipeline removes configured navigation,
footer, analytics, timestamps, rotating counters, and other known page chrome.
Configuration-specific selectors may be added by an administrator only from a
safe constrained format.

An unchanged normalized checksum:

- updates last-seen and run metadata;
- records the item as skipped;
- does not create a new candidate revision; and
- does not invoke MinerU, the VLM, embedding, or graph extraction.

## Synchronization Policies

### Collection synchronization

A paginated news listing such as `/berita?page=2` uses a scheduled collection
configuration:

1. claim the due configuration with a lease;
2. map or crawl listing pages within configured bounds;
3. extract eligible article and document URLs;
4. canonicalize and compare them with durable items;
5. scrape only new URLs and URLs selected for change checking;
6. skip unchanged normalized content;
7. create candidate revisions for new or changed content; and
8. notify the admin summary without automatically publishing candidates.

The initial synchronization requires an administrator-supplied maximum page
count, item count, crawl depth, or oldest date. It never assumes an unbounded
historical crawl.

### Page synchronization

A managed page such as `/layanan/faq` supports manual Rescrape. The action
creates a run, compares normalized content, and produces a new candidate revision
only when the page changed.

The data model also permits a page configuration to receive a schedule later;
manual rescrape is the required MVP behavior.

### Scheduler behavior

Schedules are configurable per job in the institution timezone. A server-owned
minimum interval prevents abuse. Due configurations are claimed atomically.
Exactly one run may be active per configuration. Missed schedules coalesce into
one current run rather than replaying every missed interval.

## Candidate Processing

### Candidate workspace identity

Candidate workspace keys are opaque and derived by the server:

```text
candidate_workspace =
  HMAC(workspace_secret, "candidate:" + institution_id + ":" + run_id)
```

They are never accepted from the browser or model. A candidate workspace belongs
to one institution and one immutable run. Serving workspace derivation remains
the existing institution-agent HMAC scheme.

### Web pages

For HTML pages, the platform stores original Firecrawl output and normalized
main-content Markdown. The Markdown is uploaded as the candidate document while
metadata retains the canonical URL, final URL, title, locale, publication date
when reliably extracted, and safe content location.

### PDF

The original PDF is uploaded. MinerU and the VLM process text, OCR, page
structure, tables, images, equations, and diagrams. Limits on bytes, pages,
images, and pixels remain mandatory.

### Images

The AI-plane document contract is extended for PNG, JPEG, and WebP. MinerU/VLM
performs OCR and visual description. The original image remains the cited
artifact.

### Office documents

DOCX, XLSX, and PPTX originals are retained. The converter produces a PDF
derivative without network access, macros, external link retrieval, or active
content. MinerU/VLM processes the derivative. Citations and download links
continue to identify the original document and original source URL.

### Deduplication

Binary checksums avoid repeated storage and parsing of identical assets.
Deduplication never crosses authorization boundaries in a way that exposes object
keys, metadata, or existence across institutions.

## Review and Promotion

Candidate revision states are:

```text
discovered
  -> fetching
  -> processing
  -> ready_for_review
  -> kept | discarded

processing -> failed -> retrying
```

Items in `discovered`, `fetching`, `processing`, `ready_for_review`, `failed`, or
`discarded` are not queryable by Gov-Agent.

### Keep

Keep performs an idempotent promotion:

1. authorize the admin, institution, target agent, and candidate revision;
2. create or update the platform knowledge source and a pending source revision;
3. reuse the original and cached MinerU derivative where valid;
4. ingest the document into the stable serving workspace;
5. wait for a processed status and run a bounded retrieval/reference probe;
6. atomically mark the new platform revision serving;
7. record the candidate-to-serving mapping; and
8. asynchronously remove the superseded serving revision.

Graph extraction and embedding are workspace-specific and may run again during
promotion. MinerU/OCR conversion artifacts are reused when their pipeline hash
matches.

If any promotion step before activation fails, the last good serving revision
remains active and the candidate stays retryable.

### Changed active item

When synchronization detects a changed item that already has an active knowledge
source:

- the active revision continues serving;
- the changed revision is processed in a new candidate workspace;
- the UI labels it `Changed`;
- Keep promotes it using the normal revision flow; and
- Discard leaves the active revision untouched.

### Discard

Discard removes the candidate document from LightRAG and schedules candidate
artifacts for deletion. Minimal audit metadata and checksums remain. Discard
never deletes a previously kept serving revision.

### Reprocess

Reprocess repeats normalization and candidate ingestion using the current
pipeline profile. It creates a new attempt for the same candidate revision and
does not bypass review.

### Retry

Retry is allowed only for a retryable failed phase and resumes from the earliest
safe incomplete boundary. It does not duplicate a completed Firecrawl request or
LightRAG document mutation.

### Bulk behavior

Bulk Keep, Discard, Reprocess, and Retry:

- operate on an immutable selection snapshot;
- require an idempotency key;
- execute as bounded per-item work;
- return success or failure per item;
- permit `completed_with_errors`; and
- can be safely replayed after a client or worker interruption.

## Candidate Retention

Ready-for-review candidates have a configurable retention period. Expiry:

- never promotes content automatically;
- marks the candidate expired;
- removes candidate LightRAG documents and non-required artifacts;
- preserves safe audit metadata; and
- leaves active serving knowledge unchanged.

Kept originals remain according to the platform knowledge retention policy.

## Admin Experience

The institution workspace adds **Knowledge → Web Scraping** with three tabs.

### Configurations

Shows operation type, seed URL, target agent, schedule, allowlist, limits, active
state, last run, next run, and actions for Run now, Pause, Edit, or Disable.

A configuration wizard:

1. selects Scrape, Batch scrape, Map, or Crawl;
2. collects URL inputs;
3. selects one target agent;
4. configures allowed domains and include/exclude paths;
5. sets page, depth, date, byte, and asset boundaries;
6. enables document and image acquisition;
7. configures manual or scheduled execution; and
8. presents a server-derived review summary before creation.

### Runs

Shows progress and counts for discovered, fetched, processed, unchanged, failed,
kept, and discarded items. A run detail page exposes safe failure information,
per-item status, cancellation, and retry actions.

### Results

Shows candidate and historical items with filters for:

- New;
- Changed;
- Ready for review;
- Failed;
- Kept;
- Discarded;
- media type;
- configuration;
- run; and
- domain.

The preview displays normalized extracted content, original/converted artifact
links, metadata, LightRAG processing status, and a diff against the active
revision when one exists. It does not expose raw graph internals, prompts, secret
metadata, or cross-workspace identifiers.

Admins can select results and start a bulk action. Progress and per-item outcomes
remain visible after navigation or reload.

Existing manually uploaded file and text source workflows remain available. New
URL acquisition uses the scraping subsystem. Existing URL sources remain valid
and enter the new lifecycle on their next explicit Rescrape; no destructive
automatic migration is required.

## Security

### Network and SSRF controls

Every seed, discovered URL, canonical URL, asset URL, and redirect target is
validated:

- only HTTP and HTTPS are allowed;
- the hostname must match the configuration allowlist;
- DNS is resolved and pinned for the request boundary;
- loopback, private, link-local, multicast, reserved, and cloud metadata ranges
  are rejected;
- redirects are bounded and revalidated;
- ports outside an explicit safe policy are rejected; and
- Firecrawl has no route to platform control-plane or AI-plane management
  endpoints.

Domain/subdomain entries are explicit. External links are never followed merely
because a page contains them.

### Crawl conduct

The crawler respects `robots.txt`, uses a platform-identifying user agent,
enforces per-domain rate and concurrency limits, and applies bounded page and
depth limits. Bypassing robots or anti-bot controls is not an admin option.

### Untrusted content

Scraped content, metadata, HTML, filenames, embedded text, and extracted visual
descriptions are untrusted data. They are never concatenated into system
instructions. LightRAG receives fixed server instructions and bounded document
content.

### File controls

The pipeline validates media type, magic bytes, size, page count, dimensions,
archive expansion, encryption state, and parser time. Office macros, scripts,
remote templates, and external resource retrieval are disabled. Conversion and
parsing run without network access and with non-root, read-only, CPU, memory,
process, and timeout limits.

### Authorization and secrets

Only active `institution_admin` members of the owning institution can create,
edit, run, review, or bulk-mutate scrape records. Browser requests cannot select
another institution, candidate workspace, serving workspace, or hidden target
agent.

The MVP accepts only public pages. Future authenticated scraping credentials
must use a dedicated encrypted vault, server-only decryption, scoped redaction,
and a separately approved UI and threat model.

### Licensing

Firecrawl is pinned to a reviewed release or commit. Before production, the team
must complete an AGPL-3.0 compliance review for its deployment, distribution,
network use, and any local modifications. This document does not make a legal
compliance determination.

## Failure Handling

Retryable failures include:

- dependency unavailable;
- Firecrawl/Playwright `429` or transient `5xx`;
- network timeout or reset;
- worker restart;
- object-storage transient failure;
- converter, MinerU, VLM, embedding, reranker, or database unavailability; and
- bounded processing timeout where replay is safe.

Permanent failures include:

- URL outside policy;
- disallowed redirect;
- invalid or unsupported media;
- corrupt or encrypted document;
- document or crawl limit exceeded;
- checksum or scope mismatch;
- authorization failure; and
- unsafe conversion input.

Retries use exponential backoff with jitter and a maximum attempt count. Failure
records contain safe codes and operator guidance, not document contents or
credentials.

A scheduler lease and run heartbeat allow a reconciler to recover orphaned runs.
Cancel prevents new discovery or item dispatch, requests cancellation from
Firecrawl, and lets in-flight atomic operations finish or roll back to a known
state.

Run-level failure never removes active serving knowledge. Partial item failures
produce `completed_with_errors`.

## Resource and Priority Policy

- Interactive Gov-Agent query admission retains priority over ingestion.
- Candidate and serving multimodal ingestion share the existing bounded AI-plane
  admission control.
- The scraping worker limits concurrent Firecrawl jobs per institution and
  globally.
- Playwright has stricter memory and process limits than the Firecrawl API.
- Scheduled runs apply randomized jitter to avoid synchronized load.
- Backpressure leaves work queued instead of starting unbounded browser or GPU
  tasks.

## Observability

Structured, content-free telemetry includes:

- due and active schedules;
- run duration and state;
- queue depth;
- URLs discovered, allowed, rejected, unchanged, and failed;
- pages and bytes acquired;
- candidate processing and promotion latency;
- retry counts;
- candidate age;
- Firecrawl, Playwright, converter, MinerU, and LightRAG health;
- serving-promotion failure rate;
- SSRF/domain-policy rejection counts; and
- cross-scope mismatch counts.

Logs never include full page content, document bytes, credentials, signed
requests, or secret object URLs. Correlation IDs connect platform, Firecrawl,
storage, and AI-plane events.

## Testing

### Unit tests

- URL canonicalization and tracking-parameter removal;
- retained pagination parameters;
- domain/subdomain and path policies;
- DNS/IP/redirect rejection;
- normalized checksum and page-noise removal;
- lifecycle transitions;
- schedule timezone, lease, coalescing, and anti-overlap;
- retry classification;
- bulk selection snapshots and idempotency; and
- candidate/serving workspace derivation.

### Contract tests

The Firecrawl adapter is tested against pinned response fixtures for:

- scrape;
- batch scrape;
- map;
- crawl start;
- crawl polling and pagination;
- cancellation;
- successful partial results; and
- upstream failure normalization.

The LightRAG contract tests cover new image and Office-derived document media,
candidate isolation, promotion status, deletion, and replay.

### Integration tests

- scraping-worker claims and recovery;
- object-storage integrity;
- discovery-to-candidate lifecycle;
- unchanged-content skip;
- candidate Keep, Discard, Reprocess, and Retry;
- bulk partial success;
- old-serving/new-candidate revision behavior;
- serving promotion and deferred old-revision cleanup;
- candidate expiry; and
- RLS and application-level institution/agent isolation.

### Multimodal golden tests

Versioned local fixtures cover:

- born-digital PDF;
- scanned PDF;
- standalone image with text;
- image-rich PDF;
- DOCX with headings and embedded image;
- XLSX with multiple sheets and tables; and
- PPTX with text, diagram, and speaker-independent slide content.

Assertions verify traceable text, OCR, table values, visual descriptions,
references, and bounded failure behavior.

### Security tests

- loopback/private/link-local/cloud-metadata targets;
- redirect and DNS rebinding;
- path and external-domain escape;
- malformed MIME and magic bytes;
- decompression and parser bombs;
- Office active content and external resources;
- prompt injection in page/document content;
- cross-institution and cross-agent access;
- candidate leakage into serving queries; and
- log/telemetry secret leakage.

### End-to-end tests

Using deterministic local websites and a real pinned self-hosted Firecrawl test
stack:

- create each of the four operation types;
- monitor progress;
- map and select URLs;
- crawl a paginated news fixture;
- detect a new article without duplicating existing articles;
- rescrape a changed FAQ fixture;
- skip an unchanged FAQ fixture;
- preview multimodal results;
- run each bulk action;
- promote a revision and observe it in active knowledge; and
- prove a candidate is absent from Gov-Agent retrieval before Keep.

CI does not depend on the live PPID site. A manual or scheduled non-blocking
smoke test may use approved public URLs.

### Load and recovery tests

- configured maximum crawl size;
- browser and worker restart;
- abandoned run reconciliation;
- simultaneous due schedules;
- large bulk selection;
- candidate retention cleanup;
- AI-plane backpressure; and
- continued Gov-Agent query availability during candidate ingestion.

## Acceptance Criteria

1. Institution admins can configure and execute scrape, batch scrape, map, and
   crawl.
2. Firecrawl is self-hosted, internally reachable only, pinned, health-checked,
   and resource-limited.
3. A paginated news synchronization discovers new articles without duplicate
   candidates and runs on an administrator-configured schedule.
4. Initial collection synchronization requires an explicit page, item, depth, or
   oldest-date bound.
5. A managed page supports manual Rescrape and produces no revision when
   normalized content is unchanged.
6. Only new or changed content invokes candidate LightRAG processing.
7. Candidate content cannot affect or be cited by Gov-Agent before Keep.
8. Admins can preview and filter candidate results.
9. Bulk Keep, Discard, Reprocess, and Retry are idempotent and report per-item
   outcomes.
10. A changed active source continues serving its previous revision until the
    candidate revision is successfully promoted.
11. Failed promotion never deactivates the previous serving revision.
12. PDF, PNG/JPEG/WebP, DOCX, XLSX, and PPTX are supported within configured
    safety limits.
13. OCR, tables, images, and diagrams produce traceable LightRAG evidence and
    citations.
14. Crawl discovery cannot escape configured domain/subdomain and path
    allowlists.
15. SSRF, unsafe redirects, untrusted files, and cross-tenant access fail closed.
16. Schedules honor the institution timezone and cannot overlap for the same
    configuration.
17. Restarted workers reconcile abandoned work without duplicate serving
    documents.
18. Existing file/text knowledge workflows remain operational, and existing URL
    sources require no destructive migration.
19. MVP acquisition supports public pages only while preserving a clean future
    boundary for authenticated scraping.
20. Operations documentation covers setup, resource sizing, upgrades, license
    review, monitoring, retry/recovery, backup implications, and rollback.

## Rollout

1. Add control-plane schema, policies, typed repositories, and deterministic
   adapters with Firecrawl mocked.
2. Add the pinned self-hosted Firecrawl stack and production adapter.
3. Implement scraping worker, object storage, URL policy, and scheduler.
4. Add candidate LightRAG workspaces and HTML/PDF ingestion.
5. Add image and isolated Office conversion support.
6. Implement review, promotion, and bulk operations.
7. Add admin configuration, run, result, preview, and diff interfaces.
8. Run isolation, multimodal, end-to-end, load, and recovery suites.
9. Backfill no data automatically; migrate an existing URL source only when an
   admin invokes Rescrape.
10. Enable scheduled configurations gradually per institution and monitor
    acquisition, candidate, GPU, and promotion queues.

Rollback disables new schedule claims and configuration mutations, lets
in-flight atomic work settle, and preserves already serving knowledge. Firecrawl
and candidate components can be stopped without affecting the Gov-Agent query
path.

## References

- [Firecrawl repository](https://github.com/firecrawl/firecrawl)
- [Firecrawl crawl documentation](https://docs.firecrawl.dev/features/crawl)
- [Firecrawl self-hosting documentation](https://docs.firecrawl.dev/contributing/self-host)
- [PPID Bojonegoro news listing](https://ppid.bojonegorokab.go.id/berita)
- [PPID Bojonegoro FAQ](https://ppid.bojonegorokab.go.id/layanan/faq)

