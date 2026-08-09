# Agentic MCP-Owned Validation Design

## Context

The public-information-request flow currently compensates for model output with
deterministic conversation patches in the Platform. Field aliases are accepted
and normalized in the gatekeeper and submit-tool schema, while a numbered-list
parser can bypass the model and open the mutation gate directly. These patches
solve individual transcripts but make natural-language interpretation a
Platform responsibility, couple the shared runtime to PPID vocabulary, and do
not scale to other institutions.

The desired architecture keeps the Gov Agent agentic. Prompts and published
institutional skills teach the model how to interpret citizen language and how
to use canonical MCP arguments. The MCP server owns business-schema validation
and returns actionable validation feedback. The Platform remains responsible
only for security and transaction-safety controls around mutations.

## Goals

- Announce every service document requirement on the first response that starts
  an application, including required/optional status and citizen-friendly file
  formats derived from the live document policy.
- Let the model interpret natural answers such as `baca` and choose the exact
  canonical MCP enum value without deterministic aliases or parsers.
- Make MCP the sole authority for required fields, enum membership, formats,
  patterns, lengths, and other business-schema rules.
- Feed recoverable MCP validation errors back to the model so it can correct
  arguments and retry until validation succeeds or genuine ambiguity requires
  citizen input.
- Keep consent, review, confirmation, attachment binding, idempotency, ownership,
  and tool-effect enforcement deterministic in the Platform.
- Keep the behavior reusable for skills and MCP servers owned by other
  institutions.
- Complete a real end-to-end PPID information request and return the ticket
  number supplied by MCP.

## Non-goals

- The Platform will not maintain dictionaries of domain aliases.
- The Platform will not infer numbered form fields, infer semantic select
  values, or repair model arguments.
- The Platform will not fabricate a successful validation, submission result,
  status, or ticket number.
- Safety gates and attachment-policy checks are not moved into prompts.
- Transport health, authorization, and uncertain mutation outcomes are not
  treated as validation failures or retried automatically.

## Architecture

### 1. Generic agent prompt

`compileGovAgentInstructions` will compile behavior from each live skill, MCP
tool schema, and document policy instead of embedding PPID-specific aliases.
For every select field, the prompt exposes the canonical options and instructs
the model to map the citizen's ordinary language to the semantically equivalent
canonical value. The model must ask a focused question only when multiple
canonical choices remain plausible.

For every mutation with document policy, the prompt instructs the model to state
the document label, required/optional status, and allowed formats in familiar
terms on the first application response. The live MIME values remain visible as
the source of truth. The model renders them naturally (for example, PDF, JPEG,
PNG, or DOCX) rather than exposing a long MIME identifier to the citizen.

The generic prompt also defines an MCP validation loop:

1. Collect citizen data without demanding canonical tokens from the citizen.
2. Convert the understood meaning into the exact canonical tool arguments.
3. Prefer a relevant read-only validation tool when the published skill exposes
   one.
4. If MCP rejects the arguments, inspect its bounded validation feedback,
   correct representation-only errors autonomously, and call the validator
   again in the same turn.
5. Ask the citizen only when a correction would choose between different
   meanings or requires missing factual data.
6. Enter the mutation gate only after MCP preflight validation succeeds.

These instructions apply to every institution because they refer to live field,
tool, and document-policy metadata rather than PPID field names.

### 2. Institutional skills

The PPID skill remains responsible for domain workflow, not parsing. Its
`references/alur-layanan.md` will explicitly order the request flow as follows:

1. Announce KTP and optional ToR requirements with formats from the live MCP
   document policy.
2. Collect the ten request fields conversationally.
3. Interpret natural language and prepare exact canonical MCP values.
4. Call `ppid.validate_information_request`; on validation rejection, correct
   and retry using MCP feedback.
5. Prepare eligible attachments.
6. Enter consent, review, and confirmation.
7. Call `ppid.create_information_request` and report only the ticket returned by
   MCP.

`references/data-dan-tool.md` will state that MCP schemas are authoritative and
that validation errors are recoverable tool feedback. It will not include an
alias table or deterministic transformation instructions.

Other institutions can publish the same workflow pattern with their own
validator, mutation, fields, and documents. When no read-only validator exists,
the mutation MCP remains authoritative; a validation rejection is recoverable,
while an unknown mutation outcome is never retried automatically.

### 3. Platform submit tools

The generated `submit_*` tool is an approval wrapper, not a second business
validator. Its model-facing parameters preserve known property names and basic
JSON transport shapes needed by the Agents SDK, while omitting business
constraints such as enum membership, requiredness, email format, patterns,
minimum/maximum lengths, and numeric bounds. Platform-managed document and
idempotency fields remain hidden from the model and are injected after the
safety gate.

The Platform will remove:

- `SELECT_ALIASES`;
- `selectValueVariants`;
- `normalizeSelectValue`;
- `normalizeFieldValues`;
- field-level business validation in `validateFieldValues`;
- the numbered-list extractor and its direct gate path;
- automatic semantic attachment assignment performed as part of that direct
  path; and
- PPID-specific mappings embedded in the generic system prompt.

The normal Agents SDK tool call is the only path into the mutation gate. This
ensures the model, rather than a transcript parser, owns interpretation and tool
selection.

