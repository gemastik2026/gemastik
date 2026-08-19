# Gov Agent Agent Skills Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Gov Agent consume standard Agent Skills packages through metadata-only discovery, explicit/model-driven activation, on-demand resources, and durable activation state.

**Architecture:** Keep the live agent loader responsible for scope-filtered Skill metadata and immutable resource manifests. Add a server-only runtime registry and two dynamic SDK tools, with active Skill bodies compiled only after activation. Extend the existing workflow snapshot and atomic boundary RPC with a separate activation-state JSON object, while compatibility parsing remains isolated from canonical Skill Studio validation.

**Tech Stack:** Next.js 16, TypeScript 6, `@openai/agents`, Supabase/Postgres migrations, `yaml`, Vitest, Playwright, and `playwright-cli`.

## Global Constraints

- Tier 1 contains only Skill `name` and `description`; no Skill body, field metadata, MCP bindings, document policy, or resource content.
- Tier 2 returns the activated body plus live runtime metadata and a resource manifest; it never eagerly reads bundled resources.
- Tier 3 reads only an active Skill's exact manifest path after scope, size, and SHA-256 verification.
- `SKILL.md` is the only required package file; `agents/openai.yaml` is optional.
- Canonical names are at most 64 lowercase alphanumeric/hyphen characters; compatibility imports may retain a safe noncanonical name up to the database 120-character boundary with diagnostics.
- `description` is nonempty and at most 1,024 characters; the database constraint must match.
- `SKILL.md` body warnings begin above 500 lines or 20,000 characters; Gov Agent excludes instruction bodies above 64 KiB from its runtime catalog.
- Scripts are readable as source only; no Skill content grants tools or bypasses approval.
- Activation state is capped at 32 unique Skill IDs and stores no content, storage key, credentials, or citizen data.
- Existing path, archive, checksum, binary-origin, attachment, MCP, approval, NIK-redaction, and owner-scope security behavior remains intact.
- All new production behavior has a failing test observed before implementation and a fresh passing verification after implementation.
- Browser acceptance uses synthetic data, sanitizes evidence, and drives the app through a Playwright seed attached with `playwright-cli`.

---

## Task 1: Establish implementation baseline and plan verification

**Files:**
- Modify: `docs/superpowers/plans/2026-08-19-gov-agent-agent-skills-support.md`
- Inspect: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Inspect: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Inspect: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Inspect: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Inspect: `systems/platform/web/lib/gov-agent/repository.ts`
- Inspect: `systems/platform/web/lib/skills/{skill-md,validator,import,schema}.ts`

**Interfaces:**
- Consumes: approved design at `docs/superpowers/specs/2026-08-19-gov-agent-agent-skills-support-design.md`.
- Produces: task checklist and a clean baseline for each focused test command.

- [ ] **Step 1: Verify the worktree and existing test commands**

  Run:

  ```bash
  git status --short
  cd systems/platform/web && npx vitest run tests/unit/skill-md.test.ts tests/unit/skill-package-validator.test.ts tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts
  ```

  Expected: the worktree contains only the approved design/plan changes and the focused baseline tests complete with their existing status recorded.

- [ ] **Step 2: Verify Playwright availability before authoring browser tests**

  Run:

  ```bash
  cd systems/platform/web && test -f playwright.config.ts && npx --no-install playwright --version && npx --no-install playwright-cli --version
  ```

  Expected: Playwright and the CLI are installed; if the CLI binary is unavailable, use `npx --no-install playwright-cli` for every CLI command.

- [ ] **Step 3: Commit the implementation plan**

  ```bash
  git add docs/superpowers/plans/2026-08-19-gov-agent-agent-skills-support.md
  git commit -m "docs: plan gov agent agent skills support"
  ```

## Task 2: Add compatibility parsing for standard `SKILL.md` packages

