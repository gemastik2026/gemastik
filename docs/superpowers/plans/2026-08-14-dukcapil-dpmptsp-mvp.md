# Dukcapil and DPMPTSP MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build two independently runnable, synthetic-data public-service systems (Dukcapil and DPMPTSP), expose their three MVP workflows through authenticated MCP, and register them with the existing Gov-Agent platform.

**Architecture:** Each institution owns a FastAPI domain API, SQLModel/PostgreSQL schema, minimal React/Vite citizen/officer portal, and Streamable HTTP MCP server. The Platform stores only institution-scoped MCP URLs and encrypted bearer credentials, discovers qualified tools, and owns live Skills; it never reads either institution database directly.

**Tech Stack:** Python 3.12+, FastAPI 0.121, SQLModel/SQLAlchemy, Alembic, pytest/httpx; Node.js 22+, TypeScript 6, MCP SDK 1.29, Express 5, Zod 4, Vitest; React 19/Vite 8; Docker Compose.

## Global Constraints

- Use only synthetic identities, documents, and tickets in seeds, tests, and demos.
- Implement exactly three workflows per institution: Dukcapil (birth certificate, e-KTP, migration) and DPMPTSP (research/KKN clearance, advertisement permit, health-worker permit).
- Institution APIs own validation, idempotency, status transitions, audit events, and private attachment metadata.
- Platform code must not contain institution business rules or direct database access.
- Every mutation has a read-only validator, repeats preflight at write time, requires `Idempotency-Key`, and returns `submitted`, `duplicate`, or `unknown`.
- Tool names are qualified (`dukcapil.*`, `dpmptsp.*`) and every tool publishes output schemas and read/write annotations.
- An unavailable institution must not make Platform, PPID, or the other institution unavailable.
- Production Docker stages run as a non-root user and expose `/api/health` or `/readyz` health checks.
- Follow TDD: each new behavior gets a failing test, the focused test is run red, then minimal code is added and run green before refactoring.

---

## Task 1: Add plan-level repository scaffolding and test fixtures

**Files:**
- Create: `systems/dukcapil/api/`, `systems/dukcapil/mcp-server/`, `systems/dukcapil/web/`, `systems/dukcapil/contracts/`, `systems/dpmptsp/api/`, `systems/dpmptsp/mcp-server/`, `systems/dpmptsp/web/`, `systems/dpmptsp/contracts/`
- Modify: `package.json`
- Modify: `package-lock.json` through `npm install --package-lock-only`
- Test: `scripts/verify-repository-layout.mjs`, `scripts/verify-dockerfiles.mjs`

**Interfaces:**
- Produces two workspace manifests named `@gemastik/dukcapil-mcp-server`, `@gemastik/dukcapil-web`, `@gemastik/dpmptsp-mcp-server`, and `@gemastik/dpmptsp-web`.
- Produces contract manifests with `institution`, `services`, `toolNames`, and `version` fields consumed by API/MCP contract tests.

- [ ] **Step 1: Write the failing layout test.** Extend `scripts/verify-repository-layout.mjs` so it expects all four new npm workspaces and verifies that both systems have `api`, `mcp-server`, `web`, and `contracts` directories.

```js
for (const system of ["dukcapil", "dpmptsp"]) {
  for (const part of ["api", "mcp-server", "web", "contracts"]) {
    if (!fs.existsSync(path.join(root, "systems", system, part))) {
      failures.push(`missing ${system}/${part}`);
    }
  }
}
```

- [ ] **Step 2: Run the focused verifier and confirm it fails.**

Run: `node scripts/verify-repository-layout.mjs`

Expected: FAIL with missing `systems/dukcapil/*` and `systems/dpmptsp/*` entries.

- [ ] **Step 3: Create directory marker files and workspace manifests.** Add package manifests using the existing PPID versions and scripts; add Python `requirements.txt`, `requirements-dev.txt`, and contract JSON files for both systems.

