# Agent Skills API, Evaluation Removal, and Attachment Pipeline Simplification — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Bearer-token REST API (`/api/v1/skills/*`) that lets AI coding agents drive the full skill lifecycle and citizen conversations for iterative skill refinement; delete the in-platform evaluation system; simplify the attachment pipeline (plaintext storage, MinerU parse-to-markdown for documents, native vision input for images).

**Architecture:** Three phases executed in order. **Phase B** removes the evaluation system (lib, routes, UI, table, tests, docs). **Phase C** rewrites the attachment pipeline in place: finalize stores plaintext and routes images→instant-ready / documents→`parse_document` jobs that call the LightRAG adapter's parse-jobs API; `read_turn_attachments`/`suggest_attachment_fields` become markdown-context providers; the turn runner injects `input_image` parts. **Phase A** adds `lib/api/auth.ts` (Bearer, active/next rotation, timing-safe), eleven `/api/v1/skills/*` route files reusing the studio service layer, Bearer as an alternative caller on all `/api/gov-agent/**` routes, plus a reference script and runbook.

**Tech Stack:** Next.js 16 App Router (route handlers), Supabase (Postgres RPCs + Storage), zod 4, `@openai/agents` v0.14 (chat_completions against Ollama), Vitest (unit + integration), Playwright (e2e), tsx (scripts/workers).

**Spec:** `docs/superpowers/specs/2026-07-29-agent-skills-api-design.md`

---

## Planning discoveries (read before executing)

These are spec-vs-code facts verified during planning. The resolutions are baked into the tasks.

1. **Gov-Agent conversation model is `qwen3:14b`, not `gemma4:e2b-it-bf16`.** The spec's current-state section claims `gemma4:e2b-it-bf16`; the code pins `GOV_AGENT_MODEL = GENERATION_MODEL = "qwen3:14b"` (`lib/gov-agent/sdk-bootstrap.ts:14`). Vision input requires a multimodal model. **Resolution:** Task 12 makes the conversation model env-configurable via a new optional `GOV_AGENT_MODEL` env var defaulting to `gemma4:e2b-it-bf16` (the spec's named model). `GENERATION_MODEL`/`OLLAMA_MODEL` (skill authoring) is untouched.
2. **`ATTACHMENT_ENCRYPTION_KEY` in the spec is actually `GOV_AGENT_ATTACHMENT_KEY`** in code (`lib/env.ts:23`, `.env.example`, `systems/platform/compose.yml`).
3. **The skill lifecycle RPCs reject service-role callers today.** `private.assert_resource_admin` (`supabase/migrations/20260727014931_platform_central_skills_mcp_scope.sql:202`) raises when `auth.uid()` ≠ `p_actor_id`; under the service-role key `auth.uid()` is NULL, so every server-side commit would fail (the hosted DB predates this migration, which is why the studio works in production). Also, `commit_skill_revision` rejects `p_source = 'api'`, `skill_fields.institution_id` is NOT NULL (fields impossible on platform-owned skills), and `audit_events.actor_id` references `profiles(id)` so the API needs a real actor profile. **Resolution:** Task 16's migration relaxes the identity check for JWT-less (service-role) callers while keeping browser-session checks intact, adds `'api'` to the allowed sources, makes `skill_fields.institution_id` nullable, and seeds a reserved system actor profile used for API audit attribution.
4. **No shared guard exists on gov-agent routes** — each route calls `getBindingCookie`/`checkOrigin` inline. Task 25 adds `resolveGovAgentCaller()` to `lib/gov-agent/http.ts` and edits 9 route files individually.
5. **`input_image` SDK shape (verified against `@openai/agents-core@0.14.0` protocol types):** user message content parts are `{ type: "input_text", text }` and `{ type: "input_image", image: string, detail?: string }` where `image` is a URL/data-URL string. The provider uses chat_completions, which serializes these to OpenAI `image_url` parts.
6. **`DispatcherImpl.dispatchDirect` is currently a broken placeholder** (it "decrypts" an empty ciphertext with a zero key). Task 13 rewrites it to download plaintext bytes via an injected `downloadBytes` dependency.
7. **Evaluation UI components are dead code** (no production importers), and the AI-plane evaluator service never existed on disk. Deletion is web-app-only plus contracts/fixtures/playwright wiring.

## Conventions

- All paths are relative to the repo root `/home/faishal/gemastik`. The Next.js app lives at `systems/platform/web` (run all npm/vitest commands there unless noted).
- Unit tests: `npx vitest run tests/unit/<file>` (default config). Component tests run under the same command. Integration tests: `npm run test:integration -- tests/integration/<file>` (env-gated; they self-skip without `SUPABASE_TEST_TARGET_CONFIRMED=true` + Supabase env).
- Typecheck: `npm run typecheck`. Lint: `npm run lint`.
- Migrations live in `systems/platform/web/supabase/migrations/YYYYMMDDhhmmss_name.sql`; apply with `npx supabase db push` (local) or `npx supabase db push --linked` (hosted). Commit the file; application is an ops step.
- Commit after every task. Message style in this repo: short imperative subject (see `git log --oneline`).

## File structure

**Phase B (removal):** deletes `lib/skill-evaluations/`, `app/api/internal/skill-evaluations/`, `app/api/workspaces/[institutionSlug]/skill-evaluations/`, `components/skill-studio/evaluation/`, 13 test files + 2 e2e helpers + fixtures, `contracts/skill-evaluator-v1.openapi.yaml` + fixtures; edits the two studio `actions.ts`, `lib/skills/service.ts`, `playwright.config.ts`, `database.types.ts`, README, studio runbook; adds migration `20260729121000_drop_skill_evaluation_sessions.sql`.

**Phase C (attachments):** rewrites `lib/gov-agent/attachments/{service,ai-plane,runtime,dispatcher,cleanup}.ts`, `worker/attachment-worker.ts`, `app/api/gov-agent/attachment-references/[token]/route.ts`; extends `lib/lightrag/{contracts,client}.ts` (parse-jobs), `lib/gov-agent/attachments/constraints.ts` (vision mime), `lib/gov-agent/{turn-runner,scripted-model,sdk-bootstrap,agent-factory}.ts` (vision input + model env), `lib/env.ts`; adds `lib/gov-agent/attachments/vision.ts`, migration `20260729130000_attachment_plaintext_parse_pipeline.sql`; deletes `lib/gov-agent/attachments/{crypto,retrieval,extraction}.ts`, `reloadAttachment` in `lib/lightrag/reindex-sources.ts`, session key derivation in `lib/lightrag/keys.ts`.

**Phase A (API):** adds `lib/api/auth.ts`, `lib/api/skills.ts`, `app/api/v1/skills/**` (9 route files), migration `20260729140000_agent_api_actor_and_source.sql`, `scripts/agent-api-reference.ts`, `docs/operations/agent-api.md`; edits `lib/gov-agent/http.ts` + 9 gov-agent route files, `lib/env.ts`, `lib/skills/{schema,types}.ts`, `.env.example`(s), `systems/platform/compose.yml`, `README.md`, `package.json`.

---
---

# PHASE B — Removal of In-Platform Evaluation (Tasks 1–5)

### Task 1: Delete evaluation UI + studio entry points

