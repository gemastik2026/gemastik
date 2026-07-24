# Agent Skill Evaluation — Operator Runbook

## Configuration Reference

| Variable | Default | Description |
|---|---|---|
| `ACTIVE_SESSION_LIMIT` | `1` | Max concurrent evaluation sessions |
| `RUN_CONCURRENCY_LIMIT` | `2` | Max concurrent runs per session |
| `IDLE_TIMEOUT_SECONDS` | `1800` | Session idle timeout |
| `ABSOLUTE_TIMEOUT_SECONDS` | `28800` | Hard session timeout |
| `CONFIRMATION_TIMEOUT_SECONDS` | `900` | Confirmation grace period |
| `EVALUATOR_WORKING_DIR` | `/var/lib/skill-evaluator` | tmpfs mount for sandboxes |
| `PLATFORM_CALLBACK_AUDIENCE` | `skill-evaluation-callback` | JWT audience |
| `PLATFORM_CALLBACK_BASE_URL` | `http://platform-web:3000` | Callback target |
| `POSTGRES_HOST` | `lightrag-postgres` | LightRAG database host |
| `OLLAMA_URL` | `http://host.docker.internal:11434` | LLM backend |
| `AI_PLANE_SERVICE_TOKEN` | — | Internal auth token (min 32 chars) |
| `AI_PLANE_SIGNING_SECRET` | — | Callback signing secret |

## Health / Readiness Endpoints

- `GET /healthz` — Returns `200 OK` when the service can accept traffic. Checks
  internal state and model lease availability.
- `GET /readyz` — Returns `200 OK` after startup scavenging completes and the
  service reports ready.

## Internal Networking

The evaluator is reachable within the `faishal-gemastik-ai-plane` Compose
project on port **9621**:

```
evaluator:9621
```

All inter-service communication uses the internal Docker network.

## tmpfs Sizing

The sandbox working directory (`/var/lib/skill-evaluator`) must be backed by a
tmpfs mount. Allocate **at least 512 MB** per concurrent run:

| Concurrent Runs | Minimum tmpfs Size |
|---|---|
| 1 | 512 MB |
| 2 | 1 GB |

In `compose.yml`:

```yaml
volumes:
  - type: tmpfs
    target: /var/lib/skill-evaluator
    tmpfs:
      size: 1073741824  # 1 GB
```

## Model Lease Inspection

List active leases:

```bash
curl -s http://evaluator:9621/admin/leases | jq
```

Expected output:

```json
{
  "total": 1,
  "leases": [{"model": "llama3.1:8b", "holder": "session-abc", "expires_at": "..."}]
}
```

If leases are stuck (past expiry), use the force-release endpoint:

```bash
curl -X POST http://evaluator:9621/admin/leases/force-release
```

## Stuck Confirmation Cancellation

When a confirmation request is orphaned (agent crashed, network split):

```bash
curl -X POST http://evaluator:9621/admin/sessions/<session-id>/cancel-confirmation \
  -H "Authorization: Bearer $AI_PLANE_SERVICE_TOKEN"
```

## Startup Scavenging

On startup the evaluator runs scavenging to clean up orphaned containers and
stale working directories. Monitor logs:

```bash
docker compose -p faishal-gemastik-ai-plane logs evaluator | grep scavenge
```

Expected log line: `"scavenge complete"` followed by counts.

## Cleanup Failure Response

If container cleanup fails during evaluation teardown, the evaluator logs the
error and continues. Check for these errors:

```bash
docker compose -p faishal-gemastik-ai-plane logs evaluator | grep "cleanup failed"
```

If cleanup failures accumulate, investigate:

1. **Container state** — `docker ps -a --filter name=eval-` lists orphaned
   containers.
2. **Docker daemon health** — `docker info` to verify daemon responsiveness.
3. **Disk pressure** — `df -h /var/lib/docker` — full overlay storage prevents
   removal.

Manual cleanup:

```bash
docker rm -f $(docker ps -a -q --filter name=eval-)
```

## Rollout Order

1. **LightRAG Postgres** — Database migration first.
2. **Ollama** — Model server pre-warm.
3. **LightRAG** — Indexing service.
4. **Admission** — Admission controller (validates inputs).
5. **Evaluator** — New evaluation service.
6. **Platform Web** — Frontend (updated callbacks).

## Rollback Order

1. **Platform Web** — Revert callback changes.
2. **Evaluator** — Scale to zero or deploy previous image.
3. **Admission** — Revert if admission rules changed.
4. **LightRAG** — Revert index changes if incompatible.
5. **Ollama** — Revert model config if changed.
6. **LightRAG Postgres** — Roll back database migration if applicable.
