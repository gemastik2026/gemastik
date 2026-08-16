# AI Skill Creator Agents SDK + AI Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Skill Creator's custom model loop with the OpenAI Agents SDK, route live inference through the existing AI plane on `ai-server`, and prove the full create-to-download journey with `playwright-cli`.

**Architecture:** Keep authentication, Agent orchestration, typed tools, process-local SDK `Session`, workspace checkpoints, Bubblewrap/seccomp, and Skill lifecycle in `platform-web`. Configure the shared Agents SDK OpenAI-compatible provider to use `http://ai-plane-tunnel:11434` for `gemma4:26b`, and keep LightRAG on `http://ai-plane-tunnel:19621`. Replace the old `model.ts`/`orchestrator.ts` loop with a focused Creator Agent runner while retaining the existing domain ports behind typed SDK tools.

**Tech Stack:** Next.js/TypeScript, `@openai/agents@0.14.0`, Zod, Ollama OpenAI-compatible Chat Completions via the Tailscale `ai-plane-tunnel`, Bubblewrap/seccomp, Supabase migrations, Vitest, Playwright, and the repository's OpenAI Skill Creator Python toolkit.

## Global Constraints

- Creator runtime inference must use `http://ai-plane-tunnel:11434` on `ai-server`; no local Ollama, cloud model, or model fixture is permitted in live acceptance.
- `gemma4:26b` is the only Creator model; a missing model or tunnel fails closed.
- Use the official Agents SDK primitives `Agent`, `tool()`, `run()`, stream events, and the SDK `Session` interface; implement `CreatorMemorySession` locally because `@openai/agents@0.14.0` does not export `MemorySession`.
- `exec_shell` remains the only filesystem capability and must continue through Bubblewrap/seccomp with no network or host mounts.
- Save, Publish, and all other lifecycle mutations remain deterministic admin actions outside the Agent tool catalog.
- Every production behavior change starts with a failing test and is verified through the TDD red-green-refactor cycle.
- Skill packages require exactly one case-insensitive `SKILL.md`, `agents/openai.yaml`, at most 500 files, at most 25 MB per uncompressed file, at most 100 MB uncompressed internally, and at most 50 MB exported ZIP.
- Acceptance live must start from a Playwright seed test and be driven through `playwright-cli`; it must not use `creator-model-server.ts` or `page.route()` for model/Creator endpoints.
- Do not print prompts, file contents, reasoning, commands, credentials, bearer tokens, or raw MCP payloads in telemetry or acceptance evidence.
- Keep the current worktree/branch in place; do not reset or discard unrelated user changes.

---

### Task 1: Establish the SDK provider boundary and process-local Creator session

**Files:**
- Create: `systems/platform/web/lib/skill-creator/session.ts`
- Modify: `systems/platform/web/lib/gov-agent/sdk-bootstrap.ts`
- Create: `systems/platform/web/tests/unit/skill-creator-sdk-bootstrap.test.ts`
- Create: `systems/platform/web/tests/unit/skill-creator-session.test.ts`

**Interfaces:**
- `createCreatorProviderOptions(baseUrl: string): { baseURL: string; apiKey: string; useResponses: false }` rejects any non-`ai-plane-tunnel` host outside test mode.
- `ensureAgentsSdkBootstrap(): void` configures the shared Chat Completions provider and disables hosted tracing; `ensureGovAgentSdkBootstrap` remains an alias until Gov Agent call sites are migrated.
- `CreatorMemorySession implements Session` with `getSessionId`, `getItems(limit?)`, `addItems(items)`, `popItem`, and `clearSession`; it stores only in-memory `AgentInputItem[]` and exposes `dispose()`.

- [ ] **Step 1: Write the failing provider tests.** Assert the accepted AI-plane URL becomes `${base}/v1`, a localhost URL throws `INVALID_BASE_URL` for Creator runtime, and bootstrap calls the shared provider once.
- [ ] **Step 2: Run the provider tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-sdk-bootstrap.test.ts`

  Expected: FAIL because the Creator provider factory and shared bootstrap export do not exist.
- [ ] **Step 3: Write the failing session tests.** Assert a new session has an opaque ID, `addItems` preserves order, `getItems(limit)` returns the newest items, `popItem` removes the newest item, and `clearSession` empties the session.
- [ ] **Step 4: Run the session tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-session.test.ts`

  Expected: FAIL because `CreatorMemorySession` does not exist.