**Files:**
- Delete: `systems/platform/web/components/skill-studio/evaluation/` (whole directory, 10 files)
- Delete: `systems/platform/web/tests/components/skill-evaluation-reducer.test.ts`, `systems/platform/web/tests/components/skill-evaluation-workspace.test.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- Modify: `systems/platform/web/app/(management)/platform/skills/actions.ts`

- [ ] **Step 1: Delete the evaluation UI directory and its component tests**

The evaluation components have no production importers (verified: only tests import them).

```bash
cd systems/platform/web
git rm -r components/skill-studio/evaluation tests/components/skill-evaluation-reducer.test.ts tests/components/skill-evaluation-workspace.test.tsx
```

- [ ] **Step 2: Remove `promoteCandidate` from the workspace skills actions**

In `app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`:

1. Delete the entire `export async function promoteCandidate(...)` function — it starts at the line `export async function promoteCandidate(` and ends at the closing `}` immediately before `export async function loadNewSkillAction(`. (It is the only caller of `promoteEvaluationCandidate`, `commitEvaluationCandidate`, and `SkillEvaluatorClient`.)
2. In the import block, change:

```ts
import { createSkillRevisionService, createSkillLifecycleService, commitEvaluationCandidate } from "@/lib/skills/service";
```

to:

```ts
import { createSkillRevisionService, createSkillLifecycleService } from "@/lib/skills/service";
```

3. Delete the line:

```ts
import { promoteEvaluationCandidate } from "@/lib/skill-evaluations/promotion";
```

Keep every other import (`createAdminSupabase` is still used later in the file; `parseSkillUploadWithBytes` is still used by the import action).

- [ ] **Step 3: Remove dead imports from the platform skills actions**

In `app/(management)/platform/skills/actions.ts`:

1. Change:

```ts
import { createSkillRevisionService, createSkillLifecycleService, commitEvaluationCandidate } from "@/lib/skills/service";
```

to:

```ts
import { createSkillRevisionService, createSkillLifecycleService } from "@/lib/skills/service";
```

2. Delete the line:

```ts
import { promoteEvaluationCandidate } from "@/lib/skill-evaluations/promotion";
```

- [ ] **Step 4: Verify the files compile**

Run: `npm run typecheck`
Expected: errors only about missing `@/lib/skill-evaluations/*` modules in files deleted in Task 2 (routes/tests still reference them). If any error points into `components/` or `app/(management)/`, fix the missed reference now.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Remove skill evaluation UI and studio promotion entry points"
```

### Task 2: Delete evaluation lib, API routes, tests, fixtures, contracts

**Files:**
- Delete: `systems/platform/web/lib/skill-evaluations/` (7 files)
- Delete: `systems/platform/web/app/api/internal/skill-evaluations/` (2 route files)
- Delete: `systems/platform/web/app/api/workspaces/[institutionSlug]/skill-evaluations/` (6 route files)
- Delete: `systems/platform/web/tests/unit/skill-evaluation-*.test.ts` (8 files), `tests/integration/skill-evaluation-security.test.ts`, `tests/acceptance/skill-evaluation-persistence.test.ts`, `tests/fixtures/skill-evaluation/` (directory)
- Delete: `contracts/skill-evaluator-v1.openapi.yaml`, `contracts/fixtures/skill-evaluator-v1/` (3 files)
- Modify: `systems/platform/web/lib/skills/service.ts` (remove `commitEvaluationCandidate`)

- [ ] **Step 1: Delete directories, tests, fixtures, and contracts**

```bash
cd systems/platform/web
git rm -r lib/skill-evaluations app/api/internal/skill-evaluations "app/api/workspaces/[institutionSlug]/skill-evaluations" tests/fixtures/skill-evaluation
git rm tests/unit/skill-evaluation-*.test.ts tests/integration/skill-evaluation-security.test.ts tests/acceptance/skill-evaluation-persistence.test.ts
cd /home/faishal/gemastik
git rm contracts/skill-evaluator-v1.openapi.yaml
git rm -r contracts/fixtures/skill-evaluator-v1
```

- [ ] **Step 2: Remove `commitEvaluationCandidate` from `lib/skills/service.ts`**

Delete lines 12–49 of `systems/platform/web/lib/skills/service.ts` — the entire function:

```ts
export async function commitEvaluationCandidate(
  repository: SkillRepository,
  ctx: { ... },
  params: { archive: Buffer; lockVersion: number },
): Promise<{ revisionId: string }> { ... }
```

(The spec keeps only commit plumbing shared with normal commits; this wrapper was evaluation-only and is now dead.) Keep the rest of the file byte-identical. The remaining imports are all still used.

- [ ] **Step 3: Grep for stragglers and clean them**

Run: `cd systems/platform/web && grep -rn "skill-evaluations\|skill_evaluation\|promoteEvaluationCandidate\|commitEvaluationCandidate" lib app components scripts tests --include="*.ts" --include="*.tsx" | grep -v ".next"`
Expected: no matches (the `skill_evaluation_sessions` type block in `lib/supabase/database.types.ts` is handled in Task 4; `'evaluation'` enum values in `lib/skills/schema.ts` / `types.ts` and SQL CHECK constraints are KEPT deliberately). If any match appears, remove the reference.

- [ ] **Step 4: Verify typecheck, lint, and unit tests**

Run (in `systems/platform/web`):
```bash
npm run typecheck && npm run lint && npx vitest run
```
Expected: typecheck clean; lint clean; unit suite green (evaluation tests are gone; nothing else references the deleted modules).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Delete skill evaluation lib, routes, tests, and evaluator contract"
```

### Task 3: Delete evaluation e2e wiring

**Files:**
- Delete: `systems/platform/web/tests/e2e/agent-skill-evaluation.spec.ts`, `tests/e2e/helpers/skill-evaluator-server.ts`, `tests/e2e/helpers/evaluation-mcp-server.ts`
- Modify: `systems/platform/web/playwright.config.ts`

- [ ] **Step 1: Delete the spec and mock servers**

```bash
cd systems/platform/web
git rm tests/e2e/agent-skill-evaluation.spec.ts tests/e2e/helpers/skill-evaluator-server.ts tests/e2e/helpers/evaluation-mcp-server.ts
```

Keep `tests/e2e/helpers/skill-generator-server.ts` (AI co-authoring mock — separate feature).

- [ ] **Step 2: Edit `playwright.config.ts`**

In the `webServer` array:

1. In the first entry (the `npm run dev` server), delete the line:

```ts
      env: { EVALUATOR_BASE_URL: "http://127.0.0.1:9631" },
```

2. Delete these two array entries completely:

```ts
    {
      command: "tsx tests/e2e/helpers/skill-evaluator-server.ts",
      port: 9631,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "tsx tests/e2e/helpers/evaluation-mcp-server.ts",
      port: 11436,
      reuseExistingServer: false,
      timeout: 30_000,
    },
```

- [ ] **Step 3: Verify the config loads and remaining specs are discovered**

Run: `cd systems/platform/web && npx playwright test --list`
Expected: the remaining 11 specs listed; no `agent-skill-evaluation`; no config error.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "Remove evaluation e2e spec, mock servers, and playwright wiring"
```

### Task 4: Drop `skill_evaluation_sessions` + remove its types

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260729121000_drop_skill_evaluation_sessions.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts` (remove lines 1882–1941)

- [ ] **Step 1: Write the migration**

Create `systems/platform/web/supabase/migrations/20260729121000_drop_skill_evaluation_sessions.sql`:

```sql
-- In-platform skill evaluation is removed; the coding-agent API loop
-- (docs/operations/agent-api.md) replaces it. Historical revision rows keep
-- source = 'evaluation' (the enum value stays valid).
drop table if exists public.skill_evaluation_sessions;
```

- [ ] **Step 2: Remove the table's type block from `database.types.ts`**

In `systems/platform/web/lib/supabase/database.types.ts`, delete the entire `skill_evaluation_sessions: { ... }` block (lines 1882–1941: the `Row`, `Insert`, `Update`, and `Relationships` members, including the trailing comma after the closing brace so the surrounding `Tables: { ... }` object stays valid).

- [ ] **Step 3: Verify typecheck**

Run: `cd systems/platform/web && npm run typecheck`
Expected: clean (no remaining references; verified in Task 2 Step 3).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "Drop skill_evaluation_sessions table"
```

### Task 5: Documentation cleanup + Phase B verification gate

**Files:**
- Modify: `README.md`
- Modify: `docs/operations/agent-skill-studio.md`

- [ ] **Step 1: Remove the evaluator row from the README service table**

In `README.md`, delete this row from the Service Ownership table (line ~71):

```md
| evaluator | AI Plane | 9631 | private network only |
```

- [ ] **Step 2: Update the studio runbook**

In `docs/operations/agent-skill-studio.md`, delete line 97:

```md
Tool invocation for skill evaluation uses the runtime's tool resolver, not the reference panel.
```

If the runbook has any other "evaluation" section, delete it (the file's remaining evaluation mention is only that line).

- [ ] **Step 3: Full Phase B verification**

Run (in `systems/platform/web`):

```bash
npm run typecheck && npm run lint && npx vitest run && npx playwright test --list
```

Expected: all green; e2e list has 11 specs. Also confirm the AI-plane guard test still passes (it asserts the evaluator service is absent): `cd /home/faishal/gemastik/systems/ai-plane && python -m pytest tests/unit/test_removed_services.py -q` (skip if the Python env is unavailable; it's static).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "Remove evaluator service references from docs"
```

---
---

# PHASE C — Attachment Pipeline Simplification (Tasks 6–15)

### Task 6: Migration — plaintext storage, parsed markdown, job-kind rename, expire pre-cutover

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260729130000_attachment_plaintext_parse_pipeline.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts` (`agent_attachments` block, lines 246–307)
- Modify: `systems/platform/web/tests/integration/attachment-schema.test.ts`, `tests/integration/attachment-review.test.ts`, `tests/integration/attachment-purge.test.ts` (insert literals only)

- [ ] **Step 1: Write the migration**

Create `systems/platform/web/supabase/migrations/20260729130000_attachment_plaintext_parse_pipeline.sql`:

```sql
-- Attachment pipeline simplification:
--  * objects are stored plaintext in the private `attachments` bucket
--    (AES-GCM envelope removed), so the per-object IV/tag columns go away
--  * documents are parsed to markdown via adapter parse-jobs; the markdown
--    lives on the attachment row and is handed to the agent model directly
--  * the async job kind is renamed virus_scan -> parse_document
--  * pre-cutover encrypted objects are not migrated; they become expired
alter table public.agent_attachments
  add column if not exists parsed_markdown text,
  drop column if exists object_iv,
  drop column if exists object_authentication_tag;

update public.agent_attachment_jobs
set job_kind = 'parse_document'
where job_kind = 'virus_scan';

update public.agent_attachments
set state = 'expired', updated_at = now()
where object_ref like 'encrypted/%'
  and state not in ('expired', 'deleted');
```

- [ ] **Step 2: Update `database.types.ts` `agent_attachments` block**

Replace the whole `agent_attachments: { ... }` block (lines 246–307) with:

```ts
      agent_attachments: {
        Row: {
          byte_size: number
          checksum: string
          conversation_id: string
          created_at: string
          declared_mime: string
          detected_mime: string | null
          display_name: string
          expires_at: string
          id: string
          object_ref: string
          parsed_markdown: string | null
          safe_failure_code: string | null
          state: Database["public"]["Enums"]["agent_attachment_state"]
          updated_at: string
        }
        Insert: {
          byte_size: number
          checksum: string
          conversation_id: string
          created_at?: string
          declared_mime: string
          detected_mime?: string | null
          display_name: string
          expires_at: string
          id?: string
          object_ref: string
          parsed_markdown?: string | null
          safe_failure_code?: string | null
          state?: Database["public"]["Enums"]["agent_attachment_state"]
          updated_at?: string
        }
        Update: {
          byte_size?: number
          checksum?: string
          conversation_id?: string
          created_at?: string
          declared_mime?: string
          detected_mime?: string | null
          display_name?: string
          expires_at?: string
          id?: string
          object_ref?: string
          parsed_markdown?: string | null
          safe_failure_code?: string | null
          state?: Database["public"]["Enums"]["agent_attachment_state"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_attachments_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "agent_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
```

- [ ] **Step 3: Remove dropped columns from integration-test insert literals**

These are exact line edits (the columns no longer exist):

- `tests/integration/attachment-schema.test.ts`: delete the line pairs `object_iv: "000000000000000000000000",` / `object_authentication_tag: "00000000000000000000000000000000",` (lines ~87–88 and ~117–118), `object_iv: "111111111111111111111111",` / `object_authentication_tag: "11111111111111111111111111111111",` (~135–136), and `object_iv: "222222222222222222222222",` / `object_authentication_tag: "22222222222222222222222222222222",` (~183–184).
- `tests/integration/attachment-review.test.ts`: delete `object_iv: "00".repeat(6),` and `object_authentication_tag: "00".repeat(16),` (lines ~62–63).
- `tests/integration/attachment-purge.test.ts`: delete `object_iv: "000000000000000000000000",` and `object_authentication_tag: "00000000000000000000000000000000",` (lines ~80–81).

- [ ] **Step 4: Verify typecheck — expect failures that form the work list**

Run: `cd systems/platform/web && npm run typecheck`
Expected: FAILURES listing every remaining `object_iv`/`object_authentication_tag` reference in `lib/` and `worker/` — this is the checklist for Tasks 8–13. Do not fix them here.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add attachment plaintext/parse migration and type updates"
```

### Task 7: LightRagClient parse-jobs methods

**Files:**
- Modify: `systems/platform/web/lib/lightrag/contracts.ts`
- Modify: `systems/platform/web/lib/lightrag/client.ts`
- Test: `systems/platform/web/tests/unit/lightrag-parse-jobs.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/lightrag-parse-jobs.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { LightRagClient } from "@/lib/lightrag/client";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:19621",
    LIGHTRAG_SERVICE_TOKEN: "t".repeat(32),
    LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 7).toString("base64"),
  }),
}));

const config = {
  baseUrl: "http://ai-plane-tunnel:19621",
  token: "t".repeat(32),
  signingSecret: Buffer.alloc(32, 7).toString("base64"),
  timeoutMs: 5_000,
};

const parseJobKey = "a".repeat(64);
const checksum = "b".repeat(64);

function jsonResponse(payload: unknown, init?: { status?: number; contentType?: string }) {
  return new Response(JSON.stringify(payload), {
    status: init?.status ?? 200,
    headers: { "content-type": init?.contentType ?? "application/json" },
  });
}

describe("LightRagClient parse-jobs", () => {
  it("createParseJob posts multipart metadata+file and parses the response", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({
      apiVersion: "1", parseJobKey, status: "queued", replayed: false, failure: null,
    }));
    const client = new LightRagClient(config, fetcher as unknown as typeof fetch);

    const result = await client.createParseJob("wk", {
      parseJobKey,
      filename: "surat.pdf",
      mediaType: "application/pdf",
      inputChecksum: checksum,
    }, new Uint8Array([1, 2, 3]), "idem-1");

    expect(result).toEqual({ apiVersion: "1", parseJobKey, status: "queued", replayed: false, failure: null });
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://ai-plane-tunnel:19621/v1/workspaces/wk/parse-jobs");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "content-type": expect.stringContaining("multipart/form-data; boundary=") });
    const body = Buffer.from(init.body as Uint8Array).toString("latin1");
    expect(body).toContain('name="metadata"');
    expect(body).toContain(`"parseJobKey":"${parseJobKey}"`);
    expect(body).toContain('name="file"; filename="surat.pdf"');
  });

  it("getParseJob parses status and failure", async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({
      apiVersion: "1", parseJobKey, status: "failed", replayed: false,
      failure: { code: "PARSER_UNAVAILABLE", retryable: true },
    }));
    const client = new LightRagClient(config, fetcher as unknown as typeof fetch);

    const result = await client.getParseJob("wk", parseJobKey);
    expect(result.status).toBe("failed");
    expect(result.failure).toEqual({ code: "PARSER_UNAVAILABLE", retryable: true });
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://ai-plane-tunnel:19621/v1/workspaces/wk/parse-jobs/${parseJobKey}`);
    expect(init.method).toBe("GET");
  });

  it("getParseArtifactMarkdown returns markdown text", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("# Judul\n\nisi", {
      status: 200,
      headers: { "content-type": "text/markdown" },
    }));
    const client = new LightRagClient(config, fetcher as unknown as typeof fetch);

    const text = await client.getParseArtifactMarkdown("wk", parseJobKey);
    expect(text).toBe("# Judul\n\nisi");
    const [url] = fetcher.mock.calls[0] as [string];
    expect(url).toBe(`http://ai-plane-tunnel:19621/v1/workspaces/wk/parse-jobs/${parseJobKey}/artifacts/markdown`);
  });

  it("getParseArtifactMarkdown rejects non-markdown content types", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const client = new LightRagClient(config, fetcher as unknown as typeof fetch);
    await expect(client.getParseArtifactMarkdown("wk", parseJobKey)).rejects.toThrow("INVALID_CONTENT_TYPE");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/lightrag-parse-jobs.test.ts`
Expected: FAIL — `client.createParseJob is not a function`.

- [ ] **Step 3: Add parse-job contracts to `lib/lightrag/contracts.ts`**

Append to the file:

```ts
export const parseJobMetadataSchema = z.object({
  parseJobKey: opaqueKeySchema,
  filename: z.string().min(1).max(180),
  mediaType: adapterMediaTypeSchema,
  inputChecksum: opaqueKeySchema,
}).strict();
export type ParseJobMetadata = z.infer<typeof parseJobMetadataSchema>;

export const parseJobStateSchema = z.enum(["queued", "parsing", "completed", "failed", "deleted"]);

export const parseFailureSchema = z.object({
  code: z.string().min(1).max(100),
  retryable: z.boolean(),
}).strict();

export const parseJobResponseSchema = z.object({
  apiVersion: z.literal("1"),
  parseJobKey: opaqueKeySchema,
  status: parseJobStateSchema,
  replayed: z.boolean(),
  failure: parseFailureSchema.nullable(),
}).strict();
export type ParseJobResponse = z.infer<typeof parseJobResponseSchema>;
```

- [ ] **Step 4: Add the three client methods to `lib/lightrag/client.ts`**

First, generalize the multipart helper. Replace the existing `multipart` function (lines 25–41) with:

```ts
function multipartForm(input: {
  boundarySeed: string;
  metadataJson: string;
  filename: string;
  mediaType: string;
  file: Uint8Array;
}) {
  const boundary = `gemastik-${input.boundarySeed}`;
  const safeFilename = input.filename.replace(/["\\\r\n]/g, "_").slice(0, 180) || "file";
  const head = encoder.encode(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="metadata"\r\n\r\n` +
    `${input.metadataJson}\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${safeFilename}"\r\n` +
    `Content-Type: ${input.mediaType}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + input.file.length + tail.length);
  body.set(head, 0);
  body.set(input.file, head.length);
  body.set(tail, head.length + input.file.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function multipart(metadata: DocumentMetadata, file: Uint8Array) {
  return multipartForm({
    boundarySeed: metadata.documentKey,
    metadataJson: JSON.stringify(metadata),
    filename: metadata.documentKey,
    mediaType: metadata.mediaType,
    file,
  });
}
```

Update the contracts import at the top of the file to include the new symbols:

```ts
import {
  adapterErrorResponseSchema,
  adapterStreamEventSchema,
  documentMutationResponseSchema,
  documentStatusResponseSchema,
  parseJobResponseSchema,
  queryRequestSchema,
  readinessSchema,
  type AdapterMediaType,
  type DocumentMetadata,
  type ParseJobMetadata,
  type AdapterStreamEvent,
} from "./contracts";
```

Add these methods inside `LightRagClient` (after `downloadDerivative`):

```ts
  async createParseJob(
    workspaceKey: string,
    metadata: ParseJobMetadata,
    file: Uint8Array,
    idempotencyKey = randomUUID(),
    signal?: AbortSignal,
  ) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs`;
    const encoded = multipartForm({
      boundarySeed: `parse-${metadata.parseJobKey}`,
      metadataJson: JSON.stringify(metadata),
      filename: metadata.filename,
      mediaType: metadata.mediaType,
      file,
    });
    const response = await this.request(
      "POST", path, workspaceKey, encoded.body, encoded.contentType, idempotencyKey, signal,
    );
    return parseJobResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536, signal)),
    );
  }

  async getParseJob(workspaceKey: string, parseJobKey: string, signal?: AbortSignal) {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}`;
    const response = await this.request(
      "GET", path, workspaceKey, new Uint8Array(), undefined, undefined, signal,
    );
    return parseJobResponseSchema.parse(
      JSON.parse(await readBoundedText(response, 65_536, signal)),
    );
  }

  async getParseArtifactMarkdown(
    workspaceKey: string,
    parseJobKey: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const path = `/v1/workspaces/${workspaceKey}/parse-jobs/${parseJobKey}/artifacts/markdown`;
    const response = await this.request(
      "GET", path, workspaceKey, new Uint8Array(), undefined, undefined, signal,
    );
    if (!response.headers.get("content-type")?.startsWith("text/markdown")) {
      throw Object.assign(new Error("INVALID_CONTENT_TYPE"), { code: "INVALID_CONTENT_TYPE" });
    }
    return readBoundedText(response, 1_200_000, signal);
  }
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/lightrag-parse-jobs.test.ts tests/unit/lightrag-client.test.ts`
Expected: PASS (the existing client tests keep passing through the refactored multipart helper; if `tests/unit/lightrag-client.test.ts` does not exist, run just the new file).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Add parse-jobs methods to LightRagClient"
```

### Task 8: Plaintext finalize + image/document routing

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/attachments/constraints.ts` (add `isVisionImageMime`)
- Modify: `systems/platform/web/lib/gov-agent/attachments/repository.ts` (drop iv/tag from signatures)
- Modify: `systems/platform/web/lib/gov-agent/attachments/service.ts` (plaintext store + routing)
- Test: `systems/platform/web/tests/unit/attachment-finalize.test.ts` (new)
- Delete: `systems/platform/web/tests/unit/attachment-service.test.ts` (superseded)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/attachment-finalize.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { AttachmentServiceImpl, type StorageOps } from "@/lib/gov-agent/attachments/service";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import { isVisionImageMime } from "@/lib/gov-agent/attachments/constraints";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    SUPABASE_SECRET_KEY: "a".repeat(40),
  }),
}));

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

function makeRepo(overrides?: Partial<AttachmentRepository>): AttachmentRepository {
  return {
    createAttachment: vi.fn().mockResolvedValue({ id: "att-1" }),
    loadOwnedAttachment: vi.fn().mockResolvedValue({
      conversationId: "conv-1",
      state: "uploading",
      objectRef: "staging/conv-1/att-1",
      declaredMime: "image/png",
    }),
    updateAttachmentState: vi.fn().mockResolvedValue(undefined),
    updateAttachment: vi.fn().mockResolvedValue(undefined),
    deleteAttachment: vi.fn().mockResolvedValue(undefined),
    touchSession: vi.fn().mockResolvedValue(undefined),
    enqueueJob: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as AttachmentRepository;
}

function makeStorage(bytes: Uint8Array): StorageOps & { upload: ReturnType<typeof vi.fn> } {
  return {
    createSignedUploadUrl: vi.fn().mockResolvedValue({ data: { signedUrl: "http://signed" }, error: null }),
    download: vi.fn().mockResolvedValue({ data: new Blob([bytes]), error: null }),
    upload: vi.fn().mockResolvedValue({ error: null }),
    remove: vi.fn().mockResolvedValue({ error: null }),
  };
}

describe("isVisionImageMime", () => {
  it("routes only png/jpeg/webp to vision", () => {
    expect(isVisionImageMime("image/png")).toBe(true);
    expect(isVisionImageMime("image/jpeg")).toBe(true);
    expect(isVisionImageMime("image/webp")).toBe(true);
    expect(isVisionImageMime("image/gif")).toBe(false);
    expect(isVisionImageMime("application/pdf")).toBe(false);
    expect(isVisionImageMime(null)).toBe(false);
  });
});

describe("finalizeUpload plaintext routing", () => {
  it("stores images plaintext at {conversationId}/{attachmentId} and marks ready with no job", async () => {
    const repo = makeRepo();
    const storage = makeStorage(PNG_1PX);
    const svc = new AttachmentServiceImpl(repo, storage);

    await svc.finalizeUpload({
      conversationId: "conv-1", attachmentId: "att-1", bindingHash: "hash", idempotencyKey: "idem-1",
    });

    expect(storage.upload).toHaveBeenCalledWith(
      "conv-1/att-1",
      expect.anything(),
      expect.objectContaining({ contentType: "image/png", upsert: false }),
    );
    expect(repo.updateAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ objectRef: "conv-1/att-1", detectedMime: "image/png" }),
    );
    expect(repo.updateAttachment).not.toHaveBeenCalledWith(
      expect.objectContaining({ objectIv: expect.anything() }),
    );
    expect(repo.updateAttachmentState).toHaveBeenCalledWith({ attachmentId: "att-1", state: "ready" });
    expect(repo.enqueueJob).not.toHaveBeenCalled();
  });

  it("stores documents plaintext and enqueues a parse_document job", async () => {
    const repo = makeRepo({
      loadOwnedAttachment: vi.fn().mockResolvedValue({
        conversationId: "conv-1", state: "uploading",
        objectRef: "staging/conv-1/att-1", declaredMime: "application/pdf",
      }),
    });
    const storage = makeStorage(PDF_BYTES);
    const svc = new AttachmentServiceImpl(repo, storage);

    await svc.finalizeUpload({
      conversationId: "conv-1", attachmentId: "att-1", bindingHash: "hash", idempotencyKey: "idem-2",
    });

    expect(repo.enqueueJob).toHaveBeenCalledWith({
      attachmentId: "att-1", jobKind: "parse_document", idempotencyKey: "finalize-idem-2",
    });
    expect(repo.updateAttachmentState).not.toHaveBeenCalledWith(
      expect.objectContaining({ state: "ready" }),
    );
  });

  it("createUploadIntent no longer writes encryption metadata", async () => {
    const repo = makeRepo();
    const storage = makeStorage(PNG_1PX);
    const svc = new AttachmentServiceImpl(repo, storage);

    await svc.createUploadIntent({
      conversationId: "conv-1", bindingHash: "hash",
      displayName: "a.png", declaredMime: "image/png", declaredBytes: 95, idempotencyKey: "idem-3",
    });

    expect(repo.createAttachment).toHaveBeenCalledWith(
      expect.not.objectContaining({ objectIv: expect.anything() }),
    );
  });

  it("retryProcessing enqueues parse_document", async () => {
    const repo = makeRepo({
      loadOwnedAttachment: vi.fn().mockResolvedValue({
        conversationId: "conv-1", state: "failed",
        objectRef: "conv-1/att-1", safeFailureCode: "PROCESSING_FAILED",
      }),
    });
    const storage = makeStorage(PDF_BYTES);
    const svc = new AttachmentServiceImpl(repo, storage);

    await svc.retryProcessing({ conversationId: "conv-1", attachmentId: "att-1", bindingHash: "hash" });

    expect(repo.enqueueJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobKind: "parse_document" }),
    );
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/attachment-finalize.test.ts`
Expected: FAIL — `isVisionImageMime` is not exported; constructor/signature mismatches.

- [ ] **Step 3: Add `isVisionImageMime` to `constraints.ts`**

Append to `lib/gov-agent/attachments/constraints.ts`:

```ts
const VISION_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

/** Images the multimodal Gov-Agent model consumes natively (vision path). */
export function isVisionImageMime(mime: string | null | undefined): boolean {
  return mime !== null && mime !== undefined && VISION_IMAGE_MIMES.has(mime);
}
```

- [ ] **Step 4: Drop iv/tag from `repository.ts`**

In `lib/gov-agent/attachments/repository.ts`:

1. In the `AttachmentRow` type, delete the lines `object_iv: string;` and `object_authentication_tag: string;`.
2. In the `createAttachment` input type, delete `objectIv: string;` and `objectAuthenticationTag: string;`. In its implementation (the insert builder further down the file), delete the corresponding `object_iv: input.objectIv,` and `object_authentication_tag: input.objectAuthenticationTag,` entries.
3. In the `updateAttachment` input type, delete `objectIv: string;` and `objectAuthenticationTag: string;`. In its implementation, delete the corresponding two update entries.

- [ ] **Step 5: Rewrite `service.ts` for plaintext + routing**

In `lib/gov-agent/attachments/service.ts`:

1. Replace the imports: delete the `encryptAttachmentObject`/`AttachmentAad` imports and the `randomBytes` import; add `import { isVisionImageMime } from "./constraints";`. Delete the `attachmentKey()` function.
2. Change `RETRYABLE_CODES` to:

```ts
const RETRYABLE_CODES = new Set([
  "TRANSIENT_ERROR",
  "PROCESSING_TIMEOUT",
  "PROCESSING_FAILED",
]);
```

3. Change the class fields/constructor to:

```ts
export class AttachmentServiceImpl implements AttachmentService {
  private storage: StorageOps;

  constructor(
    private repo: AttachmentRepository,
    storage?: StorageOps,
  ) {
    this.storage = storage ?? this.buildDefaultStorage();
  }
```

4. In `createUploadIntent`, delete the `const iv = randomBytes(12);` / `const authTag = randomBytes(16);` lines and the `objectIv:`/`objectAuthenticationTag:` entries in the `createAttachment` call.
5. In `finalizeUpload`, replace everything from the `const aad: AttachmentAad = {...}` line through the `enqueueJob` call with:

```ts
    const finalPath = `${input.conversationId}/${input.attachmentId}`;

    const { error: uploadError } = await this.storage.upload(finalPath, Buffer.from(bytes), {
      contentType: inspection.detectedMime,
      upsert: false,
    });

    if (uploadError) {
      throw new AttachmentInspectionError("UPLOAD_FAILED", "Failed to store attachment");
    }

    await this.repo.updateAttachment({
      attachmentId: input.attachmentId,
      objectRef: finalPath,
      checksum,
      detectedMime: inspection.detectedMime,
      byteSize: bytes.byteLength,
    });

    if (isVisionImageMime(inspection.detectedMime)) {
      await this.repo.updateAttachmentState({
        attachmentId: input.attachmentId,
        state: "ready",
      });
    } else {
      await this.repo.enqueueJob({
        attachmentId: input.attachmentId,
        jobKind: "parse_document",
        idempotencyKey: `finalize-${input.idempotencyKey}`,
      });
    }
```

6. In `retryProcessing`, change `jobKind: "virus_scan"` to `jobKind: "parse_document"`.

- [ ] **Step 6: Delete the superseded service test and run the new one**

```bash
cd systems/platform/web
git rm tests/unit/attachment-service.test.ts
npx vitest run tests/unit/attachment-finalize.test.ts
```
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "Store attachments plaintext; route images to instant ready, documents to parse_document"
```

### Task 9: Parse worker — `ai-plane.ts` rewrite + `attachment-worker.ts` rewrite

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/attachments/ai-plane.ts` (full rewrite)
- Modify: `systems/platform/web/worker/attachment-worker.ts` (full rewrite)
- Delete: `systems/platform/web/tests/unit/attachment-ai-plane.test.ts`, `systems/platform/web/tests/unit/attachment-crypto.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-parse-document.test.ts` (new), `systems/platform/web/tests/unit/attachment-worker.test.ts` (rewrite)

- [ ] **Step 1: Write the failing parse test**

Create `systems/platform/web/tests/unit/attachment-parse-document.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import {
  processDocumentToMarkdown,
  truncateParsedMarkdown,
  deriveParseWorkspaceKey,
  PARSED_MARKDOWN_MAX_CHARS,
  PARSED_MARKDOWN_TRUNCATION_MARKER,
} from "@/lib/gov-agent/attachments/ai-plane";
import type { LightRagClient } from "@/lib/lightrag/client";

const secret = Buffer.alloc(32, 7).toString("base64");

function clientWith(overrides: Partial<Record<"createParseJob" | "getParseJob" | "getParseArtifactMarkdown", unknown>>): LightRagClient {
  return {
    createParseJob: vi.fn().mockResolvedValue({ apiVersion: "1", parseJobKey: "p".repeat(64), status: "completed", replayed: false, failure: null }),
    getParseJob: vi.fn(),
    getParseArtifactMarkdown: vi.fn().mockResolvedValue("# Hasil\n\nisi dokumen"),
    ...overrides,
  } as unknown as LightRagClient;
}

const baseInput = {
  bytes: new Uint8Array([37, 80, 68, 70]),
  mime: "application/pdf",
  filename: "surat.pdf",
  conversationId: "00000000-0000-4000-8000-0000000000c1",
  attachmentId: "00000000-0000-4000-8000-0000000000a1",
  secret,
};

describe("truncateParsedMarkdown", () => {
  it("keeps short markdown intact", () => {
    expect(truncateParsedMarkdown("abc")).toBe("abc");
  });

  it("truncates at the cap and appends the marker", () => {
    const long = "x".repeat(PARSED_MARKDOWN_MAX_CHARS + 50);
    const result = truncateParsedMarkdown(long);
    expect(result.length).toBe(PARSED_MARKDOWN_MAX_CHARS + PARSED_MARKDOWN_TRUNCATION_MARKER.length);
    expect(result.endsWith(PARSED_MARKDOWN_TRUNCATION_MARKER)).toBe(true);
  });
});

describe("deriveParseWorkspaceKey", () => {
  it("is deterministic and secret-bound", () => {
    expect(deriveParseWorkspaceKey(secret)).toBe(deriveParseWorkspaceKey(secret));
    expect(deriveParseWorkspaceKey(secret)).not.toBe(
      deriveParseWorkspaceKey(Buffer.alloc(32, 9).toString("base64")),
    );
    expect(deriveParseWorkspaceKey(secret)).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("processDocumentToMarkdown", () => {
  it("returns ready markdown when the job completes immediately", async () => {
    const client = clientWith({});
    const result = await processDocumentToMarkdown({ ...baseInput, client });
    expect(result).toEqual({ status: "ready", markdown: "# Hasil\n\nisi dokumen" });
    expect(client.createParseJob).toHaveBeenCalledWith(
      deriveParseWorkspaceKey(secret),
      expect.objectContaining({ filename: "surat.pdf", mediaType: "application/pdf" }),
      baseInput.bytes,
      `parse-${baseInput.attachmentId}`,
      undefined,
    );
  });

  it("polls until completed", async () => {
    const getParseJob = vi.fn()
      .mockResolvedValueOnce({ apiVersion: "1", parseJobKey: "p".repeat(64), status: "parsing", replayed: false, failure: null })
      .mockResolvedValueOnce({ apiVersion: "1", parseJobKey: "p".repeat(64), status: "completed", replayed: false, failure: null });
    const client = clientWith({
      createParseJob: vi.fn().mockResolvedValue({ apiVersion: "1", parseJobKey: "p".repeat(64), status: "queued", replayed: false, failure: null }),
      getParseJob,
    });
    const result = await processDocumentToMarkdown({ ...baseInput, client, pollIntervalMs: 0 });
    expect(result.status).toBe("ready");
    expect(getParseJob).toHaveBeenCalledTimes(2);
  });

  it("maps adapter failure to a safe code", async () => {
    const client = clientWith({
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1", parseJobKey: "p".repeat(64), status: "failed", replayed: false,
        failure: { code: "PARSER_UNAVAILABLE", retryable: true },
      }),
    });
    const result = await processDocumentToMarkdown({ ...baseInput, client });
    expect(result).toEqual({ status: "failed", code: "PARSER_UNAVAILABLE" });
  });

  it("returns processing when polling exhausts", async () => {
    const client = clientWith({
      createParseJob: vi.fn().mockResolvedValue({ apiVersion: "1", parseJobKey: "p".repeat(64), status: "parsing", replayed: false, failure: null }),
      getParseJob: vi.fn().mockResolvedValue({ apiVersion: "1", parseJobKey: "p".repeat(64), status: "parsing", replayed: false, failure: null }),
    });
    const result = await processDocumentToMarkdown({ ...baseInput, client, pollIntervalMs: 0, pollAttempts: 3 });
    expect(result).toEqual({ status: "processing" });
  });

  it("truncates oversized markdown before returning", async () => {
    const client = clientWith({
      getParseArtifactMarkdown: vi.fn().mockResolvedValue("y".repeat(PARSED_MARKDOWN_MAX_CHARS + 10)),
    });
    const result = await processDocumentToMarkdown({ ...baseInput, client });
    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.markdown.endsWith(PARSED_MARKDOWN_TRUNCATION_MARKER)).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/attachment-parse-document.test.ts`
Expected: FAIL — exports missing.

- [ ] **Step 3: Rewrite `lib/gov-agent/attachments/ai-plane.ts`**

Replace the entire file with:

```ts
import "server-only";
import { createHash, createHmac } from "node:crypto";
import type { LightRagClient } from "@/lib/lightrag/client";
import type { AdapterMediaType } from "@/lib/lightrag/contracts";

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_POLL_ATTEMPTS = 60;

export const PARSED_MARKDOWN_MAX_CHARS = 1_000_000;
export const PARSED_MARKDOWN_TRUNCATION_MARKER =
  "\n\n[...konten dokumen dipotong karena melebihi batas 1 MB...]";

export function truncateParsedMarkdown(markdown: string): string {
  if (markdown.length <= PARSED_MARKDOWN_MAX_CHARS) return markdown;
  return markdown.slice(0, PARSED_MARKDOWN_MAX_CHARS) + PARSED_MARKDOWN_TRUNCATION_MARKER;
}

/** Single adapter workspace shared by all attachment parse jobs (no RAG). */
export function deriveParseWorkspaceKey(secret: string): string {
  const decoded = Buffer.from(secret, "base64");
  if (decoded.byteLength !== 32) throw new Error("LIGHTRAG_WORKSPACE_SECRET_INVALID");
  return createHmac("sha256", decoded).update("attachment-parse-workspace:v1").digest("hex");
}

function sha256Hex(value: Uint8Array | string): string {
  return createHash("sha256").update(value as Uint8Array).digest("hex");
}

export type ProcessDocumentResult =
  | { status: "ready"; markdown: string }
  | { status: "processing" }
  | { status: "failed"; code: string };

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("ABORTED"));
    }, { once: true });
  });
}

export async function processDocumentToMarkdown(input: {
  bytes: Uint8Array;
  mime: string;
  filename?: string;
  conversationId: string;
  attachmentId: string;
  secret: string;
  client: LightRagClient;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  pollAttempts?: number;
}): Promise<ProcessDocumentResult> {
  const workspaceKey = deriveParseWorkspaceKey(input.secret);
  const parseJobKey = sha256Hex(`parse-job:v1:${input.conversationId}:${input.attachmentId}`);
  const pollInterval = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxAttempts = input.pollAttempts ?? DEFAULT_POLL_ATTEMPTS;

  const created = await input.client.createParseJob(
    workspaceKey,
    {
      parseJobKey,
      filename: (input.filename ?? input.attachmentId).slice(0, 180),
      mediaType: input.mime as AdapterMediaType,
      inputChecksum: sha256Hex(input.bytes),
    },
    input.bytes,
    `parse-${input.attachmentId}`,
    input.signal,
  );

  let status = created.status;
  let failure = created.failure;

  for (
    let attempt = 0;
    attempt < maxAttempts && (status === "queued" || status === "parsing");
    attempt++
  ) {
    await sleep(pollInterval, input.signal);
    const polled = await input.client.getParseJob(workspaceKey, parseJobKey, input.signal);
    status = polled.status;
    failure = polled.failure;
  }

  if (status === "completed") {
    const markdown = await input.client.getParseArtifactMarkdown(workspaceKey, parseJobKey, input.signal);
    return { status: "ready", markdown: truncateParsedMarkdown(markdown) };
  }
  if (status === "failed") {
    return { status: "failed", code: failure?.code ?? "PROCESSING_FAILED" };
  }
  return { status: "processing" };
}
```

- [ ] **Step 4: Run the parse test to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/attachment-parse-document.test.ts`
Expected: PASS.

- [ ] **Step 5: Rewrite `worker/attachment-worker.ts`**

Replace the entire file with:

```ts
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import type { AttachmentState } from "@/lib/gov-agent/attachments/contracts";
import { processDocumentToMarkdown } from "@/lib/gov-agent/attachments/ai-plane";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";

const LEASE_SECONDS = 90;
const RENEW_INTERVAL_MS = 30_000;
const POLL_MS = 1_000;

const SAFE_FAILURE_CODES = new Set([
  "ATTACHMENT_NOT_FOUND",
  "LEASE_LOST",
  "STORAGE_DOWNLOAD_FAILED",
  "PROCESSING_TIMEOUT",
  "PROCESSING_FAILED",
  "PARSER_UNAVAILABLE",
  "MODEL_UNAVAILABLE",
  "INVALID_DOCUMENT",
  "UNSUPPORTED_MEDIA_TYPE",
  "UNSAFE_OFFICE_DOCUMENT",
  "ADAPTER_REQUEST_FAILED",
]);

type ClaimedJob = {
  id: string;
  attachment_id: string;
  job_kind: string;
};

type AttachmentRow = {
  id: string;
  conversation_id: string;
  display_name: string;
  object_ref: string;
  state: string;
  byte_size: number;
  detected_mime: string | null;
  safe_failure_code: string | null;
};

export type DownloadFn = (path: string) => Promise<Uint8Array>;
export type ProcessFn = (input: {
  bytes: Uint8Array;
  mime: string;
  filename?: string;
  conversationId: string;
  attachmentId: string;
  signal?: AbortSignal;
}) => Promise<
  | { status: "ready"; markdown: string }
  | { status: "processing" }
  | { status: "failed"; code: string }
>;
export type MarkCompleteFn = (jobId: string) => Promise<void>;
export type MarkFailureFn = (jobId: string, code: string) => Promise<void>;

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Attachment processing failed";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

function safeCode(error: unknown): string {
  const code = (error as { code?: string }).code ?? "PROCESSING_FAILED";
  return SAFE_FAILURE_CODES.has(code) ? code : "PROCESSING_FAILED";
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RpcResult = { data: any; error: any };

export class AttachmentWorker {
  private stopping = false;
  private active: Promise<void> | undefined;
  readonly workerId: string;

  constructor(
    private adminDb: () => ReturnType<typeof createAdminSupabase>,
    private loadAttachment: (id: string) => Promise<AttachmentRow | null>,
    private downloadBytes: (path: string) => Promise<Uint8Array>,
    private processFn: ProcessFn,
    private markComplete?: MarkCompleteFn,
    private markFailure?: MarkFailureFn,
    workerId?: string,
  ) {
    this.workerId = workerId ?? `attachment-${process.pid}-${crypto.randomUUID()}`;
  }

  stop() { this.stopping = true; }

  async drain() { if (this.active) await this.active; }

  async run() {
    while (!this.stopping) {
      const supabase = this.adminDb();
      const { data, error } = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>)(
        "claim_attachment_job",
        { worker_id: this.workerId, lease_seconds: LEASE_SECONDS },
      );
      if (error) {
        console.error("attachment-worker claim failed", safeMessage(error));
        await this.wait(POLL_MS);
        continue;
      }
      const job = (data?.[0] ?? null) as ClaimedJob | null;
      if (!job) {
        await this.wait(POLL_MS);
        continue;
      }
      this.active = this.process(job).finally(() => { this.active = undefined; });
      await this.active;
    }
  }

  private wait(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  private async process(job: ClaimedJob) {
    const supabase = this.adminDb();
    const controller = new AbortController();
    let leaseLost = false;
    let plaintext: Uint8Array | null = null;
    let renewal: ReturnType<typeof setInterval> | undefined;

    const renew = async () => {
      const { data, error } = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>)(
        "renew_attachment_job_lease",
        { job_id: job.id, worker_id: this.workerId, lease_seconds: LEASE_SECONDS },
      );
      if (error || data !== true) {
        leaseLost = true;
        controller.abort(new Error("Attachment job lease lost"));
      }
    };

    try {
      renewal = setInterval(() => { void renew(); }, RENEW_INTERVAL_MS);

      const attachment = await this.loadAttachment(job.attachment_id);
      if (!attachment) {
        throw Object.assign(new Error("ATTACHMENT_NOT_FOUND"), { code: "ATTACHMENT_NOT_FOUND" });
      }

      plaintext = await this.downloadBytes(attachment.object_ref);

      if (controller.signal.aborted || leaseLost) {
        throw Object.assign(new Error("LEASE_LOST"), { code: "LEASE_LOST" });
      }

      const result = await this.processFn({
        bytes: plaintext,
        mime: attachment.detected_mime ?? "application/octet-stream",
        filename: attachment.display_name,
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        signal: controller.signal,
      });

      if (result.status === "ready") {
        const { error } = await supabase
          .from("agent_attachments")
          .update({
            state: "ready" as unknown as AttachmentState,
            safe_failure_code: null,
            parsed_markdown: result.markdown,
          })
          .eq("id", attachment.id);
        if (error) throw error;
        if (this.markComplete) {
          await this.markComplete(job.id);
        } else {
          await this.completeJob(supabase, job.id);
        }
      } else {
        const code = result.status === "processing"
          ? "PROCESSING_TIMEOUT"
          : safeCode({ code: result.code });
        await this.failJob(supabase, job.id, job.attachment_id, code);
      }
    } catch (error) {
      if (leaseLost) return;
      const code = safeCode(error);
      console.error("attachment-worker processing failed", JSON.stringify({
        jobId: job.id,
        code,
        message: safeMessage(error),
      }));
      try {
        await this.failJob(supabase, job.id, job.attachment_id, code);
      } catch (reportError) {
        console.error("attachment-worker failure report failed", safeMessage(reportError));
      }
    } finally {
      if (renewal) clearInterval(renewal);
      if (plaintext) {
        plaintext.fill(0);
        plaintext = null;
      }
    }
  }

  private async completeJob(
    supabase: ReturnType<typeof createAdminSupabase>,
    jobId: string,
  ): Promise<void> {
    const { data, error } = await (supabase.rpc as unknown as (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<RpcResult>)("complete_attachment_job", {
      job_id: jobId,
      worker_id: this.workerId,
    });
    if (error || data !== true) {
      throw Object.assign(new Error("Attachment job completion rejected"), {
        code: "JOB_COMPLETION_FAILED",
      });
    }
  }

  private async failJob(
    supabase: ReturnType<typeof createAdminSupabase>,
    jobId: string,
    attachmentId: string,
    code: string,
  ): Promise<void> {
    if (this.markFailure) {
      const { error } = await supabase
        .from("agent_attachments")
        .update({
          state: "failed" as unknown as AttachmentState,
          safe_failure_code: code,
        })
        .eq("id", attachmentId);
      if (error) throw error;
      await this.markFailure(jobId, code);
      return;
    }

    const { data, error } = await (supabase.rpc as unknown as (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<RpcResult>)("fail_attachment_job", {
      job_id: jobId,
      worker_id: this.workerId,
      failure_code: code,
    });
    if (error || data !== true) {
      throw new Error("Attachment job failure report rejected");
    }
  }
}

function productionWorker(): AttachmentWorker {
  const env = serverEnv();
  const lightRagClient = new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 120_000,
  });

  return new AttachmentWorker(
    createAdminSupabase,
    async (attachmentId) => {
      const db = createAdminSupabase();
      const { data, error } = await db
        .from("agent_attachments")
        .select(
          "id,conversation_id,display_name,object_ref,state,byte_size,detected_mime,safe_failure_code",
        )
        .eq("id", attachmentId)
        .maybeSingle();
      if (error) throw error;
      return data as AttachmentRow | null;
    },
    async (path) => {
      const db = createAdminSupabase();
      const { data, error } = await db.storage.from("attachments").download(path);
      if (error || !data) {
        throw Object.assign(new Error("Attachment object is unavailable"), {
          code: "STORAGE_DOWNLOAD_FAILED",
        });
      }
      return new Uint8Array(await data.arrayBuffer());
    },
    (input) => processDocumentToMarkdown({
      ...input,
      secret: env.LIGHTRAG_WORKSPACE_SECRET,
      client: lightRagClient,
    }),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = productionWorker();
  const shutdown = () => {
    worker.stop();
    void worker.drain().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  void worker.run().catch((error) => {
    console.error("attachment-worker terminated", safeMessage(error));
    process.exitCode = 1;
  });
}
```

- [ ] **Step 6: Rewrite `tests/unit/attachment-worker.test.ts`**

Replace the entire file with:

```ts
import { describe, expect, it, vi } from "vitest";
import { AttachmentWorker } from "@/worker/attachment-worker";

function uid(label: string): string {
  const hex = Array.from(label).map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").slice(0, 12).padEnd(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function mockSupabase() {
  const eq = vi.fn().mockReturnThis();
  const update = vi.fn().mockReturnValue({ eq });
  const maybeSingle = vi.fn();
  const singleSelect = vi.fn().mockReturnValue({ maybeSingle });
  const select = vi.fn().mockReturnValue({ eq: singleSelect, maybeSingle });
  const from = vi.fn().mockReturnValue({ select, update });
  const rpc = vi.fn();
  return { rpc, from, update, eq };
}

function attachmentRow() {
  return {
    id: uid("att"),
    conversation_id: uid("conv"),
    display_name: "surat.pdf",
    object_ref: "conv/att",
    state: "processing",
    byte_size: 5,
    detected_mime: "application/pdf",
    safe_failure_code: null,
  };
}

describe("AttachmentWorker", () => {
  it("claims a job, parses to markdown, stores it, and marks complete", async () => {
    const supabase = mockSupabase();
    supabase.rpc = vi.fn()
      .mockResolvedValueOnce({ data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "parse_document" }], error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue(attachmentRow());
    const downloadBytes = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4, 5]));
    const processFn = vi.fn().mockResolvedValue({ status: "ready", markdown: "# Hasil" });
    const markComplete = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      loadAttachment,
      downloadBytes,
      processFn,
      markComplete,
      undefined,
      "test-worker",
    );

    const promise = worker.run();

    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith("claim_attachment_job", {
        worker_id: "test-worker",
        lease_seconds: 90,
      });
    });
    await vi.waitFor(() => expect(downloadBytes).toHaveBeenCalledWith("conv/att"));
    await vi.waitFor(() => expect(processFn).toHaveBeenCalledWith(
      expect.objectContaining({ mime: "application/pdf", attachmentId: uid("att") }),
    ));
    await vi.waitFor(() => expect(supabase.update).toHaveBeenCalledWith(
      expect.objectContaining({ state: "ready", parsed_markdown: "# Hasil", safe_failure_code: null }),
    ));
    await vi.waitFor(() => expect(markComplete).toHaveBeenCalledWith(uid("job")));

    worker.stop();
    await worker.drain();
    await promise;
  });

  it("records the adapter's safe failure code", async () => {
    const supabase = mockSupabase();
    supabase.rpc = vi.fn()
      .mockResolvedValueOnce({ data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "parse_document" }], error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue(attachmentRow());
    const downloadBytes = vi.fn().mockResolvedValue(new Uint8Array([1]));
    const processFn = vi.fn().mockResolvedValue({ status: "failed", code: "PARSER_UNAVAILABLE" });
    const markFailure = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      loadAttachment,
      downloadBytes,
      processFn,
      undefined,
      markFailure,
      "test-worker",
    );

    const promise = worker.run();
    await vi.waitFor(() => expect(markFailure).toHaveBeenCalledWith(uid("job"), "PARSER_UNAVAILABLE"));

    worker.stop();
    await worker.drain();
    await promise;
  });

  it("maps processing exhaustion to PROCESSING_TIMEOUT", async () => {
    const supabase = mockSupabase();
    supabase.rpc = vi.fn()
      .mockResolvedValueOnce({ data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "parse_document" }], error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue(attachmentRow());
    const downloadBytes = vi.fn().mockResolvedValue(new Uint8Array([1]));
    const processFn = vi.fn().mockResolvedValue({ status: "processing" });
    const markFailure = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      loadAttachment,
      downloadBytes,
      processFn,
      undefined,
      markFailure,
      "test-worker",
    );

    const promise = worker.run();
    await vi.waitFor(() => expect(markFailure).toHaveBeenCalledWith(uid("job"), "PROCESSING_TIMEOUT"));

    worker.stop();
    await worker.drain();
    await promise;
  });

  it("maps unknown error codes to PROCESSING_FAILED", async () => {
    const supabase = mockSupabase();
    supabase.rpc = vi.fn()
      .mockResolvedValueOnce({ data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "parse_document" }], error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue(attachmentRow());
    const downloadBytes = vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { code: "SOME_INTERNAL_DETAIL" }));
    const markFailure = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      loadAttachment,
      downloadBytes,
      vi.fn(),
      undefined,
      markFailure,
      "test-worker",
    );

    const promise = worker.run();
    await vi.waitFor(() => expect(markFailure).toHaveBeenCalledWith(uid("job"), "PROCESSING_FAILED"));

    worker.stop();
    await worker.drain();
    await promise;
  });
});
```

- [ ] **Step 7: Delete obsolete tests, run the new ones**

```bash
cd systems/platform/web
git rm tests/unit/attachment-ai-plane.test.ts tests/unit/attachment-crypto.test.ts
npx vitest run tests/unit/attachment-parse-document.test.ts tests/unit/attachment-worker.test.ts
```
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "Rewrite attachment worker to MinerU parse-to-markdown"
```

### Task 10: Markdown context runtime — rewrite `read_turn_attachments` + `suggest_attachment_fields`

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts` (full rewrite)
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts` (suggest-tool call site)
- Delete: `systems/platform/web/lib/gov-agent/attachments/retrieval.ts`, `lib/gov-agent/attachments/extraction.ts`
- Delete: `systems/platform/web/tests/unit/attachment-retrieval.test.ts`, `tests/unit/attachment-extraction.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-markdown-context.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/attachment-markdown-context.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";

const rows = new Map<string, { id: string; display_name: string; parsed_markdown: string | null }>();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      expect(table).toBe("agent_attachments");
      return {
        select: () => ({
          eq: (_col: string, conversationId: string) => ({
            in: (_col2: string, ids: string[]) => {
              void conversationId;
              return Promise.resolve({
                data: ids.map((id) => rows.get(id)).filter(Boolean),
                error: null,
              });
            },
          }),
        }),
      };
    },
  }),
}));

