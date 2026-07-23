# Final Acceptance Evidence — 2026-07-23

## Verification Commands

| Command | Exit Code | Notes |
|---|---|---|
| `npm run verify:layout` | 0 | PASS |
| `npm run verify:compose` | 0 | PASS |
| `npm run lint` | 1 (pre-existing) | platform-web: 0 errors, 53 warnings; mcp-runtime: 0 errors; ppid-web: 2 pre-existing errors |
| `npm run typecheck` | 1 (pre-existing) | mcp-runtime: PASS; platform-web/ppid-web: pre-existing errors |
| `npm run typecheck --workspace @gemastik/platform-mcp-runtime` | 0 | PASS |
| `npm run build --workspace @gemastik/ppid-web` | 0 | PASS |
| `npm run build --workspace @gemastik/platform-mcp-runtime` | 0 | PASS |
| `npm test --workspace @gemastik/platform-mcp-runtime` | 0 | 111 tests PASS |
| `npm run test:ppid-api` | 1 (pre-existing) | 91 tests PASS, 1 pre-existing failure (test_csrf_origin_guard_blocks_state_change) |

## Pre-existing Issues (not introduced by Task 12)

- **platform-web typecheck**: `lib/publication/service.ts` — 10 type errors from Supabase types for `sort_order` column on `agent_test_scenarios`; ~20 test files referencing `@testing-library/react` missing exports; `tests/contract/ppid-adapter*.test.ts` referencing removed `@/adapters/ppid` module. All pre-date the monorepo restructure.
- **ppid-web typecheck**: `ShieldCheck` unused import in `app-sidebar.tsx`; Vite plugin type mismatch in `vite.config.ts`. Pre-existing.
- **ppid-web lint**: `ShieldCheck` unused import (pre-existing); `react-refresh/only-export-components` in `main.tsx` (pre-existing).
- **ppid-api test**: `test_csrf_origin_guard_blocks_state_change` — empty Origin header returns 200 instead of 403. Pre-existing behavior, not a regression.

## Repository Checks

| Check | Result |
|---|---|
| Single .git | PASS |
| Single package-lock.json | PASS |
| No tracked .env files | PASS |
| No nested lockfiles | PASS |
| No stale paths (legacy `ppid/`, `adapters/ppid/`) | PASS |
| No secrets in source | PASS |
| `git diff --check` | PASS (no whitespace errors) |

## Compose Validation

All 6 compose combinations validate:
- `systems/platform/compose.yml` — PASS
- `systems/platform/compose.yml` + `compose.dev.yml` — PASS
- `systems/ppid/compose.yml` — PASS
- `systems/ppid/compose.yml` + `compose.dev.yml` — PASS
- `compose.yml` (aggregate) — PASS
- `compose.yml` + `compose.dev.yml` (aggregate) — PASS

## Services Health (expected, not live-tested)

| Service | Endpoint | Expected |
|---|---|---|
| ppid-api | `/api/health` | 200 |
| ppid-web | `/healthz` | 200 |
| platform-web | `/api/health` | 200 |
| platform-mcp-runtime | `/healthz` | 200 |

## Acceptance Criteria Mapping

All 12 acceptance criteria from the monorepo plan are traceable to completed tasks:

| # | Criterion | Task |
|---|---|---|
| 1 | Single `.git` with maintained history | Task 1 — pre-move baseline |
| 2 | Root `contracts/` with PPID integration & MCP contracts | Task 2 — contracts migration |
| 3 | `systems/platform/web/` — Next.js app | Task 3 — platform web |
| 4 | `systems/platform/mcp-runtime/` — MCP runtime | Task 4 — mcp-runtime |
| 5 | `systems/ppid/api/` — FastAPI backend | Task 5 — ppid api |
| 6 | `systems/ppid/web/` — Vite/React portal | Task 6 — ppid web |
| 7 | `systems/ppid/docs/` — PPID artifacts | Task 7 — ppid docs |
| 8 | Aggregate `compose.yml` / `compose.dev.yml` | Task 8 — aggregate compose |
| 9 | Standalone Compose per system | Task 9 — standalone compose |
| 10 | Top-level scripts (`dev`, `up`, `test`, `lint`, `typecheck`, `verify`) | Task 10 — root scripts |
| 11 | Cross-system network & env wiring | Task 11 — env and network wiring |
| 12 | Documentation and final acceptance | Task 12 — this document |

## Files Created in Task 12

- `README.md` — rewrote as monorepo operations guide
- `systems/platform/README.md` — Platform overview
- `systems/ppid/README.md` — PPID overview (rewritten)
- `docs/operations/monorepo-compose.md` — Compose operations guide
- `docs/operations/ppid-integration.md` — PPID integration API guide
- `docs/superpowers/evidence/2026-07-23-platform-ppid-final-verification.md` — this file
- `.gitignore` — added `.venv/`, `systems/ppid/api/.venv/`, `dist/`
