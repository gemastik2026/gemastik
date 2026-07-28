# Platform Gemma Model Cutover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the active platform's locked generation-model identity with `gemma4:31b` across configuration, Ollama requests, agent snapshots, sandbox and skill metadata, UI, tests, and current operator documentation.

**Architecture:** `systems/platform/web/lib/ai/types.ts` remains the single source of truth and exports both the `GENERATION_MODEL` value and its `GenerationModel` literal type. Runtime schemas, snapshot schemas, sandbox prompts/audits, skill revision metadata, and UI consume that contract; Compose and environment examples mirror the same exact tag, while tests deliberately retain the former tag only in negative hard-cutover cases.

**Tech Stack:** TypeScript 6, Next.js 16, React 19, Zod 4, Vitest 4, Playwright 1.61, Node.js 22, npm workspaces, Docker Compose, Ollama

## Global Constraints

- This is a hard cutover. It does not add compatibility for persisted platform snapshots that still contain `qwen3:14b`.
- The platform's single locked generation-model identity is exactly `gemma4:31b`.
- No fallback to Qwen is allowed.
- LightRAG's `qwen3:8b` keyword model is unchanged.
- The `nomic-embed-text` platform embedding model and its 768 dimensions are unchanged.
- Historical design specifications, plans, and Git history are not rewritten.
- Unrelated example model names used only for sanitization or generic behavior are unchanged.
- Existing snapshot schema versions 1 through 4 change their model literal in place; no migration or dual-model parser is introduced.
- Tests are changed before the production code they constrain.
- Node.js remains `>=22 <23` and npm remains `>=10 <11`; no dependency changes are required.

---

## File Structure

### Single locked model contract and configuration

- Modify `systems/platform/web/lib/ai/types.ts` — own the `gemma4:31b` value and `GenerationModel` literal type while preserving the embedding contract.
- Modify `systems/platform/web/lib/env.ts` — default `OLLAMA_MODEL` to the shared generation constant and reject every other value.
- Create `systems/platform/web/tests/unit/ai-gateway.test.ts` — assert the exact `/api/generate` request payload.
- Create `systems/platform/web/tests/unit/env.test.ts` — assert the default, accepted, and rejected `OLLAMA_MODEL` values.
- Modify `systems/platform/web/tests/unit/health-service.test.ts` — keep the projected healthy-model fixture aligned with Gemma.
- Modify `scripts/verify-compose-paths.mjs` — reject resolved platform Compose configurations whose web or worker service does not use `gemma4:31b`.
- Modify `.env.example` — expose the aggregate platform Gemma value while preserving the embedding value.
- Modify `systems/platform/.env.example` — expose the platform-specific Gemma value.
- Modify `systems/platform/compose.yml` — set production web and worker defaults to Gemma.
- Modify `systems/platform/compose.dev.yml` — set the development web value to Gemma.

### Versioned agent snapshots

- Modify `systems/platform/web/lib/agents/types.ts` — type every snapshot version's `model` with `GenerationModel`.
- Modify `systems/platform/web/lib/agents/version-schema.ts` — validate schema versions 1–4 against `GENERATION_MODEL` and create new v4 snapshots with it.
- Modify `systems/platform/web/tests/unit/agent-version-schema.test.ts` — accept and normalize Gemma snapshots and explicitly reject the former Qwen identity.
- Modify `systems/platform/web/tests/unit/agent-snapshot.test.ts` — assert new snapshots identify Gemma.
- Modify `systems/platform/web/tests/unit/gov-agent-published-agent.test.ts` — keep the published-agent schema fixture valid.
- Modify `systems/platform/web/tests/unit/version-diff.test.ts` — keep version-diff fixtures valid under the hard-cutover schema.
- Modify `systems/platform/web/tests/integration/publication.test.ts` — publish Gemma snapshot fixtures.

### Sandbox prompt, active-version validation, and audit metadata

- Modify `systems/platform/web/lib/sandbox/prompt.ts` — accept only `GenerationModel` in the locked-model prompt input.
- Modify `systems/platform/web/lib/sandbox/orchestrator.ts` — place `GENERATION_MODEL` in both answer-generation paths and all sandbox audit calls.
- Modify `systems/platform/web/lib/sandbox/production.ts` — reject old active-version snapshots and persist the generation model in audit metadata.
- Modify `systems/platform/web/tests/unit/sandbox-prompt.test.ts` — assert the Gemma prompt identity.
- Modify `systems/platform/web/tests/unit/sandbox-orchestrator.test.ts` — assert answer prompts and audit-port metadata identify Gemma.
- Modify `systems/platform/web/tests/unit/sandbox-production.test.ts` — use Gemma active-version fixtures and assert production audit JSON.
- Modify `systems/platform/web/tests/contract/sandbox.test.ts` — use a Gemma snapshot in the hosted sandbox contract.

### Skill-generation metadata and mock Ollama

