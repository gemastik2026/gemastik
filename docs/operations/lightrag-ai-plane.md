# LightRAG AI Plane — Operations

## Architecture

```
┌─────────────────────────────────────────────┐
│              Platform (Control Plane)        │
│  ┌──────────┐  ┌──────────────┐             │
│  │ platform- │  │ platform-    │             │
│  │ web       │  │ knowledge-   │             │
│  │           │  │ worker       │             │
│  └─────┬─────┘  └──────┬───────┘             │
│        │               │                      │
│  ┌─────┴───────────────┴───────┐             │
│  │  ai-plane-tunnel (SSH)      │             │
│  │  L 0.0.0.0:19621→127.0.0.1:9621         │
│  │  L 0.0.0.0:11434→127.0.0.1:11434        │
│  └─────────────┬─────────────────┘           │
└────────────────┼─────────────────────────────┘
                 │ SSH tunnel (encrypted)
┌────────────────┼─────────────────────────────┐
│   AI Server (Data Plane)                     │
│  ┌──────────────┐                            │
│  │ lightrag-    │  port 9621 (127.0.0.1)     │
│  │ adapter      │                            │
│  ├──────────────┤                            │
│  │ lightrag-    │  port 5432                 │
│  │ postgres     │                            │
│  ├──────────────┤                            │
│  │ mineru-api   │  port 8000                 │
│  ├──────────────┤                            │
│  │ ai-inference │  GPU 1, ports 8001, 30000  │
│  │ (rerank+VLM) │                            │
│  └──────────────┘                            │
│                                              │
│  Host services:                              │
│  ┌──────────────┐                            │
│  │ Ollama       │  port 11434 (0.0.0.0)      │
│  │ (Gemma 4,    │                            │
│  │  bge-m3)     │                            │
│  └──────────────┘                            │
└──────────────────────────────────────────────┘

Ownership boundary:
- Platform team: platform-web, platform-knowledge-worker,
  ai-plane-tunnel, ai-cloudflare-access, agent config,
  workspace keys, conversation data, Gov-Agent UI.
- AI-plane operator: lightrag-adapter, lightrag-postgres, mineru-api,
  ai-inference, Ollama host service.
```

Network isolation: `storage`, `documents`, and `inference` remain internal
Compose networks. Only `lightrag-adapter` also joins the dedicated
`ollama-egress` network, which is intentionally non-internal so the adapter can
reach the host Ollama listener through `host.docker.internal`. The adapter is
still published only on `127.0.0.1:9621`; no database, MinerU, inference, or
Ollama public port is added by this route.

Query responses with LightRAG's `failure_reason=no_results` are translated to
the normal `no_evidence` stream terminator. They are not dependency outages;
the platform can therefore show its source-availability message without
offering an unnecessary retry.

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

- 40 GiB RAM minimum (16 GiB GPU ×2, 8 GiB system)
- NVIDIA GPU with ≥16 GiB VRAM per device (2 devices)
- 200 GB SSD for data + models

## Ollama verification

```bash
# Verify Ollama is listening on all interfaces
sudo ss -ltnp | rg ':11434'

# Expected: LISTEN 0  4096  0.0.0.0:11434  0.0.0.0:*  users:(("ollama",pid=...,fd=...))
# The address MUST be 0.0.0.0:11434 (all interfaces) because Docker
# containers connect via host.docker.internal on the adapter's ollama-egress
# network.
#
# Automation does NOT modify the Ollama service or host firewall.
# The operator is responsible for ensuring:
#   1. OLLAMA_HOST=0.0.0.0 in the Ollama systemd unit or init script
#   2. The host firewall allows container-originated traffic to :11434
#   3. UFW/iptables rules do not block docker bridge traffic
```

## Deployment

### Package

```bash
# Release packaging refuses tracked or untracked worktree changes.
scripts/ai-plane-release package --output /tmp/ai-plane-release.tar
```

Archives `systems/ai-plane`, LightRAG adapter contracts, and the release commit.

### Deploy

```bash
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
```

Copies the archive to the AI server via SCP, extracts, builds images, and
starts services (`docker compose up -d --remove-orphans`).

### Verify

```bash
scripts/ai-plane-release verify
```

Verification checks health and readiness of all services. It fails when an
image label or mutable runtime model differs from the release.

### Status

```bash
scripts/ai-plane-release status
```

### Logs

