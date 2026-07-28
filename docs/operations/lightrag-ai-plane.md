# LightRAG AI Plane — Operations

## Architecture

```
┌──────────────────────────────────────────────┐
│               Platform (Control Plane)        │
│  ┌──────────┐  ┌──────────────┐              │
│  │ platform- │  │ platform-    │              │
│  │ web       │  │ knowledge-   │              │
│  │           │  │ worker       │              │
│  └─────┬─────┘  └──────┬───────┘              │
│        │               │                       │
│  ┌─────┴───────────────┴───────┐              │
│  │  ai-plane-tunnel (SSH)      │              │
│  │  L 0.0.0.0:19621→127.0.0.1:9621          │
│  │  L 0.0.0.0:11434→127.0.0.1:11434         │
│  └─────────────┬──────────────────┘           │
└────────────────┼──────────────────────────────┘
                 │ SSH tunnel (encrypted)
┌────────────────┼──────────────────────────────┐
│   AI Server (Data Plane) — 4 containers       │
│                                                │
│  ┌──────────────┐  ┌──────────────────┐       │
│  │ lightrag-    │  │ ai-inference     │       │
│  │ adapter      │  │ MinerU VLM :30000│       │
│  │ port 9621    │  │ vLLM rerank:8001 │       │
│  │ image A      │  │ GPU 1            │       │
│  │              │  │ image C          │       │
│  └──────┬───────┘  └────────┬─────────┘       │
│         │                   │                  │
│  ┌──────┴───────┐  ┌───────┴──────────┐       │
│  │ lightrag-    │  │ mineru-api       │       │
│  │ postgres     │  │ parse API :8000   │       │
│  │ port 5432    │  │ CPU only         │       │
│  │ storage      │  │ image C (shared) │       │
│  └──────────────┘  └──────────────────┘       │
│                                                │
│  Host services (unchanged by AI-plane ops):    │
│  ┌──────────────┐                              │
│  │ Ollama       │  port 11434 (0.0.0.0)        │
│  │ qwen3:14b   │  inactive, untouched          │
│  │ bge-m3      │  inactive, untouched          │
│  └──────────────┘                              │
│                                                │
│  Index slots: /data/index-slots/{SHA}/         │
│   postgres/  lightrag/                          │
└────────────────────────────────────────────────┘

Three unique images: lightrag-adapter (A), lightrag-postgres (B),
mineru (C — reused for ai-inference and mineru-api with different entrypoints).

Two networks: `inference` (adapter↔ai-inference↔mineru-api),
`documents` (adapter↔mineru-api), `storage` (adapter↔postgres).

GPU 1 runs both the MinerU VLM (port 30000) and the vLLM reranker (port 8001)
inside a single supervised container. GPU 0 is unused by this stack.

Ownership boundary:
- Platform team: platform-web, platform-knowledge-worker,
  ai-plane-tunnel, ai-cloudflare-access, agent config,
  workspace keys, conversation data, Gov-Agent UI.
- AI-plane operator: lightrag-adapter, lightrag-postgres, mineru-api,
  ai-inference, Ollama host service (read-only).

## Supported Versions

| Component | Version |
|---|---|
| Docker | ≥24.0 |
| Docker Compose | ≥2.24 |
| NVIDIA driver | ≥550, CUDA ≥12.4 |
| Ollama | ≥0.5 |
| Python | 3.13 |
| Node.js | ≥22 <23 |

### Deployment floor

- 32 GiB RAM minimum (16 GiB GPU ×1, 16 GiB system)
- NVIDIA GPU with ≥16 GiB VRAM (1 device, GPU 1)
- 200 GB SSD for data + models + index slots
- Index slots consume ~1.5× active index size as free space

## Active roles versus host models

The adapter references `bge-m3` and `qwen3:14b` in its pipeline configuration,
but both are **inactive** in the current architecture. Ollama hosts both models
as a read-only model store; their digests are verified at deployment time but
the adapter never issues `ollama pull`, `ollama rm`, or any mutation command.

All Ollama models run on the host (not inside Docker). Containers connect via
`host.docker.internal:11434`. The `extra_hosts` entry on the adapter service
provides this resolution.

Forbidden operations (never executed by AI-plane automation):
- `ollama pull` / `ollama rm`
- `systemctl restart ollama` or any `systemctl` ollama command
- `docker system prune`

These strings may appear in this runbook only as prohibitions. Script blocks
marked `run` must not contain them. The preflight checker
(`release/preflight.py`) actively scans for these patterns in automation output.

To verify Ollama reachability:
```bash
sudo ss -ltnp | rg ':11434'
```

## Maintenance Sequence

Operations follow an ordered sequence. Each step has a `remote-release.sh`
command except where noted.

`models.lock.json` pins base-image digests, upstream source revisions, Ollama
model digests, MinerU snapshots, and reranker revision. Every deployment runs
`scripts/ai-plane-release verify`; verification fails when an image label or
mutable runtime model differs from the release.

### 0. Package

```bash
scripts/ai-plane-release package /tmp/ai-plane-release.tar
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
```

The packaging script refuses tracked or untracked worktree changes.

### 1. Preflight

Check all model stores, Ollama digests, GPU, disk, and environment variables
before touching the running system.

```bash
remote-release.sh preflight
```

Fails if: model snapshot directories are missing, Ollama model digests differ,
GPU count < 1, disk free < 20 GB, environment variables unset, or any
automation output contains forbidden mutation patterns.

### 2. Maintenance on

```bash
remote-release.sh maintenance-on
```

Sets platform state to maintenance. Platform knowledge-worker stops sending
ingestion requests. Run this before any operation that modifies the index.

### 3. Start candidate

```bash
remote-release.sh start-candidate <full-sha>
```

Creates a fresh index slot at `data/index-slots/<full-sha>/` with empty
`postgres/` and `lightrag/` directories, then starts the full four-service
stack against that slot. Rejects non-hex or short (< 7 chars) slot names.

### 4. Reindex inventory

```bash
remote-release.sh reindex inventory
```

Lists every active knowledge source, active review candidate, and retained
queryable attachment that will be rebuilt. Writes a JSON manifest to the
candidate slot.

### 5. Reindex begin

```bash
remote-release.sh reindex begin
```

Creates a campaign ledger entry on the platform side via
`reindex-sources.ts`. The platform records the campaign ID, pipeline hash,
and source list.

### 6. Record campaign

```bash
# Automatic — part of reindex begin on the platform knowledge-worker
```

The platform records the campaign ID, AI-plane commit, and pipeline hash in
the campaign ledger.

### 7. Reindex run

```bash
remote-release.sh reindex run
```

Sequentially rebuilds every source from its authoritative original into the
fresh AI-plane index slot using the new `pipeline_hash`. Takes 5–60 minutes
per source depending on size.

### 8. Reindex wait

```bash
remote-release.sh reindex wait
```

Polls the platform campaign state every 30 seconds until the campaign is
marked `completed` or `failed`. Exits zero only on completion.

### 9. Verify

```bash
scripts/ai-plane-release verify
```

Runs the full release gate (health, 4-service count, 3 unique images, Ollama
digests, MinerU snapshots, reranker revision, signed readiness, rerank
relevance, references-before-token). See `release/verify-release.sh`.

```bash
docker compose exec lightrag-adapter python -c "
import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:9621/health').read())
"
docker compose exec lightrag-adapter python -c "
import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:9621/ready').read())
"
```

Expected healthy: `{"status":"alive"}`. Expected ready: `{"status":"ready",...}`
with all dependencies healthy, pipeline hash, and candidate slot.

### 10. Activate

```bash
remote-release.sh activate
```

Switches the `current` symlink to the candidate release, flips the active
index slot to the candidate, and signals the platform to begin using the new
pipeline hash. Traffic resumes after `maintenance-off`.

### 11. Maintenance off

```bash
remote-release.sh maintenance-off
```

Clears the platform maintenance state. Platform knowledge-worker resumes
ingestion.

### 12. Validation window (manual)

After maintenance-off, the candidate index is live. Monitor /ready, query
latency, and error rates. The operator should run acceptance tests:

```bash
scripts/ai-plane-release verify
python3 -m pytest tests/acceptance -q
```

### 13. Reindex accept

```bash
remote-release.sh reindex accept <campaign-id>
```

Accepts the campaign, closing the rollback window. After this, the previous
index slot may be cleaned up.

### Rollback

If verification or validation reveals issues before campaign acceptance:

```bash
# 1. Set AI_PLANE_RELEASE_SHA to the previous known-good commit
# 2. Redeploy
export AI_PLANE_RELEASE_SHA=<previous-sha>
docker compose -f compose.yml --env-file "${AI_PLANE_ENV_FILE}" up -d