- [ ] **Step 4: Update root workspaces and lockfile.** Add the four package paths to `package.json`, run `npm install --package-lock-only --legacy-peer-deps`, and keep one root lockfile.

- [ ] **Step 5: Run the verifier green.**

Run: `node scripts/verify-repository-layout.mjs`

Expected: PASS with no output.

- [ ] **Step 6: Commit the scaffolding.**

```bash
git add package.json package-lock.json scripts/verify-repository-layout.mjs systems/dukcapil systems/dpmptsp
git commit -m "feat: scaffold Dukcapil and DPMPTSP systems"
```

## Task 2: Implement the Dukcapil domain API

**Files:**
- Create: `systems/dukcapil/api/app/main.py`
- Create: `systems/dukcapil/api/app/config.py`
- Create: `systems/dukcapil/api/app/db.py`
- Create: `systems/dukcapil/api/app/domain.py`
- Create: `systems/dukcapil/api/app/models.py`
- Create: `systems/dukcapil/api/app/schemas.py`
- Create: `systems/dukcapil/api/app/security.py`
- Create: `systems/dukcapil/api/tests/conftest.py`
- Create: `systems/dukcapil/api/tests/test_services.py`
- Create: `systems/dukcapil/api/tests/test_integration.py`
- Create: `systems/dukcapil/api/alembic.ini`
- Create: `systems/dukcapil/api/alembic/versions/0001_initial.py`
- Create: `systems/dukcapil/api/Dockerfile`

**Interfaces:**
- `GET /api/health` returns `{ "status": "ok" }`.
- `GET /api/services` returns three published service definitions.
- `GET /api/services/{service_code}/requirements` returns field and document policy metadata.
- `POST /integration/v1/{service_code}/validate` accepts a partial or complete draft and returns `{valid, missing_fields, issues}`.
- `POST /integration/v1/{service_code}` accepts `{payload, documents}` with `X-Integration-Token` and `Idempotency-Key`, returning `{status, ticket_number}`.
- `POST /integration/v1/status` accepts `{ticket_number, verification_code}` and returns safe status data.
- `GET /api/officer/applications` and `POST /api/officer/applications/{ticket}/decision` require the officer token and support `under_review`, `approved`, and `rejected`.

- [ ] **Step 1: Write failing domain tests.** Assert exactly the three service codes (`birth_certificate`, `e_ktp`, `migration`), required fields, missing-field diagnostics, and rejection of invalid NIK/document metadata.

```python
def test_birth_certificate_requires_parent_documents(client):
    response = client.post("/integration/v1/birth_certificate/validate", json={"payload": {"full_name": "Sari"}})
    assert response.status_code == 200
    assert response.json()["valid"] is False
    assert "nik" in response.json()["missing_fields"]
```

- [ ] **Step 2: Run the focused test and confirm the expected failure.**

Run: `cd systems/dukcapil/api && ../../../../systems/ppid/api/.venv/bin/pytest tests/test_services.py -q`

Expected: FAIL because the application does not yet expose the routes or service catalog.

- [ ] **Step 3: Implement service catalog and pure validation.** Put all canonical fields, labels, regexes, document policies, and public descriptions in `domain.py`; `validate_draft(service_code, payload, documents)` returns bounded diagnostics and never writes.

- [ ] **Step 4: Implement SQLModel persistence and idempotent submit.** Store an application, JSON payload, document metadata, and append-only events in one transaction. Generate a non-sequential `DKP-YYYY-<random>` ticket. Reusing the same key with the same request hash returns `duplicate`; reusing it with a different hash returns `409`.

- [ ] **Step 5: Implement authenticated integration and officer routes.** Use `hmac.compare_digest` for the integration/officer tokens, mask NIK in safe responses, and make status lookup return an indistinguishable not-found response for a wrong verification code.

- [ ] **Step 6: Add the initial Alembic migration and Docker stages.** The production image must copy only API files and requirements, create a non-root user, and use `python -m uvicorn app.main:app --host 0.0.0.0 --port 8000`.

