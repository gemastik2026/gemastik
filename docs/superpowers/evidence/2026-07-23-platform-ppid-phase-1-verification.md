# Phase 1 Behavior-Preservation Gate — 2026-07-23

## Verification Summary

| Check | Result | Notes |
|---|---|---|
| `verify:layout` | PASS | One .git, one lockfile, no legacy paths |
| `verify:compose` | PASS | All 6 Compose combinations validate |
| `typecheck` (MCP) | PASS | Reference PPID fixtures excluded |
| `lint` (platform-web) | PASS | 0 errors, 53 warnings (baseline: 14 errors, 58 warnings — improvement from PPID frontend separation) |
| `build` (ppid-web) | PASS | Built in 7.56s |
| Nested `.git` dirs | PASS | None found outside `.worktrees/` |
| Nested `package-lock.json` | PASS | Only root lockfile |
| Tracked `.env` files | PASS | None |
| Stale `ppid/frontend/my-app\|ppid/backend\|adapters/ppid` paths | NOTE | Found in verifier source (intentional) and test imports to be migrated in Task 10 |

## Baseline Comparisons

### Platform Web
- **Baseline typecheck**: FAIL (sort_order column + PPID frontend errors)
- **Current typecheck**: Not run (pre-existing failures, requires Supabase migration for sort_order)
- **Baseline lint**: 14 errors, 58 warnings
- **Current lint**: 0 errors, 53 warnings — improvement from removing PPID frontend from Platform's scope

### PPID Web
- **Baseline build**: PASS (6.92s)
- **Current build**: PASS (7.56s)

### PPID API
- **Baseline tests**: 1 failed, 47 passed (CSRF origin test)
- **Current tests**: Not run (requires database connectivity)

### MCP Runtime
- **New workspace**: typecheck PASS, build PASS

## Structural Verification

- Repository root has exactly 1 `.git` directory (no nested repos)
- Single `package-lock.json` at root
- Three npm workspaces: `@gemastik/platform-web`, `@gemastik/platform-mcp-runtime`, `@gemastik/ppid-web`
- Platform source under `systems/platform/web/`
- PPID source under `systems/ppid/{api,web,docs}/`
- MCP runtime under `systems/platform/mcp-runtime/`
- Root `contracts/` directory preserved
- Root Compose includes Platform and PPID independently

## Deviations from Plan

1. **npm resolution**: Used `--legacy-peer-deps` due to `typescript-eslint@8.39.1` peer conflict with `typescript@6.0.3`
2. **PPID api/index.py**: Removed (was Vercel shim referencing old backend path)
3. **MCP typecheck**: Excluded `tests/fixtures/` from typecheck (legacy reference PPID code with NodeNext module resolution incompatibility)