- [ ] **Step 5: Implement the minimal provider and session.** Reuse `createBoundedOllamaFetch`, the existing `OpenAIProvider`, and the existing `setOpenAIAPI`/`setTracingDisabled` configuration. Do not add another AI gateway or cloud client.
- [ ] **Step 6: Run both tests to verify GREEN.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-sdk-bootstrap.test.ts tests/unit/skill-creator-session.test.ts`

  Expected: PASS with zero failures.
- [ ] **Step 7: Commit the provider/session boundary.**

  Run: `git add systems/platform/web/lib/gov-agent/sdk-bootstrap.ts systems/platform/web/lib/skill-creator/session.ts systems/platform/web/tests/unit/skill-creator-sdk-bootstrap.test.ts systems/platform/web/tests/unit/skill-creator-session.test.ts && git commit -m "feat: add creator agents sdk session boundary"`

### Task 2: Build typed Creator Agent tools on existing domain ports

**Files:**
- Create: `systems/platform/web/lib/skill-creator/agent-factory.ts`
- Modify: `systems/platform/web/lib/skill-creator/tools.ts`
- Modify: `systems/platform/web/lib/skill-creator/contracts.ts`
- Create: `systems/platform/web/tests/unit/skill-creator-agent-factory.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-creator-tools.test.ts`

**Interfaces:**
- `CreatorRunContext` contains `actorId`, `scope`, `sessionId`, `workspaceVersion`, `snapshot`, `validation`, `testCases`, `evaluationResults`, `target`, `signal`, `terminalIntent`, and an event sink.
- `buildCreatorAgent(input): { agent: Agent }` receives the pinned workflow, run context, tool ports, and optional model override for deterministic tests.
- `CreatorToolPorts` remains the domain boundary for shell, Knowledge, read-only MCP, validation, and evaluation; SDK wrappers are the only model-facing layer.

- [ ] **Step 1: Write failing Agent factory tests.** Assert the factory returns an SDK `Agent`, registers exactly the eight approved tool names, uses the pinned workflow instructions, disables parallel tool calls, and never registers Save/Publish/lifecycle tools.
- [ ] **Step 2: Run the factory test to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-agent-factory.test.ts`

  Expected: FAIL because the factory is absent.
- [ ] **Step 3: Add failing tool-boundary tests.** Assert malformed tool arguments are rejected by Zod, a shell failure does not change the checkpoint, `ask_admin` sets `terminalIntent = "waiting_admin"`, `report_ready` sets `terminalIntent = "ready"`, and a tool invoked after terminal intent is rejected.
- [ ] **Step 4: Run the tool tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-tools.test.ts`

  Expected: at least the new assertions FAIL against the current custom registry behavior.
- [ ] **Step 5: Implement the typed SDK wrappers.** Use `tool({ name, description, parameters, execute })` with strict Zod schemas. Map existing `CreatorToolEvent` values into the run-context event sink, sanitize domain output, and keep `exec_shell` routed to `CreatorWorkspaceManager.executeShell`.
- [ ] **Step 6: Run the focused tests to verify GREEN.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-agent-factory.test.ts tests/unit/skill-creator-tools.test.ts`

  Expected: PASS with zero failures.
- [ ] **Step 7: Commit the typed tool layer.**

  Run: `git add systems/platform/web/lib/skill-creator/agent-factory.ts systems/platform/web/lib/skill-creator/tools.ts systems/platform/web/lib/skill-creator/contracts.ts systems/platform/web/tests/unit/skill-creator-agent-factory.test.ts systems/platform/web/tests/unit/skill-creator-tools.test.ts && git commit -m "feat: expose creator capabilities as typed sdk tools"`

### Task 3: Replace the custom Creator loop with the Agents SDK runner

**Files:**
- Create: `systems/platform/web/lib/skill-creator/runner.ts`
- Modify: `systems/platform/web/app/api/skill-creator/run/route.ts`
- Modify: `systems/platform/web/lib/skill-creator/session-service.ts`
- Modify: `systems/platform/web/lib/skill-creator/workspace-manager.ts`
- Delete: `systems/platform/web/lib/skill-creator/model.ts`
- Delete: `systems/platform/web/lib/skill-creator/orchestrator.ts`
- Create: `systems/platform/web/tests/unit/skill-creator-runner.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-creator-route.test.ts`

