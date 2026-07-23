# LlamaIndex TypeScript Gov-Agent Design

**Date:** 2026-07-23  
**Status:** Approved design, pending implementation plan  
**Scope:** Replace the existing citizen-facing Gov-Agent runtime, knowledge ingestion, retrieval, and chat contract with LlamaIndex TypeScript.

## Objective

Replace the custom `CitizenOrchestrator` and custom Ollama/retrieval runtime with a stateful LlamaIndex TypeScript implementation. The new runtime must:

- use a local Ollama model and local Ollama embeddings;
- use LlamaIndex for workflow orchestration, agent reasoning, tools, ingestion, vector indexing, and retrieval;
- preserve deterministic consent, review, confirmation, scope, and mutation policies;
- stream responses and workflow events to a redesigned chat client;
- persist anonymous conversations and resumable workflow snapshots in Supabase;
- prevent sensitive citizen data from entering model history, retrieval metadata, citations, audit events, or logs; and
- fully remove the superseded workflow and contracts at cutover so they do not remain as dead code.

The existing MCP boundary remains authoritative for PPID operations. LlamaIndex does not gain direct access to the PPID database.

### Scope boundary

The citizen-facing `CitizenOrchestrator` is replaced and deleted. The management sandbox state machine remains because it is an active administrative testing feature, not a fallback citizen workflow. Its model and retrieval ports are migrated to the same LlamaIndex Ollama and vector-index adapters so the custom Ollama gateway and custom knowledge retriever can still be removed without breaking the sandbox.

This design does not otherwise redesign sandbox scenarios, publication controls, MCP administration, or the PPID application.

## Decisions

### Selected approach

Use a stateful LlamaIndex Workflow as the top-level coordinator with one tool-calling agent for reasoning steps.

The workflow owns typed state transitions and human-in-the-loop pauses. The agent may classify intent, select read-only tools, retrieve knowledge, and synthesize grounded answers. Deterministic handlers retain exclusive authority over consent, required fields, review, confirmation, and mutations.

### Rejected alternatives

#### Pure autonomous AgentWorkflow

A single autonomous agent would require less orchestration code, but it would make consent and mutation ordering depend too heavily on model compliance. This is not acceptable for government-service transactions.

#### Multi-agent workflow

Separate concierge, knowledge, status, and submission agents would create clean conceptual boundaries, but would add routing, handoffs, Ollama latency, and test complexity without enough benefit for the three current PPID use cases.

### Compatibility and cutover

The existing `processTurn -> CitizenTurnResult` contract will not be preserved. The browser will use a session-oriented streaming API and structured commands.

Cutover is full:

- no production feature flag selects the old runtime;
- no fallback invokes the old runtime;
- rollback uses the prior Git/deployment version; and
- legacy runtime code, tests, imports, types, dependencies, and environment variables are removed in the same implementation.

The old vector data may remain temporarily as rollback data, but no application execution path may read it. A follow-up migration removes it after the stabilization window.

## Architecture

```text
Gov-Agent UI
    |
    | create/resume conversation
    | send structured turn over streaming HTTP
    v
Next.js Agent API
    |-- validate anonymous session, origin, input, and version
    |-- load published agent configuration
    |-- load workflow snapshot and sensitive-value references
    `-- run or resume LlamaIndex Workflow
            |
            |-- Ollama LLM
            |-- OllamaEmbedding
            |-- VectorStoreIndex
            |     `-- SupabaseVectorStore
            `-- validated tools
                  |-- knowledge_search
                  |-- ppid_lookup_status
                  `-- ppid_submit_request
```

### Component boundaries

#### Agent API

The Next.js server API owns anonymous session cookies, authorization, request validation, idempotency, optimistic concurrency, stream encoding, and safe error translation. It does not contain service-specific reasoning.

#### Stateful workflow

The LlamaIndex Workflow owns typed execution state, event routing, snapshots, pause/resume behavior, and transitions between reasoning and deterministic policy gates.