- Modify `systems/platform/web/lib/skills/schema.ts` — constrain revision metadata to `GENERATION_MODEL | null`.
- Modify `systems/platform/web/lib/skills/service.ts` — type commit inputs with `GenerationModel | null`.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts` — write `GENERATION_MODEL` into saved revision metadata.
- Create `systems/platform/web/tests/unit/skill-model-metadata.test.ts` — accept Gemma and reject the former Qwen revision identity.
- Modify `systems/platform/web/tests/unit/skill-revision-service.test.ts` — assert Gemma metadata reaches the repository boundary.
- Modify `systems/platform/web/tests/e2e/helpers/skill-generator-server.ts` — advertise Gemma and reject generation payloads naming another model.

### UI and operations

- Modify `systems/platform/web/components/agents/identity-section.tsx` — render the shared locked generation constant.
- Modify `systems/platform/web/tests/components/agent-editor.test.tsx` — assert the Gemma locked-model display.
- Modify `docs/operations/agent-management-local.md` — diagnose missing Gemma as the platform model failure.
- Modify `docs/operations/agent-skill-studio.md` — document Gemma for the generator and revision metadata.

---

### Task 1: Lock configuration and Ollama generation requests to Gemma

**Files:**
- Create: `systems/platform/web/tests/unit/ai-gateway.test.ts`
- Create: `systems/platform/web/tests/unit/env.test.ts`
- Modify: `systems/platform/web/tests/unit/health-service.test.ts:20`
- Modify: `scripts/verify-compose-paths.mjs:28-82`
- Modify: `systems/platform/web/lib/ai/types.ts:1-3`
- Modify: `systems/platform/web/lib/env.ts:1-16`
- Modify: `.env.example:17`
- Modify: `systems/platform/.env.example:15`
- Modify: `systems/platform/compose.yml:27,84`
- Modify: `systems/platform/compose.dev.yml:9`

**Interfaces:**
- Consumes: `createAiGateway({ baseUrl: string, fetchImpl?: typeof fetch }): AiGateway`
- Produces: `GENERATION_MODEL: "gemma4:31b"`, `GenerationModel = typeof GENERATION_MODEL`, and `serverEnv().OLLAMA_MODEL: "gemma4:31b"`
- Preserves: `EMBEDDING_MODEL: "nomic-embed-text"` and `EMBEDDING_DIMENSIONS: 768`

- [ ] **Step 1: Add the failing Ollama generation-payload test**

Create `systems/platform/web/tests/unit/ai-gateway.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { createAiGateway } from "@/lib/ai/gateway";

describe("AI gateway locked generation model", () => {
  it("sends gemma4:31b to Ollama /api/generate", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      response: "Jawaban resmi.",
      total_duration: 1_000,
      prompt_eval_count: 12,
      eval_count: 4,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const gateway = createAiGateway({
      baseUrl: "http://127.0.0.1:11434",
      fetchImpl,
    });

    await gateway.generate({ prompt: "Jawab berdasarkan sumber resmi." });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:11434/api/generate");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "gemma4:31b",
      prompt: "Jawab berdasarkan sumber resmi.",
      stream: false,
    });
  });
});
```

- [ ] **Step 2: Add the failing server-environment tests**

Create `systems/platform/web/tests/unit/env.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverEnv } from "@/lib/env";

const originalEnv = { ...process.env };
const key = Buffer.alloc(32, 7).toString("base64");

function setValidServerEnvironment() {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key-at-least-20",
    SUPABASE_SECRET_KEY: "secret-key-at-least-20-characters",
    APP_URL: "http://localhost:3000",
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    GOV_AGENT_INSTITUTION_SLUG: "pemkab-bojonegoro",
    GOV_AGENT_AGENT_NAME: "PPID Agent",
    GOV_AGENT_VAULT_KEY: key,
    GOV_AGENT_COOKIE_HASH_KEY: key,
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:19621",
    LIGHTRAG_SERVICE_TOKEN: "lightrag-service-token-at-least-32-characters",
    LIGHTRAG_SIGNING_SECRET: key,
    LIGHTRAG_WORKSPACE_SECRET: key,
  });
  delete process.env.OLLAMA_MODEL;
}

describe("serverEnv locked generation model", () => {
  beforeEach(setValidServerEnvironment);

  afterEach(() => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, originalEnv);
  });

  it("defaults OLLAMA_MODEL to gemma4:31b", () => {
    expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:31b");
  });

  it("accepts the exact Gemma tag", () => {
    process.env.OLLAMA_MODEL = "gemma4:31b";
    expect(serverEnv().OLLAMA_MODEL).toBe("gemma4:31b");
  });

  it("rejects the former Qwen tag", () => {
    process.env.OLLAMA_MODEL = "qwen3:14b";
    expect(() => serverEnv()).toThrow();
  });
});
```

- [ ] **Step 3: Turn resolved Compose configuration into a failing Gemma contract**

In `scripts/verify-compose-paths.mjs`, replace the current `platform-web` environment block and add the worker check:

```js
if (config.services?.["platform-web"]) {
  const platformEnvironment = config.services["platform-web"].environment ?? {};
  for (const variable of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_SECRET_KEY",
    "APP_URL",
  ]) {
    if (!(variable in platformEnvironment)) {
      failures.push(`platform-web: missing required environment variable: ${variable}`);
    }
  }
  if (platformEnvironment.OLLAMA_MODEL !== "gemma4:31b") {
    failures.push(
      `platform-web: OLLAMA_MODEL must be gemma4:31b, found: ${platformEnvironment.OLLAMA_MODEL ?? "<missing>"}`,
    );
  }
}

if (
  config.services?.["platform-knowledge-worker"]
  && config.services["platform-knowledge-worker"].environment?.OLLAMA_MODEL !== "gemma4:31b"
) {
  failures.push(
    `platform-knowledge-worker: OLLAMA_MODEL must be gemma4:31b, found: ${
      config.services["platform-knowledge-worker"].environment?.OLLAMA_MODEL ?? "<missing>"
    }`,
  );
}
```

- [ ] **Step 4: Run the new contracts and verify they fail for the old model**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/ai-gateway.test.ts tests/unit/env.test.ts
npm run verify:compose
```

Expected: the Vitest command fails because the gateway and environment return `qwen3:14b`; Compose verification fails with `OLLAMA_MODEL must be gemma4:31b`.

- [ ] **Step 5: Change the single source of truth and environment schema**

Apply these edits:

```diff
diff --git a/systems/platform/web/lib/ai/types.ts b/systems/platform/web/lib/ai/types.ts
@@
-export const GENERATION_MODEL = "qwen3:14b" as const;
+export const GENERATION_MODEL = "gemma4:31b" as const;
+export type GenerationModel = typeof GENERATION_MODEL;
 export const EMBEDDING_MODEL = "nomic-embed-text" as const;
 export const EMBEDDING_DIMENSIONS = 768 as const;
diff --git a/systems/platform/web/lib/env.ts b/systems/platform/web/lib/env.ts
@@
 import { z } from "zod";
+import { GENERATION_MODEL } from "@/lib/ai/types";
@@
-  OLLAMA_MODEL: z.literal("qwen3:14b").default("qwen3:14b"),
+  OLLAMA_MODEL: z.literal(GENERATION_MODEL).default(GENERATION_MODEL),
```

`systems/platform/web/lib/ai/gateway.ts` already sends `GENERATION_MODEL` to `/api/generate`, so no gateway implementation edit is needed after changing the constant.

- [ ] **Step 6: Change production, development, and example environment values**

Apply these exact replacements:

```diff
diff --git a/.env.example b/.env.example
@@
-OLLAMA_MODEL=qwen3:14b
+OLLAMA_MODEL=gemma4:31b
 OLLAMA_EMBEDDING_MODEL=nomic-embed-text
diff --git a/systems/platform/.env.example b/systems/platform/.env.example
@@
-OLLAMA_MODEL=qwen3:14b
+OLLAMA_MODEL=gemma4:31b
diff --git a/systems/platform/compose.yml b/systems/platform/compose.yml
@@
-      OLLAMA_MODEL: ${OLLAMA_MODEL:-qwen3:14b}
+      OLLAMA_MODEL: ${OLLAMA_MODEL:-gemma4:31b}
@@
-      OLLAMA_MODEL: ${OLLAMA_MODEL:-qwen3:14b}
+      OLLAMA_MODEL: ${OLLAMA_MODEL:-gemma4:31b}
diff --git a/systems/platform/compose.dev.yml b/systems/platform/compose.dev.yml
@@
-      OLLAMA_MODEL: qwen3:14b
+      OLLAMA_MODEL: gemma4:31b
```

- [ ] **Step 7: Align the safe platform-health fixture**

In `systems/platform/web/tests/unit/health-service.test.ts`, change only the model fixture:

```diff
-      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: ["qwen3:14b"], prompt: "private" }),
+      checkAi: vi.fn().mockResolvedValue({ status: "healthy", models: ["gemma4:31b"], prompt: "private" }),
```

- [ ] **Step 8: Run the locked-model tests and Compose verifier**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/ai-gateway.test.ts tests/unit/env.test.ts tests/unit/health-service.test.ts
npm run verify:compose
```

Expected: all three Vitest files pass, every resolved platform web/worker service uses `gemma4:31b`, and Compose verification exits 0.

- [ ] **Step 9: Commit the configuration and gateway contract**

```bash
git add .env.example systems/platform/.env.example systems/platform/compose.yml systems/platform/compose.dev.yml scripts/verify-compose-paths.mjs systems/platform/web/lib/ai/types.ts systems/platform/web/lib/env.ts systems/platform/web/tests/unit/ai-gateway.test.ts systems/platform/web/tests/unit/env.test.ts systems/platform/web/tests/unit/health-service.test.ts
git commit -m "feat(platform): lock generation config to gemma4"
```

---

### Task 2: Hard-cut versioned agent snapshots to Gemma

**Files:**
- Modify: `systems/platform/web/tests/unit/agent-version-schema.test.ts:8-25,135-183`
- Modify: `systems/platform/web/tests/unit/agent-snapshot.test.ts:5-12`
- Modify: `systems/platform/web/tests/unit/gov-agent-published-agent.test.ts:5-24`
- Modify: `systems/platform/web/tests/unit/version-diff.test.ts:4-10`
- Modify: `systems/platform/web/tests/integration/publication.test.ts:52-61`
- Modify: `systems/platform/web/lib/agents/types.ts:1,79-109`
- Modify: `systems/platform/web/lib/agents/version-schema.ts:1-3,181-243,331-337`

**Interfaces:**
- Consumes: `GENERATION_MODEL: "gemma4:31b"` and `GenerationModel`
- Produces: `AgentVersionSnapshotV1` through `AgentVersionSnapshotV4` with `model: GenerationModel`; `parseAgentVersionSnapshot(value)` rejects `qwen3:14b`; `sortSnapshotData(normalized)` emits `gemma4:31b`
- Preserves: snapshot schema version numbers 1–4 and `embeddingModel: "nomic-embed-text"`

- [ ] **Step 1: Change snapshot tests to require Gemma and reject the old identity**

Apply the fixture and assertion changes:

```diff
diff --git a/systems/platform/web/tests/unit/agent-version-schema.test.ts b/systems/platform/web/tests/unit/agent-version-schema.test.ts
@@
-  model: "qwen3:14b",
+  model: "gemma4:31b",
@@
   it("accepts a valid v1 snapshot", () => {
     const result = parseAgentVersionSnapshot(v1Snapshot);
     expect(result.schemaVersion).toBe(1);
   });
