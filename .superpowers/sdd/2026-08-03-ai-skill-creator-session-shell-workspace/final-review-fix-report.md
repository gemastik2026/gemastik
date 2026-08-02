# Final review fix report

Date: 2026-08-03
Base reviewed: b83653a
Implementation commit: 5372646fae715372cfbcb88bda718593a302ab1e

## Changed files

- docs/operations/skill-creator.md
- systems/platform/compose.yml
- systems/platform/web/Dockerfile
- systems/platform/web/creator-runtime/seccomp.json
- systems/platform/web/components/skill-creator/reducer.ts
- systems/platform/web/components/skill-creator/skill-creator-workspace.tsx
- systems/platform/web/components/skill-creator/stream-client.ts
- systems/platform/web/components/skill-creator/workspace-client.ts
- systems/platform/web/lib/skill-creator/shell-executor.ts
- systems/platform/web/lib/skill-creator/workspace-contracts.ts
- systems/platform/web/lib/skill-creator/workspace-manager.ts
- systems/platform/web/lib/skills/repository.ts
- systems/platform/web/tests/components/skill-creator-stream-client.test.ts
- systems/platform/web/tests/components/skill-creator-workspace.test.tsx
- systems/platform/web/tests/integration/skill-creator-resource-scope.test.ts
- systems/platform/web/tests/integration/skill-creator-shell-isolation.test.ts
- systems/platform/web/tests/unit/docker-runtime.test.ts
- systems/platform/web/tests/unit/skill-creator-shell-executor.test.ts

## Finding resolutions

### 1. Descendant/process cleanup escape — fixed

shell-executor.ts now snapshots the /proc parent tree, stops and kills the
operation process group plus every discovered descendant, and waits for the
captured PIDs to exit before rejecting or resolving. Cleanup is also performed
after normal completion so a forked child cannot survive a successful command.
The child is launched with --die-with-parent, --new-session, and --as-pid-1;
the inner seccomp allowlist no longer permits setsid, preventing the compatible
daemonization escape. The runtime adversarial test attempts a fork/setsid
daemon and verifies that it cannot create a persistent file. Unit tests cover
waiting for a complete injected descendant tree and cleanup on abort/resource
failure.

### 2. Resource limits fail open — fixed

The fixed limits are centralized in CREATOR_WORKSPACE_LIMITS and applied with
the pinned Alpine util-linux=2.42.1-r0 package. prlimit applies address space,
process count, file size, open-file count, and 300-second CPU-time ceilings;
taskset applies the two-core affinity ceiling. Missing helpers are preflight
failures, and any limiter failure kills/waits for the child and returns
CREATOR_SHELL_UNAVAILABLE.

The operation monitor fails closed if usage cannot be read and enforces the
512 MiB aggregate operation tree (including the operation-owned .creator-tmp
directory) and 128-process ceiling. The 20 MiB promoted-package ceiling is
kept separate. Existing wall-time and stdout/stderr ceilings remain enforced.
Compose also bounds the service /tmp tmpfs at 768 MiB. Focused tests cover
limiter failure, storage overflow, process overflow, exact prlimit arguments,
package/helper pinning, and Compose configuration.

### 3. Repeated active-session Save bypass — fixed

The browser now uses checkpoint Save for every Save while a session and lock
are active. After a successful checkpoint Save it explicitly stops the server
session, disposes the stream controller without issuing a second stop request,
and retires the session in the reducer. Only then can a later Save use the
legacy manual onSave path. This preserves the browser-authority boundary and
prevents an active session from being bypassed. The component regression test
covers the first checkpoint Save followed by a later manual Save only after
retirement.

### 4. New-Skill target agent scope — fixed

Institution-scoped loadAgentContext and loadStudio agent lookups now add
institution_id = scope.institutionId. Platform scope remains explicit: the
session service accepts only GLOBAL_AGENT_ID. The integration suite includes
an institution-B request targeting an institution-A agent for a new Skill and
expects CREATOR_TARGET_AGENT_INVALID.

### 5. Bubblewrap prerequisites — fixed

The platform Compose service explicitly uses seccomp=unconfined for the outer
Docker profile required by unprivileged Bubblewrap user namespaces, drops all
capabilities, enables no-new-privileges, and bounds service /tmp. The inner
compiled seccomp filter remains mandatory and fail-closed. The web image
installs Bubblewrap and the pinned util-linux limiter helpers, and the
operations runbook documents user-namespace, outer-seccomp, helper, runtime,
and inner-filter preflight checks.

### 6. Browser binary snapshot verification — fixed

