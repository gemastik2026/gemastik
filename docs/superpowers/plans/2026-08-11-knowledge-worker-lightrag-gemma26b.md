# Knowledge Worker Recovery and LightRAG Gemma 26B Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover expired knowledge-worker leases, make the health page report worker state from current work rather than historical failure counts, and switch every LightRAG adapter generation role to the verified `gemma4:26b` Ollama model.

**Architecture:** Keep job retry and ownership rules in the database. Extend the owner-scoped claim RPC so an expired `processing` row is reclaimed atomically under the existing source lock. Change the platform health read to distinguish pending work, expired leases, and recent failures. Keep LightRAG’s role/profile interface unchanged while replacing the locked generation model and all readiness probes with `gemma4:26b`; retain `bge-m3` for embeddings and the existing reranker.

**Tech Stack:** Supabase/Postgres SQL migrations, Next.js/TypeScript platform health service, Python/FastAPI AI-plane adapter, Ollama model lock, Vitest, pytest, Docker Compose, Playwright CLI.

## Global Constraints

- Work from the approved design specification at `docs/superpowers/specs/2026-08-11-knowledge-worker-lightrag-gemma26b-design.md`.
- Do not delete jobs, purge data, mass-retry rows, change tenant/source ownership rules, or reindex existing knowledge solely because the generation model changes.
- Preserve the current lease duration, retry limit, source lock, operation eligibility, error redaction, and LightRAG role names.
- Treat the observed Ollama digest `5571076f3d70050487b26b341705799e0ab29b808164f90d20d4cf84f699d251` and size `17987581215` bytes as the lock evidence for `gemma4:26b`.
- Use `supabase migration new recover_expired_knowledge_jobs` to create the database migration before filling it in; do not edit an older applied migration.
- Follow test-first order within each code task: add or update the regression contract, run it to establish the expected failure, implement the smallest change, then rerun the focused test.
- Keep the implementation branch isolated from `main`; integrate it only after all verification has passed.

---

## Task 1: Establish the migration regression contract

**Files:**

- Create the new migration with `supabase migration new recover_expired_knowledge_jobs` under `systems/platform/web/supabase/migrations/`.
- Modify `systems/platform/web/tests/unit/knowledge-job-lifecycle-migration.test.ts`.

- [x] Inspect the Supabase CLI migration help and the current owner-scoped claim migration so the new migration uses the repository’s supported command and exact function signature.
- [x] Add a migration contract test that locates the new `recover_expired_knowledge_jobs` migration and requires both the expired-processing candidate predicate and the expired-processing guard. The test must also require that the migration keeps the owner-scoped function signature and the existing source/space eligibility predicates.
- [x] Run the focused migration test and record the expected failure because the new migration does not exist yet.
- [x] Create the migration using `supabase migration new recover_expired_knowledge_jobs`; confirm the generated filename and that only the new file is untracked.
- [x] Fill the migration with `CREATE OR REPLACE FUNCTION public.claim_knowledge_job(worker_id text, lease_seconds integer default 90)` based on `20260808003000_owner_scoped_knowledge_worker.sql`. Change only the candidate and guard logic needed to accept a `pending` row or a `processing` row whose `lease_expires_at` is null or at/before `now()`.
- [x] Preserve `FOR UPDATE OF source SKIP LOCKED`, the second source lock/reselect, owner scope checks, operation eligibility checks, attempt/max-attempt checks, lease-owner assignment, `started_at` coalescing, and redacted error behavior.
- [x] Rerun the focused migration contract test and inspect the generated SQL for a single complete function definition with no accidental changes to other RPCs.

The deployed database also received `retire_ineligible_expired_knowledge_jobs`, which marks expired processing jobs made obsolete by source deactivation as `superseded`.

**Expected command:**

```bash
cd systems/platform/web
supabase migration new recover_expired_knowledge_jobs
npm test -- --run tests/unit/knowledge-job-lifecycle-migration.test.ts
```

## Task 2: Make platform health reflect active knowledge-worker state

**Files:**

- Modify `systems/platform/web/tests/unit/health-service.test.ts`.
- Modify `systems/platform/web/lib/health/service.ts`.
- Modify `systems/platform/web/components/admin/health-cards.tsx`.