**Files:**
- Modify: `systems/platform/web/lib/skills/schema.ts`
- Modify: `systems/platform/web/lib/skills/skill-md.ts`
- Modify: `systems/platform/web/lib/skills/validator.ts`
- Modify: `systems/platform/web/lib/skills/import.ts`
- Modify: `systems/platform/web/lib/skills/archive.ts`
- Test: `systems/platform/web/tests/unit/skill-md.test.ts`
- Test: `systems/platform/web/tests/unit/skill-package-validator.test.ts`
- Test: `systems/platform/web/tests/unit/skill-import.test.ts`

**Interfaces:**
- Consumes: existing `SkillMarkdownDocument`, `SkillValidationResult`, and `SkillPackage` types.
- Produces: `parseCompatibleSkillMarkdown(markdown, parentDirectory?)`, compatibility diagnostics, optional OpenAI metadata validation, and a 1,024-character description schema.

- [ ] **Step 1: Write failing parser tests**

  Add tests that assert:

  ```ts
  expect(parseCompatibleSkillMarkdown(`---\nname: standard-skill\ndescription: Works for PDFs.\n---\n# Instructions`)).toMatchObject({
    document: { frontmatter: { name: "standard-skill", description: "Works for PDFs." } },
    warnings: [],
  });
  expect(parseCompatibleSkillMarkdown(`---\nname: long-name\ndescription: ${"x".repeat(1024)}\n---\nbody`).document.frontmatter.description).toHaveLength(1024);
  expect(parseCompatibleSkillMarkdown(`---\nname: foreign-name\ndescription: Use this skill when: handling PDFs\n---\nbody`).warnings).toContainEqual(expect.objectContaining({ code: "FRONTMATTER_RECOVERED" }));
  expect(() => parseCompatibleSkillMarkdown("---\nname: [\n---\nbody")).toThrow();
  ```

  Add validator/import tests that a package with only `SKILL.md` returns `valid` or `warning`, while an invalid path, checksum, binary entrypoint, empty description, or duplicate path remains rejected. Add a test that `agents/openai.yaml`, when present, is still checked.

- [ ] **Step 2: Run the parser tests and verify the expected red failures**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/skill-md.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-import.test.ts
  ```

  Expected: the new tests fail because the compatibility parser and optional OpenAI metadata behavior do not exist yet; no failure is accepted as a syntax/setup error.

- [ ] **Step 3: Implement schemas and compatibility diagnostics**

  Add separate canonical and compatibility metadata validation. Keep canonical serialization on `skillNameSchema`, change `skillDescriptionSchema` to `.max(1024)`, and define diagnostics for name length/characters, parent-directory mismatch, recovered YAML, optional-field shape, and body advisory limits. Preserve all parsed frontmatter fields.

- [ ] **Step 4: Implement narrow YAML recovery**

  In `skill-md.ts`, add `parseCompatibleSkillMarkdown` that first uses `yaml.parseDocument` exactly as the strict parser does. On a YAML error, rewrite only a top-level known scalar line matching `^([A-Za-z][A-Za-z0-9_-]*):\s+(.+:.+)$` into a block scalar, retry once, and return a `FRONTMATTER_RECOVERED` warning. Never rewrite collections, indentation, duplicate keys, or ambiguous syntax.

- [ ] **Step 5: Make `agents/openai.yaml` optional in package validation**

  In `validatePackageFilesWithBytes`, validate the OpenAI file only if it exists. Keep its UTF-8 and schema checks when present. Add body advisory warnings at 500 lines or 20,000 characters, but do not use the old six-thousand-character instruction schema as a hard rejection. Keep every archive/path/checksum/binary-origin limit unchanged.