### 4. MCP validation ownership and feedback

MCP discovery still validates that a server publishes a syntactically valid,
bounded JSON schema. That protects the tool catalog; it does not validate a
citizen's business data.

At execution time, business arguments are sent to the selected MCP tool. The MCP
server validates them against its own input schema. MCP `InvalidParams`
responses and structured tool rejections that clearly represent input
validation are classified as recoverable validation failures. The Platform may
bound and sanitize the message, but it must preserve actionable field and
constraint information for the agent. It must not replace validation feedback
with a generic handoff.

The Platform gateway will continue to enforce:

- the tool was offered and remains active;
- the MCP connection and owning institution are active;
- read-versus-mutation effect classification matches discovery;
- a mutation has explicit confirmation;
- a mutation has a valid idempotency key; and
- attachment review is locked and unchanged.

It will not reject runtime arguments by re-evaluating the discovered business
schema before MCP receives them.

### 5. Retry and gate state

A validation failure is known to have produced no accepted mutation. It is not
an unknown outcome and must not trigger automatic handoff.

The submit tool returns the sanitized MCP validation feedback to the running
agent. The agent can revise arguments and call a validator or `submit_*` again.
When revised mutation arguments differ from the reviewed snapshot, the safety
gate deterministically invalidates review and confirmation while retaining
purpose-level consent. The citizen must review and confirm the revised payload
before another mutation call. This comparison protects consent integrity; it
does not interpret language or normalize values.

Transport failures after dispatch remain `unknown`. The Platform stops and
offers reconciliation or handoff, preserving the existing no-blind-retry rule
for mutations.

## Data flow

```text
Citizen natural language + attachments
              |
              v
Generic prompt + institutional skill + live schemas/policies
              |
              v
Agent chooses canonical arguments
              |
              v
Read-only MCP validator (when published)
       | invalid                 | valid
       v                         v
MCP feedback -> agent repair -> prepare attachments
                                  |
                                  v
                       consent -> review -> confirmation
                                  |
                                  v
                         mutation MCP validation
                         | invalid       | accepted
                         v               v
                agent repair +       real ticket
                renewed review
```

## Error handling

- `InvalidParams` or an explicit structured input-validation rejection:
  recoverable; return bounded actionable feedback to the agent.
- Missing citizen facts or ambiguous semantics: ask the citizen one focused
  question; do not invent data.
- Attachment policy mismatch: explain the accepted policy and request a valid
  file; attachment enforcement remains in the Platform.
- MCP unavailable, authentication failure, or rate limit: stop the automated
  flow and offer handoff according to the institutional skill.
- Mutation result unknown after dispatch: never retry automatically; reconcile
  or hand off.
- MCP success without a ticket: report success only as returned and do not
  invent a reference. The PPID acceptance flow requires a real ticket.

## Testing strategy

### Regression tests

- Prove the generic prompt includes semantic canonicalization, ambiguity, MCP
  retry, and first-response document-format behavior for non-PPID fixture names.
- Prove no PPID alias words are embedded in the generic prompt.
- Prove generated submit parameters do not enforce MCP business constraints and
  forward raw agent arguments unchanged.
- Prove the gatekeeper does not normalize or reject business values.
- Prove changing arguments after a reviewed validation failure invalidates
  review and confirmation.
- Prove MCP `InvalidParams` feedback reaches the agent as recoverable feedback,
  while unknown mutation outcomes still hand off.
- Prove numbered citizen input is handled through the model/tool path and no
  deterministic extractor remains.

### Integration tests

- Use the Agents SDK test model to exercise: invalid canonical value -> MCP
  validation feedback -> corrected value -> renewed review -> accepted
  mutation.
- Verify attachment preparation still binds the KTP and optional ToR through
  live document policy.
- Run platform unit tests, integration tests, typecheck, and relevant PPID MCP
  tests.

### Live end-to-end acceptance

Using the configured live model and local PPID stack:

1. Start a new conversation with `aku ingin buat permohonan informasi`.
2. Verify the first assistant response states KTP is required, ToR is optional,
   and presents PDF/JPEG/PNG/DOCX formats naturally from live policy.
3. Upload a valid KTP fixture and provide the ten numbered values, including
   `baca` as the natural acquisition answer.
4. Verify the agent itself calls MCP with `cara_memperoleh` set to
   `melihat_membaca`; no Platform normalizer or numbered parser may exist.
5. Complete consent, review, and confirmation.
6. Verify the final assistant response contains the exact ticket number returned
   by `ppid.create_information_request`.
7. Verify the stored PPID request contains the canonical value and the ticket is
   retrievable from the status tool.

## Acceptance criteria

The work is complete only when all of the following hold:

- No deterministic natural-language normalizer, alias dictionary, or numbered
  field parser remains in the Platform request flow.
- Generic prompts and published skills drive semantic interpretation and MCP
  validation retries.
- MCP is the only runtime authority for business-schema validation.
- Platform safety gates and attachment/idempotency protections remain enforced.
- The first live application response states document requirements and formats.
- The exact citizen example using `baca` succeeds without literal-option
  correction by the citizen.
- A real MCP-created ticket is displayed and can be looked up.

