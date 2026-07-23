# Pre-Move Baseline — 2026-07-23

## Repository Identities

- **Outer repo HEAD:** `cdce2db156ff254b9fbee0c31a86384624ee1468`
- **PPID nested repo HEAD:** `3650193c83e992286c45cc26242eb774ffd5597e`
- **Outer git status:** Only untracked: `.agents/`, `.claude/`, `.playwright-cli/`, `.playwright/`, `ppid/`

## Platform Commands

### typecheck (`tsc --noEmit`)
**Exit:** 2 **| Result:** FAIL — Pre-existing errors
- `lib/publication/service.ts`: Type errors on `SelectQueryError<"column 'sort_order' does not exist on 'agent_test_scenarios'.">` (10 errors)
- `ppid/frontend/my-app/**`: ~80+ TS errors from PPID frontend (missing modules, type mismatches) — this is the nested PPID source, not Platform source

### lint (`eslint .`)
**Exit:** 1 **| Result:** FAIL — 14 errors, 58 warnings (pre-existing)

### test (`vitest run`)
**Exit:** 1 **| Result:** FAIL — 1 failed, 610 passed, 58 skipped (107 files)
- `tests/components/agent-editor.test.tsx > AgentEditor staged builder > adds, duplicates, reorders, and confirms deletion`: Test timed out in 5000ms

### build (`next build`)
**Exit:** 1 **| Result:** FAIL — Type error in `lib/publication/service.ts:146` (sort_order column missing)

## PPID Commands

### PPID Backend Tests
```bash
cd ppid/backend && PYTHONPATH=. /tmp/gemastik-ppid-baseline-venv/bin/pytest -q
```
**Exit:** 1 **| Result:** FAIL — 1 failed, 47 passed
- `test_csrf_origin_guard_blocks_state_change`: AssertionError — empty Origin header returns 200 instead of 403

### PPID Frontend (my-app)
```bash
cd ppid/frontend/my-app && npm ci && npm run lint && npm run build
```
- `npm ci`: PASS
- `npm run lint`: FAIL — 2 errors (react-refresh/only-export-components)
- `npm run build`: PASS — built in 6.92s

### PPID Docker Compose Config
- `ppid/docker-compose.dev.yml`: FAIL — missing SECRET_KEY variable
- `ppid/docker-compose.prod.yml`: FAIL — missing CORS_ORIGINS variable

## Summary

All failures above are pre-existing and recorded for comparison after the monorepo move.
