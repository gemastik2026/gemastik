# OpenAI Agents SDK Gov-Agent Design

**Date:** 2026-07-29
**Status:** Approved design, pending implementation plan
**Scope:** Replace the entire hand-written Gov-Agent workflow (and all remaining
LlamaIndex artifacts) with a native `@openai/agents` (JS) runtime: one SDK agent
per conversation, native MCP clients, native HITL interruptions for mutation
gates, compiled skills, and chat-lifecycle-bound data retention.

## Objective

The platform's citizen-facing Gov-Agent runs on the OpenAI Agents SDK for
JavaScript (`@openai/agents` v0.14.x) against the existing local Ollama backend.
The hand-written state machine in `lib/gov-agent/workflow.ts`, the raw-gateway AI
calls in `runtime-ai.ts`, the manual MCP invocation in `runtime-mcp.ts`, and every
remaining LlamaIndex dependency, file, script, and doc are removed.

Conversational behavior (intent routing, field collection, RAG answering, tool
use, clarification) is owned by the SDK agent loop. Legally significant mutation
authorization (consent, review, confirmation, MCP dispatch) remains deterministic
server-side code, adapted to the SDK's native human-in-the-loop interruption
mechanism.

## Decisions (from brainstorming)

| Area | Decision |
|---|---|
| Scope | Full workflow rewrite using native Agents SDK capabilities (agent loop, streaming, RunState, HITL interruptions, native MCP). |
| Model backend | Local Ollama only, via the SDK's OpenAI-compatible provider (`chat_completions` API). No citizen data leaves the infrastructure. Tracing disabled. |
| Mutation gates | **Keep, adapted to the SDK.** Mutation tools are SDK function tools with unconditional `needsApproval`; a deterministic server-side Gatekeeper approves/rejects interruptions. |
| Retention | **Keep, redefined.** All citizen data is bound to the chat lifecycle: deleting/expiring a conversation cascade-deletes every derived artifact, including attachment object storage. |
| Admin visibility | Institution admins cannot read platform-side citizen data (messages, attachments, snapshots). They only see what was submitted to their own MCP system. Conversation-reading RLS policies for admins are revoked. |
| Removed postures | Per-field encrypted vault, pre-model PII redaction, durable-payload guards, display masking, admin-facing RLS reads. Field values travel as plaintext inside the conversation and die with it. |
| Skills | Published skills compile into native SDK constructs: instruction fragments plus zod parameters for the skill's `submit_<operation>` tool. No field-collection state machine. |
| MCP | Native SDK `MCPServerStreamableHttp` clients with static tool filters (read-only allowlist). Mutation operations are platform-owned function tools (never raw MCP tools exposed to the model). |

## Current State

- `lib/gov-agent/workflow.ts` — hand-written deterministic state machine
  (`routing → awaiting_consent → collecting_fields → awaiting_review →
  awaiting_confirmation → executing_tool → completed/handoff/failed`).
- `lib/gov-agent/runtime-ai.ts` — intent classification, message interpretation,
  tool-answer synthesis via raw `aiGateway` (Ollama `/api/generate`).
- `lib/gov-agent/runtime-mcp.ts` — manual read-only MCP invocation.
- `lib/gov-agent/tools.ts` — **dead code**; the only `@llamaindex/core` import in
  application source (used solely by its own test).
- `package.json` — unused deps `@llamaindex/core`, `@llamaindex/workflow`,
  `@llamaindex/workflow-core`.
- `scripts/verify-llamaindex-cutover.mjs` — stale, already failing.
- `docs/operations/llamaindex-gov-agent.md`, `systems/platform/README.md`,
  `scripts/verify-mvp.mjs` — stale LlamaIndex references.
- Data plane (ingestion/retrieval) is already LightRAG; `llamaindex_nodes` has
  been dropped from the database.
- Service/http/stream/repository/session layers own binding cookies, origin
  checks, rate limits, optimistic concurrency (`expectedVersion`), idempotency
  (`idempotencyKey`), persistence, and NDJSON streaming — these stay.
- No app route currently reads `agent_messages` or `agent_attachments` directly.

## Architecture

