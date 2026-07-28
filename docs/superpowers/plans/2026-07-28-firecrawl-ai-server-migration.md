# Firecrawl AI Server Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the production Firecrawl runtime to the AI server as a digest-pinned five-service harness topology while preserving platform-owned scheduling, retries, candidate review, and knowledge serving.

**Architecture:** The primary AI-plane Compose project includes a focused Firecrawl module containing the upstream harness, Playwright, Redis, RabbitMQ, and persistent NUQ Postgres. The platform host keeps the scraping worker and reaches the loopback-only AI-server API through a third SSH local forward; a separate explicit Compose overlay recreates the same five-service boundary only for deterministic local E2E tests. The AI-plane release workflow owns immutable-image preflight, candidate deployment, verification, active inventory, project-scoped cleanup, and pull-based rollback.

**Tech Stack:** Docker Compose v2, Bash, Python 3.13, pytest, Bats, Node.js 22, TypeScript, Vitest, Playwright, Supabase PostgreSQL, OpenSSH.

## Global Constraints

- The initial Firecrawl behavior baseline is commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`.
- Production Firecrawl consists of exactly `firecrawl-api`, `firecrawl-playwright`, `firecrawl-redis`, `firecrawl-rabbitmq`, and `firecrawl-postgres`.
- `firecrawl-api` must run `node dist/src/harness.js --start-docker`.
- Every production Firecrawl image reference must contain an immutable `@sha256:` digest; deployment never resolves a mutable tag.
- Only `127.0.0.1:3002:3002` is published by the AI-server Firecrawl module.
- The platform tunnel forwards `0.0.0.0:3002` to AI-server `127.0.0.1:3002`.
- Production platform clients use `FIRECRAWL_BASE_URL=http://ai-plane-tunnel:3002`.
- Initial workload limits remain `CRAWL_CONCURRENT_REQUESTS=4`, `MAX_CONCURRENT_JOBS=2`, and `BROWSER_POOL_SIZE=2`.
- Playwright is enabled at `PLAYWRIGHT_MICROSERVICE_URL=http://firecrawl-playwright:3000/scrape`.
- `PROXY_SERVER`, proxy credentials, and `DISABLE_BLOCKLIST=true` are forbidden in the production Firecrawl environment.
- Firecrawl and Playwright have direct outbound internet access; platform URL validation and Firecrawl's built-in blocklist are the accepted controls.
- Firecrawl Postgres is persistent across ordinary restarts; Redis and RabbitMQ are ephemeral; no Firecrawl internal state is backed up or migrated.
- The migration starts with empty AI-server Firecrawl queues and databases; no platform-host Firecrawl state or active job is copied.
- Supabase remains the source of truth for scrape configurations, runs, candidates, revisions, and retry decisions.
- No platform API, Supabase schema, Keep/Discard, LightRAG ingestion, or Gov-Agent query contract changes are part of this migration.
- The local Firecrawl topology is enabled only by explicit E2E Compose files and `NODE_ENV=test` gates, uses no production credentials, and is destroyed after the suite.
- The AI server keeps only the active successful release; failed candidate artifacts remain until explicitly abandoned or retried.
- Disk safety reserve is the greater of `20 GiB` or `10%` of the root filesystem.
- Cleanup is inventory-based and project-scoped; it never targets active images, active volumes, bind-mounted data, model files, backups, another Docker project, or the active release.
- Automatic cleanup runs only after health and smoke verification succeeds.
- Rollback pulls the previous commit's immutable images again; no local previous release is retained after successful cleanup.
- Preserve unrelated worktree changes. Before every task, inspect `git status --short`, stage only that task's files, and review `git diff --cached --check` before committing.

---

## Target File Map

### AI-server Firecrawl runtime

- `systems/ai-plane/compose.yml`: includes the Firecrawl module in the primary AI-plane project.
- `systems/ai-plane/compose.firecrawl.yml`: owns the five production services, direct-egress bridge, resource bounds, health checks, loopback API binding, rotated logs, and persistent NUQ storage.
- `systems/ai-plane/firecrawl/upstream.lock.json`: records the upstream commit and the reviewed digest references used for this migration.
- `systems/ai-plane/firecrawl/images.lock.json`: records the exact linux/amd64 image references plus compressed and unpacked byte counts used by disk preflight.
- `systems/ai-plane/firecrawl/init-nuq.sql`: initializes an empty persistent Postgres volume with the NUQ schema already used by the platform-host deployment.
- `systems/ai-plane/tests/unit/test_firecrawl_compose.py`: enforces the five-service, digest, command, network, secret, persistence, and resource contracts.

### Platform boundary and retry behavior

- `systems/platform/compose.yml`: removes the production Firecrawl runtime and egress proxy, adds the port-3002 tunnel forward, and points web/worker health and calls at the tunnel.
- `compose.dev.yml`: stops implicitly recreating production Firecrawl in aggregate development; local Firecrawl requires the E2E overlay.
- `.env.example`, `systems/platform/.env.example`, `systems/ai-plane/.env.example`: move Firecrawl runtime secrets and concurrency to the AI-plane owner while retaining only client and worker settings on the platform.
- `systems/platform/web/lib/env.ts`: requires the scraping worker endpoint to be the private tunnel and removes the deleted proxy environment.
- `systems/platform/web/lib/firecrawl/client.ts`: distinguishes a missing remote job from a permanent Firecrawl rejection.
- `systems/platform/web/lib/web-scraping/worker-types.ts`: defines attempt metadata, acquisition failures, and retry persistence interfaces.
- `systems/platform/web/lib/web-scraping/repository.ts`: conditionally defers retryable runs or records terminal failures without changing the Supabase schema.
- `systems/platform/web/lib/web-scraping/pipeline.ts`: preserves successful documents from partial jobs and surfaces retryable browser failures after normalization.
- `systems/platform/web/worker/scraping-worker.ts`: checks Firecrawl before claiming, reuses one client, and applies bounded retry/backoff.
- `systems/platform/web/lib/health/service.ts`: reports Firecrawl as a distinct degraded dependency instead of making the whole platform unavailable.
- `systems/platform/web/worker/scraping-egress-proxy.ts`, `systems/platform/web/lib/web-scraping/egress-policy.ts`: deleted because the accepted production design has direct egress.

### Deterministic local verification

- `systems/platform/compose.firecrawl-e2e.yml`: explicitly defines the ephemeral five-service local topology and test-only fixture network.
- `systems/platform/scripts/firecrawl-e2e`: starts the topology, runs the gated suite, and always tears it down with volumes.
- `systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts`: serves deterministic fetch, JavaScript-rendered, crawl, map, redirect, and fault pages.
- `systems/platform/web/tests/e2e/helpers/firecrawl-compose.ts`: stops and starts local Firecrawl dependencies during gated failure tests.
- `systems/platform/web/tests/e2e/web-scraping.spec.ts`: covers Scrape, Batch Scrape, Map, Crawl, JavaScript rendering, candidate isolation, Keep, activation, Knowledge, and Gov-Agent.
- `systems/platform/web/tests/e2e/firecrawl-failure.spec.ts`: covers API loss, Playwright loss, bounded retry, and continued serving of active knowledge.

### Release, cleanup, cutover, and evidence

- `systems/ai-plane/release/docker_artifacts.py`: calculates disk preflight, records active/managed image inventories, resolves safe cleanup targets, and writes the three disk reports.
- `systems/ai-plane/tests/unit/test_docker_artifacts.py`: unit-tests reserve math and cleanup exclusion rules.
- `systems/ai-plane/release/remote-release.sh`: performs candidate extraction, preflight, acquisition/build, startup, verification, activation, cleanup, rollback restoration, and explicit abandonment.
- `systems/ai-plane/release/verify-release.sh`: verifies all existing AI-plane services plus exactly five healthy Firecrawl services.
- `scripts/ai-plane-release`: packages/deploys a chosen commit and exposes rollback, retry, cleanup, and abandon commands.
- `systems/ai-plane/tests/release/test_release_scripts.bats`: tests activation ordering, failure retention, project scoping, and active-only retention with Docker stubs.
- `systems/platform/web/lib/web-scraping/cutover.ts`: marks active Supabase runs for clean retry without deleting candidate or serving state.
- `systems/platform/web/scripts/firecrawl-cutover.ts`: operator CLI for prepare, status, and resume evidence.
- `scripts/verify-firecrawl-migration`: verifies the tunnel, loopback binding, remote smoke pages, blocklist, and external non-reachability.
- `scripts/tests/verify-firecrawl-migration.bats`: validates smoke-script gates without contacting production.
- `README.md`, `systems/platform/README.md`, `docs/operations/firecrawl-admin-scraping.md`, `docs/operations/lightrag-ai-plane.md`, `docs/operations/monorepo-compose.md`: document ownership, direct egress, deployment, cutover, rollback, and recovery.
- `docs/quality/firecrawl-admin-scraping-acceptance.md`: records static, E2E, remote, disk, and rollback evidence without claiming unexecuted checks passed.

---

### Task 1: Add the Digest-Pinned Five-Service AI-Plane Module

**Files:**
- Create: `systems/ai-plane/compose.firecrawl.yml`
- Create: `systems/ai-plane/firecrawl/images.lock.json`
- Move: `systems/platform/firecrawl/upstream.lock.json` → `systems/ai-plane/firecrawl/upstream.lock.json`
- Move: `systems/platform/firecrawl/init-nuq.sql` → `systems/ai-plane/firecrawl/init-nuq.sql`
- Create: `systems/ai-plane/tests/unit/test_firecrawl_compose.py`
- Modify: `systems/ai-plane/compose.yml:1-9`
- Modify: `systems/ai-plane/.env.example:1-34`
- Modify: `scripts/verify-compose.sh:1-37`

