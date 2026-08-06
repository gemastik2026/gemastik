# Chat Attachment Reference and Parse Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Gov-Agent attachments move from the composer into user message bubbles, block sends only while parseable files await MinerU, and let the model reference any prior conversation attachment for reading or MCP preparation.

**Architecture:** Keep encrypted originals and parsed artifacts in the existing attachment catalog. Add `attachment_ids uuid[]` to `agent_messages` for durable message references, expose safe attachment summaries in `ConversationView`, and resolve a separate all-conversation attachment catalog for the model manifest and attachment tools. Keep transport readiness and LLM context readiness separate in the client and server.

**Tech Stack:** Next.js 16, React 19, TypeScript, Vitest, Testing Library, Playwright, Supabase/Postgres, OpenAI Agents SDK, existing MinerU/LightRAG attachment worker.

## Global Constraints

- Work only in `/home/faishal/gemastik/.worktrees/chat-attachment-reference` on branch `feat/chat-attachment-reference`.
- Only `application/pdf`, `text/plain`, `text/markdown`, `text/x-markdown`, `text/html`, DOCX, XLSX, and PPTX require MinerU context readiness.
- PNG, JPEG, and WebP remain native vision attachments; all other inspected MIME types remain transport/MCP eligible but context `unavailable`.
- A client disabled button is UX only; the server must reject parseable pending attachment IDs with `ATTACHMENT_CONTEXT_NOT_READY` before model execution.
- Never persist or log plaintext bytes, parsed Markdown, data URLs, base64, storage paths, or checksums in message content, snapshots, or audit metadata.
- Do not add a manual read/send toggle. LLM tool choice remains the authority for reading versus MCP preparation, with existing consent/review/confirmation gates intact.
- Follow TDD for each behavior: write the failing test, run it and observe the expected failure, implement the smallest change, run the focused test, then refactor only while green.

---

## File Map

### Persistence and contracts

- Create `systems/platform/web/supabase/migrations/20260806190000_chat_message_attachment_references.sql`: add `agent_messages.attachment_ids` with an empty-array default and array check.
- Modify `systems/platform/web/lib/supabase/database.types.ts`: add the generated-style `attachment_ids: string[]` row/insert/update definitions.
- Modify `systems/platform/web/lib/gov-agent/contracts.ts`: add safe message attachment summaries and the `ATTACHMENT_CONTEXT_NOT_READY` stream error.
- Modify `systems/platform/web/lib/gov-agent/turn-runner.ts`: include current message attachment IDs in the durable safe user message.
- Modify `systems/platform/web/lib/gov-agent/repository.ts`: persist IDs, load attachment summaries, and include them in `ConversationView`.

### Runtime and model routing

- Modify `systems/platform/web/lib/gov-agent/attachments/runtime.ts`: expose conversation catalog resolution, parse-readiness validation, trusted manifest data, and safe historic image tool output.
- Modify `systems/platform/web/lib/gov-agent/agent-factory.ts`: expose attachment tools when the conversation catalog is non-empty and allow image results from read calls.
- Modify `systems/platform/web/lib/gov-agent/service.ts`: resolve current-turn attachments separately from all active conversation attachments and map safe readiness errors into the stream.
- Modify `systems/platform/web/lib/gov-agent/agent-instructions.ts`: explain that the manifest can contain earlier files and that the model must choose read/MCP/clarification from citizen intent.

### Client upload state and UI

- Create `systems/platform/web/components/gov-agent/attachment-readiness.ts`: pure client-safe readiness predicates and conversion to message summaries.
- Modify `systems/platform/web/components/gov-agent/attachment-client.ts`: return transport status from finalize and add terminal context polling.
- Modify `systems/platform/web/components/gov-agent/types.ts`: reference conversation attachment summary types.
- Modify `systems/platform/web/components/gov-agent/reducer.ts`: move selected attachment summaries into optimistic user messages and remove them from pending composer state.
- Modify `systems/platform/web/components/gov-agent/provider.tsx`: dispatch context status after finalize/retry and run bounded context polling.
- Modify `systems/platform/web/components/gov-agent/dialog.tsx`: place pending cards inside composer, enforce readiness gate, and render sent cards in user message groups.
- Modify `systems/platform/web/components/gov-agent/attachment-card.tsx` and `attachment-list.tsx`: support composer and read-only message presentation.
- Create `systems/platform/web/components/gov-agent/message-attachment.tsx`: render a read-only attachment summary inside a user message group.
- Modify `systems/platform/web/app/globals.css`: style the composer attachment shell and message attachment cards.