import {
  answerUsingTurnAttachments,
  suggestTurnAttachmentFields,
  loadTurnDocumentMarkdown,
  MARKDOWN_PER_FILE_CAP,
  MARKDOWN_TOTAL_CAP,
  type TurnAttachment,
} from "@/lib/gov-agent/attachments/runtime";

function attachment(id: string, mime: string, name = "doc.pdf"): TurnAttachment {
  return {
    id,
    state: "ready",
    displayName: name,
    detectedMime: mime,
    byteSize: 10,
    checksum: "a".repeat(64),
  };
}

describe("loadTurnDocumentMarkdown", () => {
  it("returns markdown for ready document attachments and skips images", async () => {
    rows.clear();
    rows.set("d1", { id: "d1", display_name: "surat.pdf", parsed_markdown: "# Isi" });
    rows.set("i1", { id: "i1", display_name: "foto.png", parsed_markdown: null });

    const sections = await loadTurnDocumentMarkdown({
      conversationId: "conv-1",
      attachments: [attachment("d1", "application/pdf", "surat.pdf"), attachment("i1", "image/png", "foto.png")],
    });

    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({ id: "d1", markdown: "# Isi", truncated: false });
  });

  it("caps each file at MARKDOWN_PER_FILE_CAP with truncation flag", async () => {
    rows.clear();
    rows.set("big", { id: "big", display_name: "big.pdf", parsed_markdown: "x".repeat(MARKDOWN_PER_FILE_CAP + 100) });

    const sections = await loadTurnDocumentMarkdown({
      conversationId: "conv-1",
      attachments: [attachment("big", "application/pdf")],
    });

    expect(sections[0].markdown.length).toBe(MARKDOWN_PER_FILE_CAP);
    expect(sections[0].truncated).toBe(true);
  });

  it("caps the total across files at MARKDOWN_TOTAL_CAP", async () => {
    rows.clear();
    rows.set("a", { id: "a", display_name: "a.pdf", parsed_markdown: "a".repeat(MARKDOWN_TOTAL_CAP - 10) });
    rows.set("b", { id: "b", display_name: "b.pdf", parsed_markdown: "b".repeat(5_000) });

    const sections = await loadTurnDocumentMarkdown({
      conversationId: "conv-1",
      attachments: [attachment("a", "application/pdf", "a.pdf"), attachment("b", "application/pdf", "b.pdf")],
    });

    const total = sections.reduce((sum, s) => sum + s.markdown.length, 0);
    expect(total).toBeLessThanOrEqual(MARKDOWN_TOTAL_CAP);
    expect(sections[1].truncated).toBe(true);
  });
});

describe("answerUsingTurnAttachments", () => {
  it("returns markdown context and emits one citation per included attachment", async () => {
    rows.clear();
    rows.set("d1", { id: "d1", display_name: "surat.pdf", parsed_markdown: "# Isi dokumen" });
    const citations: Array<{ sourceId: string; title: string }> = [];

    const result = await answerUsingTurnAttachments({
      query: "apa isi surat?",
      conversationId: "conv-1",
      attachments: [attachment("d1", "application/pdf", "surat.pdf")],
      onCitation: (c) => citations.push(c),
      onToken: () => undefined,
    });

    expect(result.text).toContain("# Isi dokumen");
    expect(result.text).toContain("surat.pdf");
    expect(citations).toEqual([{ sourceId: "d1", title: "surat.pdf", location: {} }]);
  });

  it("tells the model images are available as vision input when no documents exist", async () => {
    rows.clear();
    const result = await answerUsingTurnAttachments({
      query: "apa isi gambar?",
      conversationId: "conv-1",
      attachments: [attachment("i1", "image/png", "foto.png")],
      onCitation: () => undefined,
      onToken: () => undefined,
    });
    expect(result.text).toContain("input visual");
  });
});

describe("suggestTurnAttachmentFields", () => {
  it("returns field descriptors plus document markdown for the model to extract from", async () => {
    rows.clear();
    rows.set("d1", { id: "d1", display_name: "form.pdf", parsed_markdown: "Nama: Budi" });

    const result = await suggestTurnAttachmentFields({
      conversationId: "conv-1",
      attachments: [attachment("d1", "application/pdf", "form.pdf")],
      fields: [{ fieldKey: "nama", label: "Nama lengkap", fieldType: "text", required: true }],
    });

    expect(result.fields).toEqual([{ fieldKey: "nama", label: "Nama lengkap", fieldType: "text", required: true }]);
    expect(result.documents).toContain("Nama: Budi");
    expect(result.note).toContain("JSON");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/attachment-markdown-context.test.ts`
Expected: FAIL — `loadTurnDocumentMarkdown` not exported; `suggestTurnAttachmentFields` shape mismatch.

- [ ] **Step 3: Rewrite `lib/gov-agent/attachments/runtime.ts`**

Replace the entire file with:

```ts
import "server-only";

import { createHash } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { isVisionImageMime } from "./constraints";

export type TurnAttachment = {
  id: string;
  state: "ready";
  displayName: string;
  detectedMime: string;
  byteSize: number;
  checksum: string;
};

export type AttachmentDocument = TurnAttachment & {
  bytes: Uint8Array;
};

export type FieldDescriptor = {
  fieldKey: string;
  label: string;
  fieldType: string;
  required?: boolean;
};

export const MARKDOWN_PER_FILE_CAP = 40_000;
export const MARKDOWN_TOTAL_CAP = 100_000;
const MARKDOWN_TRUNCATION_NOTE = "\n\n[...dokumen dipotong karena melebihi batas konteks...]";

export async function resolveTurnAttachments(input: {
  conversationId: string;
  bindingHash: string;
  attachmentIds: string[];
}): Promise<TurnAttachment[]> {
  const uniqueIds = [...new Set(input.attachmentIds)];
  if (uniqueIds.length === 0) return [];

  const supabase = createAdminSupabase();
  const { data: conversation, error: conversationError } = await supabase
    .from("agent_conversations")
    .select("id")
    .eq("id", input.conversationId)
    .eq("binding_hash", input.bindingHash)
    .maybeSingle();
  if (conversationError || !conversation) {
    throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
      code: "ATTACHMENT_SCOPE_VIOLATION",
    });
  }

  const { data, error } = await supabase
    .from("agent_attachments")
    .select("id,state,display_name,detected_mime,byte_size,checksum")
    .eq("conversation_id", input.conversationId)
    .in("id", uniqueIds);
  if (error || !data || data.length !== uniqueIds.length) {
    throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
      code: "ATTACHMENT_SCOPE_VIOLATION",
    });
  }

  const byId = new Map(data.map((row) => [row.id, row]));
  return uniqueIds.map((id) => {
    const row = byId.get(id);
    if (
      !row
      || row.state !== "ready"
      || !row.detected_mime
      || !/^[a-f0-9]{64}$/.test(row.checksum)
    ) {
      throw Object.assign(new Error("ATTACHMENT_NOT_READY"), {
        code: "ATTACHMENT_NOT_READY",
      });
    }
    return {
      id: row.id,
      state: "ready" as const,
      displayName: row.display_name,
      detectedMime: row.detected_mime,
      byteSize: row.byte_size,
      checksum: row.checksum,
    };
  });
}

export type DocumentMarkdownSection = {
  id: string;
  displayName: string;
  markdown: string;
  truncated: boolean;
};

/**
 * Loads parsed markdown for the ready document attachments of a turn,
 * applying per-file and total caps. Images are excluded (the model receives
 * them natively as vision input). Scoped strictly to the conversation.
 */
export async function loadTurnDocumentMarkdown(input: {
  conversationId: string;
  attachments: TurnAttachment[];
}): Promise<DocumentMarkdownSection[]> {
  const documents = input.attachments.filter((a) => !isVisionImageMime(a.detectedMime));
  if (documents.length === 0) return [];

  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("agent_attachments")
    .select("id, display_name, parsed_markdown")
    .eq("conversation_id", input.conversationId)
    .in("id", documents.map((d) => d.id));
  if (error) {
    throw Object.assign(new Error("ATTACHMENT_MARKDOWN_LOAD_FAILED"), {
      code: "ATTACHMENT_MARKDOWN_LOAD_FAILED",
    });
  }

  const byId = new Map((data ?? []).map((row) => [row.id, row]));
  const sections: DocumentMarkdownSection[] = [];
  let remaining = MARKDOWN_TOTAL_CAP;
  for (const doc of documents) {
    const raw = byId.get(doc.id)?.parsed_markdown ?? "";
    let markdown = raw.slice(0, MARKDOWN_PER_FILE_CAP);
    let truncated = raw.length > MARKDOWN_PER_FILE_CAP;
    if (markdown.length > remaining) {
      markdown = markdown.slice(0, remaining);
      truncated = true;
    }
    if (markdown.length === 0) continue;
    remaining -= markdown.length;
    sections.push({ id: doc.id, displayName: doc.displayName, markdown, truncated });
    if (remaining <= 0) break;
  }
  return sections;
}

export function formatDocumentMarkdownContext(sections: DocumentMarkdownSection[]): string {
  return sections
    .map((s) => `## Lampiran: ${s.displayName}\n\n${s.markdown}${s.truncated ? MARKDOWN_TRUNCATION_NOTE : ""}`)
    .join("\n\n---\n\n");
}

export async function answerUsingTurnAttachments(input: {
  query: string;
  conversationId: string;
  attachments: TurnAttachment[];
  signal?: AbortSignal;
  onCitation(citation: {
    sourceId: string;
    title: string;
    location: Record<string, unknown>;
  }): void;
  onToken(delta: string): void;
}): Promise<{ text: string }> {
  const sections = await loadTurnDocumentMarkdown({
    conversationId: input.conversationId,
    attachments: input.attachments,
  });
  if (sections.length === 0) {
    return {
      text: "Tidak ada dokumen teks terlampir pada giliran ini. Jika warga melampirkan gambar, isinya sudah tersedia langsung sebagai input visual pada pesan warga.",
    };
  }
  for (const section of sections) {
    input.onCitation({ sourceId: section.id, title: section.displayName, location: {} });
  }
  return {
    text: `Isi dokumen yang dilampirkan warga. Gunakan untuk menjawab pertanyaan; sebutkan nama lampiran sebagai sumber.\n\n${formatDocumentMarkdownContext(sections)}`,
  };
}

export async function suggestTurnAttachmentFields(input: {
  conversationId: string;
  attachments: TurnAttachment[];
  fields: FieldDescriptor[];
  signal?: AbortSignal;
}): Promise<{
  fields: FieldDescriptor[];
  documents: string;
  images: string[];
  note: string;
}> {
  const sections = await loadTurnDocumentMarkdown({
    conversationId: input.conversationId,
    attachments: input.attachments,
  });
  const images = input.attachments
    .filter((a) => isVisionImageMime(a.detectedMime))
    .map((a) => a.displayName);
  return {
    fields: input.fields,
    documents: formatDocumentMarkdownContext(sections),
    images,
    note: "Ekstrak nilai setiap field dari dokumen di atas (dan gambar pada input visual bila ada). Jawab hanya dengan satu JSON object berbentuk { \"<fieldKey>\": \"<nilai>\" } tanpa teks lain.",
  };
}

export async function loadAttachmentDocuments(input: {
  conversationId: string;
  attachmentIds: string[];
}): Promise<AttachmentDocument[]> {
  const uniqueIds = [...new Set(input.attachmentIds)];
  if (uniqueIds.length === 0) return [];
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("agent_attachments")
    .select("id,state,display_name,detected_mime,byte_size,checksum,object_ref")
    .eq("conversation_id", input.conversationId)
    .in("id", uniqueIds);
  if (error || !data || data.length !== uniqueIds.length) {
    throw new Error("ATTACHMENT_SCOPE_VIOLATION");
  }

  const byId = new Map(data.map((row) => [row.id, row]));
  const documents: AttachmentDocument[] = [];
  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (
      !row
      || !new Set(["ready", "attached_to_form"]).has(row.state)
      || !row.detected_mime
      || !row.object_ref
      || !/^[a-f0-9]{64}$/.test(row.checksum)
    ) {
      throw new Error("ATTACHMENT_NOT_READY");
    }
    const { data: blob, error: downloadError } = await supabase.storage
      .from("attachments")
      .download(row.object_ref);
    if (downloadError || !blob) throw new Error("ATTACHMENT_DOWNLOAD_FAILED");

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== row.checksum || bytes.byteLength !== row.byte_size) {
      bytes.fill(0);
      throw new Error("ATTACHMENT_INTEGRITY_FAILED");
    }
    documents.push({
      id: row.id,
      state: "ready",
      displayName: row.display_name,
      detectedMime: row.detected_mime,
      byteSize: row.byte_size,
      checksum: row.checksum,
      bytes,
    });
  }
  return documents;
}
```

- [ ] **Step 4: Update the suggest-tool call site in `agent-factory.ts`**

In `lib/gov-agent/agent-factory.ts`, replace lines 190–196:

```ts
        const suggestions = await suggestTurnAttachmentFields({
          conversationId,
          attachments,
          fields,
          signal,
          vaultPut: async (_fieldKey, value) => value,
        });
        return JSON.stringify(suggestions);