**Interfaces:**
- `runCreatorAgent(input): AsyncGenerator<CreatorEventEnvelope, CreatorOperationResult>` accepts the existing request/session/workflow/ports plus an `AbortSignal` and runs `run(agent, input, { session, stream: true, maxTurns: 12, signal })`.
- `CreatorOperationResult` preserves `status`, `continue`, `snapshot`, `workspaceVersion`, validation, test cases, evaluations, and context items so the existing UI reducer remains compatible.
- `CreatorWorkspaceManager` stores one `CreatorMemorySession` per active session and disposes it during stop, expiry, orphan cleanup, and process disposal.

- [ ] **Step 1: Write failing runner tests.** Cover assistant output + `run_item_stream_event` mapping, multiple tool turns in one request, `waiting_admin`, `ready`, provider failure, max turns, abort, and workspace version conflict.
- [ ] **Step 2: Run the runner tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-runner.test.ts`

  Expected: FAIL because `runner.ts` does not exist.
- [ ] **Step 3: Write a failing route integration assertion.** Assert `/api/skill-creator/run` imports the runner, sends a session ID and expected workspace version, and never accepts the retired `workingFiles` request field.
- [ ] **Step 4: Run the route test to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-route.test.ts`

  Expected: FAIL because the route still imports `runCreatorOperation` and the old model port.
- [ ] **Step 5: Implement the runner.** Load the session and pinned workflow, construct the Agent, stream SDK events into existing NDJSON envelopes, execute all tool turns under one mutex, translate `MaxTurnsExceededError`/`ModelRefusalError`/abort into safe events, and promote only the domain tool checkpoints that the manager accepts.
- [ ] **Step 6: Wire the route and session manager.** Remove `createCreatorModel`/`runCreatorOperation` imports, add the process-local `CreatorMemorySession` entry, and preserve existing auth, origin, rate-limit, and stop handling.
- [ ] **Step 7: Run the focused tests to verify GREEN.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-runner.test.ts tests/unit/skill-creator-route.test.ts`

  Expected: PASS with zero failures.
- [ ] **Step 8: Commit the clean-cut runner.**

  Run: `git add systems/platform/web/lib/skill-creator/runner.ts systems/platform/web/app/api/skill-creator/run/route.ts systems/platform/web/lib/skill-creator/session-service.ts systems/platform/web/lib/skill-creator/workspace-manager.ts systems/platform/web/tests/unit/skill-creator-runner.test.ts systems/platform/web/tests/unit/skill-creator-route.test.ts && git rm systems/platform/web/lib/skill-creator/model.ts systems/platform/web/lib/skill-creator/orchestrator.ts && git commit -m "feat: run skill creator through agents sdk"`

### Task 4: Move Creator evaluator inference to the shared AI-plane provider

**Files:**
- Modify: `systems/platform/web/lib/skill-creator/production.ts`
- Modify: `systems/platform/web/lib/skill-creator/evaluation.ts`
- Create: `systems/platform/web/tests/unit/skill-creator-production.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-creator-evaluation.test.ts`

**Interfaces:**
- `createProductionCreatorToolPorts` continues to expose `evaluate`, but the rubric judge calls the shared AI-plane provider and never constructs a direct local gateway.
- `judgeRubric` remains strict JSON `{ passed: boolean; evidence: string }` and preserves safe `CREATOR_EVALUATOR_RUBRIC_INVALID` behavior.

- [ ] **Step 1: Write a failing provider-boundary test.** Inject the shared provider/fetch and assert a rubric judge request targets the AI-plane base URL and the fixed `gemma4:26b` model; assert a non-AI-plane base URL is rejected.
- [ ] **Step 2: Run the test to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-production.test.ts`

  Expected: FAIL because production still imports `aiGateway` directly.
