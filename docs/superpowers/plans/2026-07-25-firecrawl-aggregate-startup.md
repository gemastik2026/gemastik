# Firecrawl Stack Integration into Aggregate Startup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the Firecrawl infrastructure stack and `platform-scraping-worker` into the aggregate monorepo development workflow (`npm run dev` / `compose.dev.yml`) with automated compose verification.

**Architecture:** Update root `compose.dev.yml` to include `platform-scraping-worker` dev overrides and network bindings, add scraping worker variables to root `.env.example`, fix standalone network resetting in `systems/platform/compose.dev.yml`, and extend `scripts/verify-compose-paths.mjs` to validate the aggregate scraping worker configuration.

**Tech Stack:** Docker Compose v2, Node.js (ESM), Bash, YAML.

---

### File Structure & Changes

| File Path | Action | Description |
| --- | --- | --- |
| `.env.example` | Modify | Add `SCRAPING_GLOBAL_CONCURRENCY` and `SCRAPING_INSTITUTION_CONCURRENCY` defaults under Firecrawl variables. |
| `systems/platform/compose.dev.yml` | Modify | Add `networks: !reset []` to `platform-web` so standalone development mode cleanly resets base networks when using `network_mode: host`. |
| `compose.dev.yml` | Modify | Add `platform-scraping-worker` service override with dev target, network attachments, and volume mounts; attach `platform-web` to `platform-scraping` network. |
| `scripts/verify-compose-paths.mjs` | Modify | Add aggregate development assertions checking `platform-scraping-worker` environment variables and network dependencies. |

---

### Task 1: Update Root `.env.example` with Scraping Worker Concurrency Variables

**Files:**
- Modify: `.env.example:48-54`

- [ ] **Step 1: Write a check to verify missing variables in `.env.example`**

Run:
```bash
grep -E "SCRAPING_GLOBAL_CONCURRENCY|SCRAPING_INSTITUTION_CONCURRENCY" .env.example || echo "MISSING_ENV_VARS"
```
Expected: `MISSING_ENV_VARS`

- [ ] **Step 2: Add scraping concurrency variables to `.env.example`**

Update `.env.example` lines 48-54:
```env
# Firecrawl variables
FIRECRAWL_POSTGRES_PASSWORD=replace-with-at-least-32-random-characters
FIRECRAWL_CRAWL_CONCURRENCY=4
FIRECRAWL_MAX_CONCURRENT_JOBS=2
FIRECRAWL_BROWSER_POOL_SIZE=2
SCRAPING_GLOBAL_CONCURRENCY=2
SCRAPING_INSTITUTION_CONCURRENCY=1
```

- [ ] **Step 3: Run check to verify variables are present**

Run:
```bash
grep -E "SCRAPING_GLOBAL_CONCURRENCY|SCRAPING_INSTITUTION_CONCURRENCY" .env.example
```
Expected output:
```text
SCRAPING_GLOBAL_CONCURRENCY=2
SCRAPING_INSTITUTION_CONCURRENCY=1
```

- [ ] **Step 4: Commit**

Run:
```bash
git add .env.example
git commit -m "chore: add scraping concurrency variables to root .env.example"
```

---

### Task 2: Fix Standalone Platform Dev Compose Network Reset

**Files:**
- Modify: `systems/platform/compose.dev.yml:1-20`

- [ ] **Step 1: Run compose config check on standalone platform dev stack to reproduce failure**

Run:
```bash
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env.example config -q
```
Expected: FAIL with `service platform-web declares mutually exclusive network_mode and networks: invalid compose project`

- [ ] **Step 2: Add `networks: !reset []` to `systems/platform/compose.dev.yml`**