```

with:

```ts
        const suggestions = await suggestTurnAttachmentFields({
          conversationId,
          attachments,
          fields,
          signal,
        });
        return JSON.stringify(suggestions);
```

(The `FieldDescriptor` import is unchanged — `runtime.ts` still exports it. The `fields` mapping in the tool already produces `{ fieldKey, label, fieldType, required }`, matching the new `FieldDescriptor`.)

- [ ] **Step 5: Delete the RAG modules and their tests; run the new test**

```bash
cd systems/platform/web
git rm lib/gov-agent/attachments/retrieval.ts lib/gov-agent/attachments/extraction.ts tests/unit/attachment-retrieval.test.ts tests/unit/attachment-extraction.test.ts
npx vitest run tests/unit/attachment-markdown-context.test.ts tests/unit/gov-agent-turn-runner.test.ts tests/unit/gov-agent-service.test.ts
```
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Replace attachment RAG with parsed-markdown context"
```

### Task 11: Vision input builder + turn runner multimodal wiring

**Files:**
- Create: `systems/platform/web/lib/gov-agent/attachments/vision.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/scripted-model.ts`
- Test: `systems/platform/web/tests/unit/attachment-vision-input.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/attachment-vision-input.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    SUPABASE_SECRET_KEY: "a".repeat(40),
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
  }),
}));

const objectRefs = new Map<string, string>();
const storedObjects = new Map<string, Uint8Array>();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => ({
      select: () => ({
        eq: (_col: string, id: string) => ({
          single: () => Promise.resolve({ data: { object_ref: objectRefs.get(id) ?? null }, error: null }),
        }),
      }),
    }),
    storage: {
      from: (bucket: string) => {
        expect(bucket).toBe("attachments");
        return {
          download: (path: string) => {
            const bytes = storedObjects.get(path);
            return bytes
              ? Promise.resolve({ data: new Blob([bytes]), error: null })
              : Promise.resolve({ data: null, error: new Error("missing") });
          },
        };
      },
    },
  }),
}));

import {
  buildTurnUserInput,
  MAX_VISION_IMAGES,
  MAX_VISION_IMAGE_BYTES,
} from "@/lib/gov-agent/attachments/vision";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";

function image(id: string, name: string, byteSize = 100): TurnAttachment {
  return { id, state: "ready", displayName: name, detectedMime: "image/png", byteSize, checksum: "a".repeat(64) };
}

function doc(id: string): TurnAttachment {
  return { id, state: "ready", displayName: "d.pdf", detectedMime: "application/pdf", byteSize: 10, checksum: "b".repeat(64) };
}

describe("buildTurnUserInput", () => {
  it("returns the plain string when no vision images are attached", async () => {
    const result = await buildTurnUserInput({ text: "halo", conversationId: "c", attachments: [doc("d1")] });
    expect(result).toBe("halo");
  });

  it("builds a user input item with input_text and input_image data URLs", async () => {
    objectRefs.clear(); storedObjects.clear();
    objectRefs.set("i1", "c/i1");
    storedObjects.set("c/i1", new Uint8Array([137, 80, 78, 71]));

    const result = await buildTurnUserInput({ text: "apa ini?", conversationId: "c", attachments: [image("i1", "foto.png")] });
    expect(Array.isArray(result)).toBe(true);
    const item = (result as never[])[0] as { role: string; content: Array<Record<string, unknown>> };
    expect(item.role).toBe("user");
    expect(item.content[0]).toEqual({ type: "input_text", text: "apa ini?" });
    const imagePart = item.content.find((p) => p.type === "input_image");
    expect(imagePart?.image).toBe(`data:image/png;base64,${Buffer.from([137, 80, 78, 71]).toString("base64")}`);
  });

  it("includes at most MAX_VISION_IMAGES images and adds a skip note for the rest", async () => {
    objectRefs.clear(); storedObjects.clear();
    const attachments = Array.from({ length: MAX_VISION_IMAGES + 2 }, (_, i) => {
      const id = `i${i}`;
      objectRefs.set(id, `c/${id}`);
      storedObjects.set(`c/${id}`, new Uint8Array([i]));
      return image(id, `foto-${i}.png`);
    });

    const result = await buildTurnUserInput({ text: "cek", conversationId: "c", attachments });
    const item = (result as never[])[0] as { content: Array<Record<string, unknown>> };
    const images = item.content.filter((p) => p.type === "input_image");
    expect(images).toHaveLength(MAX_VISION_IMAGES);
    const note = item.content.find((p) => p.type === "input_text" && String(p.text).includes("tidak disertakan"));
    expect(note?.text).toContain("foto-4.png");
    expect(note?.text).toContain("foto-5.png");
  });

  it("skips images over MAX_VISION_IMAGE_BYTES with a note", async () => {
    objectRefs.clear(); storedObjects.clear();
    const result = await buildTurnUserInput({
      text: "cek", conversationId: "c",
      attachments: [image("big", "besar.png", MAX_VISION_IMAGE_BYTES + 1)],
    });
    const item = (result as never[])[0] as { content: Array<Record<string, unknown>> };
    expect(item.content.filter((p) => p.type === "input_image")).toHaveLength(0);
    expect(item.content.some((p) => String(p.text).includes("besar.png"))).toBe(true);
  });
});

describe("runGovAgentTurn multimodal input", () => {
  it("passes the built input items to the model", async () => {
    const { runGovAgentTurn } = await import("@/lib/gov-agent/turn-runner");
    const { ScriptedModel } = await import("@/lib/gov-agent/scripted-model");
    objectRefs.clear(); storedObjects.clear();
    objectRefs.set("i1", "c/i1");
    storedObjects.set("c/i1", new Uint8Array([1]));

    const model = new ScriptedModel([{ kind: "text", text: "Itu foto KTP." }]);
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "apa ini?", attachmentIds: [] },
      live: {
        institutionId: null, agentId: "00000000-0000-4000-8000-000000000001",
        name: "A", description: "", instructions: "", fallbackMessage: "maaf",
        skills: [], tools: [], mcpEndpoints: [], knowledge: [], accessPolicies: [], documentPolicies: [],
      } as never,
      conversationId: "00000000-0000-4000-8000-0000000000c1",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      attachments: [image("i1", "foto.png")],
      deps: {
        model: model as never,
        dispatch: vi.fn(),
        listLinkedFormAttachments: vi.fn().mockResolvedValue([]),
        loadHistory: vi.fn().mockResolvedValue([]),
      },
    });

    expect(boundary.messages.at(-1)?.content).toContain("Itu foto KTP.");
    const request = model.lastRequest as { input?: unknown } | null;
    expect(JSON.stringify(request?.input)).toContain("input_image");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/attachment-vision-input.test.ts`
Expected: FAIL — module missing; `model.lastRequest` not implemented.

- [ ] **Step 3: Create `lib/gov-agent/attachments/vision.ts`**

```ts
import "server-only";

import type { AgentInputItem } from "@openai/agents";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { isVisionImageMime } from "./constraints";
import type { TurnAttachment } from "./runtime";

export const MAX_VISION_IMAGES = 4;
export const MAX_VISION_IMAGE_BYTES = 10 * 1024 * 1024;

type UserContentPart =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image: string; detail: string };

/**
 * Builds the SDK input for a citizen `message` turn. Ready image attachments
 * referenced by the turn become native `input_image` parts (base64 data URLs)
 * for the multimodal Gov-Agent model; images beyond the caps are reported to
 * the agent as a note inside the user message. Returns the plain text when
 * there is nothing to inject.
 */
export async function buildTurnUserInput(input: {
  text: string;
  conversationId: string;
  attachments: TurnAttachment[];
}): Promise<string | AgentInputItem[]> {
  const images = input.attachments.filter((a) => isVisionImageMime(a.detectedMime));
  if (images.length === 0) return input.text;

  const supabase = createAdminSupabase();
  const content: UserContentPart[] = [{ type: "input_text", text: input.text }];
  const skipped: string[] = [];
  let included = 0;

  for (const image of images) {
    if (included >= MAX_VISION_IMAGES || image.byteSize > MAX_VISION_IMAGE_BYTES) {
      skipped.push(image.displayName);
      continue;
    }
    const { data: row, error } = await supabase
      .from("agent_attachments")
      .select("object_ref")
      .eq("id", image.id)
      .single();
    if (error || !row?.object_ref) {
      skipped.push(image.displayName);
      continue;
    }
    const download = await supabase.storage.from("attachments").download(row.object_ref);
    if (download.error || !download.data) {
      skipped.push(image.displayName);
      continue;
    }
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    content.push({
      type: "input_image",
      image: `data:${image.detectedMime};base64,${Buffer.from(bytes).toString("base64")}`,
      detail: "auto",
    });
    included += 1;
  }

  if (skipped.length > 0) {
    content.push({
      type: "input_text",
      text: `[Catatan sistem: ${skipped.length} gambar tidak disertakan (maksimal ${MAX_VISION_IMAGES} gambar, ${MAX_VISION_IMAGE_BYTES} byte per gambar): ${skipped.join(", ")}]`,
    });
  }

  return [
    {
      type: "message",
      role: "user",
      content,
    } as unknown as AgentInputItem,
  ];
}
```

- [ ] **Step 4: Wire it into `turn-runner.ts`**

In `lib/gov-agent/turn-runner.ts`:

1. Add imports:

```ts
import type { AgentInputItem } from "@openai/agents";
import { buildTurnUserInput } from "./attachments/vision";
```

2. Change the `driveRun` signature and the `maxTurns` condition:

```ts
  const driveRun = async (
    runInput: string | AgentInputItem[] | RunState<unknown, never>,
  ): Promise<void> => {
    let stream = await run(built.agent, runInput as never, {
      stream: true,
      session,
      ...(runInput instanceof RunState ? {} : { maxTurns: MAX_TURNS_PER_CITIZEN_TURN }),
    });
```

3. Replace the message-turn branch (currently `messages.push(newMessage("user", input.turn.text)); await driveRun(input.turn.text);`) with:

```ts
        if (input.turn.type === "message") {
          const preservedRunState = input.runState;
          messages.push(newMessage("user", input.turn.text));
          const userInput = await buildTurnUserInput({
            text: input.turn.text,
            conversationId,
            attachments,
          });
          await driveRun(userInput);
          if (serializedRunState === null && gateRef.current.pendingPrompt !== null) {
            emitState(publicStateFor(gateRef.current.pendingPrompt));
            serializedRunState = preservedRunState;
          }
        }
```

- [ ] **Step 5: Extend `scripted-model.ts` to capture requests**

In `lib/gov-agent/scripted-model.ts`, inside `ScriptedModel`, add a public capture field and record it in `getResponse`:

```ts
export class ScriptedModel implements Model {
  readonly name = "scripted";
  /** Last ModelRequest seen by either response path (test introspection). */
  public lastRequest: ModelRequest | null = null;
  private readonly script: ScriptedStep[];
  private cursor = 0;

  constructor(script: ScriptedStep[]) {
    this.script = [...script];
  }

  async getResponse(request: ModelRequest): Promise<ModelResponse> {
    this.lastRequest = request;
    const step = this.script[this.cursor];
    // ...rest unchanged
  }
```

(`getStreamedResponse` already delegates to `getResponse`, so one assignment covers both. Also rename the existing `_request` parameter to `request`.)

- [ ] **Step 6: Run the tests**

Run: `cd systems/platform/web && npx vitest run tests/unit/attachment-vision-input.test.ts tests/unit/gov-agent-turn-runner.test.ts`
Expected: PASS (existing turn-runner tests keep passing — string turns still take the string path).

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "Inject ready image attachments as native vision input"
```

### Task 12: Gov-Agent model env (`GOV_AGENT_MODEL`, default `gemma4:e2b-it-bf16`)

**Files:**
- Modify: `systems/platform/web/lib/env.ts`
- Modify: `systems/platform/web/lib/gov-agent/sdk-bootstrap.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `.env.example`, `systems/platform/.env.example` (add the optional var)

- [ ] **Step 1: Update `lib/env.ts`**

In the `serverSchema`, after the `OLLAMA_MODEL` line add:

```ts
  GOV_AGENT_MODEL: z.string().trim().min(1).max(200).default("gemma4:e2b-it-bf16"),
```

and in `serverEnv()` add to the parse object:

```ts
    GOV_AGENT_MODEL: process.env.GOV_AGENT_MODEL,
```

- [ ] **Step 2: Update `sdk-bootstrap.ts`**

Replace:

```ts
/** Default model used by every Gov-Agent SDK agent. */
export const GOV_AGENT_MODEL: string = GENERATION_MODEL;
```

with:

```ts
/**
 * Conversation model for Gov-Agent SDK agents. Multimodal by default so turn
 * image attachments can be injected as native `input_image` parts; override
 * with the GOV_AGENT_MODEL env var. Distinct from GENERATION_MODEL, which is
 * pinned for skill authoring.
 */
export function resolveGovAgentModel(): string {
  return serverEnv().GOV_AGENT_MODEL ?? "gemma4:e2b-it-bf16";
}
```

Remove the now-unused `GENERATION_MODEL` import if nothing else in the file uses it.

- [ ] **Step 3: Update `agent-factory.ts`**

Change the import and the model resolution:

```ts
import { resolveGovAgentModel } from "./sdk-bootstrap";
```

```ts
    model: deps.model ?? resolveGovAgentModel(),
```

- [ ] **Step 4: Document the env var**

In `.env.example` (root) and `systems/platform/.env.example`, add after the `OLLAMA_MODEL` entry:

```bash
# Conversation model for the Gov-Agent (must support vision for image attachments)
GOV_AGENT_MODEL=gemma4:e2b-it-bf16
```

- [ ] **Step 5: Verify**

Run: `cd systems/platform/web && npm run typecheck && npx vitest run tests/unit/env.test.ts tests/unit/gov-agent-turn-runner.test.ts`
Expected: PASS. (`resolveGovAgentModel` is only called when no model is injected, so existing mocked-env tests are unaffected; the `?? "gemma4:e2b-it-bf16"` fallback covers mocks that omit the new key.)

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Make Gov-Agent conversation model configurable, default gemma4:e2b-it-bf16"
```

### Task 13: Plaintext pass-through dispatch + crypto/keys/env cleanup

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/attachments/dispatcher.ts` (direct mode downloads plaintext)
- Modify: `systems/platform/web/app/api/gov-agent/attachment-references/[token]/route.ts` (plaintext)
- Modify: `systems/platform/web/lib/gov-agent/attachments/cleanup.ts` (drop LightRAG deletion)
- Modify: `systems/platform/web/scripts/purge-gov-agent.ts`
- Modify: `systems/platform/web/lib/lightrag/reindex-sources.ts` (delete `reloadAttachment`)
- Modify: `systems/platform/web/scripts/reindex-lightrag.ts`
- Modify: `systems/platform/web/lib/lightrag/keys.ts` (delete session derivation)
- Delete: `systems/platform/web/lib/gov-agent/attachments/crypto.ts`
- Modify: `systems/platform/web/lib/env.ts`, `.env.example`, `systems/platform/.env.example`, `systems/platform/compose.yml`, `tests/unit/env.test.ts`
- Modify: `systems/platform/web/tests/unit/attachment-dispatcher.test.ts` (rewrite), `tests/security/attachment-observability.test.ts` (rewrite), `tests/integration/attachment-purge.test.ts`, `tests/unit/lightrag-reindex-sources.test.ts`

- [ ] **Step 1: Rewrite `dispatcher.ts` direct mode**

In `lib/gov-agent/attachments/dispatcher.ts`:

1. Remove the `EncryptedAttachmentObject`/`AttachmentAad` type import and the `CryptoOps` type. Add:

```ts
export type DownloadBytesFn = (path: string) => Promise<Uint8Array>;
```

2. Change the constructor to:

```ts
export class DispatcherImpl implements Dispatcher {
  constructor(
    private repo: AttachmentRepository,
    private downloadBytes: DownloadBytesFn,
    private callTool: (connection: McpConnectionSecret, name: string, input: unknown, mutation: boolean, idempotencyKey?: string) => Promise<McpCallResult>,
  ) {}
```

3. In `dispatchDirect`, replace the `aad`/`encrypted`/`plaintext = this.crypto.decryptAttachment(...)` lines with:

```ts
      plaintext = await this.downloadBytes(objectRef);
```

(No production code constructs `DispatcherImpl` — verified during planning; `mutation-dispatch.ts` uses `loadAttachmentDocuments` for pass-through. Only the unit test constructs it.)

- [ ] **Step 2: Rewrite the attachment-references route plaintext path**

In `app/api/gov-agent/attachment-references/[token]/route.ts`:

1. Delete the `attachmentKey()` function and the `decryptAttachmentObject`/`AttachmentAad` imports.
2. Replace the block from `const aad: AttachmentAad = {...}` through the end of the `try { plaintext = decryptAttachmentObject(...) ... } finally {...}` with:

```ts
    const bytes = new Uint8Array(await fileData.arrayBuffer());
    try {
      return new NextResponse(Buffer.from(bytes).toString("base64"), {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "x-attachment-id": payload.attachmentId,
          "x-operation": payload.operation,
        },
      });
    } finally {
      bytes.fill(0);
    }
```

- [ ] **Step 3: Remove LightRAG deletion from `cleanup.ts`**

In `lib/gov-agent/attachments/cleanup.ts`:

1. In `PurgeReport`, delete the `lightragDocsDeleted: number;` field.
2. Change the signature to:

```ts
export async function purgeExpiredSessionAttachments(input: {
  db: SupabaseClient<Database>;
  now?: Date;
}): Promise<PurgeReport> {
```

(delete the `workspaceSecret` and `lightragClient` params + destructure, the `lightragDocsDeleted: 0` initializer, the `LightRagClient`/`keys` imports, and the whole `try { const workspaceKey = deriveSessionWorkspaceKey(...) ... report.lightragDocsDeleted++; } catch {...}` block inside the attachment loop.)

3. In `scripts/purge-gov-agent.ts`: delete the `LightRagClient` import and its construction, change the call to `purgeExpiredSessionAttachments({ db: supabase })`, and delete the `console.log(\`  lightrag_docs_deleted: ...\`)` line.

- [ ] **Step 4: Remove the attachment reindex path**

1. In `lib/lightrag/reindex-sources.ts`: delete the entire `reloadAttachment` function (lines 95–142) and now-unused imports (`deriveSessionWorkspaceKey`, `deriveSessionDocumentKey`, `decryptAttachmentObject`, `AttachmentAad`; keep everything still referenced by the knowledge/web-candidate functions).
2. In `scripts/reindex-lightrag.ts`: remove `reloadAttachment` from the import on line 7 and delete its call site (the attachments branch of the reindex loop).
3. In `tests/unit/lightrag-reindex-sources.test.ts`: delete the `reloadAttachment` import and the `describe("reloadAttachment", ...)` block (from line ~173 to its closing).

- [ ] **Step 5: Remove session key derivation from `keys.ts`**

Delete `deriveSessionWorkspaceKey` and `deriveSessionDocumentKey` from `lib/lightrag/keys.ts` (lines 74–96). Verify no test imports them: `grep -rn "deriveSession" tests/ lib/ --include="*.ts" | grep -v ".next"` — expected output: nothing after this step.

- [ ] **Step 6: Delete `crypto.ts` and the env var**

```bash
cd systems/platform/web
git rm lib/gov-agent/attachments/crypto.ts
```

1. In `lib/env.ts`: delete the `GOV_AGENT_ATTACHMENT_KEY` schema entry and the `GOV_AGENT_ATTACHMENT_KEY: process.env.GOV_AGENT_ATTACHMENT_KEY,` line in `serverEnv()`.
2. In `tests/unit/env.test.ts`: delete the `GOV_AGENT_ATTACHMENT_KEY: key,` line (line 19).
3. In root `.env.example` (line 21) and `systems/platform/.env.example` (line 11): delete `GOV_AGENT_ATTACHMENT_KEY=replace-with-base64-encoded-32-byte-key`.
4. In `systems/platform/compose.yml`: delete all four `GOV_AGENT_ATTACHMENT_KEY: ${GOV_AGENT_ATTACHMENT_KEY}` lines.

- [ ] **Step 7: Rewrite `tests/unit/attachment-dispatcher.test.ts`**

Replace the entire file with:

```ts
import { describe, expect, it, vi } from "vitest";
import { DispatcherImpl, type Dispatcher } from "@/lib/gov-agent/attachments/dispatcher";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";

function makeRepo(overrides?: Partial<AttachmentRepository>): AttachmentRepository {
  return {
    loadDelivery: vi.fn().mockResolvedValue(null),
    loadOwnedAttachment: vi.fn().mockResolvedValue({
      conversationId: "conv-1",
      state: "attached_to_form",
      objectRef: "conv-1/att-1",
      declaredMime: "application/pdf",
      byteSize: 3,
      checksum: "a".repeat(64),
      displayName: "surat.pdf",
    }),
    loadAttachmentLinks: vi.fn().mockResolvedValue([
      { id: "l1", attachmentId: "att-1", fieldKey: "dokumen", operation: "submit", reviewVersion: 7 },
    ]),
    saveDelivery: vi.fn().mockResolvedValue("delivery-1"),
    ...overrides,
  } as unknown as AttachmentRepository;
}

const baseInput = {
  conversationId: "conv-1",
  bindingHash: "hash",
  attachmentId: "att-1",
  fieldKey: "dokumen",
  operation: "submit",
  reviewVersion: 7,
  publishedVersionId: "pub-1",
  idempotencyKey: "idem-1",
  toolName: "ppid_submit",
  toolConnection: { url: "http://mcp", headers: {} },
} as const;

describe("DispatcherImpl", () => {
  it("direct mode downloads plaintext and forwards base64", async () => {
    const repo = makeRepo();
    const downloadBytes = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]));
    const callTool = vi.fn().mockResolvedValue({ status: "success", result: { ok: true } });
    const dispatcher: Dispatcher = new DispatcherImpl(repo, downloadBytes, callTool);

    const result = await dispatcher.dispatch({ ...baseInput, transferMode: "direct" });

    expect(result.status).toBe("success");
    expect(downloadBytes).toHaveBeenCalledWith("conv-1/att-1");
    expect(callTool).toHaveBeenCalledWith(
      baseInput.toolConnection,
      "ppid_submit",
      expect.objectContaining({ contentBase64: Buffer.from([1, 2, 3]).toString("base64") }),
      true,
      "idem-1",
    );
  });

  it("upload_intent mode sends the intent without downloading bytes", async () => {
    const repo = makeRepo();
    const downloadBytes = vi.fn();
    const callTool = vi.fn().mockResolvedValue({ status: "success", result: {} });
    const dispatcher = new DispatcherImpl(repo, downloadBytes, callTool);

    const result = await dispatcher.dispatch({ ...baseInput, transferMode: "upload_intent" });

    expect(result.status).toBe("success");
    expect(downloadBytes).not.toHaveBeenCalled();
    expect(callTool).toHaveBeenCalledWith(
      baseInput.toolConnection,
      "ppid_submit",
      { fieldKey: "dokumen", operation: "submit", attachmentId: "att-1" },
      true,
      "intent-idem-1",
    );
  });

  it("opaque_reference mode sends the reference without downloading bytes", async () => {
    const repo = makeRepo();
    const callTool = vi.fn().mockResolvedValue({ status: "success", result: {} });
    const dispatcher = new DispatcherImpl(repo, vi.fn(), callTool);

    const result = await dispatcher.dispatch({ ...baseInput, transferMode: "opaque_reference" });

    expect(result.status).toBe("success");
    expect(callTool).toHaveBeenCalledWith(
      baseInput.toolConnection,
      "ppid_submit",
      { fieldKey: "dokumen", operation: "submit", attachmentId: "att-1" },
      true,
      "ref-idem-1",
    );
  });

  it("replays an existing delivery idempotently", async () => {
    const repo = makeRepo({
      loadDelivery: vi.fn().mockResolvedValue({
        id: "delivery-9", attachmentId: "att-1", operation: "submit",
        publishedVersionId: "pub-1", idempotencyKey: "idem-1", mode: "direct", outcome: "success",
      }),
    });
    const callTool = vi.fn();
    const dispatcher = new DispatcherImpl(repo, vi.fn(), callTool);

    const result = await dispatcher.dispatch({ ...baseInput, transferMode: "direct" });

    expect(result).toMatchObject({ status: "success", deliveryId: "delivery-9" });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("fails when the attachment is not consented", async () => {
    const repo = makeRepo({
      loadOwnedAttachment: vi.fn().mockResolvedValue({ conversationId: "conv-1", state: "ready", objectRef: "x" }),
    });
    const dispatcher = new DispatcherImpl(repo, vi.fn(), vi.fn());
    const result = await dispatcher.dispatch({ ...baseInput, transferMode: "direct" });
    expect(result).toMatchObject({ status: "failed", code: "NOT_CONSENTED" });
  });
});
```

