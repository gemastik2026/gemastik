# Platform–PPID Monorepo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reorganize `gemastik` into independently deployable Platform and PPID systems, then replace the file-backed PPID adapter with a production MCP runtime that reaches PPID only through its authenticated integration API.

**Architecture:** Phase 1 moves existing source without changing application behavior, creates three npm workspaces with one root lockfile, and adds independent plus aggregate Docker/Compose entry points. Phase 2 extracts PPID request rules into one domain service, exposes a narrow service-to-service API, and runs a registry-based Streamable HTTP MCP runtime as a separate Platform process; root `contracts/` is the only shared integration boundary.

**Tech Stack:** Node.js 22, npm 10 workspaces, TypeScript 6, Next.js 16, React 19, Vite 7, MCP TypeScript SDK 1.29, Ajv 8, Python 3.13, FastAPI 0.121, SQLModel/SQLAlchemy 2, Alembic 1.17, PostgreSQL/Supabase, Vitest 4, Pytest 8, Docker Compose, and Nginx 1.27.

## Global Constraints

- Repository root remains `/home/faishal/gemastik`, with exactly one `.git` directory.
- Import only the latest tracked PPID snapshot; do not import the nested repository history.
- Platform and PPID do not import one another's application source. Cross-system runtime truth lives only in `contracts/`.
- Node workspaces are exactly `systems/platform/web`, `systems/platform/mcp-runtime`, and `systems/ppid/web`, with one root `package-lock.json` and no nested Node lockfiles.
- PPID remains the source of truth for tickets, statuses, decisions, timelines, documents, uploads, and administrative data.
- Platform Supabase migrations remain in `systems/platform/web/supabase/`; PPID Alembic migrations remain in `systems/ppid/api/alembic/`.
- The structural move creates and runs no database migration. The later PPID integration ledger is one explicit Alembic migration owned by PPID.
- MCP runtime receives neither Platform nor PPID database credentials and never accesses a database directly.
- Actual `.env` files remain ignored. Examples use system-specific names and never contain usable credentials.
- PPID integration authentication never uses a Supabase `service_role` key and never reaches browser code.
- NIK is transient: never place it in a URL, transcript, trace, log, Platform audit, Platform cache, or MCP response.
- PPID output is untrusted data. Reject undeclared fields and malformed output; never pass raw documents, credentials, or upstream payloads to the model or logs.
- Read timeouts are retryable; mutation timeouts return `MUTATION_RESULT_UNKNOWN` and never cause an automatic mutation retry.
- The file-backed PPID repository and fault injection remain test fixtures only.
- Every runtime Dockerfile has `development` and `production` targets. Production containers run non-root where the selected base image supports it and expose only nonsensitive health endpoints.
- PostgreSQL/Supabase stays external; Compose does not create a database container.
- Ollama and other external AI services stay outside this Docker stack.
- Complete Phase 1 and its regression gate before starting Phase 2.

---

## File Structure and Responsibilities

### Root-owned files

- `package.json`, `package-lock.json`: workspace graph and cross-system commands only.
- `compose.yml`, `compose.dev.yml`: aggregate services; no application source or secrets.
- `.env.example`: local aggregate mapping, with every value still routed to its owning service.
- `.dockerignore`: excludes repository metadata, host dependencies, builds, caches, environments, runtime data, and uploads.
- `contracts/ppid-mcp-v2.json`: MCP tool names, schemas, safe output projections, errors, and limits.
- `contracts/ppid-integration-v1.json`: PPID integration routes, authentication header, idempotency header, and request/response schemas.
- `scripts/verify-repository-layout.mjs`: rejects nested Git repositories, nested lockfiles, real environment files, and legacy paths.
- `scripts/verify-compose.sh`: validates six standalone/aggregate Compose combinations.
- `README.md`: monorepo-wide development, deployment, ownership, and verification guide.

### Platform-owned files

- `systems/platform/web/**`: the current Next.js app, worker source, Platform Supabase files, tests, and Platform-specific scripts/configuration.
- `systems/platform/web/Dockerfile`: Next development, Next production, and knowledge-worker image targets.
- `systems/platform/mcp-runtime/src/core/**`: server registry, session lifecycle, internal auth, logging, health/readiness, shutdown, and transport.
- `systems/platform/mcp-runtime/src/servers/ppid/**`: PPID HTTP client, contract validation, safe projection, and MCP tools.
- `systems/platform/mcp-runtime/tests/fixtures/reference-ppid/**`: current JSON-backed adapter, usable only by tests.
- `systems/platform/compose.yml`, `compose.dev.yml`, `.env.example`: independently runnable Platform stack.

### PPID-owned files

- `systems/ppid/web/**`: current React/Vite portal plus development and production static serving.
- `systems/ppid/api/app/services/information_requests.py`: the only validation and transaction service for request creation/status/admin decisions.
- `systems/ppid/api/app/api/integration.py`: service-to-service HTTP translation only; no duplicated business rules.
- `systems/ppid/api/app/integration/auth.py`: constant-time bearer verification.
- `systems/ppid/api/app/integration/rate_limit.py`: bounded per-credential request limiter.
- `systems/ppid/api/app/models/integration.py`: idempotency ledger model owned by PPID.
- `systems/ppid/api/alembic/**`: PPID schema history, including the integration ledger migration.
- `systems/ppid/api/Dockerfile`: FastAPI development and production targets.
- `systems/ppid/docs/**`: PPID-specific diagrams, BDD artifacts, and migration documentation.
- `systems/ppid/compose.yml`, `compose.dev.yml`, `compose.migrate.yml`, `.env.example`: independently runnable PPID stack.

---

## Phase 1: Structure and Deployment Baseline

### Task 1: Capture Both Baselines and Import the Tracked PPID Snapshot

**Files:**
- Create: `docs/superpowers/evidence/2026-07-23-platform-ppid-pre-move-baseline.md`
- Create: `scripts/verify-repository-layout.mjs`
- Create: `scripts/verify-repository-layout.test.mjs`
- Create: `systems/ppid/web`, `systems/ppid/api`, `systems/ppid/docs`, and PPID root deployment files from the tracked `ppid` snapshot
- Move: `app`, `components`, `hooks`, `lib`, `public`, `supabase`, `tests`, `worker`, and Platform configuration into `systems/platform/web/`
- Move: `adapters/ppid/mcp-connection.json`, `register-connection.ts`, `repository.ts`, `server.ts`, `tools.ts`, and `types.ts` into `systems/platform/mcp-runtime/tests/fixtures/reference-ppid/`

**Interfaces:**
- Consumes: current outer Git worktree and `git -C ppid ls-files` at the nested PPID `HEAD`.
- Produces: `verifyRepositoryLayout(root: string): string[]`; zero returned messages means the repository boundary is valid.

- [ ] **Step 1: Record immutable pre-move identities and baseline commands**

Run:

```bash
git status --short > /tmp/gemastik-outer-status.txt
git rev-parse HEAD > /tmp/gemastik-outer-head.txt
git -C ppid status --short > /tmp/gemastik-ppid-status.txt
git -C ppid rev-parse HEAD > /tmp/gemastik-ppid-head.txt
npm run typecheck
npm run lint
npm test
npm run build
python3 -m venv /tmp/gemastik-ppid-baseline-venv
/tmp/gemastik-ppid-baseline-venv/bin/pip install -r ppid/backend/requirements-dev.txt
(cd ppid/backend && /tmp/gemastik-ppid-baseline-venv/bin/pytest -q)
(cd ppid/frontend/my-app && npm ci && npm run lint && npm run build)
docker compose -f ppid/docker-compose.dev.yml config -q
docker compose -f ppid/docker-compose.prod.yml config -q
```

Expected: every command's exact exit code and concise output is copied into `docs/superpowers/evidence/2026-07-23-platform-ppid-pre-move-baseline.md`; pre-existing failures are recorded rather than silently normalized during the move.

- [ ] **Step 2: Write the failing repository-boundary test**

Create `scripts/verify-repository-layout.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { verifyRepositoryLayout } from "./verify-repository-layout.mjs";

test("repository has one Git root, one Node lockfile, and no legacy source paths", () => {
  assert.deepEqual(verifyRepositoryLayout(path.resolve(import.meta.dirname, "..")), []);
});
```

Run: `node --test scripts/verify-repository-layout.test.mjs`

Expected: FAIL because `scripts/verify-repository-layout.mjs` does not exist.

- [ ] **Step 3: Import exactly the nested repository's tracked snapshot**

Run these commands from `/home/faishal/gemastik`:

```bash
mkdir -p systems/ppid systems/platform/web systems/platform/mcp-runtime/tests/fixtures
git -C ppid archive --format=tar HEAD | tar -xf - -C systems/ppid
mv systems/ppid/frontend/my-app systems/ppid/web
rmdir systems/ppid/frontend
mv systems/ppid/backend systems/ppid/api
mkdir -p systems/ppid/docs
mv systems/ppid/artefak systems/ppid/docs/artefak
mv systems/ppid/tests/bdd systems/ppid/docs/bdd
rmdir systems/ppid/tests
mv systems/ppid/docker-compose.prod.yml systems/ppid/compose.yml
mv systems/ppid/docker-compose.dev.yml systems/ppid/compose.dev.yml
mv systems/ppid/docker-compose.migrate.yml systems/ppid/compose.migrate.yml
ppid_backup_dir=$(mktemp -d /tmp/gemastik-ppid-nested-repo.XXXXXX)
mv ppid "$ppid_backup_dir/ppid"
printf '%s\n' "$ppid_backup_dir/ppid" > /tmp/gemastik-ppid-backup-path.txt
```