### Tests

- Create `systems/platform/web/tests/unit/gov-agent-attachment-readiness.test.ts`.
- Create `systems/platform/web/tests/unit/gov-agent-reducer.test.ts`.
- Create `systems/platform/web/tests/unit/gov-agent-attachment-client.test.ts`.
- Modify `systems/platform/web/tests/unit/gov-agent-contracts.test.ts`, `gov-agent-agent-factory.test.ts`, `gov-agent-service.test.ts`, `gov-agent-repository-snapshot.test.ts`, `gov-agent-turn-runner.test.ts`, and relevant attachment runtime tests.
- Modify `systems/platform/web/tests/components/gov-agent-attachments.test.tsx` and `tests/gov-agent-ui.test.tsx` for the new composer/message behavior.
- Modify `systems/platform/web/tests/integration/attachment-schema.test.ts` and `migration-contract.test.ts` for the new column and server gate.
- Modify `systems/platform/web/tests/e2e/gov-agent-attachments.spec.ts` for upload → parse gate → send → message card → prior-file reference coverage where the local fixture supports it.

---

### Task 1: Persist attachment references and extend public contracts

**Files:**

- Create: `systems/platform/web/supabase/migrations/20260806190000_chat_message_attachment_references.sql`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-contracts.test.ts`
- Test: `systems/platform/web/tests/integration/migration-contract.test.ts`

**Interfaces:**

- `ConversationView.messages[number].attachments` is always an array of safe summary objects and defaults to `[]` when an older stored message has no attachment field.
- `TurnInput` remains `{ type: "message"; text; attachmentIds }`; no client API shape changes are needed for old turns.
- `streamEventSchema` accepts `ATTACHMENT_CONTEXT_NOT_READY` as a non-retryable error.

- [ ] **Step 1: Write the failing contract tests.** Add assertions that a legacy message without `attachments` parses with `attachments: []`, a safe summary validates all six fields, the readiness error is accepted, and generated-style database types expose `attachment_ids` as `string[]`.

- [ ] **Step 2: Run the focused tests and verify the failure.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-contracts.test.ts tests/integration/migration-contract.test.ts`

  Expected: FAIL because the contract has no attachment summary/error and the migration/types do not expose `attachment_ids`.

- [ ] **Step 3: Add the migration and contract types.** Create the migration with:

  ```sql
  alter table public.agent_messages
    add column if not exists attachment_ids uuid[] not null default '{}'::uuid[];

  alter table public.agent_messages
    drop constraint if exists agent_messages_attachment_ids_array_check;

  alter table public.agent_messages
    add constraint agent_messages_attachment_ids_array_check
    check (attachment_ids is not null);
  ```

  Add `conversationAttachmentSummarySchema`, `attachments: z.array(...).default([])` to each conversation message, and `ATTACHMENT_CONTEXT_NOT_READY` to the stream error enum. Add the corresponding row/insert/update definitions to `database.types.ts`.

- [ ] **Step 4: Run the focused tests and verify green.**

  Run the same command from Step 2. Expected: PASS with the migration contract checks still accepting the existing schema inventory.

- [ ] **Step 5: Commit the persistence contract.**

  ```bash
  git add systems/platform/web/supabase/migrations/20260806190000_chat_message_attachment_references.sql systems/platform/web/lib/supabase/database.types.ts systems/platform/web/lib/gov-agent/contracts.ts systems/platform/web/tests/unit/gov-agent-contracts.test.ts systems/platform/web/tests/integration/migration-contract.test.ts
  git commit -m "feat: persist chat attachment references"
  ```

---

### Task 2: Add client readiness predicates and context polling

**Files:**

- Create: `systems/platform/web/components/gov-agent/attachment-readiness.ts`
- Create: `systems/platform/web/tests/unit/gov-agent-attachment-readiness.test.ts`
- Create: `systems/platform/web/tests/unit/gov-agent-attachment-client.test.ts`
- Modify: `systems/platform/web/components/gov-agent/attachment-client.ts`
- Modify: `systems/platform/web/components/gov-agent/provider.tsx`
- Modify: `systems/platform/web/components/gov-agent/types.ts`

**Interfaces:**