- [ ] **Step 8: Rewrite `tests/security/attachment-observability.test.ts`**

Replace the entire file with a new observability/isolation suite for the markdown pipeline:

```ts
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const rows = new Map<string, { id: string; conversation_id: string; display_name: string; parsed_markdown: string | null }>();
let lastConversationFilter: string | null = null;

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => ({
      select: () => ({
        eq: (_col: string, conversationId: string) => ({
          in: (_c: string, ids: string[]) => {
            lastConversationFilter = conversationId;
            return Promise.resolve({
              data: ids
                .map((id) => rows.get(id))
                .filter((row) => row && row.conversation_id === conversationId),
              error: null,
            });
          },
        }),
      }),
    }),
  }),
}));

import {
  loadTurnDocumentMarkdown,
  type TurnAttachment,
} from "@/lib/gov-agent/attachments/runtime";

function attachment(id: string, name: string): TurnAttachment {
  return { id, state: "ready", displayName: name, detectedMime: "application/pdf", byteSize: 10, checksum: "a".repeat(64) };
}

describe("attachment markdown observability and isolation", () => {
  it("never returns markdown from another conversation even when ids are supplied", async () => {
    rows.clear();
    rows.set("secret", {
      id: "secret",
      conversation_id: "conversation-B",
      display_name: "rahasia.pdf",
      parsed_markdown: "ISI RAHASIA WARGA LAIN",
    });

    const sections = await loadTurnDocumentMarkdown({
      conversationId: "conversation-A",
      attachments: [attachment("secret", "rahasia.pdf")],
    });

    expect(lastConversationFilter).toBe("conversation-A");
    expect(sections).toHaveLength(0);
    expect(JSON.stringify(sections)).not.toContain("RAHASIA");
  });

  it("worker failure codes come from a safe allowlist, never raw error text", () => {
    const workerSource = readFileSync(
      require.resolve("@/worker/attachment-worker"),
      "utf8",
    );
    expect(workerSource).toContain("SAFE_FAILURE_CODES");
    expect(workerSource).toContain("safeMessage");
    expect(workerSource).not.toMatch(/safe_failure_code:\s*(error|err)\b/);
  });
});
```

- [ ] **Step 9: Update `tests/integration/attachment-purge.test.ts`**

Delete the `workspaceSecret` local (line ~55) and the `workspaceSecret,` argument (line ~97) from the `purgeExpiredSessionAttachments` call, plus any `lightragClient` argument/assertion of `lightragDocsDeleted` in that file.

- [ ] **Step 10: Verify typecheck, lint, and full unit suite**

Run: `cd systems/platform/web && npm run typecheck && npm run lint && npx vitest run`
Expected: PASS. Any remaining compile error mentioning `crypto`, `object_iv`, `deriveSession*`, or `GOV_AGENT_ATTACHMENT_KEY` points at a missed edit — fix it now.

- [ ] **Step 11: Commit**

```bash
git add -A
git commit -m "Remove attachment encryption; plaintext pass-through dispatch and purge"
```

### Task 14: Integration tests — image ready synchronously, parse round-trip, vision wire format

**Files:**
- Test: `systems/platform/web/tests/integration/attachment-image-finalize.test.ts` (new)
- Test: `systems/platform/web/tests/integration/lightrag-parse-jobs.test.ts` (new)
- Test: `systems/platform/web/tests/integration/attachment-vision-ollama.test.ts` (new)

- [ ] **Step 1: Image finalize integration (test Supabase + storage)**

Create `systems/platform/web/tests/integration/attachment-image-finalize.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { AttachmentRepositoryImpl } from "@/lib/gov-agent/attachments/repository";
import { AttachmentServiceImpl } from "@/lib/gov-agent/attachments/service";

const suite = integrationEnabled ? describe : describe.skip;
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

suite("attachment image finalize (integration)", () => {
  it("image becomes ready synchronously with no parse job", async () => {
    const admin = adminClient();
    const suffix = crypto.randomUUID().slice(0, 8);
    const bindingHash = `test-${suffix}`;

    const { data: conversation, error: convError } = await admin
      .from("agent_conversations")
      .insert({ binding_hash: bindingHash })
      .select("id")
      .single();
    if (convError || !conversation) throw convError ?? new Error("no conversation");

    try {
      const svc = new AttachmentServiceImpl(new AttachmentRepositoryImpl());
      const intent = await svc.createUploadIntent({
        conversationId: conversation.id,
        bindingHash,
        displayName: "foto.png",
        declaredMime: "image/png",
        declaredBytes: PNG_1PX.byteLength,
        idempotencyKey: `img-${suffix}`,
      });

      const upload = await fetch(intent.uploadUrl, { method: "PUT", body: PNG_1PX });
      expect(upload.ok).toBe(true);

      await svc.finalizeUpload({
        conversationId: conversation.id,
        attachmentId: intent.attachmentId,
        bindingHash,
        idempotencyKey: `img-${suffix}`,
      });

      const { data: row } = await admin
        .from("agent_attachments")
        .select("state, object_ref, detected_mime")
        .eq("id", intent.attachmentId)
        .single();
      expect(row?.state).toBe("ready");
      expect(row?.object_ref).toBe(`${conversation.id}/${intent.attachmentId}`);
      expect(row?.detected_mime).toBe("image/png");

      const { data: jobs } = await admin
        .from("agent_attachment_jobs")
        .select("id")
        .eq("attachment_id", intent.attachmentId);
      expect(jobs ?? []).toHaveLength(0);

      const { data: blob, error: dlError } = await admin.storage
        .from("attachments")
        .download(row!.object_ref);
      expect(dlError).toBeNull();
      expect(Buffer.from(await blob!.arrayBuffer()).equals(PNG_1PX)).toBe(true);
    } finally {
      await admin.from("agent_conversations").delete().eq("id", conversation.id);
    }
  }, 60_000);
});
```

(If the `agent_conversations` insert fails on a NOT NULL column, add `{ agent_id: "00000000-0000-4000-8000-000000000001" }` to the insert payload.)

- [ ] **Step 2: Parse-jobs adapter round-trip (adapter-gated)**

Create `systems/platform/web/tests/integration/lightrag-parse-jobs.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { integrationEnabled } from "./helpers/supabase";
import { LightRagClient } from "@/lib/lightrag/client";
import { deriveParseWorkspaceKey, processDocumentToMarkdown } from "@/lib/gov-agent/attachments/ai-plane";

const enabled = integrationEnabled && process.env.LIGHTRAG_PARSE_TEST_CONFIRMED === "true";
const suite = enabled ? describe : describe.skip;

suite("LightRAG adapter parse-jobs round-trip", () => {
  it("parse-jobs accepts a markdown document and returns the artifact", async () => {
    const client = new LightRagClient({
      baseUrl: process.env.LIGHTRAG_ADAPTER_URL!,
      token: process.env.LIGHTRAG_SERVICE_TOKEN!,
      signingSecret: process.env.LIGHTRAG_SIGNING_SECRET!,
      timeoutMs: 30_000,
    });
    const secret = process.env.LIGHTRAG_WORKSPACE_SECRET!;
    const bytes = new TextEncoder().encode("# Uji Parse\n\nIni isi dokumen uji.");

    const result = await processDocumentToMarkdown({
      bytes,
      mime: "text/markdown",
      filename: "uji.md",
      conversationId: crypto.randomUUID(),
      attachmentId: crypto.randomUUID(),
      secret,
      client,
      pollIntervalMs: 1_000,
      pollAttempts: 60,
    });

    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.markdown).toContain("Uji Parse");
    }
    expect(deriveParseWorkspaceKey(secret)).toMatch(/^[a-f0-9]{64}$/);
  }, 120_000);
});
```

- [ ] **Step 3: Vision wire-format acceptance against Ollama (Ollama-gated)**

Create `systems/platform/web/tests/integration/attachment-vision-ollama.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createGovAgentProviderOptions } from "@/lib/gov-agent/sdk-bootstrap";

const enabled = process.env.OLLAMA_VISION_TEST_CONFIRMED === "true" && Boolean(process.env.OLLAMA_BASE_URL);
const suite = enabled ? describe : describe.skip;

// 1x1 transparent PNG
const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

suite("gemma4:e2b-it-bf16 vision acceptance (chat_completions wire format)", () => {
  it("accepts an input_image part through the SDK provider's endpoint", async () => {
    const options = createGovAgentProviderOptions(process.env.OLLAMA_BASE_URL!);
    const model = process.env.GOV_AGENT_MODEL ?? "gemma4:e2b-it-bf16";

    // This is the exact chat_completions payload shape the Agents SDK's
    // OpenAI-compatible provider produces for input_text + input_image parts.
    const response = await fetch(`${options.baseURL}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe this image in one short word." },
              { type: "image_url", image_url: { url: PNG_DATA_URL } },
            ],
          },
        ],
        max_tokens: 16,
        stream: false,
      }),
    });

    expect(response.ok).toBe(true);
    const body = await response.json();
    expect(typeof body.choices?.[0]?.message?.content).toBe("string");
  }, 120_000);
});
```

- [ ] **Step 4: Run the integration suite**

Run: `cd systems/platform/web && npm run test:integration`
Expected: all new files self-skip without their gates; with `SUPABASE_TEST_TARGET_CONFIRMED=true` + env, the image-finalize test passes; with `LIGHTRAG_PARSE_TEST_CONFIRMED=true`, the parse round-trip passes; with `OLLAMA_VISION_TEST_CONFIRMED=true`, the vision test passes. Record which gates were active in the commit message.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add attachment pipeline integration tests (image finalize, parse round-trip, vision)"
```

### Task 15: Phase C verification gate

- [ ] **Step 1: Full local verification**

Run (in `systems/platform/web`):

```bash
npm run typecheck && npm run lint && npx vitest run && npm run test:integration
```

Expected: all green (integration tests without gates self-skip).

- [ ] **Step 2: Citizen-flow e2e regression**

Run: `cd systems/platform/web && npx playwright test tests/e2e/gov-agent.spec.ts tests/e2e/gov-agent-attachments.spec.ts`
Expected: PASS (cookie flow, origin checks, attachment upload UX unchanged). If the environment lacks Ollama/Supabase, note the skip and rely on the unit/integration coverage from Tasks 8–14.

- [ ] **Step 3: Commit (if any fixes were needed)**

```bash
git add -A
git commit -m "Phase C verification fixes"
```

---
---

# PHASE A — Skills API + Bearer Auth (Tasks 16–28)

### Task 16: Migration — service-role authorization, `api` source, nullable field institution, system actor

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260729140000_agent_api_actor_and_source.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts` (`skill_fields.institution_id`)
- Modify: `systems/platform/web/lib/skills/schema.ts`, `lib/skills/types.ts`

- [ ] **Step 1: Write the migration**

Create `systems/platform/web/supabase/migrations/20260729140000_agent_api_actor_and_source.sql`:

```sql
-- Agent API enablement:
--  1. assert_resource_admin previously required auth.uid() = p_actor_id, which
--     rejects every service-role (JWT-less) caller — including the studio's
--     own server actions. Browser-JWT callers keep the identity + role checks;
--     service-role callers are trusted server code and audit rows still record
--     p_actor_id for attribution.
--  2. commit_skill_revision accepts source 'api' for machine-committed revisions.
--  3. skill_fields rows become possible for platform-owned skills
--     (institution_id nullable, stable-ID foreign key).
--  4. A reserved system actor profile is seeded for agent-API audit attribution.
create or replace function private.assert_resource_admin(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    -- Service-role / server-side caller (no JWT subject). Possession of the
    -- service key is the authorization boundary.
    return;
  end if;

  if auth.uid() is distinct from p_actor_id then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;

  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1
      from public.profiles profile
      where profile.id = p_actor_id
        and profile.global_role = 'platform_admin'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  elsif p_institution_id is null or not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = p_actor_id
      and member.institution_id = p_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
end;
$$;

-- commit_skill_revision: identical to 20260727014931 except the source guard
-- now includes 'api' and the audit metadata records the source.
create or replace function public.commit_skill_revision(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_agent_id uuid,
  p_skill_id uuid default null,
  p_expected_lock_version integer default 0,
  p_name text default '',
  p_description text default '',
  p_instructions text default '',
  p_source text default 'manual',
  p_root_checksum text default '',
  p_file_manifest jsonb default '[]'::jsonb,
  p_spec_flavor text default 'generic',
  p_validation_status text default 'valid',
  p_warnings jsonb default '[]'::jsonb,
  p_model_name text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_skill_id uuid := coalesce(p_skill_id, gen_random_uuid());
  v_package_id uuid;
  v_revision_id uuid := gen_random_uuid();
  v_current_lock integer;
  v_publication_status public.skill_publication_status := 'unpublished';
  v_archived_at timestamptz;
  v_created boolean := false;
  v_file record;
  v_file_count integer;
  v_entrypoint_count integer;
  v_new_lock integer;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  perform 1
  from public.agents agent
  where agent.id = p_agent_id
    and agent.id = '00000000-0000-4000-8000-000000000001'::uuid
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'SKILL_AGENT_NOT_FOUND';
  end if;

  if jsonb_typeof(p_file_manifest) <> 'array'
    or jsonb_array_length(p_file_manifest) < 1
    or jsonb_array_length(p_file_manifest) > 128
  then
    raise exception using errcode = '22023', message = 'SKILL_FILE_MANIFEST_INVALID';
  end if;
  if p_root_checksum !~ '^[a-f0-9]{64}$' then
    raise exception using errcode = '22023', message = 'SKILL_ROOT_CHECKSUM_INVALID';
  end if;
  if p_source not in ('manual', 'ai', 'api', 'import', 'duplicate', 'evaluation', 'migration') then
    raise exception using errcode = '22023', message = 'SKILL_SOURCE_INVALID';
  end if;
  if p_spec_flavor not in ('openai', 'anthropic', 'generic') then
    raise exception using errcode = '22023', message = 'SKILL_SPEC_FLAVOR_INVALID';
  end if;
  if p_validation_status not in ('valid', 'warning', 'invalid') then
    raise exception using errcode = '22023', message = 'SKILL_VALIDATION_STATUS_INVALID';
  end if;
  if jsonb_typeof(p_warnings) <> 'array' then
    raise exception using errcode = '22023', message = 'SKILL_WARNINGS_INVALID';
  end if;

  select count(*), count(*) filter (where item ->> 'path' = 'SKILL.md')
  into v_file_count, v_entrypoint_count
  from jsonb_array_elements(p_file_manifest) item;
  if v_file_count < 1 or v_entrypoint_count <> 1 then
    raise exception using errcode = '22023', message = 'SKILL_ENTRYPOINT_INVALID';
  end if;

  set constraints all deferred;

  select
    skill.package_id,
    skill.lock_version,
    skill.publication_status,
    skill.archived_at
  into
    v_package_id,
    v_current_lock,
    v_publication_status,
    v_archived_at
  from public.skills skill
  where skill.id = v_skill_id
    and skill.agent_id = p_agent_id
    and skill.institution_id is not distinct from p_institution_id
  for update;

  if found then
    if v_current_lock <> p_expected_lock_version then
      raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
    end if;
  else
    if exists (
      select 1 from public.skills skill where skill.id = v_skill_id
    ) then
      raise exception using errcode = '42501', message = 'SKILL_SCOPE_MISMATCH';
    end if;
    v_created := true;
    v_package_id := gen_random_uuid();

    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions,
      sort_order, publication_status, archived_at, lock_version,
      package_id, package_revision_id, package_root_checksum,
      owner_scope
    ) values (
      v_skill_id, p_institution_id, p_agent_id,
      trim(p_name), trim(p_description), trim(p_instructions),
      0, 'unpublished', null, 1,
      v_package_id, v_revision_id, p_root_checksum,
      p_owner_scope
    );
  end if;

  insert into public.skill_packages (
    id, institution_id, agent_id, skill_id, created_by, updated_by
  ) values (
    v_package_id, p_institution_id, p_agent_id, v_skill_id, p_actor_id, p_actor_id
  )
  on conflict (id) do update set
    updated_by = p_actor_id, updated_at = now();

  insert into public.skill_package_revisions (
    id, package_id, institution_id, revision_number, created_by
  ) values (
    v_revision_id, v_package_id, p_institution_id, 1, p_actor_id
  );

  for v_file in
    select
      item ->> 'path' as path,
      item ->> 'checksum' as checksum,
      item ->> 'storage_key' as storage_key
    from jsonb_array_elements(p_file_manifest) item
  loop
    insert into public.skill_package_files (
      revision_id, package_id, institution_id, path, checksum, storage_key
    ) values (
      v_revision_id, v_package_id, p_institution_id,
      v_file.path, v_file.checksum, v_file.storage_key
    );
  end loop;

  update public.skills
  set name = trim(p_name),
      description = trim(p_description),
      instructions = trim(p_instructions),
      package_revision_id = v_revision_id,
      package_root_checksum = p_root_checksum,
      lock_version = lock_version + 1,
      updated_at = now()
  where id = v_skill_id
    and agent_id = p_agent_id
    and institution_id is not distinct from p_institution_id
  returning lock_version into v_new_lock;

  set constraints all immediate;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id,
    case when v_created then 'skill.created' else 'skill.revision_committed' end,
    'skill', v_skill_id::text, 'success',
    jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'revision_id', v_revision_id,
      'lock_version', v_new_lock,
      'source', p_source
    )
  );

  return jsonb_build_object(
    'skill_id', v_skill_id,
    'created', v_created,
    'package_id', v_package_id,
    'package_revision_id', v_revision_id,
    'lock_version', v_new_lock
  );
end;
$body$;

alter table public.skill_fields
  alter column institution_id drop not null,
  drop constraint if exists skill_fields_skill_id_institution_id_fkey,
  add constraint skill_fields_skill_id_fkey
    foreign key (skill_id) references public.skills(id) on delete cascade;

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at
) values (
  '00000000-0000-4000-8000-0000000000a1',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'agent-api@system.invalid',
  '', now(), now(), now()
) on conflict (id) do nothing;

insert into public.profiles (id, email, global_role)
values ('00000000-0000-4000-8000-0000000000a1', 'agent-api@system.invalid', 'platform_admin')
on conflict (id) do nothing;
```

- [ ] **Step 2: Update `database.types.ts` for `skill_fields`**

In the `skill_fields` block, change `institution_id: string` to `institution_id: string | null` in `Row`, `institution_id: string` to `institution_id?: string | null` in `Insert`, and `institution_id?: string` to `institution_id?: string | null` in `Update`.

- [ ] **Step 3: Add `"api"` to the TypeScript source enums**

In `lib/skills/schema.ts` line 51, change:

```ts
  source: z.enum(["manual", "ai", "import", "duplicate", "evaluation", "migration"]),
```

to:

```ts
  source: z.enum(["manual", "ai", "api", "import", "duplicate", "evaluation", "migration"]),
```

In `lib/skills/types.ts` line 10, change:

```ts
export type SkillPackageSource = "manual" | "ai" | "import" | "duplicate" | "evaluation" | "migration";
```

to:

```ts
export type SkillPackageSource = "manual" | "ai" | "api" | "import" | "duplicate" | "evaluation" | "migration";
```

- [ ] **Step 4: Verify typecheck**

Run: `cd systems/platform/web && npm run typecheck`
Expected: clean.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add agent-API migration: service-role authz, api source, system actor"
```

### Task 17: Bearer auth helper (`lib/api/auth.ts`) + env vars

**Files:**
- Create: `systems/platform/web/lib/api/auth.ts`
- Modify: `systems/platform/web/lib/env.ts`
- Test: `systems/platform/web/tests/unit/agent-api-auth.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/agent-api-auth.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";

const ACTIVE = "a".repeat(48);
const NEXT = "b".repeat(48);

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    PLATFORM_AGENT_API_TOKEN: ACTIVE,
    PLATFORM_AGENT_API_TOKEN_NEXT: NEXT,
  }),
}));

import { authenticateAgentApi, requireAgentApi, AGENT_API_ACTOR_ID } from "@/lib/api/auth";

function req(auth?: string): NextRequest {
  return new NextRequest("http://localhost/api/v1/skills", {
    headers: auth === undefined ? {} : { authorization: auth },
  });
}

describe("authenticateAgentApi", () => {
  it("returns null when no Authorization header is present", () => {
    expect(authenticateAgentApi(req())).toBeNull();
  });

  it("returns null for a wrong token", () => {
    expect(authenticateAgentApi(req(`Bearer ${"z".repeat(48)}`))).toBeNull();
  });

  it("accepts the active token and derives a stable HMAC binding hash", () => {
    const identity = authenticateAgentApi(req(`Bearer ${ACTIVE}`));
    expect(identity).not.toBeNull();
    expect(identity!.actorId).toBe(AGENT_API_ACTOR_ID);
    expect(identity!.bindingHash).toBe(
      createHmac("sha256", "agent-api").update(ACTIVE).digest("hex"),
    );
  });

  it("accepts the next token during rotation with its own binding hash", () => {
    const identity = authenticateAgentApi(req(`Bearer ${NEXT}`));
    expect(identity!.bindingHash).toBe(
      createHmac("sha256", "agent-api").update(NEXT).digest("hex"),
    );
  });

  it("is case-insensitive on the Bearer scheme and trims whitespace", () => {
    expect(authenticateAgentApi(req(`bearer   ${ACTIVE}  `))).not.toBeNull();
  });

  it("rejects non-Bearer schemes", () => {
    expect(authenticateAgentApi(req(`Basic ${ACTIVE}`))).toBeNull();
  });

  it("does not throw on length-mismatched tokens (timing-safe shape)", () => {
    expect(authenticateAgentApi(req("Bearer short"))).toBeNull();
    expect(authenticateAgentApi(req(`Bearer ${ACTIVE}x`))).toBeNull();
  });
});

describe("requireAgentApi", () => {
  it("returns a 401 UNAUTHORIZED response for invalid tokens", async () => {
    const result = requireAgentApi(req("Bearer nope"));
    expect(result).not.toBeNull();
    const response = result as Response;
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "UNAUTHORIZED" });
  });

  it("passes through the identity for valid tokens", () => {
    const result = requireAgentApi(req(`Bearer ${ACTIVE}`));
    expect((result as { bindingHash?: string }).bindingHash).toBeDefined();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-auth.test.ts`
Expected: FAIL — module `@/lib/api/auth` not found.

- [ ] **Step 3: Add the env vars to `lib/env.ts`**

In `serverSchema`, after `GOV_AGENT_TRUSTED_IP_HEADER` add:

```ts
  PLATFORM_AGENT_API_TOKEN: z.string().min(32).optional(),
  PLATFORM_AGENT_API_TOKEN_NEXT: z.string().min(32).optional(),
```

and in `serverEnv()`:

```ts
    PLATFORM_AGENT_API_TOKEN: process.env.PLATFORM_AGENT_API_TOKEN,
    PLATFORM_AGENT_API_TOKEN_NEXT: process.env.PLATFORM_AGENT_API_TOKEN_NEXT,
```

- [ ] **Step 4: Create `lib/api/auth.ts`**

```ts
import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";

/**
 * Reserved profiles.id of the seeded system actor (migration
 * 20260729140000_agent_api_actor_and_source.sql). Used as the audit
 * actor for every machine-API mutation.
 */
export const AGENT_API_ACTOR_ID = "00000000-0000-4000-8000-0000000000a1";

export type AgentApiIdentity = {
  /** Stable conversation-owner hash derived from the token (resumable). */
  bindingHash: string;
  actorId: string;
};

function extractBearerToken(request: NextRequest): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function tokenMatches(candidate: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Returns the caller identity for a valid agent-API Bearer token, else null. */
export function authenticateAgentApi(request: NextRequest): AgentApiIdentity | null {
  const token = extractBearerToken(request);
  if (!token) return null;
  const env = serverEnv();
  if (
    !tokenMatches(token, env.PLATFORM_AGENT_API_TOKEN)
    && !tokenMatches(token, env.PLATFORM_AGENT_API_TOKEN_NEXT)
  ) {
    return null;
  }
  return {
    bindingHash: createHmac("sha256", "agent-api").update(token).digest("hex"),
    actorId: AGENT_API_ACTOR_ID,
  };
}

/** Identity, or a ready-to-return 401 response. */
export function requireAgentApi(request: NextRequest): AgentApiIdentity | NextResponse {
  const identity = authenticateAgentApi(request);
  if (!identity) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  return identity;
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-auth.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Add agent API bearer auth helper and token env vars"
```