+
+  it("rejects the former Qwen identity without a compatibility parser", () => {
+    expect(() => parseAgentVersionSnapshot({
+      ...v1Snapshot,
+      model: "qwen3:14b",
+    })).toThrow("Invalid agent version snapshot");
+  });
@@
-    expect(v4.model).toBe("qwen3:14b");
+    expect(v4.model).toBe("gemma4:31b");
diff --git a/systems/platform/web/tests/unit/agent-snapshot.test.ts b/systems/platform/web/tests/unit/agent-snapshot.test.ts
@@
-    expect(snapshot.model).toBe("qwen3:14b");
+    expect(snapshot.model).toBe("gemma4:31b");
diff --git a/systems/platform/web/tests/unit/gov-agent-published-agent.test.ts b/systems/platform/web/tests/unit/gov-agent-published-agent.test.ts
@@
-      model: "qwen3:14b",
+      model: "gemma4:31b",
diff --git a/systems/platform/web/tests/unit/version-diff.test.ts b/systems/platform/web/tests/unit/version-diff.test.ts
@@
-    model: "qwen3:14b",
+    model: "gemma4:31b",
diff --git a/systems/platform/web/tests/integration/publication.test.ts b/systems/platform/web/tests/integration/publication.test.ts
@@
-      model: "qwen3:14b",
+      model: "gemma4:31b",
```

- [ ] **Step 2: Run the snapshot tests and verify the production schema still fails them**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/agent-version-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/gov-agent-published-agent.test.ts tests/unit/version-diff.test.ts
```

Expected: failures show that `gemma4:31b` is not accepted or produced while the old literal remains in the snapshot schema.

- [ ] **Step 3: Type all snapshot versions with the shared literal type**

Apply this edit to `systems/platform/web/lib/agents/types.ts`:

```diff
 import type { OperationAccessPolicy, RuntimeResourceDeclaration } from "@/lib/runtime/access-policy";
+import type { GenerationModel } from "@/lib/ai/types";
@@
 export type AgentVersionSnapshotV1 = Omit<AgentDraft, "lockVersion" | "institutionId" | "runtime" | "scenarios" | "skills"> & {
   schemaVersion: 1;
-  model: "qwen3:14b";
+  model: GenerationModel;
   embeddingModel: "nomic-embed-text";
```

Versions 2–4 inherit `model` from `AgentVersionSnapshotV1`, so this one type boundary covers all four versions.

- [ ] **Step 4: Change every snapshot schema literal and new-snapshot constructor**

In `systems/platform/web/lib/agents/version-schema.ts`, add the import and replace all five runtime literals:

```diff
 import type { OperationAccessPolicy, RuntimeResourceDeclaration, AccessMode, DataClassification } from "@/lib/runtime/access-policy";
 import type { AgentDraft, AgentVersionSnapshot, AgentVersionSnapshotV2, AgentVersionSnapshotV3, AgentVersionSnapshotV4, NormalizedAgentDraft, NormalizedSkillDraft } from "./types";
+import { GENERATION_MODEL } from "@/lib/ai/types";
 import { z } from "zod";
@@
-  model: z.literal("qwen3:14b"),
+  model: z.literal(GENERATION_MODEL),
@@
-  model: z.literal("qwen3:14b"),
+  model: z.literal(GENERATION_MODEL),
@@
-  model: z.literal("qwen3:14b"),
+  model: z.literal(GENERATION_MODEL),
@@
-  model: z.literal("qwen3:14b"),
+  model: z.literal(GENERATION_MODEL),
@@
-    model: "qwen3:14b",
+    model: GENERATION_MODEL,
```

- [ ] **Step 5: Run unit and hosted publication coverage**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/agent-version-schema.test.ts tests/unit/agent-snapshot.test.ts tests/unit/gov-agent-published-agent.test.ts tests/unit/version-diff.test.ts
npm --workspace @gemastik/platform-web run test:integration -- tests/integration/publication.test.ts
```

Expected: unit tests pass; the publication suite passes when its confirmed development Supabase gate is enabled, otherwise Vitest reports it skipped rather than failing collection or types.

- [ ] **Step 6: Commit the snapshot hard cutover**

```bash
git add systems/platform/web/lib/agents/types.ts systems/platform/web/lib/agents/version-schema.ts systems/platform/web/tests/unit/agent-version-schema.test.ts systems/platform/web/tests/unit/agent-snapshot.test.ts systems/platform/web/tests/unit/gov-agent-published-agent.test.ts systems/platform/web/tests/unit/version-diff.test.ts systems/platform/web/tests/integration/publication.test.ts
git commit -m "feat(platform): hard-cut agent snapshots to gemma4"
```

---

### Task 3: Record Gemma in sandbox prompts and runtime audit metadata

**Files:**
- Modify: `systems/platform/web/tests/unit/sandbox-prompt.test.ts:36-87`
- Modify: `systems/platform/web/tests/unit/sandbox-orchestrator.test.ts:45-90,174-181`
- Modify: `systems/platform/web/tests/unit/sandbox-production.test.ts:36-70,136`
- Modify: `systems/platform/web/tests/contract/sandbox.test.ts:186-249`
- Modify: `systems/platform/web/lib/sandbox/prompt.ts:1-3,56-65`
- Modify: `systems/platform/web/lib/sandbox/orchestrator.ts:3-6,83-90,156-173,288-294,370-373,396-402,440-443`
- Modify: `systems/platform/web/lib/sandbox/production.ts:3-15,57-64,388-399`

**Interfaces:**
- Consumes: `GENERATION_MODEL: "gemma4:31b"` and `GenerationModel`
- Produces: `buildAnswerPrompt({ model: GenerationModel, ... }): string`; `SandboxPorts.appendAudit({ ..., model: GenerationModel }): Promise<void>`
- Persists: audit event metadata `{ target, status, latencyMs, model: "gemma4:31b" }`
- Preserves: existing sandbox database columns, trace sanitization, snapshot schema version handling, and public result shape

- [ ] **Step 1: Change prompt tests and add an orchestrator trace/audit assertion**

Apply the prompt fixture replacements:

```diff
diff --git a/systems/platform/web/tests/unit/sandbox-prompt.test.ts b/systems/platform/web/tests/unit/sandbox-prompt.test.ts
@@
-      model: "qwen3:14b",
+      model: "gemma4:31b",
@@
-    expect(prompt).toContain("qwen3:14b");
+    expect(prompt).toContain("gemma4:31b");
+    expect(prompt).not.toContain("qwen3:14b");
@@
-      model: "qwen3:14b",
+      model: "gemma4:31b",
```

Add this test inside `describe("sandbox orchestration", ...)` in `systems/platform/web/tests/unit/sandbox-orchestrator.test.ts`:

```ts
  it("records the locked Gemma identity in answer prompts and audit metadata", async () => {
    const sandbox = harness();

    await sandbox.runSandbox(baseInput);

    const generate = vi.mocked(sandbox.ports.generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].prompt).toContain(
      "Locked model identity: gemma4:31b.",
    );
    expect(generate.mock.calls[1][0].prompt).not.toContain("qwen3:14b");
    expect(sandbox.ports.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemma4:31b" }),
    );
  });