- [x] Add a regression fixture with an old completed job and an old failed job but no pending work or expired processing lease; assert `knowledgeWorker.status === "healthy"`.
- [x] Add a regression fixture with a recent failed job and no active backlog; assert `knowledgeWorker.status === "failing"` and retain the failure count.
- [x] Add a regression fixture with a `processing` job whose `lease_expires_at` is in the past; assert `knowledgeWorker.status === "stale"` and retain the processing count.
- [x] Run the focused health-service test and record the expected failures against the current implementation.
- [x] Extend the internal `KnowledgeCheck` value with `expiredProcessingCount` and `latestFailedAt` while keeping the public `PlatformHealth` shape backward-compatible.
- [x] Include `lease_expires_at` in the knowledge-job query and compute counts from all returned rows without treating historical failures as an active failure.
- [x] Classify in this order: stale when pending work has waited at least five minutes or a processing lease is expired; failing when the newest failed job is within the five-minute failure window; healthy otherwise. Keep the existing fallback as failing when the health query itself errors.
- [x] Return the existing `lastJobAt` and `counts` fields so the page remains compatible, while making the detail message identify backlog/lease/failure state without exposing row IDs or raw database errors.
- [x] Rerun the focused health-service tests and then the full health unit test file.

**Expected command:**

```bash
cd systems/platform/web
npm test -- --run tests/unit/health-service.test.ts
```

## Task 3: Cut the AI-plane LightRAG generation profile to Gemma 26B

**Files:**

- Modify `systems/ai-plane/app/config.py`.
- Modify `systems/ai-plane/app/contracts.py`.
- Modify `systems/ai-plane/app/dependencies.py`.
- Modify `systems/ai-plane/app/main.py`.
- Modify `systems/ai-plane/app/visual_description.py`.
- Modify `systems/ai-plane/models.lock.json`.
- Modify `systems/ai-plane/tests/unit/test_config.py`.
- Modify `systems/ai-plane/tests/unit/test_dependencies.py`.
- Modify `systems/ai-plane/tests/unit/test_models.py`.
- Modify `systems/ai-plane/tests/unit/test_visual_description.py`.
- Modify `systems/ai-plane/tests/contract/test_api.py`.
- Modify `systems/ai-plane/tests/security/test_log_redaction.py`.
- Modify `systems/ai-plane/tests/release/test_release_scripts.bats`.
- Modify `contracts/lightrag-adapter-v1.openapi.yaml`.
- Modify `docs/operations/lightrag-ai-plane.md`.
- Modify `docs/operations/agent-management-local.md`.

- [x] Update the unit-test expectations and fake Ollama tag payloads to require `gemma4:26b` for extract, query, keyword, and VLM roles, including the observed digest and size; keep the `bge-m3` and reranker expectations unchanged.
- [x] Run the focused AI-plane tests and record the expected failures against the old profile.
- [x] Replace the four generation role values in `ROLE_PROFILE`, the settings literals/defaults, the dependency readiness probe list, the startup digest collection, and the visual-description default with `gemma4:26b`.
- [x] Replace the two old Gemma generation entries in `models.lock.json` with one locked `gemma4:26b` entry using the observed digest/size, and map all four generation roles to that lock entry. Do not alter the embedding lock or reranker configuration.
- [x] Preserve exact digest enforcement so `/ready` remains `not_ready` if the runtime model does not match the lock.
- [x] Update current operational recovery and verification examples to show the 26B model; leave historical design/specification records unchanged.
- [x] Run the focused AI-plane pytest files and inspect the rendered lock/profile values directly.

**Expected command:**

```bash
cd systems/ai-plane
python -m pytest tests/unit/test_config.py tests/unit/test_dependencies.py tests/unit/test_models.py tests/unit/test_visual_description.py
```

## Task 4: Review the complete diff and prepare the isolated implementation branch

**Files:**

- The files changed by Tasks 1–3.
- `docs/superpowers/plans/2026-08-11-knowledge-worker-lightrag-gemma26b.md` for checklist tracking.

