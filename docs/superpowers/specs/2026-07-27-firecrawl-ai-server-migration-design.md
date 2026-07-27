# Firecrawl AI Server Migration Design

**Date:** 2026-07-27
**Status:** Approved for implementation planning

## 1. Objective

Move the production Firecrawl runtime from the platform host to the AI server
while:

- preserving Scrape, Batch Scrape, Map, and Crawl;
- supporting JavaScript-rendered sites through Playwright;
- keeping `platform-scraping-worker` on the platform host;
- reducing the production Firecrawl topology from eight containers to five;
- staying close to the upstream Firecrawl Compose topology;
- exposing Firecrawl only through the existing private SSH tunnel; and
- preventing Docker images and build caches from filling the AI server.

The migration starts with empty Firecrawl queues and internal databases.
Supabase remains the source of truth for scrape configurations, runs,
candidates, revisions, and retry decisions.

## 2. Scope

### In scope

- The production Firecrawl services and their Compose configuration.
- The platform-to-AI-server SSH forwarding for Firecrawl.
- Firecrawl health, release verification, cutover, and rollback.
- A local, test-only Firecrawl topology for deterministic E2E tests.
- Project-scoped Docker artifact inventory, retention, and cleanup.
- Documentation and acceptance evidence affected by the move.

### Out of scope

- Moving `platform-scraping-worker` to the AI server.
- Changing the Supabase scrape schema or Keep/Discard semantics.
- Changing the LightRAG ingestion or Gov-Agent query contracts.
- Adding an egress proxy or host-level outbound firewall.
- Migrating Firecrawl Postgres, Redis, RabbitMQ, or active jobs.
- Optimizing LightRAG, MinerU, or their VLM configuration. Those changes belong
  to a separate AI-pipeline optimization specification.

## 3. Current State

`systems/platform/compose.yml` currently defines eight Firecrawl containers:

1. `firecrawl-api`
2. `firecrawl-worker`
3. `firecrawl-nuq-worker`
4. `firecrawl-playwright`
5. `firecrawl-egress-proxy`
6. `firecrawl-redis`
7. `firecrawl-rabbitmq`
8. `firecrawl-postgres`