```

- [ ] **Step 2: Add a production audit-metadata assertion and update active-version fixtures**

Extend the hoisted mock in `systems/platform/web/tests/unit/sandbox-production.test.ts`:

```diff
 const mocks = vi.hoisted(() => ({
   getAgentEditorData: vi.fn(),
   from: vi.fn(),
   insertedRuns: [] as Array<Record<string, unknown>>,
+  insertedAudits: [] as Array<Record<string, unknown>>,
 }));
@@
     vi.clearAllMocks();
     mocks.insertedRuns.length = 0;
+    mocks.insertedAudits.length = 0;
@@
-      if (table === "agent_versions") return query({ data: { id: ids.version, agent_id: ids.agent, institution_id: ids.institution, snapshot: { ...draft(ids.snapshotSource, ids.snapshotScenario), institutionId: undefined, lockVersion: undefined, schemaVersion: 1, model: "qwen3:14b", embeddingModel: "nomic-embed-text" } }, error: null });
+      if (table === "agent_versions") return query({ data: { id: ids.version, agent_id: ids.agent, institution_id: ids.institution, snapshot: { ...draft(ids.snapshotSource, ids.snapshotScenario), institutionId: undefined, lockVersion: undefined, schemaVersion: 1, model: "gemma4:31b", embeddingModel: "nomic-embed-text" } }, error: null });
@@
       if (table === "sandbox_runs") return { insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => { mocks.insertedRuns.push(payload); return { error: null }; }) };
+      if (table === "audit_events") return { insert: vi.fn().mockImplementation(async (payload: Record<string, unknown>) => { mocks.insertedAudits.push(payload); return { error: null }; }) };
```

Add this test before the closing `});`:

```ts
  it("persists the Gemma identity in sandbox audit metadata", async () => {
    await productionSandboxPorts.appendAudit({
      actorId: ids.actor,
      institutionId: ids.institution,
      runId: ids.run,
      target: "draft",
      status: "completed",
      latencyMs: 12,
      model: "gemma4:31b",
    });

    expect(mocks.insertedAudits.at(-1)).toMatchObject({
      action: "sandbox.run",
      metadata: {
        target: "draft",
        status: "completed",
        latencyMs: 12,
        model: "gemma4:31b",
      },
    });
  });
```

Change the hosted contract fixture in `systems/platform/web/tests/contract/sandbox.test.ts`:

```diff
-      model: "qwen3:14b",
+      model: "gemma4:31b",
```

- [ ] **Step 3: Run sandbox tests and verify they fail against the old runtime literals**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/sandbox-prompt.test.ts tests/unit/sandbox-orchestrator.test.ts tests/unit/sandbox-production.test.ts
```

Expected: prompt/orchestrator assertions fail for the old Qwen value, the production fixture is rejected, and `appendAudit` does not yet accept or persist `model`.

- [ ] **Step 4: Type the answer prompt with the shared model contract**

Apply this edit to `systems/platform/web/lib/sandbox/prompt.ts`:

```diff
 import { sanitizeTrace } from "@/lib/mcp/sanitize";
+import type { GenerationModel } from "@/lib/ai/types";
 import type { LoadedSandboxTarget, SandboxRetrievalTrace } from "./types";
@@
 export function buildAnswerPrompt(input: {
-  model: "qwen3:14b";
+  model: GenerationModel;
```

- [ ] **Step 5: Use Gemma in both orchestration paths and every audit call**

In `systems/platform/web/lib/sandbox/orchestrator.ts`, import the value and type:

```diff
-import type { GenerateRequest } from "@/lib/ai/types";
+import {
+  GENERATION_MODEL,
+  type GenerateRequest,
+  type GenerationModel,
+} from "@/lib/ai/types";
```

Extend the audit port input:

```diff
   appendAudit(input: {
     actorId: string;
     institutionId: string;
     runId: string;
     target: "draft" | "active_version";
     status: SandboxRunResult["status"];
     latencyMs: number;
+    model: GenerationModel;
   }): Promise<void>;
```

Add `model: GENERATION_MODEL` to the three audit calls:

```ts
    await ports.appendAudit({
      actorId: run.actorId,
      institutionId: run.institutionId,
      runId: run.runId,
      target: run.target,
      status: run.status,
      latencyMs: run.latencyMs,
      model: GENERATION_MODEL,
    });
```

```ts
      await ports.appendAudit({
        actorId: input.actorId,
        institutionId: input.institutionId,
        runId: failed.runId,
        target: failed.target,
        status: failed.status,
        latencyMs: failed.latencyMs,
        model: GENERATION_MODEL,
      });
```

