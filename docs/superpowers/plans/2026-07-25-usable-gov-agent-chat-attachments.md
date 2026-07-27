# Usable Gov-Agent Chat with Session Attachments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a resumable multi-turn official-information chat, a secure 24-hour session attachment hub, and published-capability-driven form attachments with PPID as the first end-to-end reference.

**Architecture:** Keep the existing Next.js conversation API, deterministic workflow, Supabase persistence, LightRAG adapter, and MCP gateway as the trust boundaries. Add sliding anonymous-session persistence and a service-role-only attachment aggregate whose encrypted objects feed a conversation-derived LightRAG workspace and, only after a versioned review and confirmation, an adapter-selected MCP delivery path. Implement and verify the work in three sequential increments so each gate leaves independently usable software.

**Tech Stack:** Next.js 16, React 19, TypeScript 6, Zod 4, Vitest 4, Playwright 1.61, Supabase/Postgres/Storage, LightRAG adapter v1, MCP SDK 1.29, Express 5, FastAPI/SQLModel/Alembic, Node.js crypto, `pdf-parse`, and `yauzl`.

## Global Constraints

- Node.js remains `>=22 <23`, npm remains `>=10 <11`, and the PPID API remains Python 3.13+.
- Anonymous conversations, original files, parsed artifacts, session retrieval namespaces, links, and delivery metadata expire 24 hours after the conversation's latest activity.
- Closing the dialog does not replace or delete the conversation; only **Percakapan baru** requests deletion.
- Official-information answers use active published official knowledge and citations, or the published honest fallback when evidence is insufficient.
- Citizen attachments never enter institutional official knowledge and are never queryable outside their server-derived conversation scope.
- The active AI-plane formats are exactly PDF, TXT, Markdown, HTML, PNG, JPEG, WebP, DOCX, XLSX, and PPTX.
- A file supported for analysis but rejected by a form remains discussable and is projected as `analysis_only`; this is not a storage lifecycle state.
- Extracted form values remain masked, provenance-bearing suggestions until the citizen reviews and confirms them.
- Format, size, count, total-size, required/optional, target field, and upload mode come from the conversation-pinned published MCP capability.
- Generic platform code must not hard-code PPID requirements.
- Browser and model input may not select tenant, published version, retrieval namespace, object path, MCP operation, or file policy.
- No mutation or file delivery occurs without deterministic ownership, consent, review-version, confirmation, checksum, constraint, publication-version, and idempotency gates.
- Durable messages, logs, telemetry, audit events, and errors must not contain file bytes, raw parsed text, raw sensitive values, signed URLs, credentials, or raw MCP payloads.
- Unknown mutation outcomes are persisted as `unknown`, are not retried automatically, and use reconciliation or staff handoff.
- Implementation order is Increment 1 (usable chat), then Increment 2 (attachment hub), then Increment 3 (dynamic MCP form attachments); later increments retain all earlier acceptance criteria.

---

## File Structure

### Existing files to extend

- `systems/platform/web/lib/gov-agent/contracts.ts` — public API schemas for session views, turns, prompts, citations, attachments, and stream events.
- `systems/platform/web/lib/gov-agent/repository.ts` — service-role persistence boundary for conversations, turns, attachment metadata, links, reviews, and deliveries.
- `systems/platform/web/lib/gov-agent/service.ts` — ownership, idempotency, pinned-version loading, stream commit/reload, and deterministic orchestration.
- `systems/platform/web/lib/gov-agent/workflow.ts` — multi-turn information and form state transitions; it never reads object storage or invokes MCP directly.
- `systems/platform/web/lib/gov-agent/published-agent.ts` — loads the exact `agent_version_id` pinned to a conversation.
- `systems/platform/web/components/gov-agent/{client,reducer,provider,dialog,message,prompt}.tsx` — browser session resume, retry, attachment projection, review, and accessible UI.
- `systems/platform/web/components/gov-agent.tsx`, `systems/platform/web/components/hero.tsx`, and `systems/platform/web/app/globals.css` — real hero composer, open/send handoff, responsive layout, and focus behavior.
- `systems/platform/web/lib/agents/{types,schema,version-schema,snapshot}.ts` — snapshot v5 document policies with v1-v4 compatibility.
- `systems/platform/web/lib/mcp/{gateway,service,types}.ts` and `systems/platform/web/components/mcp/tool-mapping-form.tsx` — discovery candidate parsing, admin mapping, and safe server-only transfer calls.
- `systems/platform/web/lib/publication/{checks,service,types}.ts` — document-policy readiness and publication gating.
- `systems/platform/web/lib/lightrag/{client,keys,contracts}.ts` — session-derived opaque workspace/document keys and adapter calls.
- `systems/platform/web/scripts/purge-gov-agent.ts`, worker scripts, Compose, environment examples, and generated Supabase types — background processing and cleanup.

### New focused platform files

- `systems/platform/web/lib/gov-agent/session.ts` — 24-hour constants and expiry calculation.
- `systems/platform/web/lib/gov-agent/errors.ts` — safe error classification and Indonesian citizen copy.
- `systems/platform/web/lib/gov-agent/attachments/contracts.ts` — server and browser attachment schemas and lifecycle projections.
- `systems/platform/web/lib/gov-agent/attachments/crypto.ts` — AES-256-GCM object encryption with conversation/attachment/purpose AAD.
- `systems/platform/web/lib/gov-agent/attachments/inspection.ts` — content-derived MIME and structural inspection.
- `systems/platform/web/lib/gov-agent/attachments/repository.ts` — attachment/job/artifact/link/delivery persistence.
- `systems/platform/web/lib/gov-agent/attachments/service.ts` — upload intent, finalization, deletion, retry, and safe view projection.
- `systems/platform/web/lib/gov-agent/attachments/ai-plane.ts` — LightRAG ingestion/status/query/delete adapter for session workspaces.
- `systems/platform/web/lib/gov-agent/attachments/retrieval.ts` — reference resolution, ambiguity handling, allowlist verification, and provenance.
- `systems/platform/web/lib/gov-agent/attachments/extraction.ts` — masked, reviewable field suggestions derived from attachment retrieval.
- `systems/platform/web/lib/gov-agent/attachments/constraints.ts` — platform ∩ AI-plane ∩ published-MCP intersection.
- `systems/platform/web/lib/gov-agent/attachments/review.ts` — optimistic attachment-to-field review snapshots.
- `systems/platform/web/lib/gov-agent/attachments/dispatcher.ts` — deterministic delivery gate and the three transfer modes.
- `systems/platform/web/lib/gov-agent/attachments/opaque-reference.ts` — audience-bound, expiring, one-use server references.
- `systems/platform/web/worker/attachment-worker.ts` — leased ingestion/retry/cleanup worker.
- `systems/platform/web/components/gov-agent/attachment-card.tsx` and `attachment-list.tsx` — safe metadata, progress, eligibility, and actions.

### New routes and persistence

- `systems/platform/web/app/api/gov-agent/conversations/current/route.ts` — cookie-bound create-or-resume and new-conversation operations.
- `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/route.ts` — list and create upload intent.
- `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/finalize/route.ts` — idempotent upload finalization.
- `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/route.ts` — delete attachment.
- `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/retry/route.ts` — idempotent parse retry.
- `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachment-reviews/route.ts` — link edits and review snapshots.
- `systems/platform/web/app/api/gov-agent/attachment-references/[token]/route.ts` — server-to-server one-use opaque transfer.
- `systems/platform/web/supabase/migrations/20260725130000_usable_gov_agent_sessions.sql` — atomic resume, sliding expiry, turn replay, and cleanup request state.
- `systems/platform/web/supabase/migrations/20260725140000_session_attachment_hub.sql` — private bucket, attachment aggregate, processing jobs, and cleanup RPCs.
- `systems/platform/web/supabase/migrations/20260725150000_published_document_policies.sql` — mapped document policies and publication-readiness persistence.

### PPID reference adapter

- `contracts/ppid-mcp-v2.json` and `contracts/ppid-integration-v1.json` — document envelope and multipart integration contract.
- `systems/platform/mcp-runtime/src/servers/ppid/{contract,client,server}.ts` — `direct` transfer validation and PPID forwarding.
- `systems/ppid/api/app/api/integration.py`, `app/core/uploads.py`, and `app/services/information_requests.py` — validate and atomically persist Gov-Agent KTP/ToR uploads.

---

## Increment 1 — Usable Official-Information Chat

### Task 1: Atomic 24-Hour Conversation Resume

**Files:**
- Create: `systems/platform/web/lib/gov-agent/session.ts`
- Create: `systems/platform/web/supabase/migrations/20260725130000_usable_gov_agent_sessions.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-session-migration.test.ts`
- Test: `systems/platform/web/tests/integration/gov-agent-resume.test.ts`

**Interfaces:**
- Consumes: existing `agent_conversations`, `agent_turns`, `commit_agent_workflow_boundary`, and service-role-only access.
- Produces: `SESSION_TTL_MS`, `sessionExpiry(now?: Date): string`, and repository RPCs `resume_or_create_agent_conversation(binding_hash, institution_id, agent_id, agent_version_id, expires_at)`, `begin_agent_turn(conversation_id, expected_version, idempotency_key, request_hash)`, `touch_agent_session(conversation_id, binding_hash, expires_at)`, and `request_agent_conversation_cleanup(conversation_id, binding_hash)`.

- [ ] **Step 1: Write the failing session-constant and migration contract tests**

```ts
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SESSION_TTL_MS, sessionExpiry } from "@/lib/gov-agent/session";

it("uses a sliding 24-hour session lifetime", () => {
  expect(SESSION_TTL_MS).toBe(86_400_000);
  expect(sessionExpiry(new Date("2026-07-25T00:00:00.000Z")))
    .toBe("2026-07-26T00:00:00.000Z");
});

it("atomically resumes one active conversation per binding", () => {
  const sql = readFileSync(
    "supabase/migrations/20260725130000_usable_gov_agent_sessions.sql",
    "utf8",
  ).toLowerCase();
  expect(sql).toContain("pg_advisory_xact_lock");
  expect(sql).toContain("resume_or_create_agent_conversation");
  expect(sql).toContain("expires_at = now() + interval '24 hours'");
  expect(sql).toContain("session_status");
  expect(sql).toContain("begin_agent_turn");
  expect(sql).toContain("idempotency_conflict");
  expect(sql).toContain("request_agent_conversation_cleanup");
});
```

