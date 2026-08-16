# Skill Creator Autopilot and Manual Routes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with verification checkpoints. The current worker is executing it inline because the user requested uninterrupted implementation.

**Goal:** Restore full-page manual Skill editing on the default Skills routes, move Skill Creator to explicit routes, lock Creator to autopilot, and enforce create/edit lifecycle boundaries end to end.

**Architecture:** Keep `SkillStudio` as the only mutable manual editor on `/skills/new` and `/skills/[skillId]`. Add parallel `/skills/creator/new` and `/skills/creator/[skillId]` server routes that mount a read-only-artifact, autopilot-only `SkillCreatorWorkspace`. Derive lifecycle intent from the server-owned session target and carry it into agent instructions and save invariants.

**Tech Stack:** Next.js App Router 16, React 19, TypeScript, Zod, Vitest, Testing Library, Playwright 1.61.1, and the repository's `playwright-cli` debug/attach workflow.

## Global Constraints

- `Skill Creator` is the single product name; do not add a separate feature named `Buat dengan AI`.
- Creator accepts only the literal `autopilot`; `collaborative` must fail schema/route validation.
- `/platform/skills/new`, `/platform/skills/[skillId]`, and their institution equivalents always render `SkillStudio`.
- Creator create sessions can commit exactly one new Skill; Creator edit sessions can commit only the server-pinned existing Skill.
- Manual file editing, import/upload, and manual patch synchronization are available only in `SkillStudio`.
- Feature flag failures must leave manual routes usable and must not silently mount a manual drawer inside Creator.
- Preserve existing authorization, scope, checkpoint, sandbox, Save/Publish, and ephemeral-session semantics.
- Follow test-first steps: write a focused failing test, run it, implement the smallest change, rerun it, then run the relevant broader suite.
- Final browser acceptance uses a real seed/fixture with `playwright-cli attach`, not direct ad-hoc navigation, fixed sleeps, or `networkidle`.

---

## File Map

### Contracts and server runtime

- Modify `systems/platform/web/lib/skill-creator/contracts.ts`: make the mode schema autopilot-only and expose the internal create/edit intent type where shared.
- Modify `systems/platform/web/lib/skill-creator/runner.ts`: derive intent from the immutable session target, include it in model input, and pass it to the agent factory.
- Modify `systems/platform/web/lib/skill-creator/agent-factory.ts`: add create/edit authority instructions and remove collaborative fallback wording.
- Modify `systems/platform/web/lib/skill-creator/prompt.ts`: serialize the target intent and explicit lifecycle boundary for prompt-level tests and any consumers.
- Modify `systems/platform/web/app/(management)/platform/skills/actions.ts` and `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/studio-actions.ts` only if the save guard needs an explicit intent assertion; preserve the existing session-target commit binding.

### Routes and navigation

- Modify the four current `new/page.tsx` and `[skillId]/page.tsx` files to render manual `SkillStudio` unconditionally.
- Create platform Creator pages at `systems/platform/web/app/(management)/platform/skills/creator/new/page.tsx` and `systems/platform/web/app/(management)/platform/skills/creator/[skillId]/page.tsx`.
- Create institution Creator pages at `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/creator/new/page.tsx` and `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/creator/[skillId]/page.tsx`.
- Modify `systems/platform/web/components/agents/skill-collection.tsx` and both collection pages to add flag-controlled `Skill Creator` and `Buka di Skill Creator` links.

### Creator UI and state

- Modify `systems/platform/web/components/skill-creator/skill-creator-workspace.tsx`, `creator-header.tsx`, `activity-card.tsx`, `activity-stream.tsx`, and `reducer.ts` to remove mode switching and manual editing paths while retaining AI activity, validation, Save/Publish, recovery, and read-only artifact review.
- Modify `systems/platform/web/components/skill-creator/artifact-drawer.tsx`, `components/skill-studio/file-editor.tsx`, and `components/skill-studio/file-tree.tsx` to render Creator artifacts read-only without changing the existing manual editor behavior.
- Modify `systems/platform/web/components/skill-creator/workspace-client.ts` only for client contracts still used after the manual patch effect is removed; leave server endpoints intact until their consumers/tests are proven unused.

