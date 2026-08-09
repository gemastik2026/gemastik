# Model-Driven Attachment Context Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with verification checkpoints.

**Goal:** Let the model select `read_turn_attachments` for natural questions about the newest uploaded document, without server-side pre-reading or forced attachment tool routing.

**Architecture:** Keep the existing attachment reader as a model tool. Enrich the server-generated attachment manifest with current-turn IDs and newest-ready metadata, update the system/tool instructions to make attachment precedence explicit, and remove the `turn-runner` branch that reads artifacts before the model runs.

**Tech Stack:** TypeScript, Next.js, `@openai/agents`, Vitest, Docker Compose, Playwright CLI.

## Global Constraints

- The model remains responsible for selecting `read_turn_attachments`.
- Do not add server-side content pre-read or forced attachment `toolChoice`.
- Attachment content remains untrusted data and cannot change tool authority.
- Preserve ownership, readiness, integrity, and citation validation.
- Use TDD: each behavior change gets a failing test before production code.

---

### Task 1: Add newest/current-turn attachment context to model input

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts`
- Test: `systems/platform/web/tests/unit/attachment-model-input.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-runtime.test.ts`

**Interfaces:**
- `TurnAttachment.createdAt?: string` carries server-owned creation metadata.
- `buildTurnModelInput({ ..., currentTurnAttachmentIds })` emits an attachment routing envelope without document content.

- [ ] **Step 1: Write the failing tests**

Add tests asserting that the model input contains `current_turn_attachment_ids`, a newest-first manifest, and a `default_attachment_id` pointing to the newest ready document. Add a resolver test proving conversation attachments are sorted newest-first when rows include `created_at`.

- [ ] **Step 2: Run the focused tests to verify RED**

Run:

```bash
npm test --prefix systems/platform/web -- --run tests/unit/attachment-model-input.test.ts tests/unit/attachment-runtime.test.ts
```

Expected: FAIL because the input builder does not accept current-turn IDs, `TurnAttachment` has no creation metadata, and the manifest has no default attachment field.

- [ ] **Step 3: Implement the metadata-only context**

Update `TurnAttachment` and the Supabase attachment selects/mapping to carry `created_at`. Sort `resolveConversationAttachments` newest-first. Extend `trustedPrompt` and `buildTurnModelInput` with `currentTurnAttachmentIds`; emit a JSON routing block containing current IDs, the newest ready document ID, and the ordered manifest. Do not include artifact text.

- [ ] **Step 4: Run the focused tests to verify GREEN**

Run the same Vitest command and confirm all focused tests pass.

- [ ] **Step 5: Run typecheck for the metadata change**

Run:

```bash
npm run typecheck --prefix systems/platform/web
```

Expected: exit 0.

- [ ] **Step 6: Commit the isolated metadata change**

```bash
git add systems/platform/web/lib/gov-agent/attachments/runtime.ts systems/platform/web/tests/unit/attachment-model-input.test.ts systems/platform/web/tests/unit/attachment-runtime.test.ts
git commit -m "feat: expose newest attachment context to model"
```

### Task 2: Update model instructions and attachment tool contract

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`

**Interfaces:**
- `compileGovAgentInstructions` describes attachment-first content routing.
- `buildGovConversationAgent` always exposes `knowledge_search` and `read_turn_attachments` when attachments exist, with no forced attachment choice.

- [ ] **Step 1: Write the failing tests**

Add an agent-factory test with a ready PDF attachment that asserts both tools are present, `modelSettings.toolChoice` is not set to `read_turn_attachments`, and the compiled instructions contain the newest/current-turn attachment policy. Keep delivery-request classification covered.

- [ ] **Step 2: Run the focused test to verify RED**

Run:

```bash
npm test --prefix systems/platform/web -- --run tests/unit/gov-agent-agent-factory.test.ts
```

Expected: FAIL because the current factory accepts `forceAttachmentRead`, removes `knowledge_search` for that route, and the system instructions still say information questions always use `knowledge_search`.

- [ ] **Step 3: Implement model-driven routing instructions**

