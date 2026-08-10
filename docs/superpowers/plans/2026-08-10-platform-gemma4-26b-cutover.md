# Platform Gemma 4 26B Cutover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Replace the locked platform generation model with 'gemma4:26b' for Gov Agent and Skill Creator while preserving every LightRAG, embedding, reranking, extraction, and VLM model contract.

**Architecture:** systems/platform/web/lib/ai/types.ts remains the single source of truth for the platform generation-model value and literal type. Existing consumers already use that constant: the native bounded /api/chat bridge, the OpenAI-compatible SDK adapter, Skill Creator tool turns, UI identity display, health readiness, and saved skill-revision metadata need no new selection layer. Platform environment examples, Compose defaults, explicit fixtures, verification scripts, and current operations docs mirror the same exact tag.

**Tech Stack:** TypeScript 6, Next.js 16, React 19, Zod 4, Vitest 4, Playwright 1.61, Node.js 22, npm workspaces, Docker Compose, Ollama, OpenAI Agents SDK

## Global Constraints

- This is a hard cutover to exactly 'gemma4:26b'; do not add runtime model selection, per-agent selection, or a fallback to 'gemma4:e2b-it-bf16'.
- systems/platform/web/lib/ai/types.ts remains the source of truth for the generation-model identity.
- Text requests continue through the bounded native /api/chat bridge; image requests continue through Ollama's OpenAI-compatible endpoint.
- Preserve context and output limits of 32,768 and 4,096 tokens respectively unless model smoke testing proves an incompatibility.
- Existing 'gemma4:e2b-it-bf16' remains an AI-plane LightRAG query/keyword model and must not be changed in AI-plane code, locks, contracts, or LightRAG operations documentation.
- Preserve the 'bge-m3' embedding model and its 1024-dimensional contract.
- Preserve the 'BAAI/bge-reranker-v2-m3' reranker and all LightRAG extraction, keyword, query, and VLM roles.
- New platform skill-revision metadata records 'gemma4:26b'; existing records naming the former model remain historical metadata and do not select the runtime model.
- No database migration is required.
- The AI server already contains 'gemma4:26b' with Ollama digest '5571076f3d70' and an installed size of approximately 17 GB; deployment verification must not add model-download or model-delete operations.
- Tests are changed first to pin 'gemma4:26b', and the red test run must happen before changing the production constant or platform deployment values.
- Keep Node.js >=22 <23 and npm >=10 <11; no dependency changes are required.
- Historical design documents, implementation plans, evidence, and Git history are not edited.

---

## File Structure

### Shared generation contract and existing consumers

- Modify systems/platform/web/lib/ai/types.ts:1 — change only GENERATION_MODEL to 'gemma4:26b'; preserve GenerationModel, EMBEDDING_MODEL: 'bge-m3', and EMBEDDING_DIMENSIONS: 1024.
- Preserve systems/platform/web/lib/env.ts:16 — it already validates and defaults OLLAMA_MODEL from GENERATION_MODEL; changing the source constant updates the schema without introducing a second literal.
- Preserve systems/platform/web/lib/ai/gateway.ts:181-257 — generate and native tool turns already send GENERATION_MODEL.
- Preserve systems/platform/web/lib/gov-agent/sdk-bootstrap.ts:219-317 — the existing bounded /api/chat bridge, /v1 image path, limits, and GOV_AGENT_MODEL already consume the shared constant.
- Preserve systems/platform/web/lib/skills/schema.ts:47-54 and both Skill Creator action modules — saved AI metadata already writes/validates GENERATION_MODEL.
- Preserve systems/platform/web/components/agents/identity-section.tsx:13 — the UI already renders GENERATION_MODEL.

### Test-first runtime, health, metadata, and model fixtures

