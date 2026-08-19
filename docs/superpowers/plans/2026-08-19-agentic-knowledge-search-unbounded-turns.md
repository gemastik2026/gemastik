# Agentic Knowledge Search and Unbounded Agent Turns Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with verification checkpoints.

**Goal:** Make Gov-Agent knowledge retrieval fully agentic, allow model-directed no-evidence retries, and remove the numeric SDK turn cap while preserving grounding and safety gates.

**Architecture:** Keep `knowledge_search` as a normal platform tool in the existing SDK Agent. Remove the text classifier and per-turn forced tool choice, return one neutral no-evidence status, and let the model decide whether to reformulate. Pass `maxTurns: null` and the request abort signal to every SDK run, including resumed states; all mutation and ownership gates remain deterministic.

**Tech Stack:** TypeScript, Next.js, OpenAI Agents SDK `@openai/agents` 0.14.x, Vitest, Playwright, `playwright-cli`.

## Global Constraints

- `knowledge_search` remains available and every agent uses `toolChoice: "auto"`.
- The exact no-evidence tool status is `Bukti dari sumber resmi belum ditemukan untuk query ini.`.
- No production code may classify citizen text or prohibit a subsequent knowledge search.
- Every Gov-Agent SDK `run` call passes `maxTurns: null` and the request `AbortSignal`.
- Grounding, citations, cancellation, dependency error handling, and deterministic mutation/security gates remain active.
- Automated tests run before the final browser journey, which uses `playwright-cli` against deterministic E2E fixtures.

---

### Task 1: Lock the agentic factory and no-evidence contract in tests

**Files:**
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

**Interfaces:**
- Consumes: current `buildGovConversationAgent`, `RunControl`, and live-agent test harness.
- Produces: failing assertions that make forced routing impossible and define the exact no-evidence status.

- [ ] **Step 1: Remove the classifier import and forced harness argument.**

Change the factory test import and helper so tests no longer reference `shouldForceKnowledgeSearch` or pass `forceKnowledgeSearch`:

```ts
import { buildGovConversationAgent, type RunControl } from "@/lib/gov-agent/agent-factory";

function harness() {
  // ...existing setup...
  const built = buildGovConversationAgent({
    // ...existing fields...
    deps: { /* existing dependencies */ },
  });
  return { events, control, built };
}
```

- [ ] **Step 2: Replace forced-routing assertions with one invariant.**

Replace the keyword table and forced-tool test with an assertion that representative informational, workflow, status, punctuation, and greeting inputs all build an auto-selecting agent. The test should also assert that no forced per-turn prose is present:

```ts
it.each([
  "jelaskan alur permohonan informasi",
  "apa persyaratan dokumen PPID?",
  "cek status permohonan saya",
  "halo",
])("keeps tool selection agentic for %s", (text) => {
  void text;
  const { built } = harness();
  expect(built.agent.modelSettings.toolChoice).toBe("auto");
  expect(String(built.agent.instructions)).not.toContain("Panggil tool knowledge_search sekarang");
});
```

- [ ] **Step 3: Change both empty-result tests to the exact status.**

For an empty `{ text: "", citations: [] }` result and a thrown `RETRIEVAL_EMPTY`, assert:

```ts
expect(result).toBe("Bukti dari sumber resmi belum ditemukan untuk query ini.");
expect(result).not.toMatch(/jangan.*knowledge_search lagi/i);
expect(result).not.toMatch(/fallback prompt/i);
expect(control.knowledgeAnswer).toEqual({ text: "", citations: [] });
```

Keep the existing successful `tool_status` assertion for `RETRIEVAL_EMPTY` and the assertion that no error event is emitted.

- [ ] **Step 4: Update prompt expectations without weakening grounding.**

In `gov-agent-agent-instructions.test.ts`, keep assertions for `knowledge_search`, citations, and prohibition on general-knowledge invention, and add:

```ts
expect(prompt).not.toContain("Jangan memanggil knowledge_search lagi");
```

- [ ] **Step 5: Run the focused tests and confirm the new assertions fail.**

Run:

```bash
npx vitest run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-agent-instructions.test.ts
```

Expected: FAIL because production code still exports/accepts forced routing and returns the old fallback prompt.

- [ ] **Step 6: Commit the red tests.**

```bash
git add systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts
git commit -m "test: require agentic knowledge selection"
```

### Task 2: Remove forced knowledge routing and return neutral no-evidence status

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

**Interfaces:**
- Consumes: failing factory and prompt tests from Task 1.
- Produces: `buildGovConversationAgent` with no `forceKnowledgeSearch` parameter and a reusable neutral no-evidence status constant.

- [ ] **Step 1: Delete the deterministic knowledge classifier.**