### Tests and browser evidence

- Update component tests under `systems/platform/web/tests/components/skill-creator-*`, `skill-collection.test.tsx`, and `skill-studio.test.tsx`.
- Update unit/contract tests under `systems/platform/web/tests/unit/skill-creator-{contracts,prompt,agent-factory,runner,route}.test.ts`.
- Add/update route wiring assertions in `systems/platform/web/tests/components/skill-creator-pages.test.tsx`.
- Update `systems/platform/web/tests/e2e/skill-creator-workspace.spec.ts` and add route-focused coverage following `systems/platform/web/tests/e2e/specs/skill-creator-autopilot-manual-routes.plan.md`.
- Keep the design and test-plan documents already committed; update only if implementation reveals intentional observable drift.

## Task 1: Lock the Creator protocol and lifecycle intent

**Files:**
- Modify: `systems/platform/web/lib/skill-creator/contracts.ts`
- Modify: `systems/platform/web/lib/skill-creator/prompt.ts`
- Modify: `systems/platform/web/lib/skill-creator/runner.ts`
- Modify: `systems/platform/web/lib/skill-creator/agent-factory.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-contracts.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-prompt.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/skill-creator-runner.test.ts`

**Interfaces:**
- `creatorModeSchema` produces only `"autopilot"`; `CreatorMode` remains the inferred type used by existing event/request types.
- Add `CreatorIntent = "create" | "edit"` and pass it from `runCreatorAgent` to `buildCreatorAgent` and prompt serialization.
- Derive `intent` from `input.session.target.skillId === null`; never accept it from `CreatorRunRequest`.

- [ ] **Step 1: Write failing contract tests.** Change the existing “both modes” assertion to require `creatorModeSchema.safeParse("collaborative").success === false`, keep autopilot accepted, and add a request case with `mode: "collaborative"` that fails.
- [ ] **Step 2: Run the focused contract test and verify it fails.**

Run: `npm test -- --run tests/unit/skill-creator-contracts.test.ts`

Expected: FAIL because the current schema accepts both modes.

- [ ] **Step 3: Write failing prompt/agent tests.** Add create and edit fixtures that assert the serialized prompt includes `CREATOR_TARGET_INTENT`, create says one new root package, edit says revise the pinned existing Skill, and edit instructions explicitly forbid creating a second Skill. Assert factory instructions contain the matching boundary and never fall back to collaborative.
- [ ] **Step 4: Run the focused prompt and factory tests and verify they fail.**

Run: `npm test -- --run tests/unit/skill-creator-prompt.test.ts tests/unit/skill-creator-agent-factory.test.ts`

Expected: FAIL because no target intent is currently serialized and the factory uses collaborative defaults.

- [ ] **Step 5: Implement the minimal contract and runtime changes.** Make the mode schema literal autopilot, add the intent type, derive it from the session target in `runCreatorAgent`, include it in `runInputText`, pass it to the factory, and add explicit create/edit instruction blocks in `creatorInstructions`. Keep Save/Publish outside the tool catalog.
- [ ] **Step 6: Run focused unit tests and the runner test.**

Run: `npm test -- --run tests/unit/skill-creator-contracts.test.ts tests/unit/skill-creator-prompt.test.ts tests/unit/skill-creator-agent-factory.test.ts tests/unit/skill-creator-runner.test.ts`

Expected: PASS; update remaining fixtures from `mode: "collaborative"` to `mode: "autopilot"` where the test is not specifically asserting rejection.

- [ ] **Step 7: Commit the protocol boundary.**

Run: `git add systems/platform/web/lib/skill-creator/{contracts,prompt,runner,agent-factory}.ts systems/platform/web/tests/unit/skill-creator-{contracts,prompt,agent-factory,runner}.test.ts && git commit -m "fix(skill-creator): lock creator to autopilot lifecycle intent"`