- [ ] **Step 6: Run focused parser tests to green and refactor**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/skill-md.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-import.test.ts
  ```

  Expected: all focused parser/import tests pass with no warnings other than assertions that intentionally exercise diagnostics. Refactor only after green.

## Task 3: Load immutable resource manifests into the live Skill projection

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Modify: `systems/platform/web/lib/skills/types.ts`
- Create: `systems/platform/web/lib/gov-agent/skill-resource-repository.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-live-agent.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-skill-resource-repository.test.ts`

**Interfaces:**
- Consumes: published `skills.package_revision_id`, `skill_package_files`, existing Supabase admin client, and `LiveGovAgent` scope filtering.
- Produces: `LiveGovAgent.skills[].resources`, `compatibility`, `sortOrder`, and a checked `readSkillResource` repository function.

- [ ] **Step 1: Write failing manifest and reader tests**

  Add a live-agent fixture that returns a published Skill revision with `SKILL.md`, `references/alur.md`, and `scripts/check.py`. Assert the live projection includes only manifest metadata and never a storage key or bytes. Add reader tests for exact path success, text slicing, checksum mismatch, traversal, inactive Skill, unsupported binary, and allowed image MIME.

- [ ] **Step 2: Run tests and verify red**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-live-agent.test.ts tests/unit/gov-agent-skill-resource-repository.test.ts
  ```

  Expected: failures identify missing resource projection/reader behavior rather than test setup issues.

- [ ] **Step 3: Extend the live resource query**

  Add a scoped query for active package revisions and `skill_package_files` fields `path`, `mime_type`, `byte_size`, `checksum`, `is_text`, and `storage_key`. Map resources by revision ID, exclude `SKILL.md` from the model manifest, and retain storage keys only in a server-side reader map.

- [ ] **Step 4: Implement the checked resource repository**

  Implement:

  ```ts
  export type SkillResourceReadInput = {
    skillId: string;
    revisionId: string;
    path: string;
    offset: number;
    limit: number;
  };

  export type SkillResourceReadResult =
    | { kind: "text"; path: string; mimeType: string; offset: number; nextOffset: number; end: boolean; text: string }
    | { kind: "image"; path: string; mimeType: "image/jpeg" | "image/png" | "image/webp"; dataUrl: string }
    | { kind: "metadata"; path: string; mimeType: string; byteSize: number; reason: "unsupported_binary" };
  ```

  Normalize and reject absolute paths, backslashes, NUL, empty segments, dot segments, and traversal before object access. Verify byte size and SHA-256 against the manifest. Slice verified UTF-8 text at a bounded 32,768 code-unit limit; return image data only under the ten-MiB image limit.

- [ ] **Step 5: Run reader tests to green**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-live-agent.test.ts tests/unit/gov-agent-skill-resource-repository.test.ts
  ```

## Task 4: Build the runtime registry and activation state primitives

**Files:**
- Create: `systems/platform/web/lib/gov-agent/skill-runtime.ts`
- Create: `systems/platform/web/tests/unit/gov-agent-skill-runtime.test.ts`
- Modify: `systems/platform/web/lib/gov-agent/live-agent.ts`

**Interfaces:**
- Consumes: live Skill entries and checked resource reader from Task 3.
- Produces: `SkillActivationState`, registry/catalog entries, collision diagnostics, explicit mention parsing, reconciliation, wrapper formatting, and runtime body-size filtering.

  Define the runtime boundary types in `skill-runtime.ts`:

  ```ts
  export type RuntimeSkillResource = {
    path: string;
    mimeType: string;
    byteSize: number;
    checksum: string;
    isText: boolean;
  };

  export type RuntimeSkillCatalogEntry = {
    skillId: string;
    name: string;
    description: string;
    ownerScope: "platform" | "institution";
    institutionId: string | null;
    revisionId: string;
    instructions: string;
    compatibility: string | null;
    resources: RuntimeSkillResource[];
    runtimeMetadata: LiveGovAgent["skills"][number]["runtimeMetadata"];
    fields: LiveGovAgent["skills"][number]["fields"];
    sortOrder: number;
  };

  export type SkillRuntimeDiagnostic = {
    code: string;
    skillId: string | null;
    revisionId: string | null;
    name: string | null;
    message: string;
  };

  export type ActivationResult =
    | { kind: "activated"; entry: RuntimeSkillCatalogEntry; wrapper: string }
    | { kind: "already_active"; skillId: string; revisionId: string }
    | { kind: "unavailable"; message: string };
  ```

- [ ] **Step 1: Write failing registry tests**

  Cover institution-over-platform collision, sort/UUID tie-breaks, omitted catalog for no usable Skills, 64-KiB exclusion, active revision replacement, withdrawn Skill removal, 32-Skill cap, exact leading `$name`/`/name` parsing, and wrapper output that contains runtime metadata plus resource manifest but not storage keys.

- [ ] **Step 2: Run tests and verify red**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-skill-runtime.test.ts
  ```