**Interfaces:**
- Consumes: upstream behavior commit `ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5`, `AI_PLANE_HOME`, `FIRECRAWL_POSTGRES_PASSWORD`, and `FIRECRAWL_BULL_AUTH_KEY`.
- Produces: five Compose services named exactly `firecrawl-api`, `firecrawl-playwright`, `firecrawl-redis`, `firecrawl-rabbitmq`, and `firecrawl-postgres`; `firecrawl-api` listens at AI-server loopback port `3002`.

- [ ] **Step 1: Write the failing production Compose contract tests**

Create assertions that load both YAML files and enforce the exact boundary:

```python
from pathlib import Path
import re
import yaml

ROOT = Path(__file__).resolve().parents[2]
FIRECRAWL = {
    "firecrawl-api",
    "firecrawl-playwright",
    "firecrawl-redis",
    "firecrawl-rabbitmq",
    "firecrawl-postgres",
}
DIGEST = re.compile(r"^[^@\s]+@sha256:[a-f0-9]{64}$")


def load(name: str) -> dict:
    return yaml.safe_load((ROOT / name).read_text())


def test_primary_compose_includes_firecrawl_module() -> None:
    compose = load("compose.yml")
    assert {"path": "compose.firecrawl.yml"} in compose["include"]


def test_production_firecrawl_is_exactly_five_digest_pinned_services() -> None:
    compose = load("compose.firecrawl.yml")
    lock = load("firecrawl/images.lock.json")
    assert set(compose["services"]) == FIRECRAWL
    assert all(DIGEST.fullmatch(service["image"]) for service in compose["services"].values())
    assert {
        name: service["image"] for name, service in compose["services"].items()
    } == {
        name: image["reference"] for name, image in lock["images"].items()
    }
    assert compose["services"]["firecrawl-api"]["command"] == [
        "node", "dist/src/harness.js", "--start-docker",
    ]


def test_only_api_publishes_loopback_port_and_no_proxy_bypass_exists() -> None:
    compose = load("compose.firecrawl.yml")
    assert compose["services"]["firecrawl-api"]["ports"] == ["127.0.0.1:3002:3002"]
    for name, service in compose["services"].items():
        if name != "firecrawl-api":
            assert service.get("ports", []) == []
        environment = service.get("environment", {})
        assert not {"PROXY_SERVER", "PROXY_USERNAME", "PROXY_PASSWORD", "DISABLE_BLOCKLIST"} & set(environment)


def test_runtime_limits_health_logging_and_persistence_are_bounded() -> None:
    compose = load("compose.firecrawl.yml")
    for service in compose["services"].values():
        assert service["cpus"]
        assert service["mem_limit"]
        assert service["pids_limit"]
        assert service["tmpfs"]
        assert service["logging"]["options"]["max-size"]
        assert service["logging"]["options"]["max-file"]
        assert service["healthcheck"]["test"]
    postgres_mounts = compose["services"]["firecrawl-postgres"]["volumes"]
    assert "${AI_PLANE_HOME}/data/firecrawl-postgres:/var/lib/postgresql/data" in postgres_mounts
    assert compose["services"]["firecrawl-redis"]["tmpfs"] == ["/data:size=256m"]
    assert any("/var/lib/rabbitmq" in item for item in compose["services"]["firecrawl-rabbitmq"]["tmpfs"])
    assert sum(float(service["cpus"]) for service in compose["services"].values()) == 4.75
    api_environment = compose["services"]["firecrawl-api"]["environment"]
    assert api_environment["CRAWL_CONCURRENT_REQUESTS"] == "4"
    assert api_environment["MAX_CONCURRENT_JOBS"] == "2"
    assert api_environment["BROWSER_POOL_SIZE"] == "2"
```

- [ ] **Step 2: Run the contract tests and confirm the module is absent**

Run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_firecrawl_compose.py -q
```

Expected: FAIL because `compose.firecrawl.yml` and the include do not exist.

- [ ] **Step 3: Move the upstream lock and NUQ initializer to the AI-plane owner**

Run:

```bash
mkdir -p systems/ai-plane/firecrawl
git mv systems/platform/firecrawl/upstream.lock.json systems/ai-plane/firecrawl/upstream.lock.json
git mv systems/platform/firecrawl/init-nuq.sql systems/ai-plane/firecrawl/init-nuq.sql
```

Extend `upstream.lock.json` with the reviewed production references:

```json
{
  "repository": "https://github.com/firecrawl/firecrawl",
  "tag": "v2.11.0",
  "commit": "ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5",
  "license": "AGPL-3.0",
  "reviewedAt": "2026-07-28",
  "localModifications": false,
  "images": {
    "firecrawl-api": "ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46",
    "firecrawl-playwright": "ghcr.io/firecrawl/playwright-service@sha256:bd504f4f1068bbba36599bea38f4971d4d2e6b09a030a8b19baf0021ddbaedbc",
    "firecrawl-redis": "redis@sha256:0302cccee2b2043e61b497c8f4075467c5f7ba27a9f38be7e092634f2734baed",
    "firecrawl-rabbitmq": "rabbitmq@sha256:85908ad0de1dc0668114e9549c4a0ade7af92351c7b0e5608bdcc1e016fe1d26",
    "firecrawl-postgres": "postgres@sha256:589f3b24f30e60a2b33f79543ed51c8f897589bcde5c59f4dc0e814551eeeb0f"
  }
}
```

Before committing, inspect each digest's linux/amd64 config and run the local five-service E2E suite in Tasks 4–5; reject the lock change if the harness or Playwright contract differs.

- [ ] **Step 4: Create the production Firecrawl Compose module**

Use the exact images above and these required service settings:

```yaml
services:
  firecrawl-api:
    image: "ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46"
    command: ["node", "dist/src/harness.js", "--start-docker"]
    restart: unless-stopped
    environment:
      HOST: "0.0.0.0"
      PORT: "3002"
      ENV: local
      REDIS_URL: redis://firecrawl-redis:6379
      REDIS_RATE_LIMIT_URL: redis://firecrawl-redis:6379
      PLAYWRIGHT_MICROSERVICE_URL: http://firecrawl-playwright:3000/scrape
      POSTGRES_HOST: firecrawl-postgres
      POSTGRES_PORT: "5432"
      POSTGRES_USER: firecrawl
      POSTGRES_PASSWORD: "${FIRECRAWL_POSTGRES_PASSWORD:?FIRECRAWL_POSTGRES_PASSWORD required}"
      POSTGRES_DB: firecrawl
      USE_DB_AUTHENTICATION: "false"
      NUQ_RABBITMQ_URL: amqp://firecrawl-rabbitmq:5672
      BULL_AUTH_KEY: "${FIRECRAWL_BULL_AUTH_KEY:?FIRECRAWL_BULL_AUTH_KEY required}"
      CRAWL_CONCURRENT_REQUESTS: "4"
      MAX_CONCURRENT_JOBS: "2"
      BROWSER_POOL_SIZE: "2"
      LOGGING_LEVEL: info
    depends_on:
      firecrawl-playwright: { condition: service_healthy }
      firecrawl-redis: { condition: service_healthy }
      firecrawl-rabbitmq: { condition: service_healthy }
      firecrawl-postgres: { condition: service_healthy }
    ports: ["127.0.0.1:3002:3002"]
    networks: [firecrawl-backend]
    read_only: true
    tmpfs: ["/tmp:size=256m"]
    cpus: 2.0
    mem_limit: 4g
    memswap_limit: 4g
    pids_limit: 512
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3002/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 30s
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3", compress: "true" }
```

Define the remaining services with these exact bounds and health probes:

| Service | Image | CPU | Memory | PIDs | Temporary storage | Health command |
|---|---|---:|---:|---:|---|---|
| `firecrawl-playwright` | locked Playwright digest | `1.5` | `2g` | `512` | `/tmp/.cache:noexec,nosuid,size=1g` | HTTP `127.0.0.1:3000/health` |
| `firecrawl-redis` | locked Redis digest | `0.25` | `256m` | `128` | `/data:size=256m` | `redis-cli ping` |
| `firecrawl-rabbitmq` | locked RabbitMQ digest | `0.5` | `512m` | `256` | `/var/lib/rabbitmq:size=512m`, `/tmp:size=64m` | `rabbitmq-diagnostics -q check_running` |
| `firecrawl-postgres` | locked Postgres digest | `0.5` | `1g` | `256` | `/tmp:size=64m`, `/var/run/postgresql:size=16m` | `pg_isready -U firecrawl -d firecrawl` |

Set Playwright `PORT=3000` and `MAX_CONCURRENT_PAGES=4`. Mount
`${AI_PLANE_HOME}/data/firecrawl-postgres:/var/lib/postgresql/data` and
`./firecrawl/init-nuq.sql:/docker-entrypoint-initdb.d/010-nuq.sql:ro` only on
Postgres. Use one ordinary bridge named `firecrawl-backend`; do not set
`internal: true`, because Firecrawl and Playwright require direct outbound
internet access. Rotate Redis/RabbitMQ logs at `5m × 2` and the other logs at
`10m × 3`.

- [ ] **Step 5: Include the module and add AI-plane-owned secrets**

Add to `systems/ai-plane/compose.yml` immediately after `name`:

```yaml
include:
  - path: compose.firecrawl.yml
