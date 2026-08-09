# Firecrawl Admin Scraping — Operations Runbook

## 1. Environment Ownership

| Component | Owner | Location |
|---|---|---|
| `platform-scraping-worker` | Platform production | `systems/platform/compose.yml` (worker profile) |
| Firecrawl module (5 services) | AI-plane operator | `systems/ai-plane/compose.firecrawl.yml` |
| AI-plane Tailscale egress (`ai-plane-tunnel`) | Platform production | `systems/platform/compose.yml` |
| E2E test stack | Development | `systems/platform/compose.firecrawl-e2e.yml` |

**Platform production** owns the control-plane side: worker process, Supabase
state, scheduler, candidate/revision lifecycle, and the private Tailscale egress
proxy that forwards `ai-plane-tunnel:3002` to the AI server.

**AI-plane operator** owns the Firecrawl data plane: five Docker services running
on the AI server, digest-pinned images, persistent Postgres volume, and all
internal networking. Only loopback port 3002 is published on the AI server.

## 1.1 Owner and collaborator connectivity

The owner deploys the standalone AI-server Tailscale project through the
operator-only SSH configuration:

```bash
scripts/ai-plane-tailscale install
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml logs -f tailscale'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale status'
ssh ai-server 'docker compose -f ~/gemastik-tailscale/compose.yml exec -T tailscale tailscale serve status --json'
```

Share only this node. Grant the collaborator's actual email only TCP `19621`,
`3002`, and `11434`; exclude `22` and add no tag, subnet route, exit-node,
SSH, or Funnel capability. Operator SSH is never mounted into aggregate
containers or distributed to collaborators.

On each collaborator checkout:

```bash
cd /path/to/gemastik
cp .env.example .env
# Set AI_SERVER_TAILSCALE_FQDN to the shared node's .ts.net FQDN.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env
# Complete the printed browser login and accept the machine share.
./scripts/tailscale-bootstrap --compose-file compose.yml --env-file .env

# Local development: rebuild development targets before starting the client.
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d --build --wait
```

Missing authentication, a revoked share, or a missing Grant leaves
`ai-plane-tunnel` unhealthy with no public or Cloudflare fallback. Restart and
rollback must preserve the named Tailscale state volume.

## 2. Digest Upgrade Workflow

All Firecrawl images are pinned by SHA256 digest in
`systems/ai-plane/compose.firecrawl.yml`:

| Service | Image |
|---|---|
| `firecrawl-api` | `ghcr.io/firecrawl/firecrawl@sha256:474947...` |
| `firecrawl-playwright` | `ghcr.io/firecrawl/playwright-service@sha256:bd504...` |
| `firecrawl-redis` | `redis@sha256:0302cc...` |
| `firecrawl-rabbitmq` | `rabbitmq@sha256:85908a...` |
| `firecrawl-postgres` | `postgres@sha256:589f3b...` |

Digest sizes are resolved via `docker manifest inspect` on each image. The
`images.lock.json` records the uncompressed size of every layer to detect
unexpected size changes during upgrades (e.g. a compromised base image
ballooning by more than 10%).

**Upgrade checklist:**

1. Update digest in `compose.firecrawl.yml` for each changed service
2. Update `images.lock.json` with new digests and sizes
3. Run adapter contract fixtures: `npm test -- tests/contract/firecrawl-adapter.test.ts`
4. Run URL policy and blocklist tests: `npm test -- tests/unit/web-scrape-url-policy.test.ts`
5. Run local E2E: `systems/platform/scripts/firecrawl-e2e`
6. Package and deploy: `scripts/ai-plane-release package --output /tmp/ai-plane-release.tar && scripts/ai-plane-release deploy /tmp/ai-plane-release.tar`
7. Run remote verification: `scripts/ai-plane-release verify`
8. Verify no regressions: `npm run verify`

## 3. Five-Service Resource Table

