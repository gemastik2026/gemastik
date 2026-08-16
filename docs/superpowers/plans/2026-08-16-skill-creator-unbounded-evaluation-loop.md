# Skill Creator Unbounded Evaluation Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Skill Creator run isolated behavioral tests until the current Skill passes, hide terminal tool JSON from admins, and prove the flow through a real PPID institution-admin browser journey using `$playwright-cli`.

**Architecture:** Keep the existing Creator Agents SDK and ephemeral candidate/baseline evaluator. Add a process-local quality ledger to each workspace session so server-side readiness gates cannot trust browser-provided evidence; invalidate evidence whenever files or test definitions change. Treat operation boundaries as resumable checkpoints, and render a structured, nontechnical ready projection instead of final tool output.

**Tech Stack:** Next.js 16, React 19, TypeScript, Zod, OpenAI Agents SDK, Vitest, Playwright Test, `$playwright-cli`, Supabase development fixture, and the configured private AI plane.

## Global Constraints

- No Save, Publish, Archive, Delete, or other lifecycle capability is exposed to the Creator agent.
- No artificial maximum iteration count; only per-operation turn/deadline limits remain.
- Test evidence is valid only for the current workspace root checksum and test-set fingerprint.
- Browser E2E must use an institution administrator for a PPID-named institution and must not intercept the Creator run or substitute a model fixture.
- A missing live PPID/AI-plane acceptance run means the work is not complete.
- Use TDD: each production behavior has a failing test before implementation.

---

### Task 1: Add run-boundary and quality-ledger contracts

**Files:**
- Modify: `systems/platform/web/lib/skill-creator/contracts.ts`
- Modify: `systems/platform/web/lib/skill-creator/workspace-contracts.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-contracts.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-workspace-manager.test.ts`

**Interfaces:**
- Add `creatorRunReasonSchema` with `handshake`, `admin_instruction`, and `automatic_continuation`.
- Add `runReason` to `CreatorRunRequest` and preserve protocol strictness.
- Add process-local quality types for active test cases, validation evidence, evaluation evidence, current root checksum, and test fingerprint.
- Extend `CreatorWorkspaceManager` with optional server-only quality methods: `getQualityLedger`, `replaceQualityTestCases`, `recordQualityValidation`, `recordQualityEvaluation`, and `invalidateQualityEvidence`.

- [ ] Write contract tests that accept all three run reasons, reject unknown reasons, and reject missing `runReason`.
- [ ] Write manager tests proving a ledger starts empty, stores test/validation/evaluation state, invalidates on a new root checksum, and disappears after session stop.
- [ ] Run `npx vitest run --config vitest.config.ts tests/unit/skill-creator-contracts.test.ts tests/unit/skill-creator-workspace-manager.test.ts` and confirm the new assertions fail before implementation.
- [ ] Implement the schemas, types, and optional manager methods with no database migration.
- [ ] Re-run the focused tests and confirm they pass.
- [ ] Commit `feat: add creator quality ledger contracts`.

### Task 2: Implement server-owned ledger lifecycle

**Files:**
- Modify: `systems/platform/web/lib/skill-creator/workspace-manager.ts`
- Modify: `systems/platform/web/lib/skill-creator/workspace-contracts.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-workspace-manager.test.ts`

**Interfaces:**
- Quality methods authenticate through the same actor, scope, and session checks as workspace methods.
- `invalidateQualityEvidence` keeps active test cases but clears validation/evaluation evidence.
- `replaceQualityTestCases` replaces the set and clears all evaluation evidence.
- `recordQualityValidation` and `recordQualityEvaluation` only write evidence tied to the current root checksum and test fingerprint.

- [ ] Add failing authorization and invalidation tests for wrong actor, wrong scope, stale session, file promotion, and manual patch.
- [ ] Run the focused manager test and verify the failures are about missing ledger behavior.
- [ ] Add the in-memory ledger to `SessionEntry`, initialize it on create, expose authenticated methods, clear it during stop/retry cleanup, and call invalidation after promoted shell/manual changes.
- [ ] Re-run manager tests and verify existing workspace lifecycle tests remain green.
- [ ] Commit `feat: persist creator quality evidence per workspace session`.

### Task 3: Enforce evaluation and validation gates in Creator tools

**Files:**
- Modify: `systems/platform/web/lib/skill-creator/tools.ts`
- Modify: `systems/platform/web/lib/skill-creator/evaluation.ts`
- Modify: `systems/platform/web/lib/skill-creator/production.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-tools.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-evaluation.test.ts`