- [ ] **Step 7: Run the focused API tests green.**

Run: `cd systems/dukcapil/api && ../../ppid/api/.venv/bin/pytest -q`

Expected: all Dukcapil API tests pass.

- [ ] **Step 8: Commit the Dukcapil API.**

```bash
git add systems/dukcapil/api
git commit -m "feat: add Dukcapil service API"
```

## Task 3: Implement the DPMPTSP domain API

**Files:**
- Create: `systems/dpmptsp/api/app/main.py`
- Create: `systems/dpmptsp/api/app/config.py`
- Create: `systems/dpmptsp/api/app/db.py`
- Create: `systems/dpmptsp/api/app/domain.py`
- Create: `systems/dpmptsp/api/app/models.py`
- Create: `systems/dpmptsp/api/app/schemas.py`
- Create: `systems/dpmptsp/api/app/security.py`
- Create: `systems/dpmptsp/api/tests/conftest.py`
- Create: `systems/dpmptsp/api/tests/test_services.py`
- Create: `systems/dpmptsp/api/tests/test_integration.py`
- Create: `systems/dpmptsp/api/alembic.ini`
- Create: `systems/dpmptsp/api/alembic/versions/0001_initial.py`
- Create: `systems/dpmptsp/api/Dockerfile`

**Interfaces:**
- Same endpoint shapes and auth headers as Task 2, with service codes `research_clearance`, `advertisement_permit`, and `health_worker_permit`.
- Tickets use `DPM-YYYY-<random>` and all database objects live in the DPMPTSP-owned schema/database configuration.

- [ ] **Step 1: Write failing DPMPTSP validation tests.** Cover the three workflows, a branching business/organization field, document MIME limits, idempotent duplicate behavior, and officer approval.

- [ ] **Step 2: Run the focused tests red.**

Run: `cd systems/dpmptsp/api && ../../ppid/api/.venv/bin/pytest -q`

Expected: FAIL because the DPMPTSP routes and domain module do not exist.

- [ ] **Step 3: Implement the DPMPTSP catalog and validation.** Keep canonical rules in `domain.py`, including the explicit boundary that external OSS/SIMBG processing is a handoff message, never a fabricated success.

- [ ] **Step 4: Implement persistence, status transitions, integration auth, and safe status projection.** Reuse the API structure from Task 2 only as a local implementation pattern; do not import Dukcapil modules.

- [ ] **Step 5: Add migration and production/development Docker stages.** The API health endpoint must be independent of any external OSS/MPP service.

- [ ] **Step 6: Run the focused tests green and commit.**

```bash
cd systems/dpmptsp/api && ../../ppid/api/.venv/bin/pytest -q
cd /home/faishal/gemastik
git add systems/dpmptsp/api
git commit -m "feat: add DPMPTSP service API"
```

## Task 4: Add authenticated MCP servers for both institutions

**Files:**
- Create: `systems/dukcapil/mcp-server/src/core/auth.ts`, `core/http.ts`, `core/runtime.ts`, `core/config.ts`, `core/log.ts`, `index.ts`, `institution/client.ts`, `institution/server.ts`
- Create: `systems/dukcapil/mcp-server/tests/server.test.ts`, `tests/runtime.test.ts`
- Create: `systems/dukcapil/mcp-server/Dockerfile`, `tsconfig.json`, `tsconfig.build.json`
- Create: equivalent files under `systems/dpmptsp/mcp-server/`
- Modify: both contract JSON manifests

**Interfaces:**
- Each server listens on port `8001` by default and exposes `/healthz`, `/readyz`, and authenticated Streamable HTTP `/mcp`.
- Each `institution/server.ts` exports `createInstitutionMcpServer(client)` and registers `list_services`, `get_requirements`, `get_application_status`, three `validate_*` tools, and three `submit_*` tools.
- Validator output is `{success:true,data:{valid:boolean,missing_fields:string[],issues?:string[]}}`.
- Mutation output is `{success:true,data:{status:"submitted"|"duplicate"|"unknown",ticket_number:string}}`.
- Each mutation `_meta` contains `gov.gemastik/validationTool` and `gov.gemastik/documentPolicy`.