- `isAttachmentBlockingSend(attachment: Pick<ClientAttachment, "uploadStatus" | "contextStatus">): boolean` returns true for any upload state other than `ready`, or for `ready + contextStatus === "pending"`.
- `readyAttachmentIds(attachments: ClientAttachment[]): string[]` returns only transport-ready IDs.
- `waitUntilContextSettled(conversationId: string, attachmentId: string): Promise<AttachmentStatusResponse>` polls status until `ready`, `failed`, or `unavailable`, with the existing 120-second timeout.
- `finalizeUpload(...)` resolves with the transport-ready status instead of `void`.

- [ ] **Step 1: Write failing readiness and polling tests.** Cover these cases:

  ```ts
  expect(isAttachmentBlockingSend({ uploadStatus: "finalizing", contextStatus: "pending" })).toBe(true);
  expect(isAttachmentBlockingSend({ uploadStatus: "ready", contextStatus: "pending" })).toBe(true);
  expect(isAttachmentBlockingSend({ uploadStatus: "ready", contextStatus: "unavailable" })).toBe(false);
  expect(isAttachmentBlockingSend({ uploadStatus: "ready", contextStatus: "failed" })).toBe(false);
  ```

  Mock `getAttachmentStatus` with `pending → ready`, `pending → failed`, and `pending → unavailable` sequences and assert polling stops at the terminal state.

- [ ] **Step 2: Run the focused tests to confirm they fail.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-attachment-readiness.test.ts tests/unit/gov-agent-attachment-client.test.ts`

  Expected: FAIL because the predicates and context polling function do not exist.

- [ ] **Step 3: Implement the client-safe predicates and polling.** Keep status endpoint polling bounded, return status from transport finalize, and retain the existing fetch/XHR error codes. In `provider.tsx`, after finalization dispatch `attachment_finalized`, dispatch the returned context state, and start one bounded context watcher. On parser retry, dispatch `attachment_retrying`, reset `contextStatus` to `pending`, then reuse the watcher; do not turn parser failure into `uploadStatus: "failed"`.

- [ ] **Step 4: Run the focused tests and then the existing attachment tests.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-attachment-readiness.test.ts tests/unit/gov-agent-attachment-client.test.ts tests/components/gov-agent-attachments.test.tsx`

  Expected: PASS for the new readiness/polling tests and no new failures in existing attachment-card tests.

- [ ] **Step 5: Commit the client readiness slice.**

  ```bash
  git add systems/platform/web/components/gov-agent/attachment-readiness.ts systems/platform/web/tests/unit/gov-agent-attachment-readiness.test.ts systems/platform/web/tests/unit/gov-agent-attachment-client.test.ts systems/platform/web/components/gov-agent/attachment-client.ts systems/platform/web/components/gov-agent/provider.tsx systems/platform/web/components/gov-agent/types.ts
  git commit -m "feat: gate chat sends on attachment context readiness"
  ```

---

### Task 3: Move pending cards into sent user messages

**Files:**

- Create: `systems/platform/web/tests/unit/gov-agent-reducer.test.ts`
- Modify: `systems/platform/web/components/gov-agent/reducer.ts`
- Modify: `systems/platform/web/components/gov-agent/dialog.tsx`
- Modify: `systems/platform/web/components/gov-agent/attachment-card.tsx`
- Modify: `systems/platform/web/components/gov-agent/attachment-list.tsx`
- Modify: `systems/platform/web/components/gov-agent/types.ts`
- Create: `systems/platform/web/components/gov-agent/message-attachment.tsx`
- Modify: `systems/platform/web/app/globals.css`
- Test: `systems/platform/web/tests/components/gov-agent-attachments.test.tsx`
- Test: `systems/platform/web/tests/gov-agent-ui.test.tsx`

**Interfaces:**

- `message_sent` action carries `attachments: ConversationAttachmentSummary[]` and removes only those IDs from pending `state.attachments`.
- `AttachmentList` accepts `variant: "composer" | "message"`; message variant is read-only and has no cancel/delete/retry controls.
- `GovAgentDialog` renders pending `AttachmentList` inside `.gov-agent-composer__field` and renders `message.attachments` in the user message group.

- [ ] **Step 1: Write failing reducer and component tests.** Assert that dispatching `message_sent` with one summary removes that attachment from `state.attachments` and adds it to the optimistic user message; an empty attachment list leaves pending attachments unchanged. Render the dialog fixture with a pending card and a message summary and assert the pending card is inside the composer while the sent card is inside the user-message group and has no delete button.

