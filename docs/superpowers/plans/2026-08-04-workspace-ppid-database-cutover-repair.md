# Workspace PPID Database Cutover Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the authenticated `/workspace/ppid` overview by bringing the linked Supabase database to the global Knowledge schema already required by the application, then prove the fix through an automated browser smoke test.

**Architecture:** Keep the checked-in global-only application contract unchanged. Add a focused Playwright regression test that fails against the current pre-cutover database, reconcile the linked migration history only after comparing the remote schema, apply the control migration, run the guarded cutover through its resumable `schema-applied` checkpoint, apply the final global schema migration, resume verification/synthetic smoke, and finally rerun the browser test. No institution-scoped fallback is added.

**Tech Stack:** Next.js 16 App Router, React 19, Supabase Postgres/RLS/RPC/Storage, Supabase CLI 2.109.1, TypeScript, Playwright, Docker Compose, and the existing global Knowledge cutover runner.

## Global Constraints

- All Knowledge becomes one global collection.
- The cutover is intentionally destructive and has no compatibility period.
- The implementation must not contain dual reads, tenant fallbacks, feature flags, legacy path support, or data backfill.
- There is exactly one Knowledge Space, identified by the stable key `global`.
- Every production table whose rows own or reference a Knowledge or Web Scraping resource replaces tenant ownership with a required `knowledge_space_id` referencing `knowledge_spaces(id)`.
- No production Knowledge or Web Scraping table is exempt.
- The domain tables do not retain `institution_id` as an ownership or compatibility column.
- New objects use global prefixes: `knowledge-files/global/{sourceId}/...` and `web-scrape-files/global/{jobId}/...`.
- Browser input may identify a source, revision, job, or UI operation, but it cannot choose a Knowledge Space or supply authorization claims.
- Every published global source is indexed into the singleton Agent's serving workspace and is eligible for all Agent retrieval.
- The release is a maintenance-window cutover and is deliberately irreversible.
- If a step fails, services remain stopped until the failed step succeeds and clean-state verification passes.

---

### Task 1: Add a real PPID workspace regression test

**Files:**
- Create: `systems/platform/web/tests/e2e/workspace-ppid.spec.ts`

**Interfaces:**
- Consumes: the existing `login(page, email, password)` helper in `tests/e2e/helpers/platform-fixture.ts` and the two Playwright projects in `playwright.config.ts`.
- Produces: a desktop/mobile smoke test that proves the route renders after an authenticated hard navigation and records relevant browser errors.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, test } from "@playwright/test";
import { login } from "./helpers/platform-fixture";

const email = process.env.WORKSPACE_E2E_EMAIL;
const password = process.env.WORKSPACE_E2E_PASSWORD;

