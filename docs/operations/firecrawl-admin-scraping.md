# Firecrawl Admin Scraping — Operations Runbook

## 1. Environment variables

| Variable | Description | Default | Scope |
|---|---|---|---|
| `FIRECRAWL_BASE_URL` | Internal Firecrawl API URL (must resolve to `firecrawl-api` hostname) | `http://firecrawl-api:3002` | scraping-worker |
| `FIRECRAWL_POSTGRES_PASSWORD` | Postgres password for Firecrawl database. Generate with `openssl rand -base64 32` (minimum 32 chars) | — | firecrawl-postgres, firecrawl-api |
| `FIRECRAWL_CRAWL_CONCURRENCY` | Max concurrent HTTP requests from Firecrawl to target origin | `4` | firecrawl-api |
| `FIRECRAWL_MAX_CONCURRENT_JOBS` | Max Firecrawl jobs processed simultaneously | `2` | firecrawl-api |
| `FIRECRAWL_BROWSER_POOL_SIZE` | Playwright browser instances in pool | `2` | firecrawl-api |
| `SCRAPING_GLOBAL_CONCURRENCY` | Max concurrent scrape runs across all institutions (1-16) | `2` | scraping-worker |
| `SCRAPING_INSTITUTION_CONCURRENCY` | Max concurrent scrape runs per institution (1-4) | `1` | scraping-worker |
| `SCRAPING_EGRESS_PROXY_HOST` | Egress proxy listen address | `0.0.0.0` | scraping-egress-proxy |
| `SCRAPING_EGRESS_PROXY_PORT` | Egress proxy listen port (1024-65535) | `3128` | scraping-egress-proxy |
| `SCRAPING_EGRESS_CONNECT_TIMEOUT_MS` | Connect timeout for outbound tunnels (1000-60000) | `10000` | scraping-egress-proxy |
| `SCRAPING_EGRESS_IDLE_TIMEOUT_MS` | Idle timeout for tunnel sockets (5000-120000) | `30000` | scraping-egress-proxy |
| `SCRAPING_EGRESS_MAX_TUNNEL_BYTES` | Max bytes transferred through a single tunnel (1MiB-1GiB) | `104857600` | scraping-egress-proxy |
| `FIRECRAWL_TEST_FIXTURE_ORIGIN` | Allowed fixture origin for E2E tests. Only honored when `NODE_ENV=test` | none | scraping-egress-proxy |

**Secret generation:**
```bash
FIRECRAWL_POSTGRES_PASSWORD=$(openssl rand -base64 32)
# Then set in .env and deploy
```

## 2. Firecrawl build and upgrade

**Pinned commit:** `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5` (tag `v2.11.0`).

`upstream.lock.json` format (`systems/platform/firecrawl/upstream.lock.json`):
```json
{
  "repository": "https://github.com/firecrawl/firecrawl",
  "tag": "v2.11.0",
  "commit": "ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5",
  "license": "AGPL-3.0",
  "reviewedAt": "2026-07-25",
  "localModifications": false
}
```

**Upgrade checklist:**
1. Pin new commit in `compose.yml` (all 4 `context:` entries and dockerfiles)
2. Update `upstream.lock.json` with new tag/commit/review date
3. Run adapter contract fixtures against new version: `npm test -- tests/contract/firecrawl-adapter.test.ts`
4. Run SSRF/egress policy tests: `npm test -- tests/unit/web-scrape-url-policy.test.ts tests/unit/web-scrape-egress-policy.test.ts`
5. Run E2E scraping suite: `RUN_FIRECRAWL_E2E=true npm run test:e2e -- tests/e2e/web-scraping.spec.ts`
6. Run recovery integration tests: `npm test -- tests/integration/web-scrape-control-plane.test.ts`
7. Verify no regressions: `npm test`
8. Compare AGPL-3.0 diff from upstream and review any new AGPL obligations

## 3. AGPL-3.0 review checklist