#### Reasoning agent

A single LlamaIndex tool-calling agent uses Ollama. It receives only the published agent instructions, sanitized conversation context, allowed read-only tools, and retrieved nodes appropriate to the current workflow step.

The submission mutation tool is never exposed to free-form agent selection.

#### Knowledge index

LlamaIndex `IngestionPipeline`, `SentenceSplitter`, `OllamaEmbedding`, `SupabaseVectorStore`, and `VectorStoreIndex` replace the custom chunking, embedding, and retrieval runtime. Existing source, revision, job, activation, and agent/skill scope records remain the knowledge control plane.

The citizen workflow and management sandbox call one shared, scoped LlamaIndex retrieval service. The sandbox keeps its existing orchestration semantics, but no longer imports the legacy `aiGateway` or `retrieveKnowledge` implementation.

#### PPID MCP tools

LlamaIndex tools wrap the existing MCP gateway. Tool input and output are validated with Zod. PPID access remains contract-based and never bypasses MCP.

#### Conversation persistence

Supabase stores non-sensitive conversation records, sanitized messages, workflow snapshots, and safe audit metadata. Sensitive values are stored in a separate encrypted, expiring vault.

## Workflow

### States

The workflow state is a typed union with these externally meaningful states:

```text
routing
answering
awaiting_consent
collecting_fields
awaiting_review
awaiting_confirmation
executing_tool
completed
handoff
failed
```

Internal events may be more granular, but every event must map to one of these states for persistence and UI rendering.

### Information request

1. The reasoning agent classifies the turn as an informational request.
2. `knowledge_search` queries the published LlamaIndex vector index.
3. The retriever applies mandatory institution, agent version, skill, source, and publication filters.
4. Retrieved nodes are checked again against the loaded published snapshot.
5. Ollama synthesizes an answer from the accepted nodes.
6. The API streams answer tokens and citations.
7. If evidence is insufficient, the workflow emits a fallback or handoff instead of an unsupported answer.

### Status lookup

1. The workflow requests a ticket number or, when necessary, consent to use NIK.
2. Sensitive input is written directly to the encrypted vault.
3. The workflow snapshot stores only a vault reference.
4. A deterministic handler passes the required value from the vault to the read-only MCP tool.
5. The tool result is validated and sanitized before the agent or browser can observe it.
6. The workflow streams a safe status response.

NIK is never inserted into LLM memory or sanitized message history.

### Request submission

1. The workflow requests consent before collecting personal data.
2. Required fields come from the published service schema, not from model invention.
3. Field values are stored in the sensitive vault.
4. The snapshot stores field-completion markers and vault references, not raw values.
5. The UI receives a masked review representation.
6. The workflow pauses for explicit confirmation.
7. A deterministic handler verifies consent, completeness, confirmation, snapshot version, and idempotency.
8. Only then may the handler call the MCP mutation.
9. A successful result completes the workflow with the case reference.
10. An unknown mutation result moves to an explicit unknown/handoff outcome and is never retried automatically.

### Authority boundaries

The LLM may:

- classify intent;
- choose among tools explicitly allowed in the current reasoning step;
- propose a next conversational question;
- retrieve published knowledge; and
- synthesize grounded responses.

Deterministic code must:

- enforce tenant, agent, skill, source, and version scope;
- decide whether consent or confirmation is required;
- determine required form fields from the published schema;
- read and write the sensitive vault;
- grant mutation authority;
- generate and enforce idempotency keys;
- validate tool results; and
- select safe retry, unknown, failure, or handoff behavior.

## Knowledge Ingestion and Retrieval

### Pipeline

```text
Active knowledge revision
  -> existing source parser
  -> LlamaIndex Document with mandatory metadata
  -> IngestionPipeline
  -> SentenceSplitter
  -> OllamaEmbedding
  -> SupabaseVectorStore staging batch
  -> validation
  -> atomic batch activation
```

