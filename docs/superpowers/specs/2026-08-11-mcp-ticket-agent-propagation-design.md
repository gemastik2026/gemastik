# MCP Ticket Propagation to the AI Agent

## Context

The PPID mutation MCP tool already returns the authoritative ticket number in
its successful output. The platform mutation dispatcher extracts that value
while building a human-readable tool result, but the conversation runner only
persists the language model's final text. A model may therefore summarize a
successful submission without repeating the ticket number, leaving the citizen
with a placeholder or no usable reference.

The desired flow is:

```text
MCP successful result
  -> submit tool result received by the AI agent
  -> agent final response anchored to the MCP ticket
  -> citizen sees the exact ticket number
```

## Goals

- Preserve the ticket number returned by MCP as structured, bounded data while
  it travels through the mutation and agent layers.
- Make the successful AI-agent response contain the exact MCP ticket number,
  even when the model's final prose omits it.
- Keep MCP as the source of truth; never generate or infer a ticket number in
  the platform or model.
- Refuse to claim a known successful submission when MCP reports success but
  does not provide a usable ticket number.
- Preserve the existing validation, consent, attachment-locking, idempotency,
  and unknown-mutation behavior.

## Non-goals

- Changing the PPID MCP output contract or the upstream PPID API.
- Rendering the ticket directly in the browser from a separate event, bypassing
  the AI-agent message flow.
- Adding a prompt-only instruction as the sole reliability mechanism.
- Exposing request data, NIK, document bytes, or other citizen PII in the
  ticket propagation state.

## Current failure path

1. `ppid.create_information_request` returns a structured envelope containing
   `data.ticket_number`.
2. `createDispatchMutationFn` extracts the ticket and includes it in its
   message, but its result has no dedicated ticket field.
3. The submit-tool wrapper records only `mutationOutcome` and returns the
   message to the model.
4. `runGovAgentTurn` persists `lastFinalOutput`, which is controlled by the
   model, as the assistant message.
5. If the model emits generic success prose, the persisted citizen-facing
   message loses the authoritative ticket.

## Proposed design

### 1. Preserve the MCP ticket in the mutation result

Extend the internal mutation result with an optional bounded `ticketNumber`
field. On a successful MCP envelope, populate it only from the existing safe
ticket extraction path (`ticket_number`, including the supported nested
`data.ticket_number` shape). The existing human-readable `message` remains the
tool result sent to the AI agent and includes the exact number.

If MCP reports a successful envelope but no usable ticket number is present,
return the conservative handoff outcome instead of `submitted`. This prevents
the system from claiming a completed request whose reference cannot be given to
the citizen.

### 2. Carry the result through the AI-agent control boundary

When the submit tool executes, store the safe mutation result in the existing
run control alongside `mutationOutcome`. The tool still returns its result
message to the AI agent, so the model receives the MCP-derived ticket as the
next tool result and can formulate the final response naturally.

The stored control value contains only the outcome, bounded message, and
optional ticket number. It does not retain submitted arguments or attachments.

### 3. Anchor the final assistant message to the ticket

At successful mutation finalization, use the MCP-derived result as the
authoritative fallback for the assistant message. If the model's final output
already contains the exact ticket number, it may be retained; otherwise the
canonical mutation message is used so the citizen always receives the MCP
ticket. The final message must not invent a replacement reference.

Unknown and handoff outcomes continue to use the existing safe handoff path and
must not produce a ticket confirmation.

## Data flow and boundaries

| Boundary | Input | Output | Invariant |
| --- | --- | --- | --- |
| PPID MCP | Validated mutation draft | `success`, `data.ticket_number` | Ticket is authoritative and non-empty |
| Mutation dispatcher | MCP result envelope | `MutationDispatchResult` | Ticket is bounded and never inferred |
| Submit tool / agent | Dispatch result | Tool message plus control result | AI agent receives the exact ticket |
| Turn runner | Model output and control result | Assistant message | Successful citizen-facing message contains the MCP ticket |

The browser and repository continue to receive the normal assistant message;
no new client-side ticket protocol is required.

## Error handling

- MCP validation failure: keep the existing repair loop and do not open or
  complete a successful mutation state.
- MCP unknown result: keep the existing handoff and no-retry behavior.
- MCP successful envelope without `ticket_number`: treat as an unconfirmed
  result and hand off; do not emit `completed`/`known`.
- Model final text omits the ticket: use the canonical MCP-derived mutation
  message as the final assistant text.
- Oversized or malformed ticket values: discard them and take the same safe
  handoff path; never display raw unbounded tool output.

## Testing strategy

- Mutation-dispatch unit test: successful nested MCP envelope yields
  `outcome: "submitted"`, the exact `ticketNumber`, and a message containing
  that value.
- Mutation-dispatch unit test: a successful envelope without a usable ticket
  yields a handoff outcome and never claims a known submission.
- Turn-runner regression: dispatch returns `T-1` while the scripted model's
  final output is generic; the persisted assistant message still contains
  `T-1`.
- Turn-runner regression: an unknown/handoff dispatch result does not emit a
  ticket confirmation.
- Run the focused platform unit suites, typecheck, and the relevant PPID
  integration/acceptance tests.

## Acceptance criteria

1. A successful information request receives a non-empty ticket from MCP.
2. The submit tool makes that ticket available to the AI agent.
3. The final user-visible agent response contains the exact same ticket.
4. No ticket is fabricated when MCP does not provide one.
5. Existing consent, validation, attachment, idempotency, and unknown-result
   tests remain green.