- [ ] **Deployment:** Firecrawl runs as internal-only Docker containers; no public-facing API exposure of the modified AGPL code
- [ ] **Network use:** Firecrawl services are on `firecrawl-backend` and `platform-scraping` internal bridge networks; only the egress proxy has outbound connectivity via `firecrawl-egress`
- [ ] **Distribution:** No binary/source distribution of Firecrawl to third parties; used solely as internal infrastructure
- [ ] **Local modifications:** `"localModifications": false` in `upstream.lock.json`. If modifications are required, update the field and ensure modified source is available to users per AGPL-3.0 §13

## 4. Resource sizing

| Service | CPU | RAM | Disk | PIDs | Replicas |
|---|---|---|---|---|---|
| `firecrawl-api` | 1.0 | 512m | tmpfs 128m | 256 | 1 |
| `firecrawl-worker` | 1.0 | 512m | tmpfs 128m | 256 | 1 |
| `firecrawl-nuq-worker` | 1.0 | 512m | tmpfs 128m | 256 | 1 |
| `firecrawl-playwright` | 2.0 | 1g | tmpfs 256m | 512 | 1 |
| `firecrawl-egress-proxy` | 0.5 | 128m | tmpfs 16m | 128 | 1 |
| `firecrawl-redis` | 0.5 | 256m | tmpfs/data 256m | 128 | 1 |
| `firecrawl-rabbitmq` | 1.0 | 512m | tmpfs 512m | 256 | 1 |
| `firecrawl-postgres` | 1.0 | 1g | persistent volume | 256 | 1 |
| `platform-scraping-worker` | (host) | (host) | — | — | 1 (worker profile) |

**Concurrency knobs:**
- `FIRECRAWL_CRAWL_CONCURRENCY` — Firecrawl HTTP concurrency per job
- `FIRECRAWL_MAX_CONCURRENT_JOBS` — Firecrawl job-level parallelism
- `FIRECRAWL_BROWSER_POOL_SIZE` — Playwright headless browser count
- `SCRAPING_GLOBAL_CONCURRENCY` — Platform-level scrape run parallelism
- `SCRAPING_INSTITUTION_CONCURRENCY` — Per-institution throttle

## 5. Network topology

```
platform-scraping (internal bridge):
  - platform-scraping-worker → firecrawl-api:3002

firecrawl-backend (internal bridge):
  - firecrawl-api:3002
  - firecrawl-worker
  - firecrawl-nuq-worker
  - firecrawl-playwright:3000
  - firecrawl-egress-proxy:3128
  - firecrawl-redis:6379
  - firecrawl-rabbitmq:5672
  - firecrawl-postgres:5432

firecrawl-egress (bridge, attachable):
  - firecrawl-egress-proxy:3128 → outbound internet
  - firecrawl-playwright → proxy
```

**Port verification:**
```bash
# Verify Firecrawl API responds
docker compose exec firecrawl-api wget -qO- http://127.0.0.1:3002/health

# Verify Redis
docker compose exec firecrawl-redis redis-cli ping

# Verify Postgres
docker compose exec firecrawl-postgres pg_isready -U firecrawl

# Verify RabbitMQ
docker compose exec firecrawl-rabbitmq rabbitmq-diagnostics check_port_connectivity

# Verify egress proxy
docker compose exec firecrawl-egress-proxy nc -z 127.0.0.1 3128

# Verify Playwright
docker compose exec firecrawl-playwright wget -qO- http://127.0.0.1:3000/health

# Verify scraping worker is connected to Firecrawl
docker compose logs platform-scraping-worker | tail -20
```

## 6. Scheduler management

Schedules are managed through `web_scrape_configs` state transitions.

**States:** `active` → `paused` → `disabled`

- **Enable:** Set state to `active`. Worker will pick up due schedules on next poll cycle (1s).
- **Pause:** Set state to `paused`. Existing runs continue; no new scheduled runs are enqueued.
- **Disable:** Set state to `disabled`. Existing runs continue; no new runs enqueued. Config cannot trigger runs until re-enabled.

