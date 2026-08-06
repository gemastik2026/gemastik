# Gov-Agent Fallback Prompt Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the deterministic Gov-Agent fallback path for empty official knowledge with a model-generated response guided by an explicit no-evidence prompt.

**Architecture:** Keep LightRAG's existing `no_evidence` signal and handle the empty result at the `knowledge_search` tool boundary. The tool returns an internal fallback prompt that tells the same model to respond naturally without inventing facts; the system instructions repeat the safety boundary. The persisted agent identity schema and database remain unchanged for compatibility.

**Tech Stack:** TypeScript, Next.js, OpenAI Agents SDK, Zod, Vitest.

## Global Constraints

- No database migration or knowledgebase seed is part of this change.
- No exact user-facing fallback sentence may be emitted by the empty-knowledge path.
- No response may claim unsupported names, dates, numbers, or other facts.
- Existing retrieval error and retry behavior remains unchanged.
- Production code is written only after a regression test fails for the missing behavior.

---

### Task 1: Add failing prompt and empty-retrieval regression tests

**Files:**
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`

**Interfaces:**
- Consumes: `compileGovAgentInstructions` and `buildGovConversationAgent`.
- Produces: Failing assertions for the no-evidence prompt contract before implementation.

- [ ] **Step 1: Add the system-instruction regression test**

Add a test in `describe("compileGovAgentInstructions")` that asserts the compiled prompt tells the model to stop using general knowledge when `knowledge_search` has no evidence, to answer naturally without unsupported facts, and does not contain the exact instruction to emit `live.fallbackMessage`.

```ts
it("uses a model-generated no-evidence fallback instead of a deterministic message", () => {
  const prompt = compileGovAgentInstructions(live());
  expect(prompt).toMatch(/knowledge_search.*bukti/i);
  expect(prompt).toMatch(/jangan.*pengetahuan umum/i);
  expect(prompt).toMatch(/bahasa.*natural/i);
  expect(prompt).not.toContain("jawab persis dengan:");
  expect(prompt).not.toContain(live().fallbackMessage);
});
```

- [ ] **Step 2: Add the empty-knowledge tool regression test**

Add a test in `describe("buildGovConversationAgent")` with a dependency whose `answerInformation` returns `{ text: "", citations: [] }`. Invoke the exposed `knowledge_search` tool and assert the returned value is an internal fallback prompt, not an empty string, not the configured fallback message, and not a fabricated answer. Also assert `control.knowledgeAnswer` remains empty and no citation event was emitted. Add a turn-runner test that forces `MaxTurnsExceededError` and asserts no assistant message contains the configured fallback message while an `INTERNAL_ERROR` event is emitted.

```ts
it("returns a fallback prompt when official knowledge has no evidence", async () => {
  const events: StreamEvent[] = [];
  const control: RunControl = {
    handoffRequested: null,
    knowledgeAnswer: null,
    attachmentAnswer: null,
    mutationOutcome: null,
  };
  const built = buildGovConversationAgent({
    live: live(),
    conversationId: "conv-empty-knowledge",
    gate: { current: initialGateState() },
    attachments: [],
    signal: new AbortController().signal,
    sink: { emit: (event) => events.push(event) },
    control,
    deps: {
      answerInformation: async () => ({ text: "", citations: [] }),
      dispatch: async () => ({ outcome: "submitted", message: "ok" }),
    },
  });
  const tool = (built.agent.tools as Array<{
    name: string;
    execute: (args: Record<string, unknown>) => Promise<string>;
  }>).find((candidate) => candidate.name === "knowledge_search")!;

  const result = await tool.execute({ query: "Siapa bupati Bojonegoro saat ini?" });

  expect(result).toMatch(/fallback/i);
  expect(result).toMatch(/jangan.*mengarang|jangan.*pengetahuan umum/i);
  expect(result).not.toBe("");
  expect(result).not.toBe(live().fallbackMessage);
  expect(control.knowledgeAnswer).toEqual({ text: "", citations: [] });
  expect(events.filter((event) => event.type === "citation")).toHaveLength(0);
});
```

- [ ] **Step 3: Run only the new tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts
```

Expected: FAIL because the current compiled instructions still require the deterministic message and an empty retrieval currently returns only the generic post-search instruction.

---