# 3. Reverse platform campaign state
remote-release.sh reindex reject <campaign-id>

# 4. Reset index slot to previous active slot
remote-release.sh rollback-slot <previous-slot-sha>

# 5. Maintenance off
remote-release.sh maintenance-off
```

The campaign remains rollbackable throughout the validation window. After
`reindex accept`, rollback is no longer available.

### 14. Cleanup inventory

```bash
remote-release.sh cleanup-inventory
```

Scans the AI-plane home for orphaned index slots, old release directories,
stale model caches, and expired parse artifacts. Writes an inventory JSON.

### 15. Cleanup apply

```bash
remote-release.sh cleanup-apply
```

Removes all artifacts identified in the inventory. Preserves the active
release, active index slot, shared model stores, unrelated Docker projects,
source documents, and all Ollama models.

### Status and logs

```bash
docker compose ps
docker compose logs --tail=50 lightrag-adapter
```

Safe logs (redacted, no secrets or document content):
```bash
docker compose logs --tail=200 lightrag-adapter 2>&1 | \
  grep -vE '(AI_PLANE_SIGNING_SECRET|AI_PLANE_SERVICE_TOKEN|POSTGRES_PASSWORD|NIK|nik|"content":)'
```

### Stop

```bash
docker compose down --timeout 30
```

### Tunnel renewal

```bash
docker compose -f systems/platform/compose.yml restart ai-plane-tunnel
docker compose -f systems/platform/compose.yml exec ai-plane-tunnel nc -z 127.0.0.1 19621
docker compose -f systems/platform/compose.yml exec ai-plane-tunnel nc -z 127.0.0.1 11434
```

## Backup

Backups are performed manually on-demand via `scripts/backup.sh` or `pg_dump`.

```bash
# Manual backup
docker compose exec lightrag-postgres pg_dump -U lightrag lightrag | gzip > /backups/manual-$(date +%Y%m%d-%H%M%S).sql.gz

