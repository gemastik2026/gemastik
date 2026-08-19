# Skill Creator session shell operations

This runbook covers the platform-web Creator shell used by platform and
institution administrators to create or edit Skill packages. The browser keeps
the transcript, activity cards, and draft snapshot in memory. The server owns a
page-bound session workspace and promotes a checkpoint only after a successful
`exec_shell` command or an accepted manual patch.

## Runtime boundary

- `platform-web` owns the Bubblewrap/seccomp runtime, the session registry, and
  the only agent filesystem capability: `exec_shell`.
- The registry is one-replica and process-local. There is no database table,
  shared volume, background worker, or cross-replica session hand-off.
- The sweeper runs setiap lima menit; an idle session expires after **30 menit**.
  A process restart also removes every ephemeral workspace.
- The workspace has fixed limits: command 32 KiB, 5,000 files, package 20 MiB,
  operation 512 MiB, wall time 300 seconds, stdout/stderr 1 MiB each, and no
  PTY, background process, host path, or network namespace.
- Bubblewrap, the compiled seccomp filter, and the fixed runtime toolchain are
  mandatory. Startup and command failures fail closed with
  `CREATOR_SHELL_UNAVAILABLE` or the applicable safe limit code.
- The old AI-plane Creator sandbox, service, image, tunnel, and fixtures are
  removed. Creator shell isolation is maintained by the Bubblewrap/seccomp
  boundary described above.

## Prerequisites

1. Apply migrations `20260801090000_skill_creator_system_workflow.sql`,
   `20260801110000_remove_persistent_skill_evaluations.sql`, and
   `20260803090000_skill_creator_exec_shell_workflow.sql`, then
   `20260816120000_skill_creator_evaluation_loop.sql`.
2. Keep at least one enabled platform admin so the system workflow can be
   bootstrapped.
3. Build the platform-web image with Bubblewrap and the seccomp filter.
4. Confirm the deployment permits unprivileged user namespaces and the
   Compose service uses `seccomp=unconfined` for the outer Docker profile;
   the inner `/opt/creator-shell-seccomp.bpf` filter is still mandatory.
5. Confirm the fixed limit helpers are present: `prlimit` applies address-space,
   process, file-size, open-file, and CPU-time ceilings; `taskset` applies the
   two-core affinity ceiling. A missing or failing helper disables shell
   execution rather than running without limits.
6. Confirm `OLLAMA_BASE_URL=http://ai-plane-tunnel:11434` points at the private
   Tailscale egress to Ollama on `ai-server`, and that
   `OLLAMA_MODEL=gemma4:26b` is available. The Creator has no fallback model;
   keep the feature flag disabled if the dependency is unavailable.

## Bootstrap and forced workflow revision checks

Run these checks against the Platform Supabase database with `psql`:

```sql
-- Exactly one forced, published, non-archived workflow row.
select id, name, system_role, owner_scope, publication_status, archived_at,
       package_revision_id as active_revision
from public.skills
where system_role = 'skill_creator_workflow';

-- The active revision must be valid and contain a checksummed SKILL.md.
select r.id as revision_id, r.validation_status, r.root_checksum, r.entrypoint,
       f.path, f.byte_size, f.checksum as file_checksum
from public.skills s
join public.skill_packages p on p.id = s.package_id
join public.skill_package_revisions r on r.id = p.active_revision_id
join public.skill_package_files f on f.revision_id = r.id and f.path = 'SKILL.md'
where s.system_role = 'skill_creator_workflow';

-- The forced revision contains only the exec_shell capability.
select id, package_revision_id, publication_status, archived_at
from public.skills
where system_role = 'skill_creator_workflow';

select id, revision_number, validation_status, created_at
from public.skill_package_revisions
where package_id = (
  select package_id from public.skills where system_role = 'skill_creator_workflow'
)
order by revision_number desc;

-- History is immutable; the active revision is the latest published pointer.
select indexname, indexdef from pg_indexes
where tablename = 'skills' and indexname = 'skills_system_role_key';

select to_regclass('public.skill_evaluation_sessions');
```

Expected evidence is one published, non-archived system row; one valid active
revision with a non-empty checksum and `SKILL.md`; one partial unique index;
immutable older revisions visible in the history query; and `NULL` for the
retired evaluation table. Migration `20260803090000` forces the active workflow
to the default `exec_shell` revision. Any administrator-customized active
workflow is replaced by that default exec_shell revision; export old history
before migration if it is needed for review.

## Deployment and health checks

Set `SKILL_CREATOR_ENABLED=true` only after these checks:

