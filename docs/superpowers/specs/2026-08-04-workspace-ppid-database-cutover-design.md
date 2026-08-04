# Workspace PPID Database Cutover Repair Design

**Date:** 2026-08-04  
**Status:** Approved for implementation  
**Scope:** Local platform workspace route `/workspace/ppid`, the linked Supabase schema/migration history, and the minimum regression/acceptance verification needed to restore the route.

## Problem and evidence

After signing in as `chadlebased@gmail.com`, `GET /workspace/ppid` reaches the authenticated workspace route but renders the error boundary `Halaman tidak dapat dimuat`. The server stack points to `getWorkspaceOverview` in `systems/platform/web/lib/workspace/overview.ts`.

The failing query is the global Knowledge query:

```ts
supabase.from("knowledge_sources")
  .select("status")
  .eq("knowledge_space_id", "global")
  .eq("is_active", true)
```

A direct service-role diagnostic against the Supabase project configured in `.env` returns PostgreSQL error `42703`: `column knowledge_sources.knowledge_space_id does not exist`. The other five overview queries succeed. The linked database has not applied `20260804100000_knowledge_cutover_control.sql` or `20260804110000_global_knowledge_space.sql`; the migration listing also contains three remote-only and three local-only migration versions that must be reconciled before a push. The current Knowledge and Web Scraping resource tables contain zero rows, so the planned cutover has no current resource rows to purge, but its schema changes remain irreversible by design.

## Goals

1. Make `/workspace/ppid` render the authenticated workspace overview again.
2. Bring the linked Supabase database to the global Knowledge contract already used by the checked-in application.
3. Preserve the repository's no-fallback rule: do not add an institution-scoped compatibility read or silently downgrade the global model.
4. Verify the route through the real login flow, server query, browser render, console health, and a responsive viewport.
5. Leave a repeatable regression check and operational evidence for the repaired boundary.

## Non-goals

- Do not redesign the workspace UI.
- Do not change account roles, passwords, or application authorization semantics.
- Do not create a second schema or a temporary dual-read path.
- Do not preserve old Knowledge/Web Scraping ownership data or add a rollback compatibility layer; the accepted global cutover is intentionally destructive.
- Do not modify unrelated untracked user files, including the existing global-knowledge plan and generated TypeScript build info.

## Design

### 1. Reconcile the remote migration boundary first

Use the Supabase CLI in `systems/platform/web` to inspect the linked project and the exact remote/local migration delta. Do not blindly run `db push` while migration versions differ. Reconcile only the known history mismatch using the CLI's supported repair workflow or an isolated migration staging directory, preserving every checked-in migration file. A dry run must show the intended sequence before any remote mutation.

If the remote-only versions are not semantically represented by the local versions, stop and compare the remote schema before repairing history. The repair must never mark a migration applied merely to bypass the CLI guard.

### 2. Apply the approved cutover in its required order

The operational sequence is:

1. Apply the control-plane migration `20260804100000_knowledge_cutover_control.sql`.
2. Put Knowledge management into maintenance mode and stop the Knowledge/Scraping workers or confirm that no active leases exist.
3. Run the guarded cutover preflight and purge phases. They must confirm remote LightRAG deletion, owned Storage emptiness, and zero database resource rows before advancing.
4. Apply `20260804110000_global_knowledge_space.sql`.
5. Regenerate/check database types if the final schema changes require it.
6. Run `verify:global-knowledge`, then clear maintenance mode only after all clean-state checks pass.

The cutover must be fail-closed. An ambiguous remote deletion, non-empty Storage prefix, active worker lease, schema error, or failed verification leaves maintenance mode enabled and blocks activation.

### 3. Keep application code on the global contract

No runtime fallback is added to `getWorkspaceOverview`. Once the schema is active, the existing global query remains the single source of truth. If a code-level regression is needed, add a focused test around the overview projection/query boundary that proves the global filter is used and that an overview can be built from the global result shape.

### 4. Verify the user-visible workflow

Use the running local platform at `http://localhost:3000`:

1. Navigate to `/workspace/ppid`.
2. Sign in with the supplied administrator account if redirected to `/login`.
3. Assert the URL remains `/workspace/ppid`, the overview content is non-empty, and the error boundary is absent.
4. Inspect browser console and server logs for relevant errors.
5. Reload to prove the result is not only a client-side transition.
6. Repeat at a mobile-sized viewport to catch layout/runtime regressions.

## Failure handling

- If the migration history cannot be reconciled safely, stop before any destructive SQL and report the exact remote/local delta.
- If the control migration or cutover phase fails, do not run the final global schema migration or clear maintenance mode.
- If the route still fails after schema verification, capture the first failing Supabase query result and server stack, then return to root-cause tracing rather than adding a fallback.
- Do not expose service-role keys, session cookies, or the supplied password in logs, screenshots, commits, or diagnostics.

## Verification and acceptance

The repair is accepted only when all of these are true:

- `knowledge_cutover_state` exists and is active only after clean-state verification.
- `knowledge_spaces` contains the singleton `global` row.
- `knowledge_sources.knowledge_space_id` exists and the overview query returns no schema error.
- `npm run verify:global-knowledge --workspace @gemastik/platform-web` (or the repository-equivalent command) passes.
- The authenticated browser flow renders the workspace overview at desktop and mobile sizes with no relevant console/server error.
- The original symptom is gone after a hard reload.
- No unrelated user changes are staged or overwritten.