# Verify latest backup
ls -lt /backups/*.sql.gz | head -3
```

### Restore

```bash
# 1. Stop adapter
docker compose stop lightrag-adapter

# 2. Restore from backup
gunzip -c /backups/<backup-file>.sql.gz | docker compose exec -T lightrag-postgres psql -U lightrag lightrag

# 3. Start adapter
docker compose start lightrag-adapter
```

### Disaster recovery

```bash
# Full rebuild from scratch:
# 1. Ensure Ollama has the required models
ollama list  # should show qwen3:14b, bge-m3

# 2. Deploy fresh stack
docker compose -f compose.yml --env-file "${AI_PLANE_ENV_FILE}" up -d

# 3. Restore from latest backup
gunzip -c /backups/latest.sql.gz | docker compose exec -T lightrag-postgres psql -U lightrag lightrag

# 4. Verify readiness
docker compose exec lightrag-adapter python -c "
import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:9621/ready').read())
"
```

## Pipeline/Model Immutability

The pipeline configuration is frozen at the release SHA:

- **Embedding model**: `bge-m3` (fixed, 1024 dimensions, no prefix) — **inactive**
- **Query model**: `qwen3:14b` (thinking enabled, 32768 ctx) — **inactive**
- **Extract model**: `qwen3:14b` (no thinking, 32768 ctx) — **inactive**
- **Keyword model**: `qwen3:14b` (no thinking, 32768 ctx) — **inactive**
- **VLM model** (LightRAG-side): `qwen3:14b` (no thinking, 32768 ctx) — **inactive**
- **Reranker**: `BAAI/bge-reranker-v2-m3` (chunking enabled, 480 tokens/doc) — **vLLM GPU 1**
- **Parser**: `pdf:mineru-iteP,*:mineru-http`
  - All formats go through MinerU hybrid HTTP client at `effort=high`
  - Table and formula recognition enabled
  - 900-second timeout per document
- **MinerU VLM**: `opendatalab/MinerU2.5-Pro-2605-1.2B` — **GPU 1**, double VLM
  - MinerU performs its own VLM analysis during parsing
  - LightRAG-side VLM enrichment (via `qwen3:14b`) is additionally configured
    but inactive; MinerU VLM result is authoritative
- **LightRAG commit**: `950161873b5b6f133cc9c2913a0fd0e61120c207`
- **LightRAG version**: 1.5.4
- **MinerU version**: 3.4.4
- **vLLM version**: 0.25.1
- **Hybrid effort**: `high`, enforced by preflight
- **Inference server URL**: `http://ai-inference:30000`, enforced by preflight

### Migration procedure for model/pipeline change

1. Freeze a new release commit that updates the configuration
2. Update `LIGHTRAG_COMMIT` and `AI_PLANE_RELEASE_SHA`
3. Rebuild images: `docker compose build`
4. Test in staging with the new `pipeline_hash`
5. Schedule maintenance window
6. Stop ingestion, drain queue, verify zero pending documents
7. Deploy new release
8. Run `scripts/verify-lightrag-cutover.mjs` to confirm the cutover
9. Verify `pipelineHash` in `/ready` endpoint matches the new hash

## Data Retention

| Data | Retention | Cleanup |
|---|---|---|
| Upload artifacts (incoming/) | Deleted after processing or TTL | `purge_stale_uploads` runs at startup and every 600s |
| Parser temporary files | Deleted after parse completes | MinerU internal cleanup |
| Document status records | Retained until document deletion | Deleted on `DELETE /documents/{key}` |
| Vector embeddings | Deleted on document deletion | Cascade via LightRAG `adelete_by_doc_id` |
| Index slots (inactive) | Until cleanup-apply | `cleanup-inventory` scans; `cleanup-apply` removes accepted old slots |
| Release archives | Until cleanup-apply | `cleanup-apply` removes old releases (keeps active) |
| Backup files | Configurable, default 7 days | External cron |

## Redacted Logging

All structured logs are emitted as JSON to stdout with these fields only:

| Field | Description |
|---|---|
| `correlationId` | Request correlation UUID |
| `operation` | Operation name (query, ingest, delete, status) |
| `outcome` | success, failure, timeout |
| `latency_ms` | Request duration in milliseconds |
| `errorCode` | Safe error code (not exception details) |
| `queueDepth` | Active + waiting query count |
| `cacheSize` | Current workspace cache size |
| `dependencyState` | Dependency health summary |

Never logged: document content, NIK, secrets, tokens, raw exception traces.

## Alerts

### Adapter unavailable

**Condition**: Adapter health check fails for 60 seconds. Tunnel connectivity lost.

**Response**:
```bash
# Check if adapter container is running
docker compose ps lightrag-adapter
# Check logs
docker compose logs --tail=50 lightrag-adapter
# Restart if needed
docker compose restart lightrag-adapter
# Check tunnel
docker compose -f systems/platform/compose.yml ps ai-plane-tunnel
```

### Query p95 >15s (warning) / >20s (critical)

**Condition**: Load test or telemetry shows p95 query latency exceeding threshold.

**Response**:
```bash
# Check adapter logs for slow queries
docker compose logs lightrag-adapter 2>&1 | grep -E '"latency_ms":[0-9]{4,}'
# Check Ollama model availability
curl http://127.0.0.1:11434/api/tags
# Check GPU utilization
nvidia-smi
# Scale down concurrent queries if needed (reduce AI_PLANE_QUERY_LIMIT)
```

### Scope mismatch / foreign reference count >0

**Condition**: Any query returns a document key from a different workspace.

**Response**: Immediate investigation. Disconnect the tunnel and inspect adapter logs:
```bash
docker compose logs lightrag-adapter 2>&1 | grep -i 'scope\|mismatch\|foreign\|leak'
```

### Nonce replay spike / signature failure spike

**Condition**: Rate of NONCE_REPLAY or SIGNATURE_INVALID errors exceeds threshold.

**Response**:
```bash
# Check for replay attack
docker compose logs lightrag-adapter 2>&1 | grep -c 'NONCE_REPLAY'
docker compose logs lightrag-adapter 2>&1 | grep -c 'SIGNATURE_INVALID'
# If persistent, rotate signing secret and service token
```

### Ingestion retry exhaustion

**Condition**: A document has been retrying ingestion and exceeded max attempts.

**Response**:
```bash
# Check failed document status
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:9621/v1/workspaces/{key}/documents/{doc_key}
# Re-enqueue if needed
```

### Deletion pending over 30 minutes

**Condition**: Document deletion has been pending longer than 30 minutes.

**Response**:
```bash
# Force delete via direct DB query
docker compose exec lightrag-postgres psql -U lightrag -c "update gemastik_documents set deleted_at = now() where workspace_key='<key>' and document_key='<doc_key>'"
```

### Workspace cache at bound with sustained churn

**Condition**: `cacheSize` equals `cacheLimit` with frequent evictions.

**Response**:
```bash
# Consider increasing AI_PLANE_WORKSPACE_CACHE_LIMIT (max 128)
# Or identify churning workspaces
```

### PostgreSQL connections >80%, disk >80%, backup older than 2h

**Condition**: Resource usage exceeds thresholds.

**Response**:
```bash
# Check connections
docker compose exec lightrag-postgres psql -U lightrag -c "select count(*) from pg_stat_activity"
# Check disk
df -h /var/lib/docker/volumes/*lightrag*
# Check backup age
ls -lt /backups/*.sql.gz | head -1
```

### Ollama / MinerU / ai-inference unhealthy or model digest drift

**Condition**: Dependency reports unhealthy status in /ready. Model digest
differs from expected.

**Response**:
```bash
# Check each dependency
curl http://127.0.0.1:11434/api/tags
docker compose exec mineru-api curl --fail http://127.0.0.1:8000/health
docker compose exec ai-inference curl --fail http://127.0.0.1:30000/health
# Restart individual service
docker compose restart mineru-api
docker compose restart ai-inference
# Verify digests match models.lock.json (do NOT mutate Ollama)
python3 release/verify-runtime-models.py --root "$HOME/gemastik-ai-plane"
```

### Pipeline/embedding fingerprint mismatch

**Condition**: `/ready` reports a pipelineHash or embedding fingerprint that differs from the release value.

**Response**: The adapter was built or configured with the wrong hash. Rebuild and redeploy with the matching release SHA.

## Telemetry

Telemetry is emitted as bounded structured JSON to stdout by the adapter process:

```json
{"correlationId":"...","operation":"query","outcome":"success","latency_ms":1234,"errorCode":null,"queueDepth":{"active":1,"waiting":0},"cacheSize":3,"dependencyState":"all_healthy"}
```

The `/ready` endpoint provides a signed summary of the above plus pipeline hash, model digests, storage types, and workspace cache state.

The approved route list is:
- `GET /health`
- `GET /ready`
- `POST /v1/workspaces/{workspace_key}/documents`
- `GET /v1/workspaces/{workspace_key}/documents/{document_key}`
- `DELETE /v1/workspaces/{workspace_key}/documents/{document_key}`
- `POST /v1/workspaces/{workspace_key}/query/stream`
- `POST /v1/parse` (parse-only endpoint, no vector/index write)

No additional ports (e.g. unauthenticated metrics endpoints) are opened. Infrastructure collects container logs, Docker health checks, and the `/ready` route for monitoring.

## Knowledge Parse Review

The parse-review pipeline separates document parsing from LightRAG indexing
with an admin review gate. See the dedicated runbook for full operations:

➡ [`docs/operations/knowledge-parse-review.md`](knowledge-parse-review.md)

### Parse-only route

`POST /v1/parse` accepts a file upload, runs MinerU/LibreOffice/VLM
extraction, and returns a Markdown manifest + derivative PDF. The adapter
does **not** write vectors, chunks, entities, relations, or document status
to the LightRAG workspace during parse. Artifacts are temporary and cleaned
up after TTL (`AI_PLANE_PARSE_ARTIFACT_TTL_SECONDS`, default 86400s).

### Data retention additions

In addition to the table in §Data Retention:

| Data | Retention | Cleanup |
|------|-----------|---------|
| Parse artifacts (AI plane) | TTL after platform acknowledgement | Adapter cleanup job at startup and every 600s |
| Original upload files (platform) | Retained until source deletion | Deleted on source deactivation |
| Parse drafts | Retained until source deletion or reparse | Cascaded on source deletion |
| Edited markdown | Retained until draft reset/reparse | Version history preserved until source deletion |