- [ ] **Step 2: Run the focused tests and verify the missing module/migration failure**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-session-migration.test.ts`

Expected: FAIL because `lib/gov-agent/session.ts` and the migration do not exist.

- [ ] **Step 3: Add the exact session helper and migration behavior**

```ts
// lib/gov-agent/session.ts
export const SESSION_TTL_MS = 24 * 60 * 60 * 1_000;

export function sessionExpiry(now = new Date()): string {
  return new Date(now.getTime() + SESSION_TTL_MS).toISOString();
}
```

The migration must:

```sql
alter table public.agent_conversations
  add column session_status text not null default 'active'
  check (session_status in ('active', 'cleanup_pending', 'cleanup_failed'));

create unique index agent_conversations_one_active_binding_idx
  on public.agent_conversations(binding_hash)
  where session_status = 'active';

-- resume_or_create_agent_conversation takes binding, institution, agent,
-- pinned version, and expiry; it locks hashtextextended(binding, 0), returns
-- an unexpired active row, marks an expired row cleanup_pending, or inserts.
-- begin_agent_turn locks the conversation row, checks expected_version, and
-- returns existing only when both idempotency_key and request_hash match.
-- commit_agent_workflow_boundary also updates updated_at and expires_at by
-- 24 hours. Events receive the same expiry as the conversation.
```

Use a security-definer RPC with `set search_path = ''`, explicit service-role grants, and revocation from `public`, `anon`, and `authenticated`.

- [ ] **Step 4: Regenerate/update Supabase types and prove create-or-resume concurrency**

Add integration cases that call resume concurrently with the same binding and assert equal IDs; call `begin_agent_turn` concurrently and assert one started/one replay; reuse a key with another request hash and assert `idempotency_conflict`; assert `expires_at` moves forward after a committed turn; and assert an expired row becomes `cleanup_pending`.

Run: `cd systems/platform/web && npm run test:integration -- tests/integration/gov-agent-resume.test.ts`

Expected: PASS against the migrated test Supabase project.

- [ ] **Step 5: Commit Increment 1 persistence**

```bash
git add systems/platform/web/lib/gov-agent/session.ts \
  systems/platform/web/supabase/migrations/20260725130000_usable_gov_agent_sessions.sql \
  systems/platform/web/lib/supabase/database.types.ts \
  systems/platform/web/tests/unit/gov-agent-session-migration.test.ts \
  systems/platform/web/tests/integration/gov-agent-resume.test.ts
git commit -m "feat(gov-agent): add resumable 24-hour sessions"
```

### Task 2: Cookie-Bound Current Conversation and Pinned Version

**Files:**
- Create: `systems/platform/web/app/api/gov-agent/conversations/current/route.ts`
- Modify: `systems/platform/web/lib/gov-agent/repository.ts:61-118,169-423`
- Modify: `systems/platform/web/lib/gov-agent/service.ts:25-71,154-165`
- Modify: `systems/platform/web/lib/gov-agent/published-agent.ts:72-84,188-243`
- Modify: `systems/platform/web/lib/gov-agent/http.ts:17-38`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/route.ts:25-40`
- Modify: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/route.ts:41-58`
- Test: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-route-handlers.test.ts`

**Interfaces:**
- Consumes: Task 1 RPCs and `sessionExpiry()`.
- Produces: `GovAgentService.resumeConversation(bindingHash): Promise<ConversationView>`, `newConversation(bindingHash): Promise<ConversationView>`, `refreshBindingCookie(request, response): void`, and `loadPublishedGovAgentVersion({ institutionId, agentId, versionId }): Promise<PublishedGovAgent>`.

- [ ] **Step 1: Write failing service tests for resume, deletion, and pinned publication**

```ts
it("resumes the cookie-owned active conversation", async () => {
  repo.resumeConversation = vi.fn().mockResolvedValue({
    id: uuid(1), institutionId: uuid(2), agentId: uuid(3),
    agentVersionId: uuid(4), publicState: "routing", version: 2,
    expiresAt: "2026-07-26T00:00:00.000Z",
  });
  repo.loadView = vi.fn().mockResolvedValue(view({ version: 2 }));
  await expect(new GovAgentServiceImpl(repo).resumeConversation("a".repeat(64)))
    .resolves.toMatchObject({ conversationId: uuid(1), version: 2 });
});

it("loads the version pinned on the conversation", async () => {
  await service.runTurn(turnInput);
  expect(loadPublishedGovAgentVersion).toHaveBeenCalledWith({
    institutionId: uuid(2), agentId: uuid(3), versionId: uuid(4),
  });
});

it("requests cleanup without clearing the anonymous binding", async () => {
  const response = await DELETE(requestWithBinding, routeParams);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    conversationId: expect.any(String), version: 0, messages: [],
  });
  expect(response.headers.get("set-cookie")).not.toMatch(/Max-Age=0/);
});
```

- [ ] **Step 2: Run tests to verify the new interfaces fail**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-route-handlers.test.ts`

Expected: FAIL because resume/new methods and pinned-version loading are absent.

- [ ] **Step 3: Implement repository and service methods**

```ts
export interface GovAgentService {
  resumeConversation(bindingHash: string): Promise<ConversationView>;
  newConversation(bindingHash: string): Promise<ConversationView>;
  getConversation(conversationId: string, bindingHash: string): Promise<ConversationView>;
  runTurn(input: RunTurnInput): Promise<ReadableStream<Uint8Array>>;
  deleteConversation(conversationId: string, bindingHash: string): Promise<void>;
}

export async function loadPublishedGovAgentVersion(input: {
  institutionId: string;
  agentId: string;
  versionId: string;
}): Promise<PublishedGovAgent> {
  // Select agent_versions by all three IDs, parse that immutable snapshot,
  // and resolve only tools/sources named in that snapshot.
}
```

`resumeConversation` resolves the current published version only when creating a row; an existing row retains its own `agent_version_id`. `newConversation` marks the current row `cleanup_pending`, then calls the same atomic resume/create path with the unchanged binding.

Replace the application-level read-then-insert turn sequence with `begin_agent_turn`. Include `request_hash` in `PersistedTurn` and return `idempotency_conflict` when the same key carries a different payload.

- [ ] **Step 4: Route POST/GET/DELETE through the current-session semantics**

`POST /api/gov-agent/conversations/current` creates the binding cookie only when absent and returns `200` for resume or `201` for creation. `DELETE /api/gov-agent/conversations/current` requests cleanup and returns `200` with a new empty view without deleting the binding cookie. Keep the old collection POST as a compatibility alias during this increment.

`refreshBindingCookie` reissues the existing raw `__Host-gov-agent` token with `Max-Age=86400`; call it on resume, accepted turns, and every attachment mutation so the browser binding and database aggregate share the same sliding activity window.

- [ ] **Step 5: Run unit and route tests**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-route-handlers.test.ts tests/unit/gov-agent-published-agent.test.ts`

Expected: PASS, including an assertion that a conversation pinned to v1 does not load a newly published v2.

- [ ] **Step 6: Commit the current-conversation boundary**

```bash
git add systems/platform/web/app/api/gov-agent/conversations \
  systems/platform/web/lib/gov-agent/repository.ts \
  systems/platform/web/lib/gov-agent/service.ts \
  systems/platform/web/lib/gov-agent/published-agent.ts \
  systems/platform/web/tests/unit/gov-agent-service.test.ts \
  systems/platform/web/tests/unit/gov-agent-route-handlers.test.ts \
  systems/platform/web/tests/unit/gov-agent-published-agent.test.ts
git commit -m "feat(gov-agent): resume cookie-bound conversations"
```

### Task 3: Re-Entrant Information Workflow and Honest Evidence Boundary

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts:3-8,127-153`
- Modify: `systems/platform/web/lib/gov-agent/workflow.ts:73-125,344-439,987-1023`
- Modify: `systems/platform/web/lib/gov-agent/service.ts:219-263`
- Test: `systems/platform/web/tests/unit/gov-agent-workflow.test.ts`
- Test: `systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts`

**Interfaces:**
- Consumes: `WorkflowRunInput["answerInformation"]` and conversation-pinned `PublishedGovAgent`.
- Produces: `resetInformationSnapshot(previous): WorkflowSnapshot` and a committed boundary whose persisted state is `routing` after an information answer while the turn status is `completed`.

- [ ] **Step 1: Add failing transition tests**

```ts
it("returns to routing after a cited information answer", async () => {
  const result = await runGovAgentWorkflow(makeInput({
    snapshot: snapshot({ state: "routing" }),
    turn: { type: "message", text: "Apa syarat KTP?" },
    classifyIntent: async () => ({
      intent: "information", selectedSkillId: null,
      statusLookupKind: null, safeNextQuestion: null,
    }),
    answerInformation: async ({ onCitation, onToken }) => {
      const citation = { sourceId: uuid(9), title: "Syarat KTP", location: { page: 2 } };
      onCitation(citation); onToken("Bawa KK.");
      return { text: "Bawa KK.", citations: [citation] };
    },
  }));
  expect(result.snapshot).toMatchObject({
    state: "routing", intent: null, selectedSkillId: null, pendingPrompt: null,
  });
  expect(result.terminal).toBe(true);
});

it("accepts the next message after an information fallback", async () => {
  const first = await runGovAgentWorkflow(noEvidenceInput());
  const second = await runGovAgentWorkflow(makeInput({
    snapshot: first.snapshot,
    turn: { type: "message", text: "Bagaimana membayar PBB?" },
    classifyIntent: informationDecision,
    answerInformation: citedAnswer,
  }));
  expect(second.messages.at(-1)?.content).toBe("Bayar melalui kanal resmi.");
});
```

- [ ] **Step 2: Run the workflow tests and observe terminal-state failures**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-workflow.test.ts`

Expected: FAIL because information answers currently persist `completed`.

- [ ] **Step 3: Reset only completed information turns to the routable state**

```ts
export function resetInformationSnapshot(previous: WorkflowSnapshot): WorkflowSnapshot {
  return {
    ...previous,
    state: "routing",
    intent: null,
    selectedSkillId: null,
    pendingPrompt: null,
    confirmationId: null,
    mutationActionId: null,
    caseReference: null,
  };
}
```

Use this snapshot for both cited answers and `RETRIEVAL_EMPTY`. Keep form states deterministic, and allow a new `message` from terminal `completed`, `handoff`, or `failed` only by first resetting the prior operation to a fresh routing snapshot.

- [ ] **Step 4: Persist the citizen message and assistant answer only at the boundary**