Expected: `git -C systems/ppid rev-parse` fails because no nested `.git` was copied; `/tmp/gemastik-ppid-backup-path.txt` identifies the recoverable original checkout until final acceptance.

- [ ] **Step 4: Move Platform source without changing its internal layout**

Run:

```bash
git mv app components hooks lib public supabase tests worker systems/platform/web/
git mv proxy.ts next.config.ts postcss.config.mjs tsconfig.json systems/platform/web/
git mv playwright.config.ts vitest.config.ts vitest.integration.config.ts systems/platform/web/
git mv vitest.acceptance.config.ts vitest.setup.ts components.json eslint.config.mjs systems/platform/web/
git mv atlassian.design.md systems/platform/web/
cp package.json systems/platform/web/package.json
mkdir -p systems/platform/web/scripts
git mv scripts/bootstrap-platform-admin.ts scripts/bootstrap-ppid-mvp.ts scripts/fullstack scripts/fullstack.ps1 scripts/management-query-plans.sql scripts/ollama-tunnel.sh scripts/verify-mvp.mjs systems/platform/web/scripts/
git mv adapters/ppid systems/platform/mcp-runtime/tests/fixtures/reference-ppid
rmdir adapters
```

Expected: root retains only cross-system `contracts/`, `docs/`, `scripts/`, manifests, and orchestration files; Platform imports still use `@/*` because the Platform workspace root preserves the old relative shape.

- [ ] **Step 5: Move ignored environments and durable local data without reading them**

Run:

```bash
if test -f .env.local; then mv .env.local systems/platform/web/.env.local; fi
if test -d .data; then mv .data systems/platform/mcp-runtime/.data; fi
read -r ppid_backup_path < /tmp/gemastik-ppid-backup-path.txt
for environment_file in .env .env.dev .env.prod; do
  if test -f "$ppid_backup_path/$environment_file"; then
    mv "$ppid_backup_path/$environment_file" "systems/ppid/$environment_file"
  fi
done
if find "$ppid_backup_path/backend/uploads" -mindepth 1 -maxdepth 1 ! -name .gitkeep -print -quit | rg -q '.'; then
  cp -a "$ppid_backup_path/backend/uploads/." systems/ppid/api/uploads/
fi
```

Expected: no command emits file contents; ignored environments and private uploads move to the matching system, while `node_modules`, `.next`, virtual environments, coverage, and caches remain only in the backup and are regenerated later.

- [ ] **Step 6: Implement the repository verifier**

Create `scripts/verify-repository-layout.mjs`:

```js
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ignoredDirectories = new Set(["node_modules", ".next", ".venv", "coverage", "dist", "build"]);
const legacyPaths = ["ppid/frontend/my-app", "ppid/backend", "adapters/ppid"];

function walk(root, relative = "") {
  const absolute = path.join(root, relative);
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(relative, entry.name);
    if (entry.isDirectory() && entry.name === ".git") return [child];
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) return [];
    if (entry.isDirectory()) return [child, ...walk(root, child)];
    return [child];
  });
}

export function verifyRepositoryLayout(root) {
  const failures = [];
  const entries = walk(root);
  const gitDirectories = entries.filter((entry) => path.basename(entry) === ".git");
  if (gitDirectories.length !== 1 || gitDirectories[0] !== ".git") {
    failures.push(`expected only .git, found: ${gitDirectories.join(", ")}`);
  }
  const locks = entries.filter((entry) => path.basename(entry) === "package-lock.json");
  if (locks.length !== 1 || locks[0] !== "package-lock.json") {
    failures.push(`expected only package-lock.json, found: ${locks.join(", ")}`);
  }
  for (const legacy of legacyPaths) {
    if (fs.existsSync(path.join(root, legacy))) failures.push(`legacy path exists: ${legacy}`);
  }
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n");
  const realEnvironments = tracked.filter((file) => /(^|\/)\.env($|\.)/.test(file) && !file.endsWith(".example"));
  if (realEnvironments.length) failures.push(`tracked environment files: ${realEnvironments.join(", ")}`);
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = verifyRepositoryLayout(path.resolve(import.meta.dirname, ".."));
  if (failures.length) {
    for (const failure of failures) console.error(failure);
    process.exitCode = 1;
  }
}
```

- [ ] **Step 7: Run the boundary test**

Run: `node --test scripts/verify-repository-layout.test.mjs`

Expected: PASS.

- [ ] **Step 8: Commit the source snapshot and move**

```bash
git add systems scripts/verify-repository-layout.mjs scripts/verify-repository-layout.test.mjs docs/superpowers/evidence/2026-07-23-platform-ppid-pre-move-baseline.md
git commit -m "refactor: establish platform and ppid system boundaries"
```

### Task 2: Create npm Workspaces and Repair All Moved Paths

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `systems/platform/web/package.json`
- Create: `systems/platform/mcp-runtime/package.json`
- Create: `systems/platform/mcp-runtime/src/index.ts`
- Create: `systems/platform/mcp-runtime/tsconfig.json`
- Create: `systems/platform/mcp-runtime/tsconfig.build.json`
- Create: `systems/platform/mcp-runtime/vitest.config.ts`
- Create: `systems/platform/mcp-runtime/eslint.config.mjs`
- Modify: `systems/ppid/web/package.json`
- Modify: `systems/platform/web/tsconfig.json`
- Modify: `systems/platform/web/vitest.config.ts`
- Modify: `systems/platform/web/vitest.integration.config.ts`
- Modify: `systems/platform/web/vitest.acceptance.config.ts`
- Modify: `systems/platform/web/playwright.config.ts`
- Modify: `systems/platform/web/scripts/fullstack`
- Modify: `systems/platform/web/scripts/fullstack.ps1`
- Modify: `systems/platform/web/scripts/verify-mvp.mjs`
- Modify: moved tests and documentation containing active old paths
- Create: `systems/ppid/api/scripts/test.sh`
- Delete: `systems/ppid/web/package-lock.json`

**Interfaces:**
- Consumes: the Phase 1 directory structure.
- Produces: npm workspaces named `@gemastik/platform-web`, `@gemastik/platform-mcp-runtime`, and `@gemastik/ppid-web`; root commands listed in the design spec.

- [ ] **Step 1: Add a failing workspace contract test**

Append to `scripts/verify-repository-layout.test.mjs`:

```js
test("root manifest owns the exact workspace set", async () => {
  const manifest = JSON.parse(await fs.promises.readFile(path.resolve(import.meta.dirname, "..", "package.json"), "utf8"));
  assert.deepEqual(manifest.workspaces, [
    "systems/platform/web",
    "systems/platform/mcp-runtime",
    "systems/ppid/web",
  ]);
});
```

Add `import fs from "node:fs";` to the imports.

Run: `node --test scripts/verify-repository-layout.test.mjs`

Expected: FAIL because the current root manifest has no `workspaces` field.

- [ ] **Step 2: Replace the root manifest with orchestration-only scripts**

Use this complete `package.json`:

```json
{
  "name": "gemastik",
  "version": "0.1.0",
  "private": true,
  "workspaces": [
    "systems/platform/web",
    "systems/platform/mcp-runtime",
    "systems/ppid/web"
  ],
  "scripts": {
    "dev": "docker compose -f compose.yml -f compose.dev.yml --env-file .env up --build",
    "dev:platform": "docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env up --build",
    "dev:ppid": "docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml --env-file systems/ppid/.env up --build",
    "up": "docker compose -f compose.yml --env-file .env up -d --build",
    "up:platform": "docker compose -f systems/platform/compose.yml --env-file systems/platform/.env up -d --build",
    "up:ppid": "docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env up -d --build",
    "build": "docker compose -f compose.yml build",
    "lint": "npm run lint --workspaces --if-present",
    "typecheck": "npm run typecheck --workspaces --if-present",
    "test:node": "npm run test --workspaces --if-present",
    "test:ppid-api": "systems/ppid/api/scripts/test.sh",
    "test": "npm run test:node && npm run test:ppid-api",
    "verify:layout": "node scripts/verify-repository-layout.mjs",
    "verify:compose": "scripts/verify-compose.sh",
    "verify": "npm run verify:layout && npm run lint && npm run typecheck && npm test && npm run build && npm run verify:compose"
  },
  "engines": {
    "node": ">=22 <23",
    "npm": ">=10 <11"
  }
}
```

- [ ] **Step 3: Create the Platform web workspace manifest**

The manifest copied in Task 1 already contains the exact dependency and devDependency blocks. Set its `name` to `@gemastik/platform-web` and replace only its scripts with:

```json
{
  "dev": "next dev",
  "build": "next build",
  "start": "next start",
  "lint": "eslint .",
  "typecheck": "tsc --noEmit",
  "test": "vitest run",
  "test:integration": "vitest run --config vitest.integration.config.ts",
  "test:e2e": "playwright test",
  "test:acceptance": "vitest run --config vitest.acceptance.config.ts",
  "verify:mvp": "tsx --env-file-if-exists=.env.local scripts/verify-mvp.mjs",
  "bootstrap:platform-admin": "tsx --env-file-if-exists=.env.local scripts/bootstrap-platform-admin.ts",
  "bootstrap:ppid-mvp": "tsx --env-file-if-exists=.env.local scripts/bootstrap-ppid-mvp.ts",
  "worker:knowledge": "tsx --env-file-if-exists=.env.local --conditions=react-server worker/knowledge-worker.ts"
}
```

Do not keep `adapter:ppid` or `test:ppid-adapter` in this workspace; they belong to MCP runtime.

- [ ] **Step 4: Create the MCP and PPID web workspace manifests**

Create `systems/platform/mcp-runtime/package.json`:

```json
{
  "name": "@gemastik/platform-mcp-runtime",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc -p tsconfig.build.json",
    "start": "node dist/index.js",
    "lint": "eslint src tests",
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "1.29.0",
    "ajv": "8.20.0",
    "ajv-formats": "3.0.1",
    "express": "5.2.1",
    "zod": "4.4.3"
  },
  "devDependencies": {
    "@types/express": "5.0.6",
    "@types/node": "26.1.1",
    "eslint": "9.39.5",
    "tsx": "4.23.1",
    "typescript": "6.0.3",
    "typescript-eslint": "8.39.1",
    "vitest": "4.1.10"
  }
}
```

Change the PPID web manifest name from `my-app` to `@gemastik/ppid-web`, add `"typecheck": "tsc -b"`, and retain its pinned dependency ranges and existing `dev`, `build`, `lint`, and `preview` scripts.

Create a buildable Phase 1 MCP process that exposes only nonsensitive liveness/readiness until Tasks 9–10 add MCP sessions. `src/index.ts` is:

```ts
import express from "express";

const app = express();
const port = Number.parseInt(process.env.MCP_RUNTIME_PORT ?? "3100", 10);

app.disable("x-powered-by");
app.get("/healthz", (_request, response) => response.json({ status: "ok" }));
app.get("/readyz", (_request, response) => response.json({ status: "ready", servers: {} }));

const server = app.listen(port, "0.0.0.0");
const shutdown = () => server.close(() => process.exit(0));
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
```

Use `module`/`moduleResolution: "NodeNext"`, `target: "ES2022"`, `strict: true`, `noEmit: true`, and Node types in `tsconfig.json`. `tsconfig.build.json` extends it with `noEmit: false`, `rootDir: "src"`, `outDir: "dist"`, and includes `src/**/*.ts`. Vitest includes `tests/**/*.test.ts` in Node. The ESLint flat config applies TypeScript recommended rules to `src/**/*.ts` and `tests/**/*.ts`.

- [ ] **Step 5: Repair workspace-relative configurations**

Keep Platform aliases rooted at the Platform workspace. In `systems/platform/web/next.config.ts`, add standalone output:

```ts
const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  allowedDevOrigins: ["127.0.0.1"],
  experimental: { optimizePackageImports: ["lucide-react"] },
};
```

In every moved Platform test/config/script, keep `process.cwd()` assumptions workspace-local and replace executable references to root files with their new paths. Update `systems/platform/web/scripts/fullstack` and `.ps1` to start only Platform web, knowledge worker, and external Ollama; remove the old JSON PPID adapter process. Update documentation links to `systems/platform/web/supabase/**`, `systems/platform/web/worker/**`, or `systems/platform/mcp-runtime/**` as appropriate.

Create executable `systems/ppid/api/scripts/test.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

api_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
python3 -m venv "$api_root/.venv"
"$api_root/.venv/bin/pip" install --disable-pip-version-check -r "$api_root/requirements-dev.txt"
cd "$api_root"
exec .venv/bin/pytest "$@"
```

- [ ] **Step 6: Generate the sole lockfile from clean workspace manifests**

Run:

```bash
rm systems/ppid/web/package-lock.json
npm install --package-lock-only --ignore-scripts
npm ci
npm ls --workspaces --depth=0
```

Expected: one root `package-lock.json`; `npm ls` prints all three workspace names without missing or extraneous dependencies.

- [ ] **Step 7: Run the workspace regression gate**

Run:

```bash
node --test scripts/verify-repository-layout.test.mjs
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/ppid-web
npm run lint --workspace @gemastik/ppid-web
npm run build --workspace @gemastik/ppid-web
systems/ppid/api/scripts/test.sh
```

Expected: behavior matches the baseline evidence; any baseline failure remains documented with the same cause and no new path/import failure appears.

- [ ] **Step 8: Commit the workspace conversion**

```bash
git add package.json package-lock.json systems scripts docs README.md
git commit -m "build: create platform ppid npm workspaces"
```

### Task 3: Add Multi-stage Images for Every Runtime

**Files:**
- Create: `.dockerignore`
- Create: `systems/platform/web/Dockerfile`
- Create: `systems/platform/web/app/api/health/route.ts`
- Create: `systems/platform/web/tests/unit/platform-health-route.test.ts`
- Create: `systems/platform/mcp-runtime/Dockerfile`
- Replace: `systems/ppid/web/Dockerfile.prod` with `systems/ppid/web/Dockerfile`
- Replace: `systems/ppid/api/Dockerfile.prod` with `systems/ppid/api/Dockerfile`
- Modify: `systems/ppid/web/nginx.gateway.conf`
- Create: `scripts/verify-dockerfiles.mjs`

**Interfaces:**
- Consumes: root workspace lockfile and each runtime manifest/source tree.
- Produces: `development` and `production` targets for `platform-web`, `platform-mcp-runtime`, `ppid-web`, and `ppid-api`; `worker` target from Platform web source.

- [ ] **Step 1: Write the failing Dockerfile contract**

Create `scripts/verify-dockerfiles.mjs` that reads the four Dockerfiles and asserts each contains `AS development` and `AS production`, then asserts Platform web contains `AS worker`, production stages contain `USER`, and health checks contain only `/healthz`, `/readyz`, or `/api/health`.

Run: `node scripts/verify-dockerfiles.mjs`

Expected: FAIL because the target Dockerfiles do not exist.

- [ ] **Step 2: Add the root Docker context exclusions**

Create `.dockerignore`:

```dockerignore
.git
.worktrees
**/.env
**/.env.*
!**/.env.example
**/node_modules
**/.next
**/dist
**/build
**/coverage
**/.pytest_cache
**/__pycache__
**/.venv
**/*.pyc
**/uploads/*
!**/uploads/.gitkeep
.data
playwright-report
test-results
```

- [ ] **Step 3: Create the Platform web/worker Dockerfile**

Create `app/api/health/route.ts` with `export function GET() { return Response.json({ status: "ok" }); }` and a unit test asserting exact status/body. Use stages `base`, `development`, `builder`, `production`, and `worker`. All Node stages use `node:22-alpine`; dependency installation copies the root manifest/lock plus all three workspace manifests and runs `npm ci`. `development` runs `npm run dev --workspace @gemastik/platform-web -- --hostname 0.0.0.0`; `builder` runs the workspace build; `production` copies `.next/standalone` and `.next/static`, switches to UID 1001, exposes 3000, and checks `http://127.0.0.1:3000/api/health`. `worker` copies Platform source and root `node_modules`, switches to UID 1001, and runs:

```dockerfile
CMD ["./node_modules/.bin/tsx", "--conditions=react-server", "systems/platform/web/worker/knowledge-worker.ts"]
```

- [ ] **Step 4: Create the MCP runtime Dockerfile**

Use root context, `node:22-alpine`, workspace-aware `npm ci`, a development command of `npm run dev --workspace @gemastik/platform-mcp-runtime`, a builder command of `npm run build --workspace @gemastik/platform-mcp-runtime`, and a production stage that copies only `dist`, `contracts`, the package manifest, and production node modules. Run as UID 1001, expose 3100, and check `http://127.0.0.1:3100/healthz`.

- [ ] **Step 5: Replace PPID runtime Dockerfiles**

PPID web uses `node:22-alpine AS development`, builds from the root workspace lockfile, and uses `nginxinc/nginx-unprivileged:1.27-alpine AS production` on port 8080. Change every Nginx upstream from `backend:8000` to `ppid-api:8000`, add `location = /healthz { access_log off; return 200 'ok'; }`, and keep `/api` reverse proxying plus existing request limits.

PPID API uses `python:3.13-slim AS development` and `python:3.13-slim AS production`. Both install from `requirements.txt`; development also installs `requirements-dev.txt` and runs `uvicorn app.main:app --reload`; production creates `appuser`, copies `app`, `alembic`, `alembic.ini`, and `scripts`, switches to `appuser`, and checks `http://127.0.0.1:8000/api/health`.

- [ ] **Step 6: Verify every target builds**

Run:

```bash
node scripts/verify-dockerfiles.mjs
docker build -f systems/platform/web/Dockerfile --target development -t gemastik/platform-web:dev .
docker build -f systems/platform/web/Dockerfile --target production -t gemastik/platform-web:prod .
docker build -f systems/platform/web/Dockerfile --target worker -t gemastik/platform-worker:prod .
docker build -f systems/platform/mcp-runtime/Dockerfile --target development -t gemastik/platform-mcp:dev .
docker build -f systems/platform/mcp-runtime/Dockerfile --target production -t gemastik/platform-mcp:prod .
docker build -f systems/ppid/web/Dockerfile --target development -t gemastik/ppid-web:dev .
docker build -f systems/ppid/web/Dockerfile --target production -t gemastik/ppid-web:prod .
docker build -f systems/ppid/api/Dockerfile --target development -t gemastik/ppid-api:dev systems/ppid/api
docker build -f systems/ppid/api/Dockerfile --target production -t gemastik/ppid-api:prod systems/ppid/api
```

Expected: all images build; `docker inspect` shows non-root users for every production target.

- [ ] **Step 7: Commit runtime images**

```bash
git add .dockerignore systems scripts/verify-dockerfiles.mjs
git commit -m "build: add development and production runtime images"
```

### Task 4: Add Independent and Aggregate Compose Projects

**Files:**
- Create: `systems/platform/compose.yml`
- Create: `systems/platform/compose.dev.yml`
- Create: `systems/platform/.env.example`
- Rewrite: `systems/ppid/compose.yml`
- Rewrite: `systems/ppid/compose.dev.yml`
- Modify: `systems/ppid/compose.migrate.yml`
- Create: `systems/ppid/.env.example`
- Create: `compose.yml`
- Create: `compose.dev.yml`
- Create: `.env.example`
- Create: `scripts/verify-compose.sh`

**Interfaces:**
- Consumes: Docker targets from Task 3.
- Produces: services `platform-web`, `platform-mcp-runtime`, optional `platform-knowledge-worker`, `ppid-web`, and `ppid-api`; named volume `ppid_uploads`.

- [ ] **Step 1: Write the Compose validation script before definitions**

Create executable `scripts/verify-compose.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/platform/compose.yml -f systems/platform/compose.dev.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config -q
docker compose -f systems/ppid/compose.yml -f systems/ppid/compose.dev.yml --env-file systems/ppid/.env.example config -q
docker compose -f compose.yml --env-file .env.example config -q
docker compose -f compose.yml -f compose.dev.yml --env-file .env.example config -q
```

Run: `scripts/verify-compose.sh`

Expected: FAIL because the new Compose files are absent.

- [ ] **Step 2: Define the independent Platform stack**

`systems/platform/compose.yml` defines Platform web, MCP runtime, and a knowledge worker under profile `worker`. Node build contexts are `../..`; Dockerfile paths are root-relative. Platform web receives only Platform Supabase/AI/runtime variables. MCP runtime receives only `MCP_RUNTIME_INTERNAL_TOKEN`, `PPID_API_BASE_URL`, `PPID_INTEGRATION_TOKEN`, timeout/port/log settings, and no database variables. Add health-based dependencies only where startup truly requires them.

`systems/platform/compose.dev.yml` selects development targets, bind-mounts `systems/platform/web` or `systems/platform/mcp-runtime`, uses anonymous volumes for each container's `node_modules`, and publishes 3000/3100. Standalone `PPID_API_BASE_URL` comes from `systems/platform/.env` and may point to a remote TLS PPID deployment.

- [ ] **Step 3: Define the independent PPID stack**

`systems/ppid/compose.yml` defines `ppid-api` and `ppid-web`; only API receives PPID database, cookie, integration token, and upload variables. Mount `ppid_uploads:/app/uploads`. PPID web publishes `${PPID_WEB_PORT:-8080}:8080`, proxies `/api` to `ppid-api`, and receives no database or integration secret.

`systems/ppid/compose.dev.yml` selects development targets, bind-mounts PPID source, publishes 5173/8000, and sets `VITE_API_PROXY_TARGET=http://ppid-api:8000`. `compose.migrate.yml` remains a one-shot override that alone maps `PPID_DATABASE_MIGRATION_URL` to `DATABASE_MIGRATION_URL`.

- [ ] **Step 4: Define the aggregate project without weakening standalone files**

Create root `compose.yml` with top-level `include` entries for both system Compose files. Root `.env.example` sets `PPID_API_BASE_URL=http://ppid-api:8000`; therefore the included MCP service uses internal DNS in the aggregate project. Root `compose.dev.yml` contains only development overrides equivalent to both system development files. All services share the aggregate project's default private network.

- [ ] **Step 5: Validate config and service ownership**

Run:

```bash
chmod +x scripts/verify-compose.sh systems/ppid/api/scripts/test.sh
scripts/verify-compose.sh
docker compose -f compose.yml --env-file .env.example config --services
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config | rg 'POSTGRES|DATABASE_URL|DATABASE_MIGRATION_URL' && exit 1 || true
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config | rg 'SUPABASE_SECRET_KEY|MCP_CREDENTIAL_KEY' && exit 1 || true
```

Expected services: `platform-web`, `platform-mcp-runtime`, `ppid-web`, and `ppid-api`; the worker appears when profile `worker` is enabled. Credential-boundary searches return no matches.

- [ ] **Step 6: Smoke test startup, health, restart, and upload persistence**

Run the aggregate development stack with test-safe environment values. Submit one PPID fixture upload, record its path inside the named volume, restart `ppid-api`, and assert the file remains. Send `SIGTERM` to each container and assert it exits within the configured 30-second stop grace period.

Expected: all health checks become healthy, upload survives restart, and shutdown does not accept new MCP mutations after draining begins.

- [ ] **Step 7: Commit Compose orchestration**

```bash
git add compose.yml compose.dev.yml .env.example systems/platform systems/ppid scripts/verify-compose.sh package.json
git commit -m "build: compose platform and ppid independently and together"
```

### Task 5: Pass the Phase 1 Behavior-Preservation Gate

**Files:**
- Modify: `systems/platform/web/tests/project-contract.test.ts`
- Modify: active docs/scripts/configs with legacy paths
- Create: `docs/superpowers/evidence/2026-07-23-platform-ppid-phase-1-verification.md`

**Interfaces:**
- Consumes: Phase 1 workspace/images/Compose layout.
- Produces: a documented green gate proving no application behavior was intentionally changed before MCP production work.

- [ ] **Step 1: Add moved-route and ownership assertions**

Add tests that compare the pre-move route list to `systems/platform/web/app/**` and PPID FastAPI's OpenAPI routes, assert Platform Supabase migration filenames exactly match the baseline, and assert PPID Alembic revision IDs remain `20260720_01`, `20260721_02`, and `20260722_03` at this phase.

- [ ] **Step 2: Run all baseline commands from their new roots**

```bash
npm run verify:layout
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/ppid-web
npm run lint --workspace @gemastik/ppid-web
npm run build --workspace @gemastik/ppid-web
npm run test:ppid-api
npm run verify:compose
git diff --check
```

Expected: no new failure relative to Task 1 evidence; record exact command, exit code, and exception for any unchanged baseline failure.

- [ ] **Step 3: Search for stale active paths and accidental secrets**

```bash
rg -n --hidden --glob '!.git/**' --glob '!docs/superpowers/specs/**' --glob '!docs/superpowers/plans/**' 'ppid/frontend/my-app|ppid/backend|adapters/ppid' .
git ls-files | rg '(^|/)\.env($|\.)' | rg -v '\.example$'
find . -mindepth 2 -name .git -print
find . -mindepth 2 -name package-lock.json -print
```

Expected: all four commands print nothing.

- [ ] **Step 4: Commit the Phase 1 gate**

```bash
git add systems docs/superpowers/evidence/2026-07-23-platform-ppid-phase-1-verification.md
git commit -m "test: lock monorepo migration regression baseline"
```

---

## Phase 2: PPID Integration API and Production MCP Runtime

### Task 6: Extract the PPID Information-request Domain Service

**Files:**
- Create: `systems/ppid/api/app/services/__init__.py`
- Create: `systems/ppid/api/app/services/information_requests.py`
- Modify: `systems/ppid/api/app/api/public.py`
- Modify: `systems/ppid/api/app/api/admin.py`
- Create: `systems/ppid/api/tests/test_information_request_service.py`
- Modify: `systems/ppid/api/tests/test_public_api.py`
- Modify: `systems/ppid/api/tests/test_admin_api.py`

**Interfaces:**
- Consumes: `Session`, `PermohonanInformasi`, validated upload metadata, and existing PPID status rules.
- Produces:

```python
class InformationRequestDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nama_lengkap: str
    nik: str
    alamat: str
    pekerjaan: str
    no_telpon: str
    email: str
    rincian_informasi: str
    tujuan_penggunaan: str
    cara_memperoleh: str
    cara_mendapatkan_salinan: str

class ValidationResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    valid: bool
    missing_fields: list[str]

class StatusIdentifier(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket_number: str | None = None
    nik: str | None = None

class ApproveCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)
    admin_response: str | None = None
    result_upload: ValidatedUpload | None = None
    processed_by_user_id: int

class CreateInformationRequestCommand(BaseModel):
    model_config = ConfigDict(extra="forbid", arbitrary_types_allowed=True)
    draft: InformationRequestDraft
    source: Literal["public_portal", "gov_agent"]
    ktp_upload: ValidatedUpload | None = None
    tor_upload: ValidatedUpload | None = None
```