```

Add to `systems/ai-plane/.env.example`:

```dotenv
FIRECRAWL_POSTGRES_PASSWORD=replace-with-at-least-32-random-characters
FIRECRAWL_BULL_AUTH_KEY=replace-with-a-different-32-character-random-secret
```

The deployment preflight in Task 7 must reject either example value and any
decoded value shorter than 32 characters.

- [ ] **Step 6: Create the initial immutable image lock**

Create `systems/ai-plane/firecrawl/images.lock.json` with schema version,
platform, upstream commit, and the exact five references:

```json
{
  "schemaVersion": 1,
  "platform": "linux/amd64",
  "upstreamCommit": "ef12eb36b2f3382838dfe0a0c1a5add3d5df7fe5",
  "images": {
    "firecrawl-api": {
      "reference": "ghcr.io/firecrawl/firecrawl@sha256:4749476b5def369906546e4dbe2c8e767559173635cac5d4a6b26e1ea42dbc46"
    },
    "firecrawl-playwright": {
      "reference": "ghcr.io/firecrawl/playwright-service@sha256:bd504f4f1068bbba36599bea38f4971d4d2e6b09a030a8b19baf0021ddbaedbc"
    },
    "firecrawl-redis": {
      "reference": "redis@sha256:0302cccee2b2043e61b497c8f4075467c5f7ba27a9f38be7e092634f2734baed"
    },
    "firecrawl-rabbitmq": {
      "reference": "rabbitmq@sha256:85908ad0de1dc0668114e9549c4a0ade7af92351c7b0e5608bdcc1e016fe1d26"
    },
    "firecrawl-postgres": {
      "reference": "postgres@sha256:589f3b24f30e60a2b33f79543ed51c8f897589bcde5c59f4dc0e814551eeeb0f"
    }
  }
}
```

Task 6 adds measured byte counts with a deterministic resolver before release
preflight consumes this file.

- [ ] **Step 7: Add AI-plane Compose rendering to repository verification**

Add:

```bash
docker compose -f systems/ai-plane/compose.yml \
  --env-file systems/ai-plane/.env.example config -q
```

to `scripts/verify-compose.sh`, then run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_firecrawl_compose.py -q
cd ../..
npm run verify:compose
```

Expected: the Python tests PASS and every Compose file renders successfully.

- [ ] **Step 8: Commit the AI-server topology**

```bash
git add systems/ai-plane/compose.yml systems/ai-plane/compose.firecrawl.yml \
  systems/ai-plane/.env.example systems/ai-plane/firecrawl \
  systems/ai-plane/tests/unit/test_firecrawl_compose.py scripts/verify-compose.sh
git diff --cached --check
git commit -m "feat(ai-plane): add five-service Firecrawl runtime"
```

---

### Task 2: Remove Platform-Hosted Firecrawl and Route Clients Through the Tunnel

**Files:**
- Modify: `systems/platform/compose.yml:1-394`
- Modify: `compose.dev.yml:1-35`
- Modify: `.env.example:46-52`
- Modify: `systems/platform/.env.example:22-35`
- Modify: `systems/platform/web/lib/env.ts:1-113`
- Modify: `systems/platform/web/Dockerfile:98-115`
- Modify: `systems/platform/web/package.json:5-23`
- Delete: `systems/platform/web/worker/scraping-egress-proxy.ts`
- Delete: `systems/platform/web/lib/web-scraping/egress-policy.ts`
- Delete: `systems/platform/web/tests/unit/web-scrape-egress-proxy.test.ts`
- Modify: `systems/platform/tests/tunnel-compose.test.mjs:1-24`
- Modify: `systems/platform/web/tests/unit/firecrawl-compose.test.ts:1-36`
- Modify: `systems/platform/web/tests/unit/env.test.ts:1-50`
- Modify: `scripts/verify-compose-paths.mjs:140-152`

**Interfaces:**
- Consumes: AI-server loopback Firecrawl API at SSH remote `127.0.0.1:3002`.
- Produces: tunnel endpoint `http://ai-plane-tunnel:3002` for platform web health reporting and `platform-scraping-worker`; production platform Compose owns no Firecrawl services, networks, volumes, database secret, or proxy.

- [ ] **Step 1: Replace the old Compose expectations with failing migration assertions**

Update the platform Compose unit test:

```typescript
const firecrawlServices = Object.keys(compose.services)
  .filter((name) => name.startsWith("firecrawl-"));

expect(firecrawlServices).toEqual([]);
expect(compose.networks?.["firecrawl-backend"]).toBeUndefined();
expect(compose.networks?.["firecrawl-egress"]).toBeUndefined();
expect(compose.volumes?.firecrawl_postgres).toBeUndefined();
expect(compose.services["platform-web"].environment.FIRECRAWL_BASE_URL)
  .toBe("http://ai-plane-tunnel:3002");
expect(compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL)
  .toBe("http://ai-plane-tunnel:3002");
expect(compose.services["platform-knowledge-worker"].environment.FIRECRAWL_BASE_URL)
  .toBeUndefined();
```

Extend the tunnel test:

```javascript
assert.match(tunnel.command.join(" "), /3002:127\.0\.0\.1:3002/);
assert.equal(
  compose.services["platform-scraping-worker"].environment.FIRECRAWL_BASE_URL,
  "http://ai-plane-tunnel:3002",
);
```

Add `scrapingWorkerEnv()` cases that accept exactly
`http://ai-plane-tunnel:3002` and reject `firecrawl-api`, public hosts, HTTPS,
and any other port.

- [ ] **Step 2: Run the focused tests and confirm they fail against the local runtime**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/firecrawl-compose.test.ts tests/unit/env.test.ts
node systems/platform/tests/tunnel-compose.test.mjs
```

Expected: FAIL because eight Firecrawl services still exist and the tunnel does
not forward port 3002.

- [ ] **Step 3: Remove every production Firecrawl definition from platform Compose**

Delete `x-firecrawl-build`, `x-firecrawl-env`, all eight `firecrawl-*` services,
`platform-scraping`, `firecrawl-backend`, `firecrawl-egress`, and
`firecrawl_postgres`. Remove Firecrawl network attachments from `platform-web`
and `platform-scraping-worker`.

Set:

```yaml
platform-web:
  environment:
    FIRECRAWL_BASE_URL: http://ai-plane-tunnel:3002

platform-scraping-worker:
  environment:
    FIRECRAWL_BASE_URL: http://ai-plane-tunnel:3002

ai-plane-tunnel:
  command:
    - -L
    - 0.0.0.0:19621:127.0.0.1:9621
    - -L
    - 0.0.0.0:11434:127.0.0.1:11434
    - -L
    - 0.0.0.0:3002:127.0.0.1:3002
```

Keep the tunnel healthcheck on port `19621`; SSH can remain healthy while the
distinct Firecrawl dependency is unavailable.

- [ ] **Step 4: Make development remote-by-default and local-only-by-explicit-test**

Set root `compose.dev.yml`:

```yaml
platform-scraping-worker:
  environment:
    NODE_ENV: development
    FIRECRAWL_BASE_URL: http://ai-plane-tunnel:3002
```

Remove its `platform-scraping` attachment. Change the aggregate assertion in
`scripts/verify-compose-paths.mjs` to require the tunnel endpoint. The E2E
overlay in Task 4 is the only file that changes the endpoint back to
`http://firecrawl-api:3002`.

- [ ] **Step 5: Move environment ownership to the correct hosts**

In `.env.example` and `systems/platform/.env.example`, retain:

```dotenv
FIRECRAWL_BASE_URL=http://ai-plane-tunnel:3002
SCRAPING_GLOBAL_CONCURRENCY=2
SCRAPING_INSTITUTION_CONCURRENCY=1
```

Remove `FIRECRAWL_POSTGRES_PASSWORD`,
`FIRECRAWL_CRAWL_CONCURRENCY`, `FIRECRAWL_MAX_CONCURRENT_JOBS`, and
`FIRECRAWL_BROWSER_POOL_SIZE`; Task 1 moved runtime secrets to the AI-plane
environment.

- [ ] **Step 6: Enforce the private tunnel endpoint in TypeScript**

Replace the worker URL refinement with:

```typescript
FIRECRAWL_BASE_URL: z.string().url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "http:"
    && url.hostname === "ai-plane-tunnel"
    && url.port === "3002"
    && url.pathname === "/";
}, "FIRECRAWL_BASE_URL must use the private AI-plane SSH tunnel"),
```

Remove `scrapingEgressProxySchema`, `scrapingEgressProxyEnv()`, the proxy worker
package script, and the `scraping-egress-proxy` Dockerfile stage.

- [ ] **Step 7: Delete the unused proxy implementation and tests**

Delete the three listed proxy files. Verify no production proxy vocabulary
remains:

```bash
rg -n "firecrawl-egress-proxy|PROXY_SERVER|PROXY_USERNAME|PROXY_PASSWORD|DISABLE_BLOCKLIST|SCRAPING_EGRESS" \
  systems/platform compose.yml compose.dev.yml .env.example
```

Expected: no matches outside historical design/plan documents.

- [ ] **Step 8: Render and test the platform boundary**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/firecrawl-compose.test.ts tests/unit/env.test.ts
node systems/platform/tests/tunnel-compose.test.mjs
npm run verify:compose
```

Expected: all checks PASS; production platform config contains no local
Firecrawl object.

- [ ] **Step 9: Commit the host-boundary cutover**

```bash
git add .env.example compose.dev.yml scripts/verify-compose-paths.mjs \
  systems/platform/compose.yml systems/platform/.env.example \
  systems/platform/tests/tunnel-compose.test.mjs systems/platform/web