- [ ] **Step 3: Implement the smallest evaluator change.** Reuse the shared SDK provider/fetch boundary for the rubric judge while leaving the deterministic Gov-Agent case runner and domain evaluator port intact.
- [ ] **Step 4: Run evaluator tests to verify GREEN.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-production.test.ts tests/unit/skill-creator-evaluation.test.ts`

  Expected: PASS with zero failures.
- [ ] **Step 5: Commit the evaluator cutover.**

  Run: `git add systems/platform/web/lib/skill-creator/production.ts systems/platform/web/lib/skill-creator/evaluation.ts systems/platform/web/tests/unit/skill-creator-production.test.ts systems/platform/web/tests/unit/skill-creator-evaluation.test.ts && git commit -m "feat: route creator evaluation through ai plane"`

### Task 5: Enforce the OpenAI Skill package contract and deterministic export

**Files:**
- Modify: `systems/platform/web/lib/skills/schema.ts`
- Modify: `systems/platform/web/lib/skills/validator.ts`
- Modify: `systems/platform/web/lib/skills/archive.ts`
- Modify: `systems/platform/web/lib/skills/exporter.ts`
- Modify: `systems/platform/web/lib/skills/import.ts`
- Modify: `systems/platform/web/lib/skills/service.ts`
- Modify: `systems/platform/web/app/(management)/platform/skills/[skillId]/download/route.ts`
- Create: `systems/platform/web/tests/unit/skill-openai-package-contract.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-package-validator.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-exporter.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-import.test.ts`

**Interfaces:**
- `SKILL_PACKAGE_LIMITS` exports `archiveBytes = 50 MiB`, `maxFileBytes = 25 MiB`, `expandedBytes = 100 MiB`, and `files = 500`.
- `validatePackageFilesWithBytes` normalizes one case-insensitive entrypoint to `SKILL.md`, requires `agents/openai.yaml`, and validates the YAML metadata/default prompt against the normalized Skill name.
- `exportSkillPackage` emits a deterministic ZIP whose every entry is prefixed with `${normalizeSkillName(name)}/` and rejects ZIP output above 50 MiB.

- [ ] **Step 1: Write failing package contract tests.** Cover lowercase `skill.md` import normalization, duplicate case-insensitive entrypoint rejection, missing/invalid `agents/openai.yaml`, 25 MiB per-file rejection, 500-file rejection, wrapper stripping/import, wrapper export, and 50 MiB ZIP rejection.
- [ ] **Step 2: Run the contract tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-openai-package-contract.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-exporter.test.ts tests/unit/skill-import.test.ts`

  Expected: FAIL on the new required metadata, case normalization, and size assertions.
- [ ] **Step 3: Implement shared limits and validator rules.** Use one constants object in schema/import/validator/workspace contracts; keep path traversal and special-file checks unchanged; add warnings for unnecessary README/changelog/install files without making warnings block Save.
- [ ] **Step 4: Implement deterministic wrapper export and route headers.** Use ZIP content type and `.zip` filename, preserve fixed timestamps/modes, and make download checksum match the saved revision.
- [ ] **Step 5: Run the contract tests to verify GREEN.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-openai-package-contract.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-exporter.test.ts tests/unit/skill-import.test.ts`

  Expected: PASS with zero failures.
- [ ] **Step 6: Commit the package contract.**

  Run: `git add systems/platform/web/lib/skills/schema.ts systems/platform/web/lib/skills/validator.ts systems/platform/web/lib/skills/archive.ts systems/platform/web/lib/skills/exporter.ts systems/platform/web/lib/skills/import.ts systems/platform/web/lib/skills/service.ts 'systems/platform/web/app/(management)/platform/skills/[skillId]/download/route.ts' systems/platform/web/tests/unit/skill-openai-package-contract.test.ts systems/platform/web/tests/unit/skill-package-validator.test.ts systems/platform/web/tests/unit/skill-exporter.test.ts systems/platform/web/tests/unit/skill-import.test.ts && git commit -m "feat: enforce openai skill package contract"`

### Task 6: Install the Skill Creator toolkit and fix the browser import boundary

**Files:**
- Modify: `systems/platform/web/Dockerfile`
- Create: `systems/platform/web/lib/skills/editor-state.server.ts`
- Modify: `systems/platform/web/lib/skills/editor-state.ts`
- Modify: `systems/platform/web/app/(management)/platform/skills/actions.ts`
- Modify: `systems/platform/web/app/(management)/platform/skills/new/page.tsx`
- Create: `systems/platform/web/tests/unit/skill-editor-client-boundary.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-editor-state.test.ts`
- Modify: `systems/platform/web/tests/unit/docker-runtime.test.ts`

**Interfaces:**
- `editor-state.ts` remains client-safe and exports reducer/projection functions only.
- `editor-state.server.ts` is `server-only` and exports `createInitialSkillStudioState`, whose scaffold is produced by the toolkit initializer and includes `agents/openai.yaml`.
- The image contains `/opt/creator-skill-toolkit/scripts/{init_skill.py,generate_openai_yaml.py,quick_validate.py}` read-only in the creator runtime.

- [ ] **Step 1: Write the failing browser-boundary test.** Assert the client editor module has no `node:crypto`/`node:` import and that the new server module contains the checksum factory.
- [ ] **Step 2: Run the test to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-editor-client-boundary.test.ts`

  Expected: FAIL because `editor-state.ts` currently imports `node:crypto` transitively.