### Task 18: Shared API helpers (`lib/api/skills.ts`)

**Files:**
- Create: `systems/platform/web/lib/api/skills.ts`
- Test: `systems/platform/web/tests/unit/agent-api-helpers.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/agent-api-helpers.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: vi.fn(),
}));

import {
  jsonError,
  parseJsonBody,
  lockBodySchema,
  skillFieldSchema,
  replaceSkillFields,
} from "@/lib/api/skills";

describe("jsonError", () => {
  it("builds the standard envelope", async () => {
    const response = jsonError(409, "EDIT_CONFLICT", { currentLockVersion: 3 });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "EDIT_CONFLICT", details: { currentLockVersion: 3 } });
  });
});

describe("parseJsonBody", () => {
  it("parses valid JSON", async () => {
    const request = new NextRequest("http://x/", { method: "POST", body: JSON.stringify({ a: 1 }) });
    const result = await parseJsonBody(request);
    expect(result).toEqual({ a: 1 });
  });

  it("returns 400 on invalid JSON", async () => {
    const request = new NextRequest("http://x/", { method: "POST", body: "{nope" });
    const result = await parseJsonBody(request);
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(400);
  });

  it("returns 413 when content-length exceeds the cap", async () => {
    const request = new NextRequest("http://x/", {
      method: "POST",
      headers: { "content-length": String(21 * 1024 * 1024) },
      body: "{}",
    });
    const result = await parseJsonBody(request);
    expect((result as NextResponse).status).toBe(413);
    expect(await (result as NextResponse).json()).toEqual({ error: "PAYLOAD_TOO_LARGE" });
  });
});

describe("schemas", () => {
  it("lockBodySchema requires expectedLockVersion", () => {
    expect(lockBodySchema.safeParse({}).success).toBe(false);
    expect(lockBodySchema.safeParse({ expectedLockVersion: 0 }).success).toBe(true);
  });

  it("skillFieldSchema enforces fieldKey shape and field types", () => {
    expect(skillFieldSchema.safeParse({
      fieldKey: "Nama", label: "Nama", fieldType: "text",
    }).success).toBe(false);
    expect(skillFieldSchema.safeParse({
      fieldKey: "nama_lengkap", label: "Nama", fieldType: "textarea", isRequired: true, sortOrder: 2, validation: {},
    }).success).toBe(true);
  });
});

describe("replaceSkillFields", () => {
  it("returns conflict when the lock version does not match", async () => {
    const { createAdminSupabase } = await import("@/lib/supabase/admin");
    const selectEq2 = vi.fn().mockResolvedValue({ data: [], error: null });
    const updateEq = vi.fn().mockReturnValue({ eq: selectEq2.mockReturnValue({ select: vi.fn().mockResolvedValue({ data: [], error: null }) }) });
    const lockSelect = { maybeSingle: vi.fn().mockResolvedValue({ data: { lock_version: 5 }, error: null }) };
    const supabase = {
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "skills") {
          return {
            update: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue({ select: vi.fn().mockResolvedValue({ data: [], error: null }) }) }) }),
            select: vi.fn().mockReturnValue({ eq: vi.fn().mockReturnValue(lockSelect) }),
          };
        }
        throw new Error(`unexpected table ${table}`);
      }),
    };
    (createAdminSupabase as unknown as ReturnType<typeof vi.fn>).mockReturnValue(supabase);

    const result = await replaceSkillFields({
      skillId: "skill-1",
      institutionId: null,
      expectedLockVersion: 3,
      fields: [],
    });

    expect(result).toEqual({ status: "conflict", currentLockVersion: 5 });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-helpers.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Create `lib/api/skills.ts`**

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { platformScope, institutionScope, type ResourceScope, type SkillMutationContext } from "@/lib/resources/scope";
import { SkillPackageError } from "@/lib/skills/errors";
import type { AgentApiIdentity } from "./auth";

const MAX_BODY_BYTES = 20 * 1024 * 1024;

export function jsonError(status: number, code: string, details?: unknown): NextResponse {
  return NextResponse.json(
    details === undefined ? { error: code } : { error: code, details },
    { status },
  );
}

/** Parses a JSON body; 413 over 20 MiB (skill-package archive limit), 400 on bad JSON. */
export async function parseJsonBody(request: NextRequest): Promise<unknown | NextResponse> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return jsonError(413, "PAYLOAD_TOO_LARGE");
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return jsonError(400, "INVALID_REQUEST");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    return jsonError(413, "PAYLOAD_TOO_LARGE");
  }
  try {
    return JSON.parse(text);
  } catch {
    return jsonError(400, "INVALID_REQUEST");
  }
}

export const lockBodySchema = z.object({
  expectedLockVersion: z.number().int().nonnegative(),
}).strict();

export const skillFieldSchema = z.object({
  fieldKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().trim().min(1).max(200),
  fieldType: z.enum(["text", "textarea", "email", "phone", "date", "number", "select", "boolean"]),
  isRequired: z.boolean().default(false),
  sortOrder: z.number().int().nonnegative().default(0),
  validation: z.record(z.string(), z.unknown()).default({}),
}).strict();
export type SkillFieldInput = z.infer<typeof skillFieldSchema>;

export const packageFileSchema = z.object({
  path: z.string().min(1).max(1_024),
  content: z.string().max(5_000_000),
}).strict();

export type SkillRow = {
  id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
  lock_version: number;
  package_id: string | null;
  publication_status: "published" | "unpublished";
  archived_at: string | null;
};

/** Loads a skill owned by the global agent and its ResourceScope; null when absent. */
export async function loadSkillWithScope(
  skillId: string,
): Promise<{ skill: SkillRow; scope: ResourceScope } | null> {
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("skills")
    .select("id, owner_scope, institution_id, lock_version, package_id, publication_status, archived_at")
    .eq("id", skillId)
    .eq("agent_id", GLOBAL_AGENT_ID)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const skill = data as SkillRow;
  if (skill.owner_scope === "platform") {
    return { skill, scope: platformScope() };
  }
  const { data: institution, error: instError } = await supabase
    .from("institutions")
    .select("slug")
    .eq("id", skill.institution_id!)
    .single();
  if (instError || !institution) throw new Error("INSTITUTION_NOT_FOUND");
  return {
    skill,
    scope: institutionScope({ institutionId: skill.institution_id!, institutionSlug: institution.slug }),
  };
}

export function mutationContext(identity: AgentApiIdentity, scope: ResourceScope): SkillMutationContext {
  return { actorId: identity.actorId, scope, agentId: GLOBAL_AGENT_ID };
}

/** 409 EDIT_CONFLICT carrying the skill's current lock version. */
export async function conflictResponse(skillId: string): Promise<NextResponse> {
  const supabase = createAdminSupabase();
  const { data } = await supabase
    .from("skills")
    .select("lock_version")
    .eq("id", skillId)
    .maybeSingle();
  return jsonError(409, "EDIT_CONFLICT", { currentLockVersion: data?.lock_version ?? null });
}

/**
 * Optimistic-lock bump + full field replacement. The UPDATE's WHERE clause is
 * evaluated under the row lock, so a concurrent bump makes exactly one caller
 * see zero rows -> conflict.
 */
export async function replaceSkillFields(input: {
  skillId: string;
  institutionId: string | null;
  expectedLockVersion: number;
  fields: SkillFieldInput[];
}): Promise<{ status: "ok"; lockVersion: number } | { status: "conflict"; currentLockVersion: number | null }> {
  const supabase = createAdminSupabase();
  const { data: bumped, error: bumpError } = await supabase
    .from("skills")
    .update({
      lock_version: input.expectedLockVersion + 1,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.skillId)
    .eq("lock_version", input.expectedLockVersion)
    .select("lock_version");
  if (bumpError) throw bumpError;
  if (!bumped || bumped.length === 0) {
    const { data: current } = await supabase
      .from("skills")
      .select("lock_version")
      .eq("id", input.skillId)
      .maybeSingle();
    return { status: "conflict", currentLockVersion: current?.lock_version ?? null };
  }

  const { error: deleteError } = await supabase
    .from("skill_fields")
    .delete()
    .eq("skill_id", input.skillId);
  if (deleteError) throw deleteError;

  if (input.fields.length > 0) {
    const { error: insertError } = await supabase.from("skill_fields").insert(
      input.fields.map((field) => ({
        institution_id: input.institutionId,
        skill_id: input.skillId,
        field_key: field.fieldKey,
        label: field.label,
        field_type: field.fieldType,
        is_required: field.isRequired,
        sort_order: field.sortOrder,
        validation: field.validation,
      })),
    );
    if (insertError) throw insertError;
  }
  return { status: "ok", lockVersion: input.expectedLockVersion + 1 };
}

/** Maps package-validator throws to 422 VALIDATION_FAILED; null otherwise. */
export function packageValidationResponse(error: unknown): NextResponse | null {
  if (error instanceof z.ZodError) {
    return jsonError(422, "VALIDATION_FAILED", {
      warnings: error.issues.map((issue) => ({
        code: issue.code,
        message: issue.message,
        path: issue.path.join("."),
      })),
    });
  }
  if (error instanceof SkillPackageError) {
    return jsonError(422, "VALIDATION_FAILED", {
      warnings: [{ code: error.name, message: error.message.slice(0, 300) }],
    });
  }
  if (error instanceof Error && /SKILL\.md|SKILL_MD|Frontmatter|Path traversal|entrypoint/i.test(error.message)) {
    return jsonError(422, "VALIDATION_FAILED", {
      warnings: [{ code: "SKILL_PACKAGE_INVALID", message: error.message.slice(0, 300) }],
    });
  }
  return null;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-helpers.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add shared agent API helpers (errors, body parsing, fields, locks)"
```

### Task 19: `GET /api/v1/skills` (list) + `POST /api/v1/skills` (create)

**Files:**
- Create: `systems/platform/web/app/api/v1/skills/route.ts`
- Test: `systems/platform/web/tests/unit/agent-api-skills-routes.test.ts` (new)

- [ ] **Step 1: Write the failing tests**

Create `systems/platform/web/tests/unit/agent-api-skills-routes.test.ts`:

```ts
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const identity = { bindingHash: "h".repeat(64), actorId: "00000000-0000-4000-8000-0000000000a1" };

const { mockRequireAgentApi } = vi.hoisted(() => ({
  mockRequireAgentApi: vi.fn(),
}));
vi.mock("@/lib/api/auth", () => ({ requireAgentApi: mockRequireAgentApi }));

const skillRows: unknown[] = [];
const mockService = {
  create: vi.fn(),
  load: vi.fn(),
  commit: vi.fn(),
};
const mockLifecycle = {
  create: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  hardDelete: vi.fn(),
};

vi.mock("@/lib/skills/service", () => ({
  createSkillRevisionService: () => mockService,
  createSkillLifecycleService: () => mockLifecycle,
}));
vi.mock("@/lib/skills/repository", () => ({
  createSupabaseSkillRepository: () => ({}),
}));

function makeQuery(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  const exec = Promise.resolve({ data: rows, error: null });
  for (const method of ["select", "eq", "is", "order", "maybeSingle", "single"]) {
    chain[method] = vi.fn().mockReturnValue(
      method === "maybeSingle" || method === "single" ? exec : chain,
    );
  }
  return chain;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => makeQuery(skillRows),
  }),
}));

function req(url: string, init?: { method?: string; body?: unknown; auth?: string }): NextRequest {
  return new NextRequest(url, {
    method: init?.method ?? "GET",
    headers: { authorization: `Bearer ${init?.auth ?? "good"}`, "content-type": "application/json" },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  skillRows.length = 0;
  mockRequireAgentApi.mockImplementation((request: NextRequest) => {
    if (request.headers.get("authorization") === "Bearer good") return identity;
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  });
});

describe("GET /api/v1/skills", () => {
  it("rejects missing/invalid tokens with 401", async () => {
    const { GET } = await import("@/app/api/v1/skills/route");
    const response = await GET(req("http://localhost/api/v1/skills", { auth: "bad" }));
    expect(response.status).toBe(401);
  });

  it("lists skills with summary fields", async () => {
    skillRows.push({
      id: "s1", name: "pelacakan-status", description: "d", publication_status: "published",
      archived_at: null, package_revision_id: "r1", lock_version: 4,
      updated_at: "2026-07-29T00:00:00Z", owner_scope: "platform", institution_id: null,
    });
    const { GET } = await import("@/app/api/v1/skills/route");
    const response = await GET(req("http://localhost/api/v1/skills"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skills).toHaveLength(1);
    expect(body.skills[0]).toMatchObject({
      id: "s1", name: "pelacakan-status", publicationStatus: "published",
      lockVersion: 4, activePackageRevisionId: "r1",
    });
  });

  it("rejects invalid filter values with 400", async () => {
    const { GET } = await import("@/app/api/v1/skills/route");
    const response = await GET(req("http://localhost/api/v1/skills?publication_status=flying"));
    expect(response.status).toBe(400);
  });
});

describe("POST /api/v1/skills", () => {
  it("creates an unpublished skill, synthesizing SKILL.md when files are omitted", async () => {
    mockLifecycle.create.mockResolvedValue({
      status: "success", skillId: "s-new", activePackageRevisionId: "r-new",
      publicationStatus: "unpublished", archivedAt: null, lockVersion: 1,
    });
    const { POST } = await import("@/app/api/v1/skills/route");
    const response = await POST(req("http://localhost/api/v1/skills", {
      method: "POST",
      body: { name: "Lacak SPT", description: "Melacak SPT warga", instructions: "Minta nomor SPT." },
    }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      skillId: "s-new", revisionId: "r-new", lockVersion: 1, publicationStatus: "unpublished",
    });
    const call = mockLifecycle.create.mock.calls[0][1];
    expect(call.source).toBe("api");
    expect(call.files).toHaveLength(1);
    expect(call.files[0].path).toBe("SKILL.md");
    expect(Buffer.from(call.files[0].bytes).toString("utf8")).toContain("Minta nomor SPT.");
  });

  it("returns 400 for schema violations", async () => {
    const { POST } = await import("@/app/api/v1/skills/route");
    const response = await POST(req("http://localhost/api/v1/skills", {
      method: "POST",
      body: { name: "" },
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("INVALID_REQUEST");
  });

  it("returns 422 when package validation fails", async () => {
    mockLifecycle.create.mockRejectedValue(
      Object.assign(new Error("SKILL.md wajib memiliki YAML frontmatter."), { name: "Error" }),
    );
    const { POST } = await import("@/app/api/v1/skills/route");
    const response = await POST(req("http://localhost/api/v1/skills", {
      method: "POST",
      body: {
        name: "X", description: "d", instructions: "i",
        files: [{ path: "SKILL.md", content: "no frontmatter" }],
      },
    }));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("VALIDATION_FAILED");
  });

  it("returns 500 when the service reports unavailable", async () => {
    mockLifecycle.create.mockResolvedValue({ status: "unknown", message: "nope" });
    const { POST } = await import("@/app/api/v1/skills/route");
    const response = await POST(req("http://localhost/api/v1/skills", {
      method: "POST",
      body: { name: "X", description: "d", instructions: "i" },
    }));
    expect(response.status).toBe(500);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: FAIL — route module not found.

- [ ] **Step 3: Create `app/api/v1/skills/route.ts`**

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError,
  parseJsonBody,
  packageFileSchema,
  skillFieldSchema,
  packageValidationResponse,
  replaceSkillFields,
  mutationContext,
} from "@/lib/api/skills";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { platformScope } from "@/lib/resources/scope";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { createSkillMarkdownFromProjection } from "@/lib/skills/skill-md";

const listFiltersSchema = z.object({
  owner_scope: z.enum(["platform", "institution"]).nullish(),
  publication_status: z.enum(["published", "unpublished"]).nullish(),
});

export async function GET(request: NextRequest) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;

  const url = new URL(request.url);
  const filters = listFiltersSchema.safeParse({
    owner_scope: url.searchParams.get("owner_scope"),
    publication_status: url.searchParams.get("publication_status"),
  });
  if (!filters.success) return jsonError(400, "INVALID_REQUEST", filters.error.issues);

  const supabase = createAdminSupabase();
  let query = supabase
    .from("skills")
    .select("id, name, description, publication_status, archived_at, package_revision_id, lock_version, updated_at, owner_scope, institution_id")
    .eq("agent_id", GLOBAL_AGENT_ID)
    .order("updated_at", { ascending: false });
  if (filters.data.owner_scope) query = query.eq("owner_scope", filters.data.owner_scope);
  if (filters.data.publication_status) query = query.eq("publication_status", filters.data.publication_status);

  const { data, error } = await query;
  if (error) return jsonError(500, "INTERNAL_ERROR");

  return NextResponse.json({
    skills: (data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      publicationStatus: row.publication_status,
      archivedAt: row.archived_at,
      activePackageRevisionId: row.package_revision_id,
      lockVersion: row.lock_version,
      ownerScope: row.owner_scope,
      institutionId: row.institution_id,
      updatedAt: row.updated_at,
    })),
  });
}

const createBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1_000).default(""),
  instructions: z.string().min(1).max(6_000),
  fields: z.array(skillFieldSchema).max(50).optional(),
  files: z.array(packageFileSchema).min(1).max(128).optional(),
}).strict();

export async function POST(request: NextRequest) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = createBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const { name, description, instructions } = parsed.data;
  const encoder = new TextEncoder();
  const files = (parsed.data.files ?? [{
    path: "SKILL.md",
    content: createSkillMarkdownFromProjection({ name, description, instructions }),
  }]).map((file) => ({ path: file.path, bytes: encoder.encode(file.content) }));

  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  let result;
  try {
    result = await service.create(mutationContext(identity, platformScope()), {
      agentId: GLOBAL_AGENT_ID,
      name,
      description,
      instructions,
      files,
      source: "api",
      modelName: null,
    });
  } catch (error) {
    const validation = packageValidationResponse(error);
    if (validation) return validation;
    throw error;
  }

  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");

  if (parsed.data.fields && parsed.data.fields.length > 0) {
    await replaceSkillFields({
      skillId: result.skillId,
      institutionId: null,
      expectedLockVersion: result.lockVersion,
      fields: parsed.data.fields,
    });
  }

  return NextResponse.json({
    skillId: result.skillId,
    revisionId: result.activePackageRevisionId,
    lockVersion: result.lockVersion,
    publicationStatus: result.publicationStatus,
  }, { status: 201 });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add agent API skills list and create endpoints"
```

### Task 20: `GET /api/v1/skills/[skillId]` (detail) + `GET .../package`

**Files:**
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/route.ts`
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/package/route.ts`
- Modify: `systems/platform/web/tests/unit/agent-api-skills-routes.test.ts` (append tests)

- [ ] **Step 1: Append the failing tests**

Append to `tests/unit/agent-api-skills-routes.test.ts`:

```ts
describe("GET /api/v1/skills/[skillId]", () => {
  it("returns 404 for unknown skills", async () => {
    const { GET } = await import("@/app/api/v1/skills/[skillId]/route");
    const { loadSkillWithScope } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce(null);
    const response = await GET(req("http://localhost/api/v1/skills/s-1"), {
      params: Promise.resolve({ skillId: "s-1" }),
    });
    expect(response.status).toBe(404);
  });

  it("returns detail with fields and revision metadata", async () => {
    const { GET } = await import("@/app/api/v1/skills/[skillId]/route");
    const { loadSkillWithScope } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 3,
        package_id: "p-1", publication_status: "published", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    mockService.load.mockResolvedValueOnce({
      mode: "edit", source: "api", agentId: "a", skillId: "s-1", packageId: "p-1",
      packageRevisionId: "r-1", stagedUploadId: null, expectedLockVersion: 3,
      activePath: "SKILL.md", files: [], validation: { status: "valid", errors: [], warnings: [] }, dirty: false,
    });
    const response = await GET(req("http://localhost/api/v1/skills/s-1"), {
      params: Promise.resolve({ skillId: "s-1" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      skillId: "s-1", publicationStatus: "published", lockVersion: 3,
      activePackageRevisionId: "r-1",
      revision: { id: "r-1", source: "api" },
    });
    expect(Array.isArray(body.fields)).toBe(true);
  });
});

describe("GET /api/v1/skills/[skillId]/package", () => {
  it("returns the manifest with inline text contents", async () => {
    const { GET } = await import("@/app/api/v1/skills/[skillId]/package/route");
    const { loadSkillWithScope } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 3,
        package_id: "p-1", publication_status: "published", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    mockService.load.mockResolvedValueOnce({
      mode: "edit", source: "api", agentId: "a", skillId: "s-1", packageId: "p-1",
      packageRevisionId: "r-1", stagedUploadId: null, expectedLockVersion: 3,
      activePath: "SKILL.md",
      files: [{
        id: "f-1", path: "SKILL.md", mimeType: "text/markdown", byteSize: 42,
        checksum: "c".repeat(64), isText: true, text: "---\nname: x\n---\nbody",
        stagedFileToken: null,
      }],
      validation: { status: "valid", errors: [], warnings: [] }, dirty: false,
    });
    const response = await GET(req("http://localhost/api/v1/skills/s-1/package"), {
      params: Promise.resolve({ skillId: "s-1" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.revisionId).toBe("r-1");
    expect(body.files[0]).toMatchObject({
      path: "SKILL.md", mimeType: "text/markdown", isText: true,
      content: "---\nname: x\n---\nbody",
    });
  });
});
```

These tests mock `@/lib/api/skills` partially — add to the top of the test file (with the other mocks):

```ts
vi.mock("@/lib/api/skills", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/skills")>();
  return { ...actual, loadSkillWithScope: vi.fn() };
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: FAIL — route modules not found.

- [ ] **Step 3: Create `app/api/v1/skills/[skillId]/route.ts`**

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, lockBodySchema, loadSkillWithScope,
  mutationContext, conflictResponse,
} from "@/lib/api/skills";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { createSkillRevisionService, createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

type RouteParams = { params: Promise<{ skillId: string }> };

export async function GET(request: NextRequest, { params }: RouteParams) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const repository = createSupabaseSkillRepository();
  const service = createSkillRevisionService(repository);
  const state = await service.load({ scope: loaded.scope, agentId: GLOBAL_AGENT_ID, skillId });

  const supabase = createAdminSupabase();
  const { data: fieldRows } = await supabase
    .from("skill_fields")
    .select("field_key, label, field_type, is_required, sort_order, validation")
    .eq("skill_id", skillId)
    .order("sort_order", { ascending: true });

  const { data: skillRow } = await supabase
    .from("skills")
    .select("name, description, instructions")
    .eq("id", skillId)
    .single();

  return NextResponse.json({
    skillId,
    name: skillRow?.name ?? "",
    description: skillRow?.description ?? "",
    instructions: skillRow?.instructions ?? "",
    publicationStatus: loaded.skill.publication_status,
    archivedAt: loaded.skill.archived_at,
    lockVersion: state.expectedLockVersion,
    activePackageRevisionId: state.packageRevisionId,
    fields: (fieldRows ?? []).map((row) => ({
      fieldKey: row.field_key,
      label: row.label,
      fieldType: row.field_type,
      isRequired: row.is_required,
      sortOrder: row.sort_order,
      validation: row.validation,
    })),
    revision: {
      id: state.packageRevisionId,
      source: state.source,
      validation: state.validation,
    },
  });
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = lockBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  const result = await service.hardDelete(
    mutationContext(identity, loaded.scope),
    skillId,
    parsed.data.expectedLockVersion,
  );
  if (result.status === "conflict") return conflictResponse(skillId);
  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");
  return NextResponse.json({ skillId, deleted: true });
}
```

- [ ] **Step 4: Create `app/api/v1/skills/[skillId]/package/route.ts`**

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { requireAgentApi } from "@/lib/api/auth";
import { jsonError, loadSkillWithScope } from "@/lib/api/skills";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const service = createSkillRevisionService(createSupabaseSkillRepository());
  const state = await service.load({ scope: loaded.scope, agentId: GLOBAL_AGENT_ID, skillId });

  return NextResponse.json({
    skillId,
    packageId: state.packageId,
    revisionId: state.packageRevisionId,
    files: state.files.map((file) => ({
      path: file.path,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      checksum: file.checksum,
      isText: file.isText,
      ...(file.isText ? { content: file.text } : {}),
    })),
  });
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Add agent API skill detail, package, and hard-delete endpoints"
```

### Task 21: `POST /api/v1/skills/[skillId]/revisions`

**Files:**
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/revisions/route.ts`
- Modify: `systems/platform/web/tests/unit/agent-api-skills-routes.test.ts` (append tests)