- [ ] **Step 1: Write failing MCP tests for tool discovery and validation.** Assert all 12 qualified names per server, annotations (`readOnlyHint` true for validators), preflight-before-write ordering, and safe error envelopes.

- [ ] **Step 2: Run MCP tests red.**

Run: `npm run test --workspace @gemastik/dukcapil-mcp-server`

Expected: FAIL because server files are not present.

- [ ] **Step 3: Implement the shared local transport/runtime pattern.** Port only the PPID runtime mechanics (auth, origin guard, rate limit, session drain, Streamable HTTP); keep each institution client and business tool registration local.

- [ ] **Step 4: Implement institution API clients.** Set a request timeout, abort in-flight calls, send integration token and `Idempotency-Key`, and map 4xx validation errors, 5xx service errors, and unknown mutation outcomes to bounded `McpError` envelopes.

- [ ] **Step 5: Implement tools and contract assertions.** `get_requirements` and `list_services` are read-only; every submit tool calls its validator locally only for transport shape, then calls the API preflight and never writes when invalid.

- [ ] **Step 6: Run both MCP suites and build them.**

Run: `npm run test --workspace @gemastik/dukcapil-mcp-server && npm run test --workspace @gemastik/dpmptsp-mcp-server && npm run build --workspace @gemastik/dukcapil-mcp-server && npm run build --workspace @gemastik/dpmptsp-mcp-server`

Expected: PASS with zero TypeScript errors.

- [ ] **Step 7: Commit both MCP servers.**

```bash
git add systems/dukcapil/mcp-server systems/dpmptsp/mcp-server systems/dukcapil/contracts systems/dpmptsp/contracts
git commit -m "feat: expose Dukcapil and DPMPTSP MCP tools"
```

## Task 5: Build minimal citizen and officer portals

**Files:**
- Create: `systems/dukcapil/web/index.html`, `src/main.tsx`, `src/api.ts`, `src/App.tsx`, `src/styles.css`, `vite.config.ts`, `tsconfig.json`, `package.json`, `Dockerfile`
- Create: equivalent DPMPTSP web files
- Create: `systems/dukcapil/web/tests/app.test.tsx` and DPMPTSP equivalent

**Interfaces:**
- Public view fetches `/api/services`, renders the three service cards, and submits only to the institution API.
- Tracking view accepts ticket plus verification code and renders a safe timeline/status.
- Officer view lists applications and sends explicit `under_review`, `approved`, or `rejected` decisions with a reason.
- `VITE_API_BASE_URL` is configurable; development proxies `/api` to the API container.

- [ ] **Step 1: Write failing component tests.** Assert the three service titles, no full NIK in rendered status, explicit external-system handoff copy for DPMPTSP, and officer decision controls.

- [ ] **Step 2: Run each web test red.**

Run: `npm run test --workspace @gemastik/dukcapil-web && npm run test --workspace @gemastik/dpmptsp-web`

Expected: FAIL because the apps do not exist.

- [ ] **Step 3: Implement the minimal accessible React portal.** Keep public and officer screens in one small app with route-like state; use semantic headings, labels, status badges, and error/empty states.

- [ ] **Step 4: Add Vite configs, package scripts, and Docker development/production stages.** Production serves the built static app through an unprivileged nginx user or an unprivileged static Node server and has no API secret.

- [ ] **Step 5: Run tests and builds green, then commit.**

```bash
npm run test --workspace @gemastik/dukcapil-web
npm run test --workspace @gemastik/dpmptsp-web
npm run build --workspace @gemastik/dukcapil-web
npm run build --workspace @gemastik/dpmptsp-web
git add systems/dukcapil/web systems/dpmptsp/web
git commit -m "feat: add institution service portals"
```