Remove `INFORMATION_REQUEST_PATTERN`, `INFORMATION_QUESTION_PATTERN`, `WORKFLOW_REQUEST_PATTERN`, their explanatory comment, and `shouldForceKnowledgeSearch` from `agent-factory.ts`.

- [ ] **Step 2: Remove the forced factory input and instruction branch.**

Delete `forceKnowledgeSearch?: boolean` from the input type, its destructuring default, `agentInstructions`, and the per-turn instruction block. Keep the shared compiled instructions and attachment capability instructions:

```ts
const instructions = [
  compileGovAgentInstructions(live),
  attachmentCapabilityInstructions(availableAttachments),
].join("\n\n");

const agent = new Agent({
  // ...existing fields...
  instructions,
  modelSettings: {
    temperature: 0,
    parallelToolCalls: false,
    toolChoice: "auto",
  },
});
```

- [ ] **Step 3: Replace the fallback prompt with the exact status.**

Rename the export in `agent-instructions.ts` and make its value a single line:

```ts
export const KNOWLEDGE_SEARCH_NO_EVIDENCE_STATUS =
  "Bukti dari sumber resmi belum ditemukan untuk query ini.";
```

Update both empty-result branches in `knowledgeSearch.execute` to return this constant. Leave `control.knowledgeAnswer`, citation emission, and `RETRIEVAL_EMPTY` success handling unchanged.

- [ ] **Step 4: Adjust shared grounding guidance.**

In the existing knowledge-search instruction section, remove the phrase that says to follow a fallback instruction that forbids another search. State instead that a no-evidence result may be followed by a materially different search when the model judges it useful; otherwise the model must explain the evidence limitation without inventing facts.

- [ ] **Step 5: Run the focused factory and instruction tests.**

Run:

```bash
npx vitest run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-agent-instructions.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit the factory change.**

```bash
git add systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts
git commit -m "feat: keep knowledge search agentic"
```

### Task 3: Remove turn-runner routing and make SDK runs unbounded and cancellable

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`
- Modify: `systems/platform/web/lib/gov-agent/evaluation.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- Consumes: `buildGovConversationAgent` without `forceKnowledgeSearch` and the neutral status from Task 2.
- Produces: `runGovAgentTurn` with no text-based routing and `maxTurns: null`, `signal` on every SDK run.

- [ ] **Step 1: Add a retrying scripted-model regression test.**

Replace the current one-search empty-result scenario with two model tool calls and a final answer. The first retrieval throws `RETRIEVAL_EMPTY`; the second returns evidence and a citation:

```ts
const model = new ScriptedModel([
  { kind: "tool_call", tool: "knowledge_search", arguments: { query: "anggaran terbaru" } },
  { kind: "tool_call", tool: "knowledge_search", arguments: { query: "anggaran APBD 2026 resmi" } },
  { kind: "text", text: "APBD 2026 tercantum dalam sumber resmi." },
]);
let calls = 0;
const boundary = await runGovAgentTurn({
  // ...existing turn setup...
  deps: {
    ...deps([]),
    model,
    answerInformation: async ({ onCitation }) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("RETRIEVAL_EMPTY"), { code: "RETRIEVAL_EMPTY" });
      const citation = { sourceId: "source-2", title: "APBD 2026", location: {} };
      onCitation(citation);
      return { text: "APBD 2026 tercantum dalam sumber resmi.", citations: [citation] };
    },
  },
});
expect(model.requests).toHaveLength(3);
expect(boundary.messages.at(-1)?.content).toContain("APBD 2026");
expect(boundary.messages.at(-1)?.citations).toEqual([{ sourceId: "source-2", title: "APBD 2026", location: {} }]);
```

- [ ] **Step 2: Add an eleven-step continuation test.**

Build a scripted model with eleven non-mutating `knowledge_search` calls followed by final text, use a retrieval stub that returns the neutral empty result for the first ten calls and evidence on the eleventh, and assert the boundary completes without `INTERNAL_ERROR`. This proves the previous ten-turn guard is absent.

- [ ] **Step 3: Run the new turn-runner tests and confirm they fail.**

Run:

```bash
npx vitest run tests/unit/gov-agent-turn-runner.test.ts
```

Expected: FAIL because the runner still routes with `shouldForceKnowledgeSearch` and caps the first run at ten turns.

- [ ] **Step 4: Remove route calculation and import.**

Delete the `shouldForceKnowledgeSearch` import and the `routeToKnowledge` block. Call `buildGovConversationAgent` without `forceKnowledgeSearch`.

- [ ] **Step 5: Pass `maxTurns: null` and `signal` on every SDK run.**

Update the initial call and both continuation calls to use the same options:

```ts
const runOptions = {
  stream: true as const,
  session,
  maxTurns: null,
  signal,
};