### Task 2: Implement the model-generated fallback prompt

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/evaluation.ts`

**Interfaces:**
- Consumes: the existing `answerInformation` result shape `{ text, citations }`.
- Produces: `NO_EVIDENCE_FALLBACK_PROMPT` and a `knowledge_search` result that gives the model explicit next-step instructions when no official evidence exists.

- [ ] **Step 1: Define the internal no-evidence prompt**

Export a constant from `agent-instructions.ts` with internal instructions equivalent to:

```ts
export const NO_EVIDENCE_FALLBACK_PROMPT = [
  "HASIL PENCARIAN INFORMASI: tidak ada bukti dari sumber resmi yang tersedia untuk pertanyaan ini.",
  "Tulis respons baru kepada warga dalam Bahasa Indonesia yang natural dan sopan.",
  "Jangan menjawab berdasarkan pengetahuan umum, asumsi, atau informasi yang tidak muncul dari sumber resmi.",
  "Jangan membuat atau melengkapi nama, tanggal, angka, jabatan, status, atau detail lain yang tidak terverifikasi.",
  "Jangan memanggil knowledge_search lagi pada turn ini.",
  "Jangan menyebut istilah internal, tool, prompt, LightRAG, atau no_evidence kepada warga.",
  "Jelaskan keterbatasan informasi secara singkat dan sesuaikan redaksi dengan pertanyaan warga tanpa memakai kalimat jawaban yang dipaksakan.",
].join("\\n");
```

- [ ] **Step 2: Replace the deterministic instruction in the system prompt**

Remove the instruction that says `Jika kamu benar-benar tidak bisa membantu, jawab persis dengan ...`. Add a rule in the information workflow section that tells the model to follow the no-evidence prompt returned by `knowledge_search`, avoid general knowledge, and write a natural response without unsupported facts.

- [ ] **Step 3: Return the prompt for empty retrieval results**

In `knowledgeSearch.execute`, after assigning `control.knowledgeAnswer`, branch only when both `result.text.trim().length === 0` and `result.citations.length === 0`:

```ts
if (result.text.trim().length === 0 && result.citations.length === 0) {
  return NO_EVIDENCE_FALLBACK_PROMPT;
}
return `${result.text}\n\n[Jawaban beserta sitasi sudah ditampilkan kepada warga kata demi kata. Jangan mengulanginya; cukup tutup dengan satu kalimat singkat.]`;
```

Do not emit a citation or user-visible message from this branch. Preserve the existing error handling for retrieval exceptions.

- [ ] **Step 4: Remove deterministic messages from operational guards**

In `turn-runner.ts`, handle `MaxTurnsExceededError` and `ModelRefusalError` by emitting `{ version: 1, type: "error", code: "INTERNAL_ERROR", retryable: true }` and returning with `runState: null`; do not append `live.fallbackMessage` to `messages`. In `evaluation.ts`, detect that error event instead of comparing the response with `live.fallbackMessage`, then raise `EvaluationMaxTurnsExceededError` as before.

- [ ] **Step 5: Run the focused tests and verify GREEN**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts
```

Expected: PASS with the new no-evidence and operational-guard assertions and all existing tests in those files passing.

---

### Task 3: Verify the full affected surface

**Files:**
- No new source files.

**Interfaces:**
- Consumes: the implementation and regression tests from Tasks 1–2.
- Produces: fresh verification evidence that empty knowledge no longer produces a deterministic fallback or a fabricated placeholder through the tested tool boundary.

- [ ] **Step 1: Run the complete Gov-Agent unit suite**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/unit/gov-agent-turn-runner.test.ts
```

Expected: PASS with zero failed tests.

- [ ] **Step 2: Run platform lint and typecheck**

Run:

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
```

Expected: both commands exit 0 without new diagnostics.

- [ ] **Step 3: Review the diff and verify the scope**

Run:

```bash
git diff --check
git diff --stat
rg -n 'jawab persis dengan|NO_EVIDENCE_FALLBACK_PROMPT|fallbackMessage' systems/platform/web/lib/gov-agent systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts
```

Confirm that the exact deterministic instruction is gone from `agent-instructions.ts`, the new prompt is used only for empty retrieval, and no database or knowledgebase files changed.

- [ ] **Step 4: Run the platform build**

Run:

```bash
npm run build --workspace @gemastik/platform-web
```

Expected: the Next.js production build exits 0.