```
Route handlers (http.ts — binding cookie, origin, rate limit, idempotency)
  │
  ▼
TurnRunner (new, lib/gov-agent/turn-runner.ts)
  ├─ translates TurnInput into agent input or gate transitions
  ├─ owns RunState persistence + optimistic concurrency handoff
  └─ maps SDK stream events → existing NDJSON StreamEvent contract
  │
  ▼
GovConversationAgent factory (new, lib/gov-agent/agent-factory.ts)
  └─ ONE @openai/agents Agent per conversation, built from LiveGovAgent:
      • instructions compiled from persona + skill catalog + fallback message
      • tools:
        - knowledge_search        → LightRAG answerInformation (function tool)
        - attachment tools        → attachments/runtime (function tools)
        - read-only MCP           → native MCPServerStreamableHttp + static filter
        - submit_<operation>      → mutation function tools, needsApproval: true
        - request_handoff         → function tool recording deterministic handoff
  │  (interruption raised when a mutation tool is called)
  ▼
Gatekeeper (new, lib/gov-agent/gatekeeper.ts)
  └─ deterministic checklist: fields → consent → review → confirmation;
     approves/rejects SDK interruptions; re-validates inside tool execute()

Server bootstrap (lib/gov-agent/sdk-bootstrap.ts, server-only, imported once):
  setOpenAIAPI('chat_completions');
  setTracingDisabled(true);
  setDefaultModelProvider(new OpenAIProvider({
    baseURL: normalizeOllamaBaseUrl(OLLAMA_BASE_URL) + '/v1',
    apiKey: 'ollama',
  }));
  default model = GENERATION_MODEL (existing env).
```

The existing Ollama base-URL allowlist (`normalizeOllamaBaseUrl` in
`lib/ai/gateway.ts`) is reused so the SDK provider cannot be pointed at an
arbitrary host. The raw `aiGateway` remains for non-agent consumers
(`lib/skills/generator.ts`, `lib/sandbox/production.ts`, embeddings); only the
gov-agent conversational path moves to the SDK.

## Components

### `sdk-bootstrap.ts` (new)

Server-only module imported by the agent factory and turn runner. Configures the
chat-completions API, disables tracing, and installs the Ollama-backed
`OpenAIProvider` as the default model provider. Pure configuration; unit-tested
via exported factory for the provider options.

### `agent-factory.ts` (new)

Builds one SDK `Agent` from a `LiveGovAgent` published config:

- **Instructions compiler** — renders persona, institution context, the skill
  catalog (name, description, fields with labels/validation/options, document
  requirements), citation rules, and the fallback message into one system
  prompt. Citizens are told (via instructions) to collect required field values
  conversationally before calling a submit tool.
- **Skill → tool compiler** — for each published skill with an available
  mutation operation, emits `submit_<operation>`: a function tool whose zod
  parameters derive from the skill's fields and the operation's input schema
  (types, min/max length, pattern, options, required). Tool names are sanitized
  to the SDK charset (`[a-zA-Z0-9_-]`) with collision-free mapping back to the
  operation. `needsApproval` is unconditionally `true`. The `execute`
  re-validates gate state server-side (defense in depth) and delegates to the
  existing confirm-and-dispatch logic.
- **MCP client builder** — one `MCPServerStreamableHttp` per institution MCP
  endpoint (`cacheToolsList: true`), with `createMCPToolStaticFilter({ allowed:
  <read-only tool names from published config> })`. Mutation operations are
  never exposed as raw MCP tools. A client connects when a citizen turn starts
  and closes when that turn's stream finishes (no cross-request pooling in the
  first release).
- **knowledge_search** — function tool wrapping LightRAG `answerInformation`;
  streams tokens/citations through the run context so the stream mapper can
  forward them.
- **Attachment tools** — function tools wrapping `answerUsingTurnAttachments`
  and `suggestTurnAttachmentFields` for turns that carry attachments.
- **request_handoff** — function tool; `execute` records the handoff state
  deterministically via the run context and returns a confirmation string the
  agent relays to the citizen.

### `gatekeeper.ts` (new)

Deterministic, model-free module. Owns the `GateState`:

```ts
type GateState = {
  schemaVersion: 1;
  checklist: {
    fieldsComplete: boolean;
    consentRecorded: boolean;
    reviewAcknowledged: boolean;
    confirmationAccepted: boolean;
  };
  pendingPrompt: PromptDescriptor | null;   // consent | review | confirmation
  consentId: string | null;
  confirmationId: string | null;
  reviewVersion: number;
  operation: string | null;
  pendingArguments: Record<string, unknown> | null; // validated tool-call args
};
```

Behavior on a mutation interruption (`RunToolApprovalItem`):

1. **Fields** — validate the interruption's tool-call arguments against the
   skill's required fields and document policy. Incomplete →
   `state.reject(interruption, { message: <missing items> })` and resume; the
   agent asks the citizen for the rest.
2. **Consent** — not yet recorded → emit prompt `kind: "consent"` (new
   `consentId`), persist, wait for the next turn. Affirmative extraction uses
   typed `consent` turns or the existing deterministic affirmative/negative
   regexes (code, not a model).
3. **Review** — emit prompt `kind: "review"` with the **raw** argument values
   and `reviewVersion`. "edit field X" → reject the interruption with a
   corrective message; the agent collects the correction and re-calls the tool.
4. **Confirmation** — emit prompt `kind: "confirmation"` (new `confirmationId`,
   summary). Accepted → `state.approve(interruption)` and resume.
5. Rejection at any gate → reject the interruption; the agent communicates the
   cancellation; conversation becomes `completed`.

The mutation tool's `execute` independently re-checks the GateState before
calling MCP, so an approval cannot be forged by prompt manipulation.

### `turn-runner.ts` (new)

Replaces `runGovAgentWorkflow`. Per turn:

1. Load `GateState` + serialized `RunState` (`RunState.fromString`) if present.
2. Translate `TurnInput`:
   - `message` → user text into `run(agent, text, { stream: true })` (resuming
     from saved state when a run was interrupted);
   - `consent` / `review` / `confirmation` typed turns → deterministic gate
     transitions in the Gatekeeper (no model call needed unless the gate was
     answered in free chat, which the agent loop already handles);
   - an affirmative free-chat answer while a gate prompt is pending is detected
     by the deterministic regexes and converted into the corresponding typed
     transition before touching the model.
3. Drive the interruption loop: while `result.interruptions` is non-empty, run
   the Gatekeeper; either resume immediately (fields-missing rejection) or stop
   and persist for the next citizen turn (consent/review/confirmation pending).
4. Map SDK events to the NDJSON `StreamEvent` contract: raw text deltas →
   `token`; tool call/output items → `tool_status`; knowledge citations →
   `citation`; gate prompts → `prompt`; terminal → `done` (+ `state` events on
   public-state transitions).
5. Persist: updated `GateState`, serialized `RunState`
   (`state.toString()`), conversation `version` bump. Run guard:
   `maxTurns: 10` per citizen turn.