- [ ] **Step 3: Implement registry types and deterministic filtering**

  Define:

  ```ts
  export type SkillActivationState = {
    schemaVersion: 1;
    activations: Array<{ skillId: string; revisionId: string; activatedAtVersion: number }>;
  };

  export type GovSkillRegistry = {
    catalog: ReadonlyArray<RuntimeSkillCatalogEntry>;
    diagnostics: ReadonlyArray<SkillRuntimeDiagnostic>;
    active: ReadonlyArray<RuntimeSkillCatalogEntry>;
    activate(name: string, conversationVersion: number): ActivationResult;
    reconcile(state: SkillActivationState, conversationVersion: number): SkillActivationState;
  };
  ```

  Filter unavailable bodies before building the catalog, resolve collisions, and keep the chosen entry's fields/capabilities/document policies attached for Tier 2.

- [ ] **Step 4: Implement explicit mention and structured wrappers**

  Parse only the first non-whitespace token against `/^[$/]([a-z0-9]+(?:-[a-z0-9]+)*)$/`. Return the original message plus an activation request when the canonical name exists. Format `<skill_content>` with body, compatibility, runtime capabilities, manifest, and the synthetic `skill://skillId@revisionId/` root.

- [ ] **Step 5: Run registry tests to green**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-skill-runtime.test.ts
  ```

## Task 5: Replace eager prompt Skill bodies with catalog and active wrappers

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

**Interfaces:**
- Consumes: registry catalog/active entries from Task 4.
- Produces: `compileGovAgentInstructions(live, skillRuntime?)` with Tier 1 catalog and active Tier 2 wrappers.

- [ ] **Step 1: Change tests first**

  Add assertions that the initial prompt contains Skill names/descriptions but not `skill.instructions`, field keys, runtime tool bindings, document policy, or resource paths. Add an active-state fixture and assert its body/runtime metadata appears after the catalog. Retain existing global attachment, provenance, and tool discipline assertions.

- [ ] **Step 2: Run the instruction tests and verify red**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-agent-instructions.test.ts
  ```

- [ ] **Step 3: Refactor the Skill section**

  Move the existing per-Skill rendering from the catalog loop into registry wrapper formatting. Render only:

  ```text
  ## AVAILABLE SKILLS
  <available_skills>
    <skill><name>skill-name</name><description>Skill description</description></skill>
  </available_skills>
  Use activate_skill when a request matches a description.
  ```

  Append active wrappers before `## DISIPLIN EKSEKUSI TOOL`, and omit both the catalog and activation guidance when the catalog is empty.

- [ ] **Step 4: Run tests to green**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-agent-instructions.test.ts
  ```

## Task 6: Add dynamic activation and resource tools to the Agent factory

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/stream-mapper.ts`
- Modify: `systems/platform/web/lib/gov-agent/tool-names.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- Consumes: registry from Task 4, checked reader from Task 3, current gate/control flow.
- Produces: `activate_skill` and `read_skill_resource` SDK tools, activation events, and in-memory state updates for one run.

- [ ] **Step 1: Write failing factory tests**

  Assert that a nonempty catalog registers both Skill tools, an empty catalog registers neither, the activation schema rejects unknown names, activation returns a structured wrapper and deduplicates the same revision, resource reads work after activation in the same run, inactive resource reads fail closed, and existing MCP allow-list/parallel-call settings remain unchanged.

- [ ] **Step 2: Run tests and verify red**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts
  ```