test.describe("PPID workspace overview", () => {
  test("authenticated hard navigation renders the workspace overview without runtime errors", async ({ page }) => {
    test.skip(!email || !password, "Set WORKSPACE_E2E_EMAIL and WORKSPACE_E2E_PASSWORD for the real-account smoke test.");
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));

    await login(page, email!, password!);
    await page.goto("/workspace/ppid", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/workspace\/ppid$/);
    await expect(page.getByRole("heading", { name: "Ringkasan workspace" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Aktivitas terbaru" })).toBeVisible();
    await expect(page.getByText("Halaman tidak dapat dimuat")).toHaveCount(0);

    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Ringkasan workspace" })).toBeVisible();
    expect(errors.filter((message) => !message.includes("cannot have a negative time stamp"))).toEqual([]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails for the known database reason**

Run:

```bash
cd systems/platform/web
WORKSPACE_E2E_EMAIL=chadlebased@gmail.com WORKSPACE_E2E_PASSWORD=faishal123 \
  npm run test:e2e -- workspace-ppid.spec.ts --project=desktop-chromium
```

Expected: FAIL at the overview heading because the server renders `Halaman tidak dapat dimuat`; the platform log contains PostgreSQL `42703` for `knowledge_sources.knowledge_space_id`. Do not change application code to make this red test pass.

- [ ] **Step 3: Commit the red regression test**

```bash
git add systems/platform/web/tests/e2e/workspace-ppid.spec.ts
git commit -m "test: cover PPID workspace overview render"
```

### Task 2: Establish a migration-history and schema checkpoint without mutation

**Files:**
- No repository files modified.
- Temporary forensic output: a directory created below `/tmp`, removed after review.

**Interfaces:**
- Consumes: `systems/platform/web/supabase/config.toml`, the linked Supabase project, and the checked-in migration directory.
- Produces: a recorded remote/local migration delta and a schema dump proving whether remote-only migrations are semantically represented by the local `20260803182425`, `20260803183047`, and `20260803183349` migrations.

- [ ] **Step 1: Capture the current migration list and database counts**

```bash
supabase migration list --workdir systems/platform/web --linked
node --input-type=module -e '
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
for (const table of ["knowledge_sources", "knowledge_source_revisions", "knowledge_chunks", "knowledge_jobs", "knowledge_upload_batches", "knowledge_parse_drafts", "knowledge_indexed_documents", "knowledge_publication_jobs", "lightrag_document_mappings", "web_scrape_jobs", "web_scrape_runs", "web_scrape_items", "web_scrape_item_revisions", "web_scrape_result_artifacts", "web_scrape_map_selections", "web_scrape_idempotency_keys"]) {
  const result = await db.from(table).select("id", { count: "exact", head: true });
  console.log(JSON.stringify({ table, count: result.count, error: result.error?.message ?? null }));
}
'
```

Expected baseline: the remote list shows remote-only versions `20260803182648`, `20260803183221`, `20260803183513`, local-only versions `20260803182425`, `20260803183047`, `20260803183349`, and the two global cutover migrations pending. All listed resource counts are zero.

- [ ] **Step 2: Dump the remote public schema outside the repository**

```bash
inspect_dir=/tmp/gemastik-ppid-schema-inspect
mkdir "$inspect_dir"
cp -a systems/platform/web/supabase/. "$inspect_dir/"
supabase db dump --workdir "$inspect_dir" --linked --schema public --file "$inspect_dir/remote-public.sql"
rg -n "assert_resource_admin|commit_skill_revision|knowledge_cutover_state|knowledge_spaces|knowledge_space_id" "$inspect_dir/remote-public.sql"
```

Review the three remote-only migration effects against the three local SQL files. Proceed only when the dump proves they are the timestamp-renamed service-role/grant/skill-RPC changes already represented locally. If any remote-only effect is not equivalent, stop before mutation and report the schema delta instead of repairing history by guesswork.

- [ ] **Step 3: Remove only the temporary forensic directory**

```bash
rm -rf /tmp/gemastik-ppid-schema-inspect
```

### Task 3: Reconcile the known migration-history drift and apply the control migration

**Files:**
- No repository files modified; use a temporary migration workdir for the control-only push.

**Interfaces:**
- Consumes: the validated remote/local delta from Task 2 and the Supabase CLI linked project.
- Produces: remote migration history aligned with the checked-in local migration set through `20260804100000_knowledge_cutover_control.sql`, with the linked control row available to the cutover runner.

- [ ] **Step 1: Repair only the validated remote-only history entries**

```bash
supabase migration repair --workdir systems/platform/web --linked --status reverted \
  20260803182648 20260803183221 20260803183513
```

This changes migration bookkeeping only; it must not delete application rows. Immediately re-run `supabase migration list --workdir systems/platform/web --linked` and confirm the three local SQL files are now the pending equivalents.

- [ ] **Step 2: Preview the control-only push**

```bash
control_dir=/tmp/gemastik-ppid-control
mkdir "$control_dir"
cp -a systems/platform/web/supabase/. "$control_dir/"
rm "$control_dir/migrations/20260804110000_global_knowledge_space.sql"
supabase db push --workdir "$control_dir" --linked --dry-run
```

Expected: only the validated local-only skill migrations and `20260804100000_knowledge_cutover_control.sql` are pending. The final global schema migration must not appear in this preview.

- [ ] **Step 3: Apply the control migration**

```bash
supabase db push --workdir "$control_dir" --linked --yes
```

Verify immediately through the service-role Data API:

```bash
node --input-type=module -e 'import "dotenv/config"; import { createClient } from "@supabase/supabase-js"; const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SECRET_KEY,{auth:{persistSession:false}}); const r=await db.from("knowledge_cutover_state").select("id,mode,checkpoint").eq("id","global").single(); console.log(JSON.stringify({data:r.data,error:r.error},null,2)); if(r.error||r.data?.mode!=="active") process.exit(1);'
```

Expected: the singleton control row exists as `{ id: "global", mode: "active", checkpoint: "initial" }`.

- [ ] **Step 4: Remove the temporary control workdir**

```bash
rm -rf /tmp/gemastik-ppid-control
```

### Task 4: Run the guarded purge and leave the database in a safe maintenance checkpoint

**Files:**
- No repository files modified.

**Interfaces:**
- Consumes: `knowledge_cutover_state`, the existing `systems/platform/web/scripts/global-knowledge-cutover.ts`, LightRAG, Supabase Storage, and the running Compose services.
- Produces: a maintenance-mode database with `failed:schema-applied` checkpoint after successful maintenance, preflight, remote purge, Storage purge, and database purge phases.

- [ ] **Step 1: Stop all Knowledge/Scraping workers**

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env stop \
  platform-knowledge-worker platform-scraping-worker platform-attachment-worker
```

Confirm `docker compose ... ps` shows those workers stopped and query the old lease columns before continuing. Do not stop `platform-web`; it is needed to observe the maintenance behavior and later run the browser smoke test.

- [ ] **Step 2: Run the resumable cutover until the expected schema checkpoint**

```bash
npm run knowledge:cutover --workspace @gemastik/platform-web
```

Expected result: the command exits non-zero with `CUTOVER_PHASE_FAILED:schema-applied` because the final global schema is intentionally not installed yet. This is the planned checkpoint, not an unexplained failure. Verify the state is `mode = maintenance` and `checkpoint = failed:schema-applied`; verify all listed old resource tables and owned Storage prefixes are empty.

- [ ] **Step 3: Stop if any earlier phase failed**

If the output identifies `maintenance`, `preflight`, `remote-purge`, `storage-purge`, or `database-purge`, do not apply the final schema migration. Preserve maintenance mode, inspect the phase-specific error, and rerun only after the failed phase is understood and safe to resume.

### Task 5: Apply the final global schema and resume the cutover

**Files:**
- Modify only if generated types differ: `systems/platform/web/lib/supabase/database.types.ts`.
- No hand-edited migration SQL; use the checked-in `20260804110000_global_knowledge_space.sql`.

**Interfaces:**
- Consumes: the maintenance checkpoint and empty resource state from Task 4.
- Produces: the singleton global schema, global-only RPC/policy/index contract, clean verification, and an active `synthetic-smoke` cutover state.

- [ ] **Step 1: Preview the final migration push**

```bash
supabase db push --workdir systems/platform/web --linked --dry-run
```

Expected: only `20260804110000_global_knowledge_space.sql` remains pending; the three reconciled skill migrations and control migration are already marked applied.

- [ ] **Step 2: Apply the final global schema migration**

```bash
supabase db push --workdir systems/platform/web --linked --yes
```

The migration must complete while the cutover control row remains in maintenance mode. Do not start workers or clear the state manually.

- [ ] **Step 3: Regenerate types to a temporary file and compare**

```bash
supabase gen types --workdir systems/platform/web --linked --schema public > /tmp/gemastik-ppid-database.types.ts
diff -u systems/platform/web/lib/supabase/database.types.ts /tmp/gemastik-ppid-database.types.ts
```

If the generated output differs, replace only the tracked generated file with the verified output using `apply_patch`, run typecheck, and review the diff for unrelated schema changes. If it matches, remove the temporary file without changing the repository.

- [ ] **Step 4: Resume the cutover from `failed:schema-applied`**

```bash
npm run knowledge:cutover --workspace @gemastik/platform-web
npm run verify:global-knowledge --workspace @gemastik/platform-web
```

Expected: the runner resumes at `schema-applied`, completes `clean-verify`, runs the explicitly confirmed synthetic smoke only when its existing environment flags are present, and ends with `mode = active`, `checkpoint = synthetic-smoke`. If synthetic smoke is not configured, stop at the runner's explicit `SYNTHETIC_SMOKE_CONFIRMATION_REQUIRED` failure and do not claim full cutover acceptance.

- [ ] **Step 5: Remove temporary generated output**

```bash
rm -f /tmp/gemastik-ppid-database.types.ts
```

### Task 6: Restore workers and verify the browser regression green

**Files:**
- Modify only if Task 5 produced a verified generated-type diff: `systems/platform/web/lib/supabase/database.types.ts`.
- Test: `systems/platform/web/tests/e2e/workspace-ppid.spec.ts` from Task 1.

**Interfaces:**
- Consumes: active global cutover state, final database schema, and the existing local platform server.
- Produces: a green authenticated desktop/mobile route verification with no relevant browser or server errors.

- [ ] **Step 1: Start the local worker services again**

```bash
docker compose -f compose.yml -f compose.dev.yml --env-file .env up -d \
  platform-scraping-worker platform-attachment-worker
```

Start `platform-knowledge-worker` only when the configured worker profile is part of the current local stack. Confirm all started services are healthy and no worker logs report missing global tables/functions.

- [ ] **Step 2: Run the regression test on desktop**

```bash
cd systems/platform/web
WORKSPACE_E2E_EMAIL=chadlebased@gmail.com WORKSPACE_E2E_PASSWORD=faishal123 \
  npm run test:e2e -- workspace-ppid.spec.ts --project=desktop-chromium
```

Expected: PASS; URL `/workspace/ppid`, heading `Ringkasan workspace`, `Aktivitas terbaru`, no error boundary, and no relevant console/page errors after reload.

- [ ] **Step 3: Run the regression test on mobile**

```bash
WORKSPACE_E2E_EMAIL=chadlebased@gmail.com WORKSPACE_E2E_PASSWORD=faishal123 \
  npm run test:e2e -- workspace-ppid.spec.ts --project=mobile-chromium
```

Expected: PASS with the same route/content assertions at 390x844 and no horizontal overflow or runtime error.

- [ ] **Step 4: Run targeted code checks**

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run test --workspace @gemastik/platform-web -- tests/unit/workspace-summary.test.ts
```

Expected: all commands exit 0. The unit test confirms the overview projection remains unchanged while the database contract is repaired.

- [ ] **Step 5: Commit the regression test and any verified generated types**

```bash
git add systems/platform/web/tests/e2e/workspace-ppid.spec.ts systems/platform/web/lib/supabase/database.types.ts
git commit -m "fix: restore PPID workspace after global schema cutover"
```

### Task 7: Final evidence and repository hygiene

**Files:**
- Evidence outside the repository: `/tmp/ppid-workspace-desktop.png`, `/tmp/ppid-workspace-mobile.png`.
- No report or temporary credentials committed to the repository.

**Interfaces:**
- Consumes: Playwright results, screenshots, server logs, migration list, and cutover verifier output.
- Produces: an evidence-backed handoff that distinguishes fixed behavior from remaining intentional limitations.

- [ ] **Step 1: Capture final screenshots outside the repository**

Use Playwright after the green test to capture the desktop and mobile first viewport. Do not store screenshots, trace files, session state, cookies, or passwords in Git.

- [ ] **Step 2: Re-run the original direct schema/query check**

```bash
node --input-type=module -e 'import "dotenv/config"; import { createClient } from "@supabase/supabase-js"; const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SECRET_KEY,{auth:{persistSession:false}}); const r=await db.from("knowledge_sources").select("status").eq("knowledge_space_id","global").eq("is_active",true); console.log(JSON.stringify({rows:r.data?.length??null,error:r.error},null,2)); if(r.error) process.exit(1);'
```

Expected: no `42703` error.

- [ ] **Step 3: Inspect final Git state**

```bash
git status --short
git diff --check HEAD~1..HEAD
```

Confirm the pre-existing untracked `docs/superpowers/plans/2026-08-04-global-knowledge-space.md` and `systems/platform/web/tsconfig.build.tsbuildinfo` were not staged or modified by this repair.

- [ ] **Step 4: Report the QA result**

Include the exact route, desktop/mobile viewport, Browser-plugin-unavailable fallback to Playwright, migration/cutover verification, page identity, non-blank content, framework-overlay check, console health, screenshot evidence, interaction/reload proof, targeted test results, and any intentional limitation such as synthetic smoke being skipped when its explicit confirmation flag is absent.

## Final release gate

Before claiming completion, verify in order:

- [ ] The control and final global migrations are present in remote migration history.
- [ ] `knowledge_cutover_state` is active at `synthetic-smoke` or the explicit synthetic-smoke blocker is reported without claiming full cutover acceptance.
- [ ] `knowledge_spaces` contains only `global` and affected resource tables expose required `knowledge_space_id` columns.
- [ ] The original authenticated `/workspace/ppid` failure is gone after hard reload.
- [ ] Desktop and mobile Playwright tests pass.
- [ ] Lint, typecheck, and focused overview unit tests pass.
- [ ] No unrelated user changes were staged, overwritten, or deleted.