| Service | CPU | RAM | Disk | PIDs | Replicas |
|---|---|---|---|---|---|
| `firecrawl-api` | 2.0 | 4g | tmpfs 256m | 512 | 1 |
| `firecrawl-playwright` | 1.5 | 2g | tmpfs 1g | 512 | 1 |
| `firecrawl-redis` | 0.25 | 256m | tmpfs 256m | 128 | 1 |
| `firecrawl-rabbitmq` | 0.5 | 512m | tmpfs 512m | 256 | 1 |
| `firecrawl-postgres` | 0.5 | 1g | persistent volume | 256 | 1 |
| `platform-scraping-worker` | (host) | (host) | — | — | 1 (worker profile) |

Total AI-plane Firecrawl allocation: 4.75 CPUs, 8 GiB RAM (approx. 20 GiB
including overhead and headroom).

## 4. Direct Outbound Residual Risk

Firecrawl now connects **directly** to target origins — there is no egress proxy.
The accepted controls are:

| Risk | Control |
|---|---|
| SSRF to private addresses | URL validation rejects RFC1918, link-local, loopback, multicast, and `169.254.169.254`. DNS-pinned resolution at fetch time. |
| DNS rebinding | `assertUrlAllowed` called per-redirect; hostname re-resolved on each hop. |
| Firecrawl blocklist | Firecrawl's built-in URL blocklist is enabled and maintained. |
| Data exfiltration | Firecrawl API only returns scraped content; no callback/custom-endpoint support in the pinned commit. |
| Network ACL | AI-server host firewall restricts outbound to ports 80/443 only. |

