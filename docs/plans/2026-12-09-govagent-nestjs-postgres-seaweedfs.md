# GovAgent: NestJS + PostgreSQL + SeaweedFS migration notes

Status: in progress (keep this file updated after every work block).

## Goal

Move the GovAgent platform backend out of Next.js/Supabase into a NestJS
workspace at `systems/platform/api`, with:

- standalone PostgreSQL (`@nestjs/typeorm`, explicit migrations, `synchronize: false`)
- local identity (Argon2id password hashes, server-side sessions in PostgreSQL)
- private S3-compatible object storage (SeaweedFS locally/CI, AWS S3 in prod)
- worker processes sharing the API's providers
- `/api/*` kept same-origin through the Next.js app, including NDJSON streaming
- PPID / Dukcapil / DPMPTSP MCP contracts unchanged

## Inventory (current app)

- `systems/platform/web` = Next.js UI + 138 legacy Supabase migrations + route
  handlers + workers (`worker/knowledge-worker.ts`, `attachment-worker.ts`,
  `scraping-worker.ts`). The Skill Creator sandbox has been removed.
- Final public schema can be reproduced by running the migrations in order
  against PostgreSQL with a small `auth`/`storage` shim (verified locally:
  137 platform migrations apply; `20260815055307_ppid_objection_attachment_slots.sql`
  belongs to the PPID schema and is excluded).
- Existing domain tables/RPCs are reused as the baseline. NestJS calls the
  existing atomic RPCs for chat turns, attachment jobs, knowledge jobs and
  scrape jobs, so the invariants stay in the database.

## Work checklist

- [x] Map routes/workers/schema, verify final schema can be built from migrations
- [x] Create `systems/platform/api` NestJS workspace (config validation, TypeORM)
- [x] Baseline migration from final schema + local identity/session migration
- [x] `StorageModule` (AWS SDK v3, presign upload/download, private bucket)
- [x] Auth module (Argon2id, sessions, invitations, reset, anonymous citizen)
- [x] Workspace / agents / MCP modules
- [x] Chat + attachments module (NDJSON stream, cancel, idempotent turns)
- [x] Knowledge / scraping / skills modules
- [x] Skill Creator removed entirely (API module, web UI/routes, session/tool
      loop, sandbox); manual Skill Studio remains.
- [x] Worker entrypoints sharing providers
- [x] Next.js same-origin `/api/*` proxy (beforeFiles rewrite to `API_INTERNAL_URL`;
      legacy route files remain for their unit tests and are no longer reached)
- [ ] UI auth/server-action cutover (server components and actions still import
      Supabase helpers even though `/api/*` is served by NestJS)
- [x] Compose standalone + aggregate, health checks, bootstrap, env examples
- [ ] Remove Supabase from build/test/runtime paths for GovAgent (route handlers
      are bypassed by the rewrite, but server components/actions still import
      Supabase libs; remaining work)
- [ ] Integration + browser + streaming/cancel tests (unit + schema integration
      tests added; browser/streaming suites pending)
- [ ] Build, typecheck, MCP contract suite green (API build/typecheck/tests pass;
      full monorepo verify pending)

### Verification log

- 2026-12-09: `npm run migration:run` applies `Baseline1700000000001` and
  `LocalIdentity1700000000002` to a fresh `pgvector/pgvector:pg17` database and
  is a no-op on the second run.
- 2026-12-09: `npm run bootstrap` is idempotent (1 account, 1 institution,
  1 global agent, 2 knowledge spaces after two runs).
- 2026-12-09: `npm run typecheck` and `npm run build` pass.
- 2026-12-09: login + session round-trip verified with curl (Argon2id works).
- 2026-12-09: SeaweedFS verified locally with `weed server -filer` plus a
  separate `weed s3 -config=... -filer=...` gateway (the `-s3` flag on
  `weed server` does not load a local config file and leaves anonymous access
  in allow-all mode). Anonymous bucket GET/list returns 403; a presigned GET
  returns 200; an expired presigned GET returns 403 (`Request has expired`).
- The AWS SDK v3.974 presigner adds `x-amz-checksum-mode=ENABLED` by default,
  which SeaweedFS rejects with `SignatureDoesNotMatch`. `StorageService` sets
  `requestChecksumCalculation`/`responseChecksumValidation` to `WHEN_REQUIRED`.