- [ ] **Step 3: Write failing toolkit/runtime assertions.** Assert Dockerfile copies the toolkit and that the initial scaffold contains both required files.
- [ ] **Step 4: Run runtime tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/docker-runtime.test.ts tests/unit/skill-editor-state.test.ts`

  Expected: FAIL because toolkit and server/client split are absent.
- [ ] **Step 5: Implement the split and image resource.** Move only the checksum-dependent factory to `editor-state.server.ts`, update all server imports, and copy the toolkit into both development and production creator runtime roots without copying app secrets.
- [ ] **Step 6: Run focused tests and a browser bundle check.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-editor-client-boundary.test.ts tests/unit/docker-runtime.test.ts tests/unit/skill-editor-state.test.ts && npm --workspace @gemastik/platform-web run typecheck`

  Expected: PASS with no `node:crypto` browser import and no type errors.
- [ ] **Step 7: Commit the runtime and bundle fix.**

  Run: `git add systems/platform/web/Dockerfile systems/platform/web/lib/skills/editor-state.server.ts systems/platform/web/lib/skills/editor-state.ts 'systems/platform/web/app/(management)/platform/skills/actions.ts' 'systems/platform/web/app/(management)/platform/skills/new/page.tsx' systems/platform/web/tests/unit/skill-editor-client-boundary.test.ts systems/platform/web/tests/unit/skill-editor-state.test.ts systems/platform/web/tests/unit/docker-runtime.test.ts && git commit -m "fix: isolate creator server state and toolkit runtime"`

### Task 7: Update workflow migration, limits, environment, and static verifiers

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260816100000_skill_creator_agents_sdk_workflow.sql`
- Modify: `systems/platform/web/lib/skill-creator/workspace-contracts.ts`
- Modify: `systems/platform/web/scripts/verify-agents-sdk-cutover.mjs`
- Modify: `systems/platform/web/scripts/verify-skill-creator.mjs`
- Modify: `.env.example`
- Modify: `systems/platform/.env.example`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/web/lib/mcp/crypto.ts`
- Modify: `docs/operations/skill-creator.md`
- Modify: `docs/operations/monorepo-compose.md`
- Modify: `docs/operations/agents-sdk-gov-agent.md`
- Create: `systems/platform/web/tests/unit/skill-creator-agents-sdk-cutover.test.ts`

**Interfaces:**
- The new workflow revision is published/forced as `skill_creator_workflow` and documents all eight typed tools while preserving shell-only filesystem authority.
- `CREATOR_WORKSPACE_LIMITS` has `maxPackageBytes = 100 MiB`, `maxFileBytes = 25 MiB`, `maxFiles = 500`, and the existing operation/shell ceilings.
- Verifiers assert Agent/tool/run/Session usage, absence of `aiGateway.toolTurn`, AI-plane URL requirements, required toolkit, no stale vault key, corrected E2E paths, and no retired workflow references.