The removed egress proxy eliminated the following controls:
- Private-address filtering at the proxy layer (now done by URL validation in the worker)
- Per-tunnel byte limits (now enforced at the document level)
- Hostname-to-IP pinning at the proxy (still done by the worker's DNS resolution)
- Tunnel-level DNS resolution (now uses container DNS)

These gaps are accepted because the worker's URL validation and Firecrawl's
blocklist provide defense-in-depth at the application layer.

## 5. Health / Readiness and Worker Claim Behavior

### AI-plane Firecrawl health

Each service has a Docker healthcheck:

| Service | Healthcheck | Interval |
|---|---|---|
| `firecrawl-api` | `GET /` (HTTP 200) | 10s |
| `firecrawl-playwright` | `GET /health` (HTTP 200) | 10s |
| `firecrawl-redis` | `redis-cli ping` | 10s |
| `firecrawl-rabbitmq` | `rabbitmq-diagnostics check_running` | 10s |
| `firecrawl-postgres` | `pg_isready -U firecrawl -d firecrawl` | 10s |

### Worker claim behavior

The `platform-scraping-worker` polls the `web_scrape_runs` table every 1 second.
Before claiming a run, the worker checks:

1. The tunnel is reachable: `http://ai-plane-tunnel:3002/` responds
2. The run is not already leased (lease TTL 90s, renewal every 30s)
3. The institution's concurrency limit is not exceeded

If the Firecrawl API is unreachable, the worker logs `FIRECRAWL_UNAVAILABLE`
and retries with exponential backoff. Runs remain in `pending` state until the
worker successfully claims them.

**Pre-claim readiness:** The worker verifies Firecrawl health before claiming
a run. This prevents runs from being claimed when the AI-server Firecrawl
module is unhealthy.

**Missing-job recovery:** If a worker loses its lease (e.g. container restart),
the run remains in `running` state with an expired lease. A configurable
recovery interval (default 60s) allows another worker instance to claim the
orphaned run. The new worker checks the Firecrawl job status and either
resumes or restarts the scrape.

## 6. Local E2E Startup / Automatic Teardown

The E2E stack starts an isolated Firecrawl with fixture server, Playwright,
Redis, RabbitMQ, and Postgres for development testing:

```bash
systems/platform/scripts/firecrawl-e2e
```

This script:
1. Starts `firecrawl-fixture`, `platform-scraping-worker`, `platform-knowledge-worker`,
   and all Firecrawl infrastructure via `compose.firecrawl-e2e.yml`
2. Runs the E2E test suite against the local stack
3. Tears down all containers and networks automatically

The E2E stack does **not** use the AI-plane tunnel — it runs entirely on the
development machine with isolated networks.

**No persistent state:** The E2E Postgres volume is ephemeral and destroyed
on teardown.

## 7. Release Preflight and Disk Reports

Before every cutover, collect three disk reports:

### Preflight (before touching production)

```bash
docker system df
df -h /var/lib/docker
docker ps --format '{{.ID}} {{.Image}} {{.Names}} {{.Status}}'
```

### Pre-removal (before stopping old Firecrawl)

```bash
docker inspect $(docker ps -f name=firecrawl -q) --format \
  '{{.Id}} {{.Config.Image}} {{.NetworkSettings.Networks}}' > /tmp/firecrawl-evidence/pre-removal-containers.txt
docker images --digests --filter reference='*firecrawl*' > /tmp/firecrawl-evidence/pre-removal-images.txt
docker volume ls -f name=firecrawl > /tmp/firecrawl-evidence/pre-removal-volumes.txt
```

### Post-cleanup

```bash
docker system df > /tmp/firecrawl-evidence/post-cleanup-disk.txt
docker images --digests --filter reference='*firecrawl*' > /tmp/firecrawl-evidence/post-cleanup-images.txt
```

## 8. Project-Scoped Cleanup

AI-plane project-scoped cleanup removes only the release-specific artifacts:

```bash
scripts/ai-plane-release cleanup
```

This removes:
- Stopped Firecrawl containers (from the previous platform-host deployment)
- Unused Firecrawl images
- Orphaned networks matching `platform_firecrawl-*`

**Never removed:**
- AI-plane Firecrawl Postgres volume (`ai-plane_firecrawl-postgres`)
- Data from other Docker Compose projects
- Platform Supabase data (runs, configs, candidates, revisions)

Explicit failed-release abandonment:

```bash
scripts/ai-plane-release abandon 0123456789abcdef0123456789abcdef01234567
```

This removes a failed release candidate directory without affecting the active
release.

## 9. Step-by-Step Cutover

**Prerequisites:**
- `PREVIOUS_PLATFORM_COMMIT` resolves to the currently deployed 40-character commit
- One platform-scraping-worker is stopped (prevent new runs)

**Cutover order:**

```text
1. Package AI-plane release
   → scripts/ai-plane-release package --output /tmp/ai-plane-release.tar

2. Disk preflight / acquire
   → Collect preflight disk report (§7)
   → Capture old platform Firecrawl container IDs, image IDs/repo digests,
     network IDs, and Postgres volume name in evidence directory
   → Stop but retain those objects
   → Record NUQ queued/active counts from AI-plane Postgres (expect zero)

3. Start five AI-plane Firecrawl services
   → scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
   → docker compose -f systems/ai-plane/compose.firecrawl.yml up -d

4. Verify loopback / private exposure
   → Confirm port 3002 is listening on 127.0.0.1 only
   → sudo ss -ltnp | rg ':3002'  → expected: 127.0.0.1:3002

5. Stop platform scraping worker
   → docker compose --profile worker stop platform-scraping-worker

6. Prepare Supabase retries
   → Ensure any interrupted runs can be retried (no permanent failure state)

7. Deploy tunnel endpoint
   → docker compose up -d ai-plane-tunnel
   → Verify tunnel forwards: docker compose exec ai-plane-tunnel nc -z 127.0.0.1 19621

8. Tunnel fetch / JavaScript smoke
   → curl http://ai-plane-tunnel:3002/  → expect HTTP 200
   → Run JS smoke: node -e "fetch('http://ai-plane-tunnel:3002/').then(r=>console.log(r.ok))"

9. Start exactly one scraping worker
   → docker compose --profile worker up -d platform-scraping-worker

10. Resume eligible runs
    → Reset interrupted runs to 'pending' state
    → Worker picks them up on next poll cycle

11. Full acceptance suite
    → scripts/verify-firecrawl-migration --evidence-dir /tmp/firecrawl-evidence

12. Remove retained platform-host Firecrawl objects
    → Remove stopped containers, images, networks, and Postgres volume
      (only after acceptance and rollback smoke both pass)

13. AI project-scoped cleanup
    → scripts/ai-plane-release cleanup
    → Collect post-cleanup disk report
```

## 10. Pull-Based Rollback

**Rollback smoke (seven explicit actions):**

```text
1. Stop scraping worker
   → docker compose --profile worker stop platform-scraping-worker

2. Restore PREVIOUS_PLATFORM_COMMIT and local endpoint
   → git checkout PREVIOUS_PLATFORM_COMMIT -- systems/platform/

3. Pull/rebuild that revision's recorded images
   → docker compose -f systems/platform/compose.yml build firecrawl-*

4. Start old Firecrawl topology
   → docker compose -f systems/platform/compose.yml up -d firecrawl-*

5. Verify health and representative scrape
   → Check all Firecrawl health endpoints
   → Run a single representative scrape via the worker

6. Start exactly one scraping worker
   → docker compose --profile worker up -d platform-scraping-worker

7. Requeue eligible interrupted platform runs
   → Reset runs interrupted by cutover to 'pending'
```

After rollback smoke passes, redeploy the migration release and rerun remote
verification. Only then remove the recorded stopped platform Firecrawl
containers, `platform_firecrawl_postgres` volume, and unused
`platform_firecrawl-*` networks — after revalidating that none is running or
mounted. This one-time acceptance-gated removal is separate from the AI-plane
artifact cleanup, whose volume exclusion remains absolute.

## 11. No-Backup Implications

| System | Backed up? | Notes |
|---|---|---|
| AI-plane Firecrawl Postgres | No | Queue/job state is not durable. Active scrapes fail on data loss; platform retries from Supabase state. |
| AI-plane Firecrawl Redis | No (tmpfs) | Rate-limit state, job progress. Loss causes temporary congestion. |
| AI-plane Firecrawl RabbitMQ | No (tmpfs) | Job message queue. Loss drops pending jobs; platform detects via Firecrawl API polling. |
| Supabase (control plane) | Yes | All scrape configs, runs, candidates, revisions, and knowledge source state. |
| Object storage (web-scrape-files) | Yes | Raw and normalized content files in Supabase Storage. |
| AI-plane LightRAG data | Yes | Kept candidates' embeddings and document storage. |
| `platform-scraping-worker` state | No | Stateless; run state is in Supabase. |

**No export, import, copy, or mount** of the platform-host Firecrawl Postgres,
Redis, or RabbitMQ state into the AI server. The AI server starts with empty
NUQ tables (queued/active counts verified zero before first smoke request).

## 12. Recovery Procedures

### Tailscale egress loss

```bash
# Restart the egress proxy without deleting its identity state.
docker compose -f compose.yml --env-file .env restart ai-plane-tunnel
docker compose -f compose.yml --env-file .env ps ai-plane-tunnel

# Verify application traffic through the unchanged internal URL.
curl -f http://ai-plane-tunnel:3002/ || echo "API unreachable"
```

### Firecrawl API unhealthy

```bash
# Check API health via tunnel
curl -f http://ai-plane-tunnel:3002/ || echo "API unreachable"

# SSH to AI server and check container
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml ps"

# Restart API
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml restart firecrawl-api"
```

### Playwright unhealthy

```bash
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml restart firecrawl-playwright"

# Check memory
ssh ai-server "docker stats firecrawl-playwright --no-stream"
```

### Redis loss

Redis is tmpfs-backed. Restart recreates empty state:

```bash
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml restart firecrawl-redis"
```

Effect: Rate-limit counters reset, job progress cache cleared. No data loss.

### RabbitMQ loss

RabbitMQ is tmpfs-backed. Restart recreates empty state:

```bash
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml restart firecrawl-rabbitmq"
```

Effect: Pending job messages dropped. Platform detects via Firecrawl API
polling and retries interrupted runs.

### Postgres loss

Postgres uses a persistent volume. Recovery from backup:

```bash
# Stop Firecrawl API
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml stop firecrawl-api"

# Restore from latest backup
ssh ai-server "gunzip -c /backups/firecrawl-postgres/latest.sql.gz | docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml exec -T firecrawl-postgres psql -U firecrawl"

# Restart
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml start firecrawl-api"
```

If no backup exists, Firecrawl internal state is lost. Active scrapes fail;
platform retries from Supabase state. Recreate Firecrawl Postgres volume:

```bash
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml down -v firecrawl-postgres"
ssh ai-server "docker compose -f ~/gemastik-ai-plane/current/systems/ai-plane/compose.firecrawl.yml up -d firecrawl-postgres"
```

## 13. Scrape Job operations

The following sections supersede the configuration-run-candidate model described
in §1–§12. Scrape Jobs are now the only user-facing execution aggregate; there
are no reusable configurations, schedules, recurring jobs, or Batch Scrape
operations.

### 13.1 Scrape Job versus Knowledge Item responsibilities

Two separate domains exist:

| Domain | Owns | Lifecycle actions |
|---|---|---|
| Scrape Job | one operation (`scrape`, `crawl`, or `map`), a retained `source_url`, temporary request options, execution attempts, acquired results, review decisions, aggregate progress, and links to Knowledge Items | Create, Retry, Cancel, Fail, Review, Delete |
| Knowledge Item | only successfully reviewed and indexed content; indexed-but-not-serving and serving states | Publish, Unpublish |

A Scrape Job never creates a reusable configuration. A Knowledge Item never
shows job actions (Retry, Cancel, Fail, Review) and never returns to Scrape
Jobs. A Map job never creates a Knowledge Item directly; its selected URLs
become the `source_url` identity of newly created Scrape Jobs.

### 13.2 Routes and actions

**Scrape Jobs UI** (React, responsive two-panel):

- `/workspace/[institutionSlug]/knowledge/web-scraping` — operation launcher
  (Scrape/Crawl/Map) and paginated job collection.
- `/workspace/[institutionSlug]/knowledge/web-scraping/jobs/[jobId]` — attempt
  history, aggregate state, result tabs, per-result review, and valid job actions.

Legacy routes redirect to the base route:

- `/knowledge/web-scraping/new`
- `/knowledge/web-scraping/runs`
- `/knowledge/web-scraping/results`
- `/knowledge/web-scraping/runs/[runId]`

**Scrape Jobs same-origin API** (all mutations require an idempotency key):

```text
POST   /api/workspaces/[institutionSlug]/scrape-jobs
GET    /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]
POST   /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/retry
POST   /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/cancel
POST   /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/fail
DELETE /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]
POST   /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/review
POST   /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]/selections
```

`GET /api/workspaces/[institutionSlug]/scrape-jobs/[jobId]` returns the safe
detail envelope by default; with validated `resultId` and `artifact` query
parameters the same handler serves one sanitized/stored result artifact or a
generated result-only JSON export. No artifact is ever served on a separate
public route.

**Knowledge Items UI and API**:

- `/workspace/[institutionSlug]/knowledge` — collection with
  Published/Unpublished filtering.
- `/workspace/[institutionSlug]/knowledge/[sourceId]` — provenance and content
  preview plus the one valid publication action.
- `POST /api/workspaces/[institutionSlug]/knowledge/[sourceId]/publish`
- `POST /api/workspaces/[institutionSlug]/knowledge/[sourceId]/unpublish`

**Actions by job state:**

| State | Available actions |
|---|---|
| `queued`, `scraping`, `retrying` | Cancel |
| `needs_review` | Review, Fail |
| `failed`, `cancelled` | Retry, Delete |
| `indexing`, `purging` | none |
| `completed` | Open Knowledge Items |

### 13.3 Same-origin browser boundary and server-owned settings

All browser traffic stays on authenticated, same-origin Next.js endpoints. The
browser never talks to Firecrawl, the tunnel, Storage, or LightRAG directly:

- Firecrawl base URL, Firecrawl credentials, the tunnel address, storage keys,
  LightRAG workspaces, and all internal identifiers are derived server-side.
- Delay, concurrency, worker retry count, polling cadence, timeouts, depth,
  limits, and allowed-subdomain scope are server-owned policy. UI validation
  mirrors the server policy, and the server clamps retained legacy options down
  to current limits before invocation — never expands them.
- The React client polls the job detail endpoint with bounded backoff while a
  job is active, pausing while the document is hidden. There is no WebSocket,
  SSE service, or additional process.
- Every management page and mutation requires institution-admin authorization;
  institution, actor, target agent, and serving scope are derived server-side.

### 13.4 Option retention and permanent purge

The full request exists in exactly one place: `web_scrape_jobs.request_options`.
Attempts, results, audit events, structured logs, browser storage, API
responses, exports, and result artifacts never copy it. `source_url` is retained
as identity and provenance after purge.

**Retention rules:**

- Failed and cancelled jobs retain `request_options` so Retry needs one click.
  Options remain until a later attempt completes the purge path or an
  administrator deletes the job.
- A successful Scrape/Crawl job reaches `purging` only when at least one result
  is indexed and every other result is indexed or explicitly rejected. It
  reaches `completed` only after `request_options` is `NULL` and
  `options_purged_at` is set.
- **All-rejected Scrape/Crawl:** a job whose results are all explicitly
  rejected (and none indexed) retains options in `failed` until Retry or Delete.
- **Map:** options are purged immediately after discoveries are durably
  persisted. A failed or cancelled Map job retains options for Retry.
- Deleting a failed/cancelled job removes options and non-promoted artifacts; it
  never deletes an existing Knowledge Item.

**Purge operation** locks the job, verifies eligibility, sets `request_options`
to `NULL`, clears every legacy `config_snapshot`, removes any remaining
ephemeral configuration record, scrubs the option-derived creation idempotency
checksum, stamps `options_purged_at`, and advances `purging` → `completed`. If
purge fails the job stays in `purging` and the worker retries the idempotent
cleanup; the UI never reports completion early.

### 13.5 Stuck acquisition, indexing, and purge recovery

| Watch | Signal | Recovery |
|---|---|---|
| Stuck active job (queued/scraping/retrying) | `web_scrape_jobs_total{state}` plateaus or exceeds SLA; `web_scrape_state_duration_seconds` counter | Confirm worker heartbeat and Firecrawl health (§5, §12); check lease ownership; retry the idempotent claim or reset the lease |
| Stuck in `indexing` | `web_scrape_state_duration_seconds{state="indexing"}`; job does not advance | Index failure leaves the result retryable and never materializes a visible Knowledge Item; re-run approval or Retry |
| Stuck in `purging` | `web_scrape_purge_retries_total` climbing; job not `completed` | Worker retries the idempotent purge; verify no legacy `config_snapshot` or ephemeral config blocks the constraint |
| Failed/cancelled with options retained | job `failed`/`cancelled`, `request_options` retained | Retry (revalidates URL and options against current policy) or Delete |

Worker lease claims, renewals, and orphan recovery behave as in §5; the worker
now claims job-owned attempts (including indexing and purge work) rather than
configuration-owned runs.

### 13.6 Safe errors, cancellation, Retry, review

- **Safe errors:** failures expose a stable error code and a bounded summary;
  upstream Firecrawl payloads are never returned to the browser.
- **Cancellation:** records intent first (`cancel_requested_at`), then cancels
  the internal Firecrawl job where supported; a cancelled job remains
  retryable.
- **Retry:** creates a new attempt under the same job; the administrator never
  re-enters options. Duplicate Retry requests converge on one active attempt.
  Retry processes failed or missing canonical URLs and deduplicates successful
  results by canonical URL and normalized checksum.
- **Review:** approve/reject is a bounded batch per acquired Scrape/Crawl
  result. Job-level Fail marks remaining unreviewed results failed and
  retryable; only an explicit per-result Reject is terminal and non-retryable.
- **Publication:** approving a result stages and indexes a Knowledge Item as
  Unpublished without serving it; the item becomes visible only after isolated
  indexing succeeds.

## 14. Knowledge Item operations

### 14.1 Publish recovery

Publish is idempotent and two-phase: mark the item publishing, activate the
indexed revision for the institution's serving scope, then commit the database
state. The item becomes Published only after both systems succeed. An
interrupted activation is repaired or safely retried (reconciliation) without
exposing a partially published item; a replay returns the recorded outcome
instead of re-executing.

### 14.2 Unpublish reconciliation

Unpublish is the inverse idempotent two-phase operation: remove the active
serving mappings, commit the item Unpublished, and preserve the source,
revision, stored artifacts, and indexed content required for later publication.
An interrupted unpublication preserves the prior Published state and is
repaired by the reconciliation retry. Unpublishing never deletes or returns the
item to Scrape Jobs.

### 14.3 Metrics and alerts

Named Prometheus metric families emitted by the platform:

- `web_scrape_jobs_total{operation,state}` — jobs by operation and state.
- `web_scrape_results_total{operation,state}` — results reviewed (indexed /
  rejected) and worker-driven result transitions.
- `web_scrape_attempt_duration_seconds{operation,outcome}` — attempt duration
  and outcome.
- `web_scrape_state_duration_seconds{state}` — state residency counter.
- `web_scrape_purge_retries_total{operation}` — purge retry count.
- `knowledge_publication_total{action,outcome}` — Publish/Unpublish success and
  failure.

Audit actions (identifiers plus bounded allowlisted metadata only):

- `web_scrape.job_created`, `web_scrape.job_transitioned`,
  `web_scrape.result_reviewed`, `web_scrape.job_retried`,
  `web_scrape.job_cancelled`, `web_scrape.job_failed`, `web_scrape.job_deleted`,
  `web_scrape.options_purged`, `knowledge.published`, `knowledge.unpublished`.

Suggested alerts: jobs stuck in `queued`/`scraping`/`retrying` beyond SLA, jobs
stuck in `indexing`, jobs stuck in `purging`, `knowledge_publication_total`
failure rate, and `web_scrape_purge_retries_total` growth.

## 15. Owner-scoped Knowledge cutover

Web Scraping and Knowledge are owned by a Knowledge Space: one Platform Space
and one Space per institution that first manages a resource. The cutover is
maintenance-first, destructive, and has no backup, backfill, tenant fallback,
or rollback phase. Follow [Global Knowledge Space Cutover](./global-knowledge-space-cutover.md)
for the exact phase commands and activation gates.

The supported command is `npm run resources:cutover`; it records the
maintenance checkpoint, purges owned remote documents, Storage objects, and
database rows, verifies the owner-scoped schema, runs synthetic smoke, and
activates only after every phase succeeds. An ambiguous remote deletion,
active lease, non-empty bucket, failed audit guard, or active-code scan match
leaves management in maintenance. The reindex-lightrag script was removed with
the cutover: reindex campaigns were global-era and their begin RPC was dropped.

### Owner-scoped scraping behavior

- Every scrape job, run, item, result artifact, map selection, and idempotency
  key belongs to one Knowledge Space (`knowledge_space_id`) and inherits it
  from the creating context. Promotion keeps the candidate/job Space.
- Storage prefixes are owner-preserving: `web-scrape-files/platform/...` or
  `web-scrape-files/{institutionId}/...`. Legacy `global/` prefixes are only
  deleted by the cutover.
- Workspace scrapes resolve the institution's Space and never cross into a
  Platform-owned or another institution's job. Platform can manage every Space.
- Disabling an institution removes its jobs, attempts, artifacts, and workers
  from the runtime; reactivating an active institution restores eligibility.


## 16. Acceptance evidence

Full evidence lives in
[Firecrawl Admin Scraping — Acceptance Evidence Matrix](../../quality/firecrawl-admin-scraping-acceptance.md).
The 15-criterion release matrix and its recorded command output are maintained
there.