- [ ] **Step 1: Append the failing tests**

```ts
describe("POST /api/v1/skills/[skillId]/revisions", () => {
  function revisionReq(body: unknown) {
    return req("http://localhost/api/v1/skills/s-1/revisions", { method: "POST", body });
  }

  it("commits a revision with source api and returns the new lock", async () => {
    const { POST } = await import("@/app/api/v1/skills/[skillId]/revisions/route");
    const { loadSkillWithScope } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 3,
        package_id: "p-1", publication_status: "published", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    mockService.commit.mockResolvedValueOnce({
      status: "success", skillId: "s-1", packageId: "p-1", revisionId: "r-2",
      lockVersion: 4, rootChecksum: "c".repeat(64),
    });
    const response = await POST(revisionReq({
      files: [{ path: "SKILL.md", content: "---\nname: x\ndescription: d\n---\nInstruksi baru." }],
      expectedLockVersion: 3,
    }), { params: Promise.resolve({ skillId: "s-1" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      skillId: "s-1", revisionId: "r-2", lockVersion: 4, publicationStatus: "published",
    });
    const call = mockService.commit.mock.calls[0][0];
    expect(call.source).toBe("api");
    expect(call.actorId).toBe(identity.actorId);
    expect(call.expectedLockVersion).toBe(3);
    expect(Buffer.from(call.files[0].bytes).toString("utf8")).toContain("Instruksi baru.");
  });

  it("maps stale locks to 409 EDIT_CONFLICT with currentLockVersion", async () => {
    const { POST } = await import("@/app/api/v1/skills/[skillId]/revisions/route");
    const { loadSkillWithScope } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 5,
        package_id: "p-1", publication_status: "published", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    mockService.commit.mockResolvedValueOnce({ status: "conflict", message: "stale" });
    const response = await POST(revisionReq({
      files: [{ path: "SKILL.md", content: "---\nname: x\ndescription: d\n---\nbody" }],
      expectedLockVersion: 3,
    }), { params: Promise.resolve({ skillId: "s-1" }) });

    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("EDIT_CONFLICT");
  });

  it("returns 422 when the package fails validation", async () => {
    const { POST } = await import("@/app/api/v1/skills/[skillId]/revisions/route");
    const { loadSkillWithScope } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 3,
        package_id: "p-1", publication_status: "unpublished", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    mockService.commit.mockRejectedValueOnce(
      Object.assign(new Error("SKILL_MD_COUNT"), { name: "SkillPackageError" }),
    );
    const response = await POST(revisionReq({
      files: [{ path: "other.md", content: "no entrypoint" }],
      expectedLockVersion: 3,
    }), { params: Promise.resolve({ skillId: "s-1" }) });

    expect(response.status).toBe(422);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: FAIL — route module not found.

- [ ] **Step 3: Create `app/api/v1/skills/[skillId]/revisions/route.ts`**

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, packageFileSchema, loadSkillWithScope,
  mutationContext, conflictResponse, packageValidationResponse,
} from "@/lib/api/skills";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { createSkillRevisionService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

const revisionBodySchema = z.object({
  files: z.array(packageFileSchema).min(1).max(128),
  expectedLockVersion: z.number().int().nonnegative(),
  source: z.literal("api").default("api"),
}).strict();

/**
 * Commits a new revision. On a published skill this is IMMEDIATELY LIVE
 * (identical to Skill Studio save semantics) — see docs/operations/agent-api.md.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = revisionBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const encoder = new TextEncoder();
  const files = parsed.data.files.map((file) => ({
    path: file.path,
    bytes: encoder.encode(file.content),
  }));

  const service = createSkillRevisionService(createSupabaseSkillRepository());
  let result;
  try {
    result = await service.commit({
      actorId: identity.actorId,
      scope: loaded.scope,
      agentId: GLOBAL_AGENT_ID,
      skillId,
      packageId: loaded.skill.package_id,
      stagedUploadId: null,
      expectedLockVersion: parsed.data.expectedLockVersion,
      source: "api",
      modelName: null,
      files,
    });
  } catch (error) {
    const validation = packageValidationResponse(error);
    if (validation) return validation;
    throw error;
  }

  if (result.status === "conflict") return conflictResponse(skillId);
  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");

  const supabase = createAdminSupabase();
  const { data: skillRow } = await supabase
    .from("skills")
    .select("publication_status")
    .eq("id", skillId)
    .single();

  return NextResponse.json({
    skillId: result.skillId,
    revisionId: result.revisionId,
    lockVersion: result.lockVersion,
    publicationStatus: skillRow?.publication_status ?? loaded.skill.publication_status,
  });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add agent API revision commit endpoint"
```

### Task 22: `PUT /api/v1/skills/[skillId]/fields`

**Files:**
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/fields/route.ts`
- Modify: `systems/platform/web/tests/unit/agent-api-skills-routes.test.ts` (append tests)

- [ ] **Step 1: Append the failing tests**

```ts
describe("PUT /api/v1/skills/[skillId]/fields", () => {
  it("replaces fields and returns the bumped lock", async () => {
    const { PUT } = await import("@/app/api/v1/skills/[skillId]/fields/route");
    const { loadSkillWithScope, replaceSkillFields } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 4,
        package_id: "p-1", publication_status: "published", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    vi.mocked(replaceSkillFields).mockResolvedValueOnce({ status: "ok", lockVersion: 5 });

    const response = await PUT(req("http://localhost/api/v1/skills/s-1/fields", {
      method: "PUT",
      body: {
        expectedLockVersion: 4,
        fields: [
          { fieldKey: "nomor_tiket", label: "Nomor tiket", fieldType: "text", isRequired: true, sortOrder: 1, validation: {} },
        ],
      },
    }), { params: Promise.resolve({ skillId: "s-1" }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ skillId: "s-1", lockVersion: 5 });
    expect(vi.mocked(replaceSkillFields).mock.calls[0][0].fields[0]).toMatchObject({
      fieldKey: "nomor_tiket", isRequired: true,
    });
  });

  it("rejects duplicate fieldKeys with 400", async () => {
    const { PUT } = await import("@/app/api/v1/skills/[skillId]/fields/route");
    const response = await PUT(req("http://localhost/api/v1/skills/s-1/fields", {
      method: "PUT",
      body: {
        expectedLockVersion: 4,
        fields: [
          { fieldKey: "a", label: "A", fieldType: "text" },
          { fieldKey: "a", label: "A lagi", fieldType: "text" },
        ],
      },
    }), { params: Promise.resolve({ skillId: "s-1" }) });
    expect(response.status).toBe(400);
  });

  it("maps lock mismatch to 409", async () => {
    const { PUT } = await import("@/app/api/v1/skills/[skillId]/fields/route");
    const { loadSkillWithScope, replaceSkillFields } = await import("@/lib/api/skills");
    vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
      skill: {
        id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 4,
        package_id: "p-1", publication_status: "published", archived_at: null,
      },
      scope: { kind: "platform" },
    });
    vi.mocked(replaceSkillFields).mockResolvedValueOnce({ status: "conflict", currentLockVersion: 6 });

    const response = await PUT(req("http://localhost/api/v1/skills/s-1/fields", {
      method: "PUT",
      body: { expectedLockVersion: 4, fields: [] },
    }), { params: Promise.resolve({ skillId: "s-1" }) });

    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("EDIT_CONFLICT");
  });
});
```

Add `replaceSkillFields` to the mocked helpers — extend the `vi.mock("@/lib/api/skills", ...)` factory:

```ts
  return { ...actual, loadSkillWithScope: vi.fn(), replaceSkillFields: vi.fn() };
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: FAIL — route module not found.

- [ ] **Step 3: Create `app/api/v1/skills/[skillId]/fields/route.ts`**

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, skillFieldSchema, loadSkillWithScope, replaceSkillFields,
} from "@/lib/api/skills";

const fieldsBodySchema = z.object({
  expectedLockVersion: z.number().int().nonnegative(),
  fields: z.array(skillFieldSchema).max(50),
}).strict().superRefine((value, context) => {
  const seen = new Set<string>();
  for (const [index, field] of value.fields.entries()) {
    if (seen.has(field.fieldKey)) {
      context.addIssue({ code: "custom", path: ["fields", index, "fieldKey"], message: "fieldKey duplikat." });
    }
    seen.add(field.fieldKey);
  }
});

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = fieldsBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const result = await replaceSkillFields({
    skillId,
    institutionId: loaded.skill.institution_id,
    expectedLockVersion: parsed.data.expectedLockVersion,
    fields: parsed.data.fields,
  });

  if (result.status === "conflict") {
    return jsonError(409, "EDIT_CONFLICT", { currentLockVersion: result.currentLockVersion });
  }
  return NextResponse.json({ skillId, lockVersion: result.lockVersion });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add agent API form-fields replacement endpoint"
```

### Task 23: Lifecycle routes — publish / unpublish / archive / restore

**Files:**
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/publish/route.ts`
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/unpublish/route.ts`
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/archive/route.ts`
- Create: `systems/platform/web/app/api/v1/skills/[skillId]/restore/route.ts`
- Modify: `systems/platform/web/tests/unit/agent-api-skills-routes.test.ts` (append tests)

- [ ] **Step 1: Append the failing tests**

```ts
describe("lifecycle endpoints", () => {
  const cases = [
    { name: "publish", method: "publish" as const, status: "published" },
    { name: "unpublish", method: "unpublish" as const, status: "unpublished" },
    { name: "archive", method: "archive" as const, status: "unpublished" },
    { name: "restore", method: "restore" as const, status: "unpublished" },
  ];

  for (const { name, method, status } of cases) {
    it(`POST /api/v1/skills/[skillId]/${name} calls the lifecycle service`, async () => {
      const { POST } = await import(`@/app/api/v1/skills/[skillId]/${name}/route`);
      const { loadSkillWithScope } = await import("@/lib/api/skills");
      vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
        skill: {
          id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 4,
          package_id: "p-1", publication_status: "published", archived_at: null,
        },
        scope: { kind: "platform" },
      });
      mockLifecycle[method].mockResolvedValueOnce({
        status: "success", skillId: "s-1", activePackageRevisionId: "r-1",
        publicationStatus: status, archivedAt: name === "archive" ? "2026-07-29T00:00:00Z" : null,
        lockVersion: 5,
      });

      const response = await POST(req(`http://localhost/api/v1/skills/s-1/${name}`, {
        method: "POST",
        body: { expectedLockVersion: 4 },
      }), { params: Promise.resolve({ skillId: "s-1" }) });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        skillId: "s-1", lockVersion: 5, publicationStatus: status,
      });
      expect(mockLifecycle[method].mock.calls[0][1]).toBe("s-1");
      expect(mockLifecycle[method].mock.calls[0][2]).toBe(4);
    });

    it(`POST /api/v1/skills/[skillId]/${name} maps conflicts to 409`, async () => {
      const { POST } = await import(`@/app/api/v1/skills/[skillId]/${name}/route`);
      const { loadSkillWithScope } = await import("@/lib/api/skills");
      vi.mocked(loadSkillWithScope).mockResolvedValueOnce({
        skill: {
          id: "s-1", owner_scope: "platform", institution_id: null, lock_version: 4,
          package_id: "p-1", publication_status: "published", archived_at: null,
        },
        scope: { kind: "platform" },
      });
      mockLifecycle[method].mockResolvedValueOnce({ status: "conflict", message: "stale" });

      const response = await POST(req(`http://localhost/api/v1/skills/s-1/${name}`, {
        method: "POST",
        body: { expectedLockVersion: 4 },
      }), { params: Promise.resolve({ skillId: "s-1" }) });

      expect(response.status).toBe(409);
    });
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: FAIL — route modules not found.

- [ ] **Step 3: Create the four route files**

All four share one shape. Create `app/api/v1/skills/[skillId]/publish/route.ts`:

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, lockBodySchema, loadSkillWithScope,
  mutationContext, conflictResponse,
} from "@/lib/api/skills";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = lockBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  const result = await service.publish(
    mutationContext(identity, loaded.scope),
    skillId,
    parsed.data.expectedLockVersion,
  );
  if (result.status === "conflict") return conflictResponse(skillId);
  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");

  return NextResponse.json({
    skillId: result.skillId,
    lockVersion: result.lockVersion,
    publicationStatus: result.publicationStatus,
    archivedAt: result.archivedAt,
  });
}
```

Create `app/api/v1/skills/[skillId]/unpublish/route.ts` (full content — same imports as publish):

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, lockBodySchema, loadSkillWithScope,
  mutationContext, conflictResponse,
} from "@/lib/api/skills";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = lockBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  const result = await service.unpublish(
    mutationContext(identity, loaded.scope),
    skillId,
    parsed.data.expectedLockVersion,
  );
  if (result.status === "conflict") return conflictResponse(skillId);
  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");

  return NextResponse.json({
    skillId: result.skillId,
    lockVersion: result.lockVersion,
    publicationStatus: result.publicationStatus,
    archivedAt: result.archivedAt,
  });
}
```

Create `app/api/v1/skills/[skillId]/archive/route.ts` (full content — same imports as publish):

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, lockBodySchema, loadSkillWithScope,
  mutationContext, conflictResponse,
} from "@/lib/api/skills";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = lockBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  const result = await service.archive(
    mutationContext(identity, loaded.scope),
    skillId,
    parsed.data.expectedLockVersion,
  );
  if (result.status === "conflict") return conflictResponse(skillId);
  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");

  return NextResponse.json({
    skillId: result.skillId,
    lockVersion: result.lockVersion,
    publicationStatus: result.publicationStatus,
    archivedAt: result.archivedAt,
  });
}
```

Create `app/api/v1/skills/[skillId]/restore/route.ts` (full content — same imports as publish):

```ts
import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { requireAgentApi } from "@/lib/api/auth";
import {
  jsonError, parseJsonBody, lockBodySchema, loadSkillWithScope,
  mutationContext, conflictResponse,
} from "@/lib/api/skills";
import { createSkillLifecycleService } from "@/lib/skills/service";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const identity = requireAgentApi(request);
  if (identity instanceof NextResponse) return identity;
  const { skillId } = await params;

  const body = await parseJsonBody(request);
  if (body instanceof NextResponse) return body;
  const parsed = lockBodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, "INVALID_REQUEST", parsed.error.issues);

  const loaded = await loadSkillWithScope(skillId);
  if (!loaded) return jsonError(404, "NOT_FOUND");

  const service = createSkillLifecycleService(createSupabaseSkillRepository());
  const result = await service.restore(
    mutationContext(identity, loaded.scope),
    skillId,
    parsed.data.expectedLockVersion,
  );
  if (result.status === "conflict") return conflictResponse(skillId);
  if (result.status !== "success") return jsonError(500, "INTERNAL_ERROR");

  return NextResponse.json({
    skillId: result.skillId,
    lockVersion: result.lockVersion,
    publicationStatus: result.publicationStatus,
    archivedAt: result.archivedAt,
  });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd systems/platform/web && npx vitest run tests/unit/agent-api-skills-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "Add agent API lifecycle endpoints (publish/unpublish/archive/restore)"
```

### Task 24: Bearer auth on `/api/gov-agent/**` routes

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/http.ts` (add `resolveGovAgentCaller`)
- Modify: `systems/platform/web/app/api/gov-agent/conversations/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/current/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/turns/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/finalize/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/retry/route.ts`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachment-reviews/route.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-bearer.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `systems/platform/web/tests/unit/gov-agent-bearer.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";

const TOKEN = "c".repeat(48);
const COOKIE_KEY = Buffer.alloc(32, 1).toString("base64");

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    SUPABASE_SECRET_KEY: "a".repeat(40),
    APP_URL: "http://localhost:3000",
    GOV_AGENT_COOKIE_HASH_KEY: COOKIE_KEY,
    GOV_AGENT_TRUSTED_IP_HEADER: "x-real-ip",
    PLATFORM_AGENT_API_TOKEN: TOKEN,
  }),
}));

import { resolveGovAgentCaller, getBindingCookie, checkOrigin } from "@/lib/gov-agent/http";

function req(init: { auth?: string; cookie?: string; origin?: string }): NextRequest {
  const headers = new Headers();
  if (init.auth) headers.set("authorization", init.auth);
  if (init.cookie) headers.set("cookie", `__Host-gov-agent=${init.cookie}`);
  if (init.origin) headers.set("origin", init.origin);
  return new NextRequest("http://localhost:3000/api/gov-agent/conversations", { headers });
}

describe("resolveGovAgentCaller", () => {
  it("resolves a valid bearer token to its derived binding hash, via bearer", () => {
    const caller = resolveGovAgentCaller(req({ auth: `Bearer ${TOKEN}` }));
    expect(caller).toEqual({
      bindingHash: createHmac("sha256", "agent-api").update(TOKEN).digest("hex"),
      via: "bearer",
    });
  });

  it("rejects an invalid bearer token even when a cookie exists (fail closed)", () => {
    const caller = resolveGovAgentCaller(req({ auth: "Bearer wrong", cookie: "some-cookie" }));
    expect(caller).toBeNull();
  });

  it("falls back to the cookie when no Authorization header is present", () => {
    const cookie = "cookie-token-123";
    const caller = resolveGovAgentCaller(req({ cookie }));
    expect(caller).toEqual({ bindingHash: getBindingCookie(req({ cookie })), via: "cookie" });
  });

  it("returns null with neither bearer nor cookie", () => {
    expect(resolveGovAgentCaller(req({}))).toBeNull();
  });

  it("cookie callers still enforce the origin check; bearer callers skip it", () => {
    const cookieCaller = resolveGovAgentCaller(req({ cookie: "c1", origin: "http://evil.example" }));
    expect(cookieCaller?.via).toBe("cookie");
    expect(() => checkOrigin(req({ cookie: "c1", origin: "http://evil.example" }))).toThrow();

    const bearerCaller = resolveGovAgentCaller(req({ auth: `Bearer ${TOKEN}` }));
    expect(bearerCaller?.via).toBe("bearer"); // route skips checkOrigin for bearer
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd systems/platform/web && npx vitest run tests/unit/gov-agent-bearer.test.ts`
Expected: FAIL — `resolveGovAgentCaller` not exported.

- [ ] **Step 3: Add `resolveGovAgentCaller` to `lib/gov-agent/http.ts`**

Add the import and function:

```ts
import { authenticateAgentApi } from "@/lib/api/auth";

export type GovAgentCaller = { bindingHash: string; via: "bearer" | "cookie" };

/**
 * Citizen callers authenticate with the binding cookie; machine callers with
 * `Authorization: Bearer`. A present-but-invalid bearer fails closed (no
 * cookie fallback). Bearer callers skip the origin check (server-to-server).
 */
export function resolveGovAgentCaller(request: NextRequest): GovAgentCaller | null {
  if (request.headers.get("authorization") !== null) {
    const identity = authenticateAgentApi(request);
    return identity ? { bindingHash: identity.bindingHash, via: "bearer" } : null;
  }
  const bindingHash = getBindingCookie(request);
  return bindingHash ? { bindingHash, via: "cookie" } : null;
}
```

- [ ] **Step 4: Update the routes**

Apply these exact edits per file.

**`conversations/route.ts` (POST)** — add `import { authenticateAgentApi } from "@/lib/api/auth";` to the imports, then insert the bearer branch at the top of the handler, before the cookie flow (which stays byte-identical):

```ts
export async function POST(request: NextRequest) {
  const svc = await getService();

  if (request.headers.get("authorization") !== null) {
    const identity = authenticateAgentApi(request);
    if (!identity) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
    const view = await svc.createConversation(identity.bindingHash);
    return NextResponse.json(view, { status: 201 }); // no cookie minted for bearer
  }

  const existingCookie = getBindingCookie(request);
  // ...rest unchanged
```

**`conversations/current/route.ts`** — all three methods: replace each `getBindingCookie`-based guard with `resolveGovAgentCaller`, skip cookie mint/refresh for bearer. New POST body:

```ts
export async function POST(request: NextRequest) {
  const svc = await getService();
  const caller = resolveGovAgentCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (caller.via === "bearer") {
    const view = await svc.resumeConversation(caller.bindingHash);
    return NextResponse.json(view, { status: 200 });
  }
  // existing cookie flow (mint when absent, resume + refresh when present) unchanged
  const existingCookie = getBindingCookie(request);
  if (!existingCookie) {
    const { token, hash: newHash } = generateBindingToken();
    const view = await svc.newConversation(newHash);
    const response = NextResponse.json(view, { status: 201 });
    applyBindingCookie(response, token);
    return response;
  }
  const view = await svc.resumeConversation(existingCookie);
  const response = NextResponse.json(view, { status: 200 });
  refreshBindingCookie(response, request);
  return response;
}
```

For GET and DELETE in the same file, replace:

```ts
  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
```

with:

```ts
  const caller = resolveGovAgentCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const bindingHash = caller.bindingHash;
```

and keep `refreshBindingCookie(response, request);` calls (they no-op without a cookie).

**`conversations/[conversationId]/route.ts` (GET, DELETE)** — same replacement as the GET/DELETE above.

**`turns/route.ts` (POST)** — replace the guard + origin block:

```ts
  const bindingHash = getBindingCookie(request);
  if (!bindingHash) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    checkOrigin(request);
  } catch {
    return NextResponse.json({ error: "ORIGIN_REJECTED" }, { status: 403 });
  }
```

with:

```ts
  const caller = resolveGovAgentCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (caller.via === "cookie") {
    try {
      checkOrigin(request);
    } catch {
      return NextResponse.json({ error: "ORIGIN_REJECTED" }, { status: 403 });
    }
  }
  const bindingHash = caller.bindingHash;
```

**`attachments/route.ts` (POST)**, **`attachments/[attachmentId]/finalize/route.ts` (POST)**, **`attachment-reviews/route.ts` (POST, PUT)** — same replacement as turns (cookie-only origin check).

**`attachments/[attachmentId]/route.ts` (GET, DELETE)**, **`attachments/[attachmentId]/retry/route.ts` (POST)** — these have no origin check today; apply the plain caller swap:

```ts
  const caller = resolveGovAgentCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const bindingHash = caller.bindingHash;
```

Update each file's import list: add `resolveGovAgentCaller` to the `@/lib/gov-agent/http` import. (`conversations/route.ts` is the only file that also imports `authenticateAgentApi`, shown above.)

- [ ] **Step 5: Run the new and existing route tests**

Run: `cd systems/platform/web && npx vitest run tests/unit/gov-agent-bearer.test.ts tests/unit/gov-agent-routes.test.ts tests/unit/gov-agent-route-handlers.test.ts`
Expected: PASS. The existing mocked-route tests keep passing because they mock `@/lib/gov-agent/http` wholesale; if any of them constructs the real module, update the mock surface to include `resolveGovAgentCaller`.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Accept bearer tokens as alternative caller on gov-agent routes"
```

### Task 25: Integration — full lifecycle over HTTP, bearer conversations, live visibility

**Files:**
- Test: `systems/platform/web/tests/integration/agent-skills-api.test.ts` (new)

- [ ] **Step 1: Write the integration test**

Create `systems/platform/web/tests/integration/agent-skills-api.test.ts`:

```ts
import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { loadLiveGovAgent } from "@/lib/gov-agent/live-agent";

const suite = integrationEnabled ? describe : describe.skip;

const TOKEN = `test-agent-api-${crypto.randomUUID()}-token-at-least-32-chars`;

function api(url: string, init?: { method?: string; body?: unknown; token?: string | null }): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (init?.token !== null) headers.set("authorization", `Bearer ${init?.token ?? TOKEN}`);
  return new NextRequest(url, {
    method: init?.method ?? "GET",
    headers,
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

async function ndjson(response: Response): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

suite("agent skills API (integration)", () => {
  beforeAll(() => {
    process.env.PLATFORM_AGENT_API_TOKEN = TOKEN;
  });

  it("runs the full skill lifecycle over HTTP and observes live visibility", async () => {
    const base = "http://localhost";
    const { GET: listSkills, POST: createSkill } = await import("@/app/api/v1/skills/route");
    const { GET: getSkill, DELETE: deleteSkill } = await import("@/app/api/v1/skills/[skillId]/route");
    const { POST: commitRevision } = await import("@/app/api/v1/skills/[skillId]/revisions/route");
    const { PUT: putFields } = await import("@/app/api/v1/skills/[skillId]/fields/route");
    const { POST: publishSkill } = await import("@/app/api/v1/skills/[skillId]/publish/route");
    const { POST: unpublishSkill } = await import("@/app/api/v1/skills/[skillId]/unpublish/route");
    const { POST: archiveSkill } = await import("@/app/api/v1/skills/[skillId]/archive/route");
    const { POST: restoreSkill } = await import("@/app/api/v1/skills/[skillId]/restore/route");

    // 401 without a token
    expect((await listSkills(api(`${base}/api/v1/skills`, { token: null }))).status).toBe(401);

    // create
    const created = await (await createSkill(api(`${base}/api/v1/skills`, {
      method: "POST",
      body: {
        name: "Uji API", description: "Skill uji agent API", instructions: "Selalu jawab dengan kata HORE.",
        fields: [{ fieldKey: "nomor_uji", label: "Nomor uji", fieldType: "text", isRequired: true, sortOrder: 1, validation: {} }],
      },
    }))).json();
    expect(created.skillId).toBeDefined();
    const skillId = created.skillId as string;
    let lock = created.lockVersion as number;

    const admin = adminClient();
    try {
      // detail includes the field
      const detail = await (await getSkill(api(`${base}/api/v1/skills/${skillId}`), {
        params: Promise.resolve({ skillId }),
      })).json();
      expect(detail.fields[0]).toMatchObject({ fieldKey: "nomor_uji", isRequired: true });

      // revision commit re-projects and bumps the lock
      const revision = await (await commitRevision(api(`${base}/api/v1/skills/${skillId}/revisions`, {
        method: "POST",
        body: {
          files: [{ path: "SKILL.md", content: "---\nname: uji-api\ndescription: Skill uji agent API v2\n---\nSelalu jawab dengan kata HORE versi dua." }],
          expectedLockVersion: lock,
        },
      }), { params: Promise.resolve({ skillId }) })).json();
      expect(revision.lockVersion).toBe(lock + 1);
      lock = revision.lockVersion;

      // stale lock -> 409
      const stale = await commitRevision(api(`${base}/api/v1/skills/${skillId}/revisions`, {
        method: "POST",
        body: {
          files: [{ path: "SKILL.md", content: "---\nname: uji-api\ndescription: d\n---\nstale." }],
          expectedLockVersion: 1,
        },
      }), { params: Promise.resolve({ skillId }) });
      expect(stale.status).toBe(409);

      // fields replace
      const fields = await (await putFields(api(`${base}/api/v1/skills/${skillId}/fields`, {
        method: "PUT",
        body: { expectedLockVersion: lock, fields: [{ fieldKey: "nomor_uji_v2", label: "Nomor uji v2", fieldType: "text", isRequired: false, sortOrder: 1, validation: {} }] },
      }), { params: Promise.resolve({ skillId }) })).json();
      lock = fields.lockVersion;

      // publish -> immediately visible to the live agent
      const published = await (await publishSkill(api(`${base}/api/v1/skills/${skillId}/publish`, {
        method: "POST", body: { expectedLockVersion: lock },
      }), { params: Promise.resolve({ skillId }) })).json();
      lock = published.lockVersion;

      const live = await loadLiveGovAgent(null, "00000000-0000-4000-8000-000000000001");
      expect(live.skills.some((skill) => skill.id === skillId)).toBe(true);

      // commit on a PUBLISHED skill is immediately live (documented semantics)
      const liveRevision = await (await commitRevision(api(`${base}/api/v1/skills/${skillId}/revisions`, {
        method: "POST",
        body: {
          files: [{ path: "SKILL.md", content: "---\nname: uji-api\ndescription: Live edit\n---\nInstruksi live baru." }],
          expectedLockVersion: lock,
        },
      }), { params: Promise.resolve({ skillId }) })).json();
      lock = liveRevision.lockVersion;
      const liveAfter = await loadLiveGovAgent(null, "00000000-0000-4000-8000-000000000001");
      const liveSkill = liveAfter.skills.find((skill) => skill.id === skillId);
      expect(liveSkill?.description).toBe("Live edit");

      // unpublish -> hidden
      const unpublished = await (await unpublishSkill(api(`${base}/api/v1/skills/${skillId}/unpublish`, {
        method: "POST", body: { expectedLockVersion: lock },
      }), { params: Promise.resolve({ skillId }) })).json();
      lock = unpublished.lockVersion;
      const liveHidden = await loadLiveGovAgent(null, "00000000-0000-4000-8000-000000000001");
      expect(liveHidden.skills.some((skill) => skill.id === skillId)).toBe(false);

      // archive + restore
      const archived = await (await archiveSkill(api(`${base}/api/v1/skills/${skillId}/archive`, {
        method: "POST", body: { expectedLockVersion: lock },
      }), { params: Promise.resolve({ skillId }) })).json();
      lock = archived.lockVersion;
      const restored = await (await restoreSkill(api(`${base}/api/v1/skills/${skillId}/restore`, {
        method: "POST", body: { expectedLockVersion: lock },
      }), { params: Promise.resolve({ skillId }) })).json();
      lock = restored.lockVersion;

      // hard delete
      const deleted = await deleteSkill(api(`${base}/api/v1/skills/${skillId}`, {
        method: "DELETE", body: { expectedLockVersion: lock },
      }), { params: Promise.resolve({ skillId }) });
      expect(deleted.status).toBe(200);
      const { data: gone } = await admin.from("skills").select("id").eq("id", skillId).maybeSingle();
      expect(gone).toBeNull();
    } finally {
      await admin.from("skills").delete().eq("id", skillId);
    }
  }, 120_000);

  it("bearer token creates and resumes a conversation with a token-derived binding", async () => {
    const base = "http://localhost";
    const { POST: createConversation } = await import("@/app/api/gov-agent/conversations/route");
    const { GET: getCurrent } = await import("@/app/api/gov-agent/conversations/current/route");

    const created = await createConversation(api(`${base}/api/gov-agent/conversations`, { method: "POST" }));
    expect(created.status).toBe(201);
    expect(created.headers.get("set-cookie")).toBeNull(); // no cookie for bearer
    const view = await created.json();

    const resumed = await getCurrent(api(`${base}/api/gov-agent/conversations/current`));
    expect(resumed.status).toBe(200);
    const resumedView = await resumed.json();
    expect(resumedView.conversationId).toBe(view.conversationId);

    const admin = adminClient();
    await admin.from("agent_conversations").delete().eq("id", view.conversationId);
  }, 60_000);

  it("pass-through loadAttachmentDocuments returns plaintext bytes with integrity check", async () => {
    const admin = adminClient();
    const suffix = crypto.randomUUID().slice(0, 8);
    const bytes = new TextEncoder().encode(`plaintext-${suffix}`);
    const checksum = await crypto.subtle.digest("SHA-256", bytes)
      .then((hash) => Buffer.from(hash).toString("hex"));

    const { data: conversation } = await admin
      .from("agent_conversations")
      .insert({ binding_hash: `pt-${suffix}` })
      .select("id")
      .single();
    const attachmentId = crypto.randomUUID();
    const objectRef = `${conversation!.id}/${attachmentId}`;

    try {
      const { error: uploadError } = await admin.storage
        .from("attachments")
        .upload(objectRef, bytes, { contentType: "text/plain" });
      if (uploadError) throw uploadError;

      const { error: insertError } = await admin.from("agent_attachments").insert({
        id: attachmentId,
        conversation_id: conversation!.id,
        display_name: "doc.txt",
        declared_mime: "text/plain",
        detected_mime: "text/plain",
        byte_size: bytes.byteLength,
        checksum,
        state: "ready",
        object_ref: objectRef,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      });
      if (insertError) throw insertError;

      const { loadAttachmentDocuments } = await import("@/lib/gov-agent/attachments/runtime");
      const documents = await loadAttachmentDocuments({
        conversationId: conversation!.id,
        attachmentIds: [attachmentId],
      });

      expect(documents).toHaveLength(1);
      expect(Buffer.from(documents[0].bytes).toString("utf8")).toBe(`plaintext-${suffix}`);
    } finally {
      await admin.storage.from("attachments").remove([objectRef]);
      await admin.from("agent_conversations").delete().eq("id", conversation!.id);
    }
  }, 60_000);
});
```

Note: `ndjson` is provided for turn-stream assertions if you extend this test to drive `POST .../turns` (requires Ollama; keep it out of the default integration run).

- [ ] **Step 2: Run the integration suite**

Run: `cd systems/platform/web && npm run test:integration -- tests/integration/agent-skills-api.test.ts`
Expected: self-skips without env; with `SUPABASE_TEST_TARGET_CONFIRMED=true` and the Task 16 migration applied to the test database, both tests pass.

- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "Add agent API lifecycle and bearer-conversation integration tests"
```

### Task 26: Reference coding-agent script

**Files:**
- Create: `systems/platform/web/scripts/agent-api-reference.ts`
- Modify: `systems/platform/web/package.json` (add script)

- [ ] **Step 1: Write the script**

Create `systems/platform/web/scripts/agent-api-reference.ts`:

```ts
/**
 * Reference loop for coding agents driving the Agent Skills API end to end:
 * create draft -> publish -> converse -> attach image + document -> revise ->
 * observe changed behavior -> unpublish -> hard delete.
 *
 * Usage:
 *   npm run agent:api-reference
 * Env:
 *   AGENT_API_BASE_URL          (default http://localhost:3000)
 *   PLATFORM_AGENT_API_TOKEN    (required)
 * Requires: platform-web running; Ollama for turns; AI plane for document parse.
 */
const BASE_URL = (process.env.AGENT_API_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const TOKEN = process.env.PLATFORM_AGENT_API_TOKEN;
if (!TOKEN) {
  console.error("PLATFORM_AGENT_API_TOKEN is required");
  process.exit(1);
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const PDF_MIN = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

async function api(path: string, init?: { method?: string; body?: unknown }): Promise<unknown> {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!response.ok) {
    throw new Error(`${init?.method ?? "GET"} ${path} -> ${response.status}: ${text}`);
  }
  return parsed;
}

type StreamEvent = Record<string, unknown> & { type: string };

async function turn(conversationId: string, version: number, input: Record<string, unknown>): Promise<{ events: StreamEvent[]; version: number }> {
  const response = await fetch(`${BASE_URL}/api/gov-agent/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ expectedVersion: version, idempotencyKey: crypto.randomUUID(), input }),
  });
  if (!response.ok || !response.body) {
    throw new Error(`turn -> ${response.status}: ${await response.text()}`);
  }
  const events: StreamEvent[] = [];
  let snapshot = version;
  for (const line of (await response.text()).split("\n").filter(Boolean)) {
    const event = JSON.parse(line) as StreamEvent;
    events.push(event);
    if (event.type === "session") snapshot = event.snapshotVersion as number;
    if (event.type === "done") snapshot = event.snapshotVersion as number;
  }
  return { events, version: snapshot };
}

async function uploadAttachment(conversationId: string, name: string, mime: string, bytes: Buffer): Promise<string> {
  const intent = (await api(`/api/gov-agent/conversations/${conversationId}/attachments`, {
    method: "POST",
    body: { displayName: name, declaredMime: mime, declaredBytes: bytes.byteLength, idempotencyKey: crypto.randomUUID() },
  })) as { attachmentId: string; uploadUrl: string };

  const put = await fetch(intent.uploadUrl, { method: "PUT", body: bytes });
  if (!put.ok) throw new Error(`upload ${name} -> ${put.status}`);

  await api(`/api/gov-agent/conversations/${conversationId}/attachments/${intent.attachmentId}/finalize`, {
    method: "POST",
    body: { idempotencyKey: crypto.randomUUID() },
  });

  for (let attempt = 0; attempt < 30; attempt++) {
    const view = (await api(`/api/gov-agent/conversations/${conversationId}/attachments/${intent.attachmentId}`)) as { state: string; safeFailureCode?: string | null };
    if (view.state === "ready") return intent.attachmentId;
    if (view.state === "failed") throw new Error(`attachment failed: ${view.safeFailureCode}`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`attachment ${name} did not become ready in time`);
}

function tokens(events: StreamEvent[]): string {
  return events.filter((e) => e.type === "token").map((e) => e.delta as string).join("");
}

async function main() {
  const stamp = Date.now();

  console.log("1. create draft skill");
  const created = (await api("/api/v1/skills", {
    method: "POST",
    body: {
      name: `uji-agent-${stamp}`,
      description: "Skill uji referensi agent API",
      instructions: "Selalu jawab dengan satu kata: HORE.",
    },
  })) as { skillId: string; lockVersion: number };
  const skillId = created.skillId;
  let lock = created.lockVersion;
  console.log(`   skillId=${skillId}`);

  try {
    console.log("2. publish");
    const published = (await api(`/api/v1/skills/${skillId}/publish`, {
      method: "POST", body: { expectedLockVersion: lock },
    })) as { lockVersion: number };
    lock = published.lockVersion;

    console.log("3. converse (expect the agent to follow the instructions)");
    const conversation = (await api("/api/gov-agent/conversations", { method: "POST" })) as { conversationId: string; version: number };
    let version = conversation.version;
    const first = await turn(conversation.conversationId, version, { type: "message", text: "Halo, apa kabar?" });
    version = first.version;
    console.log(`   assistant: ${tokens(first.events).slice(0, 120)}`);

    console.log("4. upload an image and a document, then ask about them");
    const imageId = await uploadAttachment(conversation.conversationId, "pixel.png", "image/png", PNG_1PX);
    console.log(`   image ready: ${imageId}`);
    try {
      const docId = await uploadAttachment(conversation.conversationId, "contoh.pdf", "application/pdf", PDF_MIN);
      console.log(`   document ready: ${docId}`);
    } catch (error) {
      console.log(`   document parse unavailable (AI plane offline?): ${(error as Error).message}`);
    }
    const state = (await api(`/api/gov-agent/conversations/${conversation.conversationId}`)) as { version: number };
    version = state.version;
    const withImage = await turn(conversation.conversationId, version, {
      type: "message", text: "Apa yang kamu lihat pada gambar ini?", attachmentIds: [imageId],
    });
    version = withImage.version;
    console.log(`   assistant: ${tokens(withImage.events).slice(0, 120)}`);

    console.log("5. revise instructions (goes live immediately on the published skill)");
    const revised = (await api(`/api/v1/skills/${skillId}/revisions`, {
      method: "POST",
      body: {
        files: [{ path: "SKILL.md", content: `---\nname: uji-agent-${stamp}\ndescription: Skill uji referensi agent API v2\n---\nSelalu jawab dengan dua kata: HORE HORE.` }],
        expectedLockVersion: lock,
      },
    })) as { lockVersion: number };
    lock = revised.lockVersion;

    console.log("6. converse again and compare");
    const second = await turn(conversation.conversationId, version, { type: "message", text: "Sekarang jawab salam saya." });
    console.log(`   assistant: ${tokens(second.events).slice(0, 120)}`);

    console.log("7. unpublish");
    await api(`/api/v1/skills/${skillId}/unpublish`, { method: "POST", body: { expectedLockVersion: lock } });
  } finally {
    console.log("8. hard delete");
    const current = (await api(`/api/v1/skills/${skillId}`).catch(() => null)) as { lockVersion: number } | null;
    if (current) {
      await api(`/api/v1/skills/${skillId}`, { method: "DELETE", body: { expectedLockVersion: current.lockVersion } });
    }
  }
  console.log("done.");
}

await main();
```

- [ ] **Step 2: Register the npm script**

In `systems/platform/web/package.json`, add to `scripts` (after `cleanup:skills`):

```json
    "agent:api-reference": "tsx --env-file-if-exists=.env.local scripts/agent-api-reference.ts",
```

- [ ] **Step 3: Smoke-check the script compiles**

Run: `cd systems/platform/web && npm run typecheck`
Expected: clean. (Top-level await is already used by existing repo scripts such as `scripts/cleanup-skill-packages.ts`, so the tsconfig supports it.)

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "Add agent API reference loop script"
```

### Task 27: Documentation — runbook, README, env examples, compose

**Files:**
- Create: `docs/operations/agent-api.md`
- Modify: `README.md` (env/secret table)
- Modify: `.env.example`, `systems/platform/.env.example`
- Modify: `systems/platform/compose.yml`
- Modify: `docs/operations/agent-skill-studio.md` (note the API + removed evaluation)

- [ ] **Step 1: Write `docs/operations/agent-api.md`**

```md
# Agent API: coding-agent access to skills and citizen conversations

The Agent API lets AI coding agents (OpenCode, Claude Code, Codex, ...) refine
Gov-Agent skills against the live platform through the exact production paths:
commit a revision, publish, converse as a citizen, observe, revise.

## Authentication

Server-only env vars on `platform-web`:

| Var | Purpose |
|---|---|
| `PLATFORM_AGENT_API_TOKEN` | Active bearer token (min 32 chars) |
| `PLATFORM_AGENT_API_TOKEN_NEXT` | Optional next token for zero-downtime rotation |

Every request sends `Authorization: Bearer <token>`. Missing/invalid -> `401
{"error":"UNAUTHORIZED"}`. Comparison is timing-safe; active and next tokens
are both accepted during rotation.

On `/api/gov-agent/**` routes a valid bearer token is an **alternative** to the
citizen binding cookie: it skips the cookie requirement and the origin check.
No cookie is minted for bearer calls; conversations are owned by a stable
`bindingHash = HMAC-SHA256(token, "agent-api")`, so a coding agent can resume
its conversations across runs. The browser cookie flow is unchanged.

## Endpoints (`/api/v1/skills`)

All JSON. All mutations require `expectedLockVersion` (optimistic concurrency).
Error envelope: `{error: CODE, details?}` — `401 UNAUTHORIZED`,
`400 INVALID_REQUEST`, `404 NOT_FOUND`, `409 EDIT_CONFLICT
{currentLockVersion}`, `413 PAYLOAD_TOO_LARGE` (>20 MiB body),
`422 VALIDATION_FAILED {warnings}`, `500 INTERNAL_ERROR`.

| Method & path | Purpose |
|---|---|
| `GET /api/v1/skills` | List; filters `owner_scope`, `publication_status` |
| `GET /api/v1/skills/{id}` | Detail + form fields + active revision metadata |
| `GET /api/v1/skills/{id}/package` | File manifest + inline text contents |
| `POST /api/v1/skills` | Create unpublished from `{name, description, instructions, fields?, files?}` (synthesizes `SKILL.md` when `files` omitted) |
| `POST /api/v1/skills/{id}/revisions` | Commit revision `{files: [{path, content}], expectedLockVersion}`; name/description/instructions re-projected from `SKILL.md` |
| `PUT /api/v1/skills/{id}/fields` | Replace form fields `[{fieldKey, label, fieldType, isRequired, sortOrder, validation}]` |
| `POST /api/v1/skills/{id}/publish` / `unpublish` / `archive` / `restore` | Lifecycle transitions, body `{expectedLockVersion}` |
| `DELETE /api/v1/skills/{id}` | Hard delete (irreversible; storage cleanup enqueued) |

## ⚠ Revision-goes-live semantics

Committing a revision on a **published** skill is **immediately live** for new
citizen turns — identical to Skill Studio save semantics (the live agent reads
the projected `name`/`description`/`instructions` where
`publication_status = 'published'`). Recommended refinement loop on a
production skill: `unpublish -> edit -> publish -> test -> repeat`, or edit
freely on staging/development.

## Evaluation loop (skill refinement)

1. `POST /api/v1/skills/{id}/revisions` — candidate instructions
2. `POST /api/v1/skills/{id}/publish` — must be published to be live
3. `POST /api/gov-agent/conversations` — one conversation per eval case
4. `POST /api/gov-agent/conversations/{id}/turns` — NDJSON stream; drive
   `message` / `consent` / `review` / `confirmation` inputs, including
   mutation approvals; observe `prompt` / `tool_status` / `citation` events
5. (optional) attachment simulation — see below
6. Judge behavior -> back to 1
7. Finish: keep published, or unpublish/archive; `DELETE` to hard delete

## Attachment simulation

Citizen-realistic upload, same flow as the browser:

1. `POST .../attachments` `{displayName, declaredMime, declaredBytes, idempotencyKey}` -> `{attachmentId, uploadUrl}`
2. `PUT {uploadUrl}` with the raw bytes (signed URL, no auth header)
3. `POST .../attachments/{aid}/finalize` `{idempotencyKey}`
4. `GET .../attachments/{aid}` until `state: "ready"` — images (png/jpeg/webp)
   are ready **synchronously**; documents (pdf/office) parse asynchronously via
   MinerU (seconds to tens of seconds)
5. Reference ids in the turn: `{type: "message", text, attachmentIds: [...]}`
   (max 10). Images reach the model as native vision input; parsed document
   markdown is available to the `read_turn_attachments` tool.
6. `POST .../attachment-reviews` for the citizen review step when a mutation
   requires it.

## Reference script

`systems/platform/web/scripts/agent-api-reference.ts` runs the full loop:
create draft -> publish -> converse -> upload image + document -> revise ->
observe -> unpublish -> hard delete.

```bash
cd systems/platform/web
AGENT_API_BASE_URL=http://localhost:3000 PLATFORM_AGENT_API_TOKEN=... npm run agent:api-reference
```
```

- [ ] **Step 2: Update `README.md`**

In the Secret Ownership table, add after the `GOV_AGENT_*` rows:

```md
| `PLATFORM_AGENT_API_TOKEN` | web | — |
| `PLATFORM_AGENT_API_TOKEN_NEXT` | web | — |
```

(The evaluator row was already removed in Task 5.)

- [ ] **Step 3: Update env examples**

In `.env.example` (root) and `systems/platform/.env.example`, add:

```bash
# Bearer token for the machine-facing Agent API (/api/v1/skills + /api/gov-agent)
# PLATFORM_AGENT_API_TOKEN=replace-with-random-48-char-token
# PLATFORM_AGENT_API_TOKEN_NEXT=
```

- [ ] **Step 4: Update `systems/platform/compose.yml`**

In the `platform-web` service environment block (next to the other `GOV_AGENT_*` entries), add:

```yaml
      PLATFORM_AGENT_API_TOKEN: ${PLATFORM_AGENT_API_TOKEN:-}
      PLATFORM_AGENT_API_TOKEN_NEXT: ${PLATFORM_AGENT_API_TOKEN_NEXT:-}
```

(`GOV_AGENT_ATTACHMENT_KEY` entries were already removed in Task 13.)

- [ ] **Step 5: Update `docs/operations/agent-skill-studio.md`**

Add a short section after the Architecture section:

```md
## Machine-facing Agent API

Coding agents can perform the same skill lifecycle over REST with a bearer
token (`/api/v1/skills/*`), including driving citizen conversations for
evaluation. See `docs/operations/agent-api.md`. The in-platform evaluation
system was removed; evaluation is performed by the coding agent itself
through the live conversation API.
```

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "Document the agent API (runbook, README, env, compose)"
```

### Task 28: Final verification gate

- [ ] **Step 1: Full local verification**

Run (in `systems/platform/web`):

```bash
npm run typecheck && npm run lint && npx vitest run && npm run test:integration && npx playwright test --list
```

Expected: all green; e2e discovery lists 11 specs.

- [ ] **Step 2: Repo-level verification**

Run (at repo root):

```bash
npm run verify:layout && npm run lint && npm run typecheck
```

Expected: green. (`npm run build` / full `npm run verify` requires Docker + the full toolchain; run if available.)

- [ ] **Step 3: Citizen cookie-flow e2e regression**

Run: `cd systems/platform/web && npx playwright test tests/e2e/gov-agent.spec.ts`
Expected: PASS (bearer auth did not weaken cookie binding or origin checks).

- [ ] **Step 4: Knowledge-base regression**

Run: `cd systems/platform/web && npx vitest run tests/unit/lightrag-keys.test.ts tests/unit/lightrag-lifecycle.test.ts tests/unit/web-scrape-candidate.test.ts tests/unit/web-scrape-moderation.test.ts`
Expected: PASS (admin knowledge LightRAG pipeline untouched; candidate key derivation intact).

- [ ] **Step 5: Final commit (if any fixes were needed)**

```bash
git add -A
git commit -m "Final verification fixes for agent skills API rollout"
```

---

## Appendix: execution notes

- **Migrations must be applied** (`npx supabase db push` / `--linked`) before: Task 14's integration tests (needs `20260729130000`), Task 25's integration tests (needs `20260729140000`), and production rollout of Tasks 8–13 + 19–24.
- **Rollback:** Phase A routes are additive (delete `app/api/v1/`). Phase C requires the inverse migration only if rollback happens after cutover; pre-cutover encrypted objects were deliberately expired (accepted trade-off 2 in the spec).
- **Secret rotation:** set `PLATFORM_AGENT_API_TOKEN_NEXT`, deploy, flip clients, move NEXT->ACTIVE.