- 2026-12-09: attachment E2E against the running API + SeaweedFS:
  anonymous citizen session -> conversation -> upload intent -> presigned PUT
  -> finalize -> status `ready`. The staging object is deleted (GET 403) and the
  attachment worker decrypts, extracts text, writes the encrypted artifact and
  reports `state=ready`, `processing_state=ready`.
- 2026-12-09: workspace/admin API checks: institution admin sees only its own
  workspace (`/api/workspaces`, agent, knowledge, scrape-jobs, skills, MCP
  connections/tools) and receives 403 on `/api/platform/*`; the platform admin
  receives the reciprocal 403 on workspace routes.
- 2026-12-09: `save_live_agent_config` calls `private.assert_resource_admin`,
  which compares `auth.uid()` with the passed actor id. The agents service now
  sets `request.jwt.claim.sub`/`role` transaction-locally before the RPC.
- 2026-12-09: empty-volume Compose startup verified with the built API image:
  PostgreSQL + two SeaweedFS processes + API + all three workers start healthy;
  the API applies migrations, runs the idempotent bootstrap, creates the five
  private buckets and reports `{"database":"ok","storage":"ok"}`.
- The API image must copy `systems/platform/api/node_modules` in addition to
  the root `node_modules`; npm workspaces install some API dependencies nested
  under the workspace. Without it the container fails with `Cannot find module
  'typeorm'`.
- Health now returns 503 when PostgreSQL or object storage is unavailable.
- Note: the baseline was originally a `--schema=public` dump and missed
  `private` schema functions used by triggers. The private functions are now
  spliced into `0001-baseline.sql`; the file resets `search_path` at the end so
  the TypeORM migration insert keeps working.

## 2026-12-09: Remove AI Skill Creator (keep manual editor)

Goal: remove the AI Creator UI/API/session/tool-loop/sandbox from both portals
and from the NestJS API, while keeping the manual Skill package editor and all
existing user skills usable. Old Creator URLs must return 404.

Implementation checklist:

- [x] API: delete `src/skill-creator/*`, remove `SkillCreatorModule` from
      `app.module.ts`, remove `SKILL_CREATOR_ENABLED` from config validation.
- [x] Web: delete `/platform/skills/creator/*`, workspace
      `/skills/creator/*`, `/api/skill-creator/*`, `components/skill-creator/*`,
      `lib/skill-creator/*`, `creator-runtime/*`,
      `scripts/compile-creator-shell-seccomp.py`, and
      `scripts/verify-skill-creator.mjs`.
- [x] Server actions: remove Creator-only actions/imports from
      `platform/skills/actions.ts` and
      `workspace/[institutionSlug]/skills/studio-actions.ts`; keep manual
      validate/save-revision/publish/access-control paths.
- [x] Skills UI/data: remove Creator navigation/flag/props from
      `components/agents/skill-collection.tsx`, the skills pages, and the
      `system_role`/Creator snapshot projections in `lib/skills/*`.
- [x] Migration: add TypeORM migration after
      `LocalIdentity1700000000002` that drops trigger
      `profiles_seed_skill_creator_workflow`, then both seed functions, then
      deletes Creator workflow skills by
      `system_role = 'skill_creator_workflow'` with packages/revisions/files/
      cleanup rows. Preserve user skills, revisions, packages, and audit history.
- [x] Runtime: remove Bubblewrap/seccomp/toolkit wiring from
      `web/Dockerfile`, Creator Compose env/security exceptions, and the
      `SKILL_CREATOR_ENABLED` entries in both `.env.example` files.
- [x] Tests/fixtures: delete Creator-specific unit/integration/e2e tests and
      fixtures; update shared tests (project contract, docker runtime, env,
      migration, skills collection/editor) to the manual-only contract.
- [x] Docs: delete the Creator runbook/acceptance page and remove Creator links
      and sandbox instructions from README, platform README, and
      `docs/operations/monorepo-compose.md`.
- [x] Verify: API/web typecheck + build, Skills regression tests, migration
      fresh-database and bootstrapped-database checks, and confirm old
      Creator routes return 404. Keep citizen chat streaming/cancel tests.

Acceptance checks:

- platform/workspace admins can create/edit/validate/save revisions/publish a
  manual Skill and attach it to the agent; existing user skills still load.
- `/skills/creator/*` and `/api/skill-creator/*` return 404.
- API/web build and Compose startup do not require a Creator flag, binary, or
  sandbox configuration.