The API and workers are split even though the pinned upstream Firecrawl
baseline, commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`, provides the
single-container command:

```text
node dist/src/harness.js --start-docker
```

The corresponding
[upstream Compose file](https://github.com/firecrawl/firecrawl/blob/ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5/docker-compose.yaml)
uses one API/harness service with Playwright, Redis, RabbitMQ, and NUQ Postgres.

The AI server has six CPU cores, 31 GiB RAM, and a 194 GiB root filesystem.
The design-time audit found:

| Category | Used | Reclaimable |
|---|---:|---:|
| Docker images | 74.94 GB | about 25 GB |
| Docker build cache | 44.38 GB | at least 15.39 GB |
| AI-plane release directories | 18 MB | negligible |
| AI-plane runtime data | 7.2 GB | not cleanup scope |

The storage pressure is therefore caused by superseded images and build cache,
not release archives.

## 4. Target Architecture

### 4.1 Platform host

The following responsibilities remain on the platform host:

- `platform-web`;
- `platform-scraping-worker`;
- URL validation and scrape policy;
- scheduling, leasing, retry, and cancellation;
- Firecrawl v2 client calls and polling;
- normalization, checksums, candidate storage, and audit records; and
- Keep, LightRAG ingestion, activation, and Gov-Agent serving.

Production platform Compose no longer owns a Firecrawl runtime, Firecrawl
database volume, Firecrawl networks, or an egress proxy.

### 4.2 AI server

Production Firecrawl runs as five services:

| Service | Responsibility |
|---|---|
| `firecrawl-api` | Firecrawl v2 API and internal workers through the upstream Docker harness |
| `firecrawl-playwright` | Chromium rendering for JavaScript-dependent pages |
| `firecrawl-redis` | cache and rate-limit state |
| `firecrawl-rabbitmq` | harness-internal messaging |
| `firecrawl-postgres` | NUQ job state |

The Firecrawl configuration lives in
`systems/ai-plane/compose.firecrawl.yml` and is included by the primary
AI-plane Compose project. It is packaged and deployed by the existing
`ai-plane-release` workflow.

The implementation must preserve the upstream five-service boundary and the
upstream harness command. Project-specific additions are limited to immutable
image references, health checks, resource limits, loopback binding, secrets,
logging limits, and persistent NUQ Postgres storage.

### 4.3 Connectivity

Only `firecrawl-api` publishes a host port:

```text
127.0.0.1:3002:3002
```

The platform `ai-plane-tunnel` adds:

```text
-L 0.0.0.0:3002:127.0.0.1:3002
```

The production platform services use:

```text
FIRECRAWL_BASE_URL=http://ai-plane-tunnel:3002
```

Redis, RabbitMQ, Postgres, and Playwright publish no host ports. No Firecrawl
port is reachable from the public network.

## 5. Images, Configuration, and Resources

### 5.1 Version policy

The initial behavior baseline remains upstream commit
`ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`, which already contains the chosen
harness topology.

Every production image reference must be immutable. Mutable tags such as
`latest`, `alpine`, or unqualified release tags are forbidden. A Compose
conformance test must reject any Firecrawl service whose effective image lacks
a digest. Upgrades resolve and record new digests in a reviewed change; they do
not resolve tags during deployment.

### 5.2 Runtime configuration

Initial limits preserve the existing workload policy:

```text
CRAWL_CONCURRENT_REQUESTS=4
MAX_CONCURRENT_JOBS=2
BROWSER_POOL_SIZE=2
```

Playwright is enabled through:

```text
PLAYWRIGHT_MICROSERVICE_URL=http://firecrawl-playwright:3000/scrape
```

The API, Playwright, Redis, RabbitMQ, and Postgres receive bounded CPU, memory,
PID, temporary storage, and rotated Docker logs. Firecrawl must not consume all
six AI-server CPU cores, so its combined steady-state concurrency remains
subordinate to LightRAG and document-processing workloads.

### 5.3 Persistence

- Firecrawl Postgres uses AI-plane-managed persistent storage so an ordinary
  restart does not discard in-flight NUQ jobs.
- Redis and RabbitMQ remain ephemeral.
- Firecrawl internal data is not part of required backup or restore.
- Loss of internal state causes affected platform runs to retry; it does not
  remove candidates or active knowledge.

## 6. Security Boundary

There is no egress proxy and no host-level container egress firewall in this
scope. Firecrawl and Playwright have direct outbound internet access.

The accepted controls are:

1. platform validation of scheme, port, hostname, and DNS results before a URL
   is submitted; and
2. Firecrawl's built-in blocklist during fetching and rendering.

`PROXY_SERVER`, proxy credentials, and `DISABLE_BLOCKLIST=true` must not appear
in the production Firecrawl environment.

This choice explicitly accepts residual risk from defects or bypasses in URL
validation and the Firecrawl blocklist, including redirect and DNS-rebinding
classes of failure. The risk is documented rather than silently treated as
network-isolated.

Strong credentials are required for Firecrawl Postgres and Bull queue
administration even though those interfaces are not public.

## 7. Data Flow

1. An administrator creates a Scrape, Batch Scrape, Map, or Crawl
   configuration.
2. The platform validates the target and stores the configuration in
   Supabase.
3. `platform-scraping-worker` claims a run and calls Firecrawl v2 through
   `ai-plane-tunnel:3002`.
4. The Firecrawl harness coordinates work through RabbitMQ, NUQ Postgres, and
   Redis.
5. Pages requiring JavaScript are rendered by Playwright.
6. The platform worker polls the Firecrawl job, normalizes successful
   documents, calculates checksums, and stores candidates.
7. Candidates remain non-serving until Keep, LightRAG ingestion, and activation
   complete.
8. Gov-Agent continues serving previously active knowledge if Firecrawl is
   unavailable.

No platform API or database contract changes as part of this move.

## 8. Failure Handling

| Failure | Required behavior |
|---|---|
| SSH tunnel or Firecrawl unavailable | Stop claiming new work and record a retryable dependency failure |
| Firecrawl job missing after recreate | Start a new Firecrawl attempt under the same platform run, subject to retry limits |
| Playwright timeout or crash | Record a browser dependency failure and apply bounded retry |
| URL rejected by platform or Firecrawl blocklist | Permanent failure; do not retry |
| Partial Firecrawl result | Normalize only successful documents; never activate them without Keep |
| Redis, RabbitMQ, or Postgres state loss | Retry affected platform runs from Supabase |
| Firecrawl outage | Keep existing knowledge and Gov-Agent queries available |

The tunnel's general health must not make the whole platform unavailable solely
because Firecrawl is down. Firecrawl readiness is checked by the scraping
worker and platform health reporting as a distinct dependency.

## 9. Local Development and E2E

Production Firecrawl is remote, but E2E tests must not depend on the AI server.
`systems/platform/compose.firecrawl-e2e.yml` therefore supplies an ephemeral
local version of the same five-service topology plus the deterministic fixture.

The test topology:

- is enabled only by explicit test Compose files and environment gates;
- publishes no production credentials;
- uses the Firecrawl harness rather than separate worker containers;
- lets the Firecrawl containers reach the fixture on a test-only network; and
- is destroyed after the test run.

The existing explicit test-origin exception remains restricted to
`NODE_ENV=test`.

## 10. Release Artifact Policy

### 10.1 Retention

The AI server keeps only the active release. There is no locally retained
previous release.

After a release passes health and smoke verification, the release workflow:

1. records the exact image IDs and digests referenced by the active Compose
   project;
2. removes stopped containers belonging to obsolete AI-plane revisions;
3. removes project-managed image tags and image IDs not present in the active
   inventory;
4. prunes the dedicated AI-plane builder cache;
5. removes every inactive AI-plane release directory; and
6. reports disk usage before deployment, after image acquisition, and after
   cleanup.

Cleanup must be inventory-based and project-scoped. It must not run an
unbounded global prune that could remove another Docker project's artifacts.
Active volumes, bind-mounted data, model files, backups, and the active release
are never cleanup targets.

If a release fails before verification, automatic post-success cleanup does not
run. Operators retain its diagnostic artifacts until the failed deployment is
explicitly abandoned or retried.

### 10.2 Disk preflight

Before image acquisition, the release workflow calculates:

- current free disk;
- the compressed and unpacked size of missing immutable images; and
- the configured post-deployment safety reserve.

The deployment is rejected if the projected free space falls below the greater
of 20 GiB or 10% of the root filesystem. Cleanup of already-obsolete,
project-managed artifacts may run before a second preflight attempt, but it
must follow the same inventory protections.

### 10.3 Rollback consequence

Rollback checks out the previous release commit and pulls its immutable image
digests again. It is slower than a locally cached rollback but avoids permanent
storage growth. Supabase state permits Firecrawl jobs interrupted by rollback
to be retried from a clean internal queue.

## 11. Cutover

1. Package the AI-plane release containing the five-service Firecrawl module.
2. Run disk preflight and acquire the pinned images.
3. Start Firecrawl on the AI server and verify all five services.
4. Confirm `127.0.0.1:3002` responds on the AI server and is not publicly
   reachable.
5. Stop `platform-scraping-worker` so no new run is claimed.
6. Mark active platform runs for safe retry; do not copy internal Firecrawl
   state.
7. Deploy the platform tunnel forwarding and remote
   `FIRECRAWL_BASE_URL`.
8. Verify a fetch-based scrape and a JavaScript-rendered scrape through the
   tunnel.
9. Start `platform-scraping-worker` and requeue eligible interrupted runs.
10. Run the complete acceptance suite.
11. Remove the local production Firecrawl services.
12. After all verification succeeds, run project-scoped active-only artifact
    cleanup and capture the final disk report.

Only one production `platform-scraping-worker` may claim jobs during cutover.

## 12. Rollback

1. Stop `platform-scraping-worker`.
2. Restore the previous platform endpoint and Compose revision.
3. Pull the immutable images required by that revision.
4. Start the previous Firecrawl topology.
5. Verify health and a representative scrape.
6. Restart `platform-scraping-worker`.
7. Requeue eligible interrupted platform runs.

Rollback does not delete Supabase candidates, revisions, storage objects, or
LightRAG knowledge. The active knowledge-serving path remains available
throughout.

## 13. Verification and Acceptance

### Static and unit checks

- Production AI-plane Compose defines exactly five Firecrawl services in
  addition to the existing AI-plane services.
- `firecrawl-api` uses `harness.js --start-docker`.
- Every effective Firecrawl image is pinned by digest.
- Only `127.0.0.1:3002` is published on the AI server.
- No proxy environment or disabled blocklist exists.
- Production platform Compose contains no local Firecrawl runtime.
- The tunnel forwards port 3002.
- Platform Firecrawl clients use `http://ai-plane-tunnel:3002`.
- Cleanup target resolution cannot select active images, volumes, data
  directories, or unrelated Docker projects.