## Task 6: Add independent and aggregate Compose configuration

**Files:**
- Create: `systems/dukcapil/compose.yml`, `systems/dukcapil/compose.dev.yml`, `systems/dukcapil/.env.example`
- Create: equivalent DPMPTSP files
- Modify: root `compose.yml`, `compose.dev.yml`, `.env.example`
- Modify: `scripts/verify-dockerfiles.mjs`, `scripts/verify-compose.sh`
- Test: `systems/platform/tests/institution-compose.test.mjs`

**Interfaces:**
- Standalone Compose services are `dukcapil-api`, `dukcapil-web`, `dukcapil-mcp-server` and corresponding `dpmptsp-*` names.
- Aggregate Compose uses internal URLs `http://dukcapil-api:8000` and `http://dpmptsp-api:8000`, exposes development ports `8100`, `8101`, `8102`, `8200`, `8201`, and `8202`, and keeps the existing PPID ports unchanged.
- Environment examples document separate integration tokens, MCP access tokens, database URL/schema, officer token, and CORS origins without real credentials.

- [ ] **Step 1: Write failing Compose assertions.** Assert each system has three services, health dependencies, isolated upload volumes, and no cross-institution database credentials.

- [ ] **Step 2: Run the focused test red.**

Run: `node --test systems/platform/tests/institution-compose.test.mjs`

Expected: FAIL because the new Compose files and services do not exist.

- [ ] **Step 3: Add standalone Compose files and Dockerfiles to verifier allowlists.** Use `depends_on` health conditions and read-only MCP containers with dropped capabilities.

- [ ] **Step 4: Add aggregate includes, development mounts, named volumes, and env examples.** Do not change PPID or Platform service names.

- [ ] **Step 5: Run Compose/config verifiers green.**

Run: `node scripts/verify-dockerfiles.mjs && scripts/verify-compose.sh && node --test systems/platform/tests/institution-compose.test.mjs`

- [ ] **Step 6: Commit the runtime configuration.**

```bash
git add compose.yml compose.dev.yml .env.example systems/dukcapil/compose.yml systems/dukcapil/compose.dev.yml systems/dukcapil/.env.example systems/dpmptsp/compose.yml systems/dpmptsp/compose.dev.yml systems/dpmptsp/.env.example scripts/verify-dockerfiles.mjs scripts/verify-compose.sh systems/platform/tests/institution-compose.test.mjs
git commit -m "feat: compose Dukcapil and DPMPTSP services"
```

## Task 7: Register live institutions, Skills, and knowledge in Platform