- [ ] **Step 3: Add activation control to factory dependencies**

  Add an `activeSkills` mutable reference and a `skillResourceReader` dependency to `AgentFactoryDeps`. The factory registers `read_skill_resource` whenever any catalog Skill has resources, but its executor checks the mutable active-state reference. Use all resource-owning catalog names in the schema so a model can activate and read in one run.

- [ ] **Step 4: Implement tool execution**

  `activate_skill` calls registry activation, emits tool status, updates the state reference, and returns the wrapper. A repeated revision returns `Skill already active; continue using its instructions.` `read_skill_resource` validates active identity, invokes the checked reader, and returns text/image/metadata content in the SDK-supported result shape.

- [ ] **Step 5: Map safe tool events**

  Add the two tool names to model/stream name conversion and ensure generic SDK tool-call events emit only tool names/status, never Skill body/resource contents. Existing status and attachment mappings must remain unchanged.

- [ ] **Step 6: Run factory and turn-runner tests to green**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts
  ```

## Task 7: Persist and reconcile activation state through the workflow boundary

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/lib/gov-agent/repository.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Create: `systems/platform/web/supabase/migrations/20260819120000_gov_agent_skill_activation_state.sql`
- Test: `systems/platform/web/tests/unit/gov-agent-repository-snapshot.test.ts`
- Test: `systems/platform/web/tests/integration/gov-agent-conversation-start.test.ts`
- Test: `systems/platform/web/tests/integration/gov-agent-repository.test.ts`
- Test: `systems/platform/web/tests/integration/migration-contract.test.ts`

**Interfaces:**
- Consumes: `SkillActivationState` and registry reconciliation from Task 4, turn activation changes from Task 6.
- Produces: snapshot read/write support and an atomic `commit_agent_workflow_boundary(uuid, uuid, integer, text, jsonb, text, jsonb, jsonb, text, text, jsonb, uuid)` RPC signature.

- [ ] **Step 1: Write failing snapshot and RPC contract tests**

  Add a snapshot test that missing `skill_state` becomes `{ schemaVersion: 1, activations: [] }`, invalid schema throws `SNAPSHOT_INVALID`, and valid state round-trips. Add migration assertions for the new column, the 1,024-character description check, the new RPC parameter, `attachment_ids` in message records, and the service-role grant.

- [ ] **Step 2: Run tests and verify red**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-repository-snapshot.test.ts tests/integration/migration-contract.test.ts
  ```

- [ ] **Step 3: Add and validate the activation-state schema**

  Add a strict Zod schema with `schemaVersion: z.literal(1)`, at most 32 activation records, UUID skill/revision IDs, and nonnegative `activatedAtVersion`. Include it in `StoredSnapshot` and `TurnBoundary`.

- [ ] **Step 4: Extend the migration and atomic RPC**

  Add `skill_state jsonb not null default '{"schemaVersion":1,"activations":[]}'` to `agent_workflow_snapshots`, change the `skills.description` check to 1,024, and replace the old function signature with `p_skill_state jsonb`. The function must validate the running turn, lock the conversation, insert messages including `attachment_ids`, upsert `gate_state`, `run_state`, and `skill_state`, update the conversation, and insert the event in one transaction. Keep the service-role-only grant.

- [ ] **Step 5: Make repository calls use the RPC**

  Change `loadSnapshot` to select/parse `skill_state`. Change `commitBoundary` to validate the local state then call `this.client.rpc("commit_agent_workflow_boundary", { conversation_id, turn_id, expected_version, state, gate_state, run_state, skill_state, messages, event_type, event_outcome, event_metadata, correlation_id })`. Preserve the existing fallback only for reads against pre-cutover snapshots; new writes must fail rather than silently drop activation state.