- Modify systems/platform/web/tests/unit/ai-gateway.test.ts — pin native generation and tool-turn request payloads to 'gemma4:26b'.
- Modify systems/platform/web/tests/unit/env.test.ts — pin the exact default and accepted environment value; reject the former platform tag.
- Modify systems/platform/web/lib/ai/health.ts:80,88,165 — honor the existing injectable port probe so readiness tests do not open a real socket; the default runtime probe remains unchanged.
- Create systems/platform/web/tests/unit/ai-health.test.ts — prove readiness reports model_missing for the old tag and becomes healthy only when 'gemma4:26b' is advertised.
- Modify systems/platform/web/tests/unit/gov-agent-sdk-bootstrap.test.ts — pin the SDK adapter request model while preserving native text routing, image routing, and 32,768/4,096 limits.
- Modify systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts:17 and systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts:9 — align mocked platform environment values with the locked generation model.
- Modify systems/platform/web/tests/unit/health-service.test.ts:20 — align the safe healthy-model fixture.
- Modify systems/platform/web/tests/unit/skill-model-metadata.test.ts — accept new metadata and explicitly reject 'gemma4:e2b-it-bf16'.
- Modify systems/platform/web/tests/contract/ollama.test.ts:18 — send the target model through the OpenAI-compatible contract.
- Modify systems/platform/web/tests/e2e/helpers/creator-model-server.ts:5 — make the mock server advertise and enforce the target model on /api/generate, /api/chat, /v1/chat/completions, and /api/tags.
- Modify systems/platform/web/playwright.config.ts:50 — give the E2E platform-web process the same target model as the mock server.

### Platform deployment and verification

- Modify scripts/verify-compose-paths.mjs:35-63 — require 'gemma4:26b' on every present platform service carrying OLLAMA_MODEL, not only platform-web and platform-knowledge-worker.
- Modify .env.example:17 and systems/platform/.env.example:8 — expose the target platform value.
- Modify systems/platform/compose.yml:25,75,105,136 — set the target default for web, knowledge, attachment, and scraping workers.
- Modify systems/platform/compose.dev.yml:25,55 — set the target for the development web and attachment-worker overrides.
- Preserve root compose.yml, root compose.dev.yml, systems/ai-plane/compose.yml, systems/ai-plane/models.lock.json, and contracts/lightrag-adapter-v1.openapi.yaml.

### Current operations documentation

- Modify docs/operations/agents-sdk-gov-agent.md:10-21 — document the exact Gov Agent model, transport split, limits, and no-fallback rule.
- Modify docs/operations/agent-skill-studio.md:34,289-295 — identify 'gemma4:26b' for generation and explain historical skill metadata.
- Modify docs/operations/skill-creator.md:42 — make the prerequisite exact and state that the model must be available without changing the feature-flag workflow.
- Modify docs/operations/agent-management-local.md:136 — distinguish the platform 'gemma4:26b' requirement from the retained LightRAG 'gemma4:e2b-it-bf16' requirement.
- Preserve docs/operations/lightrag-ai-plane.md because its old-tag references describe the excluded AI-plane roles.

---

### Task 1: Write the red target-model tests and fixtures

**Files:**
- Modify: systems/platform/web/tests/unit/ai-gateway.test.ts
- Modify: systems/platform/web/tests/unit/env.test.ts
- Create: systems/platform/web/tests/unit/ai-health.test.ts
- Modify: systems/platform/web/tests/unit/gov-agent-sdk-bootstrap.test.ts
- Modify: systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts
- Modify: systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts
- Modify: systems/platform/web/tests/unit/health-service.test.ts
- Modify: systems/platform/web/tests/unit/skill-model-metadata.test.ts
- Modify: systems/platform/web/tests/contract/ollama.test.ts
- Modify: systems/platform/web/tests/e2e/helpers/creator-model-server.ts
- Modify: systems/platform/web/playwright.config.ts

**Interfaces:**
- Consumes: the existing GENERATION_MODEL, serverEnv(), createAiHealthChecker(), createAiGateway(), createBoundedOllamaFetch(), skillCommitInputSchema, and the Playwright creator mock protocol.
- Produces: explicit test contracts requiring GENERATION_MODEL === 'gemma4:26b', serverEnv().OLLAMA_MODEL === 'gemma4:26b', health readiness for the target model, target skill metadata, and target model payloads on both native and OpenAI-compatible Ollama paths.

- [ ] Step 1: Pin the native gateway and Agents SDK payload assertions to the target literal

In tests/unit/ai-gateway.test.ts, retain the current request path and fields, then replace the generation assertion with this explicit target assertion:

~~~ts
expect(JSON.parse(String(init.body))).toMatchObject({
  model: "gemma4:26b",
  prompt: "Jawab berdasarkan sumber resmi.",
  stream: false,
});
expect(JSON.parse(String(init.body)).model).toBe(GENERATION_MODEL);
~~~

In the existing tool-turn test, assert the same explicit model without changing the /api/chat path or tool schema:

~~~ts
const requestBody = JSON.parse(String(init.body));
expect(url).toBe("http://127.0.0.1:11434/api/chat");
expect(requestBody.model).toBe("gemma4:26b");
expect(requestBody.model).toBe(GENERATION_MODEL);
~~~

In tests/unit/gov-agent-sdk-bootstrap.test.ts, add the model assertion after the native text request body is parsed:

~~~ts
const requestBody = JSON.parse(String(init?.body));
expect(requestBody.model).toBe("gemma4:26b");
expect(requestBody.options.num_ctx).toBe(32768);
expect(requestBody.options.num_predict).toBe(4096);
~~~

Also parse the request in the existing image-path test and assert that the request remains on /v1/chat/completions while carrying the same target model:

~~~ts
expect(fetchImpl).toHaveBeenCalledWith(
  "http://127.0.0.1:11434/v1/chat/completions",
  requestInit,
);
expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).model).toBe("gemma4:26b");
~~~

- [ ] Step 2: Pin environment, readiness, and persisted metadata expectations

In tests/unit/env.test.ts, replace the old positive model values and make the former platform tag the negative case:

~~~ts
it("defaults OLLAMA_MODEL to Gemma 4 26B", () => {
  expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:26b");
  expect(serverEnv().OLLAMA_MODEL).toBe(GENERATION_MODEL);
});

it("accepts only the exact Gemma 4 26B tag", () => {
  process.env.OLLAMA_MODEL = "gemma4:26b";
  expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:26b");
});

it("rejects the former platform generation tag", () => {
  process.env.OLLAMA_MODEL = "gemma4:e2b-it-bf16";
  expect(() => serverEnv()).toThrow();
});
~~~

Update tests/unit/health-service.test.ts:20 to use models: ["gemma4:26b"] so the projected healthy platform status identifies the cutover model.

Update tests/unit/skill-model-metadata.test.ts with the complete fixture and explicit former-platform rejection:

~~~ts
const validInput = {
  agentId: "00000000-0000-4000-8000-000000000701",
  skillId: null,
  expectedLockVersion: 1,
  source: "ai" as const,
  modelName: "gemma4:26b",
  files: [{
    id: "00000000-0000-4000-8000-000000000702",
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: 1,
    checksum: "a".repeat(64),
    isText: true,
    text: "x",
    stagedFileToken: null,
  }],
  stagedUploadId: null,
};

it("accepts the locked Gemma 4 26B identity", () => {
  expect(skillCommitInputSchema.parse(validInput).modelName).toBe("gemma4:26b");
  expect(skillCommitInputSchema.parse(validInput).modelName).toBe(GENERATION_MODEL);
});

it("rejects the former platform identity", () => {
  expect(skillCommitInputSchema.safeParse({
    ...validInput,
    modelName: "gemma4:e2b-it-bf16",
  }).success).toBe(false);
});

it("rejects the former Qwen identity", () => {
  expect(skillCommitInputSchema.safeParse({
    ...validInput,
    modelName: "qwen3:14b",
  }).success).toBe(false);
});
~~~

Create tests/unit/ai-health.test.ts to isolate the /api/tags readiness contract from real network state:

~~~ts
import { describe, expect, it, vi } from "vitest";
import type { LightRagClient } from "@/lib/lightrag/client";
import { createAiHealthChecker } from "@/lib/ai/health";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({ OLLAMA_MODEL: "gemma4:26b" }),
}));

function checker(modelNames: string[]) {
  return createAiHealthChecker({
    baseUrl: "http://127.0.0.1:11434",
    portProbe: vi.fn().mockResolvedValue(true),
    fetchImpl: vi.fn().mockResolvedValue(new Response(JSON.stringify({
      models: modelNames.map((name) => ({ name })),
    }), { status: 200 })),
    lightragClient: {
      getReadiness: vi.fn().mockResolvedValue({ status: "ready" }),
    } as unknown as LightRagClient,
    workspaceKey: "health-test-workspace",
  });
}

describe("platform Ollama readiness model", () => {
  it("requires Gemma 4 26B instead of the former platform tag", async () => {
    await expect(checker(["gemma4:e2b-it-bf16"])()).resolves.toEqual({
      status: "model_missing",
      missingModels: ["gemma4:26b"],
      models: ["gemma4:e2b-it-bf16"],
    });
  });

  it("accepts the target model with an Ollama digest suffix", async () => {
    await expect(checker(["gemma4:26b@sha256:5571076f3d70"])()).resolves.toMatchObject({
      status: "healthy",
      models: ["gemma4:26b"],
    });
  });
});
~~~