**Files:**
- Create: `systems/platform/web/scripts/bootstrap-institution-mvp.ts`
- Create: `systems/platform/web/tests/unit/bootstrap-institution-mvp.test.ts`
- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/web/.env.example`, root `.env.example`
- Modify: `README.md`, `systems/platform/README.md`

**Interfaces:**
- `readInstitutionBootstrapConfig(env, slug)` returns endpoint, bearer token, institution name, and logo/source metadata after checking a 32-character credential.
- `buildInstitutionMvpBootstrap({slug,institutionId,connectionId,toolsByName,sourceId,lockVersion})` returns Skills, fields, package references, and MCP postconditions.
- CLI usage: `npm run bootstrap:institution-mvp --workspace @gemastik/platform-web -- dukcapil <source-path>` and the same for `dpmptsp`.
- Skill tools are resolved from discovery by qualified names; no tool ID or business rule is hardcoded.

- [ ] **Step 1: Write failing bootstrap tests.** Assert that Dukcapil and DPMPTSP produce three Skills each, fields are ordered, every mutation has a validator, and a missing discovered tool fails closed.

- [ ] **Step 2: Run the focused test red.**

Run: `npm run test --workspace @gemastik/platform-web -- bootstrap-institution-mvp.test.ts`

Expected: FAIL because the generalized bootstrap module does not exist.

- [ ] **Step 3: Implement generic bootstrap config and postcondition checks.** Use existing institution management context, MCP sync service, Skill lifecycle service, global agent ID, knowledge source creation, and live-config verification.

- [ ] **Step 4: Add six live Skills.** Each Skill reads its service catalog/requirements through MCP, includes only discovered qualified tools, declares fields and document policies from the institution contract, and explicitly says agent cannot approve/reject.

- [ ] **Step 5: Add the CLI and environment documentation.** Document local endpoints/tokens, synthetic demo source files, and the order: start institution services, create institutions, bootstrap connections, then publish Skills.

- [ ] **Step 6: Run the focused Platform tests green and commit.**

```bash
npm run test --workspace @gemastik/platform-web -- bootstrap-institution-mvp.test.ts
git add systems/platform/web/scripts/bootstrap-institution-mvp.ts systems/platform/web/tests/unit/bootstrap-institution-mvp.test.ts systems/platform/web/package.json systems/platform/web/.env.example .env.example README.md systems/platform/README.md
git commit -m "feat: bootstrap Dukcapil and DPMPTSP platform skills"
```

## Task 8: End-to-end verification and demo acceptance

**Files:**
- Create: `systems/dukcapil/api/tests/test_schema_isolation.py`, `systems/dpmptsp/api/tests/test_schema_isolation.py`
- Create: `systems/platform/web/tests/integration/multi-institution-agent.test.ts`
- Create: `docs/quality/2026-08-14-dukcapil-dpmptsp-mvp-acceptance.md`
- Modify: `package.json` if additional verification shortcuts are needed

**Interfaces:**
- End-to-end test drives one Dukcapil submission, one DPMPTSP submission, one PPID read path, officer decisions, status lookups, and one simulated MCP outage.
- Acceptance report records exact commands and counts, never private payloads.

- [ ] **Step 1: Write the failing multi-institution acceptance test.** Assert qualified tool separation, one consent per unchanged payload, status projection, and survival of PPID when DPMPTSP is unavailable.

- [ ] **Step 2: Run it red against the incomplete integration.**

Run: `npm run test --workspace @gemastik/platform-web -- multi-institution-agent.test.ts`

Expected: FAIL until both live connections and Skills are available.

- [ ] **Step 3: Complete the acceptance wiring explicitly.** Register both institution connection slugs in the live-agent fixture, route `dukcapil.*` and `dpmptsp.*` through their own connection IDs, and add the outage assertion that a failed DPMPTSP health check leaves the PPID tool projection available; keep domain rules inside the relevant institution.

- [ ] **Step 4: Run the complete verification suite.**

```bash
npm run verify:layout
npm run verify:dockerfiles
npm run verify:compose
npm run lint
npm run typecheck
npm test
npm run test:ppid-cross-plane
npm run build
```

- [ ] **Step 5: Run the browser acceptance checks against the development stack.** Verify desktop and mobile views for both portals, one officer approval per system, and the cross-institution chat scenario.

- [ ] **Step 6: Record evidence and commit the final acceptance report.**

```bash
git add systems/dukcapil/api/tests/test_schema_isolation.py systems/dpmptsp/api/tests/test_schema_isolation.py systems/platform/web/tests/integration/multi-institution-agent.test.ts docs/quality/2026-08-14-dukcapil-dpmptsp-mvp-acceptance.md
git commit -m "test: verify multi-institution MVP acceptance"
```

## Completion Checklist

- [ ] All focused red/green cycles were observed for new behavior.
- [ ] Dukcapil and DPMPTSP run independently and in aggregate Compose.
- [ ] All 18 MCP tools (9 per institution) discover and validate against their contract.
- [ ] Three Skills per institution (six total) publish only after live MCP postconditions pass.
- [ ] Synthetic-only data and masked status output are proven by tests.
- [ ] Invalid, duplicate, unknown, outage, and cross-tenant cases are covered.
- [ ] Full verification output is recorded in the acceptance report.