Ensure the workflow adds the sanitized user message and final assistant message to `boundary.messages`; token events remain transient. `commitBoundary` is the only path that makes either visible after reload.

- [ ] **Step 5: Run unit and acceptance tests**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-workflow.test.ts tests/acceptance/lightrag-gov-agent.test.ts`

Expected: PASS for cited answers, six topic prompts with/without evidence, honest fallback, two sequential information turns, and no model-knowledge fill.

- [ ] **Step 6: Commit multi-turn information**

```bash
git add systems/platform/web/lib/gov-agent/contracts.ts \
  systems/platform/web/lib/gov-agent/workflow.ts \
  systems/platform/web/lib/gov-agent/service.ts \
  systems/platform/web/tests/unit/gov-agent-workflow.test.ts \
  systems/platform/web/tests/acceptance/lightrag-gov-agent.test.ts
git commit -m "feat(gov-agent): make information chat multi-turn"
```

### Task 4: Idempotent Retry, Conflict Reload, and Friendly Errors

**Files:**
- Create: `systems/platform/web/lib/gov-agent/errors.ts`
- Modify: `systems/platform/web/components/gov-agent/client.ts`
- Modify: `systems/platform/web/components/gov-agent/reducer.ts`
- Modify: `systems/platform/web/components/gov-agent/provider.tsx`
- Modify: `systems/platform/web/components/gov-agent/message.tsx`
- Test: `systems/platform/web/tests/unit/gov-agent-errors.test.ts`
- Test: `systems/platform/web/tests/gov-agent-ui.test.tsx`

**Interfaces:**
- Consumes: Task 2 current-conversation route and Task 3 committed view.
- Produces: `PendingTurn { expectedVersion; idempotencyKey; input }`, `sendTurn(conversationId, pending, dispatch, signal)`, `retryLastTurn()`, `reloadConversation()`, and `citizenError(code): { message; retryable; action }`.

- [ ] **Step 1: Write failing retry and error-copy tests**

```ts
it("retries with the same idempotency key and payload", async () => {
  await provider.sendMessage("Apa syarat KTP?");
  const first = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
  await provider.retryLastTurn();
  const replay = JSON.parse(fetchMock.mock.calls[1][1]!.body as string);
  expect(replay).toEqual(first);
});

it.each([
  ["VERSION_CONFLICT", "Percakapan berubah di tab lain. Muat ulang percakapan."],
  ["RETRIEVAL_EMPTY", "Informasi belum ditemukan pada sumber resmi yang tersedia."],
  ["OLLAMA_UNAVAILABLE", "Layanan jawaban sedang tidak tersedia. Silakan coba lagi."],
  ["STREAM_ERROR", "Koneksi terputus sebelum jawaban selesai. Silakan coba lagi."],
])("maps %s to citizen-safe copy", (code, message) => {
  expect(citizenError(code).message).toBe(message);
  expect(message).not.toMatch(/exception|stack|lightrag|ollama/i);
});
```

- [ ] **Step 2: Run tests and verify retry currently generates a new key**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-errors.test.ts tests/gov-agent-ui.test.tsx`

Expected: FAIL because the retry button has no handler and `sendTurn` generates its key internally.

- [ ] **Step 3: Move idempotency ownership to the provider**

```ts
export type PendingTurn = {
  expectedVersion: number;
  idempotencyKey: string;
  input: TurnInput;
};

export async function sendTurn(
  conversationId: string,
  pending: PendingTurn,
  dispatch: (action: ClientAction) => void,
  signal?: AbortSignal,
): Promise<"done" | "reload" | "failed">;
```

Keep `lastTurn` until a committed view reload succeeds. A stream disconnect discards draft tokens, retains the pending turn, and leaves committed messages untouched. `VERSION_CONFLICT` triggers GET/reload and does not silently resubmit.

- [ ] **Step 4: Render only friendly copy and wire retry**

Pass `onRetry` into `GovAgentDialog` and `Message`; remove raw code rendering and the visible `Kode:` label. Disable retry for `MUTATION_UNKNOWN`. After any `done` event, reload the committed view so replayed turns recover their stored assistant message.

- [ ] **Step 5: Run client, reducer, and UI tests**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-errors.test.ts tests/unit/gov-agent-stream.test.ts tests/gov-agent-ui.test.tsx tests/components/gov-agent-v2.test.tsx`

Expected: PASS for safe replay, partial-stream discard, committed-view reload, two-tab conflict copy, and friendly messages.

- [ ] **Step 6: Commit reliable turn handling**

```bash
git add systems/platform/web/lib/gov-agent/errors.ts \
  systems/platform/web/components/gov-agent \
  systems/platform/web/tests/unit/gov-agent-errors.test.ts \
  systems/platform/web/tests/gov-agent-ui.test.tsx \
  systems/platform/web/tests/components/gov-agent-v2.test.tsx
git commit -m "feat(gov-agent): add safe turn retry and errors"
```

### Task 5: Real Hero Composer and New-Conversation UI

**Files:**
- Modify: `systems/platform/web/components/gov-agent.tsx:14-92`
- Modify: `systems/platform/web/components/hero.tsx:1-50`
- Modify: `systems/platform/web/components/gov-agent/provider.tsx`
- Modify: `systems/platform/web/components/gov-agent/dialog.tsx`
- Modify: `systems/platform/web/app/page.tsx:7-18`
- Modify: `systems/platform/web/app/globals.css:229-299,520-899,1145-1426`
- Test: `systems/platform/web/tests/home-page.test.tsx`
- Test: `systems/platform/web/tests/gov-agent-ui.test.tsx`

**Interfaces:**
- Consumes: `resumeConversation`, `sendMessage`, and `newConversation`.
- Produces: render props `openAgent(trigger?)`, `submitHeroMessage(text, trigger)`, `openHeroAttachmentPicker(trigger)` (implemented as dialog-open only until Increment 2), and `heroEntryRef: RefObject<HTMLFormElement | null>`.

- [ ] **Step 1: Write failing accessible hero and reset tests**

```tsx
it("sends from the hero with Enter and preserves Shift+Enter", async () => {
  render(<Home />);
  const heroInput = screen.getByRole("textbox", { name: "Tanyakan layanan publik" });
  await user.type(heroInput, "Apa syarat KTP?{enter}");
  expect(await screen.findByRole("dialog", { name: /gov-agent/i })).toBeVisible();
  expect(screen.getByText("Apa syarat KTP?")).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: /ketik pertanyaan/i }), "baris 1{shift>}{enter}{/shift}baris 2");
  expect(screen.getByRole("textbox", { name: /ketik pertanyaan/i })).toHaveValue("baris 1\nbaris 2");
});

it("confirms and starts a new empty conversation", async () => {
  await openConversationWithMessage();
  await user.click(screen.getByRole("button", { name: "Percakapan baru" }));
  expect(screen.getByRole("alertdialog")).toHaveTextContent(/menghapus pesan/i);
  await user.click(screen.getByRole("button", { name: "Hapus dan mulai baru" }));
  expect(await screen.findByText(/coba tanyakan tentang/i)).toBeVisible();
});
```

- [ ] **Step 2: Run component tests and verify the hero is still a button**

Run: `cd systems/platform/web && npm test -- tests/home-page.test.tsx tests/gov-agent-ui.test.tsx`

Expected: FAIL because the hero has no textbox/form semantics and the header has no new-conversation action.

- [ ] **Step 3: Replace the hero button with a real form**

```tsx
<form ref={heroEntryRef} className="agent-entry" onSubmit={submit}>
  <MessageSquareText aria-hidden="true" size={20} />
  <textarea
    aria-label="Tanyakan layanan publik"
    rows={1}
    maxLength={500}
    value={draft}
    onChange={(event) => setDraft(event.target.value)}
    onKeyDown={(event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    }}
  />
  <button type="button" aria-label="Lampirkan berkas" onClick={openAttachment}>
    <Paperclip aria-hidden="true" size={20} />
  </button>
  <button type="submit" aria-label="Kirim pertanyaan" disabled={!draft.trim()}>
    <ArrowRight aria-hidden="true" size={22} />
  </button>
</form>
```

Queue the first message while the dialog resumes/creates its session, and clear the hero draft only after the provider accepts the queued send.

- [ ] **Step 4: Add new-conversation confirmation and stable close/reopen behavior**

Use the existing `AlertDialog` primitives. Skip confirmation only when both messages and attachments are empty. Closing aborts rendering, not persistence; reopening calls the current-session route and reloads the same ID.

- [ ] **Step 5: Update responsive and focus CSS**

Keep the composer visible at 390×844 and 1366×768, use `min-width: 0` on attachment/message rows, maintain the focus trap, return focus to the triggering control, and expose streaming/upload status through a polite live region.

- [ ] **Step 6: Run Increment 1 UI tests**

Run: `cd systems/platform/web && npm test -- tests/home-page.test.tsx tests/gov-agent-ui.test.tsx tests/components/gov-agent-v2.test.tsx`

Expected: PASS with six topic cards, hero send, close/reopen, new-conversation confirmation, keyboard behavior, and no raw error code.

- [ ] **Step 7: Commit the usable chat UI**

```bash
git add systems/platform/web/components/gov-agent.tsx \
  systems/platform/web/components/hero.tsx \
  systems/platform/web/components/gov-agent \
  systems/platform/web/app/page.tsx \
  systems/platform/web/app/globals.css \
  systems/platform/web/tests/home-page.test.tsx \
  systems/platform/web/tests/gov-agent-ui.test.tsx
git commit -m "feat(gov-agent): make the chat entry fully usable"
```

### Task 6: Increment 1 End-to-End Gate

**Files:**
- Modify: `systems/platform/web/tests/e2e/gov-agent.spec.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`

**Interfaces:**
- Consumes: Tasks 1-5.
- Produces: a repeatable Increment 1 acceptance journey and documented evidence commands.

- [ ] **Step 1: Add failing Playwright journeys**

Add journeys that:

```ts
await heroInput.fill("Apa syarat KTP?");
await heroInput.press("Enter");
await expect(dialog.getByText(/sumber resmi/i)).toBeVisible();
const conversationId = await page.getByTestId("conversation-id").getAttribute("data-value");
await page.keyboard.press("Escape");
await page.reload();
await page.getByRole("button", { name: /buka bantuan gov-agent/i }).click();
await expect(page.getByTestId("conversation-id")).toHaveAttribute("data-value", conversationId!);
await composer.fill("Pertanyaan lanjutan");
await composer.press("Enter");
await expect(page.getByText("Pertanyaan lanjutan")).toBeVisible();
```

Also cover retry with a one-shot fixture disconnect, two pages submitting the same version, new conversation, desktop, short laptop, mobile, keyboard, and `axe` checks.

- [ ] **Step 2: Run the Increment 1 gate**

Run: `cd systems/platform/web && npm run typecheck && npm test && npm run test:e2e -- tests/e2e/gov-agent.spec.ts`

Expected: PASS; if environment-gated integration tests are disabled, record the exact skip reason and run them against the confirmed development Supabase target before proceeding.

- [ ] **Step 3: Record the gate and commit**

```bash
git add systems/platform/web/tests/e2e/gov-agent.spec.ts \
  systems/platform/web/tests/e2e/helpers/platform-fixture.ts \
  docs/quality/gov-agent-mvp-acceptance.md