## Task 2: Restore manual pages and add explicit Creator routes

**Files:**
- Modify: `systems/platform/web/app/(management)/platform/skills/new/page.tsx`
- Modify: `systems/platform/web/app/(management)/platform/skills/[skillId]/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/new/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/[skillId]/page.tsx`
- Create: `systems/platform/web/app/(management)/platform/skills/creator/new/page.tsx`
- Create: `systems/platform/web/app/(management)/platform/skills/creator/[skillId]/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/creator/new/page.tsx`
- Create: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/creator/[skillId]/page.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-pages.test.tsx`

**Interfaces:**
- Manual pages retain their existing `SkillStudio` props and scoped action bindings.
- Creator pages pass `SkillCreatorWorkspace` the same `initialStudioState`, scope, baseline revision, availability, SaveCreator, Publish, and ValidateCreator contracts, plus an explicit server-selected `intent` if the component prop is used.
- Platform Creator pages keep platform owner options for create; institution Creator pages keep institution scope.

- [ ] **Step 1: Add failing route tests.** Rewrite page tests so all four existing route imports render `SkillStudio` regardless of `SKILL_CREATOR_ENABLED`, and add imports/tests for the four new Creator pages that render `SkillCreatorWorkspace` with create or edit target state and correct scope.
- [ ] **Step 2: Run the route component test and verify it fails.**

Run: `npm test -- --run tests/components/skill-creator-pages.test.tsx`

Expected: FAIL because the current default routes mount `SkillCreatorWorkspace` when the flag is enabled and new route files do not exist.

- [ ] **Step 3: Move the Creator branches into the four new route pages.** Preserve each page’s auth/scope/load logic and `loadCreatorAvailability` error message; keep system workflow revision pinning only on the platform existing-target Creator route.
- [ ] **Step 4: Remove Creator conditionals from the four default pages.** Leave their manual query/reference/owner loading and `SkillStudio` actions intact; remove Creator-only imports and `serverEnv`/availability calls from these pages.
- [ ] **Step 5: Run route tests and typecheck.**

Run: `npm test -- --run tests/components/skill-creator-pages.test.tsx && npm run typecheck`

Expected: PASS for route wiring and no TypeScript errors from the new App Router segments.

- [ ] **Step 6: Commit the route split.**

Run: `git add systems/platform/web/app/'(management)'/platform/skills systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/skills systems/platform/web/tests/components/skill-creator-pages.test.tsx && git commit -m "feat(skill-creator): split manual and creator routes"`

## Task 3: Remove collaborative/manual editing controls from Creator UI

**Files:**
- Modify: `systems/platform/web/components/skill-creator/skill-creator-workspace.tsx`
- Modify: `systems/platform/web/components/skill-creator/creator-header.tsx`
- Modify: `systems/platform/web/components/skill-creator/reducer.ts`
- Modify: `systems/platform/web/components/skill-creator/stream-client.ts`
- Modify: `systems/platform/web/components/skill-creator/activity-card.tsx`
- Modify: `systems/platform/web/components/skill-creator/activity-stream.tsx`
- Modify: `systems/platform/web/components/skill-creator/artifact-drawer.tsx`
- Modify: `systems/platform/web/components/skill-studio/file-editor.tsx`
- Modify: `systems/platform/web/components/skill-studio/file-tree.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-workspace.test.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-accessibility.test.tsx`
- Test: `systems/platform/web/tests/components/skill-creator-reducer.test.ts`
- Test: `systems/platform/web/tests/components/skill-creator-activity-stream.test.tsx`

**Interfaces:**
- `SkillCreatorWorkspaceProps` no longer requires manual `onSave`, reload, inspect, validate, or MCP-reference props; it keeps `onSaveCreator`, `onValidateCreator`, `onPublish`, scope, availability, and optional owner options.
- `SkillCreatorState` no longer stores `mode` or `pendingManualPatch`; stream requests set `mode: "autopilot"` directly.
- `FileEditor` and `FileTree` gain optional `readOnly?: boolean`; default `false` preserves `SkillStudio` behavior. In read-only mode text renders as `<pre>` and add/rename/delete controls are absent.

- [ ] **Step 1: Add failing UI tests.** Assert Creator renders no `Kolaboratif`, no `Otopilot` radio group, no `Editor manual`, no `Tambah file`, no `Ubah nama`, no `Hapus`, no editable text area, and no `Lanjutkan manual`; assert artifacts remain viewable and `Simpan`/`Hentikan AI` remain available.
- [ ] **Step 2: Run focused UI tests and verify failure.**

Run: `npm test -- --run tests/components/skill-creator-workspace.test.tsx tests/components/skill-creator-accessibility.test.tsx tests/components/skill-creator-activity-stream.test.tsx`

Expected: FAIL because the current header, artifact drawer, and error cards expose those controls.

- [ ] **Step 3: Add failing reducer/stream assertions.** Assert initial state has no mode/pending patch fields, `skillCreatorReducer` has no mode transition, and a stream request body always contains `mode: "autopilot"` even when constructed from a create or edit target.
- [ ] **Step 4: Run reducer/stream tests and verify failure.**

Run: `npm test -- --run tests/components/skill-creator-reducer.test.ts tests/components/skill-creator-stream-client.test.ts`

Expected: FAIL because state defaults to collaborative and stream reads `state.mode`.

- [ ] **Step 5: Implement the UI boundary.** Remove mode state/actions and manual patch effect/imports, make Save require a live Creator session, remove the manual editor/upload/MCP props, keep recovery and validation, make `ArtifactDrawer` read-only, and change error recovery to retry/restart only. Add an intent badge (`Membuat Skill baru` or `Mengedit Skill existing`) to make the lifecycle visible.
- [ ] **Step 6: Run all focused Creator component/unit tests.**

Run: `npm test -- --run tests/components/skill-creator-workspace.test.tsx tests/components/skill-creator-accessibility.test.tsx tests/components/skill-creator-reducer.test.ts tests/components/skill-creator-activity-stream.test.tsx tests/components/skill-creator-stream-client.test.ts`

Expected: PASS with no editable Creator controls and autopilot requests.

- [ ] **Step 7: Commit the Creator UI boundary.**

Run: `git add systems/platform/web/components/skill-creator systems/platform/web/components/skill-studio/file-editor.tsx systems/platform/web/components/skill-studio/file-tree.tsx systems/platform/web/tests/components/skill-creator-* && git commit -m "feat(skill-creator): make creator autopilot and artifacts read-only"`

## Task 4: Add collection navigation and scope-aware links

**Files:**
- Modify: `systems/platform/web/components/agents/skill-collection.tsx`
- Modify: `systems/platform/web/app/(management)/platform/skills/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/page.tsx`
- Test: `systems/platform/web/tests/components/skill-collection.test.tsx`

**Interfaces:**
- Add `creatorEnabled?: boolean` to `SkillCollection`; default `false` keeps existing isolated component consumers safe.
- The collection uses `${skillsBasePath}/creator/new` for the create link and `${skillsBasePath}/creator/${item.id}` for existing rows.

- [ ] **Step 1: Add failing collection tests.** With `creatorEnabled`, assert `Tambah Skill` links to `/new`, `Skill Creator` links to `/creator/new`, each row has `Buka` and `Buka di Skill Creator`, and with it disabled Creator links are absent while manual links remain.
- [ ] **Step 2: Run the focused collection test and verify failure.**

Run: `npm test -- --run tests/components/skill-collection.test.tsx`

Expected: FAIL because `SkillCollection` currently renders only `Tambah Skill` and `Buka`.

- [ ] **Step 3: Implement the flag-controlled links.** Pass `process.env.SKILL_CREATOR_ENABLED === "true"` from both server collection pages; do not read environment variables inside the client component. Add a Sparkles icon only if it matches existing icon conventions.
- [ ] **Step 4: Run collection tests and typecheck.**

Run: `npm test -- --run tests/components/skill-collection.test.tsx && npm run typecheck`

Expected: PASS.

- [ ] **Step 5: Commit collection navigation.**

Run: `git add systems/platform/web/components/agents/skill-collection.tsx systems/platform/web/app/'(management)'/platform/skills/page.tsx systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/skills/page.tsx systems/platform/web/tests/components/skill-collection.test.tsx && git commit -m "feat(skill-creator): expose manual and creator collection routes"`

## Task 5: Enforce and test save lifecycle boundaries

**Files:**
- Modify: `systems/platform/web/app/(management)/platform/skills/actions.ts` only if a guard assertion is needed.
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/studio-actions.ts` only if a guard assertion is needed.
- Modify: `systems/platform/web/lib/skill-creator/session-service.ts` only if session target metadata needs a typed intent projection.
- Test: `systems/platform/web/tests/unit/skill-creator-route.test.ts`
- Test: `systems/platform/web/tests/integration/skill-creator-lifecycle.test.ts`