git diff --cached --check
git commit -m "refactor(platform): route Firecrawl through AI-plane tunnel"
```

---

### Task 3: Gate Claims and Persist Bounded Dependency Retries

**Files:**
- Modify: `systems/platform/web/lib/firecrawl/client.ts:18-295`
- Modify: `systems/platform/web/lib/firecrawl/contracts.ts:34-80`
- Modify: `systems/platform/web/lib/knowledge/retry.ts:10-46`
- Modify: `systems/platform/web/lib/web-scraping/worker-types.ts:5-81`
- Modify: `systems/platform/web/lib/web-scraping/repository.ts:8-249`
- Modify: `systems/platform/web/lib/web-scraping/pipeline.ts:43-293`
- Modify: `systems/platform/web/worker/scraping-worker.ts:9-276`
- Modify: `systems/platform/web/lib/health/service.ts:172-235`
- Modify: `systems/platform/web/tests/contract/firecrawl-adapter.test.ts:92-141`
- Modify: `systems/platform/web/tests/unit/retry.test.ts`
- Modify: `systems/platform/web/tests/unit/scraping-worker-heartbeat.test.ts:1-24`
- Modify: `systems/platform/web/tests/unit/web-scrape-worker.test.ts:1-334`
- Modify: `systems/platform/web/tests/unit/health-service.test.ts:1-90`

**Interfaces:**
- Consumes: `checkFirecrawlHealth() -> Promise<{status: "healthy" | "unhealthy"; latencyMs?: number}>`, existing run columns `attempt`, `max_attempts`, `available_at`, `failure_code`, `failure_summary`, and `firecrawl_job_id`.
- Produces: `WebScrapeRepository.deferRun(input) -> Promise<boolean>`, `WebScrapeRepository.failRun(input) -> Promise<boolean>`, and bounded backoff `min(300, 5 × 2^(attempt-1))` seconds without a migration.

- [ ] **Step 1: Write failing tests for readiness, missing jobs, retries, and partial browser failures**

Add worker tests proving:

```typescript
it("does not claim a run while Firecrawl is unhealthy", async () => {
  const repository = repositoryFixture();
  const worker = new ScrapingWorker(repository, {
    checkFirecrawl: vi.fn().mockResolvedValue({ status: "unhealthy" }),
    sleep: vi.fn(async () => worker.stop()),
  });
  await worker.run();
  expect(repository.claimRun).not.toHaveBeenCalled();
});

it("defers retryable failures and clears a missing remote job id", async () => {
  const repository = repositoryFixture({
    claimRun: vi.fn()
      .mockResolvedValueOnce(runFixture({ attempt: 2, maxAttempts: 5, firecrawlJobId: "gone" }))
      .mockResolvedValueOnce(null),
  });
  let worker!: ScrapingWorker;
  worker = new ScrapingWorker(repository, {
    checkFirecrawl: vi.fn().mockResolvedValue({ status: "healthy" }),
    sleep: vi.fn(async () => worker.stop()),
    processRun: vi.fn().mockRejectedValue(new ScrapeDependencyError(
      "FIRECRAWL_JOB_MISSING",
      "firecrawl",
      true,
    )),
  });
  await worker.run();
  expect(repository.deferRun).toHaveBeenCalledWith(expect.objectContaining({
    code: "FIRECRAWL_JOB_MISSING",
    delaySeconds: 10,
    clearFirecrawlJobId: true,
  }));
});
```

Add adapter coverage:

```typescript
await expect(client.getJobPage(
  "crawl", "missing-job", null, AbortSignal.timeout(1000),
)).rejects.toMatchObject({
  code: "FIRECRAWL_JOB_MISSING",
  retryable: true,
});
```

Add a pipeline case with one successful document and one failure code
`PLAYWRIGHT_TIMEOUT`; assert the successful candidate is normalized first and
the thrown dependency error contains `code: "PLAYWRIGHT_UNAVAILABLE"`,
`clearFirecrawlJobId: true`, and `summary.failed === 1`.

- [ ] **Step 2: Run the focused tests and confirm the current worker claims too early**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/contract/firecrawl-adapter.test.ts \
  tests/unit/retry.test.ts \
  tests/unit/scraping-worker-heartbeat.test.ts \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/health-service.test.ts
```

Expected: FAIL because readiness injection, retry persistence, and missing-job
classification are absent.

- [ ] **Step 3: Add explicit retry and acquisition types**

Extend `ClaimedScrapeRun`:

```typescript
attempt: number;
maxAttempts: number;
```

Add:

```typescript
export type FirecrawlAcquisitionFailure = {
  url: string;
  code: string;
  retryable: boolean;
};

export type FirecrawlAcquisition = {
  documents: AcquiredDocument[];
  failures: FirecrawlAcquisitionFailure[];
};

export class ScrapeDependencyError extends Error {
  readonly retryable = true;

  constructor(
    readonly code: "FIRECRAWL_UNAVAILABLE" | "FIRECRAWL_JOB_MISSING" | "PLAYWRIGHT_UNAVAILABLE",
    readonly dependency: "firecrawl" | "playwright",
    readonly clearFirecrawlJobId: boolean,
    readonly summary?: RunSummary,
  ) {
    super(code);
    this.name = "ScrapeDependencyError";
  }
}
```

Add repository interfaces:

```typescript
deferRun(input: {
  runId: string;
  workerId: string;
  code: string;
  summary: string;
  delaySeconds: number;
  clearFirecrawlJobId: boolean;
}): Promise<boolean>;
failRun(input: {
  runId: string;
  workerId: string;
  code: string;
  summary: string;
}): Promise<boolean>;
```

- [ ] **Step 4: Map 404 status pages to a new attempt under the same run**

In `getJobPage`, before generic JSON parsing:

```typescript
if (response.status === 404) {
  throw new FirecrawlError(
    "FIRECRAWL_JOB_MISSING",
    true,
    "Pekerjaan Firecrawl tidak ditemukan setelah layanan dibuat ulang.",
  );
}
```

Teach `classifyKnowledgeFailure` to honor an explicit boolean `retryable`
property before applying its generic status/message rules. A
`FirecrawlError("FIRECRAWL_REJECTED", false)` must remain permanent.

- [ ] **Step 5: Persist retry state conditionally without a schema change**

Parse `attempt` and `max_attempts` in `claimRun`. Implement `deferRun` as one
conditional update scoped to both run ID and lease owner:

```typescript
const availableAt = new Date(Date.now() + input.delaySeconds * 1000).toISOString();
const fields = {
  state: "queued" as const,
  available_at: availableAt,
  failure_code: input.code,
  failure_summary: input.summary.slice(0, 500),
  lease_owner: null,
  lease_expires_at: null,
  heartbeat_at: null,
  ...(input.clearFirecrawlJobId ? { firecrawl_job_id: null } : {}),
};
const result = await db.from("web_scrape_runs")
  .update(fields)
  .eq("id", input.runId)
  .eq("lease_owner", input.workerId)
  .select("id")
  .maybeSingle();
return Boolean(result.data) && !result.error;
```

Implement `failRun` with the same ownership predicate, terminal state
`failed`, `completed_at`, and cleared lease fields.

- [ ] **Step 6: Preserve partial successes and surface browser dependency failures**

Change `collectDocuments` to return `Promise<FirecrawlAcquisition>` instead of
an async generator. Collect every successful page and every Firecrawl job
failure. Process all successful documents before inspecting failures.

Classify failures with:

```typescript
const browserFailure = /PLAYWRIGHT|BROWSER|TIMEOUT|CRASH/i.test(failure.code);
```

For retryable failures, throw `ScrapeDependencyError` after successful
documents are normalized. Use `PLAYWRIGHT_UNAVAILABLE` for browser failures,
otherwise `FIRECRAWL_UNAVAILABLE`; clear the old Firecrawl job so the next
attempt creates a new remote job. For permanent blocklist/URL failures,
increment `summary.failed` and complete the run as `completed_with_errors`
without retrying. Candidate revisions remain non-serving until Keep.

- [ ] **Step 7: Check readiness before each claim and apply bounded backoff**

Define:

```typescript
export type ScrapingWorkerDependencies = {
  checkFirecrawl(): Promise<{ status: "healthy" | "unhealthy"; latencyMs?: number }>;
  sleep(milliseconds: number): Promise<void>;
  processRun?: (
    run: ClaimedScrapeRun,
    signal: AbortSignal,
  ) => Promise<RunSummary>;
};
```

Inject defaults in the constructor. In `run()`, continue heartbeats and
non-Firecrawl bulk work, then check Firecrawl before `claimRun`. When unhealthy,
record a content-free warning with code `FIRECRAWL_UNAVAILABLE`, sleep five
seconds, and do not claim.

In `processWithLease`, call the injected `processRun` when supplied; otherwise
build production ports and call `processScrapeRun`. This keeps failure tests
independent of Supabase, Storage, and LightRAG while leaving the production path
unchanged.

On processing failure:

```typescript
const delaySeconds = Math.min(300, 5 * (2 ** Math.max(0, run.attempt - 1)));
if (failure.retryable && run.attempt < run.maxAttempts) {
  await this.repository.deferRun({
    runId: run.id,
    workerId: this.workerId,
    code: failure.code,
    summary: safeMessage,
    delaySeconds,
    clearFirecrawlJobId: error instanceof ScrapeDependencyError
      ? error.clearFirecrawlJobId
      : failure.code === "FIRECRAWL_JOB_MISSING",
  });
} else {
  await this.repository.failRun({
    runId: run.id,
    workerId: this.workerId,
    code: failure.code,
    summary: safeMessage,
  });
}
```

Build one `FirecrawlClient` per claimed run and reuse it for all six adapter
methods.

- [ ] **Step 8: Degrade only the scraping dependency in platform health**

In `summarizePlatformHealth`, map unavailable Firecrawl to `degraded` while
keeping Supabase and serving-path failures authoritative for overall
unhealthy. Add a test whose AI, Supabase, knowledge worker, MCP, and existing
queues are healthy while Firecrawl is unavailable; expect overall
`status: "degraded"`, not `"unhealthy"`.

- [ ] **Step 9: Run all retry and health tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/contract/firecrawl-adapter.test.ts \
  tests/unit/retry.test.ts \
  tests/unit/scraping-worker-heartbeat.test.ts \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/firecrawl-health.test.ts \
  tests/unit/health-service.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS, including explicit permanent blocklist rejection and bounded