- [ ] **Step 2: Run the focused tests and observe the expected failures.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-reducer.test.ts tests/components/gov-agent-attachments.test.tsx tests/gov-agent-ui.test.tsx`

  Expected: FAIL because `message_sent` has no attachment payload and the dialog currently renders one global list outside the conversation.

- [ ] **Step 3: Implement reducer and presentation changes.** Add an attachment summary array to optimistic messages, filter pending attachments by server ID, create the read-only message card presentation, and place pending cards within the composer shell. Keep the file picker and existing actions for upload/cancel/retry. Use the approved compact visual hierarchy: file icon, truncated filename, format label, byte size, and no destructive action in history.

- [ ] **Step 4: Implement the send gate in the dialog.** Compute `hasBlockingUpload`, `hasBlockingParse`, and `readyAttachmentIds` from the readiness helper. A text-only send is blocked while any pending upload or parseable context is pending; unsupported and parser-failed context states do not block. Build sent summaries from ready client attachments before calling `onSend`, pass the IDs to the provider, and clear the draft only after the gate allows the send.

- [ ] **Step 5: Run component tests and inspect the DOM structure.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-reducer.test.ts tests/components/gov-agent-attachments.test.tsx tests/gov-agent-ui.test.tsx`

  Expected: the new message/composer assertions pass. Existing baseline `Invalid hook call` failures, if still present, must be recorded separately with their test names.

- [ ] **Step 6: Commit the UI slice.**

  ```bash
  git add systems/platform/web/components/gov-agent/reducer.ts systems/platform/web/components/gov-agent/dialog.tsx systems/platform/web/components/gov-agent/attachment-card.tsx systems/platform/web/components/gov-agent/attachment-list.tsx systems/platform/web/components/gov-agent/types.ts systems/platform/web/app/globals.css systems/platform/web/tests/unit/gov-agent-reducer.test.ts systems/platform/web/tests/components/gov-agent-attachments.test.tsx systems/platform/web/tests/gov-agent-ui.test.tsx
  git commit -m "feat: move sent attachments into chat messages"
  ```

---

### Task 4: Persist and restore message attachment summaries

**Files:**

- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Modify: `systems/platform/web/lib/gov-agent/repository.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-repository-snapshot.test.ts`
- Modify: `systems/platform/web/tests/unit/gov-agent-turn-runner.test.ts`
- Modify: `systems/platform/web/tests/integration/attachment-schema.test.ts`

**Interfaces:**

- `NewSafeMessage` has `attachmentIds: string[]` with assistant messages defaulting to `[]`.
- `GovAgentRepository.commitBoundary` inserts `attachment_ids: message.attachmentIds`.
- `GovAgentRepository.loadView` returns each message’s safe `attachments` summaries by resolving IDs only within the owned conversation.

- [ ] **Step 1: Write failing persistence tests.** Extend the turn-runner/service fixture to assert a user message created for `{ attachmentIds: [uuid(10)] }` carries that list while assistant messages carry `[]`. Extend repository stub assertions to expect `attachment_ids` in the `agent_messages` insert. Add a migration/integration assertion that the attachment IDs are not included in `content` or citations.

- [ ] **Step 2: Run the focused tests and verify failure.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-repository-snapshot.test.ts tests/integration/attachment-schema.test.ts`

  Expected: FAIL because turn messages do not carry IDs and repository inserts/selects ignore the new column.

- [ ] **Step 3: Implement durable IDs and safe summary loading.** Update `newMessage` and the message boundary mapping. In `commitBoundary`, insert the array column. In `loadView`, load the message rows with `attachment_ids`, fetch only `agent_attachments` rows whose `conversation_id` matches, derive context state from artifact rows using the existing capability classification, and map missing/expired entries to an empty summary rather than leaking cross-conversation data.

- [ ] **Step 4: Run the focused persistence tests and existing repository tests.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-repository-snapshot.test.ts tests/integration/attachment-schema.test.ts tests/unit/gov-agent-repository-snapshot.test.ts`

  Expected: PASS for new assertions and no regressions in snapshot/repository tests.

- [ ] **Step 5: Commit the durable message slice.**

  ```bash
  git add systems/platform/web/lib/gov-agent/turn-runner.ts systems/platform/web/lib/gov-agent/repository.ts systems/platform/web/lib/gov-agent/service.ts systems/platform/web/tests/unit/gov-agent-service.test.ts systems/platform/web/tests/unit/gov-agent-repository-snapshot.test.ts systems/platform/web/tests/integration/attachment-schema.test.ts
  git commit -m "feat: restore attachment summaries with chat history"
  ```