let stream = await run(built.agent, runInput as never, runOptions);
// ...
stream = await run(built.agent, stream.state, runOptions);
```

Keep `stream.state` and session behavior unchanged so approval and validation resumes continue from the same state.

- [ ] **Step 6: Remove the numeric constant and dead max-turn evaluator path.**

Delete `MAX_TURNS_PER_CITIZEN_TURN`. Keep `ModelRefusalError` handling. Remove `MaxTurnsExceededError` imports, `MaxTurnsModel`, the max-turn-specific turn-runner test, and the evaluator constant/class/test; an unexpected SDK/internal error continues through the existing technical error path.

- [ ] **Step 7: Run focused turn-runner and evaluation tests.**

Run:

```bash
npx vitest run tests/unit/gov-agent-turn-runner.test.ts
```

Expected: PASS, including retry and eleven-step tests.

- [ ] **Step 8: Commit the turn-runner change.**

```bash
git add systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/lib/gov-agent/evaluation.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
git commit -m "feat: remove gov agent turn cap"
```

### Task 4: Run the relevant regression suite and static checks

**Files:**
- No new production files.
- Inspect: `systems/platform/web/lib/gov-agent/agent-factory.ts`, `systems/platform/web/lib/gov-agent/agent-instructions.ts`, `systems/platform/web/lib/gov-agent/turn-runner.ts`, and their unit tests.

**Interfaces:**
- Consumes: all implementation commits from Tasks 1–3.
- Produces: verified source with no stale forced-routing or numeric-turn references.

- [ ] **Step 1: Search for stale mechanisms.**

Run:

```bash
rg -n "shouldForceKnowledgeSearch|forceKnowledgeSearch|MAX_TURNS_PER_CITIZEN_TURN|NO_EVIDENCE_FALLBACK_PROMPT|Jangan memanggil knowledge_search lagi" systems/platform/web/lib systems/platform/web/tests
```

Expected: no matches.

- [ ] **Step 2: Run the Gov-Agent unit regression suite.**

Run:

```bash
npx vitest run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-sdk-bootstrap.test.ts
```

Expected: all selected files pass.

- [ ] **Step 3: Run typecheck and lint for the platform workspace.**

Run:

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
```

Expected: exit code 0 with no TypeScript or ESLint errors.

- [ ] **Step 4: Commit any only-needed regression adjustments.**

```bash
git status --short
git diff --check
```

If the checks are clean, do not create a no-op commit. If a test-only compatibility adjustment is required, commit it as:

```bash
git add systems/platform/web
git commit -m "test: stabilize agentic knowledge regressions"
```

### Task 5: Execute final browser E2E with `playwright-cli`

**Files:**
- Inspect: `systems/platform/web/playwright.live.config.ts`
- Inspect: `systems/platform/web/tests/e2e/gov-agent.spec.ts`
- Use: the running platform app and deterministic E2E fixture services.

**Interfaces:**
- Consumes: passing automated tests and the running local app configured with a scripted first-empty/second-success retrieval fixture.
- Produces: browser snapshot, console/network evidence, and fixture query evidence for the final acceptance report.

- [ ] **Step 1: Start the required local E2E services.**

Use the repository's documented platform E2E startup command/configuration and wait until the citizen-facing route responds. Do not change production source for test setup.

- [ ] **Step 2: Open a named non-persistent browser session.**

Run:

```bash
playwright-cli -s=agentic-knowledge open http://localhost:3000/
playwright-cli -s=agentic-knowledge snapshot
```

Use refs from the snapshot for all interaction.

- [ ] **Step 3: Submit the information question through the UI.**

Use the visible composer to send the fixture-backed question. Capture a post-submit snapshot and wait for the completed assistant response. Assert the rendered answer contains the successful evidence/citation and does not contain `FALLBACK PROMPT`, `LightRAG`, `no_evidence`, or internal tool instructions.

- [ ] **Step 4: Verify the two agent-directed queries and browser health.**

Inspect the fixture query record or streamed turn evidence and assert two distinct `knowledge_search` queries occurred in one turn. Run:

```bash
playwright-cli -s=agentic-knowledge console
playwright-cli -s=agentic-knowledge requests
playwright-cli -s=agentic-knowledge snapshot --filename=agentic-knowledge-final.yaml
```

Expected: no browser console errors, no failed application request, and the final snapshot contains the grounded answer.

- [ ] **Step 5: Confirm non-information routing remains agentic.**

Send one ordinary greeting or workflow message and confirm the UI does not show a forced knowledge-search response. Close the session:

```bash
playwright-cli -s=agentic-knowledge close
```

- [ ] **Step 6: Record final verification.**

Report the exact automated commands, browser URL/session, final snapshot path, query evidence, and pass/fail result. Do not claim completion if any required check failed.
