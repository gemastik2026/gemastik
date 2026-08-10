# Agent Skill Studio: operations

This runbook covers the Agent Skill Studio — the unified skill editor with
manual, AI, and import modes, lifecycle management (publish/unpublish/archive/
restore/hard-delete), and the read-only MCP reference panel.

## Architecture

- **Live Agent**: Agent config (name, description, instructions, fallback
  message) is stored directly on the `agents` row and saved via
  `save_live_agent_config`. There is no separate `agent_versions` table for
  publish/rollback. Every `save_live_agent_config` call increments the agent's
  `lock_version`. The runtime loads the live workspace snapshot per turn.
- **Skills** are owned by an agent and stored in the `skills` table with a
  `publication_status` of `published` or `unpublished`. Each skill points to a
  `skill_packages` row and an active `skill_package_revisions` row. Skills carry
  an owner (`owner_scope` + `institution_id`); Platform skills have
  `owner_scope = 'platform'` and `institution_id = null`, institution skills
  have `owner_scope = 'institution'` and a concrete institution UUID. Owner is
  immutable after creation and server-derived from the trusted management
  context, never from browser claims.
- **Skill revisions** are created atomically via the `commit_skill_revision`
  RPC, which creates or updates a skill, creates a new revision, links files
  from the manifest, and writes an audit event — all in one transaction.
- **Publication** is toggled via `set_skill_publication`, which changes
  `publication_status` and increments `lock_version`. Published skills appear
  in the runtime's workspace snapshot for the next chat turn.
- **Archive/Restore**: `archive_skill` sets `archived_at` and unpublishes.
  `restore_skill` clears `archived_at`. Archived skills are excluded from
  the runtime snapshot.
- **Hard delete** via `hard_delete_skill` removes the skill row (and its
  packages, revisions, and files via cascading FK) and creates a cleanup job
  in `skill_package_cleanup_jobs` for async Storage object removal.
- **AI skill generator** calls Ollama (`gemma4:26b`) via the AI gateway at
  `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`). The mock server for
  E2E tests listens on port 11435. The AI can propose file-level changes;
  each file can be accepted or rejected individually. An AI outage is
  non-blocking — the manual editor remains fully functional.
- **Import/Export**: Skills can be imported from `.skill` ZIP archives or
  standalone `SKILL.md` files. The ZIP format is wrapper-normalized (path
  traversal is rejected). Companion files are preserved alongside `SKILL.md`.
  Export creates a `.skill` ZIP.
- **MCP Reference Panel**: Read-only panel in the Skill Studio showing
  connected MCP connections, their health status, and discovered tools with
  their input schemas. No tool mapping or mutation testing. Available on
  desktop (inline) and mobile (sheet/drawer).

## Live Agent semantics

- Agent config changes take effect on the **next chat turn** without any
  publish step. There is no version history or rollback for agent config.
- `lock_version` on the agent row provides optimistic locking. If a save
  fails with a lock version mismatch, the client must reload the latest
  agent config and reapply changes.
- To recover from a stale lock: fetch the latest agent, compare changes,
  and re-save with the updated `lock_version`.

## Skill publication/archive matrix

| Current status | Action | Result |
|---|---|---|
| unpublished | Publish | published |
| published | Unpublish | unpublished |
| any | Archive | unpublished + archived_at set |
| archived | Restore | unpublished + archived_at cleared |
| any | Hard delete | Row removed + cleanup job created |

- Published skills are included in the runtime workspace snapshot.
- Unpublished skills are excluded from runtime but visible in the editor.
- Archived skills are hidden from the editor's active list but visible in
  the archive view.

## Import/export formats and limits

- **Single SKILL.md**: Plain markdown with YAML front matter (`name`,
  `description`).
- **ZIP archive (.skill)**: Must contain a `SKILL.md` at the root. Companion
  files are preserved. Paths must not contain `..` traversal segments.
  Maximum file count: 100. Maximum total size: 10 MB. Binary files are
  rejected.