```ts
    await ports.appendAudit({
      actorId: input.actorId,
      institutionId: input.institutionId,
      runId: finalized.runId,
      target: finalized.target,
      status: finalized.status,
      latencyMs: finalized.latencyMs,
      model: GENERATION_MODEL,
    });
```

Replace both answer-prompt literals:

```diff
-          model: "qwen3:14b", agent: loaded.agent, skill, input: input.input, answerIntent: decision.answerIntent,
+          model: GENERATION_MODEL, agent: loaded.agent, skill, input: input.input, answerIntent: decision.answerIntent,
@@
-            model: "qwen3:14b", agent: loaded.agent, skill, input: existing.input,
+            model: GENERATION_MODEL, agent: loaded.agent, skill, input: existing.input,
```

- [ ] **Step 6: Validate active snapshots and persist audits with the shared constant**

Apply these edits to `systems/platform/web/lib/sandbox/production.ts`:

```diff
 import { randomUUID } from "node:crypto";
 import { z } from "zod";
+import { GENERATION_MODEL } from "@/lib/ai/types";
@@
-  if (candidate.schemaVersion !== 1 || candidate.model !== "qwen3:14b") {
+  if (candidate.schemaVersion !== 1 || candidate.model !== GENERATION_MODEL) {
@@
-      metadata: { target: input.target, status: input.status, latencyMs: input.latencyMs },
+      metadata: {
+        target: input.target,
+        status: input.status,
+        latencyMs: input.latencyMs,
+        model: input.model,
+      },
```

- [ ] **Step 7: Run unit and hosted sandbox coverage**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/sandbox-prompt.test.ts tests/unit/sandbox-orchestrator.test.ts tests/unit/sandbox-production.test.ts
RUN_SANDBOX_CONTRACT=true SUPABASE_TEST_TARGET_CONFIRMED=true npm --workspace @gemastik/platform-web test -- tests/contract/sandbox.test.ts
```

Expected: unit tests pass; with the explicitly confirmed development dependencies available, the hosted contract accepts the Gemma snapshot and passes. Without those gates, run the first command now and record the gated contract for release verification.

- [ ] **Step 8: Commit sandbox model metadata**

```bash
git add systems/platform/web/lib/sandbox/prompt.ts systems/platform/web/lib/sandbox/orchestrator.ts systems/platform/web/lib/sandbox/production.ts systems/platform/web/tests/unit/sandbox-prompt.test.ts systems/platform/web/tests/unit/sandbox-orchestrator.test.ts systems/platform/web/tests/unit/sandbox-production.test.ts systems/platform/web/tests/contract/sandbox.test.ts
git commit -m "feat(platform): record gemma4 in sandbox runtime"
```

---

### Task 4: Store Gemma in skill-generation revision metadata

**Files:**
- Create: `systems/platform/web/tests/unit/skill-model-metadata.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-revision-service.test.ts:39-98`
- Modify: `systems/platform/web/tests/e2e/helpers/skill-generator-server.ts:3-5,43-64`
- Modify: `systems/platform/web/lib/skills/schema.ts:1-3,46-54`
- Modify: `systems/platform/web/lib/skills/service.ts:1-21,30-41`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts:3-16,23-31,51-62,102-113`

**Interfaces:**
- Consumes: `GENERATION_MODEL: "gemma4:31b"` and `GenerationModel`
- Produces: `skillCommitInputSchema` with `modelName: "gemma4:31b" | null`; skill revision `commit` and `commitPrepared` inputs with `modelName: GenerationModel | null`
- Persists: `CommitRevisionRecord.modelName` receives `gemma4:31b` from management actions
- Preserves: nullable model metadata for revisions that genuinely have no generation model and all skill-package validation/storage behavior

- [ ] **Step 1: Add a failing skill metadata schema test**

Create `systems/platform/web/tests/unit/skill-model-metadata.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { skillCommitInputSchema } from "@/lib/skills/schema";

const validInput = {
  agentId: "00000000-0000-4000-8000-000000000701",
  skillId: null,
  expectedLockVersion: 1,
  source: "ai" as const,
  modelName: "gemma4:31b",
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

describe("skill generation model metadata", () => {
  it("accepts the locked Gemma identity", () => {
    expect(skillCommitInputSchema.parse(validInput).modelName).toBe("gemma4:31b");
  });

  it("rejects the former Qwen identity", () => {
    expect(skillCommitInputSchema.safeParse({
      ...validInput,
      modelName: "qwen3:14b",
    }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Add a failing repository-boundary metadata assertion**

Add this test to `systems/platform/web/tests/unit/skill-revision-service.test.ts`:

```ts
  it("passes the locked Gemma identity to committed AI revision metadata", async () => {
    const repo = repository();
    const service = createSkillRevisionService(repo);

    await service.commit({
      actorId: "00000000-0000-4000-8000-000000000001",
      institutionId: "00000000-0000-4000-8000-000000000002",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      expectedLockVersion: 1,
      source: "ai",
      modelName: "gemma4:31b",
      files: [{ path: "SKILL.md", bytes: Buffer.from(markdown) }],
    });

    expect(repo.commitRevision).toHaveBeenCalledWith(
      expect.objectContaining({ source: "ai", modelName: "gemma4:31b" }),
    );
  });