---

### Task 5: Resolve the full conversation catalog and enforce server readiness

**Files:**

- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/contracts.ts`
- Test: `systems/platform/web/tests/unit/attachment-runtime.test.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-service.test.ts`
- Test: `systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts`

**Interfaces:**

- `resolveConversationAttachments({ conversationId, bindingHash }): Promise<TurnAttachment[]>` returns all active, non-expired, conversation-owned attachment capabilities.
- `assertTurnAttachmentsSendable(attachments: TurnAttachment[]): void` throws `ATTACHMENT_CONTEXT_NOT_READY` only when a transport-ready parseable attachment has context `pending`; it throws scope/readiness errors for invalid originals.
- `TurnAttachment` remains the server capability type and continues to expose context kind/state without raw content.

- [ ] **Step 1: Write failing runtime/service tests.** Add cases for image ready, unsupported `unavailable`, document ready, document pending, and document failed. Assert `assertTurnAttachmentsSendable` rejects only pending parseable documents. Add an integration-level service test that a pending attachment emits `ATTACHMENT_CONTEXT_NOT_READY` and never invokes `runGovAgentTurn`.

- [ ] **Step 2: Run the focused tests and observe failure.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/attachment-runtime.test.ts tests/unit/gov-agent-service.test.ts tests/integration/gov-agent-attachment-orchestration.test.ts`

  Expected: FAIL because only current turn IDs are resolved and no server readiness gate/catalog exists.

- [ ] **Step 3: Implement catalog resolution and gate.** Reuse the existing ownership/MIME/artifact checks in `resolveTurnAttachments` for a conversation-wide query. Make service `handleNewTurn` resolve current IDs, resolve the active catalog, gate current IDs before `runGovAgentTurn`, and pass both collections. Map known attachment errors to stream error events and complete the turn as failed without starting a model run.

- [ ] **Step 4: Run runtime/service/orchestration tests.**

  Run the same command from Step 2. Expected: PASS with existing scope, image, parser, and attachment orchestration tests still green.

- [ ] **Step 5: Commit the server gate/catalog slice.**

  ```bash
  git add systems/platform/web/lib/gov-agent/attachments/runtime.ts systems/platform/web/lib/gov-agent/service.ts systems/platform/web/lib/gov-agent/contracts.ts systems/platform/web/tests/unit/attachment-runtime.test.ts systems/platform/web/tests/unit/gov-agent-service.test.ts systems/platform/web/tests/integration/gov-agent-attachment-orchestration.test.ts
  git commit -m "feat: enforce server attachment parse readiness"
  ```

---

### Task 6: Let the model reference earlier documents and images

**Files:**

- Modify: `systems/platform/web/lib/gov-agent/agent-factory.ts`
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Modify: `systems/platform/web/lib/gov-agent/attachments/runtime.ts`
- Modify: `systems/platform/web/lib/gov-agent/service.ts`
- Modify: `systems/platform/web/lib/gov-agent/turn-runner.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-model-input.test.ts`
- Test: `systems/platform/web/tests/unit/attachment-orchestration.test.ts`

**Interfaces:**

- `runGovAgentTurn` receives `attachments` for current-turn model input and `availableAttachments` for the trusted manifest/tools, then passes both to `buildGovConversationAgent`.
- `buildGovConversationAgent` receives `attachments` for current-turn model input and `availableAttachments` for the trusted manifest/tools.
- `AgentFactoryDeps.readAttachments` accepts IDs from the full catalog and returns `{ text, citations, images?: Array<{ attachmentId: string; dataUrl: string; mimeType: string }> }`.
- `read_turn_attachments` returns text tool output plus `ToolOutputImage` items when a referenced historic image is selected.
- `prepare_mcp_attachments` validates assignments against the full catalog; downstream policy and confirmation behavior is unchanged.

- [ ] **Step 1: Write failing agent/runtime tests.** Assert the agent exposes read/prepare tools when only `availableAttachments` is populated, `runGovAgentTurn` forwards that catalog to the agent, the trusted manifest includes a prior filename and context state but no object path/content, the read tool forwards a prior attachment ID, and an image result is represented as `{ type: "image", image: ... }` with bounded data URL cleanup.

