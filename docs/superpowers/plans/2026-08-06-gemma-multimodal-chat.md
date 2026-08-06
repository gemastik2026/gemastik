# Gemma Multimodal Chat End-to-End Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Gov-Agent read uploaded PNG/JPEG/WebP images through the native Agents SDK vision path and standardize every active platform generation request on `gemma4:e2b-it-bf16`.

**Architecture:** Keep the existing encrypted session attachment pipeline and turn-scoped authorization. Correct the protocol boundary so an internal `input_image` uses `image: dataUrl`, letting the Agents SDK Chat Completions converter produce Ollama's `image_url` wire part. Replace the scattered active Qwen model references with one locked Gemma constant used by the gateway, SDK, environment validation, Compose, tests, and operator documentation.

**Tech Stack:** Next.js 16, TypeScript 6, React 19, `@openai/agents` 0.14, Ollama OpenAI-compatible Chat Completions, Vitest, Playwright, Docker Compose, Node 22.

## Global Constraints

- Conversation model is exactly `gemma4:e2b-it-bf16`; there is no fallback to `qwen3:14b`.
- `OLLAMA_MODEL` remains the only active platform model environment variable; remove the unused `GOV_AGENT_MODEL` example entries.
- Native image content uses Agents SDK protocol `{ type: "input_image", image: dataUrl, detail: "auto" }`.
- The provider wire contract must contain `{ type: "image_url", image_url: { url: dataUrl } }`.
- Keep attachment scope, checksum, encryption, cleanup, max-four-images, document parsing, MCP dispatch, and run-state sanitization unchanged.
- Historical superpowers specs/plans and Git history are not active runtime configuration and are not rewritten; `qwen3:8b` and other explicitly separate model roles are left alone.
- Every production code change follows RED → GREEN → REFACTOR with a failing test observed first.

---

### Task 1: Add the native image protocol regression test

**Files:**
- Modify: `systems/platform/web/tests/unit/attachment-model-input.test.ts`
- Create: `systems/platform/web/tests/unit/attachment-vision-wire.test.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts`

**Interfaces:**
- Consumes: `buildTurnModelInput()` and `PreparedTurnModelInput` from `@/lib/gov-agent/attachments/runtime`.
- Produces: internal `input_image` objects with an `image` data URL and a provider-level test proving the SDK emits `image_url.url`.

- [ ] **Step 1: Change the existing unit expectation to the required SDK property.**

In `attachment-model-input.test.ts`, change the expected image content from:

```ts
{ type: "input_image", image_url: expect.stringMatching(/^data:image\/png;base64,/), detail: "auto" }
```

to:

```ts
{ type: "input_image", image: expect.stringMatching(/^data:image\/png;base64,/), detail: "auto" }
```

Update the helper type and all later lookups from `image_url` to `image`. Keep the cleanup assertion, but make it assert `image` is `undefined` after `result.cleanup()`.

- [ ] **Step 2: Add the provider wire-format test before changing production code.**

Create `attachment-vision-wire.test.ts` with a mocked OpenAI-compatible HTTP client and a real Agents SDK Chat Completions model:

```ts
import OpenAI from "openai";
import { OpenAIChatCompletionsModel } from "@openai/agents";
import { describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";

const image = "data:image/png;base64,AAAA";

describe("Gov-Agent vision provider boundary", () => {
  it("converts input_image.image into Ollama image_url content", async () => {
    let requestBody: Record<string, unknown> | null = null;
    const client = new OpenAI({
      apiKey: "ollama",
      baseURL: "http://127.0.0.1:11434/v1",
      fetch: vi.fn(async (_input, init) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({
          id: "vision-test",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "terbaca" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    });
    const model = new OpenAIChatCompletionsModel(client, GENERATION_MODEL);

    await model.getResponse({
      input: [{
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "Baca gambar ini." },
          { type: "input_image", image, detail: "auto" },
        ],
      }],
      modelSettings: {},
      tools: [],
      outputType: "text",
      handoffs: [],
      tracing: false,
    });

    const messages = requestBody?.messages as Array<Record<string, unknown>>;
    const content = messages[0]?.content as Array<Record<string, unknown>>;
    expect(requestBody?.model).toBe(GENERATION_MODEL);
    expect(content).toContainEqual({
      type: "image_url",
      image_url: { url: image, detail: "auto" },
    });
  });
});
```