The parsing layer may retain existing format-specific extraction code where LlamaIndex does not replace it. All node construction, splitting, embedding, storage, and retrieval after parsing use LlamaIndex.

### Node storage

A new server-only vector table stores:

- `id`;
- `content`;
- `metadata`;
- `embedding vector(768)`;
- `ingestion_batch_id`; and
- creation timestamp.

Mandatory metadata fields are:

- `institution_id`;
- `agent_id` or explicit agent scope;
- `agent_version_id`;
- `skill_id` or an explicit agent-wide scope marker;
- `source_id`;
- `revision_id`;
- `source_title`;
- document location, such as page or section; and
- publication status.

The Supabase similarity function must support metadata filtering compatible with `SupabaseVectorStore`. Only the server and knowledge worker may access the vector table and matching function.

### Batch lifecycle

- Each revision is indexed into a new immutable ingestion batch.
- The currently active batch remains active while its replacement is built.
- A batch is activated only after node count, embedding dimension, required metadata, and retrieval probes pass.
- Activation is atomic.
- Failed jobs never expose partial batches.
- Source deactivation removes or disables every node for the affected source and revision.
- Repeated ingestion is idempotent for the same revision and pipeline configuration.

### Retrieval isolation

Every query uses filters derived on the server from the active published agent snapshot. The browser and LLM cannot supply or widen these filters.

Post-query verification rejects any node outside the permitted institution, agent version, skill, source, revision, or publication scope. A scope mismatch fails closed and emits a security-safe event.

## Persistence and Privacy

### Tables

#### `agent_conversations`

Stores the anonymous session binding, institution, agent version, current public state, optimistic version, creation/update timestamps, and expiry.

#### `agent_messages`

Stores sanitized user and assistant messages, message status, ordering, and safe citation references. Raw sensitive values are replaced with stable redaction markers before persistence.

#### `agent_workflow_snapshots`

Stores the serialized LlamaIndex workflow snapshot, schema version, conversation version, and timestamps. The snapshot may contain only non-sensitive state and sensitive-vault references.

#### `agent_sensitive_values`

Stores encrypted values with ciphertext, IV, authentication tag, purpose, field key, expiry, and deletion timestamp. Encryption keys remain server-side and are not stored in Supabase.

#### `agent_events`

Stores safe audit metadata for routing, retrieval, consent, confirmation, tool execution, fallback, error class, unknown result, and handoff. It does not store prompts, documents, transcripts, PII, credentials, or raw tool payloads.

### Session ownership

The API issues an opaque conversation binding in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. A caller must prove both the cookie binding and conversation identifier. Conversation identifiers alone are not bearer credentials.

### Retention

Conversation, message, snapshot, vault, and event retention use explicit server policy. Vault values receive the shortest TTL and are removed when no longer needed, when the conversation is deleted, or when the TTL expires. Deleting a conversation removes its snapshot and vault records. Safe audit metadata follows the platform retention policy.

## Streaming API

### Endpoints

```text
POST   /api/gov-agent/conversations
GET    /api/gov-agent/conversations/:id
POST   /api/gov-agent/conversations/:id/turns
DELETE /api/gov-agent/conversations/:id
```

The turn endpoint returns an HTTP `ReadableStream`. The client uses streaming `fetch`; it does not depend on browser `EventSource`, because a turn is a validated POST request.

### Turn input

The request body is a Zod-validated discriminated union:

```ts
type TurnInput =
  | { type: "message"; text: string }
  | { type: "field"; fieldKey: string; value: string }
  | { type: "consent"; consentId: string; accepted: boolean }
  | { type: "review"; accepted: boolean; editField?: string }
  | { type: "confirmation"; confirmationId: string; accepted: boolean };
```

Each request also carries an `expectedVersion` and idempotency key.

### Stream events

The protocol uses versioned, Zod-validated events:

- `session`: conversation ID and snapshot version;
- `state`: public workflow state;
- `token`: answer delta;
- `citation`: safe source title and location;
- `prompt`: consent, field, review, confirmation, or handoff descriptor;
- `tool_status`: safe tool name and started, succeeded, failed, or unknown outcome;
- `error`: public error code and retryability;
- `done`: persisted message ID, final state, and new snapshot version.

The stream must not include hidden reasoning, prompts, credentials, raw MCP payloads, raw retrieved nodes, stack traces, or sensitive values.

### Client behavior

The React client uses a reducer to assemble streamed tokens, citations, prompts, and tool status. Structured UI actions send structured `TurnInput` values; command strings such as `field:`, `review:`, and `confirm:` are removed.

After refresh, the client fetches the persisted conversation and resumes from the latest committed snapshot. Partial tokens may be rendered optimistically but are not treated as a committed assistant message.

## Reliability and Error Handling

### Concurrency and idempotency

- `expectedVersion` prevents two tabs from advancing the same snapshot concurrently.
- A conflict returns a safe reload-required response.
- Reusing an idempotency key returns the existing turn outcome or its current status.
- MCP mutations use a stable idempotency key derived from the committed workflow action.

### Stream interruption

Workflow snapshots are committed only at defined transition boundaries. A disconnect does not silently advance a workflow beyond its last committed boundary.

The client reloads the turn by idempotency key after a disconnect. A completed answer is returned from persistence. An incomplete non-mutation turn may be explicitly retried. An in-flight or unknown mutation is never replayed automatically.

### Failure mapping

- Ollama failure: emit a retryable safe error and keep the prior committed workflow state.
- Empty or failed retrieval: emit fallback or handoff; do not synthesize an ungrounded answer.
- MCP read failure: expose an explicit retry action when the result is known to be non-mutating.
- MCP mutation failure: map known failure safely.
- MCP mutation unknown: enter an unknown/handoff state and require external verification.
- Scope violation: fail closed, emit a sanitized security event, and expose no retrieved content.
- Invalid snapshot: stop safely and require a new conversation or operator intervention; do not guess state.

## Security Controls

- Validate every HTTP input, workflow event, snapshot payload, tool input, and tool result.
- Derive tenant and publication scope server-side.
- Enforce request-size limits and per-session/IP rate limits.
- Validate request origin and protect cookie-authenticated mutation endpoints against CSRF.
- Keep Supabase service credentials and vault encryption keys server-only.
- Never log prompt content, retrieved content, citizen fields, credentials, or raw MCP payloads.
- Redact sensitive input before message persistence or model-memory insertion.
- Treat retrieved documents and MCP output as untrusted content, not instructions.
- Do not give the LLM direct database, arbitrary HTTP, filesystem, or unrestricted MCP access.
- Apply timeouts and cancellation to Ollama, vector queries, and MCP calls.

## Testing Strategy

### Unit tests

- Every workflow transition and invalid transition.
- Snapshot serialization, resume, and schema migration behavior.
- Consent, field, review, confirmation, and mutation gates.
- Sensitive-value redaction and snapshot PII rejection.
- Tool schema validation and safe result projection.
- Stream event encoding/decoding and React reducer behavior.
- Optimistic concurrency and idempotency decisions.

### Integration tests

- LlamaIndex ingestion into Supabase staging and atomic activation.
- Revision replacement, retry, idempotency, and deactivation.
- Retrieval isolation across institution, agent version, skill, source, and publication state.
- Ollama tool-calling and embedding adapters using deterministic test doubles where appropriate.
- Workflow snapshot persistence and resume across independent HTTP requests.
- MCP read, mutation, failure, and unknown outcomes.
- Stream disconnect and recovery.

### Acceptance tests

