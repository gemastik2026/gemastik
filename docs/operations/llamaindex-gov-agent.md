# LlamaIndex Gov-Agent — Operations Runbook

## Key Generation

Generate two independent 32-byte keys, base64-encoded:

```bash
# Gov-Agent API secret (signed request verification)
GOV_AGENT_SECRET_KEY=$(openssl rand -base64 32)

# Gov-Agent encryption key (at-rest payload encryption)
GOV_AGENT_ENCRYPTION_KEY=$(openssl rand -base64 32)

echo "GOV_AGENT_SECRET_KEY=$GOV_AGENT_SECRET_KEY"
echo "GOV_AGENT_ENCRYPTION_KEY=$GOV_AGENT_ENCRYPTION_KEY"
```

Never reuse keys across environments. Store in vault (1Password / Bitwarden / AWS Secrets Manager).

## Trusted Proxy IP Header Configuration

Platform web respects `TRUSTED_PROXY_IPS` for correct client IP extraction behind
reverse proxies (nginx, Cloudflare, AWS ALB). Set in `.env`:

```env
TRUSTED_PROXY_IPS=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16
```

For Cloudflare, add Cloudflare IP ranges:
```env
TRUSTED_PROXY_IPS=173.245.48.0/20,103.21.244.0/22,103.22.200.0/22,...
```

## Migration

```bash
# From platform web directory
npx supabase migration up --db-url "$DATABASE_MIGRATION_URL"
```

Or via Compose:
```bash
docker compose -f systems/platform/compose.yml run --rm platform-web \
  npx supabase migration up
```

## Reindex

Trigger a full LlamaIndex reindex:

```bash
npm run reindex:llamaindex
```

Or via tsx directly:
```bash
cd systems/platform/web
npx tsx --env-file-if-exists=.env.local scripts/reindex-llamaindex.ts
```

## Verification Commands

### Health check
```bash
curl -s http://localhost:3000/api/health | jq .
```

### Gov-Agent conversation endpoint
```bash
curl -s -X POST http://localhost:3000/api/gov-agent/turn \
  -H "Content-Type: application/json" \
  -d '{"message":"Halo","sessionId":"test-001"}' | jq .
```

### Environment variable audit
```bash
# Ensure obsolete variables are absent
grep -r "PPID_MCP_ENDPOINT" systems/platform/ --include="*.ts" --include="*.tsx" \
  --include="*.yml" --include="*.env*" --include="package.json" && \
  echo "WARNING: obsolete PPID_MCP_ENDPOINT found" || \
  echo "OK: no PPID_MCP_ENDPOINT references"
```

### LlamaIndex cutover verification
```bash
node systems/platform/web/scripts/verify-llamaindex-cutover.mjs
```

Expected output: `LLAMAINDEX_CUTOVER_OK`

## Deployment / Rollback

### Deploy
```bash
npm run build
docker compose -f systems/platform/compose.yml up -d --build
```

### Rollback
```bash
# Revert to previous image tag
docker compose -f systems/platform/compose.yml up -d \
  --build platform-web
# OR tag previous image explicitly:
docker tag platform-web:prev platform-web:latest
docker compose -f systems/platform/compose.yml up -d platform-web
```

If rollback is required, also revert the database migration:
```bash
npx supabase migration down --db-url "$DATABASE_MIGRATION_URL"
```

## TTL Policies

| Data | TTL | Mechanism |
|------|-----|-----------|
| Active conversations | 24h | `updated_at` check in cron |
| Vault (auth tokens, MCP credentials) | 30min | `expires_at` column |
| Audit events | 30d | `created_at` partition pruning |

TTL enforcement runs via `purge_expired_agent_data` database function, called
by the scheduled purge script.

## Scheduled Purge

```bash
# Manual invocation
npm run retention:gov-agent
```

Set up a cron job (every hour):
```cron
0 * * * * cd /opt/gemastik && npm run retention:gov-agent 2>&1 | logger -t gov-agent-retention
```

Or as a Kubernetes CronJob:
```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: gov-agent-retention
spec:
  schedule: "0 * * * *"
  jobTemplate:
    spec:
      template:
        spec:
          containers:
          - name: purge
            image: node:22
            command:
            - npx
            - tsx
            - --env-file-if-exists=.env.local
            - scripts/purge-gov-agent.ts
            envFrom:
            - secretRef:
                name: platform-env
          restartPolicy: Never
```

## Monitoring / Observability

### Key metrics
- `gov_agent.turn.latency_ms` — request turnaround time
- `gov_agent.turn.total` — total turns
- `gov_agent.embedding.latency_ms` — embedding generation time
- `gov_agent.retrieval.latency_ms` — vector search time
- `gov_agent.retrieval.chunks` — number of chunks returned
- `gov_agent.llm.latency_ms` — LLM generation time
- `gov_agent.llm.tokens` — token usage (prompt + completion)
- `gov_agent.error.total` — error count by code
- `gov_agent.citation.count` — citations per response

### Key traces
- `POST /api/gov-agent/turn` — full turn lifecycle
- `llamaindex/embed` — embedding generation
- `llamaindex/retrieve` — vector index query
- `llamaindex/generate` — LLM response generation

### Key logs
- `LLAMAINDEX_CUTOVER_OK` — verifier success
- `GOV_AGENT_PURGE completed: N records` — purge confirmation
- `ERROR: purge_expired_agent_data failed: ...` — purge failure
- `ERROR: LlamaIndex retrieval failed: ...` — retrieval error

### Alert rules
- `gov_agent.error.total > 10 in 5m` — spike in errors
- `gov_agent.turn.latency_ms.p95 > 30s` — slow responses
- `gov_agent.embedding.latency_ms > 5s` — embedding pipeline delay
- `gov_agent.retrieval.chunks == 0 for 10m` — empty results (possible index issue)

### Dashboards
Create a Grafana dashboard with:
1. **Latency heatmap** — turn/embedding/retrieval/LLM p50/p95/p99
2. **Error rate** — stacked by error code
3. **Token consumption** — prompt vs completion tokens over time
4. **Chunk distribution** — histogram of chunks per retrieval
5. **Citation coverage** — unique sources cited per time window

## Stabilization Criteria

Before declaring the LlamaIndex Gov-Agent cutover stable:

1. `verify-llamaindex-cutover.mjs` exits 0 in CI
2. All integration tests pass (conversation flow, RAG, multi-turn)
3. P95 turn latency < 10s under load test (50 concurrent users)
4. Embedding success rate > 99.5% over 24h
5. Retrieval recall > 90% on golden test set (100 known queries)
6. No unrecoverable errors in 7d production observation
7. Rollback procedure tested successfully in staging
8. Documentation reviewed and signed off by operations team