- updating/creating a platform admin profile no longer recreates the internal
  workflow Skill; user skill and revision counts are unchanged by the migration.

Remaining NestJS cutover (separate from Creator removal, not done in this
block): server components/actions still use Supabase helpers; browser flows,
chat streaming/cancel, two-worker job contention, worker-stop recovery, and
Ollama/Firecrawl success paths still need cutover verification.

## 2026-12-09: Complete cutover (auth -> Skills API -> remaining callers)

Goal: remove every Supabase runtime/build dependency from the GovAgent web
workspace, keeping `/api/*` on NestJS and preserving form/redirect/error/
revalidation behavior.

Work checklist (updated after every block):

- [x] Web auth: login, logout, password reset/confirm, invitation acceptance,
      update-password, and `proxy.ts` session checks call NestJS; server
      actions forward browser cookies and copy `Set-Cookie` back.
- [x] Skills API: add detail/editor-state, validate, create/save revision,
      duplicate, hard delete, package download and individual file download
      for both portals, with backend ownership checks.
- [x] Skills web: move Skills pages, collection, studio, downloads and server
      actions from Supabase helpers to the NestJS endpoints.
- [ ] Remaining platform callers: audit direct/transitive server-component,
      server-action and route-handler imports (knowledge document downloads,
      workspace overview, institutions/admin, MCP, scraping, health) and move
      each feature to NestJS. (Institutions/admin, dashboard, audit, workspace
      overview and knowledge document downloads are done; knowledge management,
      MCP management and web-scraping pages/actions remain.)
- [ ] Remove Supabase helpers, npm packages and required env (web and compose)
      once the last caller is migrated.
- [x] Browser auth verification for platform admin and institution admin
      (login -> protected page -> reload -> logout).
- [ ] Manual Skill editor cycle create -> validate -> save revision -> publish
      -> usable by the agent, for both portals. (API cycle verified; UI studio
      save/publish still needs a browser pass.)
- [ ] Citizen chat streaming: observe first NDJSON event before completion and
      cancel from the browser; confirm cancel reaches the API through Next.
- [ ] Two workers on one job: one result only; stop a worker after claim, let
      the lease expire, and confirm another worker finishes without duplicate
      artifacts.
- [ ] Knowledge success with Ollama and scraping with Firecrawl; build,
      typecheck, regression suite, and compare against the 10 recorded web
      failures.

### Cutover verification log

- 2026-12-09: Web auth moved to NestJS. `lib/auth/actions.ts` now calls
  `/api/auth/login`, `/logout`, `/password-reset`, `/password-reset/confirm`
  and `/invitations/accept`; `apiServerRequest` forwards the browser cookie and
  copies `Set-Cookie` back into the Next cookie store. `proxy.ts` now checks
  `/api/auth/session` instead of Supabase claims. `/login?invitation=...` and
  `/auth/confirm` route invitation/reset links to `/update-password`.
- 2026-12-09: `getVerifiedActor` reads `/api/auth/session`; session payloads
  now include `institutionLogoPath` and the web renders logos through
  `/api/institution-logos?path=...` (private bucket stream, authenticated).
- 2026-12-09: Skills API expanded for both portals: list/detail/editor state,
  validation, create, revision save, duplicate, hard delete, package download,
  individual file download, archive/restore/publication. File storage uses the
  `skill-packages` SeaweedFS bucket and the same `commit_skill_revision` RPC.
  The API enforces platform vs institution ownership on every skill read/write.
- 2026-12-09: Skills web pages/actions/download routes use the API:
  collection/detail/new pages, studio actions, lifecycle actions and package
  downloads no longer call Supabase. The editor upload-preview parser stays
  local (pure validation), and MCP reference data now comes from
  `/api/mcp-reference`.
- 2026-12-09: Platform institutions, dashboard, audit, workspace overview and
  institution logos moved to API-backed reads/writes; `/api/platform/dashboard`,
  `/api/platform/audit`, `/api/platform/institutions[/:id/:actions]` and
  `/api/mcp-reference` were added.
- 2026-12-09: `npm run typecheck` and `npm run build` pass for
  `@gemastik/platform-api`; typecheck passes for `@gemastik/platform-web`.
  API unit/integration suite: 3 files, 9 tests pass (2 skipped).