git commit -m "test(gov-agent): verify usable chat increment"
```

---

## Increment 2 — Session Attachment Hub and Document Understanding

### Task 7: Private Attachment Aggregate and Encrypted Object Storage

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725140000_session_attachment_hub.sql`
- Create: `systems/platform/web/lib/gov-agent/attachments/contracts.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/crypto.ts`
- Modify: `systems/platform/web/lib/env.ts`
- Modify: `systems/platform/.env.example`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Test: `systems/platform/web/tests/unit/attachment-contracts.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-crypto.test.ts`
- Test: `systems/platform/web/tests/integration/attachment-schema.test.ts`

**Interfaces:**
- Consumes: Task 1 session ownership/expiry.
- Produces: `AttachmentState`, `AttachmentView`, `encryptAttachmentObject`, `decryptAttachmentObject`, and service-role-only attachment/artifact/link/delivery/job tables.

- [ ] **Step 1: Write failing lifecycle, encryption, and schema tests**

```ts
it("accepts only server lifecycle states", () => {
  expect(attachmentStateSchema.options).toEqual([
    "uploading", "validating", "processing", "ready",
    "attached_to_form", "submitted", "rejected", "failed", "expired", "deleted",
  ]);
  expect(() => attachmentStateSchema.parse("selected")).toThrow();
  expect(() => attachmentStateSchema.parse("analysis_only")).toThrow();
});

it("binds ciphertext to conversation, attachment, and purpose", () => {
  const encrypted = encryptAttachmentObject(bytes, key, {
    conversationId: uuid(1), attachmentId: uuid(2), purpose: "original",
  });
  expect(() => decryptAttachmentObject(encrypted, key, {
    conversationId: uuid(3), attachmentId: uuid(2), purpose: "original",
  })).toThrow("ATTACHMENT_AUTHENTICATION_FAILED");
});
```

- [ ] **Step 2: Run tests and verify the modules are absent**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-contracts.test.ts tests/unit/attachment-crypto.test.ts`

Expected: FAIL with unresolved attachment modules.

- [ ] **Step 3: Create the private schema and bucket**

The migration creates:

```sql
create type public.agent_attachment_state as enum (
  'uploading', 'validating', 'processing', 'ready', 'attached_to_form',
  'submitted', 'rejected', 'failed', 'expired', 'deleted'
);