- [ ] **Step 1: Write failing migration/verifier tests.** Assert the new migration contains the full tool catalog and forced active revision, verifiers find the new runner/factory/session, and stale `GOV_AGENT_VAULT_KEY` references fail the scan.
- [ ] **Step 2: Run the tests to verify RED.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-agents-sdk-cutover.test.ts`

  Expected: FAIL because the migration, verifier rules, and cleanup are absent.
- [ ] **Step 3: Implement the migration and shared limits.** Keep old revisions immutable, create the new default workflow package with `SKILL.md` + `agents/openai.yaml`, and update workspace schema/body limits consistently.
- [ ] **Step 4: Remove stale vault configuration and correct verifiers.** Use only `MCP_CREDENTIAL_KEY_BASE64`, resolve E2E paths from `WEB`, and scan Creator runtime for custom loop/model imports.
- [ ] **Step 5: Update Compose/docs.** Keep `OLLAMA_BASE_URL=http://ai-plane-tunnel:11434`, add readiness/model/toolkit checks, set the local active root `.env` flag to true only during rollout, and document no fixture in live acceptance.
- [ ] **Step 6: Run migration/verifier tests to verify GREEN.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-agents-sdk-cutover.test.ts && node systems/platform/web/scripts/verify-agents-sdk-cutover.mjs`

  Expected: PASS; if the existing repo-wide stale references are found, remove only the documented legacy Creator/vault references and rerun.
- [ ] **Step 7: Commit migration, configuration, and verifier changes.**

  Run: `git add systems/platform/web/supabase/migrations/20260816100000_skill_creator_agents_sdk_workflow.sql systems/platform/web/lib/skill-creator/workspace-contracts.ts systems/platform/web/scripts/verify-agents-sdk-cutover.mjs systems/platform/web/scripts/verify-skill-creator.mjs .env.example systems/platform/.env.example systems/platform/compose.yml systems/platform/web/lib/mcp/crypto.ts docs/operations/skill-creator.md docs/operations/monorepo-compose.md docs/operations/agents-sdk-gov-agent.md systems/platform/web/tests/unit/skill-creator-agents-sdk-cutover.test.ts && git commit -m "chore: cut over creator workflow and ai plane config"`

### Task 8: Add live Playwright seed, test plan, and acceptance evidence runner

**Files:**
- Create: `systems/platform/web/playwright.live.config.ts`
- Create: `systems/platform/web/tests/e2e/skill-creator-ai-plane-seed.spec.ts`
- Create: `systems/platform/web/tests/e2e/skill-creator-ai-plane-live.spec.ts`
- Create: `systems/platform/web/specs/skill-creator-ai-plane.plan.md`
- Create: `docs/quality/ai-skill-creator-agents-sdk-acceptance.md`
- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/web/scripts/verify-skill-creator.mjs`

**Interfaces:**
- `playwright.live.config.ts` targets the already-running aggregate `platform-web`, has no `webServer` model fixture, and uses the existing confirmed development auth fixture without intercepting model/Creator routes.
- The seed test only authenticates and navigates to `/platform/skills/new`; every scenario is driven with `playwright-cli` from the attached debug session.
- The live test and evidence runner save trace/snapshot/download/validator outputs under a caller-provided ignored artifact directory.

- [ ] **Step 1: Write the user-level plan file.** Include independent seed-based scenarios for happy create/save/publish/download, reload persistence, validation failure, provider unavailable safe failure, and cleanup. Each scenario has observable `expect` outcomes and one test file name.
- [ ] **Step 2: Run the plan preflight to verify RED.**

  Run: `test -f systems/platform/web/playwright.config.ts && npx --no-install playwright --version && test ! -f systems/platform/web/playwright.live.config.ts`

  Expected: the last assertion succeeds because the live config is not yet implemented.
- [ ] **Step 3: Implement the live config and seed.** Disable the `webServer` fixture list, use `baseURL = http://localhost:3000`, and keep the seed test free of route mocks.
- [ ] **Step 4: Implement the live scenario and evidence hooks.** Use stable role/test-id locators, wait on visible activity/validation/publish outcomes rather than sleeps, collect browser console/request status, save the download, and expose a CLI-compatible `run-code` path for the exact same assertions.
- [ ] **Step 5: Add the verification command.** Make `verify:skill-creator-live` check Compose/model/LightRAG/Bubblewrap prerequisites, launch the seed in `--debug=cli` mode, print the attach command, and fail closed if the fixture server or non-AI-plane URL is detected.
- [ ] **Step 6: Run static E2E tests to verify GREEN.**

  Run: `npx playwright test systems/platform/web/tests/e2e/skill-creator-ai-plane-live.spec.ts --config=systems/platform/web/playwright.live.config.ts --project=desktop-chromium --list`

  Expected: the live scenario is discovered without starting `creator-model-server.ts`.