Binary snapshots are now required to use canonical strict base64. Before a
session response is returned to browser state, and before stream snapshots are
applied, every binary is decoded and checked for byte length and SHA-256; the
root checksum is then recomputed and checked. Malformed base64, mismatched
length/hash, mixed text/binary fields, or a bad root checksum is rejected with
CREATOR_SNAPSHOT_INVALID. Recovery and working-file conversion use the same
strict decoder. Tests cover malformed binary base64 and the full response path.

## Verification commands and outputs

All commands below were run from systems/platform/web unless stated.

    npx vitest run tests/unit/docker-runtime.test.ts tests/unit/skill-creator-shell-executor.test.ts tests/components/skill-creator-workspace.test.tsx tests/components/skill-creator-stream-client.test.ts tests/unit/skill-creator-session-route.test.ts tests/integration/skill-creator-resource-scope.test.ts tests/integration/skill-creator-shell-isolation.test.ts -v
    Test Files  6 passed | 1 skipped (7)
    Tests       109 passed | 23 skipped (132)

    npx vitest run --config vitest.acceptance.config.ts tests/acceptance/skill-creator-architecture.test.ts -v
    Test Files  1 passed (1)
    Tests       25 passed (25)

    npm run verify:skill-creator
    creator unit+component tests: 27 files passed, 449 tests passed
    creator acceptance test: 1 file passed, 25 tests passed
    creator shell isolation test: 1 test passed, 9 skipped

The same verify:skill-creator command then reached its required typecheck step
and failed with the repository's pre-existing unrelated API/schema errors,
including missing knowledge exports, MCP type drift, and generated Supabase
query type mismatches. The touched repository file only reported existing
errors at unrelated max_count RPC calls; no error pointed at the new scoped
agent-query lines.

    npm run lint
    Error: Cannot find module 'next/dist/compiled/babel/eslint-parser'

This is an environment/dependency installation blocker in the existing
workspace node_modules, before linting project files.

    npx vitest run --config vitest.config.ts
    Output stopped after the existing Compose warning:
    The "AI_PLANE_HOME" variable is not set. Defaulting to a blank string.
    error while interpolating services.lightrag-postgres.volumes.[]: required variable AI_PLANE_INDEX_SLOT is missing a value: required

No Vitest process remained when checked with ps; the command produced no final
status, so it was not used as a completion gate. The targeted suites above are
the covering evidence for this wave.

    docker compose -f systems/platform/compose.yml config --no-interpolate
    exit 0; rendered platform-web includes no-new-privileges:true,
    seccomp=unconfined, cap_drop: ALL, and tmpfs.

    docker run --rm node:22-alpine sh -lc "apk add --no-cache 'util-linux=2.42.1-r0' ..."
    /usr/bin/prlimit
    /usr/bin/taskset
    prlimit from util-linux 2.42.1
    taskset from util-linux 2.42.1

    git diff --check
    exit 0

## Self-review

- The active-session Save path has no legacy fallback until the server session
  is explicitly stopped and the reducer marks it retired.
- Institution scoping is applied in both repository agent lookup paths; global
  platform targeting is explicit rather than implicit.
- Limiter setup is both preflight-verified and fail-closed at application time;
  operation storage includes the bound /tmp directory.
- Snapshot checks run on session creation, GET, PATCH responses, stream
  operation completion, and recovery conversion.
- The inner seccomp filter denies setsid; process-tree cleanup remains the
  fallback for compatible fork/background behavior.
- No unrelated working-tree changes were present before the implementation
  commit.

## Deferred minor findings

The following were intentionally deferred because they are outside the six
critical/important findings and changing them would expand the wave without
improving the reviewed escape, isolation, scope, or snapshot boundaries:

- Startup orphan cleanup still preserves recent unregistered directories for
  the existing idle-grace period; this avoids deleting a just-created workspace
  during startup races.
- Promotion does not add a new chmod pass; session roots/checkpoints are
  created with the plan-approved restrictive modes and no new promotion path
  changes those modes.
- Task 8 live Supabase first-admin/idempotency coverage remains environment
  dependent and is not part of this shell/workspace fix wave.
- Task 10 session-creation POST abort/idempotency remains a separate API
  lifecycle concern.
- Task 11 selected-directory scanning remains unchanged because the workspace
  policy intentionally scopes scan roots; scanning all tracked files would
  exceed the session workspace boundary.
- Task 12 loose per-promotion E2E event pairing remains unchanged; the focused
  Save/session tests cover the reviewed checkpoint authority boundary.

## Commit

Complete implementation fix-wave commit:
5372646fae715372cfbcb88bda718593a302ab1e