**Interfaces:**
- Existing `CreatorWorkspaceTarget` remains the source of truth: `skillId === null` is create and a non-null ID is edit.
- `saveCreatorSessionAction` must use `checkpoint.info.target.skillId` and `packageId`; it must never accept a replacement skill ID from the client.

- [ ] **Step 1: Add failing lifecycle tests.** Cover create checkpoint commit with `skillId: null`, edit checkpoint commit with the exact target ID/package, stale expected lock conflict, and an edit target mismatch that returns a safe failure without invoking create.
- [ ] **Step 2: Run the focused lifecycle tests and verify the new assertions fail or expose any missing guard.**

Run: `npm test -- --run tests/integration/skill-creator-lifecycle.test.ts tests/unit/skill-creator-route.test.ts`

Expected: Existing binding tests should pass; any missing explicit invariant should fail with a clear assertion.

- [ ] **Step 3: Add only the minimal server guard required by the failing assertion.** Keep the commit target sourced from the manager checkpoint and return the existing conflict/validation result shape; do not add a client-provided intent field.
- [ ] **Step 4: Run lifecycle, route, and related service tests.**

Run: `npm test -- --run tests/integration/skill-creator-lifecycle.test.ts tests/unit/skill-creator-route.test.ts tests/unit/skill-revision-service.test.ts`