- [ ] **Step 3: Run the focused tests and verify RED.**

Run:

```bash
npm test --workspace @gemastik/platform-web -- --run \
  tests/unit/attachment-model-input.test.ts \
  tests/unit/attachment-vision-wire.test.ts
```

Expected: the existing model-input assertions fail because production still exposes `image_url`. The provider wire test uses the corrected SDK protocol shape directly and should pass; its purpose is to lock the converter contract while the existing builder test provides the RED signal. If the new test fails to compile instead, correct only the test's SDK request typing until it passes independently at the provider boundary.

- [ ] **Step 4: Implement the minimal protocol fix.**

In `buildTurnModelInput()` change the single content object at `imageContent.push()` to:

```ts
imageContent.push({
  type: "input_image",
  image: safeDataUrl(attachment.detectedMime, bytes),
  detail: "auto",
});
```

Change cleanup to delete `item.image` rather than `item.image_url`. Do not change attachment filtering, decryption, checksum validation, or limits.

- [ ] **Step 5: Run the focused tests and verify GREEN.**

Run the same command from Step 3. Expected: all tests in both files pass, including cleanup and the provider wire assertion.

- [ ] **Step 6: Commit the isolated protocol fix.**

```bash
git add systems/platform/web/lib/gov-agent/attachments/runtime.ts \
  systems/platform/web/tests/unit/attachment-model-input.test.ts \
  systems/platform/web/tests/unit/attachment-vision-wire.test.ts
git commit -m "fix: pass native image input through Agents SDK"
```

### Task 2: Lock the platform generation model to Gemma

**Files:**
- Modify: `systems/platform/web/tests/unit/env.test.ts`
- Modify: `systems/platform/web/tests/unit/ai-gateway.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-model-metadata.test.ts`
- Modify: `systems/platform/web/lib/ai/types.ts`
- Modify: `systems/platform/web/lib/gov-agent/sdk-bootstrap.ts` only if comments or exported naming need alignment
- Modify: `systems/platform/web/lib/env.ts` only if the locked schema needs explicit documentation

**Interfaces:**
- Consumes: `GENERATION_MODEL` and `serverEnv()`.
- Produces: one exact model identity, `gemma4:e2b-it-bf16`, shared by AI gateway, SDK provider, environment validation, and skill metadata.

- [ ] **Step 1: Update tests to express the Gemma contract.**

In `env.test.ts`:

```ts
it("defaults OLLAMA_MODEL to gemma4:e2b-it-bf16", () => {
  expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:e2b-it-bf16");
});

it("accepts the exact Gemma tag", () => {
  process.env.OLLAMA_MODEL = "gemma4:e2b-it-bf16";
  expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:e2b-it-bf16");
});

it("rejects qwen3:14b", () => {
  process.env.OLLAMA_MODEL = "qwen3:14b";
  expect(() => serverEnv()).toThrow();
});
```

In `ai-gateway.test.ts`, rename the generation test to Gemma and assert the request body has `model: "gemma4:e2b-it-bf16"`. In `skill-model-metadata.test.ts`, set `validInput.modelName` to Gemma, rename the acceptance/rejection descriptions, and make the rejected identity `qwen3:14b`.

- [ ] **Step 2: Run the model/config tests and verify RED.**

Run:

```bash
npm test --workspace @gemastik/platform-web -- --run \
  tests/unit/env.test.ts \
  tests/unit/ai-gateway.test.ts \
  tests/unit/skill-model-metadata.test.ts
```

Expected: failures identify the current `GENERATION_MODEL = "qwen3:14b"` and the old test fixtures.

- [ ] **Step 3: Change the single production model constant.**

In `systems/platform/web/lib/ai/types.ts`, set:

```ts
export const GENERATION_MODEL = "gemma4:e2b-it-bf16" as const;
```

Keep `GOV_AGENT_MODEL = GENERATION_MODEL` in `sdk-bootstrap.ts`; this preserves the existing agent factory API while making the source of truth the Gemma constant. Do not add a second environment variable or a runtime fallback.

- [ ] **Step 4: Run the model/config tests and verify GREEN.**

Run the command from Step 2. Expected: all tests in the three files pass and `serverEnv()` rejects both arbitrary tags and `qwen3:14b`.

- [ ] **Step 5: Commit the model contract.**