Modify `systems/platform/compose.dev.yml`:
```yaml
services:
  platform-web:
    build:
      target: development
    environment:
      NODE_ENV: development
      OLLAMA_BASE_URL: http://127.0.0.1:11434
      LIGHTRAG_ADAPTER_URL: http://127.0.0.1:19621
      OLLAMA_MODEL: gemma4:31b

      GOV_AGENT_INSTITUTION_SLUG: pemkab-bojonegoro
      GOV_AGENT_AGENT_NAME: PPID Agent
      GOV_AGENT_TRUSTED_IP_HEADER: x-real-ip
    network_mode: host
    networks: !reset []
    ports: !reset []
    volumes:
      - ./web:/usr/src/app/systems/platform/web
      - platform_web_node_modules:/usr/src/app/node_modules
      - platform_web_next:/usr/src/app/systems/platform/web/.next
```

- [ ] **Step 3: Verify standalone platform dev compose config evaluates cleanly**

Run:
```bash
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env.example config -q
```
Expected: Exit code 0 with no output (success).

- [ ] **Step 4: Commit**

Run:
```bash
git add systems/platform/compose.dev.yml
git commit -m "fix(platform): reset base networks in standalone platform dev compose"
```

---

### Task 3: Update Root `compose.dev.yml` to Include `platform-scraping-worker`

**Files:**
- Modify: `compose.dev.yml:1-69`

- [ ] **Step 1: Run check verifying `platform-scraping-worker` is absent from `compose.dev.yml`**

Run:
```bash
grep "platform-scraping-worker" compose.dev.yml || echo "NOT_FOUND"
```
Expected: `NOT_FOUND`

- [ ] **Step 2: Add `platform-scraping-worker` and network configuration to `compose.dev.yml`**

Update `compose.dev.yml`:
```yaml
services:
  platform-web:
    build:
      target: development
    depends_on: !reset []
    environment:
      NODE_ENV: development
      OLLAMA_BASE_URL: http://127.0.0.1:11434
      PLATFORM_MCP_AGGREGATE_DEV: "true"
    networks:
      - platform-scraping
      - default
    volumes:
      - ./systems/platform/web:/usr/src/app/systems/platform/web
      - platform_web_node_modules:/usr/src/app/node_modules
      - platform_web_next:/usr/src/app/systems/platform/web/.next

  platform-scraping-worker:
    build:
      target: development
    environment:
      NODE_ENV: development
      FIRECRAWL_BASE_URL: http://firecrawl-api:3002
      SCRAPING_GLOBAL_CONCURRENCY: ${SCRAPING_GLOBAL_CONCURRENCY:-2}
      SCRAPING_INSTITUTION_CONCURRENCY: ${SCRAPING_INSTITUTION_CONCURRENCY:-1}
    networks:
      - platform-scraping
      - default
    volumes:
      - ./systems/platform/web:/usr/src/app/systems/platform/web
      - platform_web_node_modules:/usr/src/app/node_modules

  ppid-mcp-server:
    build:
      target: development
    ports:
      - "${PPID_MCP_PORT:-8001}:8001"
    environment:
      PPID_MCP_PORT: 8001
      PPID_MCP_ACCESS_TOKEN: ${PPID_MCP_ACCESS_TOKEN:?Set PPID_MCP_ACCESS_TOKEN (minimum 32 characters)}
      PPID_MCP_ACCESS_TOKEN_NEXT: ${PPID_MCP_ACCESS_TOKEN_NEXT:-}
      PPID_MCP_REQUEST_TIMEOUT_MS: ${PPID_MCP_REQUEST_TIMEOUT_MS:-30000}
      PPID_MCP_SHUTDOWN_GRACE_MS: ${PPID_MCP_SHUTDOWN_GRACE_MS:-10000}
      PPID_MCP_RATE_LIMIT_PER_MINUTE: ${PPID_MCP_RATE_LIMIT_PER_MINUTE:-60}
      PPID_MCP_ALLOWED_ORIGINS: ${PPID_MCP_ALLOWED_ORIGINS:-}
      PPID_API_INTERNAL_URL: http://ppid-api:8000
      PPID_INTEGRATION_TOKEN: ${PPID_INTEGRATION_TOKEN:?Set PPID_INTEGRATION_TOKEN (minimum 32 characters)}
      PPID_MCP_CONTRACT_PATH: /usr/src/app/contracts/ppid-mcp-v2.json
      PPID_INTEGRATION_CONTRACT_PATH: /usr/src/app/systems/ppid/contracts/ppid-integration-v1.json
    volumes:
      - ./systems/ppid/mcp-server:/usr/src/app/systems/ppid/mcp-server
      - ./systems/ppid/contracts:/usr/src/app/systems/ppid/contracts
      - ./contracts:/usr/src/app/contracts
      - ppid_mcp_node_modules:/usr/src/app/node_modules

  ppid-api:
    build:
      target: development
    environment:
      ENVIRONMENT: development
      CORS_ORIGINS: ${CORS_ORIGINS:-http://localhost:5173,http://localhost:8000}
      COOKIE_SECURE: "false"
      UPLOAD_DIR: /app/uploads
    ports:
      - "8000:8000"
    volumes:
      - ./systems/ppid/api:/app
      - ppid_uploads_dev:/app/uploads

  ppid-web:
    build:
      target: development
    ports: !override
      - "5173:5173"
    environment:
      VITE_API_PROXY_TARGET: http://ppid-api:8000
    volumes:
      - ./systems/ppid/web:/app/systems/ppid/web
      - ppid_web_node_modules:/app/systems/ppid/web/node_modules

volumes:
  platform_web_node_modules:
  platform_web_next:
  ppid_mcp_node_modules:
  ppid_uploads_dev:
  ppid_web_node_modules:
```