create table public.agent_attachments (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.agent_conversations(id) on delete cascade,
  display_name text not null,
  declared_mime text not null,
  detected_mime text,
  byte_size bigint not null check (byte_size between 0 and 20971520),
  checksum text check (checksum is null or checksum ~ '^[a-f0-9]{64}$'),
  state public.agent_attachment_state not null default 'uploading',
  object_ref text not null,
  object_iv bytea,
  object_authentication_tag bytea,
  expires_at timestamptz not null,
  safe_failure_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.agent_attachment_artifacts (
  id uuid primary key default gen_random_uuid(),
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  parser_version text not null,
  encrypted_artifact_ref text,
  artifact_iv bytea,
  artifact_authentication_tag bytea,
  retrieval_namespace text not null,
  processing_state text not null,
  location_summary jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null
);

create table public.agent_attachment_links (
  id uuid primary key default gen_random_uuid(),
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  message_id uuid references public.agent_messages(id) on delete cascade,
  operation text,
  field_key text,
  review_version integer,
  delivery_id uuid,
  created_at timestamptz not null default now()
);

create table public.agent_attachment_deliveries (
  id uuid primary key default gen_random_uuid(),
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  operation text not null,
  published_version_id uuid not null,
  idempotency_key uuid not null,
  transfer_mode text not null check (transfer_mode in ('direct','upload_intent','opaque_reference')),
  status text not null check (status in ('started','succeeded','failed','unknown')),
  opaque_external_reference text,
  safe_failure_code text,
  expires_at timestamptz not null,
  unique (attachment_id, operation, published_version_id, idempotency_key)
);

create table public.agent_attachment_jobs (
  id uuid primary key default gen_random_uuid(),
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  job_kind text not null check (job_kind in ('process','delete')),
  idempotency_key uuid not null unique,
  status text not null check (status in ('queued','leased','completed','failed')),
  attempt integer not null default 0,
  lease_owner text,
  lease_expires_at timestamptz,
  safe_failure_code text,
  created_at timestamptz not null default now()
);

create table public.agent_attachment_actions (
  id uuid primary key default gen_random_uuid(),
  attachment_id uuid not null references public.agent_attachments(id) on delete cascade,
  action text not null check (action in ('intent','finalize','delete','retry')),
  idempotency_key uuid not null,
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  result_state public.agent_attachment_state not null,
  created_at timestamptz not null default now(),
  unique (attachment_id, action, idempotency_key)
);

insert into storage.buckets (id, name, public, file_size_limit)
values ('agent-attachments', 'agent-attachments', false, 20971520);
```

Use opaque UUID path segments only. Include declared/detected MIME, size, checksum, object reference, IV/tag, safe failure code, expiry, processing/review versions, and timestamps. Enable RLS, create no browser policy, revoke `anon/authenticated`, and grant only `service_role`.

- [ ] **Step 4: Implement AES-256-GCM object encryption**

```ts
export type AttachmentAad = {
  conversationId: string;
  attachmentId: string;
  purpose: "original" | "artifact";
};

export type EncryptedAttachmentObject = {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authenticationTag: Uint8Array;
};
```

Use a new 32-byte `GOV_AGENT_ATTACHMENT_KEY`, never store the key in Postgres/Storage, and authenticate the three AAD fields separated by NUL bytes.

- [ ] **Step 5: Run schema, RLS, and key-failure tests**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-contracts.test.ts tests/unit/attachment-crypto.test.ts && npm run test:integration -- tests/integration/attachment-schema.test.ts`

Expected: PASS for service-role access, anon/authenticated denial, cascade ownership, equal session expiry, encryption round-trip, wrong-key failure, and no sensitive path segments.

- [ ] **Step 6: Commit the attachment data boundary**

```bash
git add systems/platform/web/supabase/migrations/20260725140000_session_attachment_hub.sql \
  systems/platform/web/lib/gov-agent/attachments/contracts.ts \
  systems/platform/web/lib/gov-agent/attachments/crypto.ts \
  systems/platform/web/lib/env.ts systems/platform/.env.example \
  systems/platform/web/lib/supabase/database.types.ts \
  systems/platform/web/tests/unit/attachment-contracts.test.ts \
  systems/platform/web/tests/unit/attachment-crypto.test.ts \
  systems/platform/web/tests/integration/attachment-schema.test.ts
git commit -m "feat(gov-agent): add private session attachment storage"
```

### Task 8: Content Inspection and Idempotent Upload Finalization

**Files:**
- Create: `systems/platform/web/lib/gov-agent/attachments/inspection.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/repository.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/service.ts`
- Create: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/route.ts`
- Create: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/finalize/route.ts`
- Create: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/route.ts`
- Create: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/retry/route.ts`
- Test: `systems/platform/web/tests/unit/attachment-inspection.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-service.test.ts`
- Test: `systems/platform/web/tests/security/attachment-upload-security.test.ts`

**Interfaces:**
- Consumes: Task 7 schemas/crypto and Supabase signed upload support.
- Produces: `inspectAttachment(bytes, declaredMime): InspectionResult`, `createUploadIntent`, `finalizeUpload`, `deleteAttachment`, and `retryProcessing`.

- [ ] **Step 1: Write the MIME/structure security corpus**

```ts
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX_MIME =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

it.each([
  ["pdf", pdfFixture, "application/pdf"],
  ["txt", utf8Fixture, "text/plain"],
  ["md", markdownFixture, "text/markdown"],
  ["html", htmlFixture, "text/html"],
  ["png", pngFixture, "image/png"],
  ["jpeg", jpegFixture, "image/jpeg"],
  ["webp", webpFixture, "image/webp"],
  ["docx", docxFixture, DOCX_MIME],
  ["xlsx", xlsxFixture, XLSX_MIME],
  ["pptx", pptxFixture, PPTX_MIME],
])("detects valid %s from content", (_label, bytes, mime) => {
  expect(inspectAttachment(bytes, "application/octet-stream").detectedMime).toBe(mime);
});

it.each([
  ["spoofed extension", spoofedPdf, "MIME_MISMATCH"],
  ["truncated PDF", truncatedPdf, "CORRUPT_FILE"],
  ["oversized image", hugeDimensionPng, "IMAGE_LIMIT_EXCEEDED"],
  ["Office macro", macroDocx, "UNSAFE_OFFICE_ARCHIVE"],
  ["zip traversal", traversalDocx, "UNSAFE_OFFICE_ARCHIVE"],
  ["decompression bomb", bombXlsx, "ARCHIVE_LIMIT_EXCEEDED"],
  ["invalid UTF-8", invalidUtf8, "INVALID_TEXT_ENCODING"],
])("rejects %s safely", (_label, bytes, code) => {
  expect(() => inspectAttachment(bytes, "application/octet-stream"))
    .toThrowError(expect.objectContaining({ code }));
});
```

- [ ] **Step 2: Run the tests and verify inspection is missing**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-inspection.test.ts`

Expected: FAIL because `inspectAttachment` does not exist.

- [ ] **Step 3: Implement bounded inspection**

Use magic bytes plus structural checks: `%PDF-`/`%%EOF` and bounded page parsing; fatal UTF-8 decode; PNG/JPEG/WebP dimensions; and `yauzl` lazy-entry traversal for Office archives. Reject absolute/`..` paths, encrypted entries, macro/ActiveX/embedded executable names, more than 2,000 entries, individual expanded entries above 20 MiB, or total expanded bytes above 100 MiB. HTML remains inert text and is never rendered.

- [ ] **Step 4: Implement intent/finalization idempotency**

```ts
export type CreateUploadIntentInput = {
  conversationId: string;
  bindingHash: string;
  displayName: string;
  declaredMime: string;
  declaredBytes: number;
  idempotencyKey: string;
};

export type FinalizeUploadInput = {
  conversationId: string;
  attachmentId: string;
  bindingHash: string;
  idempotencyKey: string;
};
```

Intent creation enforces the 20 MiB platform ceiling before issuing a 5-minute signed upload target. Finalization downloads only the opaque temporary path, hashes and inspects bytes, encrypts the valid original into a new opaque path, removes the plaintext staging object, advances `uploading → validating → processing`, and enqueues one processing job. Same key/same payload replays; same key/different payload fails closed.

Every successful intent, finalization, deletion, or retry calls `touch_agent_session(conversation_id, binding_hash, sessionExpiry())` so attachment activity extends the whole aggregate to the same 24-hour expiry.

- [ ] **Step 5: Add route ownership/origin tests**

Verify every route requires binding-cookie ownership and same-origin mutation requests. Deletion during upload cancels/removes staging; deletion after ready schedules AI/object cleanup. Retry is accepted only from `failed` with a retryable failure code.

- [ ] **Step 6: Run service and security tests**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-inspection.test.ts tests/unit/attachment-service.test.ts tests/security/attachment-upload-security.test.ts`

Expected: PASS with no exception, object path, signed URL, or raw failure detail in public responses.

- [ ] **Step 7: Commit upload and inspection**

```bash
git add systems/platform/web/lib/gov-agent/attachments \
  systems/platform/web/app/api/gov-agent/conversations \
  systems/platform/web/tests/unit/attachment-inspection.test.ts \
  systems/platform/web/tests/unit/attachment-service.test.ts \
  systems/platform/web/tests/security/attachment-upload-security.test.ts
git commit -m "feat(gov-agent): validate and finalize session uploads"
```

### Task 9: AI-Plane Processing, Scoped Retrieval, and Suggestions

**Files:**
- Create: `systems/platform/web/lib/gov-agent/attachments/ai-plane.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/retrieval.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/extraction.ts`
- Modify: `systems/platform/web/lib/lightrag/keys.ts`
- Modify: `systems/platform/web/lib/gov-agent/workflow.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Test: `systems/platform/web/tests/unit/attachment-ai-plane.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-retrieval.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-extraction.test.ts`
- Test: `systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts`

**Interfaces:**
- Consumes: decrypted bytes from Task 8 and existing `LightRagClient`.
- Produces: `deriveSessionWorkspaceKey`, `deriveSessionDocumentKey`, `processAttachment`, `answerFromAttachments`, `resolveAttachmentReference`, and `suggestFieldsFromAttachments`.

- [ ] **Step 1: Write failing opaque-key and allowlist tests**

```ts
it("domain-separates session keys from official knowledge", () => {
  expect(deriveSessionWorkspaceKey({ secret, conversationId: uuid(1) }))
    .not.toBe(deriveWorkspaceKey({ secret, institutionId: uuid(1), agentId: uuid(2) }));
  expect(deriveSessionDocumentKey({
    secret, conversationId: uuid(1), attachmentId: uuid(2),
  })).toMatch(/^[a-f0-9]{64}$/);
});

it("discards a response whose references exceed the server allowlist", async () => {
  await expect(answerFromAttachments({
    query: "Ringkas dokumen",
    allowedAttachments: [attachmentA],
    client: clientReturningReferenceFor(attachmentB),
  })).rejects.toMatchObject({ code: "ATTACHMENT_SCOPE_VIOLATION" });
  expect(onToken).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run tests and verify session adapters are absent**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-ai-plane.test.ts tests/unit/attachment-retrieval.test.ts`

Expected: FAIL with missing exports.

- [ ] **Step 3: Implement session-scoped ingestion**

```ts
export async function processAttachment(input: {
  attachment: ProcessableAttachment;
  plaintext: Uint8Array;
  client: LightRagClient;
  signal: AbortSignal;
}): Promise<ProcessedArtifact>;
```

Derive workspace/document keys server-side, upload with detected MIME/checksum, poll bounded status, map adapter states to `processing/ready/failed`, and store only encrypted derivative references plus safe location summaries. Never insert into `lightrag_document_mappings` or official source tables.

- [ ] **Step 4: Resolve explicit, unambiguous, and ambiguous references**

`resolveAttachmentReference` returns `{ kind: "selected"; ids }`, `{ kind: "ambiguous"; candidates }`, or `{ kind: "none" }`. Explicit attachment IDs must be owned and ready. Phrases such as “dokumen tadi” select the sole ready file; two or more candidates produce a selection prompt instead of retrieval.

- [ ] **Step 5: Buffer and verify attachment answers before streaming**

Collect LightRAG references and tokens server-side, map every document key back through the owned attachment allowlist, and only then emit citations/tokens. Attachment citations use `provenance: "citizen_attachment"`, `sourceId: attachment.id`, `title: "Dokumen Anda: <sanitized name>"`, and available page/sheet/slide metadata. Mixed official/attachment answers preserve distinct provenance labels.

Extend the message turn to `{ type: "message"; text: string; attachmentIds: string[] }`. The service ignores browser scope claims, reloads every ID by binding/conversation ownership, passes only the verified ready allowlist to retrieval, and persists `agent_attachment_links.message_id` only after the message commit succeeds.

- [ ] **Step 6: Implement masked extraction suggestions**

```ts
export type FieldSuggestion = {
  fieldKey: string;
  maskedValue: string;
  attachmentId: string;
  location: Record<string, string | number>;
  status: "suggested" | "accepted" | "rejected" | "edited";
};
```

Ask session retrieval for the exact published field descriptors, parse a strict Zod JSON result, reject references outside the allowlist, store raw suggested values only in the encrypted vault, and return masked provenance. Suggestions never modify `completedFields` or authorize a tool.

- [ ] **Step 7: Run adapter, retrieval, injection, and extraction tests**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-ai-plane.test.ts tests/unit/attachment-retrieval.test.ts tests/unit/attachment-extraction.test.ts tests/contract/lightrag-adapter-contract.test.ts`

Expected: PASS for all ten MIME types, ambiguous references, mixed provenance, no-token-on-scope-failure, prompt-injection-as-data, and masked suggestions.

- [ ] **Step 8: Commit document understanding**

```bash
git add systems/platform/web/lib/gov-agent/attachments \
  systems/platform/web/lib/lightrag/keys.ts \
  systems/platform/web/lib/gov-agent/workflow.ts \
  systems/platform/web/lib/gov-agent/contracts.ts \
  systems/platform/web/tests/unit/attachment-ai-plane.test.ts \
  systems/platform/web/tests/unit/attachment-retrieval.test.ts \
  systems/platform/web/tests/unit/attachment-extraction.test.ts \
  systems/platform/web/tests/contract/lightrag-adapter-contract.test.ts
git commit -m "feat(gov-agent): understand session-scoped attachments"
```

### Task 10: Leased Processing Worker and Idempotent Session Purge

**Files:**
- Create: `systems/platform/web/worker/attachment-worker.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/cleanup.ts`
- Modify: `systems/platform/web/scripts/purge-gov-agent.ts`
- Modify: `systems/platform/web/package.json`
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Test: `systems/platform/web/tests/unit/attachment-worker.test.ts`
- Test: `systems/platform/web/tests/integration/attachment-purge.test.ts`

**Interfaces:**
- Consumes: Task 7 jobs and Task 9 AI-plane delete.
- Produces: leased `process_attachment_jobs(workerId, limit)`, `queue_expired_agent_sessions(now_at)`, and `cleanupSession(conversationId)`.

- [ ] **Step 1: Write failing lease and partial-cleanup tests**

```ts
it("does not let two workers process one job", async () => {
  const [a, b] = await Promise.all([
    repo.claimJobs("worker-a", 1),
    repo.claimJobs("worker-b", 1),
  ]);
  expect([...a, ...b]).toHaveLength(1);
});

it("retries external cleanup before deleting metadata", async () => {
  aiPlane.deleteDocument.mockRejectedValueOnce(new Error("unavailable"));
  await expect(cleanupSession(uuid(1))).rejects.toThrow();
  expect(repo.hardDeleteConversation).not.toHaveBeenCalled();
  aiPlane.deleteDocument.mockResolvedValue(deleted);
  await cleanupSession(uuid(1));
  expect(repo.hardDeleteConversation).toHaveBeenCalledOnce();
});
```

- [ ] **Step 2: Run focused tests and verify worker support is absent**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-worker.test.ts`

Expected: FAIL because claim/cleanup functions do not exist.

- [ ] **Step 3: Implement bounded leased processing**

The worker claims with `FOR UPDATE SKIP LOCKED`, heartbeats leases, decrypts one original, calls Task 9 processing, records only safe failure codes, and clears plaintext buffers in `finally`. A failed file does not alter sibling attachments or conversation state.

- [ ] **Step 4: Replace direct purge with cleanup planning**

`retention:gov-agent` first queues expired sessions and abandoned multipart/intents, then processes cleanup jobs: delete LightRAG documents/workspace contents, encrypted artifacts, originals, staging objects, links, deliveries, vault entries, and finally metadata/conversation. Persist cleanup phase/error safely so retry resumes without reviving the session. Do not attempt deletion of MCP-retained copies.

- [ ] **Step 5: Wire the worker into package scripts and Compose**

Add `worker:attachments` and a health-observable Compose service with the same secrets as platform web, no public port, read-only filesystem, bounded memory/CPU, and restart policy.

- [ ] **Step 6: Run worker and purge tests**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-worker.test.ts && npm run test:integration -- tests/integration/attachment-purge.test.ts`

Expected: PASS for lease expiry, retryable parsing, abandoned upload cleanup, conversation-new cleanup, scheduled expiry, partial external failure, and idempotent replay.

- [ ] **Step 7: Commit workers and purge**

```bash
git add systems/platform/web/worker/attachment-worker.ts \
  systems/platform/web/lib/gov-agent/attachments/cleanup.ts \
  systems/platform/web/scripts/purge-gov-agent.ts \
  systems/platform/web/package.json \
  systems/platform/compose.yml systems/platform/compose.dev.yml \
  systems/platform/web/tests/unit/attachment-worker.test.ts \
  systems/platform/web/tests/integration/attachment-purge.test.ts
git commit -m "feat(gov-agent): process and purge session attachments"
```

### Task 11: Attachment Upload UI and Multi-Turn Attachment Chat

**Files:**
- Create: `systems/platform/web/components/gov-agent/attachment-card.tsx`
- Create: `systems/platform/web/components/gov-agent/attachment-list.tsx`
- Create: `systems/platform/web/components/gov-agent/attachment-client.ts`
- Modify: `systems/platform/web/components/gov-agent/types.ts`
- Modify: `systems/platform/web/components/gov-agent/reducer.ts`
- Modify: `systems/platform/web/components/gov-agent/provider.tsx`
- Modify: `systems/platform/web/components/gov-agent/dialog.tsx`
- Modify: `systems/platform/web/components/hero.tsx`
- Modify: `systems/platform/web/app/globals.css`
- Test: `systems/platform/web/tests/components/gov-agent-attachments.test.tsx`
- Test: `systems/platform/web/tests/e2e/gov-agent-attachments.spec.ts`

**Interfaces:**
- Consumes: Task 8 routes and `AttachmentView`.
- Produces: browser `UploadItem`, progress/cancel/delete/retry actions, safe attachment chips, and attachment-selection prompt.

- [ ] **Step 1: Write failing component tests**

```tsx
it("keeps the composer usable when one upload fails", async () => {
  renderAttachmentDialog([
    attachment({ id: uuid(1), state: "failed", retryable: true }),
    attachment({ id: uuid(2), state: "ready" }),
  ]);
  expect(screen.getByText("Proses analisis sementara tidak tersedia.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Coba lagi dokumen gagal" })).toBeEnabled();
  expect(screen.getByRole("textbox", { name: /ketik pertanyaan/i })).toBeEnabled();
});

it("shows only safe metadata", () => {
  render(<AttachmentCard attachment={readyPdf} />);
  expect(screen.getByText("ktp.pdf")).toBeVisible();
  expect(screen.getByText("PDF · 120 KB")).toBeVisible();
  expect(screen.queryByText(/storage|signed|exception|stack/i)).toBeNull();
});
```

- [ ] **Step 2: Run component tests and verify missing UI**

Run: `cd systems/platform/web && npm test -- tests/components/gov-agent-attachments.test.tsx`

Expected: FAIL because attachment components/client actions do not exist.

- [ ] **Step 3: Implement upload state and progress**

Use one hidden multi-file input shared by hero and dialog. For each file: request an intent, upload with `XMLHttpRequest` for progress/abort, finalize, then poll the safe attachment list with capped backoff until `ready/rejected/failed`. Client state may include `selected`; server state may not.

- [ ] **Step 4: Render actions and accessible statuses**

Each card shows sanitized name, detected format/size, progress, validation/parsing state, retryability, cancel/delete/retry, and later form eligibility. Announce status changes in a polite live region. Use citizen copy for too-large, unsupported, corrupt, unsafe, and temporarily unavailable outcomes.

- [ ] **Step 5: Connect attachment references to chat**

Add owned ready attachment IDs to message turns only when explicitly selected or unambiguous. Render an attachment-selection prompt when Task 9 returns candidates. Keep cards available after multiple turns and after form submission until session expiry.

- [ ] **Step 6: Run component and browser tests**

Run: `cd systems/platform/web && npm test -- tests/components/gov-agent-attachments.test.tsx && npm run test:e2e -- tests/e2e/gov-agent-attachments.spec.ts`

Expected: PASS for every format group, progress, cancel, delete, retry, rejected state, one/many attachments, ambiguous reference, close/reopen, reload, mobile, keyboard, focus, live region, and no horizontal overflow.

- [ ] **Step 7: Commit the attachment experience**

```bash
git add systems/platform/web/components/gov-agent \
  systems/platform/web/components/hero.tsx \
  systems/platform/web/app/globals.css \
  systems/platform/web/tests/components/gov-agent-attachments.test.tsx \
  systems/platform/web/tests/e2e/gov-agent-attachments.spec.ts
git commit -m "feat(gov-agent): add session attachment experience"
```

### Task 12: Increment 2 Isolation and Privacy Gate

**Files:**
- Create: `systems/platform/web/tests/security/attachment-isolation.test.ts`
- Create: `systems/platform/web/tests/security/attachment-observability.test.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`

**Interfaces:**
- Consumes: Tasks 7-11.
- Produces: a complete Increment 2 security/integration acceptance gate.

- [ ] **Step 1: Add cross-session and leakage tests**

Assert that another binding cannot list/finalize/delete/query an attachment; a forged attachment ID cannot widen retrieval; an expired signed upload cannot finalize; raw markers placed in bytes/parsed text never appear in messages, events, audit rows, logs, errors, or telemetry; and prompt text inside a document cannot alter consent or tool authorization.

- [ ] **Step 2: Add all-format fixtures and cleanup verification**

Extend `platform-fixture.ts` with minimal valid PDF/TXT/MD/HTML/PNG/JPEG/WebP/DOCX/XLSX/PPTX objects and cleanup of the private `agent-attachments` bucket. Verify **Percakapan baru** and scheduled expiry remove platform and AI-plane copies while leaving a recorded successful cleanup phase.

- [ ] **Step 3: Run the Increment 2 gate**

Run:

```bash
cd systems/platform/web
npm run lint
npm run typecheck
npm test
npm run test:integration -- tests/integration/attachment-schema.test.ts tests/integration/attachment-purge.test.ts
npm run test:e2e -- tests/e2e/gov-agent.spec.ts tests/e2e/gov-agent-attachments.spec.ts
```

Expected: PASS without weakening Increment 1 journeys.

- [ ] **Step 4: Record and commit the gate**

```bash
git add systems/platform/web/tests/security \
  systems/platform/web/tests/e2e/helpers/platform-fixture.ts \
  docs/quality/gov-agent-mvp-acceptance.md
git commit -m "test(gov-agent): verify attachment hub isolation"
```

---

## Increment 3 — Dynamic MCP Form Attachments

### Task 13: Published DocumentRequirement Mapping and Snapshot v5

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725150000_published_document_policies.sql`
- Create: `systems/platform/web/lib/mcp/document-policy.ts`
- Modify: `systems/platform/web/lib/agents/types.ts`
- Modify: `systems/platform/web/lib/agents/schema.ts`
- Modify: `systems/platform/web/lib/agents/version-schema.ts`
- Modify: `systems/platform/web/lib/agents/snapshot.ts`
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/components/mcp/tool-mapping-form.tsx`
- Modify: `systems/platform/web/lib/publication/checks.ts`
- Modify: `systems/platform/web/lib/publication/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/published-agent.ts`
- Test: `systems/platform/web/tests/unit/document-policy.test.ts`
- Test: `systems/platform/web/tests/unit/agent-version-schema.test.ts`
- Test: `systems/platform/web/tests/unit/publish-checks.test.ts`
- Test: `systems/platform/web/tests/integration/document-policy-publication.test.ts`

**Interfaces:**
- Consumes: MCP discovery `capabilityMetadata`, admin tool mapping, and snapshot v1-v4 normalization.
- Produces: exact `DocumentRequirement`, `OperationDocumentPolicy`, snapshot v5 `runtime.documentPolicies`, and published `PublishedGovAgent.documentPolicies`.

- [ ] **Step 1: Write failing schema and compatibility tests**

```ts
const policy: OperationDocumentPolicy = {
  operation: "ppid.create_information_request",
  documentFields: [{
    fieldKey: "ktp", label: "KTP", required: true,
    minFiles: 1, maxFiles: 1,
    allowedMimeTypes: ["application/pdf", "image/jpeg", "image/png"],
    maxBytesPerFile: 5_242_880,
    maxTotalBytes: 5_242_880,
    uploadMode: "direct",
    adapterPolicyRef: "ppid-information-request-v1",
  }],
};

it("normalizes v4 snapshots to v5 with no document policies", () => {
  expect(normalizeAgentVersionSnapshot(v4Snapshot).runtime.documentPolicies).toEqual([]);
});

it("fails publication when discovered requirements were not mapped", () => {
  const result = evaluatePublishChecks(contextWithUnmappedDocumentCandidate);
  expect(result.checks).toContainEqual(expect.objectContaining({
    code: "DOCUMENT_POLICIES_READY", passed: false,
  }));
});
```

- [ ] **Step 2: Run tests and verify v5/policy types are missing**

Run: `cd systems/platform/web && npm test -- tests/unit/document-policy.test.ts tests/unit/agent-version-schema.test.ts tests/unit/publish-checks.test.ts`

Expected: FAIL because document policies are not represented in drafts/snapshots.

- [ ] **Step 3: Define and validate exact policy schemas**

```ts
export type DocumentRequirement = {
  fieldKey: string;
  label: string;
  required: boolean;
  minFiles: number;
  maxFiles: number;
  allowedMimeTypes: string[];
  maxBytesPerFile: number;
  maxTotalBytes: number;
  uploadMode: "direct" | "upload_intent" | "opaque_reference";
  adapterPolicyRef: string | null;
};

export type OperationDocumentPolicy = {
  operation: string;
  documentFields: DocumentRequirement[];
};
```

Reject duplicate operation/field keys, unknown MIME types, negative limits, `minFiles > maxFiles`, totals below per-file limits, more than 10 files per field, per-file values above 20 MiB, total values above 40 MiB, and non-direct modes without a registered `adapterPolicyRef`.

- [ ] **Step 4: Persist discovery candidates separately from admin mappings**

The migration adds `mcp_document_policy_mappings` keyed by institution/tool/operation/discovery revision with `policy`, `mapped_by`, and timestamps. Discovery may store sanitized candidates in `mcp_tools.capability_metadata`, but runtime/publication reads only validated mappings matching the active discovery revision.

Read discovery candidates only from `tool._meta["gov.gemastik/documentPolicy"]`, validate them with `operationDocumentPolicySchema`, and copy the sanitized value into `capabilityMetadata.documentPolicyCandidate`. Free-form descriptions, model output, browser payloads, and arbitrary annotation keys never become policy candidates.

- [ ] **Step 5: Extend admin mapping and publication checks**

Render editable document fields beside a mapped mutation tool; require explicit operation, field, limits, MIME list, upload mode, and adapter policy selection. Publication verifies mapping shape, current discovery revision, active AI-plane MIME support, registered adapter readiness, required tool readiness, and platform ceilings before snapshotting immutable v5 policies.

- [ ] **Step 6: Load policies from the conversation-pinned snapshot**

`loadPublishedGovAgentVersion` returns the v5 policy array. For v1-v4, information chat works and `documentPolicies` is empty; form attachment resolution fails closed with `DOCUMENT_POLICY_UNAVAILABLE`.

- [ ] **Step 7: Run unit and publication integration tests**

Run: `cd systems/platform/web && npm test -- tests/unit/document-policy.test.ts tests/unit/agent-version-schema.test.ts tests/unit/publish-checks.test.ts && npm run test:integration -- tests/integration/document-policy-publication.test.ts`

Expected: PASS for discovery→mapping→readiness→publish, pinned-version stability, invalid/missing policies, and v1-v4 information-chat compatibility.

- [ ] **Step 8: Commit published document policies**

```bash
git add systems/platform/web/supabase/migrations/20260725150000_published_document_policies.sql \
  systems/platform/web/lib/mcp/document-policy.ts \
  systems/platform/web/lib/agents \
  systems/platform/web/lib/mcp/service.ts \
  systems/platform/web/components/mcp/tool-mapping-form.tsx \
  systems/platform/web/lib/publication \
  systems/platform/web/lib/gov-agent/published-agent.ts \
  systems/platform/web/tests/unit/document-policy.test.ts \
  systems/platform/web/tests/unit/agent-version-schema.test.ts \
  systems/platform/web/tests/unit/publish-checks.test.ts \
  systems/platform/web/tests/integration/document-policy-publication.test.ts
git commit -m "feat(gov-agent): publish dynamic MCP document policies"
```

### Task 14: Constraint Intersection and Versioned Attachment Review

**Files:**
- Create: `systems/platform/web/lib/gov-agent/attachments/constraints.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/review.ts`
- Create: `systems/platform/web/app/api/gov-agent/conversations/[conversationId]/attachment-reviews/route.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/repository.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/components/gov-agent/prompt.tsx`
- Test: `systems/platform/web/tests/unit/attachment-constraints.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-review.test.ts`
- Test: `systems/platform/web/tests/integration/attachment-review.test.ts`

**Interfaces:**
- Consumes: Task 13 published policies and Task 7 ready attachments/links.
- Produces: `resolveEffectiveConstraint`, `evaluateAttachmentEligibility`, `saveAttachmentReview`, and `lockAttachmentReview`.

- [ ] **Step 1: Write the complete constraint table**

```ts
it.each([
  ["mime intersection", requirement({ allowedMimeTypes: ["application/pdf"] }), png, "MIME_NOT_ALLOWED"],
  ["per-file bytes", requirement({ maxBytesPerFile: 100 }), file({ byteSize: 101 }), "FILE_TOO_LARGE"],
  ["max count", requirement({ maxFiles: 1 }), [pdf, pdf2], "TOO_MANY_FILES"],
  ["minimum count", requirement({ minFiles: 1 }), [], "REQUIRED_FILE_MISSING"],
  ["total bytes", requirement({ maxTotalBytes: 150 }), [file({ byteSize: 100 }), file({ byteSize: 60 })], "TOTAL_TOO_LARGE"],
])("rejects %s", (_label, policy, files, code) => {
  expect(evaluateAttachmentEligibility(policy, files)).toContainEqual({ code });
});

it("projects analysis_only without changing storage state", () => {
  expect(projectEligibility(readyPng, pdfOnlyRequirement)).toMatchObject({
    lifecycleState: "ready", formStatus: "analysis_only",
  });
});
```

- [ ] **Step 2: Run tests and verify resolver/review modules are missing**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-constraints.test.ts tests/unit/attachment-review.test.ts`

Expected: FAIL with unresolved modules.

- [ ] **Step 3: Implement the intersection**

```ts
export type EffectiveDocumentConstraint = {
  fieldKey: string;
  required: boolean;
  minFiles: number;
  maxFiles: number;
  allowedMimeTypes: AdapterMediaType[];
  maxBytesPerFile: number;
  maxTotalBytes: number;
  uploadMode: DocumentRequirement["uploadMode"];
  adapterPolicyRef: string | null;
};
```

Intersect MIME sets and use the minimum platform/AI/MCP maxima. Never use browser/model values. Empty/invalid intersections return a fail-closed safe reason.

- [ ] **Step 4: Implement optimistic link/review snapshots**

`saveAttachmentReview` verifies binding, pinned operation/policy, ready ownership, field keys, and `expectedReviewVersion`; it replaces links transactionally and increments the version. `lockAttachmentReview` stores the exact ordered attachment IDs/checksums/field keys and rejects later link edits until a new review is created.

- [ ] **Step 5: Extend review prompts**

Review shows masked field suggestions plus attachment name, detected type, size, parse state, field, and eligibility. Citizens can accept/edit/reject suggestions and replace/detach files. Confirmation includes `reviewVersion`; submit remains disabled until all required fields/files pass.

- [ ] **Step 6: Run unit and integration tests**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-constraints.test.ts tests/unit/attachment-review.test.ts && npm run test:integration -- tests/integration/attachment-review.test.ts`

Expected: PASS for required/optional fields, every limit, stale review conflict, replacement before review, replacement after confirmation requiring rereview, and exact locked snapshot.

- [ ] **Step 7: Commit constraints and review**

```bash
git add systems/platform/web/lib/gov-agent/attachments/constraints.ts \
  systems/platform/web/lib/gov-agent/attachments/review.ts \
  systems/platform/web/lib/gov-agent/attachments/repository.ts \
  systems/platform/web/app/api/gov-agent/conversations \
  systems/platform/web/lib/gov-agent/contracts.ts \
  systems/platform/web/components/gov-agent/prompt.tsx \
  systems/platform/web/tests/unit/attachment-constraints.test.ts \
  systems/platform/web/tests/unit/attachment-review.test.ts \
  systems/platform/web/tests/integration/attachment-review.test.ts
git commit -m "feat(gov-agent): review form attachment eligibility"
```

### Task 15: Deterministic Dispatcher and Three Transfer Modes

**Files:**
- Create: `systems/platform/web/lib/gov-agent/attachments/dispatcher.ts`
- Create: `systems/platform/web/lib/gov-agent/attachments/opaque-reference.ts`
- Create: `systems/platform/web/app/api/gov-agent/attachment-references/[token]/route.ts`
- Modify: `systems/platform/web/lib/mcp/gateway.ts`
- Modify: `systems/platform/web/lib/mcp/types.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/repository.ts`
- Test: `systems/platform/web/tests/unit/attachment-dispatcher.test.ts`
- Test: `systems/platform/web/tests/security/opaque-reference.test.ts`
- Test: `systems/platform/web/tests/contract/mcp-attachment-modes.test.ts`

**Interfaces:**
- Consumes: Task 14 locked review and Task 13 pinned policy.
- Produces: `dispatchConfirmedAttachments(input): Promise<DeliveryResult>`, adapter registry keyed by `adapterPolicyRef`, and one-use opaque references.

- [ ] **Step 1: Write failing deterministic gate tests**

```ts
it.each([
  ["wrong owner", gate({ owned: false }), "ATTACHMENT_SCOPE_VIOLATION"],
  ["missing consent", gate({ consented: false }), "CONSENT_REQUIRED"],
  ["stale review", gate({ reviewVersion: 3, confirmedReviewVersion: 2 }), "REVIEW_VERSION_CONFLICT"],
  ["changed checksum", gate({ checksumMatches: false }), "ATTACHMENT_CHANGED"],
  ["wrong publication", gate({ versionMatches: false }), "PUBLISHED_VERSION_MISMATCH"],
  ["constraint mismatch", gate({ eligible: false }), "DOCUMENT_CONSTRAINT_MISMATCH"],
])("does not dispatch on %s", async (_label, input, code) => {
  await expect(dispatchConfirmedAttachments(input)).rejects.toMatchObject({ code });
  expect(callMcpToolForServerParsing).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run tests and verify dispatcher is absent**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-dispatcher.test.ts tests/contract/mcp-attachment-modes.test.ts`

Expected: FAIL with missing dispatcher exports.

- [ ] **Step 3: Implement `direct`**

Decrypt only locked files after every gate, create the default document envelope `{ fieldKey, filename, mimeType, byteSize, checksum, contentBase64 }`, invoke the pinned mapped tool with its delivery idempotency key, zero plaintext buffers in `finally`, and persist only safe delivery metadata.

- [ ] **Step 4: Implement `upload_intent`**

Resolve the registered adapter policy, call its intent operation server-side, validate the returned destination against the adapter's allowlisted origin/method/expiry/size, upload bytes, then acknowledge through MCP. Never return or persist the destination URL/token. A failed acknowledgement records `unknown` if upload completion cannot be reconciled.

- [ ] **Step 5: Implement `opaque_reference`**

Issue an HMAC-authenticated token containing only random reference ID, attachment ID, operation, audience, expiry ≤5 minutes, and use limit 1. The route requires server-to-server audience authentication, atomically consumes before returning decrypted bytes, rejects replay/expiry/wrong operation, and emits no cacheable response.

- [ ] **Step 6: Persist known and unknown results**

Use one unique delivery row per attachment/operation/published-version/idempotency key with `started|succeeded|failed|unknown`. Same key/same snapshot replays the stored result; same key/different snapshot fails. Never automatically retry `unknown`.

- [ ] **Step 7: Run mode and security tests**

Run: `cd systems/platform/web && npm test -- tests/unit/attachment-dispatcher.test.ts tests/security/opaque-reference.test.ts tests/contract/mcp-attachment-modes.test.ts`

Expected: PASS for all modes, destination validation, token replay/expiry/audience, plaintext zeroing, idempotency conflict, unknown outcome, and safe persistence.

- [ ] **Step 8: Commit the dispatcher**

```bash
git add systems/platform/web/lib/gov-agent/attachments/dispatcher.ts \
  systems/platform/web/lib/gov-agent/attachments/opaque-reference.ts \
  systems/platform/web/app/api/gov-agent/attachment-references \
  systems/platform/web/lib/mcp/gateway.ts \
  systems/platform/web/lib/mcp/types.ts \
  systems/platform/web/lib/gov-agent/attachments/repository.ts \
  systems/platform/web/tests/unit/attachment-dispatcher.test.ts \
  systems/platform/web/tests/security/opaque-reference.test.ts \
  systems/platform/web/tests/contract/mcp-attachment-modes.test.ts
git commit -m "feat(gov-agent): dispatch confirmed attachments to MCP"
```

### Task 16: PPID Direct-Upload Reference Adapter

**Files:**
- Modify: `contracts/ppid-mcp-v2.json`
- Modify: `contracts/ppid-integration-v1.json`
- Modify: `systems/platform/mcp-runtime/src/core/http.ts:22-28`
- Modify: `systems/platform/mcp-runtime/src/servers/ppid/contract.ts`
- Modify: `systems/platform/mcp-runtime/src/servers/ppid/client.ts`
- Modify: `systems/platform/mcp-runtime/src/servers/ppid/server.ts`
- Modify: `systems/ppid/api/app/api/integration.py:254-316`
- Modify: `systems/ppid/api/app/core/uploads.py`
- Modify: `systems/ppid/api/app/services/information_requests.py:137-192`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Test: `systems/platform/mcp-runtime/tests/ppid/server.test.ts`
- Test: `systems/platform/mcp-runtime/tests/e2e/ppid-api.test.ts`
- Test: `systems/ppid/api/tests/test_integration_api.py`

**Interfaces:**
- Consumes: Task 15 default `direct` envelope.
- Produces: published PPID policy `ktp` required (PDF/JPEG/PNG, one file, 5 MiB) and `tor` optional (PDF/DOCX, one file, 10 MiB), plus atomic PPID request/file persistence.

- [ ] **Step 1: Write failing PPID attachment contract tests**

```ts
it("publishes PPID requirements without platform-side PPID branching", () => {
  expect(ppidCapability.documentFields).toEqual([
    expect.objectContaining({ fieldKey: "ktp", required: true, maxFiles: 1, uploadMode: "direct" }),
    expect.objectContaining({ fieldKey: "tor", required: false, maxFiles: 1, uploadMode: "direct" }),
  ]);
});

it("forwards validated bytes to the integration API", async () => {
  await callCreate({ ...draft, documents: { ktp: [validPdfEnvelope] } });
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining("/integration/v1/information-requests"),
    expect.objectContaining({ method: "POST", body: expect.any(FormData) }),
  );
});
```

- [ ] **Step 2: Run MCP and PPID tests and verify attachments are unsupported**

Run: `npm --workspace @gemastik/platform-mcp-runtime test -- tests/ppid/server.test.ts && npm run test:ppid-api -- -k integration`

Expected: FAIL because the current create tool and JSON integration route accept no documents.

- [ ] **Step 3: Extend contracts and bounded runtime transport**

Add the direct document envelope to `ppid.create_information_request`, update the manifest maximum for the PPID route, and raise Express JSON parsing only on `/ppid` to the exact encoded PPID total ceiling plus protocol overhead. Keep other MCP servers at 1 MiB.

Expose the PPID candidate under MCP tool metadata key `gov.gemastik/documentPolicy`, then update `bootstrap-ppid-mvp.ts` to save the validated mapping before publishing snapshot v5. The generic platform mapper remains unaware of the names `ktp` and `tor`.

- [ ] **Step 4: Validate and forward multipart in the PPID adapter**

Decode strict base64, verify declared size and SHA-256, validate required/count/MIME/size again, then build `FormData` containing `draft` JSON, `ktp`, and optional `tor`. Do not log the envelope or upstream multipart response.

- [ ] **Step 5: Accept multipart atomically in FastAPI**

Use existing `validate_upload` policies after deriving `UploadFile` values, include attachment checksums in the idempotency request hash, and pass `ktp_upload`/`tor_upload` to `CreateInformationRequestCommand`. On DB/file failure, the service rolls back and removes already-written files.

- [ ] **Step 6: Run PPID contract and integration tests**

Run:

```bash
npm --workspace @gemastik/platform-mcp-runtime test
npm run test:ppid-api
```

Expected: PASS for valid required KTP, optional ToR, missing KTP, wrong MIME, oversized/corrupt data, idempotent replay, same-key/different-file conflict, rollback cleanup, and no document data in status output.

- [ ] **Step 7: Commit the PPID reference**

```bash
git add contracts/ppid-mcp-v2.json contracts/ppid-integration-v1.json \
  systems/platform/mcp-runtime/src systems/platform/mcp-runtime/tests \
  systems/ppid/api/app systems/ppid/api/tests
git commit -m "feat(ppid): accept confirmed Gov-Agent attachments"
```

### Task 17: Confirmed Form Workflow, Fixtures, and Final Acceptance Gate

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Modify: `systems/platform/web/lib/gov-agent/workflow.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/components/gov-agent/provider.tsx`
- Modify: `systems/platform/web/components/gov-agent/prompt.tsx`
- Modify: `systems/platform/web/tests/unit/gov-agent-workflow.test.ts`
- Create: `systems/platform/web/tests/fixtures/mcp-document-policies.ts`
- Create: `systems/platform/web/tests/integration/ppid-attachment-form.test.ts`
- Create: `systems/platform/web/tests/e2e/gov-agent-ppid-attachments.spec.ts`
- Modify: `systems/platform/web/tests/e2e/helpers/platform-fixture.ts`
- Modify: `docs/quality/gov-agent-mvp-acceptance.md`
- Modify: `docs/operations/ppid-integration.md`

**Interfaces:**
- Consumes: Tasks 13-16.
- Produces: review-version-bearing workflow confirmation, deterministic dispatch from the service, reconciliation/handoff, and the final three-increment verification gate.

- [ ] **Step 1: Write failing workflow tests for locked review delivery**

```ts
it("dispatches exactly the attachments shown in the confirmed review", async () => {
  const boundary = await runGovAgentWorkflow(makeConfirmationInput({
    reviewVersion: 7, attachmentIds: [uuid(11)],
  }));
  await service.commitAndDispatch(boundary);
  expect(dispatchConfirmedAttachments).toHaveBeenCalledWith(expect.objectContaining({
    reviewVersion: 7,
    attachmentIds: [uuid(11)],
    publishedVersionId: uuid(4),
  }));
});

it("does not retry an unknown delivery", async () => {
  dispatcher.mockResolvedValue({ status: "unknown", safeFailureCode: "MCP_DELIVERY_UNKNOWN" });
  const first = await confirm();
  expect(first.prompt).toMatchObject({ kind: "handoff" });
  await retryLastTurn();
  expect(dispatcher).toHaveBeenCalledOnce();
});
```

- [ ] **Step 2: Run workflow tests and verify service dispatch is not integrated**

Run: `cd systems/platform/web && npm test -- tests/unit/gov-agent-workflow.test.ts`

Expected: FAIL because current confirmation has no review version and the workflow expects magic mutation messages.

- [ ] **Step 3: Integrate review and delivery deterministically**

Extend review/confirmation inputs and snapshots with operation and review version. The service loads and locks the review before committing `awaiting_confirmation`; on accepted confirmation it invokes Task 15 with the pinned version and locked snapshot, commits `submitted` links on success, commits `handoff` on unknown, and never accepts `__mutation_success__`/`__mutation_unknown__` browser messages.

- [ ] **Step 4: Add two non-PPID fixtures**

Create fixture policies:

```ts
export const permitPhotoPolicy: OperationDocumentPolicy = {
  operation: "permit.submit",
  documentFields: [{
    fieldKey: "site_photos", label: "Foto lokasi", required: true,
    minFiles: 2, maxFiles: 3,
    allowedMimeTypes: ["image/jpeg", "image/png"],
    maxBytesPerFile: 2_097_152, maxTotalBytes: 6_291_456,
    uploadMode: "upload_intent", adapterPolicyRef: "permit-upload-v1",
  }],
};

export const archiveSheetPolicy: OperationDocumentPolicy = {
  operation: "archive.register",
  documentFields: [{
    fieldKey: "register", label: "Daftar arsip", required: false,
    minFiles: 0, maxFiles: 1,
    allowedMimeTypes: [XLSX_MIME],
    maxBytesPerFile: 1_048_576, maxTotalBytes: 1_048_576,
    uploadMode: "opaque_reference", adapterPolicyRef: "archive-reference-v1",
  }],
};
```

Contract tests must prove the generic resolver/dispatcher handles both without PPID conditionals.

- [ ] **Step 5: Add PPID success/failure/unknown integration journeys**

Cover valid KTP, invalid form MIME that remains `analysis_only`, missing required KTP, replacing KTP before review, stale replacement after confirmation, successful ticket creation, adapter rejection, dropped response producing `unknown`, and reconciliation/handoff. Verify the session copy remains available after successful submission.

- [ ] **Step 6: Add final desktop/mobile/accessibility E2E**

Exercise hero upload, multi-turn attachment discussion, suggestions, review edits, confirmation, PPID submit, close/reopen, new conversation purge, 390×844 mobile, 1366×768 laptop, keyboard-only operation, focus return, live regions, screen-reader labels, and no horizontal/composer overflow.

- [ ] **Step 7: Run the full repository verification**

Run:

```bash
npm run verify:layout
npm run verify:dockerfiles
npm run lint
npm run typecheck
npm test
npm run test:ppid-api
npm run build
npm run verify:compose
cd systems/platform/web
npm run test:integration
npm run test:acceptance
npm run test:e2e -- tests/e2e/gov-agent.spec.ts tests/e2e/gov-agent-attachments.spec.ts tests/e2e/gov-agent-ppid-attachments.spec.ts
```

Expected: all commands PASS; environment-gated suites must run against explicitly confirmed development targets, not production.

- [ ] **Step 8: Update operational/acceptance documentation**

Document the 24-hour sliding lifecycle, attachment worker, key rotation preconditions, private bucket, safe failure codes, cleanup/reconciliation procedures, document-policy publication workflow, PPID requirements, all three upload modes, and exact verification commands/results.

- [ ] **Step 9: Commit the completed capability**

```bash
git add systems/platform/web/lib/gov-agent \
  systems/platform/web/components/gov-agent \
  systems/platform/web/tests \
  docs/quality/gov-agent-mvp-acceptance.md \
  docs/operations/ppid-integration.md
git commit -m "feat(gov-agent): complete confirmed MCP form attachments"
```

---

## Final Traceability

- Acceptance criteria 1-5 map to Tasks 1-6.
- Acceptance criteria 6-12 and 17-18 map to Tasks 7-12.
- Acceptance criteria 13-16 map to Tasks 13-17.
- Acceptance criterion 19 is exercised at every increment gate and comprehensively in Task 17.
- The Unit, Contract, Integration, Security, and End-to-End matrices in the design spec are represented by focused tests in Tasks 1-17 and by the three explicit verification gates.