- [x] Run searches for `gemma4:e4b`, `gemma4:e2b`, and `gemma4:26b` across current AI-plane code, tests, release scripts, and operations documentation. Replace only live configuration, executable checks, tests, and current operations guidance; preserve historical records.
- [x] Run TypeScript formatting/type checks available in the platform package and Python compile/lint checks available in the AI-plane package.
- [x] Review `git diff --check`, the migration diff, and the model-lock diff for accidental secrets, broad rewrites, or unrelated changes.
- [x] Commit the implementation changes with a focused message before packaging the AI-plane release; the release script must package the commit containing the lock/config changes.

## Task 5: Apply the database migration and deploy the model profile

**Files/commands:**

- Apply the generated migration to the local Supabase instance using the repository’s supported local migration command.
- Package and deploy the AI-plane release using `scripts/ai-plane-release` if the configured operator connection is available.
- Recreate the local web and knowledge-worker services after the migration and AI-plane deployment.

- [x] Check the local service status and migration history before applying anything; do not use destructive reset commands.
- [x] Apply the new migration with the supported local Supabase command and confirm the migration appears in the local history.
- [x] Run `scripts/ai-plane-release status` and package the committed AI-plane tree. Deploy the package through the existing release workflow when the configured SSH operator is reachable; do not modify unrelated remote services.
- [x] Run the release verification command and require the remote model tags to contain `gemma4:26b` with the locked digest and the adapter readiness endpoint to report healthy dependencies.
- [x] Recreate `platform-web` and `platform-knowledge-worker` with the updated repository state. The worker retired the known expired lease as an obsolete deactivated-source job through the deployed RPC; no job row was manually mutated.
- [x] If the recovered job fails because its source is invalid, preserve that explicit job failure and verify the worker continues polling; the health result must reflect the current state rather than a historical failure count.

**Expected commands:**

```bash
cd systems/platform/web
supabase migration up --local

cd /home/faishal/gemastik
scripts/ai-plane-release status
scripts/ai-plane-release package --output /tmp/gemastik-ai-plane-gemma26b.tar
scripts/ai-plane-release deploy /tmp/gemastik-ai-plane-gemma26b.tar
scripts/ai-plane-release verify
docker compose up -d --build --wait platform-web platform-knowledge-worker
```

## Task 6: Verify the health page, APIs, tests, and repository state

**Files/commands:**

- Verify `http://localhost:3000/api/health` and the authenticated `/platform/health` page.
- Run the platform and AI-plane test suites relevant to the changed code.

- [x] Query the LightRAG `/health` and `/ready` endpoints through the configured release path and confirm readiness is healthy, the generation model is `gemma4:26b`, and the embedding model remains `bge-m3`.
- [x] Query the platform runtime health signals and `/api/health`; confirm the AI status is not degraded and the knowledge worker is not incorrectly marked unhealthy because of old failed rows.
- [x] Query knowledge-job counts and lease timestamps read-only; confirm there is no expired processing lease left unhandled and that any active processing lease is fresh.
- [x] Use the available unauthenticated HTTP check for `/platform/health`; it correctly redirects to `/login`, so authenticated runtime assertions were used as the fallback without weakening auth.
- [x] Run the complete focused platform health/lifecycle tests, all available focused AI-plane unit/contract/security tests, and the available build/type checks.
- [x] Run `git diff --check`, `git status --short`, and inspect the final diff. Confirm only the approved migration, health logic/tests, model profile/tests, operations documentation, and plan/spec commits are present.
- [x] Mark completed checklist items in this plan only after command output supports them, then provide the user a concise handoff with files, verification results, and any deployment limitation.

The first remote image build exhausted the AI host disk while exporting the large CUDA/MinerU layers. I removed only the dedicated failed buildx cache, activated the already-built candidate images, and the release gate subsequently passed.

**Expected command:**

```bash
cd /home/faishal/gemastik
curl -fsS http://localhost:3000/api/health
cd systems/platform/web && npm test -- --run tests/unit/health-service.test.ts tests/unit/knowledge-job-lifecycle-migration.test.ts
cd ../../ai-plane && python -m pytest
git diff --check
git status --short
```

## Rollback boundaries

- If the remote AI-plane release fails before the old services are replaced, leave the old release in place and report the deployment failure; do not edit the runtime manually.
- If the migration has been applied, rollback is a forward SQL migration restoring the previous claim predicate; do not reset the local database or delete the recovered job.
- If the model is present but readiness is unhealthy, keep the exact lock mismatch visible in diagnostics and correct the release/lock pair before claiming recovery.