- 2026-12-09: Compose API image builds again after adding `yaml`, `yauzl`,
  `yazl` and their type packages to the API workspace. Fresh PostgreSQL +
  SeaweedFS + API health returns `{"database":"ok","storage":"ok"}`.
- 2026-12-09: Live HTTP smoke: platform admin login (`/api/auth/login`),
  session (`/api/auth/session`), skill create/detail/package download/publish/
  duplicate/hard delete all succeed. Institution admin invitation was created
  through `/api/platform/institutions/:id/invitations`, accepted through
  `/api/auth/invitations/accept`, then logged in and created a workspace skill.
  Direct cross-portal checks return 403 (platform→workspace and
  workspace→platform), while each portal's own endpoints return 200/201.
- 2026-12-09: Browser (Playwright, local Next dev on :3001 with the API on
  :4000): platform admin login -> `/platform` -> reload keeps session ->
  logout; institution admin login -> `/workspace/ppid` -> reload ->
  `/workspace/ppid/skills` shows the API-created skill -> logout. Workspace
  overview now loads through the API audit endpoint (fixed the audit column
  projection exposed by the browser run).
- 2026-12-09: Final local verification: API `nest build`, web `next build`
  and both workspace typechecks pass. Web unit suite: 189/196 files and
  1715/1725 tests pass; the remaining 10 failures are the same pre-existing/
  environment classes recorded before this cutover (bootstrap CLIs,
  firecrawl-compose snapshot, fullstack script permissions, lightrag cutover
  verifier, one repository snapshot fixture). No auth/Skills/API-cutover test
  remains failing.
- Remaining for the next block: knowledge and web-scraping pages/actions,
  workspace/platform MCP management pages, live GovAgent runtime storage reads,
  worker scripts, and the final Supabase dependency/env removal. Chat
  streaming/cancel, two-worker lease and Ollama/Firecrawl checks still pending.

### Creator removal verification log

- 2026-12-09: `npm run typecheck` passes for `@gemastik/platform-api` and
  `@gemastik/platform-web`. `nest build` and `next build` pass; the Next route
  manifest contains no `/platform/skills/creator/*`,
  `/workspace/[institutionSlug]/skills/creator/*`, or `/api/skill-creator/*`
  entries, so those URLs resolve through the normal 404 path.
- 2026-12-09: API tests pass (3 files, 9 tests). Targeted web regression tests
  pass (7 files, 111 tests: Skills collection/editor, env, Docker runtime,
  project contract, Gov-Agent turn runner, Skill revision service). The full
  web suite still has 10 unrelated pre-existing/environment failures in
  bootstrap/firecrawl/lightrag/pdf-extraction tests; no Creator tests fail.
- 2026-12-09: local Windows `next build` initially failed because the optional
  `lightningcss-win32-x64-msvc` binary was absent from `node_modules`; after
  installing that optional binary for local verification the build passes. The
  Docker/Linux image is unaffected and does not install a Creator runtime.
- 2026-12-09: fresh PostgreSQL (`pgvector/pgvector:pg17`) applies
  `Baseline1700000000001`, `LocalIdentity1700000000002`, and
  `RemoveSkillCreator1700000000003`; afterwards `skills.system_role`, both seed
  functions, and the profile trigger are absent.
- 2026-12-09: bootstrapped-database simulation inserted one Creator workflow
  skill + package/revision and one user skill + package/revision, then applied
  `0003-remove-skill-creator.sql`. Result: Creator row/package/revision deleted,
  user skill/package/revision preserved, and updating a platform-admin profile
  did not recreate the workflow. Audit history was left untouched.
- 2026-12-09: `systems/platform/compose.yml` no longer passes
  `SKILL_CREATOR_ENABLED`, no longer uses `seccomp=unconfined`, and the web
  Dockerfile no longer installs Bubblewrap or copies the seccomp filter,
  creator runtime, or OpenAI Skill Creator toolkit.

## Decisions

- `auth.users` remains the local account table name because the existing schema
  has FKs to it. It is created by our own baseline migration and is *not*
  Supabase: no Supabase SDK, CLI, keys or hosted service are used.
- PostgreSQL RPCs receive the actor through `SET LOCAL request.jwt.claim.sub`
  (compatibility with existing `auth.uid()` helpers).
- Attachments keep AES-256-GCM at rest and only S3 object keys in PostgreSQL.
- Buckets: `attachments-staging`, `attachments`, `knowledge`, `skill-packages`,
  `institution-logos`; all private.