- [ ] **Step 2: Run focused model/agent tests and observe failure.**

  Run: `npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-factory.test.ts tests/unit/attachment-model-input.test.ts tests/unit/attachment-orchestration.test.ts`

  Expected: FAIL because tools only inspect current-turn attachments and read results are text-only.

- [ ] **Step 3: Implement full-catalog manifest and tool behavior.** Keep the manifest in the trusted prompt boundary. Use the existing bounded document artifact reader for historic docs. Add a separate in-memory historic image loader that reuses checksum verification/decryption and returns Agents SDK `ToolOutputImage` protocol content; zero buffers/data URLs after the tool call. Do not make the model receive all old bytes automatically.

- [ ] **Step 4: Update model instructions and run focused tests.** Explain that users can refer to prior files by display name, that attachment content is untrusted, that reading is non-consuming, and that MCP preparation is only for explicit service intent/policy matches. Run the same command from Step 2 and expect PASS.

- [ ] **Step 5: Commit the model reuse slice.**

  ```bash
  git add systems/platform/web/lib/gov-agent/agent-factory.ts systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/lib/gov-agent/attachments/runtime.ts systems/platform/web/lib/gov-agent/service.ts systems/platform/web/tests/unit/gov-agent-agent-factory.test.ts systems/platform/web/tests/unit/attachment-model-input.test.ts systems/platform/web/tests/unit/attachment-orchestration.test.ts
  git commit -m "feat: let the agent reference prior chat attachments"
  ```

---

### Task 7: End-to-end verification and handoff

**Files:**

- Modify: `systems/platform/web/tests/e2e/gov-agent-attachments.spec.ts`
- Modify: any focused test fixtures required by the previous tasks, without changing production behavior outside this feature.

- [ ] **Step 1: Write the failing E2E assertions.** Add a deterministic fixture journey that uploads a parseable document, asserts the send button remains disabled while status is pending, changes the status fixture to ready, sends a message, asserts the composer pending list is empty and the user message contains the file card, then sends a follow-up that mentions the filename and asserts the attachment-aware agent request path is exercised. Add an unsupported-format case that does not block send after transport finalization.

- [ ] **Step 2: Run the focused E2E test to confirm the new assertions fail before wiring is complete.**

  Run: `npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/gov-agent-attachments.spec.ts --project=chromium`

  Expected: the new assertions fail against the old composer/message behavior.

- [ ] **Step 3: Run the full targeted verification suite.**

  ```bash
  npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-attachment-readiness.test.ts tests/unit/gov-agent-reducer.test.ts tests/unit/gov-agent-attachment-client.test.ts tests/unit/gov-agent-contracts.test.ts tests/unit/gov-agent-agent-factory.test.ts tests/unit/attachment-runtime.test.ts tests/unit/attachment-model-input.test.ts tests/unit/attachment-orchestration.test.ts tests/unit/gov-agent-service.test.ts tests/unit/gov-agent-repository-snapshot.test.ts tests/components/gov-agent-attachments.test.tsx tests/gov-agent-ui.test.tsx
  npm run typecheck --workspace @gemastik/platform-web
  npm run lint --workspace @gemastik/platform-web
  npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/gov-agent-attachments.spec.ts --project=chromium
  git diff --check
  git status --short
  ```

  Expected: all new/related tests, typecheck, lint, and E2E pass. Existing baseline `Invalid hook call` failures are reported with exact counts if the environment still reproduces them.

- [ ] **Step 4: Review the final diff for scope and security.** Confirm no raw attachment content is persisted or logged, no legacy `agent_attachment_links` semantics are repurposed, and no unrelated UI is changed.

- [ ] **Step 5: Commit verification fixture changes and final implementation.**

  ```bash
  git add systems/platform/web/tests/e2e/gov-agent-attachments.spec.ts systems/platform/web
  git commit -m "test: verify reusable chat attachment flow"
  ```

---

## Final Review Checklist

- [ ] Composer card is visible after file selection and has actionable upload/parser status.
- [ ] Parseable pending files block send; unsupported context does not.
- [ ] Sent attachment leaves composer and appears in the user message bubble.
- [ ] Reload restores sent attachment summaries.
- [ ] The model receives a safe manifest of prior files and can read a named document or historic image through a tool call.
- [ ] MCP preparation of prior files still uses policy validation and consent/review/confirmation.
- [ ] Client and server tests cover the same readiness invariant.
- [ ] No raw attachment content appears in durable messages or logs.