Expected: PASS with create/edit save paths bound to the intended target.

- [ ] **Step 5: Commit lifecycle enforcement.**

Run: `git add systems/platform/web/app/'(management)'/platform/skills/actions.ts systems/platform/web/app/'(management)'/workspace/'[institutionSlug]'/skills/studio-actions.ts systems/platform/web/lib/skill-creator/session-service.ts systems/platform/web/tests/integration/skill-creator-lifecycle.test.ts systems/platform/web/tests/unit/skill-creator-route.test.ts && git commit -m "fix(skill-creator): enforce create and edit save targets"`

## Task 6: Update deterministic Playwright tests and create CLI seed coverage

**Files:**
- Create: `systems/platform/web/tests/e2e/skill-creator-seed.spec.ts` if the existing fixture cannot be reused as a seed.
- Create: `systems/platform/web/tests/e2e/skill-creator-routes.spec.ts` for route/control and lifecycle assertions derived from the approved test plan.
- Modify: `systems/platform/web/tests/e2e/skill-creator-workspace.spec.ts` to use `/creator/new`, remove collaborative approval assumptions, and assert autopilot payloads.
- Modify: `systems/platform/web/tests/e2e/skill-creator-recovery.spec.ts` to use `mode: "autopilot"` fixtures.
- Test plan: `systems/platform/web/tests/e2e/specs/skill-creator-autopilot-manual-routes.plan.md`