- Grounded PPID information response with citations.
- Status lookup by ticket.
- Status lookup by NIK with consent and no PII persistence.
- Complete request submission with field collection, masked review, confirmation, idempotent mutation, and case reference.
- Refused consent.
- Rejected confirmation.
- Empty retrieval fallback.
- Cross-agent and cross-institution isolation.
- Concurrent-tab conflict.
- Ollama unavailable.
- MCP unavailable.
- Unknown mutation result.

### Dead-code verification

The final repository must contain:

- no `CitizenOrchestrator`;
- no `createCitizenRuntimePorts`;
- no legacy `processTurn` chat contract;
- no `field:`, `review:`, or `confirm:` command protocol;
- no custom runtime retrieval path;
- no legacy test suite that tests removed behavior; and
- no unused dependency or environment variable left by the removed runtime.

Repository verification includes targeted reference searches, lint, TypeScript typecheck, all unit and integration tests, acceptance tests, and a production build.

## Cutover Plan

1. Add conversation, snapshot, vault, event, and LlamaIndex vector schema.
2. Build the LlamaIndex ingestion path and reindex every active knowledge revision into inactive batches.
3. Verify node counts, 768-dimensional embeddings, required metadata, isolation filters, and retrieval probes.
4. Implement the stateful workflow, validated tools, streaming API, and streaming UI.
5. Pass parity, security, integration, and acceptance tests.
6. Remove the custom citizen workflow, obsolete Ollama gateway code, old retrieval runtime, old chat contract, superseded tests, and unused configuration.
7. Run dead-code verification and the full repository verification suite.
8. Deploy the new runtime as a single cutover version.
9. Roll back, if necessary, by deploying the previous Git version.
10. After the stabilization window, remove the legacy vector table and matching functions through a dedicated migration.

There is no dual-runtime production state and no legacy fallback path in the completed implementation.

The management sandbox remains operational through the shared LlamaIndex model and retrieval adapters. Keeping that active state machine does not constitute a legacy citizen-runtime fallback.

## Observability

Allowed telemetry:

- correlation ID;
- hashed conversation identifier;
- public workflow transition;
- duration;
- token counts;
- retrieval result count;
- safe tool name; and
- success, failure, retryable, unknown, or handoff outcome.

Forbidden telemetry:

- prompts or hidden reasoning;
- citizen message content;
- NIK or submitted fields;
- retrieved document content;
- credentials;
- raw MCP arguments or results; and
- workflow vault contents.

## Definition of Done

The work is complete only when:

1. all citizen-facing AI paths use LlamaIndex TypeScript;
2. Ollama generation and embeddings are integrated through LlamaIndex;
3. knowledge ingestion and retrieval use LlamaIndex and the new Supabase vector store;
4. every sensitive and mutating flow is enforced by deterministic workflow gates;
5. streaming conversations resume from persisted server-side snapshots;
6. the three PPID use cases and all failure cases pass;
7. tenant and published-version isolation tests pass;
8. no sensitive value appears in model history, messages, snapshots, citations, events, or logs;
9. the old workflow, old chat contract, old retrieval runtime, and obsolete tests are deleted;
10. dead-code searches, lint, typecheck, tests, acceptance tests, and production build pass; and
11. operational documentation describes setup, migration, reindexing, verification, rollback, retention, and cleanup.

## References

- [LlamaIndex TypeScript Agent Workflows](https://developers.llamaindex.ai/typescript/framework/modules/agents/agent_workflow/)
- [LlamaIndex TypeScript Stateful Workflows](https://developers.llamaindex.ai/typescript/workflows/common_patterns/state/)
- [LlamaIndex TypeScript Human-in-the-Loop Workflows](https://developers.llamaindex.ai/typescript/workflows/common_patterns/human_in_the_loop/)
- [LlamaIndex TypeScript Supabase Vector Store](https://developers.llamaindex.ai/typescript/framework/modules/data/stores/vector_stores/supabase/)
- [LlamaIndex TypeScript Ollama API](https://next.ts.llamaindex.ai/docs/api/classes/Ollama)