- [ ] **Step 3: Run aggregate compose dev config check**

Run:
```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env.example config -q
```
Expected: Exit code 0 with no output.

- [ ] **Step 4: Commit**

Run:
```bash
git add compose.dev.yml
git commit -m "feat(compose): add platform-scraping-worker dev override and platform-scraping network bindings"
```

---

### Task 4: Extend `scripts/verify-compose-paths.mjs` for Scraping Worker Assertions

**Files:**
- Modify: `scripts/verify-compose-paths.mjs`

- [ ] **Step 1: Check `scripts/verify-compose-paths.mjs` for existing aggregate development checks**

Run:
```bash
grep -n "platform-scraping-worker" scripts/verify-compose-paths.mjs || echo "NOT_CHECKED"
```
Expected: `NOT_CHECKED`

- [ ] **Step 2: Add validation rules for `platform-scraping-worker` to `scripts/verify-compose-paths.mjs`**

Add the following validation block to `scripts/verify-compose-paths.mjs` around line 138 (inside the `development` section or right after `platform-web` validation):

```javascript
if (development && aggregate && config.services?.["platform-scraping-worker"]) {
  const workerEnv = config.services["platform-scraping-worker"].environment ?? {};
  if (workerEnv.NODE_ENV !== "development") {
    failures.push("platform-scraping-worker: aggregate development must set NODE_ENV=development");
  }
  if (workerEnv.FIRECRAWL_BASE_URL !== "http://firecrawl-api:3002") {
    failures.push(
      `platform-scraping-worker: aggregate development FIRECRAWL_BASE_URL must be http://firecrawl-api:3002, found: ${
        workerEnv.FIRECRAWL_BASE_URL ?? "<missing>"
      }`,
    );
  }
}
```

- [ ] **Step 3: Run compose verification script to confirm all checks pass**

Run:
```bash
scripts/verify-compose.sh
```
Expected: Exit code 0 with no errors.

- [ ] **Step 4: Commit**

Run:
```bash
git add scripts/verify-compose-paths.mjs
git commit -m "test(verify): validate platform-scraping-worker environment in aggregate compose verification"
```

---

### Task 5: Execute Full Repository Verification

**Files:**
- Verification only

- [ ] **Step 1: Run full verification suite**

Run:
```bash
npm run verify
```
Expected: PASS all checks (repository layout, ppid cutover, dockerfiles, linting, typechecking, tests, build, compose verification).

- [ ] **Step 2: Commit any final updates (if applicable)**

Run:
```bash
git status
```
Expected: clean working tree.