**Interfaces:**
- Compute a deterministic test-set fingerprint from canonical test case JSON.
- `run_validation` records status and current root checksum in the ledger.
- `run_behavioral_evaluation` requires at least one active test, records fresh results, and emits the existing detailed events.
- `report_ready` reads the authenticated ledger and returns `CREATOR_NOT_READY` with safe missing/stale/failing evidence when any gate is false.
- A successful ready result includes a sanitized admin projection: display summary, valid status, passed count, total count, and caveats.

- [ ] Add failing tests for readiness with no tests, invalid validation, missing evaluation coverage, stale root checksum, failed candidate, and edit regression.
- [ ] Add a passing test for baseline and candidate both passing where `improved=false` is allowed.
- [ ] Run focused tool/evaluation tests and verify the failures occur at the readiness gate.
- [ ] Implement canonical fingerprinting, ledger writes, freshness checks, and safe gate messages; keep all raw response/tool evidence out of ready payloads.
- [ ] Re-run focused tests and then the complete Creator tool/evaluation unit set.
- [ ] Commit `feat: gate creator readiness on fresh behavioral evidence`.

### Task 4: Make the Agent loop test-fix-evaluate until ready

**Files:**
- Modify: `systems/platform/web/lib/skill-creator/agent-factory.ts`
- Modify: `systems/platform/web/lib/skill-creator/runner.ts`
- Modify: `systems/platform/web/lib/skill-creator/prompt.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-runner.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-prompt.test.ts`

**Interfaces:**
- Creator instructions explicitly require define tests, validate, evaluate all cases, repair failures, and repeat; they forbid deleting/loosening tests to make a candidate pass.
- Runner parks only the initial handshake when `runReason=handshake`; automatic continuation runs the pinned session even with no new admin text.
- A max-turn completion with actual progress yields `continue=true`; no-progress max-turn remains a retryable error to avoid a provider busy loop.
- Terminal `report_ready` tool output is consumed only as state; it must never become `assistant_message`.

- [ ] Add failing runner tests proving a JSON terminal output does not enter assistant transcript and automatic continuation is not treated as the initial handshake.
- [ ] Add failing prompt/factory assertions for the evaluation loop and no-test-gaming rule.
- [ ] Run focused tests and confirm the old direct quick-validate/report-ready instructions are the reason for failure.
- [ ] Implement the new instructions, terminal-output filter, run-reason handling, and max-turn continuation behavior.
- [ ] Re-run focused tests and the complete runner/prompt/factory unit set.
- [ ] Commit `feat: loop creator through fresh test evidence`.

### Task 5: Preserve automatic continuation in the browser protocol

**Files:**
- Modify: `systems/platform/web/components/skill-creator/stream-client.ts`
- Modify: `systems/platform/web/components/skill-creator/reducer.ts`
- Test: `systems/platform/web/tests/components/skill-creator-stream-client.test.ts`
- Test: `systems/platform/web/tests/components/skill-creator-reducer.test.ts`

**Interfaces:**
- The first automatic request sends `runReason=handshake`; explicit composer requests send `admin_instruction`; queued follow-ups send `automatic_continuation`.
- The client automatically schedules another boundary while `operation_completed.continue=true` and retains the same session ID.
- A new `working_files_changed` or `test_cases_defined` event clears stale evaluation results in browser projection.

- [ ] Add failing stream-client tests for the three request reasons, same-session continuation, and no fake transcript item for continuation.
- [ ] Add failing reducer tests for evidence clearing after workspace/test changes.
- [ ] Run focused component tests and verify the failures.
- [ ] Implement request reason mapping, reducer invalidation, and continuation state handling.
- [ ] Re-run focused component tests and accessibility tests.
- [ ] Commit `feat: continue creator operations across browser boundaries`.

### Task 6: Render a nontechnical ready experience

**Files:**
- Modify: `systems/platform/web/components/skill-creator/activity-card.tsx`
- Modify: `systems/platform/web/components/skill-creator/activity-stream.tsx`
- Modify: `systems/platform/web/components/skill-creator/artifact-drawer.tsx`
- Modify: `systems/platform/web/components/skill-creator/skill-creator-workspace.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-workspace.test.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-activity-stream.test.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-accessibility.test.tsx`