- [ ] **Step 6: Thread state through service and turn runner**

  Load `storedSnapshot.skillState`, reconcile it against the live registry before building the Agent, perform explicit leading-token activation before the run, pass the mutable state reference into the factory, and return it in `TurnBoundary`. Pass `boundary.skillState` to `commitBoundary` in both normal and aborted-boundary paths.

- [ ] **Step 7: Run persistence tests to green**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-repository-snapshot.test.ts tests/integration/gov-agent-conversation-start.test.ts tests/integration/gov-agent-repository.test.ts tests/integration/migration-contract.test.ts
  ```

## Task 8: Wire resource reading and runtime diagnostics into production service

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/live-agent.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/errors.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Test: `systems/platform/web/tests/integration/gov-agent-agents-sdk.test.ts`

**Interfaces:**
- Consumes: checked resource reader and activation state from Tasks 3, 4, 6, and 7.
- Produces: service dependency wiring, safe runtime error mapping, and unchanged existing service behavior.

- [ ] **Step 1: Write failing service wiring tests**

  Assert `runTurn` passes the live resource reader, current skill state, and activation updates into `runGovAgentTurn`; assert a withdrawn Skill's resource error maps to a safe non-retryable internal response without leaking path/storage details.

- [ ] **Step 2: Run tests and verify red**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-service.test.ts tests/integration/gov-agent-agents-sdk.test.ts
  ```

- [ ] **Step 3: Wire production dependencies and errors**

  Construct the checked reader from the live resource manifest and repository object downloader. Map activation/resource failures to existing safe stream error boundaries where they are surfaced; keep tool-facing messages bounded and Indonesian, and keep raw diagnostics server-side.

- [ ] **Step 4: Run focused service tests to green**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/gov-agent-service.test.ts tests/integration/gov-agent-agents-sdk.test.ts
  ```

## Task 9: Add Playwright CLI plan, seed, and browser acceptance coverage

**Files:**
- Create: `systems/platform/web/tests/e2e/specs/gov-agent-skill-progressive-disclosure.plan.md`
- Create: `systems/platform/web/tests/e2e/gov-agent-skill-progressive-disclosure.seed.spec.ts`
- Create: `systems/platform/web/tests/e2e/gov-agent-skill-progressive-disclosure.spec.ts`
- Inspect and modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts` to add the reusable Skill fixture used by the new browser scenarios
- Create: `docs/superpowers/evidence/2026-08-19-gov-agent-agent-skills-support/README.md`

**Interfaces:**
- Consumes: live browser app, existing platform fixture, published Skill management route, and Gov Agent stream events.
- Produces: independent user-level scenarios plus sanitized YAML/request/trace evidence.

- [ ] **Step 1: Write the browser plan before test code**

  The plan file must list independent scenarios with this seed and observable assertions: `skill-md-only-import`, `model-activation`, `irrelevant-no-activation`, `explicit-dollar-activation`, `resource-read`, `activation-deduplication`, `revision-refresh`, `unpublish-revocation`, `resource-denial`, and `mcp-regression`.

- [ ] **Step 2: Write a failing seed test**

  ```ts
  import { test } from "@playwright/test";

  test("seed Gov Agent progressive-disclosure workspace", async ({ page }) => {
    await page.goto("/");
  });
  ```

  Add the existing fixture login/cleanup required by the local stack, then run it with `--debug=cli` and attach using `playwright-cli attach` to confirm the dialog and Skills management surfaces.

- [ ] **Step 3: Explore with `playwright-cli` and capture generated locators**

  Run the seed through the test runner, not by opening the URL directly:

  ```bash
  cd systems/platform/web
  PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/gov-agent-skill-progressive-disclosure.seed.spec.ts --debug=cli
  # Set SESSION_NAME to the exact tw-* identifier printed by the runner.
  playwright-cli attach "$SESSION_NAME"
  playwright-cli resume
  playwright-cli snapshot
  ```

  Use semantic locators from the generated CLI output. Close the attached session and stop the debug runner before generating the next scenario.