```

- [ ] **Step 3: Make the E2E mock require Gemma generation requests**

In `systems/platform/web/tests/e2e/helpers/skill-generator-server.ts`, update the constant and validate the parsed payload before selecting a response:

```diff
-const MODEL = "qwen3:14b";
+const MODEL = "gemma4:31b";
@@
       try {
         const parsed = JSON.parse(body);
+        if (parsed.model !== MODEL) {
+          res.statusCode = 400;
+          res.end(JSON.stringify({ error: `expected model ${MODEL}` }));
+          return;
+        }
         const prompt = (parsed.prompt ?? "") as string;
```

- [ ] **Step 4: Run the skill metadata tests and verify they fail on the old literal**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/skill-model-metadata.test.ts tests/unit/skill-revision-service.test.ts
```

Expected: the schema rejects `gemma4:31b`, and the service type still permits only the old literal.

- [ ] **Step 5: Bind skill schema and service types to the shared contract**

Apply these edits:

```diff
diff --git a/systems/platform/web/lib/skills/schema.ts b/systems/platform/web/lib/skills/schema.ts
@@
 import { z } from "zod";
+import { GENERATION_MODEL } from "@/lib/ai/types";
@@
-  modelName: z.literal("qwen3:14b").nullable(),
+  modelName: z.literal(GENERATION_MODEL).nullable(),
diff --git a/systems/platform/web/lib/skills/service.ts b/systems/platform/web/lib/skills/service.ts
@@
 import { randomUUID } from "node:crypto";
+import type { GenerationModel } from "@/lib/ai/types";
@@
-  modelName: "qwen3:14b" | null;
+  modelName: GenerationModel | null;
@@
-  modelName: "qwen3:14b" | null;
+  modelName: GenerationModel | null;
```

- [ ] **Step 6: Write the shared model value from every skill save path**

In `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`, add the import:

```ts
import { GENERATION_MODEL } from "@/lib/ai/types";
```

Replace all three metadata literals:

```diff
-    modelName: "qwen3:14b",
+    modelName: GENERATION_MODEL,
@@
-      modelName: "qwen3:14b",
+      modelName: GENERATION_MODEL,
@@
-    modelName: "qwen3:14b",
+    modelName: GENERATION_MODEL,
```

- [ ] **Step 7: Run skill unit coverage and the gated Studio E2E**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/unit/skill-model-metadata.test.ts tests/unit/skill-revision-service.test.ts tests/unit/skill-generator.test.ts
RUN_PLATFORM_E2E=true RUN_PLATFORM_E2E_CLEANUP=true SUPABASE_AUTH_TEST_NO_EMAIL=true SUPABASE_TEST_TARGET_CONFIRMED=true npm --workspace @gemastik/platform-web run test:e2e -- agent-skill-studio.spec.ts --project desktop-chromium
```

Expected: unit tests pass. With the confirmed development E2E environment, the mock advertises `gemma4:31b`, rejects any other request model, and the desktop Studio scenarios pass.

- [ ] **Step 8: Commit skill generation metadata**

```bash
git add systems/platform/web/lib/skills/schema.ts systems/platform/web/lib/skills/service.ts 'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts' systems/platform/web/tests/unit/skill-model-metadata.test.ts systems/platform/web/tests/unit/skill-revision-service.test.ts systems/platform/web/tests/e2e/helpers/skill-generator-server.ts
git commit -m "feat(platform): tag skill revisions with gemma4"
```

---

### Task 5: Update the locked-model UI and current operator documentation

**Files:**
- Modify: `systems/platform/web/tests/components/agent-editor.test.tsx:75-84`
- Modify: `systems/platform/web/components/agents/identity-section.tsx:1-14`
- Modify: `docs/operations/agent-management-local.md:120-125`
- Modify: `docs/operations/agent-skill-studio.md:6-10,107-114`

**Interfaces:**
- Consumes: `GENERATION_MODEL: "gemma4:31b"`
- Produces: locked management UI copy and current operator guidance naming `gemma4:31b`
- Preserves: the UI's `nomic-embed-text` display and the Studio runbook's embedding rows

- [ ] **Step 1: Change the component test to require the Gemma label**

In `systems/platform/web/tests/components/agent-editor.test.tsx`, change the locked model assertion:

```diff
-    expect(screen.getByText("qwen3:14b")).toBeInTheDocument();
+    expect(screen.getByText("gemma4:31b")).toBeInTheDocument();
     expect(screen.getByText("nomic-embed-text")).toBeInTheDocument();
```

- [ ] **Step 2: Run the component test and verify it fails on the old label**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/components/agent-editor.test.tsx
```

Expected: failure reports that `gemma4:31b` is not present.

- [ ] **Step 3: Render the single source of truth in the client component**

Apply this edit to `systems/platform/web/components/agents/identity-section.tsx`:

```diff
 import { useFormContext } from "react-hook-form";
 import { Input } from "@/components/ui/input";
 import { Textarea } from "@/components/ui/textarea";
+import { GENERATION_MODEL } from "@/lib/ai/types";
 import type { AgentDraft } from "@/lib/agents/types";
@@
-      <div><dt className="text-sm text-muted-foreground">Model percakapan</dt><dd>qwen3:14b</dd></div>
+      <div><dt className="text-sm text-muted-foreground">Model percakapan</dt><dd>{GENERATION_MODEL}</dd></div>
       <div><dt className="text-sm text-muted-foreground">Model embedding</dt><dd>nomic-embed-text</dd></div>
```

- [ ] **Step 4: Update active operator guidance**

Apply these documentation replacements:

```diff
diff --git a/docs/operations/agent-management-local.md b/docs/operations/agent-management-local.md
@@
-- `tunnel/ollama/model`: confirm the SSH endpoint and loopback bind, then check `/api/tags`. A missing `qwen3:14b`, missing `nomic-embed-text`, non-768 embedding, or remote HTTP exposure is an environment/model failure.
+- `tunnel/ollama/model`: confirm the SSH endpoint and loopback bind, then check `/api/tags`. A missing `gemma4:31b`, missing `nomic-embed-text`, non-768 embedding, or remote HTTP exposure is an environment/model failure.
diff --git a/docs/operations/agent-skill-studio.md b/docs/operations/agent-skill-studio.md
@@
-- **Skill generator** calls Ollama (`qwen3:14b`) via the AI gateway at
+- **Skill generator** calls Ollama (`gemma4:31b`) via the AI gateway at
@@
-| Generation model | `qwen3:14b` |
+| Generation model | `gemma4:31b` |
```

- [ ] **Step 5: Run the component test**

Run:

```bash
npm --workspace @gemastik/platform-web test -- tests/components/agent-editor.test.tsx
```

Expected: PASS with both `gemma4:31b` and `nomic-embed-text` visible.

- [ ] **Step 6: Commit UI and operations copy**

```bash
git add systems/platform/web/components/agents/identity-section.tsx systems/platform/web/tests/components/agent-editor.test.tsx docs/operations/agent-management-local.md docs/operations/agent-skill-studio.md
git commit -m "docs(platform): show gemma4 as locked model"
```

---

### Task 6: Prove full cutover consistency and preserve excluded models

**Files:**
- Verify only; no production files are created or modified in this task.

**Interfaces:**
- Consumes: all contracts produced by Tasks 1–5
- Produces: evidence that active platform runtime/config/docs contain no former generation-model identity, negative tests retain intentional rejection coverage, and excluded LightRAG/embedding identities remain present

- [ ] **Step 1: Run the complete platform unit suite**

Run:

```bash
npm --workspace @gemastik/platform-web test
```

Expected: all platform Vitest unit, component, and ungated contract tests pass; gated suites report skips only for their documented external prerequisites.

- [ ] **Step 2: Run the platform integration suite**

Run:

```bash
npm --workspace @gemastik/platform-web run test:integration
```

Expected: all enabled integration tests pass; hosted tests skip cleanly unless the confirmed development Supabase variables are present.

- [ ] **Step 3: Run static analysis and the production build**

Run:

```bash
npm --workspace @gemastik/platform-web run lint
npm --workspace @gemastik/platform-web run typecheck
npm --workspace @gemastik/platform-web run build
```

Expected: all three commands exit 0 with no TypeScript literal mismatch, client/server import violation, lint error, or Next.js build error.

- [ ] **Step 4: Run configuration and AI-plane consistency verifiers**

Run:

```bash
npm run verify:compose
node scripts/verify-lightrag-cutover.mjs
```

Expected: Compose verification exits 0 and the AI-plane verifier prints `LIGHTRAG_CUTOVER_OK`.

- [ ] **Step 5: Confirm the former platform model is absent from active runtime, configuration, UI, and operations**

Run:

```bash
rg -n 'qwen3:14b' \
  .env.example \
  systems/platform/.env.example \
  systems/platform/compose.yml \
  systems/platform/compose.dev.yml \
  systems/platform/web/app \
  systems/platform/web/components \
  systems/platform/web/lib \
  docs/operations
```

Expected: no matches and `rg` exits 1. Do not alter historical files under `docs/superpowers/specs` or `docs/superpowers/plans`.

- [ ] **Step 6: Confirm old-model test references are negative hard-cutover cases only**

Run:

```bash
rg -n 'qwen3:14b' systems/platform/web/tests
```

Expected: matches exist only in:

```text
systems/platform/web/tests/unit/env.test.ts
systems/platform/web/tests/unit/agent-version-schema.test.ts
systems/platform/web/tests/unit/sandbox-prompt.test.ts
systems/platform/web/tests/unit/sandbox-orchestrator.test.ts
systems/platform/web/tests/unit/skill-model-metadata.test.ts
```

The environment, snapshot, and skill-schema matches assert rejection. The sandbox matches assert that generated prompt text does not contain the former identity.

- [ ] **Step 7: Confirm Gemma is wired through every active platform surface**

Run:

```bash
rg -n 'gemma4:31b' \
  .env.example \
  systems/platform/.env.example \
  systems/platform/compose.yml \
  systems/platform/compose.dev.yml \
  systems/platform/web/app \
  systems/platform/web/components \
  systems/platform/web/lib \
  systems/platform/web/tests \
  docs/operations/agent-management-local.md \
  docs/operations/agent-skill-studio.md
```

Expected: matches cover the generation constant, environment tests/defaults, Compose web and worker services, snapshot fixtures and rejection paths, sandbox prompts/audits, skill metadata, E2E mock, UI label, and both current runbooks.

- [ ] **Step 8: Confirm excluded model roles remain unchanged**

Run:

```bash
rg -n 'qwen3:8b' systems/platform/web/lib/lightrag/contracts.ts docs/operations/lightrag-ai-plane.md
rg -n 'nomic-embed-text' .env.example systems/platform/web/lib/ai/types.ts systems/platform/web/lib/agents systems/platform/web/components/agents/identity-section.tsx docs/operations/agent-skill-studio.md
```

Expected: `qwen3:8b` remains the LightRAG keyword literal/documented role; `nomic-embed-text` remains the platform embedding constant, snapshot literal, UI label, environment example, and operations value.

- [ ] **Step 9: Review the final diff for historical and unrelated-file isolation**

Run:

```bash
git status --short
git diff --check
git diff --stat
git diff -- docs/superpowers/specs docs/superpowers/plans
```

Expected: `git diff --check` exits 0; tracked historical specifications and pre-existing plans have no implementation diff; the pre-existing untracked `skills-reference/` directory remains untouched. This plan path is ignored for newly created files by the repository's current `.gitignore`, so it is available for execution without appearing in the implementation diff.