```bash
curl -fsS http://localhost:3000/api/health
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env \
  exec platform-web sh -lc 'command -v bwrap && command -v prlimit && command -v taskset && test -r /opt/creator-shell-seccomp.bpf && test -x /opt/creator-runtime/bin/bash && unshare --user --map-root-user true'
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env \
  exec -T platform-web node -e "fetch('http://ai-plane-tunnel:11434/api/tags').then(async response => { if (!response.ok) process.exit(1); const body = await response.json(); if (!body.models?.some(model => model.name === 'gemma4:26b')) process.exit(1); }).catch(() => process.exit(1))"
cd systems/platform/web
npm run verify:skill-creator
```

The accepted browser/AI-plane journey is recorded in
[`Skill Creator AI-plane E2E acceptance`](../quality/skill-creator-ai-e2e-acceptance.md).
It must show a promoted `exec_shell` checkpoint, valid package validation,
complete behavioral evaluation, and the terminal `ready` event before the
feature is considered operational. Run the real PPID institution-admin gate
without the deterministic model fixture:

```bash
RUN_PLATFORM_E2E=true RUN_PLATFORM_LIVE_E2E=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npx playwright test --config playwright.live.config.ts \
  tests/e2e/skill-creator-ppid-live.spec.ts --project=desktop-chromium
```

The browser may cross any number of automatic continuation boundaries. The
server runs an unbounded quality loop and invalidates validation/evaluation evidence after each promoted
edit; `report_ready` is accepted only when every current case passes against a
fresh root checksum. The UI shows a human summary and quality counts, while
transport tool JSON remains hidden from the admin transcript.

Rollout order: verify the image and model, verify the flag-off route returns
404, verify one platform create and one workspace create with the flag enabled,
then keep the flag enabled in the deployment. Manual editor, import,
validation, Save, Publish, and accessibility journeys must remain usable if
the model or shell is unavailable.

## Safe failures and recovery

The UI exposes a structured activity card and never promotes a failed command.
Safe codes include:

- `CREATOR_PROVIDER_FAILURE`
- `CREATOR_WORKFLOW_MISSING`, `CREATOR_WORKFLOW_UNPUBLISHED`,
  `CREATOR_WORKFLOW_ARCHIVED`, `CREATOR_WORKFLOW_INVALID`
- `CREATOR_KNOWLEDGE_FAILED`
- `CREATOR_MCP_MUTATION_DENIED`, `CREATOR_MCP_READ_ONLY_REQUIRED`,
  `CREATOR_MCP_SCOPE_MISMATCH`, `CREATOR_MCP_AUTHORIZATION_REQUIRED`,
  `CREATOR_MCP_CALL_FAILED`
- `CREATOR_EVALUATOR_FAILED`, `CREATOR_EVALUATOR_RUBRIC_INVALID`,
  `CREATOR_EVALUATOR_BASELINE_REVISION_MISSING`
- `CREATOR_SHELL_UNAVAILABLE`, `CREATOR_SHELL_TIMEOUT`,
  `CREATOR_SHELL_RESOURCE_LIMIT`, `CREATOR_SHELL_OUTPUT_LIMIT`
- `CREATOR_SESSION_GONE`, `CREATOR_WORKSPACE_CONFLICT`

After `CREATOR_SESSION_GONE`, choose **Mulai sesi baru dari draft terakhir**.
The browser sends its in-memory snapshot as the new session seed. For a stale
manual PATCH, keep the local editor, inspect the server checkpoint, and choose
the explicit server/rebase action. There is no last-write-wins path.

## Security verification

- Bubblewrap binds only the session workspace; seccomp, clean environment,
  resource ceilings, and the no-network namespace fail closed.
- `exec_shell` is the only agent filesystem capability. The model receives a
  summary rather than a raw command or host path in activity cards.
- Credential-like keys and bearer values are redacted from event/context
  output. Read-only MCP requires an explicit read-only classification.
- The Creator system Skill is excluded from the citizen runtime by
  `.is("system_role", null)` but remains visible to platform admins.
- No Creator session, transcript, iteration, or evaluation data is persisted.

## Rollback

Fast rollback is:

```bash
export SKILL_CREATOR_ENABLED=false
docker compose -f systems/platform/compose.yml --env-file systems/platform/.env up -d --build platform-web
```

This returns the Creator route to 404 while preserving manual editor
continuity: manual edit, import, validation, Save, and Publish remain the
fallback. Keep the nullable `system_role` migration and citizen-runtime
exclusion in place. A full rollback requires redeploying the old source/image/
configuration; it cannot restore lost ephemeral workspaces.
Rollback tidak dapat memulihkan workspace ephemeral yang hilang.

## Data and incident evidence

Reload, idle expiry, and restart discard unsaved transcript/events and shell
workspace state. Only explicit Save creates an immutable package revision; only
explicit Publish changes visibility. Active Creator sessions remain pinned to
the workflow revision they started with.

Safe evidence to collect: `eventId`, `operationId`, opaque `sessionId`, sequence,
workflow/target revision IDs, safe error codes, workspace version, and shell
status. Never collect transcript text, file contents, model reasoning,
credentials, bearer tokens, or command strings.