```bash
scripts/ai-plane-release logs          # all services
scripts/ai-plane-release lightrag-adapter  # specific service
```

### Stop

```bash
scripts/ai-plane-release stop
```

### Rollback

```bash
scripts/ai-plane-release rollback 0123456789abcdef0123456789abcdef01234567
```

This checks out and packages that exact commit, re-pulls immutable digests,
restores its Compose project, and then reruns health and smoke tests. A
successful release retains no previous local release.

### Retry

A failed candidate can be retried in place:

```bash
scripts/ai-plane-release retry 0123456789abcdef0123456789abcdef01234567
```

### Abandon

A failed candidate can be explicitly abandoned:

```bash
scripts/ai-plane-release abandon 0123456789abcdef0123456789abcdef01234567
```

### Cleanup

```bash
scripts/ai-plane-release cleanup
```

### Tunnel renewal

```bash
# The tunnel is managed by the platform compose stack.
# To force tunnel restart:
docker compose -f systems/platform/compose.yml restart ai-plane-tunnel

# Verify tunnel is forwarding:
docker compose -f systems/platform/compose.yml exec ai-plane-tunnel nc -z 127.0.0.1 19621
docker compose -f systems/platform/compose.yml exec ai-plane-tunnel nc -z 127.0.0.1 11434
```

### LightRAG manual health check

```bash
# Direct health check on AI server
ssh ai-server "curl http://127.0.0.1:9621/health"
ssh ai-server "curl http://127.0.0.1:9621/ready"
```

### Connection-bundle import

The connection bundle is a JSON file containing:
- `adapter_url`, `service_token`, `signing_secret`, `workspace_secret`

Import:
```bash
# Platform side: set these env vars
export LIGHTRAG_ADAPTER_URL=$(cat bundle.json | python3 -c "import json,sys; print(json.load(sys.stdin)['adapter_url'])")
export LIGHTRAG_SERVICE_TOKEN=$(cat bundle.json | python3 -c "import json,sys; print(json.load(sys.stdin)['service_token'])")
export LIGHTRAG_SIGNING_SECRET=$(cat bundle.json | python3 -c "import json,sys; print(json.load(sys.stdin)['signing_secret'])")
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
ollama list  # should show gemma4:e2b-it-bf16, gemma4:e4b-it-qat, bge-m3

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

- **Embedding model**: `bge-m3` (fixed, 1024 dimensions, no prefix)
- **Query model**: `gemma4:e2b-it-bf16` (thinking enabled, 32768 ctx)
- **Extract model**: `gemma4:e4b-it-qat` (no thinking, 8192 ctx)
- **Keyword model**: `gemma4:e2b-it-bf16` (no thinking, 8192 ctx)
- **VLM model**: `gemma4:e4b-it-qat` (no thinking, 8192 ctx)
- **Reranker**: `BAAI/bge-reranker-v2-m3` (chunking enabled, 480 tokens/doc)
- **Parser**: `pdf:mineru-iteP,*:legacy-R`
- **LightRAG commit**: `950161873b5b6f133cc9c2913a0fd0e61120c207`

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

### Ollama / MinerU / reranker unhealthy or model digest drift

**Condition**: Dependency reports unhealthy status in /ready. Model digest differs from expected.

**Response**:
```bash
# Check each dependency
curl http://127.0.0.1:11434/api/tags
curl http://mineru:8000/health
curl http://vllm-reranker:8000/health
# Restart individual service
docker compose restart mineru
# Pull correct model if digest mismatch
ollama pull gemma4:e2b-it-bf16
ollama pull gemma4:e4b-it-qat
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

## Owner-scoped LightRAG keys and serving

LightRAG workspaces and document keys are owner-scoped:

- **Serving workspace**: derived from the singleton global Agent identity
  (`GLOBAL_AGENT_ID`); every eligible Space's serving documents share it.
- **Document key**: domain-separated by the owner prefix (`platform` or the
  owning institution UUID) plus source, revision, pipeline, and ingestion ids.
  There is no `global` owner key.
- **Non-serving index workspace/key**: derived from the Knowledge Space id, so
  Space-isolated indexing never collides across owners.
- Serving mappings carry `agent_id = GLOBAL_AGENT_ID` and the source Space;
  the runtime aggregates Platform plus active-institution serving mappings and
  drops inactive-institution rows. Legacy `global` singleton spaces are never
  citable or retrievable.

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