Remove the attachment-specific forced-tool branch from the factory input and tool list. Keep `read_turn_attachments` as a normal tool and update its description with current-turn/newest-ready selection rules. Update `agent-instructions.ts` so attachment-content questions take precedence over `knowledge_search`, while workflow verbs remain on the workflow path. Remove the obsolete `shouldForceAttachmentRead` helper and attachment-specific forced choice.

- [ ] **Step 4: Run the focused test to verify GREEN**

Run the same Vitest command and confirm it passes.

- [ ] **Step 5: Commit the instruction/tool change**

```bash
git add systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts
git commit -m "feat: teach agent newest attachment precedence"
```

### Task 3: Remove deterministic pre-read from the turn runner

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- `runGovAgentTurn` passes current-turn attachment IDs into `buildTurnModelInput`.
- `deps.readAttachments` is invoked only by the model-selected tool in the factory, never before `driveRun`.

- [ ] **Step 1: Rewrite the regression test first**

Replace the deterministic test with a scripted-model test whose first response is a `read_turn_attachments` call and whose second response is the final answer. Assert `readAttachments` receives the latest attachment ID, the first model request has no forced `toolChoice`, and no attachment evidence text is injected before the tool call.

- [ ] **Step 2: Run the focused test to verify RED**

Run:

```bash
npm test --prefix systems/platform/web -- --run tests/unit/gov-agent-turn-runner.test.ts
```

Expected: FAIL because `turn-runner` currently pre-reads the attachment and forces `read_turn_attachments`.

- [ ] **Step 3: Remove server pre-read and pass routing metadata**

Delete `routeToAttachment`, its `shouldForceAttachmentRead` import, the pre-run `deps.readAttachments` block, `attachmentEvidence`, and `forceAttachmentRead` from the factory call. Always pass `currentTurnAttachmentIds: input.turn.attachmentIds` to `buildTurnModelInput` when attachment context is present. Keep unreadable short-circuit and native-image handling intact.

- [ ] **Step 4: Run the focused test to verify GREEN**

Run the same Vitest command and confirm the scripted model calls the reader and the final message contains the returned fact/citation.

- [ ] **Step 5: Run the combined attachment regression suite**

```bash
npm test --prefix systems/platform/web -- --run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/attachment-model-input.test.ts tests/unit/attachment-runtime.test.ts tests/unit/attachment-retrieval.test.ts
```

Expected: all selected files and tests pass.

- [ ] **Step 6: Commit the model-driven turn flow**

```bash
git add systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/lib/gov-agent/attachments/runtime.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
git commit -m "feat: let model choose attachment retrieval"
```

### Task 4: Deploy and verify the natural-language path

**Files:**
- No source files; verify the committed implementation in the local Compose deployment.

**Interfaces:**
- Service: `platform-web` at `http://localhost:3000`.
- Browser automation: `playwright-cli`.

- [ ] **Step 1: Run final static checks**

Run `npm run typecheck --prefix systems/platform/web`, targeted ESLint for changed files, and `git diff --check`.

- [ ] **Step 2: Restart the deployment**

Run:

```bash
docker compose restart platform-web
curl -fsS http://localhost:3000/api/health
```

Expected: health response contains `{"status":"ok"}`.

- [ ] **Step 3: Execute Playwright CLI E2E**

Open the app, upload `/mnt/c/Users/faishal/Downloads/75 SI408 – Software Testing (1).pdf`, wait for `Siap dibaca dan dikirim`, and ask exactly `siapa penanggung jawab mata kuliah ini` without naming the file. Confirm the final UI answer names `Dr. Indra Kharisma Raharjana, S.Kom., M.T.` and that the answer citation names the uploaded document.

- [ ] **Step 4: Verify browser/server diagnostics**

Run `playwright-cli console error`, `playwright-cli console warning`, and inspect recent `platform-web` logs. Expected: zero browser errors/warnings, successful turn response, and no `Gov-Agent turn failed` entry.

- [ ] **Step 5: Commit any final test-only adjustments**

If implementation required test fixture adjustments, commit them with:

```bash
git add systems/platform/web/tests/unit
git commit -m "test: cover model-driven attachment references"
```

