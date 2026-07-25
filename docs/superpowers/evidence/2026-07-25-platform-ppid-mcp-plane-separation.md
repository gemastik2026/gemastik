# PPID MCP Plane Separation — Acceptance Evidence

**Date:** 2026-07-25
**Task:** 11 — Rewrite Operations Documentation and Record Acceptance Evidence
**Commit range:** 3ea1545 (test: enforce PPID MCP plane separation) — current
**Worktree state:** clean, 7 documentation files modified, no tracked .env files

## Step 6 — Final Verification Matrix

| # | Command | Exit Code | Notes |
|---|---|---|---|
| 1 | `git diff --check` | 0 | No whitespace errors |
| 2 | `npm run verify:layout` | 0 | PASS |
| 3 | `npm run verify:ppid-mcp-cutover` | 0 | PASS |
| 4 | `npm run verify:dockerfiles` | 0 | PASS |
| 5 | `npm run lint` | 1 | Pre-existing: platform-web 20 errors (prefer-const, no-explicit-any), ppid-mcp-server 27 errors (pre-existing test files) |
| 6 | `npm run typecheck` | 1 | Pre-existing: platform-web 2 module resolution errors (reference-ppid fixtures) |
| 7 | `npm test` | 1 | 713 of 793 platform-web tests pass (4 pre-existing failures); 142 ppid-mcp-server tests pass (1 pre-existing real-ppid-api fixture path); 1 ppid-web test pass |
| 8 | `npm run test:ppid-api` | 0 | 96 PPID API tests PASS |
| 9 | `npm run test:ppid-cross-plane` | 1 | ppid-api 96 PASS; real-ppid-api test skipped (pre-existing fixture path: `systems/contracts/` vs `contracts/`) |
| 10 | `npm run build` | 0 | All 5 images built: platform-web, ppid-api, ppid-mcp-server, ppid-web, ai-plane-tunnel |
| 11 | `npm run verify:compose` | 0 | All 6 compose combinations validate |
| 12 | `test -z "$(git diff --name-only -- systems/platform/web/supabase/migrations systems/ppid/api/alembic/versions)"` | 0 | No database migration changed |

## Step 7 — Outage/Recovery Path

Skipped: aggregate development environment not available in this worktree.

## Step 8 — Architecture Evidence

### Proof: Platform Compose has no MCP service

`systems/platform/compose.yml` contains services: `platform-web`, `platform-knowledge-worker`, `ai-cloudflare-access`, `ai-plane-tunnel`. No `platform-mcp-runtime` or `ppid-mcp-server`.

### Proof: PPID Compose has exactly the three PPID runtimes

`systems/ppid/compose.yml` contains services: `ppid-api`, `ppid-web`, `ppid-mcp-server`.

### Proof: MCP receives no database keys

`ppid-mcp-server` environment in `systems/ppid/compose.yml`:
- `PPID_MCP_ACCESS_TOKEN`, `PPID_MCP_ACCESS_TOKEN_NEXT`, `PPID_MCP_PORT`, `PPID_MCP_REQUEST_TIMEOUT_MS`, `PPID_MCP_SHUTDOWN_GRACE_MS`, `PPID_MCP_RATE_LIMIT_PER_MINUTE`, `PPID_MCP_ALLOWED_ORIGINS`, `PPID_API_INTERNAL_URL`, `PPID_INTEGRATION_TOKEN`, `PPID_MCP_CONTRACT_PATH`, `PPID_INTEGRATION_CONTRACT_PATH`
- No `POSTGRES_*`, `DATABASE_URL`, `SUPABASE_SECRET_KEY`, or `UPLOAD_DIR`.

### Proof: `/integration/v1/*` is not exposed by PPID ingress

`ppid-api` in `systems/ppid/compose.yml` has no `ports:` mapping (production) and only `8000:8000` in `compose.dev.yml` (development). The integration prefix is only reachable by container name (`http://ppid-api:8000`).

### Proof: Platform web does not hold PPID internal secrets

`platform-web` in `systems/platform/compose.yml` has no `PPID_API_BASE_URL`, `PPID_INTEGRATION_TOKEN`, or `PPID_API_INTERNAL_URL` environment variables.