### E2E checks

- Scrape, Batch Scrape, Map, and Crawl pass against the local fixture.
- A fixture whose content appears only after JavaScript execution proves the
  Playwright path.
- Candidate content cannot serve before Keep.
- Keep, LightRAG activation, Knowledge display, and Gov-Agent retrieval still
  pass.
- API and Playwright interruption produce bounded retryable failures.
- Existing active knowledge remains queryable during Firecrawl failure.

### Remote release checks

- All five Firecrawl services are healthy.
- Firecrawl responds through the platform tunnel.
- Port 3002 is loopback-only on the AI server and externally unreachable.
- A normal page and a JavaScript-rendered page both succeed.
- A blocked private or loopback target is rejected.
- Disk reports are recorded at all three release stages.
- Only the active release and its image inventory remain after successful
  cleanup.

The migration is complete only when all checks pass and rollback has been
smoke-tested.

## 14. Documentation Updates

Implementation updates:

- `README.md` startup and topology guidance;
- `docs/operations/firecrawl-admin-scraping.md`;
- `docs/quality/firecrawl-admin-scraping-acceptance.md`;
- AI-plane release and recovery instructions; and
- environment examples for both the platform and AI server.

Documentation must state that Firecrawl has direct outbound access and that URL
validation plus the Firecrawl blocklist are the accepted controls.