```bash
git add systems/platform/web/lib/ai/types.ts \
  systems/platform/web/lib/gov-agent/sdk-bootstrap.ts \
  systems/platform/web/lib/env.ts \
  systems/platform/web/tests/unit/env.test.ts \
  systems/platform/web/tests/unit/ai-gateway.test.ts \
  systems/platform/web/tests/unit/skill-model-metadata.test.ts
git commit -m "fix: lock platform generation model to Gemma vision"
```

### Task 3: Remove active Qwen configuration drift

**Files:**
- Modify: `.env.example`
- Modify: `systems/platform/.env.example`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Modify: `systems/platform/web/playwright.config.ts`
- Modify: `scripts/verify-compose-paths.mjs`
- Modify: `systems/platform/web/tests/contract/ollama.test.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/creator-model-server.ts`
- Modify: `systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts` only where it supplies a locked model fixture

**Interfaces:**
- Consumes: `GENERATION_MODEL` and Compose environment interpolation.
- Produces: active local/CI/runtime configuration that cannot select Qwen 14B.

- [ ] **Step 1: Add a repository configuration assertion before editing active files.**

Add a test to `systems/platform/web/tests/project-contract.test.ts` that reads the active root/platform examples, Playwright config, and Compose/verifier source and asserts:

```ts
for (const file of [
  ".env.example",
  "systems/platform/.env.example",
  "systems/platform/compose.yml",
  "systems/platform/compose.dev.yml",
  "systems/platform/web/playwright.config.ts",
  "scripts/verify-compose-paths.mjs",
]) {
  const text = fs.readFileSync(path.resolve(process.cwd(), "../../..", file), "utf8");
  expect(text).not.toContain("qwen3:14b");
}
```

Use the repository root path derived from `process.cwd()` so the test remains valid from the workspace package test runner. Keep the assertion scoped to active files; do not scan historical docs.

- [ ] **Step 2: Run the contract test and verify RED.**

Run:

```bash
npm test --workspace @gemastik/platform-web -- --run tests/project-contract.test.ts
```

Expected: the new assertion fails on the current Qwen defaults.

- [ ] **Step 3: Update active model values.**

Replace every active platform `qwen3:14b` default with `gemma4:e2b-it-bf16` in the files listed above. Remove these unused example lines from both env examples:

```dotenv
GOV_AGENT_MODEL=gemma4:e2b-it-bf16
```

Keep only:

```dotenv
OLLAMA_MODEL=gemma4:e2b-it-bf16
```

Update `scripts/verify-compose-paths.mjs` failure messages and comparisons to the Gemma tag. Update the Ollama contract body and creator mock server model to the Gemma tag. Do not alter `OLLAMA_EMBEDDING_MODEL=bge-m3` or LightRAG-specific model roles.

- [ ] **Step 4: Run the contract and Compose verifier tests and verify GREEN.**

Run:

```bash
npm test --workspace @gemastik/platform-web -- --run tests/project-contract.test.ts
npm run verify:compose
```

Expected: the project contract passes and Compose verification reports no model mismatch.

- [ ] **Step 5: Commit the active configuration changes.**

```bash
git add .env.example systems/platform/.env.example \
  systems/platform/compose.yml systems/platform/compose.dev.yml \
  systems/platform/web/playwright.config.ts \
  scripts/verify-compose-paths.mjs \
  systems/platform/web/tests/project-contract.test.ts \
  systems/platform/web/tests/contract/ollama.test.ts \
  systems/platform/web/tests/e2e/helpers/creator-model-server.ts \
  systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts
git commit -m "chore: remove active Qwen model configuration"
```

### Task 4: Synchronize active tests and operator documentation

**Files:**
- Modify: `docs/operations/agent-management-local.md`
- Modify: `docs/operations/agent-skill-studio.md`
- Modify: `docs/operations/lightrag-ai-plane.md` only for active platform generation references
- Modify: `docs/operations/skill-creator.md` if it names a model-specific expectation
- Modify: `systems/ai-plane/tests/release/test_release_scripts.bats` if its active runbook assertion still requires Qwen 14B
- Modify: any remaining active source/test file reported by `rg -n 'qwen3:14b'` outside `docs/superpowers/specs`, `docs/superpowers/plans`, and `.git`

**Interfaces:**
- Consumes: Gemma model identity from the platform contract and existing AI-plane model-role documentation.
- Produces: no stale operator instruction that tells an operator to pull or expect Qwen 14B for an active platform path.