**Interfaces:**
- Ready card displays a plain-language summary, valid status, passed/total test count, and caveats.
- Internal keys such as `kind`, `events`, `candidatePassed`, checksums, and revision IDs are absent from normal transcript/activity text.
- Detailed evaluation evidence remains available behind an explicit technical-detail action.

- [ ] Add failing component assertions for plain-language ready text and absence of serialized terminal JSON.
- [ ] Run component tests and verify the old raw JSON/technical rendering is observable.
- [ ] Implement the ready projection and concise Indonesian activity labels without removing detail drawers.
- [ ] Re-run component/accessibility tests and inspect the rendered snapshot.
- [ ] Commit `feat: show creator readiness in admin-friendly language`.

### Task 7: Add live PPID institution-admin Playwright E2E and CLI acceptance

**Files:**
- Create: `systems/platform/web/tests/e2e/skill-creator-ppid-live.spec.ts`
- Create: `systems/platform/web/playwright.live.config.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts` to expose a reusable PPID institution-admin fixture helper
- Modify: `systems/platform/web/scripts/verify-skill-creator.mjs`
- Create: `docs/quality/skill-creator-ppid-live-acceptance.md`

**Interfaces:**
- The test creates a uniquely tagged PPID institution and institution-admin account through the confirmed development fixture, logs in as that admin, and opens `/workspace/<ppid-slug>/skills/creator/new`.
- The live config starts/reuses `platform-web` with the private AI-plane URL and does not start `creator-model-server.ts` or route `/api/skill-creator/run`.
- The browser observes NDJSON events and asserts `test_cases_defined`, `validation_result(valid)`, one or more `evaluation_result` events, `ready`, and `operation_completed(continue=false)`.
- The page asserts the friendly ready card is visible and no transcript/activity text contains serialized `{"kind":"ready"` or internal JSON keys.
- The test verifies PPID scope in request payloads and cleans the fixture only through confirmed development cleanup.

- [ ] Write the live spec and config with a skip guard that is explicit about missing confirmed Supabase, live AI-plane, or PPID credentials; the verifier must report this gate as skipped, never as passed.
- [ ] Run the spec in debug mode to establish the failing live acceptance baseline or record the exact missing environment gate.
- [ ] Add the test to `verify-skill-creator.mjs` as a required live gate when `RUN_PLATFORM_LIVE_E2E=true`; exit nonzero when that flag is requested but the live run cannot start.
- [ ] Run the full live Playwright test through `npx playwright test --config=playwright.live.config.ts`.
- [ ] Start/attach with `$playwright-cli`, use snapshots/refs to complete the PPID-admin flow, capture the NDJSON/request/console evidence, and save a redacted acceptance record.
- [ ] Close the CLI session and verify no unexpected console errors, no serialized terminal JSON, and no model-fixture request.
- [ ] Commit `test: add live PPID admin skill creator acceptance`.

### Task 8: Update workflow revision, verifier, and run the full gate

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260816120000_skill_creator_evaluation_loop.sql`
- Modify: `systems/platform/web/scripts/verify-skill-creator.mjs`
- Modify: `docs/operations/skill-creator.md`
- Modify: `docs/quality/skill-creator-ai-e2e-acceptance.md`

**Interfaces:**
- The pinned workflow tells Creator to evaluate and repair until evidence passes and never report readiness early.
- Existing immutable workflow revisions remain queryable; the migration appends a new active published revision.
- Verifier checks the migration text, live E2E file, and required `$playwright-cli` acceptance record.

- [ ] Add a migration test/source assertion for the loop instructions and readiness gate.
- [ ] Run the migration/source test and observe failure before adding the migration.
- [ ] Add the revision and documentation, preserving existing lifecycle/sandbox boundaries.
- [ ] Run focused migration/architecture tests.
- [ ] Commit `docs: align creator workflow and live acceptance gate`.

### Task 9: Full verification and completion gate

**Files:**
- No production files; use the committed plan/spec and generated local acceptance artifacts.

- [ ] Run the focused Creator unit/component suites.
- [ ] Run `npm run typecheck` and `npm run lint` in `systems/platform/web`.
- [ ] Run `npm run verify:skill-creator` with confirmed local flags.
- [ ] Run the live PPID-admin Playwright command and inspect its complete output.
- [ ] Use `$playwright-cli` to attach to the live browser session or run the full manual browser flow against the running app; save a redacted snapshot/NDJSON/console evidence record.
- [ ] Confirm `git diff --check`, inspect `git status`, and report any unverified live gate explicitly. Do not claim completion if the live PPID acceptance did not pass.