**History & sessions.** Cross-turn conversation history uses the SDK's native
session mechanism: a custom `Session` implementation
(`lib/gov-agent/conversation-session.ts`) backed by `agent_messages` (and the
run's generated items). The runner passes it as `run(agent, input, { session,
stream: true })`, so the SDK assembles prior context itself. The serialized
`RunState` only carries *mid-run* interruption state (pending approvals and the
current turn's items). Because the session store is the conversation's own
message rows, deleting or expiring the chat removes the history with it — no
separate lifecycle to manage. Assistant/user message persistence stays in the
service layer exactly as today; the session adapter only reads/writes through
it.

### Adapted existing components

- `service.ts` / `http.ts` / `stream.ts` / `repository.ts` / `session.ts` —
  persistence, routes, streaming stay; the workflow invocation is swapped for
  the TurnRunner and the snapshot schema swap (below).
- `live-agent.ts` — published config loading, unchanged.
- `attachments/*` — unchanged internally; surfaced as agent tools.
- `evaluation.ts` — evaluation mode runs the same TurnRunner against a scripted
  deterministic `Model` (custom `ModelProvider`), `persistConversation: false`.
- `lib/lightrag/information.ts` — unchanged; called by `knowledge_search`.
- `lib/ai/gateway.ts` — unchanged for its remaining consumers (embeddings,
  sandbox, skill generator).

### Removed components

`workflow.ts`, `runtime-ai.ts`, `runtime-mcp.ts`, `tools.ts`, `vault.ts`,
`privacy.ts` (plus their unit tests), the three `@llamaindex/*` dependencies,
`scripts/verify-llamaindex-cutover.mjs`, `docs/operations/llamaindex-gov-agent.md`,
LlamaIndex references in `systems/platform/README.md`, `scripts/verify-mvp.mjs`,
and any `reindex:llamaindex` script entry.

## Data Flow

### Free turn (information / status / chat)

`TurnInput(message)` → TurnRunner → `run(agent, text, { stream: true })` → the
SDK loop calls `knowledge_search`, read-only MCP tools, or attachment tools
without any gate → tokens/citations/tool statuses stream out → `done` →
messages + `RunState` persisted.

### Mutation turn (submission)

1. The agent collects field values conversationally and calls
   `submit_<operation>(args)` → unconditional `needsApproval` → the run pauses;
   the `RunToolApprovalItem` carries the arguments.
2. TurnRunner serializes `RunState` and hands the interruption to the
   Gatekeeper.
3. Gatekeeper sequence (each step persists and may end the turn awaiting the
   citizen): fields → consent → review → confirmation, as detailed above.
4. All gates pass → `state.approve(interruption)` → resume → `execute`
   re-validates → dispatches the MCP mutation (existing confirm-and-dispatch
   logic) → outcome (`submitted` / `handoff`) streams back.
5. A rejection at any gate cancels the submission and completes the
   conversation politely.

`MUTATION_UNKNOWN` semantics are preserved: if the mutation outcome is
ambiguous after dispatch (e.g. timeout), the tool status is `unknown`, the
error event is `MUTATION_UNKNOWN`, and the conversation is flagged for manual
follow-up.

## Database Changes

One new migration `YYYYMMDDHHMMSS_agents_sdk_cutover.sql`:

| Object | Change |
|---|---|
| `agent_workflow_snapshots` | Replace `workflow_snapshot`/`workflow_engine_snapshot` with `gate_state jsonb` (GateState) and `run_state text` (serialized RunState). Keep `conversation_version`. |
| `agent_sensitive_values` | **Drop** (table, indexes, triggers, related functions, grants). |
| `agent_messages` | Unchanged; `content` now stores raw text. |
| `agent_conversations` | Unchanged structure; `public_state` enum values reduced (see contract). |
| `agent_turns` / `agent_events` | Unchanged (metadata only). |
| attachments + artifacts + links/deliveries/jobs | Unchanged; already `on delete cascade` from conversations. |
| `purge_expired_agent_data` | Kept; verified to cover every conversation-derived table. |
| `delete_agent_conversation` | Extended to also remove attachment **object storage** blobs (reusing `attachments/cleanup.ts` logic), so clearing a chat deletes all of its data. |
| RLS / grants | Revoke any policy or grant letting institution admins read `agent_messages`, `agent_attachments*`, or `agent_workflow_snapshots`. |

## Contract Changes (`contracts.ts` + UI)

- `PublicWorkflowState` → `active`, `awaiting_consent`, `awaiting_review`,
  `awaiting_confirmation`, `executing_tool`, `completed`, `handoff`, `failed`
  (`routing`, `collecting_fields`, `answering` removed).
- Turn type `field` removed — values are provided via natural chat.
- Prompt kind `field` removed — no structured field widgets; the agent asks in
  conversation. Consent/review/confirmation/handoff prompts unchanged; review
  shows raw values.
- `WorkflowSnapshot` schema replaced by the `GateState` schema.
- Stream event types and error codes unchanged (including `MUTATION_UNKNOWN`,
  `SNAPSHOT_INVALID`, `OLLAMA_UNAVAILABLE`).
- UI updates: handle the reduced state enum; remove `field` prompt rendering
  and `field` turn submission.

## Configuration

- New deps: `@openai/agents` (v0.14.x) and its `openai` peer. Removed deps: the
  three `@llamaindex/*` packages.
- Removed env: `GOV_AGENT_VAULT_KEY` (dropped from `.env.example`, env
  validation, and any docs).
- Kept env: `OLLAMA_BASE_URL` (reused for the SDK provider), `GENERATION_MODEL`,
  `EMBEDDING_MODEL`, MCP endpoint configuration.

## Error Handling

| Condition | Behavior |
|---|---|
| Ollama down/timeout | `OLLAMA_UNAVAILABLE` error event (retryable); RunState untouched. |
| Read-only MCP failure | tool throws → SDK surfaces it to the agent → agent informs the citizen; `tool_status: failed`. |
| Mutation outcome ambiguous after dispatch | `MUTATION_UNKNOWN` + `tool_status: unknown`; conversation flagged for manual check. |
| `RunState.fromString` failure / corrupt snapshot | `SNAPSHOT_INVALID`; conversation `failed` (fail-safe, no auto-reset). |
| `MaxTurnsExceededError` (`maxTurns: 10`) | safe fallback response; conversation stays `active`. |
| `ModelRefusalError` | agent fallback message. |
| Zod validation failure on tool args | SDK returns the error to the agent; the agent self-corrects; `execute` never runs. |
| Binding/origin/rate-limit/idempotency violations | unchanged (route layer). |

## Testing

- **Unit**: instructions compiler, skill→zod compiler, MCP static-filter
  builder, Gatekeeper (every checklist branch, including reject/edit/cancel),
  stream mapper, turn translation, GateState schema, snapshot migration helpers.
- **Scripted model**: a deterministic `Model` implementation (custom
  `ModelProvider`) that plays back scripted tool-calls and text, used across
  integration and acceptance tests so no Ollama instance is required.
- **Integration**: information flow; status flow; full submission flow through
  all gates; rejection at each gate; resume from a persisted RunState;
  conversation deletion cascade (DB rows + attachment object storage); admin
  read attempts on citizen data denied; evaluation mode with the scripted
  model.
- **Contract**: fake `MCPServerStreamableHttp` fixture (list/call); Ollama
  `/v1/chat/completions` availability probe.
- **Acceptance**: end-to-end citizen journeys; PPID failure matrix; privacy
  audit asserting the vault/redaction/guard mechanisms are gone (source grep +
  database assertions).
- **Migration contract**: new schema shape; `agent_sensitive_values` dropped;
  admin-read RLS revoked.
- **Cutover verification**: new `scripts/verify-agents-sdk-cutover.mjs`
  replacing the LlamaIndex one — asserts no `llamaindex` imports/dependencies,
  no `vault.ts`/`privacy.ts` references, `@openai/agents` present in
  `package.json` + lockfile, required env present, `GOV_AGENT_VAULT_KEY`
  absent; wired into `verify:mvp`.

## Rollout

1. Add `@openai/agents`; land bootstrap + factory + Gatekeeper + TurnRunner
   behind the existing service layer with the scripted-model test suite.
2. Apply the migration; adapt repository/service/http/stream and the UI to the
   reduced contract.
3. Wire `knowledge_search`, attachment tools, and native MCP clients; run
   integration + contract suites.
4. Delete the removed components, dependencies, scripts, and docs; add the new
   cutover verification script and runbook
   (`docs/operations/agents-sdk-gov-agent.md` with setup, migration,
   verification, and rollback commands).
5. Rollback: revert the deployment and the migration (the pre-cutover migration
   remains in history); no data migration is required because conversation data
   is ephemeral and chat-lifecycle-bound.

## References

- [OpenAI Agents SDK JS — Human-in-the-loop](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/)
- [OpenAI Agents SDK JS — Models / custom providers](https://openai.github.io/openai-agents-js/guides/models/)
- [OpenAI Agents SDK JS — MCP](https://openai.github.io/openai-agents-js/guides/mcp/)
- [OpenAI Agents SDK JS — Streaming](https://openai.github.io/openai-agents-js/guides/streaming/)
- [OpenAI Agents SDK JS — Sessions](https://openai.github.io/openai-agents-js/guides/sessions/)
- Prior spec: `docs/superpowers/specs/2026-07-24-lightrag-ai-data-plane-design.md`
