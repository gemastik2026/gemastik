# AI Skill Creator: operations

This runbook covers the AI Skill Creator — the conversation-first Skill
authoring workspace where an admin works with an AI that can research
(Knowledge, read-only MCP), edit a working package, define and run behavioral
test cases, evaluate candidate vs baseline, and run a closed sandbox check.
The workflow behavior is configured entirely through the `SKILL.md` of a
platform system Skill; the web UI never hard-codes its steps.

## Architecture summary

- The Creator workflow is a **platform system Skill** with
  `system_role = 'skill_creator_workflow'` (`public.skills`). Its body is a
  versioned package rooted at `SKILL.md`. It is excluded from the citizen
  Gov-Agent runtime via `.is("system_role", null)` but stays visible in the
  platform Skill collection as a **System workflow** badge.
- A Creator session is **ephemeral and page-bound**: the browser keeps the
  transcript, working snapshot, test cases, and evaluation results in memory
  only. There is no session table, no transcript persistence, no background
  worker, no iteration cap, and no workflow timeout added by the platform.
- The `/api/skill-creator/run` route streams NDJSON envelopes; the browser
  applies file changes only from a completed, checksum-verified snapshot
  (`operation_completed`).
- AI can never save, publish, unpublish, archive, restore, duplicate, or
  delete a Skill, and cannot call mutating MCP tools, request credentials,
  or give the sandbox network/host/database access.

## Prerequisites

1. **Migrations applied**
   - `20260801090000_skill_creator_system_workflow.sql` — adds nullable
     `system_role`, constraints, the partial unique index, and the deferred
     workflow seed.
   - `20260801110000_remove_persistent_skill_evaluations.sql` — drops the old
     persistent `skill_evaluation_sessions` table.
2. **At least one enabled platform admin** — the seed runs at migration time
   and again whenever a `platform_admin` profile is created or re-enabled. A
   fresh database with no enabled platform admin has no workflow yet.
3. **Sandbox image** — `gemastik/creator-sandbox:${AI_PLANE_RELEASE_SHA}` is
   built (`systems/ai-plane`, `creator-sandbox.Dockerfile`) and running.
4. **Tunnel port** — the platform web host can reach the sandbox through the
   private tunnel. `CREATOR_SANDBOX_URL` has no default and is required when
   the feature flag is enabled; expected value `http://127.0.0.1:9631` (or
   `http://ai-plane-tunnel:9631` via the private tunnel). It maps to the
   sandbox service listening on `127.0.0.1:9631`.
5. **Model availability** — the Creator uses the AI gateway
   (`OLLAMA_BASE_URL` / `OLLAMA_MODEL`). The same model also judges rubric
   evaluation results.

## Bootstrap verification

Run against the platform Supabase database (psql):

```sql
-- exactly one published, platform-owned, non-archived system workflow
select id, name, system_role, owner_scope, publication_status, archived_at,
       package_revision_id as active_revision
from public.skills
where system_role = 'skill_creator_workflow';

-- active revision is valid and its SKILL.md is checksummed and present
select r.id as revision_id, r.validation_status, r.root_checksum, r.entrypoint,
       f.path, f.byte_size, f.checksum as file_checksum
from public.skills s
join public.skill_packages p on p.id = s.package_id
join public.skill_package_revisions r on r.id = p.active_revision_id
join public.skill_package_files f on f.revision_id = r.id and f.path = 'SKILL.md'
where s.system_role = 'skill_creator_workflow';

-- partial unique index exists
select indexname, indexdef from pg_indexes
where tablename = 'skills' and indexname = 'skills_system_role_key';

-- citizen runtime excludes system skills: zero published Skills with a role
select count(*) from public.skills
where publication_status = 'published' and system_role is not null;

-- persistent evaluation table is gone
select to_regclass('public.skill_evaluation_sessions');
```

Expected:

- one row, `publication_status = 'published'`, `archived_at` null;
- one active revision, `validation_status = 'valid'`, entrypoint `SKILL.md`,
  non-empty checksums;
