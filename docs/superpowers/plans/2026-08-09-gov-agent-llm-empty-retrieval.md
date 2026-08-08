# Gov-Agent LLM Empty-Retrieval Response Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route every information question through the agent's `knowledge_search` tool and let the LLM write a natural, source-safe response when retrieval has no evidence.

**Architecture:** Keep `shouldForceKnowledgeSearch` as the routing decision and `toolChoice=knowledge_search` as the enforcement mechanism. Remove the `turn-runner` direct `answerInformation` branch. Normalize both empty results and `RETRIEVAL_EMPTY` exceptions inside the `knowledge_search` tool into `NO_EVIDENCE_FALLBACK_PROMPT`; the model then produces the assistant response. Other dependency failures remain retryable `OLLAMA_UNAVAILABLE` errors.

**Tech Stack:** TypeScript, Next.js, OpenAI Agents SDK, Vitest, Playwright/Chromium smoke test.

## Global Constraints

- No deterministic assistant sentence may be emitted for empty official knowledge.
- No unsupported names, dates, numbers, statuses, or other facts may be invented.
- All information questions use the agent/tool path; direct retrieval from `turn-runner` is removed.
- `RETRIEVAL_EMPTY` is normalized only inside `knowledge_search`; other retrieval failures keep their existing error mapping.
- If the model fails after receiving the fallback prompt, emit retryable `OLLAMA_UNAVAILABLE`.
- No database, LightRAG contract, or conversation schema changes.
- Production changes follow a failing regression test first.

---

### Task 1: Add failing tests for the unified LLM fallback path

**Files:**
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- Consumes: `buildGovConversationAgent`, `runGovAgentTurn`, `ScriptedModel`, and the existing `answerInformation` dependency seam.
- Produces: tests proving `RETRIEVAL_EMPTY` becomes a tool result and information turns obtain their final answer from the model.

- [ ] **Step 1: Add a failing agent-factory test for a thrown empty retrieval**

Add a test beside the existing empty-result test. Make `answerInformation` throw an error with both `message` and `code` equal to `RETRIEVAL_EMPTY`, invoke the exposed `knowledge_search` tool, and assert:

```ts
const result = await tool.execute({ query: "berikan analisis anggaran terbaru" });

expect(result).toMatch(/fallback prompt/i);
expect(result).toMatch(/jangan.*pengetahuan umum|jangan.*mengarang/i);
expect(control.knowledgeAnswer).toEqual({ text: "", citations: [] });
expect(events).toContainEqual({
  version: 1,
  type: "tool_status",
  tool: "knowledge_search",
  status: "succeeded",
});
expect(events.some((event) => event.type === "error")).toBe(false);
```

This must fail before implementation because the current tool rethrows `RETRIEVAL_EMPTY`.

- [ ] **Step 2: Replace the previous turn-runner error regression with an LLM-response regression**

Update the existing `preserves RETRIEVAL_EMPTY...` test to provide two scripted model responses: a `knowledge_search` call followed by a natural assistant text such as `Belum ada sumber resmi yang cukup untuk menjawab pertanyaan itu secara terverifikasi.`. Keep `answerInformation` throwing `RETRIEVAL_EMPTY`.

Assert that the boundary contains that exact assistant text, contains no `RETRIEVAL_EMPTY` event, contains no configured `live().fallbackMessage`, and that the model received more than one request (tool call plus final response). The test must fail before implementation because the tool exception currently aborts the turn.

- [ ] **Step 3: Run the new focused tests and verify RED**

Run:

```bash
npm test -- --run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts
```

Expected: the new thrown-empty test rejects with `RETRIEVAL_EMPTY`, and the turn test does not produce the scripted natural response.

---

### Task 2: Normalize empty retrieval inside `knowledge_search`

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts:180-201`

**Interfaces:**
- Consumes: `answerInfo({ query, signal, onToken, onCitation })` returning `{ text, citations }` or throwing an error with `message/code`.
- Produces: `knowledge_search.execute(args)` returning a string tool result and setting `control.knowledgeAnswer`.

- [ ] **Step 1: Add a narrow empty-retrieval predicate**

Inside `agent-factory.ts`, define a local helper near `buildGovConversationAgent`:

```ts
function isRetrievalEmpty(error: unknown): boolean {
  return error instanceof Error && (
    error.message === "RETRIEVAL_EMPTY"
    || ("code" in error && (error as { code?: unknown }).code === "RETRIEVAL_EMPTY")
  );
}
```

- [ ] **Step 2: Return the no-evidence prompt for thrown empty retrieval**

In the `knowledgeSearch.execute` catch block, handle `isRetrievalEmpty(error)` before the generic failure branch:

```ts
if (isRetrievalEmpty(error)) {
  control.knowledgeAnswer = { text: "", citations: [] };
  sink.emit({ version: 1, type: "tool_status", tool: "knowledge_search", status: "succeeded" });
  return NO_EVIDENCE_FALLBACK_PROMPT;
}