dependency retry.

- [ ] **Step 10: Commit worker resilience**

```bash
git add systems/platform/web/lib/firecrawl \
  systems/platform/web/lib/knowledge/retry.ts \
  systems/platform/web/lib/web-scraping \
  systems/platform/web/lib/health/service.ts \
  systems/platform/web/worker/scraping-worker.ts \
  systems/platform/web/tests
git diff --cached --check
git commit -m "feat(platform): retry remote Firecrawl dependencies safely"
```

---

### Task 4: Build the Explicit Ephemeral Local Five-Service Topology

**Files:**
- Modify: `systems/platform/compose.firecrawl-e2e.yml:1-25`
- Create: `systems/platform/scripts/firecrawl-e2e`
- Modify: `systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts:1-158`
- Create: `systems/platform/web/tests/unit/firecrawl-e2e-compose.test.ts`
- Modify: `systems/platform/web/tests/unit/platform-fixture-cleanup.test.ts`

**Interfaces:**
- Consumes: production digest references from `systems/ai-plane/firecrawl/images.lock.json`, explicit gates `RUN_FIRECRAWL_E2E=true`, `RUN_PLATFORM_E2E=true`, `NODE_ENV=test`, and `FIRECRAWL_TEST_FIXTURE_ORIGIN=http://fixture.e2e.test:4100`.
- Produces: an ephemeral `platform-e2e` Compose project with the same five Firecrawl service names plus `firecrawl-fixture`; the trap always runs `down --volumes --remove-orphans`.

- [ ] **Step 1: Write failing E2E Compose conformance tests**

Assert:

```typescript
const compose = YAML.parse(readFileSync(resolve(process.cwd(), "../compose.firecrawl-e2e.yml"), "utf8"));
const firecrawlNames = Object.keys(compose.services)
  .filter((name) => name.startsWith("firecrawl-") && name !== "firecrawl-fixture");

expect(firecrawlNames.sort()).toEqual([
  "firecrawl-api",
  "firecrawl-playwright",
  "firecrawl-postgres",
  "firecrawl-rabbitmq",
  "firecrawl-redis",
]);
expect(compose.services["firecrawl-api"].command)
  .toEqual(["node", "dist/src/harness.js", "--start-docker"]);
expect(compose.services["firecrawl-api"].environment.DISABLE_BLOCKLIST).toBe("true");
expect(compose.services["platform-scraping-worker"].environment.NODE_ENV).toBe("test");
expect(JSON.stringify(compose)).not.toContain("${FIRECRAWL_POSTGRES_PASSWORD}");
expect(Object.values(compose.services).flatMap((service: any) => service.ports ?? []))
  .toEqual([]);
```

Verify API and Playwright share `firecrawl-fixture-net`, while Redis, RabbitMQ,
and Postgres do not.

- [ ] **Step 2: Run the test and confirm only the fixture is currently defined**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/firecrawl-e2e-compose.test.ts
```

Expected: FAIL because the current overlay depends on production Firecrawl
services from base Compose.

- [ ] **Step 3: Define all five local services explicitly**

Reuse the exact digest references and harness command from Task 1. Use test-only
credentials:

```yaml
POSTGRES_USER: firecrawl_e2e
POSTGRES_PASSWORD: firecrawl-e2e-password
POSTGRES_DB: firecrawl_e2e
BULL_AUTH_KEY: firecrawl-e2e-bull-key
DISABLE_BLOCKLIST: "true"
```

Set `NODE_ENV=test` and the exact fixture origin only on platform web and the
scraping worker. Attach:

- platform web, scraping worker, and API to `platform-scraping-e2e`;
- API, Playwright, Redis, RabbitMQ, and Postgres to `firecrawl-backend-e2e`;
- only API, Playwright, and fixture to `firecrawl-fixture-net`.

Use tmpfs for Postgres data, Redis data, and RabbitMQ data. Publish no port,
including the fixture port. Override both platform Firecrawl client endpoints
to `http://firecrawl-api:3002`.

- [ ] **Step 4: Add a JavaScript-only deterministic fixture**

Add `/e2e/:marker/javascript` to the fixture allowlist and return:

```html
<!doctype html>
<html>
  <body>
    <article id="rendered">waiting-for-javascript</article>
    <script>
      setTimeout(() => {
        document.querySelector("#rendered").textContent =
          "MARKER:__MARKER__:javascript-rendered";
      }, 100);
    </script>
  </body>
</html>
```

Replace `__MARKER__` server-side before sending. Add deterministic
`/__control/fault` modes `none`, `http_500`, and `hang`; require
`x-control-token: e2e-test-token` and reset to `none` when requested.

- [ ] **Step 5: Add a teardown-guaranteed E2E runner**

Create `systems/platform/scripts/firecrawl-e2e`:

```bash
#!/usr/bin/env bash
set -euo pipefail

platform_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
web_dir="$platform_dir/web"
compose=(docker compose
  -f "$platform_dir/compose.yml"
  -f "$platform_dir/compose.firecrawl-e2e.yml"
  --profile worker)

cleanup() {
  "${compose[@]}" down --volumes --remove-orphans
}
trap cleanup EXIT INT TERM

export NODE_ENV=test
export RUN_FIRECRAWL_E2E=true
export RUN_PLATFORM_E2E=true
export FIRECRAWL_TEST_FIXTURE_ORIGIN=http://fixture.e2e.test:4100

"${compose[@]}" up -d --wait \
  firecrawl-postgres firecrawl-redis firecrawl-rabbitmq \
  firecrawl-playwright firecrawl-api firecrawl-fixture \
  platform-web platform-scraping-worker

cd "$web_dir"
npm run test:e2e -- \
  tests/e2e/web-scraping.spec.ts tests/e2e/firecrawl-failure.spec.ts \
  --project=desktop-chromium --workers=1
```

The script inherits the explicitly confirmed Supabase and AI-plane variables;
it does not set or print credentials.

- [ ] **Step 6: Verify cleanup includes web-scrape storage and Compose volumes**

Keep `removeFixtureStorageObjects()` restricted to validated UUID prefixes and
include `web-scrape-files/web-scrape/<institution-id>`. Extend the existing
cleanup unit test to reject malformed prefixes and prove the Firecrawl runner
contains the `down --volumes --remove-orphans` trap path.

- [ ] **Step 7: Render and test the E2E topology**

Run:

```bash
docker compose \
  -f systems/platform/compose.yml \
  -f systems/platform/compose.firecrawl-e2e.yml \
  --env-file systems/platform/.env.example config -q
npm test --workspace @gemastik/platform-web -- \
  tests/unit/firecrawl-e2e-compose.test.ts \
  tests/unit/platform-fixture-cleanup.test.ts
```

Expected: PASS without contacting the AI server.

- [ ] **Step 8: Commit the local topology**

```bash
git add systems/platform/compose.firecrawl-e2e.yml \
  systems/platform/scripts/firecrawl-e2e \
  systems/platform/web/tests/e2e/helpers/firecrawl-fixture-server.ts \
  systems/platform/web/tests/unit/firecrawl-e2e-compose.test.ts \
  systems/platform/web/tests/unit/platform-fixture-cleanup.test.ts
git diff --cached --check
git commit -m "test(platform): add ephemeral Firecrawl harness topology"
```

---

### Task 5: Prove Operations, JavaScript Rendering, Failure Retry, and Serving Continuity

**Files:**
- Create: `systems/platform/web/tests/e2e/helpers/firecrawl-compose.ts`
- Modify: `systems/platform/web/tests/e2e/web-scraping.spec.ts:1-566`
- Create: `systems/platform/web/tests/e2e/firecrawl-failure.spec.ts`
- Modify: `systems/platform/web/playwright.config.ts`

**Interfaces:**
- Consumes: the Task 4 `platform-e2e` project, deterministic marker pages, Supabase fixture helpers, and `docker compose start|stop` for exact service names.
- Produces: acceptance evidence for Scrape, Batch Scrape, Map→Batch, Crawl, Playwright rendering, candidate non-serving before Keep, activation, API/Playwright interruption, bounded retry, and existing-knowledge availability.

- [ ] **Step 1: Add a gated Compose service controller**

Create:

```typescript
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";

const execFileAsync = promisify(execFile);
const platform = resolve(process.cwd(), "..");
const files = [
  "-f", resolve(platform, "compose.yml"),
  "-f", resolve(platform, "compose.firecrawl-e2e.yml"),
];

export async function setFirecrawlService(
  service: "firecrawl-api" | "firecrawl-playwright",
  action: "start" | "stop",
) {
  if (process.env.NODE_ENV !== "test" || process.env.RUN_FIRECRAWL_E2E !== "true") {
    throw new Error("Firecrawl Compose control requires the explicit E2E gates.");
  }
  await execFileAsync("docker", ["compose", ...files, action, service], {
    env: process.env,
  });
}
```

- [ ] **Step 2: Extend the successful journey with a JavaScript-rendered scrape**

Add a Scrape configuration whose seed URL is
`${fixtureOrigin}/e2e/${markerBase}-javascript/javascript`. Wait for its
candidate and assert normalized content contains:

```text
MARKER:<tenant-marker>:javascript-rendered
```

The literal `waiting-for-javascript` must not satisfy the assertion. Keep the
existing independent Scrape, Batch Scrape, Map→selected Batch Scrape, and Crawl
cases. For every operation, assert:

1. the candidate marker is absent from Gov-Agent before Keep;
2. Keep reaches a serving LightRAG mapping;
3. Knowledge displays the active source; and
4. Gov-Agent returns the marker with the correct `sourceId` citation.

- [ ] **Step 3: Add an API-interruption test**

In `firecrawl-failure.spec.ts`:

1. stop `firecrawl-api`;
2. enqueue a deterministic Scrape;
3. poll Supabase and assert the run remains `queued` with `attempt=0` for two
   worker poll intervals;
4. assert the platform management health summary is degraded while `/api/health`
   and an already active Gov-Agent query remain available;
5. start `firecrawl-api`; and
6. assert the same platform run completes without exceeding `max_attempts`.

Always restart the service in `try/finally`.

- [ ] **Step 4: Add a Playwright-interruption test**

Create a JavaScript-only Scrape, stop `firecrawl-playwright` after Firecrawl API
is healthy, and assert the run records `PLAYWRIGHT_UNAVAILABLE` as retryable.
Restart Playwright and assert:

```typescript
expect(run.attempt).toBeGreaterThanOrEqual(1);
expect(run.attempt).toBeLessThanOrEqual(run.max_attempts);
expect(run.state).toBe("completed");
```

Verify the recovered candidate contains the rendered marker. Use one serial
desktop project and restore Playwright in `finally`.

- [ ] **Step 5: Add the active-knowledge continuity assertion**

Within the API-interruption test, Keep and activate one marker before stopping
Firecrawl. During the outage, ask Gov-Agent for that marker and assert the
serving mapping and citation remain present. Also assert no candidate created
during the outage becomes serving without Keep.

- [ ] **Step 6: Retain failure artifacts and serialize the destructive project**

Configure the Firecrawl E2E project for:

```typescript
trace: "retain-on-failure",
screenshot: "only-on-failure",
video: "retain-on-failure",
workers: 1,
```

Keep the normal platform projects unchanged.

- [ ] **Step 7: Run the complete local Firecrawl acceptance suite**

Run only after setting the existing explicit Supabase confirmation variables:

```bash
systems/platform/scripts/firecrawl-e2e
```

Expected: Scrape, Batch Scrape, Map, Crawl, JavaScript rendering, both
dependency interruptions, candidate isolation, Keep, activation, Knowledge,
and Gov-Agent assertions PASS; the Compose project and ephemeral volumes no
longer exist when the command exits.

- [ ] **Step 8: Commit local acceptance**

```bash
git add systems/platform/web/tests/e2e \
  systems/platform/web/playwright.config.ts
git diff --cached --check
git commit -m "test(platform): verify remote Firecrawl failure semantics"
```

---

### Task 6: Add Image-Size Preflight and Project-Scoped Cleanup Planning

**Files:**
- Create: `systems/ai-plane/release/docker_artifacts.py`
- Create: `systems/ai-plane/tests/unit/test_docker_artifacts.py`
- Modify: `systems/ai-plane/firecrawl/images.lock.json`

**Interfaces:**
- Consumes: exact image references and measured sizes from `images.lock.json`, root filesystem statistics, Docker image/container inspection, AI-plane state directory, and current release symlink.
- Produces: `preflight`, `record-active`, `cleanup-plan`, and `cleanup` CLI commands; JSON reports with `freeBytes`, `missingCompressedBytes`, `missingUnpackedBytes`, `reserveBytes`, and `projectedFreeBytes`.

- [ ] **Step 1: Write failing unit tests for reserve math and cleanup exclusions**

Create tests for pure functions:

```python
GIB = 1024**3


def test_reserve_is_greater_of_twenty_gib_or_ten_percent() -> None:
    assert safety_reserve(194 * GIB) == 20 * GIB
    assert safety_reserve(300 * GIB) == 30 * GIB


def test_preflight_counts_only_missing_download_and_unpack_cost() -> None:
    images = [
        LockedImage("api@sha256:" + "a" * 64, 3 * GIB, 5 * GIB),
        LockedImage("redis@sha256:" + "b" * 64, 1 * GIB, 2 * GIB),
    ]
    report = calculate_preflight(
        total_bytes=194 * GIB,
        free_bytes=40 * GIB,
        images=images,
        present_references={images[1].reference},
    )
    assert report.missing_compressed_bytes == 3 * GIB
    assert report.missing_unpacked_bytes == 5 * GIB
    assert report.projected_free_bytes == 32 * GIB
    assert report.allowed is True


def test_cleanup_never_selects_active_in_use_or_unmanaged_images() -> None:
    assert cleanup_image_ids(
        managed={"sha256:old", "sha256:active", "sha256:shared"},
        active={"sha256:active"},
        in_use={"sha256:active", "sha256:shared"},
    ) == {"sha256:old"}


def test_release_cleanup_keeps_only_the_active_directory() -> None:
    assert inactive_release_names(
        {"commit-a", "commit-b", ".extract.123"},
        active="commit-b",
    ) == {"commit-a", ".extract.123"}
```

Add a source check that forbids `docker system prune`, unscoped
`docker image prune`, volume deletion, and recursive deletion outside the
validated `releases` directory.

- [ ] **Step 2: Run the unit test and confirm the release utility is absent**

Run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_docker_artifacts.py -q
```

Expected: FAIL because `docker_artifacts.py` does not exist.

- [ ] **Step 3: Implement immutable lock parsing and size resolution**

Define:

```python
@dataclass(frozen=True)
class LockedImage:
    reference: str
    compressed_bytes: int
    unpacked_bytes: int


@dataclass(frozen=True)
class PreflightReport:
    total_bytes: int
    free_bytes: int
    missing_compressed_bytes: int
    missing_unpacked_bytes: int
    reserve_bytes: int
    projected_free_bytes: int
    allowed: bool
```

`resolve-lock` must:

1. reject any reference without `@sha256:<64 lowercase hex>`;
2. pull each exact reference on the review workstation;
3. read compressed linux/amd64 layer bytes from its manifest;
4. read unpacked bytes from `docker image inspect --format '{{.Size}}'`;
5. write the numbers atomically into `images.lock.json`; and
6. leave the reference unchanged.

Run:

```bash
python3 systems/ai-plane/release/docker_artifacts.py resolve-lock \
  --lock systems/ai-plane/firecrawl/images.lock.json
git diff -- systems/ai-plane/firecrawl/images.lock.json
```

Review that every `compressedBytes` and `unpackedBytes` is a positive integer
and commit those measurements; the production server never resolves tags or
sizes during deployment.

- [ ] **Step 4: Implement conservative disk preflight**

Calculate:

```python
reserve = max(20 * 1024**3, math.ceil(total_bytes * 0.10))
acquisition_cost = missing_compressed_bytes + missing_unpacked_bytes
projected_free = free_bytes - acquisition_cost
allowed = projected_free >= reserve
```

`preflight` exits `0` when allowed and `65` when rejected. Write its report
atomically even on rejection. Validate both Firecrawl secrets are at least 32
characters and are not equal to either example value before returning allowed.

- [ ] **Step 5: Implement managed and active inventories**

Use these state files:

```text
state/managed-images.json
state/active-images.json
state/cleanup-plan.json
```

`record-active --compose-json` reads every effective service image, resolves its
local image ID and repo digest, and writes the release commit plus exact set.
`record-managed` adds only image IDs acquired or built by this release workflow.
Never infer ownership from all Docker images on the host.

- [ ] **Step 6: Implement cleanup target resolution and revalidation**

`cleanup-plan` computes:

- stopped containers carrying label
  `com.docker.compose.project=faishal-gemastik-ai-plane`;
- managed image IDs absent from active inventory and absent from every
  container, including other projects;
- dedicated builder name `gemastik-ai-plane-builder`; and
- immediate child release directories other than the resolved active release.

The plan contains no volumes or data paths. `cleanup` rereads active containers
and the current symlink immediately before each deletion, aborting if either
changed since planning.

- [ ] **Step 7: Run unit tests and inspect the resolved lock**

Run:

```bash
cd systems/ai-plane
python3 -m pytest tests/unit/test_docker_artifacts.py -q
python3 release/docker_artifacts.py preflight \
  --lock firecrawl/images.lock.json \
  --root / \
  --report /tmp/firecrawl-preflight.json
jq . /tmp/firecrawl-preflight.json
```

Expected: tests PASS and the report contains all six required byte fields plus
the five exact references.

- [ ] **Step 8: Commit inventory and preflight logic**

```bash
git add systems/ai-plane/release/docker_artifacts.py \
  systems/ai-plane/tests/unit/test_docker_artifacts.py \
  systems/ai-plane/firecrawl/images.lock.json
git diff --cached --check
git commit -m "feat(release): add AI-plane disk and artifact inventory"
```

---

### Task 7: Make AI-Plane Deployment Verify Before Activation and Cleanup

**Files:**
- Modify: `systems/ai-plane/release/remote-release.sh:1-119`
- Modify: `systems/ai-plane/release/verify-release.sh:1-79`
- Modify: `scripts/ai-plane-release:1-83`
- Modify: `systems/ai-plane/tests/release/test_release_scripts.bats:1-22`

**Interfaces:**
- Consumes: release archive, `RELEASE_COMMIT`, `RELEASE_MANIFEST.sha256`, AI-plane environment, Task 6 artifact CLI, and dedicated builder `gemastik-ai-plane-builder`.
- Produces: local commands `package`, `deploy`, `rollback <40-char-commit>`, `retry <40-char-commit>`, `status`, `verify`, `cleanup`, and `abandon <40-char-commit>`; successful deploy leaves one active release and one active image inventory.

- [ ] **Step 1: Expand Bats coverage with Docker and filesystem stubs**

Add tests that prove:

1. Firecrawl Compose and lock files are packaged;
2. preflight rejection never pulls, builds, starts, or switches `current`;
3. failed verification restores the prior runtime, retains the candidate
   directory, and does not call cleanup;
4. successful verification records active inventory before switching
   `current`;
5. successful cleanup keeps only the active release and never removes active or
   shared images;
6. `rollback <commit>` packages that exact Git commit rather than using a local
   retained release;
7. `retry <commit>` reuses a retained, manifest-verified failed candidate and
   still verifies before activation; and
8. only explicit `abandon` removes a failed candidate directory.

Use a stub `docker` executable that logs arguments and returns deterministic
Compose/image JSON; do not require a daemon in Bats.

- [ ] **Step 2: Run Bats and confirm the current script switches too early**

Run:

```bash
bats systems/ai-plane/tests/release/test_release_scripts.bats
```

Expected: FAIL because deploy currently only extracts and switches the symlink.

- [ ] **Step 3: Generalize packaging to a reviewed commit**

Refactor `package` around:

```bash
package_commit="${AI_PLANE_RELEASE_REF:-HEAD}"
commit="$(git rev-parse --verify "$package_commit^{commit}")"
```

Keep the clean-worktree requirement for `HEAD`. For a historical rollback
commit, archive directly from that commit and include all `systems/ai-plane`
files, including `compose.firecrawl.yml` and both lock files.

Implement local rollback:

```bash
rollback)
  commit="${2:-}"
  [[ "$commit" =~ ^[a-f0-9]{40}$ ]] || die "rollback requires a 40-character commit"
  archive="$(mktemp "/tmp/ai-plane-rollback.$commit.XXXXXX.tar")"
  AI_PLANE_RELEASE_REF="$commit" "$0" package --output "$archive"
  "$0" deploy "$archive"
  rm -f -- "$archive"
  ;;