**Minimum interval:** 15 minutes between consecutive triggers. Configs violating this at creation receive `WEB_SCRAPE_SCHEDULE_TOO_FREQUENT`. Enforced in `schedule.ts` by comparing consecutive cron expansion results.

**Timezone handling:** Timezone is stored per-config. Cron expressions are evaluated client-side during config creation and worker-side during schedule polling using `cron-parser` with the configured `tz` value. The worker's system clock must be NTP-synchronized.

## 7. Queue, lease, retry behavior

**Lease TTL:** 90 seconds (`LEASE_SECONDS = 90` in `scraping-worker.ts`).
**Lease renewal:** Every 30 seconds (`RENEW_INTERVAL_MS = 30_000`). If renewal fails (DB error or lease stolen) the lease is considered lost and the current run aborts.
**Poll interval:** 1 second (no work → sleep 1s, then recheck).

**Retry backoff:** Exponential + jitter, capped at 5 attempts. Retryable codes include network errors, 429/5xx HTTP statuses, `FIRECRAWL_UNAVAILABLE`, LightRAG transient failures (`OVERLOADED`, `DEPENDENCY_UNAVAILABLE`, `PROCESSING_TIMEOUT`, etc.). Non-retryable codes: all `URL_*` errors, `ASSET_*` input errors, `AUTHORIZATION`, `FORBIDDEN`, `UNAUTHORIZED`, `FIRECRAWL_REJECTED`, `FIRECRAWL_CONTRACT`, LightRAG terminal failures (`INVALID_DOCUMENT`, `UNSUPPORTED_MEDIA_TYPE`, `DOCUMENT_LIMIT_EXCEEDED`).

**Cancellation flow:**
1. Operator requests cancellation via `cancelRun` API → sets `cancel_requested_at` on the run
2. Scraping worker checks `run.cancelRequestedAt` before each document/asset fetch
3. If cancellation is detected and Firecrawl job is running, worker calls `firecrawl.cancel(jobId)`
4. Worker marks run as `cancelled` in control plane
5. Any candidates already ingested remain; partially processed items are rolled back

## 8. Candidate retention

**Default retention:** 30 days (`candidateRetentionDays` in `scrape_configs`).

Scrape run candidates expire `candidateRetentionDays` days after creation (`expiresAt` set to `Date.now() + retentionDays * 24 * 60 * 60 * 1000`). An expiry maintenance job (managed by the platform knowledge worker or separate cron) should periodically delete expired candidates from the `scrape_candidates` table and the corresponding `web-scrape-files` Storage bucket.

**What's preserved after expiry:**
- Promoted (kept) revisions remain in the `scrape_revisions` table as permanent knowledge
- LightRAG embeddings for kept content are retained; only candidate workspace keys for expired candidates are cleaned
- Run metadata (config, schedule history, run summaries) is preserved — only candidate content payloads expire

## 9. Monitoring

| Service | Health check | Frequency | Action on failure |
|---|---|---|---|
| Firecrawl API | `GET /health` via `wget` | 10s | Restart container; check Postgres/Redis connectivity |
| Postgres | `pg_isready -U firecrawl` | 10s | Check disk, connections; restart |
| Redis | `redis-cli ping` | 10s | Restart; check persistence config |
| RabbitMQ | `rabbitmq-diagnostics check_port_connectivity` | 10s | Restart; check queue depth |
| Playwright | `GET /health` via `wget` | 10s | Restart; check memory/CPU |
| Egress proxy | `nc -z 127.0.0.1 3128` | 10s | Restart; check DNS resolution |
| Scraping worker | Run completion / lease renewal | 30s | Check logs; if stuck for >90s, restart |
| SSH tunnel (AI plane) | `nc -z 127.0.0.1 19621` | 10s | Restart tunnel; verify Cloudflare Access |
| Cloudflare Access | `cloudflared --version` | 30s | Restart; check cert directory |

**Logging:** All scraping services log at `info` level by default. The scraping worker and egress proxy use `console.log`/`console.error` to stdout. Logs contain only run IDs, item IDs, error codes, and progress counts — never scraped content, credentials, or secrets.