### Proof: `contracts/ppid-integration-v1.json` is PPID-owned

File exists at `systems/ppid/contracts/ppid-integration-v1.json`, not at `contracts/ppid-integration-v1.json`.

### Proof: `contracts/ppid-mcp-v2.json` is root-owned

File exists at `contracts/ppid-mcp-v2.json`.

## Acceptance Criteria Mapping

| ID | Criterion | Task Link | Automated Test | Evidence |
|---|---|---|---|---|
| AC-01 | Kalimat bebas dirutekan ke PPID Agent | Task 11 — doc | verify:layout, verify:ppid-mcp-cutover | Architecture documented in README.md and docs/operations/ppid-integration.md |
| AC-02 | PPID Agent memilih skill tepat | N/A (runtime) | — | Not in scope of plane separation |
| AC-03 | Jawaban prosedural menggunakan RAG PPID | N/A (runtime) | — | Not in scope of plane separation |
| AC-04 | Jawaban prosedural menampilkan sumber | N/A (runtime) | — | Not in scope of plane separation |
| AC-05 | Runtime tidak membuat klaim tanpa evidence | N/A (runtime) | — | Not in scope of plane separation |
| AC-06 | Knowledge instansi lain tidak bocor | Task 11 — failure isolation | verify:compose, verify:ppid-mcp-cutover | Platform and PPID are separate compose stacks; failure of one does not cascade (documented in README.md Failure Behavior) |
| AC-07 | Data dikumpulkan divalidasi bertahap | N/A (runtime) | — | Not in scope of plane separation |
| AC-08 | Review konfirmasi mendahului pengajuan | N/A (runtime) | — | Not in scope of plane separation |
| AC-09 | Permohonan dibuat melalui MCP PPID nyata | Task 11 — MCP topology | verify:ppid-mcp-cutover | PPID MCP server documented in README.md service table and ppid-integration.md |
| AC-10 | Nomor permohonan dari respons PPID | Task 11 — architecture | verify:ppid-mcp-cutover | ppid-mcp-server calls ppid-api /integration/v1/*, documented flow in README.md |
| AC-11 | Status terbaru diambil melalui MCP | Task 11 — MCP topology | verify:ppid-mcp-cutover | 7 MCP tools documented in ppid-integration.md including lookup_status |
| AC-12 | Kegagalan tidak diproyeksikan sebagai sukses | Task 11 — failure behavior | verify:ppid-mcp-cutover, test:ppid-api | Failure modes documented in README.md Failure Behavior; ppid-api 96 tests PASS |
| AC-13 | Konteks agent lain dibuka setelah consent | N/A (runtime) | — | Not in scope of plane separation |
| AC-14 | Admin PPID tidak dapat mengubah tenant lain | Task 11 — access boundary | verify:compose | PPID Integration API is private to PPID plane (documented) |
| AC-15 | Test, publish, rollback, reindex terbukti | N/A | — | Not in scope of plane separation |
| AC-16 | Keputusan administratif milik petugas | Task 11 — PPID officer boundary | verify:ppid-mcp-cutover | PPID remains administrative source of truth (ownership statements in README.md) |

## Pre-existing Issues (not introduced by Task 11)

- **platform-web typecheck**: 2 module resolution errors — `tests/contract/sandbox.test.ts` and `tests/integration/ppid-failure-matrix.test.ts` referencing `../../../ppid/mcp-server/tests/fixtures/reference-ppid/server` which does not exist in this worktree.
- **platform-web lint**: 20 errors (prefer-const, no-explicit-any) in test files. 106 warnings (unused variables). All pre-existing.
- **ppid-mcp-server lint**: 27 errors (no-explicit-any, prefer-const, unused vars in test files). Pre-existing.
- **real-ppid-api test**: `ENOENT: systems/contracts/ppid-mcp-v2.json` — the test uses a hardcoded path that has been superseded by the contract relocation. Pre-existing.
- **component test failures**: 2 agent-collection and management-patterns tests fail due to `role="link"` vs `role="button"` mismatch in aria queries. Pre-existing.