```

- [ ] **Step 4: Keep `current` unchanged while deploying a candidate**

In remote `deploy`:

1. extract and verify the archive under `releases/<commit>`;
2. render candidate Compose using
   `AI_PLANE_RELEASE_SHA=<commit>` and
   `AI_PLANE_HOME=<validated-root>`;
3. write `logs/<commit>/disk-before.json`;
4. run Task 6 preflight;
5. record exact missing references in managed inventory;
6. pull immutable images;
7. create/use `gemastik-ai-plane-builder` and build project images;
8. write `disk-after-acquire.json`;
9. start with `up -d --remove-orphans --wait`;
10. run release verification and Firecrawl smoke;
11. record active image IDs/digests;
12. atomically switch `current`; and
13. run post-success cleanup and write `disk-after-cleanup.json`.

All candidate Compose commands must use the candidate path directly; do not
read through `current` before Step 12.

- [ ] **Step 5: Restore runtime but retain diagnostics on failed verification**

Capture the old resolved `current` before candidate startup. On verification
failure:

- stop candidate-only containers;
- if an old release exists, run its exact Compose `up -d --remove-orphans --wait`;
- do not change `current`;
- do not delete the candidate directory, candidate images, logs, reports, or
  build cache; and
- exit nonzero with the candidate commit and log directory.

If no old release exists, stop the candidate project and leave `current`
absent.

- [ ] **Step 6: Verify the effective service boundary dynamically**

Replace the hard-coded total service count in `verify-release.sh` with:

```bash
firecrawl_services=(
  firecrawl-api
  firecrawl-playwright
  firecrawl-redis
  firecrawl-rabbitmq
  firecrawl-postgres
)
```

For each service, require a container, running status, and healthy status.
Verify:

- API responds at `http://127.0.0.1:3002/`;
- effective API command contains `harness.js --start-docker`;
- every effective Firecrawl image matches `@sha256:`;
- API published binding is exactly `127.0.0.1:3002`;
- no other Firecrawl port is published;
- Postgres data mount resolves under
  `$AI_PLANE_HOME/data/firecrawl-postgres`; and
- no proxy or disabled-blocklist environment key exists.

Keep existing AI-plane model and revision checks.

- [ ] **Step 7: Run scoped cleanup only after verification**

After activation:

```bash
python3 "$target/systems/ai-plane/release/docker_artifacts.py" cleanup-plan \
  --root "$root" \
  --state-dir "$state" \
  --active-release "$commit" \
  --output "$state/cleanup-plan.json"
python3 "$target/systems/ai-plane/release/docker_artifacts.py" cleanup \
  --root "$root" \
  --state-dir "$state" \
  --plan "$state/cleanup-plan.json"
docker buildx prune --builder gemastik-ai-plane-builder --force
```

The Python command removes only planned stopped containers, safe managed
images, and inactive release directories. The final command targets only the
dedicated builder.

- [ ] **Step 8: Add explicit retry, cleanup, and abandonment commands**

`retry <commit>` accepts only a retained 40-character non-active candidate,
rechecks its release manifest, and reruns the same preflight → acquisition →
startup → verification → activation sequence without extracting a second
directory. `cleanup` reruns inventory resolution against the current active
release. `abandon <commit>` accepts only a 40-character non-active release
directory, prints its managed image and directory plan, then removes only those
targets. Reject the active commit, the root directory, unresolved symlinks, and
names outside `releases/<40-hex>`.

- [ ] **Step 9: Run release tests and shell syntax checks**

Run:

```bash
bash -n scripts/ai-plane-release \
  systems/ai-plane/release/remote-release.sh \
  systems/ai-plane/release/verify-release.sh
bats systems/ai-plane/tests/release/test_release_scripts.bats
```

Expected: PASS, and the stub log proves cleanup appears only after verification.

- [ ] **Step 10: Commit release orchestration**

```bash
git add scripts/ai-plane-release \
  systems/ai-plane/release/remote-release.sh \
  systems/ai-plane/release/verify-release.sh \
  systems/ai-plane/tests/release/test_release_scripts.bats
git diff --cached --check
git commit -m "feat(release): activate and clean verified AI-plane releases"
```

---

### Task 8: Automate Safe Cutover State and Remote Migration Verification

**Files:**
- Create: `systems/platform/web/lib/web-scraping/cutover.ts`
- Create: `systems/platform/web/scripts/firecrawl-cutover.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-cutover.test.ts`
- Modify: `systems/platform/web/package.json:5-23`
- Create: `scripts/verify-firecrawl-migration`
- Create: `scripts/tests/verify-firecrawl-migration.bats`

**Interfaces:**
- Consumes: stopped production `platform-scraping-worker`, existing Supabase run columns, `ai-server` SSH config, platform Compose, and required smoke environment variables.
- Produces: `npm run firecrawl:cutover -- prepare|status|resume` JSON evidence and `scripts/verify-firecrawl-migration` remote/tunnel/network evidence.

- [ ] **Step 1: Write failing unit tests for cutover state preservation**

Define a fake store and assert:

```typescript
const report = await prepareFirecrawlCutover(store, now);
expect(store.requeueForCutover).toHaveBeenCalledWith({
  runIds: ["run-a", "run-b"],
  availableAt: now,
  failureCode: "FIRECRAWL_CUTOVER_RETRY",
  clearFirecrawlJobId: true,
});
expect(report).toEqual({
  activeRunIds: ["run-a", "run-b"],
  requeued: 2,
  candidatesDeleted: 0,
  servingMappingsChanged: 0,
});
```

Also reject preparation while a worker heartbeat is newer than 90 seconds and
verify `status` never mutates data.

- [ ] **Step 2: Run the cutover test and confirm the module is absent**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-cutover.test.ts
```

Expected: FAIL because the cutover functions do not exist.

- [ ] **Step 3: Implement the cutover library without a migration**

Define:

```typescript
export type FirecrawlCutoverStore = {
  latestWorkerHeartbeat(): Promise<string | null>;
  listActiveRuns(): Promise<Array<{ id: string; state: string; firecrawlJobId: string | null }>>;
  requeueForCutover(input: {
    runIds: string[];
    availableAt: string;
    failureCode: "FIRECRAWL_CUTOVER_RETRY";
    clearFirecrawlJobId: true;
  }): Promise<number>;
  countCandidates(runIds: string[]): Promise<number>;
  countServingMappings(): Promise<number>;
};
```

`prepareFirecrawlCutover` requires a stale/absent heartbeat, inventories active
states `claiming`, `submitted`, `acquiring`, `processing`, and `cancelling`,
then conditionally updates those runs to `queued`, clears leases and remote job
IDs, and records `FIRECRAWL_CUTOVER_RETRY`. It compares candidate and serving
mapping counts before and after and aborts if either decreases.

- [ ] **Step 4: Add the operator CLI and package script**

Add:

```json
"firecrawl:cutover": "tsx --env-file-if-exists=.env.local --conditions=react-server scripts/firecrawl-cutover.ts"
```

Commands:

- `prepare --output /absolute/evidence/cutover-prepare.json`
- `status --output /absolute/evidence/cutover-status.json`
- `resume --output /absolute/evidence/cutover-resume.json`

Use exclusive file creation for evidence and print no URL, content, credential,
candidate object key, or secret.

- [ ] **Step 5: Write Bats tests for remote verification gates**

Stub `ssh`, `docker`, `curl`, and `nc`. Assert the script refuses to run unless
all four variables are set:

```text
FIRECRAWL_SMOKE_FETCH_URL
FIRECRAWL_SMOKE_JS_URL
FIRECRAWL_SMOKE_JS_MARKER
AI_SERVER_PUBLIC_ADDRESS
```

Assert it checks AI-server loopback binding, platform tunnel reachability,
normal scrape, JavaScript marker, blocked loopback target, and direct external
port failure.

- [ ] **Step 6: Implement remote migration verification**

`scripts/verify-firecrawl-migration` must:

1. call `scripts/ai-plane-release verify`;
2. use SSH `ss -ltn` to require `127.0.0.1:3002` and reject
   `0.0.0.0:3002`/`[::]:3002`;
3. execute `nc -z 127.0.0.1 3002` inside `ai-plane-tunnel`;
4. POST `/v2/scrape` through `http://ai-plane-tunnel:3002` for the fetch URL;
5. POST the JavaScript URL and require the configured marker;
6. POST `http://127.0.0.1:3002/` as a scrape target and require a blocklist
   rejection;