- [ ] **Step 4: Write the failing browser scenarios**

  Use one independent `test` per scenario, fresh fixture state, synthetic Skill names such as `progressive-disclosure-<tag>`, and assertions on rendered messages plus observed NDJSON tool-status events. Do not inspect the system prompt or storage. Route only stable test endpoints when deterministic model output is required.

- [ ] **Step 5: Run the browser suite and capture failures**

  ```bash
  cd systems/platform/web && PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/gov-agent-skill-progressive-disclosure.spec.ts
  ```

- [ ] **Step 6: Heal failures through the CLI workflow**

  For each failing scenario, run that test with `--debug=cli`, attach, inspect `snapshot`, `console`, and `requests`, rehearse the corrected interaction, update the test/spec, and rerun only that scenario. Start tracing before reproducing the primary activation/resource flow and stop tracing afterward.

- [ ] **Step 7: Sanitize and save evidence**

  Save snapshots, sanitized request summaries, console output, and traces below `docs/superpowers/evidence/2026-08-19-gov-agent-agent-skills-support/`. Remove cookies, authorization, NIK, credentials, and file contents. The README maps each artifact to a scenario and command.

## Task 10: Run complete verification and update operational docs

**Files:**
- Modify: `docs/operations/agents-sdk-gov-agent.md`
- Modify: `systems/platform/README.md` if the run command is documented there
- Test: all existing unit, integration, acceptance, and Gov Agent E2E suites

**Interfaces:**
- Consumes: all implementation tasks and browser evidence.
- Produces: documented runtime behavior and a clean verified worktree.

- [ ] **Step 1: Run focused production tests**

  ```bash
  cd systems/platform/web && npx vitest run tests/unit/skill-md.test.ts tests/unit/skill-package-validator.test.ts tests/unit/skill-import.test.ts tests/unit/gov-agent-skill-runtime.test.ts tests/unit/gov-agent-skill-resource-repository.test.ts tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-repository-snapshot.test.ts tests/unit/gov-agent-service.test.ts
  ```

- [ ] **Step 2: Run integration and migration verification**

  ```bash
  cd systems/platform/web && npx vitest run --config vitest.integration.config.ts tests/integration/gov-agent-agents-sdk.test.ts tests/integration/gov-agent-conversation-start.test.ts tests/integration/gov-agent-repository.test.ts tests/integration/migration-contract.test.ts
  ```

- [ ] **Step 3: Run typecheck and lint**

  ```bash
  cd systems/platform/web && npm run typecheck && npm run lint
  ```

- [ ] **Step 4: Run the full unit/integration suite**

  ```bash
  cd systems/platform/web && npm test && npm run test:integration
  ```

- [ ] **Step 5: Run new and existing Gov Agent Playwright suites**

  ```bash
  cd systems/platform/web
  PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/gov-agent-skill-progressive-disclosure.spec.ts
  PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/gov-agent.spec.ts tests/e2e/gov-agent-attachments.spec.ts tests/e2e/gov-agent-ppid-attachments.spec.ts
  ```

- [ ] **Step 6: Update the runbook**

  Document the catalog/activation/resource lifecycle, package compatibility diagnostics, migration ordering, CLI evidence command, and the no-script-execution/`allowed-tools` security boundary.

- [ ] **Step 7: Verify the final worktree and commit implementation**

  ```bash
  git diff --check
  git status --short
  git diff --stat
  git add systems/platform/web docs/operations/agents-sdk-gov-agent.md docs/superpowers/evidence/2026-08-19-gov-agent-agent-skills-support
  git commit -m "feat: add progressive agent skills support to gov agent"
  ```

  Expected: all required commands have fresh exit-zero evidence, the worktree contains only scoped implementation/evidence/docs changes, and the commit includes no secrets or unsanitized browser artifacts.