- [ ] **Step 7: Commit the live acceptance harness.**

  Run: `git add systems/platform/web/playwright.live.config.ts systems/platform/web/tests/e2e/skill-creator-ai-plane-seed.spec.ts systems/platform/web/tests/e2e/skill-creator-ai-plane-live.spec.ts systems/platform/web/specs/skill-creator-ai-plane.plan.md docs/quality/ai-skill-creator-agents-sdk-acceptance.md systems/platform/web/package.json systems/platform/web/scripts/verify-skill-creator.mjs && git commit -m "test: add live creator ai plane acceptance"`

### Task 9: Run full verification, forward-test the generated Skill, and finish

**Files:**
- Modify: `docs/quality/ai-skill-creator-agents-sdk-acceptance.md`
- Modify: `docs/operations/skill-creator.md`
- Modify: `docs/operations/monorepo-compose.md`
- Create: ignored local artifacts under `artifacts/skill-creator-ai-plane/`

- [ ] **Step 1: Run focused unit/component verification.**

  Run: `npm --workspace @gemastik/platform-web test -- tests/unit/skill-creator-*.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-exporter.test.ts tests/unit/skill-import.test.ts tests/unit/skill-editor-state.test.ts`

  Expected: PASS with zero failures.
- [ ] **Step 2: Run integration shell/session verification.**

  Run: `npm --workspace @gemastik/platform-web run test:integration -- tests/integration/skill-creator-shell-isolation.test.ts tests/integration/skill-creator-workspace-session.test.ts tests/integration/skill-creator-lifecycle.test.ts`

  Expected: PASS or an explicitly recorded environment skip; no silent skip for the live gate.
- [ ] **Step 3: Run typecheck, lint, build, and static verifiers.**

  Run: `npm --workspace @gemastik/platform-web run typecheck && npm --workspace @gemastik/platform-web run lint && npm --workspace @gemastik/platform-web run build && npm --workspace @gemastik/platform-web run verify:skill-creator && node systems/platform/web/scripts/verify-agents-sdk-cutover.mjs`

  Expected: typecheck/build/verifiers exit 0; lint may retain pre-existing warnings but must have zero errors.
- [ ] **Step 4: Prepare the real AI-plane environment.** Confirm aggregate Compose, `ai-plane-tunnel`, `gemma4:26b`, LightRAG `/ready`, `SKILL_CREATOR_ENABLED=true`, development Supabase target, and Bubblewrap/toolkit prerequisites. Do not start the fixture model server.
- [ ] **Step 5: Execute the hard browser gate with `playwright-cli`.**

  Run in one terminal: `PLAYWRIGHT_HTML_OPEN=never npx playwright test systems/platform/web/tests/e2e/skill-creator-ai-plane-seed.spec.ts --config=systems/platform/web/playwright.live.config.ts --debug=cli`

  In the attached CLI session run: `resume`, `snapshot`, `tracing-start`, the complete create → clarify → validate → save → publish → reload → download journey, `console`, `requests`, and `tracing-stop`. Save snapshots at initial/ready/validated/saved/published states.

  Expected: visible AI activity completes through the real AI plane, no unexpected console/request errors occur, the ZIP downloads, and the browser flow does not use a route mock.
- [ ] **Step 6: Validate the downloaded artifact.** Extract the ZIP to a temporary directory, assert one top-level folder/name match, run `/opt/creator-skill-toolkit/scripts/quick_validate.py <skill-folder>` (or the identical image-mounted path), and compare the package checksum with the saved revision.
- [ ] **Step 7: Run two forward tests.** Use temporary workspaces and fresh evaluator prompts: one minimal Skill with no resources and one Skill with a necessary script/reference. Record evaluator outcomes and any prompt/metadata revisions without publishing.
- [ ] **Step 8: Update acceptance evidence and commit.** Record commands, timestamps, commit SHA, safe AI-plane readiness assertions, trace/snapshot/download checksums, validator output, fixture cleanup IDs, and any explicitly skipped host-only tests.

  Run: `git add docs/quality/ai-skill-creator-agents-sdk-acceptance.md docs/operations/skill-creator.md docs/operations/monorepo-compose.md && git commit -m "docs: record skill creator ai plane acceptance"`
- [ ] **Step 9: Verify repository state before completion.**

  Run: `git status --short && git log -5 --oneline`

  Expected: only intentional commits/changes are present, no untracked secrets or binary acceptance artifacts are staged, and the final live acceptance record points to the actual trace/ZIP/checksum evidence.