sink.emit({ version: 1, type: "tool_status", tool: "knowledge_search", status: "failed" });
sink.emit({ version: 1, type: "error", code: "OLLAMA_UNAVAILABLE", retryable: true });
throw error;
```

Keep the existing `{ text: "", citations: [] }` branch unchanged, including its prompt return. Do not emit a user-facing retrieval error for either empty shape.

- [ ] **Step 3: Run the focused tests and verify GREEN for tool behavior**

Run:

```bash
npm test -- --run tests/unit/gov-agent-agent-factory.test.ts
```

Expected: all agent-factory tests pass, including both empty-result shapes.

---

### Task 3: Remove the direct retrieval branch from `turn-runner`

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts:1-30,460-500,570-585`

**Interfaces:**
- Consumes: `routeToKnowledge` as the `forceKnowledgeSearch` flag passed to `buildGovConversationAgent`.
- Produces: one model-driven execution path for all message turns without attachments; information turns force the `knowledge_search` tool through `modelSettings.toolChoice`.

- [ ] **Step 1: Remove the direct `answerInformation` execution branch**

In the `input.turn.type === "message"` branch, delete the `else if (routeToKnowledge)` block that directly invokes `deps.answerInformation`, emits tokens/citations, and sets the deterministic empty text. Leave the attachment branch and normal `driveRun(input.turn.text)` path. With no attachments, every message should reach `driveRun`.

- [ ] **Step 2: Remove obsolete direct-path error handling**

Delete the outer catch branch that returns a boundary merely because an event contains `RETRIEVAL_EMPTY`. After Task 2, the knowledge tool consumes this condition and the event is never emitted. Keep `SnapshotInvalidError`, max-turn/model-refusal, connectivity, and retryable dependency handling unchanged.

- [ ] **Step 3: Run the turn-runner tests and verify GREEN**

Run:

```bash
npm test -- --run tests/unit/gov-agent-turn-runner.test.ts
```

Expected: the natural model response regression passes, ordinary information routing still passes, and existing submission/error tests remain green.

---

### Task 4: Verify the affected surface

**Files:**
- No additional source files.

**Interfaces:**
- Consumes: Tasks 1–3 implementation and regression tests.
- Produces: fresh evidence that the real UI uses an LLM-generated no-evidence response and never shows the deterministic retrieval message or system error.

- [ ] **Step 1: Run all affected unit tests**

```bash
npm test -- --run tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-agent-instructions.test.ts
```

Expected: all tests in the three files pass.

- [ ] **Step 2: Run typecheck and lint**

```bash
npm run typecheck
npm run lint
```

Expected: both commands exit 0. Existing lint warnings may remain, but no new errors should be introduced.

- [ ] **Step 3: Run the browser smoke flow**

Use Playwright against `http://localhost:3000` at desktop size. Submit exactly `berikan analisis anggaran terbaru`, wait for the turn response, and assert:

```ts
await expect(dialog.getByTestId("message-text")).toContainText(
  /belum|tidak.*informasi|sumber resmi/i,
);
await expect(dialog.getByTestId("message-error")).toHaveCount(0);
await expect(dialog).not.toContainText("Informasi belum ditemukan pada sumber resmi yang tersedia.");
await expect(dialog).not.toContainText("Terjadi kesalahan sistem. Silakan coba lagi.");
```

Capture a screenshot and verify there is no framework error overlay and no console error.

- [ ] **Step 4: Review scope and diff**

```bash
git diff --check
git diff --stat
git status --short
rg -n "routeToKnowledge|answerInformation|RETRIEVAL_EMPTY|NO_EVIDENCE_FALLBACK_PROMPT|fallbackMessage" systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
```

Confirm that no direct retrieval branch remains in `turn-runner`, the fallback prompt is returned only from the knowledge tool, and the worktree contains only intended files.

- [ ] **Step 5: Commit implementation**

```bash
git add systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
git commit -m "fix: generate natural response for empty retrieval"
```