- [ ] **Step 1: Discover the remaining active references.**

Run:

```bash
rg -n --hidden \
  --glob '!node_modules/**' \
  --glob '!.git/**' \
  --glob '!docs/superpowers/specs/**' \
  --glob '!docs/superpowers/plans/**' \
  'qwen3:14b' .
```

Classify each match as active runtime/config/test/docs or historical. Active matches must be updated; historical matches must remain untouched and be recorded in the final handoff if relevant.

- [ ] **Step 2: Update active documentation and release assertions.**

Use `gemma4:e2b-it-bf16` for platform conversation/generation instructions. Where `lightrag-ai-plane.md` documents separate parse/query/VLM roles, use the exact active model values already defined in `systems/ai-plane/app/config.py` rather than mechanically replacing a role with the conversation model. Update release tests to assert the active Gemma model where their runbook is platform-facing.

- [ ] **Step 3: Run the active-reference scan and relevant tests.**

Run:

```bash
rg -n --hidden --glob '!node_modules/**' --glob '!.git/**' \
  --glob '!docs/superpowers/specs/**' --glob '!docs/superpowers/plans/**' \
  'qwen3:14b' .
npm test --workspace @gemastik/platform-web -- --run \
  tests/unit/ai-gateway.test.ts \
  tests/unit/env.test.ts \
  tests/unit/skill-model-metadata.test.ts \
  tests/contract/ollama.test.ts
```

Expected: the scan exits with no active Qwen 14B matches; the Ollama contract suite may self-skip when `RUN_OLLAMA_CONTRACT` is unset.

- [ ] **Step 4: Commit documentation and remaining active-reference updates.**

```bash
git add docs/operations systems/ai-plane/tests/release/test_release_scripts.bats
git add -u
git commit -m "docs: document Gemma platform model"
```

### Task 5: Full verification and optional live vision acceptance

**Files:**
- Create: `systems/platform/web/tests/integration/attachment-vision-ollama.test.ts`

**Interfaces:**
- Consumes: `createGovAgentProviderOptions()` and the Ollama `/v1/chat/completions` endpoint.
- Produces: an environment-gated live proof that Gemma accepts the exact multimodal wire request.

- [ ] **Step 1: Add the gated live vision acceptance test.**

Create the test with `const enabled = process.env.OLLAMA_VISION_TEST_CONFIRMED === "true" && Boolean(process.env.OLLAMA_BASE_URL);` and skip the suite when disabled. Send this 1x1 PNG data URL through `POST ${baseURL}/chat/completions` with `model: "gemma4:e2b-it-bf16"` and content parts `{ type: "text", text: "Describe this image in one short word." }` and `{ type: "image_url", image_url: { url: PNG_DATA_URL } }`. Assert `response.ok` and a string assistant message. Set a 120-second test timeout.

- [ ] **Step 2: Run focused vision, attachment, and agent tests.**

Run:

```bash
npm test --workspace @gemastik/platform-web -- --run \
  tests/unit/attachment-model-input.test.ts \
  tests/unit/attachment-vision-wire.test.ts \
  tests/unit/gov-agent-agent-factory.test.ts \
  tests/unit/gov-agent-turn-runner.test.ts \
  tests/integration/attachment-vision-ollama.test.ts
```

Expected: deterministic tests pass; the live test self-skips unless explicitly enabled.

- [ ] **Step 3: Run workspace quality gates.**

Run:

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run lint --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
npm run verify:compose
npm run verify:dockerfiles
```

Expected: each command exits 0. Record any pre-existing full-suite failures separately instead of masking them.

- [ ] **Step 4: Run optional live acceptance when infrastructure is available.**

Run:

```bash
OLLAMA_VISION_TEST_CONFIRMED=true npm test --workspace @gemastik/platform-web -- --run tests/integration/attachment-vision-ollama.test.ts
```

Expected with reachable Ollama and the model installed: the test passes and the response contains non-empty assistant content. If the environment is unavailable, retain the deterministic provider-wire evidence and report the live gate as skipped.

- [ ] **Step 5: Inspect the final diff and commit verification evidence.**

Run:

```bash
git diff --check
git status --short
git log -5 --oneline
```

Then commit the live test and any final test-only changes:

```bash
git add systems/platform/web/tests/integration/attachment-vision-ollama.test.ts
git add -u
git commit -m "test: verify Gemma vision wire contract"
```