7. run `nc -z -w 3 "$AI_SERVER_PUBLIC_ADDRESS" 3002` from the platform host and
   fail if it connects; and
8. copy the three disk reports plus active inventory into the requested evidence
   directory.

Print only status codes, job IDs, marker presence, service names, image digests,
and disk byte counts.

- [ ] **Step 7: Run cutover and remote-script tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-cutover.test.ts
npm run typecheck --workspace @gemastik/platform-web
bash -n scripts/verify-firecrawl-migration
bats scripts/tests/verify-firecrawl-migration.bats
```

Expected: PASS.

- [ ] **Step 8: Commit cutover and remote verification tooling**

```bash
git add systems/platform/web/lib/web-scraping/cutover.ts \
  systems/platform/web/scripts/firecrawl-cutover.ts \
  systems/platform/web/tests/unit/web-scrape-cutover.test.ts \
  systems/platform/web/package.json \
  scripts/verify-firecrawl-migration \
  scripts/tests/verify-firecrawl-migration.bats
git diff --cached --check
git commit -m "feat(operations): automate Firecrawl cutover verification"
```

---

### Task 9: Update Operations, Acceptance Evidence, and Run the Migration Gate

**Files:**
- Modify: `README.md:29-69,163-207`
- Modify: `systems/platform/README.md:6-79`
- Modify: `docs/operations/firecrawl-admin-scraping.md:1-281`
- Modify: `docs/operations/lightrag-ai-plane.md:86-166`
- Modify: `docs/operations/monorepo-compose.md:1-216`
- Modify: `docs/quality/firecrawl-admin-scraping-acceptance.md:1-69`

**Interfaces:**
- Consumes: Tasks 1–8 commands, service names, evidence JSON, and approved cutover/rollback order.
- Produces: one executable runbook and an evidence matrix whose result cells remain `PENDING` until commands have actually run.

- [ ] **Step 1: Write a documentation contract test before editing prose**

Add assertions to the appropriate existing project-contract test that require:

```typescript
for (const token of [
  "systems/ai-plane/compose.firecrawl.yml",
  "http://ai-plane-tunnel:3002",
  "node dist/src/harness.js --start-docker",
  "direct outbound",
  "URL validation",
  "Firecrawl blocklist",
  "20 GiB",
  "10%",
  "scripts/ai-plane-release rollback",
  "scripts/verify-firecrawl-migration",
]) {
  expect(allOperationalDocs).toContain(token);
}
expect(allOperationalDocs).not.toContain("firecrawl-egress-proxy");
```

- [ ] **Step 2: Run the documentation contract and confirm old topology text fails**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/project-contract.test.ts
```

Expected: FAIL because the runbook still documents eight local containers and
proxy-only egress.

- [ ] **Step 3: Update README ownership and startup guidance**

Document:

- platform production owns `platform-scraping-worker`, not Firecrawl;
- AI plane owns the five-service Firecrawl module;
- aggregate/standalone development uses the private tunnel by default;
- `systems/platform/scripts/firecrawl-e2e` is the only local Firecrawl startup;
- only AI-server loopback port 3002 is published; and
- Gov-Agent and existing active knowledge remain available during Firecrawl
  outages.

- [ ] **Step 4: Rewrite the Firecrawl operations runbook around the approved topology**

Include exact sections for:

1. AI-plane and platform environment ownership;
2. digest upgrade workflow and `images.lock.json` size resolution;
3. five-service resource table;
4. direct outbound residual risk and accepted controls;
5. health/readiness and worker claim behavior;
6. local E2E startup/automatic teardown;
7. release preflight and all three disk reports;
8. project-scoped cleanup and explicit failed-release abandonment;
9. step-by-step cutover;
10. pull-based rollback;
11. no-backup implications for Firecrawl internal state; and
12. recovery from tunnel, API, Playwright, Redis, RabbitMQ, and Postgres loss.

Before cutover, require `PREVIOUS_PLATFORM_COMMIT` to resolve to the currently
deployed 40-character commit. Capture the old platform Firecrawl container
IDs, image IDs/repo digests, network IDs, and Postgres volume name in the
evidence directory. Stop but retain those objects until the new-path acceptance
suite and the rollback smoke both pass.

Before submitting the first smoke request, query the new NUQ tables and record
that queued/active counts are zero. Do not export, import, copy, or mount the
platform-host Firecrawl Postgres, Redis, or RabbitMQ state into the AI server.

Use the exact cutover order:

```text
package AI-plane release → disk preflight/acquire → start five AI services →
verify loopback/private exposure → stop scraping worker →
prepare Supabase retries → deploy tunnel endpoint → tunnel fetch/JS smoke →
start exactly one scraping worker → resume eligible runs → full acceptance →
remove retained platform-host Firecrawl objects → AI project-scoped cleanup
```

Document the rollback smoke as seven explicit actions:

```text
stop scraping worker → restore PREVIOUS_PLATFORM_COMMIT and local endpoint →
pull/rebuild that revision's recorded images → start old Firecrawl topology →
verify health and representative scrape → start exactly one scraping worker →
requeue eligible interrupted platform runs
```

After the rollback smoke, redeploy the migration release and rerun remote
verification. Only then remove the recorded stopped platform Firecrawl
containers, `platform_firecrawl_postgres` volume, and unused
`platform_firecrawl-*` networks after revalidating that none is running or
mounted. This one-time acceptance-gated removal is separate from the AI-plane
artifact cleanup, whose volume exclusion remains absolute.

- [ ] **Step 5: Update AI-plane release and recovery documentation**

Replace manual build/start instructions with:

```bash
scripts/ai-plane-release package --output /tmp/ai-plane-release.tar
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
scripts/ai-plane-release verify
```

Document rollback as:

```bash
scripts/ai-plane-release rollback 0123456789abcdef0123456789abcdef01234567
```

State that this checks out/packages that commit, re-pulls immutable digests,
restores its Compose project, and then reruns health/smoke. Explain that a
successful release retains no previous local release, while a failed candidate
can be retried in place with:

```bash
scripts/ai-plane-release retry 0123456789abcdef0123456789abcdef01234567
```

or explicitly abandoned with:

```bash
scripts/ai-plane-release abandon 0123456789abcdef0123456789abcdef01234567
```

- [ ] **Step 6: Replace stale acceptance claims with executable evidence rows**

Retain the existing product-flow rows, correct obsolete file/test names, and
add rows for:

- exactly five AI-plane Firecrawl services;
- harness command;
- five digest-pinned images;
- loopback-only port;
- no proxy/bypass environment;
- no platform-host runtime;
- port-3002 tunnel;
- pre-claim readiness;
- missing-job/new-attempt recovery;
- fetch and JavaScript E2E;
- API and Playwright bounded retry;
- candidate non-serving before Keep;
- active knowledge during outage;
- blocked private target;
- empty initial AI-server queues and no copied internal state;
- disk reports at three stages;
- active-image inventory;
- active-only release retention;
- cleanup exclusion of volumes/data/other projects; and
- rollback smoke.

Use `PENDING` for remote/cutover result cells until evidence files are attached.

- [ ] **Step 7: Run static, unit, contract, and local E2E gates**

Run:

```bash
npm run verify:compose
cd systems/ai-plane
python3 -m pytest tests/unit/test_firecrawl_compose.py \
  tests/unit/test_docker_artifacts.py -q
cd ../..
bats systems/ai-plane/tests/release/test_release_scripts.bats
bats scripts/tests/verify-firecrawl-migration.bats
npm test --workspace @gemastik/platform-web -- \
  tests/unit/firecrawl-compose.test.ts \
  tests/unit/firecrawl-e2e-compose.test.ts \
  tests/unit/scraping-worker-heartbeat.test.ts \
  tests/unit/web-scrape-worker.test.ts \
  tests/unit/web-scrape-cutover.test.ts \
  tests/contract/firecrawl-adapter.test.ts \
  tests/project-contract.test.ts
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
systems/platform/scripts/firecrawl-e2e
```

Expected: all static/unit/contract checks PASS and the explicit local suite
passes without contacting the AI server.

- [ ] **Step 8: Execute the production cutover gate and capture evidence**

With one production worker stopped:

```bash
npm run firecrawl:cutover --workspace @gemastik/platform-web -- \
  prepare --output /var/tmp/firecrawl-evidence/cutover-prepare.json
scripts/ai-plane-release deploy /tmp/ai-plane-release.tar
scripts/verify-firecrawl-migration \
  --evidence-dir /var/tmp/firecrawl-evidence
npm run firecrawl:cutover --workspace @gemastik/platform-web -- \
  resume --output /var/tmp/firecrawl-evidence/cutover-resume.json
```

Start exactly one `platform-scraping-worker`, run the complete acceptance suite,
then smoke-test the complete platform-plus-AI rollback to
`PREVIOUS_PLATFORM_COMMIT`. Redeploy the migration, rerun remote verification,
remove the recorded stopped local Firecrawl containers/network/volume, run
AI-plane project-scoped cleanup, and capture the final disk report. Mark each
evidence row PASS only after its command and artifact have been reviewed.

- [ ] **Step 9: Commit documentation and evidence contracts**

```bash
git add README.md systems/platform/README.md \
  docs/operations/firecrawl-admin-scraping.md \
  docs/operations/lightrag-ai-plane.md \
  docs/operations/monorepo-compose.md \
  docs/quality/firecrawl-admin-scraping-acceptance.md \
  systems/platform/web/tests/project-contract.test.ts
git diff --cached --check
git commit -m "docs: publish Firecrawl AI-server migration runbook"
```

- [ ] **Step 10: Run the repository-wide final gate**

Run:

```bash
npm run verify
```

Expected: PASS. The migration is complete only after the remote evidence rows,
cleanup report, and rollback smoke are also PASS.