- one index row with a `where system_role is not null` predicate;
- `count(*) = 0`;
- `to_regclass(...)` returns NULL.

`loadLiveGovAgent` therefore loads zero Skills with a non-null `system_role`.

## Editing and publishing the workflow

The workflow is a normal platform Skill package (System workflow badge). To
change the workflow:

1. Edit the active revision's `SKILL.md` in the platform Skill Studio and
   **Save** — this creates a new immutable revision and updates the package's
   `package_revision_id`.
2. **Publish** the revision to make it the active revision for new sessions.

Active sessions remain pinned: each run request carries the
`workflowRevisionId` it started with, and the route loads that pinned revision
(`loadPinnedCreatorWorkflow`). A session that started on the previous revision
keeps using it until it ends; only sessions started after the publish use the
new revision. Never delete or archive the workflow Skill, and keep exactly one
row with `system_role = 'skill_creator_workflow'` (the partial unique index
enforces this).

## Enabling the feature flag

`SKILL_CREATOR_ENABLED` gates the whole Creator surface. Sequence:

1. **Sandbox health** — confirm `/health` on the sandbox returns 200 (see
   Health commands) and `CREATOR_SANDBOX_URL`/`CREATOR_SANDBOX_TOKEN` are set
   in the deployment env.
2. **Route smoke** — with the flag still `false`, the route must answer 404.
   Flip the flag in one deployment, then POST a minimal valid
   `creatorRequestSchema` body and confirm an NDJSON stream begins with
   `session_started` and ends with a terminal envelope.
3. **Platform create smoke** — open the **Skill Creator** page, confirm the
   workflow is loaded, create a draft with **Kolaboratif** and with
   **Otopilot**.
4. **Workspace create smoke** — repeat in an institution workspace.
5. **Keep the flag enabled** — redeploy with `SKILL_CREATOR_ENABLED=true`.

Keep the manual editor, import, validation, and save fully functional while
the flag is enabled; an AI failure must never break them.

## Health commands

- **Ollama model** (web host):
  `curl -fsS http://127.0.0.1:11434/api/tags` and confirm
  `OLLAMA_MODEL` is listed.
- **Sandbox** (AI server host):
  `curl -fsS http://127.0.0.1:9631/health`.
- **Tunnel port** (from the platform web host):
  `curl -fsS -o /dev/null -w "%{http_code}\n" http://ai-plane-tunnel:9631/health`
  — expect 200.
- **Supabase workflow row** — the bootstrap SQL above; expect one published,
  valid, checksummed revision.

## Safe failure expectations

Every subsystem failure surfaces as a safe, structured event (activity card
with **Coba lagi**, **Lanjutkan manual**, and where relevant **Mulai ulang
dari draft tersimpan**); no operation is applied on a failed boundary.

- **Provider failure** — `CREATOR_PROVIDER_FAILURE`, subsystem `provider`,
  retryable. A later retry resends the in-memory transcript and snapshot.
- **Workflow unavailable** — `CREATOR_WORKFLOW_MISSING` /
  `CREATOR_WORKFLOW_UNPUBLISHED` / `CREATOR_WORKFLOW_ARCHIVED` /
  `CREATOR_WORKFLOW_INVALID` (route 409). The Creator surface disables;
  manual editor, import, validation, and save stay usable.
- **Knowledge empty / failure** — search returns
  `availability: "empty"` or `"no_platform_knowledge_model"`; on an error,
  `CREATOR_KNOWLEDGE_FAILED` (subsystem `knowledge`). The workflow adapts and
  can proceed without grounded sources.
- **MCP denial / failure** — `CREATOR_MCP_MUTATION_DENIED`,
  `CREATOR_MCP_READ_ONLY_REQUIRED`, `CREATOR_MCP_SCOPE_MISMATCH`,
  `CREATOR_MCP_AUTHORIZATION_REQUIRED`, `CREATOR_MCP_CALL_FAILED`
  (subsystem `mcp`). Denials are evidence; the workflow adapts or asks admin.