- **Export**: Creates a `.skill` ZIP containing the current revision's file
  set. The output filename matches the skill name.

## AI local-proposal behavior

1. User enters a natural-language prompt.
2. Studio calls the AI gateway with the prompt and existing skill context.
3. AI returns proposed file additions/modifications.
4. Each file change is presented with accept/reject toggle.
5. Accepted files are merged into the editor state.
6. The user can edit further before saving.
7. On AI gateway failure (timeout, model unavailable, network error), the
   studio shows a non-blocking error — the manual editor is unaffected.

## MCP reference vs MCP configuration

- **MCP configuration** is managed at the workspace level (Knowledge & MCP
  page). Connections are created, tested, and discovered there.
- **MCP Reference Panel** in the Skill Studio is **read-only**. It displays
  the current connection health and tool list from the workspace. No tool
  mapping, no mutation testing, no configuration changes.
- Tool invocation for skill evaluation uses the runtime's tool resolver,
  not the reference panel.

## Automatic Knowledge/MCP runtime behavior

- **Knowledge sources** with `is_active = true` and `status = 'ready'` are
  automatically included in the runtime workspace snapshot. No per-agent
  mapping table exists.
- **MCP tools** with `is_active = true` on a connection with `status =
  'healthy'` are automatically available to all agents in the workspace.
- **Unhealthy** MCP connections are excluded from the runtime snapshot.
  Their tools are not available to any agent.
- **Ambiguous mutation** results (timeout, network error) are reported as
  `unknown` and are **not retried**. The runtime preserves the idempotency
  key for manual reconciliation.

## Hard-delete transaction and cleanup-job recovery

1. `hard_delete_skill` acquires a `FOR UPDATE` lock on the skill row.
2. It collects all storage keys from the skill's package files.
3. It creates a `skill_package_cleanup_jobs` row with those keys and reason
   `skill_hard_deleted`.
4. It inserts an audit event (`skill.hard_deleted`) with the skill name,
   prior publication status, revision count, and cleanup job ID.
5. It deletes the skill row (cascading to packages, revisions, files).
6. A background worker (or operator) picks up pending cleanup jobs and
   removes the storage objects.
7. If the Storage deletion fails, the cleanup job remains in
   `completed_at IS NULL` state and can be retried.
8. To retry: `UPDATE skill_package_cleanup_jobs SET attempt_count = 0,
   completed_at = NULL, available_at = now() WHERE id = '<job_id>';`

## Staged expand/cutover/cleanup rollout

Use the staged migration pattern for schema changes:

```bash
# 1. Expand: apply new columns, keep old columns readable
npx supabase db push --linked --dry-run
npx supabase db push --linked

# 2. Cutover: deploy application code that writes only to new columns
#    Old columns are no longer written but kept for rollback

# 3. Cleanup: after validation period, drop old columns
#    Run the remove_agent_resource_mappings migration
```

## Audit metadata object requirement

Every skill lifecycle RPC (`commit_skill_revision`, `set_skill_publication`,
`archive_skill`, `restore_skill`, `hard_delete_skill`) writes an audit event
via `insert_skill_audit` with a metadata JSONB object. The metadata object
must contain at minimum:

- `skill_id` (UUID)
- `revision_id` (UUID, if applicable)
- `publication_status` (`published`/`unpublished`, if applicable)

Hard-delete events additionally include `name`, `prior_publication_status`,
`revision_count`, `cleanup_job_id`, and `object_key_count`.

## Owner-scoped visibility and mutation

- **Workspace portal** shows only the active institution's skills and renders
  no owner filter or selector for institution admins. Platform-owned skills are
  never listed in a workspace collection.
- **Platform portal** can list, edit, publish, archive, restore, and hard-delete
  skills of any owner. Platform cross-owner edits resolve the target skill's
  owner in the database, assert the actor's management target, and write an
  audit event with `crossOwner = true`.
- Owner labels in collections and detail views are derived from the owner
  summary (slug/name/status for institutions), never from a browser-supplied
  owner field.