- [ ] Step 3: Align the real Ollama contract and Creator E2E fixture

Change the OpenAI-compatible contract payload in tests/contract/ollama.test.ts to use the target literal:

~~~ts
body: JSON.stringify({
  model: "gemma4:26b",
  messages: [{ role: "user", content: "Jawab hanya: ok" }],
  stream: false,
}),
~~~

Change the Creator mock server identity and the Playwright web-server environment:

~~~ts
// tests/e2e/helpers/creator-model-server.ts
const MODEL = "gemma4:26b";
~~~

~~~ts
// playwright.config.ts
env: {
  SKILL_CREATOR_ENABLED: "true",
  OLLAMA_BASE_URL: CREATOR_OLLAMA_URL,
  OLLAMA_MODEL: "gemma4:26b",
},
~~~

In the mocked serverEnv objects at tests/unit/gov-agent-turn-runner.test.ts:17 and tests/integration/gov-agent-attachment-orchestration.test.ts:9, replace the unrelated OLLAMA_MODEL value 'llama3.2' with 'gemma4:26b':

~~~ts
OLLAMA_MODEL: "gemma4:26b",
~~~

Do not change the mock's /api/tags, /api/generate, /api/chat, or /v1/chat/completions behavior; changing MODEL makes every existing check enforce the same cutover identity.

- [ ] Step 4: Run the red test set before changing production configuration

Run:

~~~bash
npm --workspace @gemastik/platform-web test -- tests/unit/ai-gateway.test.ts tests/unit/ai-health.test.ts tests/unit/env.test.ts tests/unit/gov-agent-sdk-bootstrap.test.ts tests/unit/health-service.test.ts tests/unit/skill-model-metadata.test.ts
~~~

Expected: the command fails because the current GENERATION_MODEL and current skill schema still resolve to 'gemma4:e2b-it-bf16'; the readiness test also exposes that the existing health test seam does not yet use its supplied port probe. Do not edit production code until this red result is observed.

- [ ] Step 5: Commit the red contract tests and fixtures

~~~bash
git add systems/platform/web/tests/unit/ai-gateway.test.ts systems/platform/web/tests/unit/ai-health.test.ts systems/platform/web/tests/unit/env.test.ts systems/platform/web/tests/unit/gov-agent-sdk-bootstrap.test.ts systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts systems/platform/web/tests/unit/health-service.test.ts systems/platform/web/tests/unit/skill-model-metadata.test.ts systems/platform/web/tests/contract/ollama.test.ts systems/platform/web/tests/e2e/helpers/creator-model-server.ts systems/platform/web/playwright.config.ts
git commit -m "test: pin platform cutover to gemma4 26b"
~~~

---

### Task 2: Change the shared platform generation-model identity

**Files:**
- Modify: systems/platform/web/lib/ai/types.ts:1
- Modify: systems/platform/web/lib/ai/health.ts:80,88,165
- Preserve without duplicate literals: systems/platform/web/lib/env.ts:16, systems/platform/web/lib/ai/gateway.ts:185,246, systems/platform/web/lib/gov-agent/sdk-bootstrap.ts:317, systems/platform/web/lib/skills/schema.ts:52, Skill Creator action modules, and systems/platform/web/components/agents/identity-section.tsx:13

**Interfaces:**
- Consumes: the red tests from Task 1 and all existing imports of GENERATION_MODEL.
- Produces: GENERATION_MODEL: 'gemma4:26b', GenerationModel = typeof GENERATION_MODEL, serverEnv().OLLAMA_MODEL: 'gemma4:26b', target SDK model requests, target health readiness, target UI identity, and target saved AI metadata. The existing portProbe dependency injection is used by the health checker so the new readiness test is deterministic; the default portProbe remains probeLoopbackPort.
- Preserves: EMBEDDING_MODEL: 'bge-m3', EMBEDDING_DIMENSIONS: 1024, all existing transport functions, and the single-model runtime contract.

- [ ] Step 1: Wire the existing health-test seam without changing readiness semantics

Update systems/platform/web/lib/ai/health.ts so createOllamaHealthChecker receives the already-declared portProbe dependency and createAiHealthChecker passes it through:

~~~diff
-function createOllamaHealthChecker(baseUrl: string, fetchImpl: typeof fetch) {
+function createOllamaHealthChecker(
+  baseUrl: string,
+  fetchImpl: typeof fetch,
+  portProbe: (host: string, port: number) => Promise<boolean>,
+) {
@@
-      portOpen = await probeLoopbackPort(url.hostname, port);
+      portOpen = await portProbe(url.hostname, port);
@@
-  const checkOllama = createOllamaHealthChecker(baseUrl, fetchImpl);
+  const checkOllama = createOllamaHealthChecker(baseUrl, fetchImpl, portProbe);
~~~

The default call remains createAiHealthChecker({ baseUrl }) and therefore still uses probeLoopbackPort; this edit only makes the existing test injection functional.

- [ ] Step 2: Change only the shared generation literal

Apply this exact source edit in systems/platform/web/lib/ai/types.ts:

~~~diff
-export const GENERATION_MODEL = "gemma4:e2b-it-bf16" as const;
+export const GENERATION_MODEL = "gemma4:26b" as const;
 export type GenerationModel = typeof GENERATION_MODEL;
 export const EMBEDDING_MODEL = "bge-m3" as const;
 export const EMBEDDING_DIMENSIONS = 1024 as const;
~~~

Do not add an environment override, a model resolver, a fallback branch, or a migration parser. env.ts already uses z.literal(GENERATION_MODEL).default(GENERATION_MODEL), so no separate environment-schema literal is allowed.

- [ ] Step 3: Run the targeted unit tests and verify the red contracts turn green

~~~bash
npm --workspace @gemastik/platform-web test -- tests/unit/ai-gateway.test.ts tests/unit/ai-health.test.ts tests/unit/env.test.ts tests/unit/gov-agent-sdk-bootstrap.test.ts tests/unit/health-service.test.ts tests/unit/skill-model-metadata.test.ts
~~~

Expected: PASS. The gateway tests must still show /api/chat for bounded text/tool requests, /v1/chat/completions for image requests, num_ctx: 32768, and num_predict: 4096; only the model identity changes.

- [ ] Step 4: Run platform type checking

~~~bash
npm --workspace @gemastik/platform-web run typecheck
~~~

Expected: PASS with no type changes beyond the existing GenerationModel literal narrowing.

- [ ] Step 5: Commit the shared identity and health-test-seam change

~~~bash
git add systems/platform/web/lib/ai/types.ts systems/platform/web/lib/ai/health.ts
git commit -m "feat: cut platform generation model to gemma4 26b"
~~~

---

### Task 3: Align platform Compose values and repository verification

**Files:**
- Modify: scripts/verify-compose-paths.mjs:35-63
- Modify: .env.example:17
- Modify: systems/platform/.env.example:8
- Modify: systems/platform/compose.yml:25,75,105,136
- Modify: systems/platform/compose.dev.yml:25,55

**Interfaces:**
- Consumes: the platform services' resolved Compose JSON and the exact OLLAMA_MODEL contract from Task 2.
- Produces: every present platform-* service with an OLLAMA_MODEL environment entry resolves to 'gemma4:26b'; development and aggregate Compose verification fail closed for any other value.
- Preserves: all root Compose includes, Tailscale networking, LightRAG URLs, bge-m3, and AI-plane service definitions.

- [ ] Step 1: Make the Compose verifier expect the target before updating Compose

Keep the existing required-environment-variable checks for platform-web, then replace the two-service model check with this exact service loop in scripts/verify-compose-paths.mjs:

~~~js
const PLATFORM_GENERATION_MODEL = "gemma4:26b";
const platformModelServices = [
  "platform-web",
  "platform-knowledge-worker",
  "platform-attachment-worker",
  "platform-scraping-worker",
];

for (const serviceName of platformModelServices) {
  const service = config.services?.[serviceName];
  if (!service) continue;
  const model = service.environment?.OLLAMA_MODEL;
  if (model !== PLATFORM_GENERATION_MODEL) {
    failures.push(
      serviceName + ": OLLAMA_MODEL must be " + PLATFORM_GENERATION_MODEL
        + ", found: " + (model ?? "<missing>"),
    );
  }
}
~~~

Do not remove the platform-web checks for NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, and APP_URL; the model loop supplements them.

- [ ] Step 2: Run Compose verification and observe the expected failure against old defaults

~~~bash
npm run verify:compose
~~~

Expected: FAIL with OLLAMA_MODEL must be gemma4:26b for each resolved platform service still carrying gemma4:e2b-it-bf16. The command must not pull, delete, or mutate an Ollama model.

- [ ] Step 3: Update both environment examples

Apply these exact value changes and leave OLLAMA_EMBEDDING_MODEL=bge-m3 unchanged:

~~~diff
-OLLAMA_MODEL=gemma4:e2b-it-bf16
+OLLAMA_MODEL=gemma4:26b
~~~

Apply the diff to both .env.example:17 and systems/platform/.env.example:8.

- [ ] Step 4: Update every platform Compose model value

In systems/platform/compose.yml, change all four defaults:

~~~diff
-OLLAMA_MODEL: ${OLLAMA_MODEL:-gemma4:e2b-it-bf16}
+OLLAMA_MODEL: ${OLLAMA_MODEL:-gemma4:26b}
~~~

Apply it to platform-web, platform-knowledge-worker, platform-attachment-worker, and platform-scraping-worker. In systems/platform/compose.dev.yml, change both explicit overrides:

~~~diff
-OLLAMA_MODEL: gemma4:e2b-it-bf16
+OLLAMA_MODEL: gemma4:26b
~~~

Do not change any systems/ai-plane Compose or model-lock value; the shared AI server keeps the old tag for LightRAG.

- [ ] Step 5: Verify all resolved Compose profiles

~~~bash
npm run verify:compose
rg -n 'OLLAMA_MODEL' .env.example systems/platform/.env.example systems/platform/compose.yml systems/platform/compose.dev.yml scripts/verify-compose-paths.mjs
~~~

Expected: npm run verify:compose passes, and every platform configuration value or verifier expectation shown by rg is gemma4:26b.

- [ ] Step 6: Commit the deployment contract

~~~bash
git add scripts/verify-compose-paths.mjs .env.example systems/platform/.env.example systems/platform/compose.yml systems/platform/compose.dev.yml
git commit -m "chore: align platform compose with gemma4 26b"
~~~

---

### Task 4: Update current Gov Agent and Skill Creator operations documentation

**Files:**
- Modify: docs/operations/agents-sdk-gov-agent.md:10-21
- Modify: docs/operations/agent-skill-studio.md:34,289-295
- Modify: docs/operations/skill-creator.md:42
- Modify: docs/operations/agent-management-local.md:136
- Preserve: docs/operations/lightrag-ai-plane.md and all historical docs/superpowers/specs/** and docs/superpowers/plans/**

**Interfaces:**
- Consumes: the runtime and deployment contracts from Tasks 2 and 3.
- Produces: operator instructions that name 'gemma4:26b' for platform generation, distinguish the retained LightRAG tag, document the existing transport boundaries, and explain that old saved metadata is historical.

- [ ] Step 1: Make the Agents SDK runbook explicit about the platform model

Replace the generic setup item in docs/operations/agents-sdk-gov-agent.md with:

~~~markdown
1. OLLAMA_BASE_URL must point at an allowlisted local Ollama host.
2. OLLAMA_MODEL is locked to gemma4:26b; confirm that tag is available in Ollama.
3. Text-only SDK requests are bounded through native /api/chat with num_ctx=32768
   and num_predict=4096; image requests stay on /v1/chat/completions.
4. The runtime has no model fallback. A missing model or unavailable Ollama must
   surface the existing dependency failure path.
5. GOV_AGENT_VAULT_KEY no longer exists — remove it from deployment secret stores.
~~~

Keep the existing verification commands and failure matrix, adding no model-pull command.

- [ ] Step 2: Update Skill Studio's generation and metadata documentation

Change the generator description and model table in docs/operations/agent-skill-studio.md:

~~~markdown
- AI skill generator calls Ollama (gemma4:26b) via the AI gateway at
  OLLAMA_BASE_URL (default http://127.0.0.1:11434).
~~~

~~~markdown
| Generation model | gemma4:26b |
| Embedding model | bge-m3 |
| Embedding dimensions | 1024 |
| E2E mock port | 11435 |
~~~

Add immediately below the table:

~~~markdown
New AI-sourced skill revisions record gemma4:26b. Revisions created before
the cutover may retain their former model name as historical metadata; that
metadata does not choose or override the runtime model, and no database
migration is required.
~~~

- [ ] Step 3: Make the Skill Creator prerequisite exact

Change item 6 in docs/operations/skill-creator.md to:

~~~markdown
6. Confirm OLLAMA_BASE_URL points at the allowlisted local Ollama endpoint and
   OLLAMA_MODEL=gemma4:26b is available. The Creator has no fallback model;
   keep the feature flag disabled if the dependency is unavailable.
~~~

Leave the Bubblewrap/seccomp, feature-flag, rollback, and ephemeral-workspace procedures unchanged.

- [ ] Step 4: Clarify the shared local-operations failure classification

Replace the model portion of docs/operations/agent-management-local.md with:

~~~markdown
- local-ollama/model: confirm the operator-only development SSH endpoint and
  loopback bind, then check /api/tags. A missing gemma4:26b for platform
  Gov Agent/Skill Creator, a missing gemma4:e2b-it-bf16 for the independent
  LightRAG query/keyword roles, a missing bge-m3, a non-1024 embedding, or
  remote HTTP exposure is an environment/model failure.
~~~

This is the only current platform operations note that intentionally retains the old literal, and it must identify that literal as LightRAG-only rather than as a platform generation choice.

- [ ] Step 5: Commit the current documentation update

~~~bash
git add docs/operations/agents-sdk-gov-agent.md docs/operations/agent-skill-studio.md docs/operations/skill-creator.md docs/operations/agent-management-local.md
git commit -m "docs: document platform gemma4 26b cutover"
~~~

---

### Task 5: Run repository verification and read-only AI-server smoke tests

**Files:**
- Read-only verification: all files changed in Tasks 1–4, plus systems/ai-plane/** and contracts/lightrag-adapter-v1.openapi.yaml for the unchanged-scope check.
- No source, configuration, model registry, or database writes are allowed in this task.

**Interfaces:**
- Consumes: the target model contract, Compose verifier, platform fixtures, and operator documentation from Tasks 1–4.
- Produces: evidence for unit behavior, type/lint/build integrity, Compose consistency, active-reference scope, and plain-text/tool/image compatibility against the already-installed gemma4:26b.

- [ ] Step 1: Run targeted and broader platform checks

~~~bash
npm --workspace @gemastik/platform-web run lint
npm --workspace @gemastik/platform-web run typecheck
npm --workspace @gemastik/platform-web test -- tests/unit
npm run verify:compose
npm --workspace @gemastik/platform-web run build
~~~

Expected: all commands pass. The unit run must include the new readiness test and the existing SDK, gateway, environment, health-service, and skill-metadata tests.

- [ ] Step 2: Run the real Ollama contract checks without mutating the server

~~~bash
RUN_OLLAMA_CONTRACT=true npm --workspace @gemastik/platform-web test -- tests/contract/ollama.test.ts
OLLAMA_VISION_TEST_CONFIRMED=true OLLAMA_BASE_URL='${OLLAMA_BASE_URL:-http://127.0.0.1:11434}' npm --workspace @gemastik/platform-web run test:integration -- tests/integration/attachment-vision-ollama.test.ts
~~~

Expected: health is healthy, the OpenAI-compatible chat contract returns content, and the vision contract returns text. If the environment-gated tests cannot run because the target or credentials are not confirmed, record that as an external prerequisite rather than changing the model contract.

- [ ] Step 3: Prove active platform references use the target and only excluded LightRAG references retain the old tag

Run this from the repository root:

~~~bash
rg -n --hidden -g '!node_modules' -g '!.next/**' 'gemma4:26b' systems/platform .env.example systems/platform/.env.example scripts/verify-compose-paths.mjs docs/operations/agents-sdk-gov-agent.md docs/operations/agent-skill-studio.md docs/operations/skill-creator.md docs/operations/agent-management-local.md

if rg -n --hidden -g '!node_modules' -g '!.next/**' 'gemma4:e2b-it-bf16' systems/platform .env.example systems/platform/.env.example scripts/verify-compose-paths.mjs docs/operations/agents-sdk-gov-agent.md docs/operations/agent-skill-studio.md docs/operations/skill-creator.md; then
  echo 'unexpected active platform generation reference to gemma4:e2b-it-bf16' >&2
  exit 1
fi

rg -n 'gemma4:e2b-it-bf16' systems/ai-plane contracts/lightrag-adapter-v1.openapi.yaml docs/operations/lightrag-ai-plane.md docs/operations/agent-management-local.md
~~~

Expected: target references appear in the active platform surface; the first old-tag search returns no output; the final search shows only the unchanged AI-plane/LightRAG contracts and the explicitly labelled LightRAG diagnostic in agent-management-local.md.

- [ ] Step 4: Confirm the changed diff does not touch excluded model contracts

~~~bash
git diff --check
git diff -- systems/ai-plane contracts/lightrag-adapter-v1.openapi.yaml docs/operations/lightrag-ai-plane.md
git status --short
~~~

Expected: git diff --check is silent, the excluded-scope diff is empty, and only the intended implementation commits are present. Do not use git reset --hard, git checkout --, ollama pull, ollama rm, /api/pull, or /api/delete.

- [ ] Step 5: Verify the installed model through read-only text, tool, and image requests

Set a shell-local endpoint and first confirm the already-installed target model:

~~~bash
OLLAMA_SMOKE_BASE_URL='${OLLAMA_BASE_URL:-http://127.0.0.1:11434}'
curl -fsS "$OLLAMA_SMOKE_BASE_URL/api/tags" | jq -e '[.models[].name] | map(sub("@sha256:.*$"; "")) | index("gemma4:26b") != null'
~~~

Run a plain-text native chat request with the production bounds:

~~~bash
curl -fsS "$OLLAMA_SMOKE_BASE_URL/api/chat" -H 'content-type: application/json' --data @- <<'JSON' | jq -e '.model == "gemma4:26b" and (.message.content | strings | length > 0)'
{"model":"gemma4:26b","messages":[{"role":"user","content":"Balas tepat satu kata: ok"}],"stream":false,"options":{"num_ctx":32768,"num_predict":4096}}
JSON
~~~

Run a native tool-call request and require the model to emit the declared function:

~~~bash
curl -fsS "$OLLAMA_SMOKE_BASE_URL/api/chat" -H 'content-type: application/json' --data @- <<'JSON' | jq -e '.model == "gemma4:26b" and (.message.tool_calls | length >= 1) and .message.tool_calls[0].function.name == "smoke_echo"'
{"model":"gemma4:26b","messages":[{"role":"user","content":"Gunakan fungsi smoke_echo tepat satu kali dengan value ok; jangan jawab langsung."}],"tools":[{"type":"function","function":{"name":"smoke_echo","description":"Mengembalikan value smoke.","parameters":{"type":"object","properties":{"value":{"type":"string"}},"required":["value"]}}}],"stream":false,"options":{"num_ctx":32768,"num_predict":4096}}
JSON
~~~

Run a one-pixel image request through the OpenAI-compatible endpoint:

~~~bash
curl -fsS "$OLLAMA_SMOKE_BASE_URL/v1/chat/completions" -H 'content-type: application/json' -H 'authorization: Bearer ollama' --data @- <<'JSON' | jq -e '.model == "gemma4:26b" and (.choices[0].message.content | strings | length > 0)'
{"model":"gemma4:26b","messages":[{"role":"user","content":[{"type":"text","text":"Baca gambar ini dan jawab singkat."},{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}}]}],"stream":false}
JSON
~~~

Expected: all three requests succeed with gemma4:26b; the text and tool requests use the native bridge semantics and the image request remains on /v1/chat/completions. These checks are read-only and must not download, delete, or retag any model. If a capability fails, stop at the existing dependency error path and report the failed capability; do not add a fallback model.

---

## Spec Coverage Self-Review

- Shared constant and literal type: Task 2.
- Exact environment default/validation: Tasks 1–2; env.ts remains sourced from GENERATION_MODEL.
- Gov Agent native text bridge, SDK adapter, image path, and limits: Tasks 1–2 and Task 5.
- Skill Creator generation and persisted metadata: Tasks 1–2 and Task 4.
- Health readiness requiring the target model: Task 1's ai-health.test.ts, existing health wiring, and Task 5's real contract.
- All platform Compose values and repository verification: Task 3.
- Fixtures and mock model server: Task 1.
- Current Gov Agent and Skill Creator operations documentation: Task 4.
- No fallback, no model-selection layer, no database migration: Global Constraints, Tasks 2 and 4.
- LightRAG, embeddings, reranking, extraction, VLM, AI-plane lock, and historical documents remain unchanged: Global Constraints, File Structure, and Task 5's excluded-scope diff.
- Installed-model text/tool/image smoke evidence: Task 5.

No requirement from the supplied design is left without a task or verification step.