## 10. Failure codes and operator actions

| Code | Meaning | Retryable | Operator action |
|---|---|---|---|
| `WEB_SCRAPE_RUN_ACTIVE` | Concurrent run exists for same config | no | Wait for active run to complete |
| `WEB_SCRAPE_SCHEDULE_TOO_FREQUENT` | Schedule interval < 15 min | no | Increase cron interval |
| `WEB_SCRAPE_TRANSITION_INVALID` | Revision state transition not allowed | no | Check current revision state; manual review |
| `FIRECRAWL_UNAVAILABLE` | Firecrawl API timeout, connection refused, or 5xx | yes | Check Firecrawl health; restart if stuck |
| `FIRECRAWL_REJECTED` | Firecrawl returned 4xx (non-429) | no | Check request; verify URL/format |
| `FIRECRAWL_CONTRACT` | Firecrawl response violates contract | no | Upgrade adapter or Firecrawl version |
| `URL_INVALID` | URL is malformed | no | Fix URL in config |
| `URL_PROTOCOL` | URL is not HTTP/HTTPS | no | Use http:// or https:// |
| `URL_CREDENTIALS` | URL contains username/password | no | Remove credentials from URL |
| `URL_PORT` | URL uses non-standard port | no | Remove port from URL |
| `URL_DOMAIN` | URL domain not in allowed list | no | Add domain to config |
| `URL_PATH` | URL path excluded or not included | no | Adjust include/exclude paths |
| `URL_DNS` | Hostname did not resolve | no | Check DNS; verify domain exists |
| `URL_PRIVATE_ADDRESS` | URL resolves to private/reserved IP | no | Check DNS; private IPs are rejected |
| `URL_TOO_LARGE` | Content exceeds byte limit | no | Increase `maxDocumentBytes` or reduce content |
| `URL_CONTENT_TYPE` | Content type not supported | no | Use supported content type |
| `URL_REDIRECT_LIMIT` | Too many redirects (>3) | no | Check URL chain |
| `URL_HTTP` | HTTP error from upstream | depends on status | Check target server health |
| `ASSET_TIMEOUT` | Asset fetch timed out | no | Check asset server availability |
| `ASSET_TOO_LARGE` | Asset exceeds byte limit | no | Increase `maxDocumentBytes` |
| `ASSET_TYPE_DISABLED` | Asset MIME type not enabled | no | Enable asset type in config |
| `ASSET_MAGIC_INVALID` | Byte magic doesn't match declared type | no | Inspect file; fix server content-type |
| `ASSET_REDIRECT_LIMIT` | Asset redirect chain > 3 hops | no | Check asset URL |
| `ASSET_FETCH_FAILED` | Generic fetch failure | no | Check network; retry |
| `REFERENCE_PROBE_FAILED` | Gov-Agent reference probe failed | no | Check Gov-Agent health |
| `LEASE_LOST` | Worker lost lease to another instance | — | Check for duplicate workers; verify scaling config |
| `EGRESS_PRIVATE_ADDRESS` | Egress proxy blocked private address | no | Check DNS; private egress is blocked |
| `EGRESS_DNS_FAILED` | Egress proxy DNS resolution failed | no | Check DNS configuration |
| `EGRESS_IP_LITERAL` | Egress proxy rejected IP literal | no | Use hostname; not IP |
| `KNOWLEDGE_PROCESSING_FAILED` | Unclassified processing failure | yes | Check logs; inspect error details |
| `MODEL_NOT_FOUND` | Embedding/generation model missing | no | Deploy required model to Ollama |
| `OVERLOADED` | LightRAG service overloaded | yes | Scale AI plane or reduce concurrency |
| `DEPENDENCY_UNAVAILABLE` | LightRAG dependency unavailable | yes | Check AI plane dependencies |
| `PIPELINE_PROFILE_MISMATCH` | Pipeline profile changed since ingestion | no | Re-insert candidate |
| `REFERENCE_SCOPE_MISMATCH` | Document scope doesn't match workspace | no | Check workspace configuration |