- The singleton global Agent owns runtime skills; the agent id is
  `GLOBAL_AGENT_ID`. There is no assignment model.

## Private bucket

| property | value |
|---|---|
| Bucket name | `skill-packages` |
| Object path | `{institution_id}/{skill_id}/{revision_id}/{file_checksum}` or `platform/{skill_id}/{revision_id}/{file_checksum}` |
| Key prefix | UUID-based, no guessable sequence |
| Access | service-role / owner-scoped Storage policies; skill-package objects are never part of the Knowledge destructive purge |

## Cleanup

Abandoned hard-delete cleanup jobs accumulate in
`skill_package_cleanup_jobs`. The background cleanup worker processes
pending jobs:

```bash
npm run cleanup:skills
```

The script (at `scripts/cleanup-skill-packages.ts`) claims pending jobs,
removes their storage objects, and marks them complete. It processes at
most 25 jobs per invocation.

## Safe SQL queries

### Pending cleanup jobs

```sql
select id, skill_id, reason, attempt_count, last_error, created_at
from skill_package_cleanup_jobs
where completed_at is null
order by created_at;
```

### Repeated failures

```sql
select id, attempt_count, last_error, updated_at
from skill_package_cleanup_jobs
where completed_at is null
  and attempt_count > 3
order by attempt_count desc;
```

## Recovery steps

### Conflict on save (agent config)

1. The save action returns a lock-version conflict.
2. The UI offers "Muat versi terbaru" which fetches server state.
3. The operator chooses "Gunakan versi server" (discard local) or
   "Terapkan ulang perubahan lokal" (rebase).
4. Rebasing preserves local changes and increments the lock version before
   retrying.

### Conflict on save (skill revision)

1. `commit_skill_revision` validates `lock_version` on the skill row.
2. If mismatched, the RPC raises a `40001` serialization failure.
3. The client must reload the skill, reapply changes, and retry with the
   updated lock version.

### Storage outage during hard delete

1. The RPC creates the cleanup job and deletes the DB rows.
2. The background worker fails to remove Storage objects.
3. The cleanup job stays in `completed_at IS NULL` with `last_error` set.
4. After the outage resolves, reset the job for retry.

## Warnings

- **Never mutate `storage.objects` directly.** Always use the Supabase
  Storage API or the cleanup worker. Direct SQL updates bypass RLS and
  leave orphaned files on disk.
- **Never execute package scripts.** Skill package files may contain text
  that resembles shell commands. Never pipe file content to a shell or
  eval it. Validation rejects binary files, but treat all uploaded text
  as untrusted.
- **Do not edit `skill_package_files` rows.** Package file rows are
  immutable after commit. To replace a file, create a new revision through
  `commit_skill_revision`.
- **Do not backdate `lock_version`.** If a skill's lock version is ever
  decremented, concurrent editors will silently overwrite each other's
  changes.
- **Agent publish/rollback has been removed.** All agent config changes
  are live. There is no version history or publish gate for agent config.
- **Skill modes have been removed.** Skills use publication status only.
- **Knowledge/MCP mapping tables have been removed.** All active knowledge
  sources and healthy MCP tools are automatically available at runtime.

## Development commands

```bash
# Start development
npm run dev --workspace @gemastik/platform-web

# Run unit tests
npm test --workspace @gemastik/platform-web -- tests/unit/skill-lifecycle.test.ts

# Run all tests
npm test --workspace @gemastik/platform-web

# Typecheck
npm run typecheck --workspace @gemastik/platform-web

# Apply migrations (staged)
npx supabase db push --linked --dry-run
npx supabase db push --linked
```

## AI model

| Setting | Value |
|---|---|
| Generation model | `gemma4:26b` |
| Embedding model | `bge-m3` |
| Embedding dimensions | 1024 |
| E2E mock port | 11435 |

New AI-sourced skill revisions record `gemma4:26b`. Revisions created before
the cutover may retain their former model name as historical metadata; that
metadata does not choose or override the runtime model, and no database
migration is required.