- **Evaluator failure** — `CREATOR_EVALUATOR_FAILED` (subsystem `evaluator`),
  `CREATOR_EVALUATOR_RUBRIC_INVALID`, `CREATOR_EVALUATOR_BASELINE_REVISION_MISSING`.
  Evaluation failure is input to another iteration, not a technical error.
- **Sandbox unavailable** — `CREATOR_SANDBOX_UNAVAILABLE` (subsystem
  `sandbox`). The Creator reports the script was not tested and the workflow
  decides the next step; nothing is ever executed by the web process.

## Security verification

- **Runtime exclusion** — `lib/gov-agent/live-agent.ts` filters
  `.is("system_role", null)`; the platform collection
  (`lib/skills/queries.ts`) still selects `system_role` so the workflow stays
  visible to admins.
- **Credential redaction** — event payloads pass through
  `sanitizeCreatorValue`, which strips `authorization|cookie|password|token|
  secret|credential|endpoint|api[_-]?key|reasoning|thinking|header` keys and
  redacts bearer tokens and assigned secrets.
- **Read-only MCP predicate** — the adapter only calls tools explicitly
  classified read-only (`capability_metadata.readOnlyHint` or
  `readOnly` annotations) and refuses names matching `mutation|mutate`.
- **Sandbox containment** — the `creator-sandbox` Compose service has no host
  volumes, no external network (only the internal
  `creator-sandbox-control` network, loopback port `127.0.0.1:9631`), no
  database/Storage/Knowledge/MCP/Ollama environment, `cap_drop: ["ALL"]`,
  `no-new-privileges`, a Docker seccomp profile plus an inner bubblewrap BPF
  filter, `read_only` root, tmpfs, and `pids_limit`/`mem_limit` bounds.
- **No Creator persistence** — no migration creates a Creator session,
  transcript, iteration, or evaluation table; the legacy
  `skill_evaluation_sessions` table is dropped.

## Rollback

- **Disable the feature** — set `SKILL_CREATOR_ENABLED=false` and redeploy.
  The route returns 404 and the manual editor (save, import, validation,
  publish) is the fallback.
- **Keep the migration** — do **not** undo `20260801090000` or
  `20260801110000`: `system_role` is nullable and inert when unused, and the
  runtime exclusion keeps system Skills out of citizen behavior. The columns
  and constraints are safe to keep.
- **If the application image must roll back to the old AI panel**, roll back
  the application image/commit — do not revert the migrations. The old panel
  did not depend on the dropped evaluation table.

## Data behavior

- **Reload discards ephemeral state** — refreshing the page clears the
  transcript, events, working snapshot changes, test cases, and evaluations
  that were not saved. Only the last persisted `SKILL.md`/package remains.
- **Only explicit Save creates a revision** — an immutable revision is created
  only when the admin clicks **Simpan**. AI actions never create revisions.
- **Only explicit Publish changes visibility** — a new/unpublished Skill does
  not reach the citizen runtime until the admin clicks **Publikasikan**. On an
  already-published Skill, Save makes the new revision active for the next
  Gov-Agent turn (existing lifecycle semantics).

## Incident evidence (safe to collect)

Collect only non-sensitive identifiers:

- Creator **correlation/event IDs** — `eventId`, `operationId`,
  `sessionId`, sequence numbers;
- **safe error codes** — the `code` field of terminal `error` envelopes and
  route JSON errors;
- **workflow revision** (`workflowRevisionId`) and **target revision**
  (`baselineRevisionId`);
- **sandbox `requestId`** and its `status`/`exit_code`/`error_code`.

Never collect transcript text, working file contents, evaluation responses,
credentials, bearer tokens, or model reasoning. Route logs already emit a
sanitized trace (`sanitizeTrace`) with operation ID and code only.
