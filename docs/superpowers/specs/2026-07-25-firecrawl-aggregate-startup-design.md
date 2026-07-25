# Design Specification: Firecrawl Stack Integration into Aggregate Startup

**Date:** 2026-07-25  
**Status:** Approved  
**Target Workspaces:** Root (`gemastik`), `systems/platform`

---

## 1. Context & Objectives

The Gemastik monorepo combines the Platform web app, PPID services, and administrative AI agents into a single repository. Platform web includes web scraping capabilities powered by an internal Firecrawl infrastructure stack (`firecrawl-api`, `firecrawl-worker`, `firecrawl-nuq-worker`, `firecrawl-playwright`, `firecrawl-egress-proxy`, `firecrawl-redis`, `firecrawl-rabbitmq`, `firecrawl-postgres`) and a background scraping worker (`platform-scraping-worker`).

Previously, Firecrawl services were defined in `systems/platform/compose.yml`, but `platform-scraping-worker` was hidden behind a `worker` compose profile and missing from the aggregate root development stack (`compose.dev.yml`).

This design specifies the integration of the Firecrawl stack and `platform-scraping-worker` into the aggregate startup workflow (`npm run dev` and `npm run up`), ensuring out-of-the-box availability, environment consistency, and automatic repository verification.

---

## 2. System Architecture & Container Topology

When running the aggregate stack (`npm run dev` or `npm run up`), Docker Compose includes both `systems/platform/compose.yml` and `systems/ppid/compose.yml` via root `compose.yml` and applies `compose.dev.yml` in development mode.

### 2.1 Active Service Inventory

1. **Platform Plane:**
   - `platform-web`: Next.js web application (Host port 3000 in dev/prod).
   - `platform-scraping-worker`: Background worker processing web scraping jobs queued by `platform-web`.

2. **Firecrawl Infrastructure Stack (Internal Platform Subsystem):**
   - `firecrawl-api`: REST API server handling scraping/crawling endpoints (Internal port 3002).
   - `firecrawl-worker`: Queue worker executing core scraping requests.
   - `firecrawl-nuq-worker`: Nuq queue worker for background crawl jobs.
   - `firecrawl-playwright`: Playwright headless browser service (Internal port 3000).
   - `firecrawl-egress-proxy`: Outbound proxy enforcing domain blocklists and E2E test fixtures (Internal port 3128).
   - `firecrawl-redis`: Redis instance for queue management and rate limiting (Internal port 6379).
   - `firecrawl-rabbitmq`: RabbitMQ broker for async queue messaging (Internal port 5672).
   - `firecrawl-postgres`: PostgreSQL database for crawl state storage (Internal port 5432).

3. **PPID Plane:**
   - `ppid-mcp-server`: Model Context Protocol server exposing institution tools (Port 8001 in dev).
   - `ppid-api`: FastAPI backend service (Port 8000).
   - `ppid-web`: Vite portal frontend (Port 5173 / 8080).

### 2.2 Network Topology & Security Boundaries

- `platform-scraping` (internal bridge): Connects `platform-web` and `platform-scraping-worker` directly to `firecrawl-api`.
- `firecrawl-backend` (internal bridge): Connects all Firecrawl internal infrastructure containers (`api`, `worker`, `nuq-worker`, `playwright`, `redis`, `rabbitmq`, `postgres`, `egress-proxy`).
- `firecrawl-egress` (bridge, attachable): Connects `firecrawl-egress-proxy` to external outbound network / test fixtures.
- `gemastik_default` (external bridge): Shared monorepo network for cross-plane MCP and inter-service HTTP communication.

---

## 3. Environment & Development Overrides

### 3.1 Root `compose.dev.yml` Updates

1. **Add `platform-scraping-worker` to Dev Stack:**
   ```yaml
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
   ```

2. **Network Connection for `platform-web`:**
   Add `platform-scraping` to `platform-web` networks in root `compose.dev.yml` to enable direct container-to-container calls to `firecrawl-api`.

3. **Root Network Volume & Service Declarations:**
   Declare `platform-scraping` network in root `compose.dev.yml` if referenced by dev overrides.

### 3.2 Environment Variables (`.env` and `.env.example`)

Ensure root `.env.example` and `.env` contain required defaults for Firecrawl and Scraping Worker:

```env
# Firecrawl variables
FIRECRAWL_POSTGRES_PASSWORD=replace-with-at-least-32-random-characters
FIRECRAWL_CRAWL_CONCURRENCY=4
FIRECRAWL_MAX_CONCURRENT_JOBS=2
FIRECRAWL_BROWSER_POOL_SIZE=2
SCRAPING_GLOBAL_CONCURRENCY=2
SCRAPING_INSTITUTION_CONCURRENCY=1
```

---

## 4. Verification & Automated Testing

### 4.1 Verification Scripts

- **`scripts/verify-compose.sh`:** Verifies that both production (`compose.yml`) and development (`compose.yml` + `compose.dev.yml`) configurations evaluate without errors under `.env.example`.
- **`scripts/verify-compose-paths.mjs`:** Validates that bind volumes, build contexts, and environment variable requirements for platform and Firecrawl services are met in both standalone and aggregate modes.

### 4.2 Verification Execution

Verification will be confirmed by running:
```bash
npm run verify
```

---

## 5. Implementation Steps Summary

1. Update root `compose.dev.yml` to include `platform-scraping-worker`, configure `platform-scraping` network, and map dev volumes.
2. Ensure root `.env.example` contains `SCRAPING_GLOBAL_CONCURRENCY` and `SCRAPING_INSTITUTION_CONCURRENCY` defaults.
3. Update `scripts/verify-compose.sh` / `scripts/verify-compose-paths.mjs` if needed to validate the updated compose layout.
4. Execute `npm run verify` to confirm all validation checks pass.