`InformationRequestService` exposes the exact methods `validate(draft: InformationRequestDraft) -> ValidationResult`, `create(session: Session, command: CreateInformationRequestCommand) -> PermohonanInformasi`, `lookup(session: Session, identifier: StatusIdentifier) -> list[PublicStatusRead]`, `approve(session: Session, request_id: int, command: ApproveCommand) -> PermohonanInformasi`, and `reject(session: Session, request_id: int, reason: str, processed_by_user_id: int) -> PermohonanInformasi`.

- [ ] **Step 1: Write failing service parity tests**

Create tests that call the service and HTTP routes with the same drafts and assert identical normalization/errors for NIK, email, phone, required text, acquisition/copy enums, terminal admin states, and safe status projection. Assert serialized service status never includes `nik`, `alamat`, `email`, `no_telpon`, private upload paths, or file bytes.

Run: `npm run test:ppid-api -- -q tests/test_information_request_service.py`

Expected: FAIL because `app.services.information_requests` does not exist.

- [ ] **Step 2: Implement typed commands and safe projections**

In `information_requests.py`, move `_clean_required`, `_validate_choice`, `_validate_email`, `_validate_identity`, ticket generation, request construction, status lookup, `_ensure_pending`, approve, and reject transaction logic from routers. Use Pydantic models with `extra="forbid"`. Build `PublicStatusRead` field-by-field. Keep upload byte validation in PPID-owned helpers, pass `ValidatedUpload` objects rather than raw `UploadFile` streams, require `ktp_upload` for `source="public_portal"`, and permit attachment-free `source="gov_agent"` requests as the explicit integration channel rule.

- [ ] **Step 3: Convert public and admin routers into HTTP adapters**

Instantiate `information_request_service = InformationRequestService()` once. Public submit parses multipart input, validates files, constructs `CreateInformationRequestCommand(draft=draft, source="public_portal", ktp_upload=validated_ktp, tor_upload=validated_tor)`, calls `validate` then `create`, and formats `SubmissionRead`. Admin approve/reject parses HTTP input and calls `approve`/`reject`. The integration router later constructs `CreateInformationRequestCommand(draft=draft, source="gov_agent", ktp_upload=None, tor_upload=None)`. Remove copied business validation and transaction code from both routers.

- [ ] **Step 4: Run service and route regressions**

```bash
npm run test:ppid-api -- -q tests/test_information_request_service.py tests/test_public_api.py tests/test_admin_api.py
```

Expected: PASS, including existing upload cleanup, status privacy, terminal transition, and timezone ticket tests.

- [ ] **Step 5: Commit domain extraction**

```bash
git add systems/ppid/api/app systems/ppid/api/tests
git commit -m "refactor(ppid): centralize information request rules"
```

### Task 7: Add the PPID Idempotency Ledger and Service-to-service API

**Files:**
- Create: `systems/ppid/api/app/models/integration.py`
- Modify: `systems/ppid/api/app/models/__init__.py`
- Create: `systems/ppid/api/alembic/versions/20260723_04_ppid_integration_idempotency.py`
- Create: `systems/ppid/api/app/integration/__init__.py`
- Create: `systems/ppid/api/app/integration/auth.py`
- Create: `systems/ppid/api/app/integration/rate_limit.py`
- Create: `systems/ppid/api/app/api/integration.py`
- Modify: `systems/ppid/api/app/core/config.py`
- Modify: `systems/ppid/api/app/main.py`
- Create: `systems/ppid/api/tests/test_integration_api.py`
- Create: `systems/ppid/api/tests/test_integration_migration.py`

**Interfaces:**
- Consumes: `InformationRequestService` from Task 6.
- Produces authenticated routes:
  - `POST /api/integration/v1/information-requests/validate`
  - `POST /api/integration/v1/information-requests/lookup`
  - `POST /api/integration/v1/information-requests` with `Idempotency-Key`
  - `POST /api/integration/v1/information-requests/reconcile`
- Produces `IntegrationIdempotency(operation, idempotency_key, request_sha256, permohonan_id, created_at)` with unique `(operation, idempotency_key)`.

- [ ] **Step 1: Write failing authentication, privacy, rate, and idempotency tests**

Test missing/wrong bearer returns the same 401 body; browser CORS preflight does not expose integration routes; valid token can validate/lookup/create/reconcile; NIK appears only in POST bodies; responses/logs contain no NIK; same key and normalized payload returns `duplicate` with the same ticket; same key/different hash returns 409 `IDEMPOTENCY_CONFLICT`; concurrent identical requests create one PPID row; read limit returns 429 with no credential detail; database failure returns 503 sanitized output.

Run: `npm run test:ppid-api -- -q tests/test_integration_api.py`

Expected: FAIL with import/route not found.

- [ ] **Step 2: Generate and implement the PPID-owned Alembic revision**

Run:

```bash
cd systems/ppid/api
alembic revision --rev-id 20260723_04 -m ppid_integration_idempotency
```

Implement the revision with a 64-character SHA-256 column, a foreign key to `permohonan_informasi.id`, unique `(operation, idempotency_key)`, and indexes on `permohonan_id` and `created_at`. The downgrade drops only these indexes/table. Do not change Platform Supabase migrations.

- [ ] **Step 3: Implement service authentication and rate limiting**

Add settings `PPID_INTEGRATION_TOKEN`, `PPID_INTEGRATION_RATE_PER_MINUTE` default 60, and `PPID_INTEGRATION_BURST` default 10. Require a token of at least 32 characters outside tests. Verify `Authorization: Bearer` with `secrets.compare_digest`; never include supplied/expected token values in exceptions. Implement a monotonic token bucket keyed by SHA-256(token), bounded to 1,000 entries, and expose only `Retry-After` on exhaustion.

- [ ] **Step 4: Implement integration routes through the domain service**

Use `extra="forbid"` request/response models. Hash canonical normalized create input with sorted-key compact JSON. Insert the idempotency row and PPID request in one transaction; on uniqueness conflict, load the existing ledger row and compare hashes. Lookup accepts exactly one of `ticket_number` or `nik`, caps NIK results at 10, and builds the allowlisted public projection. Reconcile accepts `idempotency_key`, not a ticket number, so it works after a response-losing mutation timeout.

- [ ] **Step 5: Register the router without broadening public CORS**

Include the integration router under `/api` in `main.py`. Keep browser CORS headers limited to existing public/admin needs; `Authorization` is not added to browser CORS allow-headers for integration. Ensure the SQLAlchemy exception handler logs only a static message.

- [ ] **Step 6: Run migration and API tests**

```bash
npm run test:ppid-api -- -q tests/test_integration_migration.py tests/test_integration_api.py tests/test_public_api.py tests/test_admin_api.py
(cd systems/ppid/api && alembic upgrade head && alembic downgrade 20260722_03 && alembic upgrade head)
```

Expected: PASS; migration round-trip produces revision `20260723_04`; API tests prove one request row for concurrent replays.

- [ ] **Step 7: Commit the PPID integration boundary**

```bash
git add systems/ppid/api
git commit -m "feat(ppid): expose authenticated idempotent integration api"
```

### Task 8: Publish Versioned Cross-system Contracts

**Files:**
- Create: `contracts/ppid-integration-v1.json`
- Create: `contracts/ppid-mcp-v2.json`
- Retain: `contracts/ppid-mcp-v1.json` for historical fixture compatibility
- Create: `systems/ppid/api/tests/test_contract_manifest.py`
- Create: `systems/platform/mcp-runtime/tests/contract-manifest.test.ts`

**Interfaces:**
- Consumes: Task 7 HTTP routes and safe response models.
- Produces contract operation IDs `validateInformationRequest`, `createInformationRequest`, `lookupInformationRequestStatus`, and `reconcileInformationRequest`; MCP tools `ppid.validate_information_request`, `ppid.create_information_request`, `ppid.lookup_status`, and `ppid.reconcile_information_request`.

- [ ] **Step 1: Write failing producer/consumer manifest tests**

PPID tests load `contracts/ppid-integration-v1.json`, compare operation paths/methods with `app.openapi()`, and validate example responses against the declared JSON Schemas. MCP tests load `contracts/ppid-mcp-v2.json`, assert exactly four tool names, `additionalProperties: false` on every object, maximum request/response byte sizes, sensitivity annotations, and the complete error enum.

Run:

```bash
npm run test:ppid-api -- -q tests/test_contract_manifest.py
npm test --workspace @gemastik/platform-mcp-runtime -- tests/contract-manifest.test.ts
```

Expected: FAIL because v1 integration and v2 MCP manifests do not exist.

- [ ] **Step 2: Define the integration contract**