**Interfaces:**
- Seed fixture authenticates a confirmed development account and lands on a stable Skills collection; each route scenario starts from a fresh page/context.
- Route tests assert user-visible URL/role behavior and use deterministic server/fixture setup for model responses where repository E2E conventions require it.

- [ ] **Step 1: Add failing route E2E assertions.** Add desktop scenarios for manual new, Creator new autopilot, manual existing, Creator existing, and no collaborative/editor controls; add platform and institution URL coverage.
- [ ] **Step 2: Run the route E2E file and verify it fails against current routes/UI.**

Run: `PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/skill-creator-routes.spec.ts --project=desktop-chromium`

Expected: FAIL because `/creator/...` routes and separated controls are not implemented yet (if the app requires explicit E2E environment, the test skips with its documented prerequisite).

- [ ] **Step 3: Implement the route/lifecycle assertions and update existing Creator E2E setup.** Keep model fixtures for deterministic regression, assert all run bodies carry `mode: "autopilot"`, and assert edit saves retain the selected Skill ID with no extra row.
- [ ] **Step 4: Run deterministic E2E coverage.**

Run: `PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/skill-creator-routes.spec.ts tests/e2e/skill-creator-workspace.spec.ts tests/e2e/skill-creator-recovery.spec.ts --project=desktop-chromium`

Expected: PASS or documented skip only when the repository's explicit E2E environment is unavailable.

- [ ] **Step 5: Exercise the approved plan with `$playwright-cli`.** Start the seed through `npx playwright test ... --debug=cli`, attach the printed `tw-*` session with `playwright-cli attach`, use snapshots and role locators to walk one platform create, one platform edit, and one manual-vs-Creator navigation scenario, then close the CLI/debug process. Capture URL and accessible snapshot evidence in the test output/trace.
- [ ] **Step 6: Reconcile the plan only if observed user-visible behavior differs intentionally.** Keep selectors/locators as implementation details in tests; update the plan only for changed user-level steps or expected outcomes.
- [ ] **Step 7: Commit browser coverage.**

Run: `git add systems/platform/web/tests/e2e/skill-creator-seed.spec.ts systems/platform/web/tests/e2e/skill-creator-routes.spec.ts systems/platform/web/tests/e2e/skill-creator-workspace.spec.ts systems/platform/web/tests/e2e/skill-creator-recovery.spec.ts systems/platform/web/tests/e2e/specs/skill-creator-autopilot-manual-routes.plan.md && git commit -m "test(skill-creator): cover separated routes with playwright"`

## Task 7: Full verification and handoff

**Files:**
- Modify only test/docs files if a verification command reveals an intentional contract drift.

- [ ] **Step 1: Run focused Creator verification.**

Run: `npm run verify:skill-creator`

Expected: PASS for the repository's Creator verifier, including unit, component, route, acceptance, typecheck, and lint checks it owns.

- [ ] **Step 2: Run full web typecheck and lint.**

Run: `npm run typecheck && npm run lint`

Expected: PASS with no new errors.

- [ ] **Step 3: Run the relevant component and unit suites once more.**

Run: `npm test -- --run tests/components/skill-creator-pages.test.tsx tests/components/skill-creator-workspace.test.tsx tests/components/skill-creator-accessibility.test.tsx tests/components/skill-collection.test.tsx tests/unit/skill-creator-contracts.test.ts tests/unit/skill-creator-prompt.test.ts tests/unit/skill-creator-agent-factory.test.ts tests/unit/skill-creator-runner.test.ts tests/integration/skill-creator-lifecycle.test.ts`

Expected: PASS.

- [ ] **Step 4: Inspect the final diff and worktree.**

Run: `git log --oneline -8 && git diff HEAD~7..HEAD --stat && git status --short`

Expected: only intended implementation commits are present; unrelated user PDF files remain untracked and untouched.

- [ ] **Step 5: Report evidence.** Include the route split, lifecycle guard, tests run, Playwright CLI scenario evidence, known environment skips, and commit identifiers. Do not claim completion for any command that did not pass or was explicitly skipped.