## 11. Backup implications

| System | Backed up? | Notes |
|---|---|---|
| Firecrawl Postgres | No (ephemeral) | Firecrawl queue/job state is not durable. On data loss, active scrapes fail, and the platform retries. |
| Firecrawl Redis | No (ephemeral) | Rate-limit state, job progress. Loss causes temporary congestion until repopulated. |
| Firecrawl RabbitMQ | No (ephemeral, tmpfs) | Job message queue. Loss causes pending jobs to drop; platform detects via Firecrawl API polling. |
| Supabase (control plane) | Yes | All scrape configs, runs, candidates, revisions, and knowledge source state are backed up as part of standard Supabase backup policy. |
| Object storage (web-scrape-files bucket) | Yes | Raw and normalized content files are in Supabase Storage, covered by platform backup policy. |
| AI-plane LightRAG data | Yes | Kept candidates' embeddings and document storage are backed up as part of AI-plane backup policy. |
| `platform-scraping-worker` state | No | Stateless worker; run state is in Supabase. No local state to back up. |

## 12. Upgrade order

1. **Stop scraping worker** — `docker compose --profile worker stop platform-scraping-worker` (prevents new runs from claiming mid-upgrade)
2. **Stop Firecrawl candidate services** — `docker compose stop firecrawl-api firecrawl-worker firecrawl-nuq-worker firecrawl-playwright firecrawl-egress-proxy`
3. **Upgrade Firecrawl services** — Update compose.yml with new tag, rebuild: `docker compose build firecrawl-api firecrawl-worker firecrawl-nuq-worker firecrawl-playwright`
4. **Start Firecrawl services** — `docker compose up -d firecrawl-api firecrawl-worker firecrawl-nuq-worker firecrawl-playwright firecrawl-egress-proxy`
5. **Verify Firecrawl health** — Check `/health` on all services
6. **Update adapter** — Update `FIRECRAWL_BASE_URL` or client code if API contract changed; run adapter contract tests
7. **Start scraping worker** — `docker compose --profile worker up -d platform-scraping-worker`

## 13. Rollback sequence

```
1. Disable configuration mutations in the web service
   → Set all scrape config states to 'disabled' via Supabase dashboard or RPC

2. Stop new schedule claims
   → docker compose --profile worker stop platform-scraping-worker

3. Request cancellation for long Firecrawl runs
   → Identify active runs in Supabase (runs with state != 'completed'/'cancelled'/'failed')
   → For each active run with a firecrawl_job_id, call Firecrawl cancel API
   → Mark runs as cancelled in control plane: UPDATE scrape_runs SET state = 'cancelled'

4. Let in-flight Storage/LightRAG/activation transactions settle
   → Wait for any pending candidate uploads to complete (monitor worker logs)
   → Verify no pending candidate.ingest calls are in-flight

5. Stop platform-scraping-worker and Firecrawl candidate services
   → docker compose stop platform-scraping-worker firecrawl-api firecrawl-worker \
     firecrawl-nuq-worker firecrawl-playwright firecrawl-egress-proxy
   → docker compose rm -f platform-scraping-worker firecrawl-api firecrawl-worker \
     firecrawl-nuq-worker firecrawl-playwright firecrawl-egress-proxy

6. Leave platform-knowledge-worker, LightRAG serving adapter, Gov-Agent query path running
   → These are not affected by the rollback and continue serving existing knowledge

7. Verify every active knowledge source still has a serving mapping
   → Check knowledge_sources table: url_source entries should still reference
     kept revisions (not candidates)
   → Verify LightRAG serving still returns results for active knowledge sources
   → Run smoke test: query Gov-Agent for content from scraped sources
```

**Post-rollback recovery:**
- Candidate content in `web-scrape-files` bucket can be cleaned up after confirming rollback is stable
- Firecrawl Postgres volume can be pruned: `docker compose down -v firecrawl-postgres`
- To re-enable scraping after the blocking issue is resolved, reverse the steps: recreate Firecrawl services, start scraping worker, enable configs