Create `contracts/ppid-integration-v1.json` with this complete shape; expand each `$ref` through the shared definitions rather than copying schemas into PPID or MCP source:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "version": "1",
  "maxBodyBytes": 65536,
  "security": {
    "type": "http",
    "scheme": "bearer",
    "header": "Authorization"
  },
  "operations": [
    {
      "operationId": "validateInformationRequest",
      "method": "POST",
      "path": "/api/integration/v1/information-requests/validate",
      "requestSchema": { "$ref": "#/$defs/draft" },
      "responseSchema": { "$ref": "#/$defs/validation" }
    },
    {
      "operationId": "createInformationRequest",
      "method": "POST",
      "path": "/api/integration/v1/information-requests",
      "headers": {
        "Idempotency-Key": { "type": "string", "format": "uuid", "required": true }
      },
      "requestSchema": { "$ref": "#/$defs/draft" },
      "responseSchema": { "$ref": "#/$defs/createResult" }
    },
    {
      "operationId": "lookupInformationRequestStatus",
      "method": "POST",
      "path": "/api/integration/v1/information-requests/lookup",
      "requestSchema": { "$ref": "#/$defs/lookup" },
      "responseSchema": { "$ref": "#/$defs/statusList" }
    },
    {
      "operationId": "reconcileInformationRequest",
      "method": "POST",
      "path": "/api/integration/v1/information-requests/reconcile",
      "requestSchema": { "$ref": "#/$defs/reconcile" },
      "responseSchema": { "$ref": "#/$defs/statusList" }
    }
  ],
  "errorStatuses": [400, 401, 409, 422, 429, 503],
  "$defs": {
    "draft": {
      "type": "object",
      "additionalProperties": false,
      "required": ["nama_lengkap", "nik", "alamat", "pekerjaan", "no_telpon", "email", "rincian_informasi", "tujuan_penggunaan", "cara_memperoleh", "cara_mendapatkan_salinan"],
      "properties": {
        "nama_lengkap": { "type": "string", "minLength": 1, "maxLength": 255 },
        "nik": { "type": "string", "pattern": "^[0-9]{16}$", "transient": true },
        "alamat": { "type": "string", "minLength": 1, "maxLength": 5000 },
        "pekerjaan": { "type": "string", "minLength": 1, "maxLength": 255 },
        "no_telpon": { "type": "string", "pattern": "^[0-9]{8,15}$" },
        "email": { "type": "string", "format": "email", "maxLength": 255 },
        "rincian_informasi": { "type": "string", "minLength": 1, "maxLength": 20000 },
        "tujuan_penggunaan": { "type": "string", "minLength": 1, "maxLength": 20000 },
        "cara_memperoleh": { "enum": ["melihat_membaca", "mendengarkan", "salinan"] },
        "cara_mendapatkan_salinan": { "enum": ["ambil_langsung", "email", "pos", "kurir"] }
      }
    },
    "lookup": {
      "oneOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "required": ["ticket_number"],
          "properties": { "ticket_number": { "type": "string", "minLength": 1, "maxLength": 50 } }
        },
        {
          "type": "object",
          "additionalProperties": false,
          "required": ["nik"],
          "properties": { "nik": { "type": "string", "pattern": "^[0-9]{16}$", "transient": true } }
        }
      ]
    },
    "reconcile": {
      "type": "object",
      "additionalProperties": false,
      "required": ["idempotency_key"],
      "properties": { "idempotency_key": { "type": "string", "format": "uuid" } }
    },
    "validation": {
      "type": "object",
      "additionalProperties": false,
      "required": ["valid", "missing_fields"],
      "properties": {
        "valid": { "type": "boolean" },
        "missing_fields": { "type": "array", "maxItems": 10, "items": { "type": "string" } }
      }
    },
    "createResult": {
      "type": "object",
      "additionalProperties": false,
      "required": ["status", "ticket_number"],
      "properties": {
        "status": { "enum": ["submitted", "duplicate"] },
        "ticket_number": { "type": "string", "minLength": 1, "maxLength": 50 }
      }
    },
    "safeStatus": {
      "type": "object",
      "additionalProperties": false,
      "required": ["ticket_number", "rincian_informasi", "status", "created_at", "processed_at", "admin_response", "rejection_reason"],
      "properties": {
        "ticket_number": { "type": "string" },
        "rincian_informasi": { "type": "string" },
        "status": { "type": "string" },
        "created_at": { "type": "string", "format": "date-time" },
        "processed_at": { "type": ["string", "null"], "format": "date-time" },
        "admin_response": { "type": ["string", "null"] },
        "rejection_reason": { "type": ["string", "null"] }
      }
    },
    "statusList": { "type": "array", "maxItems": 10, "items": { "$ref": "#/$defs/safeStatus" } }
  }
}
```

- [ ] **Step 3: Define the MCP v2 contract**

Create `contracts/ppid-mcp-v2.json` with `version: "2"`, `maxRequestBytes: 65536`, `maxResponseBytes: 65536`, and these exact tool entries. Copy the integration manifest's `draft`, `lookup`, `reconcile`, `validation`, `safeStatus`, and `statusList` definitions into this manifest unchanged; add `createInput`, `createResult`, and the three envelope definitions described below.

```json
[
  {
    "name": "ppid.validate_information_request",
    "annotations": { "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
    "inputSchema": { "$ref": "#/$defs/draft" },
    "outputSchema": { "$ref": "#/$defs/validationEnvelope" }
  },
  {
    "name": "ppid.create_information_request",
    "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
    "inputSchema": { "$ref": "#/$defs/createInput" },
    "outputSchema": { "$ref": "#/$defs/createEnvelope" }
  },
  {
    "name": "ppid.lookup_status",
    "annotations": { "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
    "inputSchema": { "$ref": "#/$defs/lookup" },
    "outputSchema": { "$ref": "#/$defs/statusEnvelope" }
  },
  {
    "name": "ppid.reconcile_information_request",
    "annotations": { "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
    "inputSchema": { "$ref": "#/$defs/reconcile" },
    "outputSchema": { "$ref": "#/$defs/statusEnvelope" }
  }
]
```

Define `createInput` as the strict draft properties plus required UUID `idempotency_key`; define MCP `createResult.status` as `submitted|duplicate|unknown`. Each envelope is a `oneOf` between a strict success object and a strict error object: `validationEnvelope` binds success `data` to `#/$defs/validation`, `createEnvelope` binds it to `#/$defs/createResult`, and `statusEnvelope` binds it to `#/$defs/statusList`; every error branch binds `error` to `#/$defs/error`. Define error exactly as:

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["code", "message", "retryable"],
  "properties": {
    "code": {
      "enum": [
        "INVALID_INPUT",
        "AUTHENTICATION_FAILED",
        "RATE_LIMITED",
        "IDEMPOTENCY_CONFLICT",
        "NOT_FOUND",
        "TEMPORARY_FAILURE",
        "MUTATION_RESULT_UNKNOWN",
        "RECONCILIATION_INCONSISTENT",
        "UPSTREAM_CONTRACT_INVALID"
      ]
    },
    "message": { "type": "string", "maxLength": 500 },
    "retryable": { "type": "boolean" }
  }
}
```

On every NIK property set `"transient": true` and `"modelVisible": false`. No output definition may contain `nik`, `alamat`, `email`, `no_telpon`, file/document content, credential, URL, raw payload, prompt, transcript, or cache fields.

- [ ] **Step 4: Run both contract suites**

```bash
npm run test:ppid-api -- -q tests/test_contract_manifest.py
npm test --workspace @gemastik/platform-mcp-runtime -- tests/contract-manifest.test.ts
```

Expected: PASS, proving producer and consumer agree on path, operation, type, property, limit, and error names.

- [ ] **Step 5: Commit contracts**

```bash
git add contracts systems/ppid/api/tests systems/platform/mcp-runtime/tests
git commit -m "feat: version ppid integration and mcp contracts"
```

### Task 9: Build the Registry-based MCP Runtime Core

**Files:**
- Modify: `systems/platform/mcp-runtime/tsconfig.json`
- Modify: `systems/platform/mcp-runtime/tsconfig.build.json`
- Modify: `systems/platform/mcp-runtime/vitest.config.ts`
- Modify: `systems/platform/mcp-runtime/eslint.config.mjs`
- Create: `systems/platform/mcp-runtime/src/core/config.ts`
- Create: `systems/platform/mcp-runtime/src/core/auth.ts`
- Create: `systems/platform/mcp-runtime/src/core/log.ts`
- Create: `systems/platform/mcp-runtime/src/core/registry.ts`
- Create: `systems/platform/mcp-runtime/src/core/runtime.ts`
- Create: `systems/platform/mcp-runtime/src/core/http.ts`
- Modify: `systems/platform/mcp-runtime/src/index.ts`
- Create: `systems/platform/mcp-runtime/tests/core/config.test.ts`
- Create: `systems/platform/mcp-runtime/tests/core/auth.test.ts`
- Create: `systems/platform/mcp-runtime/tests/core/log.test.ts`
- Create: `systems/platform/mcp-runtime/tests/core/registry.test.ts`
- Create: `systems/platform/mcp-runtime/tests/core/runtime.test.ts`
- Create: `systems/platform/mcp-runtime/tests/core/http.test.ts`

**Interfaces:**
- Consumes: `McpServer` factories registered by slug.
- Produces:

```ts
export type ServerRegistration = {
  slug: string;
  createServer(context: { signal: AbortSignal }): Promise<McpServer>;
  readiness(signal: AbortSignal): Promise<boolean>;
};
export class ServerRegistry {
  register(registration: ServerRegistration): void;
  get(slug: string): ServerRegistration | undefined;
  list(): readonly ServerRegistration[];
}
export type RuntimeLogEvent = {
  event: string;
  serverSlug?: string;
  sessionIdHash?: string;
  durationMs?: number;
  outcome?: "success" | "failure" | "cancelled";
  errorCode?: string;
};
export type RuntimeOptions = {
  registry: ServerRegistry;
  internalToken: string;
  requestTimeoutMs: number;
  logger(event: RuntimeLogEvent): void;
};
export function createMcpRuntime(options: RuntimeOptions): {
  app: Express;
  listen(port: number): Promise<Server>;
  close(graceMs?: number): Promise<void>;
};
```

- [ ] **Step 1: Write failing core tests**

Test duplicate/invalid slug rejection; bearer auth on `/mcp/:slug`; unauthenticated but nonsensitive `/healthz`; readiness false while a registered server is unavailable; session creation/reuse/404; body limit 1 MiB; per-request timeout/cancellation; PPID session failure not closing unrelated sessions; sanitized bounded logs; shutdown returning 503 to new work, aborting after grace, and closing every MCP server/transport exactly once.

Run: `npm test --workspace @gemastik/platform-mcp-runtime -- tests/core`

Expected: FAIL because core modules do not exist.

- [ ] **Step 2: Implement strict runtime configuration and log events**

Parse port, 1–120 second timeouts, 1–60 second shutdown grace, log level, internal bearer token, PPID URL/token, and contract directory with Zod. The logger accepts only `{ event, serverSlug?, sessionIdHash?, durationMs?, outcome?, errorCode? }`; hash session IDs and reject unknown keys so payloads, headers, NIK, credentials, prompts, documents, and raw errors cannot be logged.

- [ ] **Step 3: Implement registry and Streamable HTTP session lifecycle**

Adapt the existing test adapter's session logic to `/mcp/:slug`. Store `{ server, transport, abortController }` per opaque SDK session ID. Require bearer auth before parsing JSON. Permit new sessions only for POST `initialize`; route known sessions to their transport; return 404 for unknown sessions and 400 for invalid initialization. Configure SDK JSON responses and close callbacks.

- [ ] **Step 4: Implement health, readiness, isolation, and shutdown**

`GET /healthz` returns `{status:"ok"}`. `GET /readyz` runs each registration's readiness under a bounded abort signal and returns only `{status, servers:{slug:"ready"|"unavailable"}}`. On SIGTERM/SIGINT, set draining first, reject new MCP work with 503, wait for active requests until grace expires, abort remaining contexts, close sessions, then close HTTP.

- [ ] **Step 5: Run core tests and typecheck**

```bash
npm test --workspace @gemastik/platform-mcp-runtime -- tests/core
npm run typecheck --workspace @gemastik/platform-mcp-runtime
npm run build --workspace @gemastik/platform-mcp-runtime
```

Expected: PASS; built output has no import from `systems/platform/web` or `systems/ppid`.

- [ ] **Step 6: Commit runtime core**

```bash
git add systems/platform/mcp-runtime
git commit -m "feat(platform): add isolated mcp runtime core"
```

### Task 10: Replace the JSON Repository with the PPID HTTP Client and Tools

**Files:**
- Create: `systems/platform/mcp-runtime/src/servers/ppid/contract.ts`
- Create: `systems/platform/mcp-runtime/src/servers/ppid/errors.ts`
- Create: `systems/platform/mcp-runtime/src/servers/ppid/client.ts`
- Create: `systems/platform/mcp-runtime/src/servers/ppid/projection.ts`
- Create: `systems/platform/mcp-runtime/src/servers/ppid/server.ts`
- Create: `systems/platform/mcp-runtime/tests/ppid/client.test.ts`
- Create: `systems/platform/mcp-runtime/tests/ppid/server.test.ts`
- Move: `systems/platform/web/tests/unit/ppid-repository.test.ts` to `systems/platform/mcp-runtime/tests/fixtures/reference-ppid/repository.test.ts`
- Move: `systems/platform/web/tests/contract/ppid-adapter.test.ts` to `systems/platform/mcp-runtime/tests/fixtures/reference-ppid/adapter-v1.test.ts`
- Move: `systems/platform/web/tests/contract/ppid-adapter-v2.test.ts` to `systems/platform/mcp-runtime/tests/fixtures/reference-ppid/adapter-v2.test.ts`
- Replace: `systems/platform/web/tests/integration/ppid-failure-matrix.test.ts` with protocol stubs that do not import sibling workspace source
- Delete: production references to `repository.ts` or JSON data-file environment variables

**Interfaces:**
- Consumes: `PPID_API_BASE_URL`, `PPID_INTEGRATION_TOKEN`, both contract manifests, and `ServerRegistry`.
- Produces:

```ts
export type InformationRequestDraft = {
  nama_lengkap: string;
  nik: string;
  alamat: string;
  pekerjaan: string;
  no_telpon: string;
  email: string;
  rincian_informasi: string;
  tujuan_penggunaan: string;
  cara_memperoleh: "melihat_membaca" | "mendengarkan" | "salinan";
  cara_mendapatkan_salinan: "ambil_langsung" | "email" | "pos" | "kurir";
};
export type ValidateInput = InformationRequestDraft;
export type ValidateOutput = { valid: boolean; missing_fields: string[] };
export type CreateInput = InformationRequestDraft & { idempotency_key: string };
export type CreateOutput = { status: "submitted" | "duplicate" | "unknown"; ticket_number: string };
export type LookupInput = { ticket_number: string; nik?: never } | { ticket_number?: never; nik: string };
export type SafeStatus = {
  ticket_number: string;
  rincian_informasi: string;
  status: string;
  created_at: string;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
};
export type LookupOutput = SafeStatus[];
export type ReconcileInput = { idempotency_key: string };
export type ReconcileOutput = SafeStatus[];

export interface PpidClient {
  validate(input: ValidateInput, signal: AbortSignal): Promise<ValidateOutput>;
  create(input: CreateInput, signal: AbortSignal): Promise<CreateOutput>;
  lookup(input: LookupInput, signal: AbortSignal): Promise<LookupOutput>;
  reconcile(input: ReconcileInput, signal: AbortSignal): Promise<ReconcileOutput>;
  ready(signal: AbortSignal): Promise<boolean>;
}
export function createPpidRegistration(client: PpidClient): ServerRegistration;
```

- [ ] **Step 1: Write failing client and MCP contract tests**

Cover bearer header and no browser credential exposure; exact POST paths; strict input rejection before network; successful output schema validation; extra `nik`, credential, document, or raw payload field rejection; non-JSON/oversized output rejection; 401/429/503 mapping; read timeout retryable; mutation timeout `MUTATION_RESULT_UNKNOWN` without a second POST; identical key forwarding; idempotency conflict; reconciliation by idempotency key; contradictory reconciliation `RECONCILIATION_INCONSISTENT`; and four-tool discovery at `/mcp/ppid`.

Run: `npm test --workspace @gemastik/platform-mcp-runtime -- tests/ppid`

Expected: FAIL because production PPID modules do not exist.

- [ ] **Step 2: Load and compile contracts once**

Resolve `contracts/ppid-mcp-v2.json` and `contracts/ppid-integration-v1.json` from `CONTRACTS_DIR`. Compile every request/response schema with Ajv strict mode and formats. Fail process startup on missing/invalid contracts. Export typed parsing functions that return generic contract errors without including raw input/output.

- [ ] **Step 3: Implement a no-retry, timeout-aware PPID client**

Use `fetch` with `Authorization: Bearer`, `Content-Type: application/json`, `Accept: application/json`, and `Idempotency-Key` only on create. Combine caller cancellation with read/mutation timeout signals. Never retry in this client. Before parsing, reject responses over the contract byte limit. Map mutation abort after dispatch to `MUTATION_RESULT_UNKNOWN`; map read abort to retryable `TEMPORARY_FAILURE`; never attach response bodies or request input to errors/logs.

- [ ] **Step 4: Implement allowlisted projection and MCP tools**

Validate PPID output before projection. Construct tool responses field-by-field and call a recursive sensitive-value assertion before returning. Treat all text as data. Register exactly four tools from the v2 manifest. Each handler returns `{content:[{type:"text",text:JSON.stringify(envelope)}], structuredContent:envelope}`. Mark validate/lookup/reconcile read-only and create idempotent but mutating. Never expose API base URL or credential metadata in discovery.

- [ ] **Step 5: Register PPID and remove production file storage**

In `src/index.ts`, construct `PpidClient`, register slug `ppid`, and start the core. Keep the old JSON repository, fault switches, and fake server solely under `tests/fixtures/reference-ppid`. Remove `PPID_ADAPTER_DATA_FILE` and any production `fs` writes from runtime code.

- [ ] **Step 6: Run PPID runtime tests**

```bash
npm test --workspace @gemastik/platform-mcp-runtime -- tests/ppid tests/core tests/contract-manifest.test.ts
npm run typecheck --workspace @gemastik/platform-mcp-runtime
rg -n 'repository|dataFile|PPID_ADAPTER_DATA_FILE|\.json.*write' systems/platform/mcp-runtime/src
```

Expected: tests pass; the search prints no production file-repository reference.

- [ ] **Step 7: Commit the production PPID MCP server**

```bash
git add systems/platform/mcp-runtime contracts
git commit -m "feat(platform): proxy ppid mcp tools through official api"
```

### Task 11: Wire Platform-to-MCP Authentication and Run Real Cross-system Tests

**Files:**
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/mcp/types.ts`
- Modify: Platform bootstrap/config for the built-in PPID connection
- Modify: all Compose files from Task 4
- Create: `systems/platform/mcp-runtime/tests/e2e/ppid-api.test.ts`
- Create: `systems/platform/mcp-runtime/tests/e2e/helpers/ppid-api.ts`
- Create: `systems/platform/mcp-runtime/tests/e2e/privacy.test.ts`
- Create: `systems/platform/mcp-runtime/tests/e2e/failure-matrix.test.ts`

**Interfaces:**
- Consumes: internal MCP bearer credential stored/encrypted by Platform and PPID integration bearer available only to MCP runtime.
- Produces: Platform → `/mcp/ppid` → PPID API flow with isolated SQLite test database and real FastAPI domain service.

- [ ] **Step 1: Write failing end-to-end tests against a real PPID API process**

The helper calls `mkdtemp(path.join(tmpdir(), "gemastik-ppid-e2e-"))`, builds `DATABASE_URL` as ``sqlite:///${path.join(directory, "ppid.db")}``, starts PPID API with a 32+ character integration token, test upload directory, and random loopback port, then starts MCP runtime with matching token and contract directory. Tests connect with the MCP SDK and exercise validate, create, duplicate replay, conflict, lookup by ticket/NIK, unknown mutation result, reconcile, unavailable API, read timeout, malformed/extra-sensitive output, rate limit, and server shutdown.

Run: `npm test --workspace @gemastik/platform-mcp-runtime -- tests/e2e`

Expected: FAIL until Compose/config and Platform gateway authentication are wired.

- [ ] **Step 2: Configure the Platform gateway for the internal runtime**

Use existing encrypted bearer support in `lib/mcp/gateway.ts`. The built-in PPID connection endpoint is `${PLATFORM_MCP_RUNTIME_URL}/mcp/ppid`, uses `authType: "bearer_token"`, and stores only an encrypted internal token. The browser never receives the endpoint credential. Retain SSRF endpoint policy; allow the configured private service hostname only through an explicit server-side internal-runtime setting, not a general private-network exception.

- [ ] **Step 3: Wire secret ownership in Compose**

`platform-web` receives `PLATFORM_MCP_RUNTIME_URL=http://platform-mcp-runtime:3100` and the internal runtime credential required for bootstrap/encryption. `platform-mcp-runtime` receives that internal credential plus PPID integration credential. `ppid-api` receives only the PPID integration credential. `ppid-web` receives neither. Add `stop_grace_period: 30s` to MCP runtime and API.

- [ ] **Step 4: Run the full failure and privacy matrix**

```bash
npm test --workspace @gemastik/platform-mcp-runtime -- tests/e2e
npm test --workspace @gemastik/platform-web -- tests/unit/mcp-gateway.test.ts tests/unit/mcp-sanitize.test.ts tests/integration/ppid-failure-matrix.test.ts tests/integration/citizen-privacy-audit.test.ts
npm run test:ppid-api -- -q tests/test_integration_api.py
```

Expected: PASS; NIK and credentials are absent from captured Platform audit/logs, MCP logs/responses, URLs, and serialized test artifacts.

- [ ] **Step 5: Smoke test both deployment modes**

Run PPID standalone, point Platform standalone at its reachable URL, and complete one validate/create/lookup flow. Then run aggregate Compose and repeat using internal `ppid-api` DNS. Stop PPID API during a read and during a mutation to verify the two distinct outcomes. Stop the PPID MCP server and verify Platform web health and unrelated MCP sessions remain available.

- [ ] **Step 6: Commit cross-system wiring**

```bash
git add systems compose.yml compose.dev.yml .env.example
git commit -m "feat: connect platform mcp runtime to ppid integration api"
```

### Task 12: Document Operations and Run Final Acceptance

**Files:**
- Rewrite: `README.md`
- Create: `systems/platform/README.md`
- Rewrite: `systems/ppid/README.md`
- Create: `docs/operations/monorepo-compose.md`
- Create: `docs/operations/ppid-integration.md`
- Create: `docs/superpowers/evidence/2026-07-23-platform-ppid-final-verification.md`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: all implementation tasks.
- Produces: exact independent/aggregate commands, secret ownership table, migration/runbook, failure behavior, rollback path, and final evidence for all twelve acceptance criteria.

- [ ] **Step 1: Write a failing documentation contract test**

Extend `scripts/verify-repository-layout.test.mjs` to assert root README contains all required commands (`dev`, `dev:platform`, `dev:ppid`, `up`, `up:platform`, `up:ppid`, `build`, `lint`, `test`, `verify`), all five service names, both migration owners, and the sentence that MCP runtime never accesses PPID database directly.

Run: `node --test scripts/verify-repository-layout.test.mjs`

Expected: FAIL until documentation is rewritten.

- [ ] **Step 2: Write operator-facing documentation**

Document prerequisite versions, environment-copy commands, standalone and aggregate Compose commands, optional knowledge-worker profile, health/readiness URLs, PPID Alembic one-shot command, Platform Supabase workflow from its new directory, named-volume backup/restore, TLS requirement across hosts, credential rotation order, mutation-timeout reconciliation, graceful shutdown, and rollback to the pre-move commits. State explicitly that actual local data/environment files were moved without printing values and rebuildable caches were not migrated.

- [ ] **Step 3: Run the complete repository acceptance suite**

```bash
npm run verify
npm run test:ppid-api -- -q
npm test --workspace @gemastik/platform-mcp-runtime -- tests/e2e
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env.example config -q
docker compose -f systems/ppid/compose.yml --env-file systems/ppid/.env.example config -q
docker compose -f compose.yml --env-file .env.example config -q
docker compose -f compose.yml -f compose.dev.yml --env-file .env.example config -q
git diff --check
git status --short
```

Expected: all verification commands pass; `git status --short` contains only intended tracked changes before the final commit.

- [ ] **Step 4: Run explicit repository and secret checks**

```bash
test "$(find . -name .git -type d -not -path './.git' -print | wc -l)" -eq 0
test "$(find . -name package-lock.json -print | wc -l)" -eq 1
test -z "$(git ls-files | rg '(^|/)\.env($|\.)' | rg -v '\.example$' || true)"
test -z "$(rg -l --hidden --glob '!**/tests/**' --glob '!*.example' 'sb_secret_[A-Za-z0-9._~-]{16,}|service_role_[A-Za-z0-9._~-]{16,}|Bearer [A-Za-z0-9._~-]{16,}' systems/*/*/src systems/ppid/api/app scripts compose.yml compose.dev.yml 2>/dev/null || true)"
test -z "$(rg -n --glob '!docs/superpowers/specs/**' --glob '!docs/superpowers/plans/**' 'ppid/frontend/my-app|ppid/backend|adapters/ppid' . || true)"
```

Expected: every `test` command exits 0.

- [ ] **Step 5: Record evidence and commit documentation**

Write each command, exit code, image ID, service health result, and acceptance-criterion mapping to `docs/superpowers/evidence/2026-07-23-platform-ppid-final-verification.md`, excluding secrets and submitted private data.

```bash
git add README.md systems docs scripts .gitignore compose.yml compose.dev.yml package.json package-lock.json contracts
git commit -m "docs: publish monorepo operations and acceptance evidence"
```

---

## Acceptance Traceability

| Spec requirement | Implemented and verified by |
| --- | --- |
| One Git repository, clean `systems/` boundaries | Tasks 1, 2, 5, 12 |
| Independent Platform and PPID builds/deployments | Tasks 3, 4, 12 |
| Aggregate root Compose and hot reload | Tasks 4, 11, 12 |
| Development/production image targets | Task 3 |
| One npm workspace lockfile | Tasks 2, 12 |
| Unchanged database/migration ownership | Tasks 1, 5, 7, 12 |
| Production MCP runtime separate from Next.js | Tasks 9, 10, 11 |
| PPID MCP uses official PPID API; JSON is test-only | Tasks 7, 10, 11 |
| Authentication, timeouts, idempotency, reconciliation, sanitization | Tasks 7–11 |
| Baseline tests preserved | Tasks 1, 5, 12 |
| Root standalone/aggregate documentation | Task 12 |
| MCP Builder UI/model/provisioning remains out of scope | Global constraints and Tasks 9–10 registry seam only |
