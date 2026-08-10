# Submission Compiler Loop and Single-Consent Gate

## Context

The Gov Agent currently treats a mutation as three separate citizen decisions:
purpose consent, summary review, and final confirmation. The MCP validator is
available to the model, but a model-directed validator call is not enough to
prove that the exact arguments reaching a mutation were validated first.

The requested behavior is one review-time consent. The agent must validate
each evolving draft through MCP, surface invalid data immediately, and send
the exact validated payload automatically after that consent until MCP returns
an accepted result or a genuine handoff is required.

## Goals

- Make MCP validation a compiler-like loop: candidate arguments are checked,
  actionable diagnostics return to the agent, and invalid candidates never
  reach an external mutation API.
- Validate every tool input at the MCP boundary using its Zod input schema;
  mutation tools must perform a side-effect-free business preflight before
  their upstream write.
- Provide validator tools for every current submission flow, including
  information requests and objections. Validators accept partial drafts so a
  newly received field can be checked immediately.
- Make the review summary itself the consent prompt. One accepted consent
  atomically records consent, review, and execution authorization.
- Preserve attachment locking, idempotency, ownership, effect classification,
  unknown mutation handling, and exact-argument checks in the Platform.
- Return structured MCP results with output schemas, text fallback, tool
  annotations, bounded diagnostics, and actionable retry guidance.

## Non-goals

- The Platform will not duplicate institutional business rules, aliases, or
  semantic field mappings.
- A validator will never mutate state or silently alter citizen data.
- The Platform will not retry a mutation whose external outcome is unknown.
- A changed payload, changed attachment set, or stale validation fingerprint
  requires a new summary consent because the citizen approved a different
  payload.

## Architecture

### 1. MCP validation boundary

Every MCP tool keeps a strict Zod input schema. Read-only tools are rejected by
the MCP SDK before their callback when the transport shape is invalid.
Mutation callbacks additionally run a business preflight before calling the
upstream API. The preflight is mandatory and side-effect-free. If it fails, the
callback returns an MCP tool error and the upstream client is not called.

Each mutation tool publishes `_meta["gov.gemastik/validationTool"]` naming its
read-only validator. Discovery stores this capability. The Platform invokes
that validator immediately before opening the consent gate and records a
fingerprint for the exact arguments. A mutation cannot be approved without a
matching successful preflight.

The validator entry point is the trusted exception to the recursive rule: its
own transport schema accepts only known draft keys and unknown values, then
returns diagnostics from the MCP-owned business schema. It performs no write.

### 2. Compiler loop

```text
citizen message
  -> agent candidate draft
  -> read-only MCP validator
       missing fields -> collect more data
       invalid field  -> return diagnostic and repair candidate
       valid draft    -> prepare attachments and request submit tool
  -> Platform invokes validator again for the exact submit arguments
  -> canonical summary + one consent
  -> attachment lock
  -> MCP mutation preflight against the exact payload
  -> upstream mutation
  -> submitted/duplicate ticket, or handoff for unknown outcome
```

The validator result contains `valid`, `missing_fields`, and bounded field
issues. Representation-only corrections may be performed by the agent from
these diagnostics. Ambiguous meaning or missing factual data is returned to
the citizen as one focused question. The loop is bounded by the existing
Agents SDK turn limit.

### 3. Single consent gate

The new `review_consent` prompt contains the operation, review version, field
values, and prepared attachment summary. It says explicitly that accepting
the summary authorizes sending it. A positive chat answer is translated to the
existing consent turn shape. On acceptance, the gate sets:

```text
consentRecorded       = true
reviewAcknowledged    = true
confirmationAccepted  = true
```

The turn runner locks attachments and resumes the interrupted submit tool
immediately. It never creates a second review or confirmation prompt.

Legacy `consent`, `review`, and `confirmation` prompt descriptors remain
parseable for persisted snapshots. New turns never create the old review or
confirmation prompts; an old pending review/confirmation is completed through
the compatible transition path.

### 4. Safety and failure semantics

- Invalid preflight: no consent prompt, no external write, and actionable
  `MCP_VALIDATION_ERROR` is returned to the agent.
- Valid preflight: summary consent is required once.
- Payload or attachment changes: clear the validation fingerprint and all
  execution checklist flags; show a new summary consent.
- Attachment lock failure: clear the consented snapshot and re-render the
  current summary.
- Successful `submitted` or `duplicate` response: report the ticket and mark
  the conversation completed.
- Transport/auth/rate-limit failure before an accepted mutation: stop with a
  bounded service error.
- Unknown mutation result after dispatch: never retry automatically; hand off
  or reconcile.

## MCP tool contract requirements

- TypeScript MCP tools use `server.registerTool`, Zod input schemas, explicit
  descriptions, output schemas, and `structuredContent` plus serialized text.
- Validator tools are `readOnlyHint: true`, `destructiveHint: false`, and
  `idempotentHint: true`.
- Mutation tools are `readOnlyHint: false`, `idempotentHint: true`, and retain
  their existing document-policy metadata.
- Validation failures use `isError: true` with a bounded safe message and a
  structured diagnostic envelope; protocol errors are reserved for malformed
  MCP requests.
- Existing PPID dotted names remain compatibility-stable. New capabilities
  use the established `ppid.*` namespace so the live skill and stored contract
  do not silently diverge.
- Remote transport remains Streamable HTTP.

## Testing strategy

- Gate unit tests prove one `review_consent`, one affirmative answer, direct
  dispatch, no confirmation prompt, and re-consent only after changed args or
  attachments.
- Platform tests prove the preflight validator is called before consent, an
  invalid result never opens the gate, and a valid fingerprint is required by
  execution authorization.
- MCP tests prove partial validator diagnostics, objection validation, and
  mutation preflight-before-client-write ordering.
- Contract tests prove every mutation publishes a validator capability and all
  validator/mutation results satisfy their output schemas.
- Regression tests prove unknown mutation outcomes still hand off and existing
  attachment/idempotency boundaries remain intact.
- After implementation, run the MCP server build, MCP Inspector-compatible
  discovery tests, platform typecheck/lint, focused tests, and the complete
  workspace test suite.
