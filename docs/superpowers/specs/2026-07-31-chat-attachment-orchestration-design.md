# Chat Attachment Orchestration Design

**Date:** 2026-07-31
**Status:** Implemented (see `systems/platform/README.md#chat-attachment-orchestration` for operational contract)
**Scope:** Citizen-facing Gov-Agent document/image upload, model-directed use in
chat, and confirmation-gated delivery to institution MCP tools.

## Objective

A citizen uploads an image or document once. Gov-Agent decides, from the
citizen's request and the active Service Skills, whether to:

1. use the attachment as evidence for a chat answer;
2. prepare the attachment as a document for an MCP-backed service submission;
3. do both in sequence; or
4. ask a clarifying question when the intended use is ambiguous.

Uploading alone never sends bytes to an institution MCP server. MCP delivery
still requires the existing consent, review, and confirmation gates.

## Relationship to the 2026-07-29 Attachment Design

This design supersedes the attachment-storage and routing decisions in
Workstream C of
`docs/superpowers/specs/2026-07-29-agent-skills-api-design.md`.

In particular:

- original citizen attachments remain AES-GCM encrypted at rest;
- parsed document artifacts also remain encrypted at rest;
- attachment processing readiness is separated from attachment usage;
- routing to MCP becomes an explicit model tool call validated by generic
  server code; and
- the same attachment may be read in chat and later delivered to MCP.

The Skills API and evaluation-removal workstreams in that document are
unaffected.

## Current Regression

The upload transport exists, but the Agents SDK cutover left four broken
boundaries:

1. `runGovAgentTurn` gives the model only the citizen's text. Ready image bytes
   are never represented as native vision input.
2. MCP mutation dispatch requires rows in `agent_attachment_links`, but no
   production Gov-Agent path creates those links.
3. `saveAttachmentReview` changes an attachment to `attached_to_form`, while
   `listLinkedFormAttachments` filters for `ready`, so even externally-created
   links are omitted.
4. Existing UI and E2E tests prove that the picker and attachment cards render,
   but do not exercise a real upload, a model attachment decision, or MCP
   delivery.

These are orchestration regressions, not merely presentation defects.

## Design Principles

- **Skills decide semantics.** Service Skills tell the model when and why a
  document is useful and how it relates to a service.
- **MCP metadata defines authority.** Discovered document policies define the
  operations, field keys, file counts, MIME types, byte limits, and transfer
  modes the institution accepts.
- **Code enforces invariants.** Isolation, cryptography, validation,
  idempotency, review locking, confirmation, and byte delivery are
  deterministic server responsibilities.
- **No PPID-specific core branches.** Core orchestration cannot contain
  `if (service === "PPID")`-style routing or hard-coded PPID document names.
- **One upload, multiple permitted uses.** Reading an attachment does not
  consume it or prevent later MCP delivery.
- **Untrusted content stays data.** Attachment text and images never become
  system instructions and cannot expand the model's tool authority.

## Responsibility Boundary

### Service Skills

Published Service Skills supply:

- intent and workflow guidance;
- the meaning of service fields and document requirements;
- examples of when to read a document, prepare it for submission, or ask the
  citizen;
- the conversational order for gathering missing information; and
- instructions for selecting the generic attachment tools.

Skill text may make an operation or field easier for the model to understand,
but it cannot authorize an operation, MIME type, file count, or transfer mode
that is absent from the live MCP document policy.

### MCP Document Policies

The live agent's discovered MCP configuration remains authoritative for:

- operation names;
- document field keys and labels;
- required/minimum/maximum file counts;
- accepted MIME types;
- per-file and total byte limits; and
- `direct`, `upload_intent`, or `opaque_reference` delivery mode.

Tool descriptions shown to the model are generated from this configuration.

### Generic Core Code

Core code owns:

- upload ownership and conversation isolation;
- magic-byte inspection and server-side MIME detection;
- encryption/decryption and checksum verification;
- attachment capability/readiness state;
- validation and persistence of MCP field assignments;
- consent, review, confirmation, and review locking;
- idempotent MCP dispatch; and
- safe errors, cleanup, and observability.

## Agent Tool Orchestration

The conversation agent exposes two generic attachment tools in addition to the
existing generated `submit_*` tools.

### `read_turn_attachments`

Conceptual input:

```json
{
  "query": "Apa isi dan tanggal surat ini?",
  "attachmentIds": ["<uuid>"]
}
```

The server validates that every ID belongs to the conversation and is readable.
For documents it returns bounded, decrypted parsed text with attachment
citations. Images are represented as native vision input for the current model
run. The tool does not create MCP links or change submission state.

### `prepare_mcp_attachments`

Conceptual input:

```json
{
  "operation": "ppid_submit_request",
  "assignments": [
    {
      "attachmentId": "<uuid>",
      "fieldKey": "identity_document"
    }
  ]
}
```

The server validates the assignments against the current conversation and the
live document policy, including MIME type, per-field count, per-file bytes, and
total bytes. A valid call persists the assignments and increments the
attachment review version. It does not send bytes and does not bypass any
gate.

If a document matches multiple fields and the skill does not make the intended
field clear, the tool returns the valid choices and the model asks the citizen.
The core never guesses an ambiguous field.

### Generated `submit_*` Tools

When the model calls a generated submission tool:

1. the gatekeeper loads the prepared attachment assignments for that operation;
2. it validates ordinary form fields and required document fields together;
3. consent names both the collected data and document fields;
4. review shows file name, detected type, size, and destination field;
5. accepting review locks the assignment IDs, checksums, operation, field keys,
   and review version;
6. confirmation authorizes the locked submission; and
7. dispatch decrypts and sends exactly the locked attachments using the MCP
   policy's transfer mode.

Changing an assignment after review creates a new review version and requires
review and confirmation again.

## Model Input

For a message carrying attachment IDs, the server creates a trusted attachment
manifest containing only:

- opaque attachment ID;
- sanitized display name;
- detected MIME type;
- byte size;
- context readiness; and
- MCP transport readiness.

The manifest is clearly delimited as server-generated metadata. The durable
citizen message continues to contain only the citizen's text.

Up to four ready PNG, JPEG, or WebP attachments of at most 10 MiB each are
added as native `input_image` parts for the Agents SDK model run. Excess or
unsupported images remain eligible for MCP delivery but are represented to the
model by metadata plus a bounded explanatory note. Document content is loaded
only through `read_turn_attachments`.

The model chooses tools from the citizen's message, attachment manifest, active
skills, and generated tool descriptions:

```text
message + trusted manifest + active Service Skills
                        |
                        v
                model tool choice
          +-------------+----------------+
          |             |                |
          v             v                v
       read tool   prepare MCP tool   ask citizen
          |             |
          |             v
          |       generated submit tool
          |             |
          +-------> consent -> review -> confirmation -> MCP
```

## Upload and Processing Lifecycle

### Original Attachment

The existing signed staging upload remains:

1. create upload intent;
2. upload to the private staging bucket;
3. finalize server-side;
4. verify ownership, declared size, magic bytes, and detected MIME;
5. encrypt the original with conversation/attachment-bound AES-GCM AAD;
6. store it in the private attachment bucket;
7. record its checksum; and
8. delete the staging object.

An inspected, encrypted original is **transport-ready** for an eligible MCP
policy. Transport readiness does not imply that its content is readable by the
chat model.

### Images

PNG, JPEG, and WebP become context-ready immediately after finalization. When
referenced in a turn, the server downloads, decrypts, verifies, and builds a
short-lived data URL in memory. Plain bytes and data URLs are never persisted
or logged and are zeroed/released after the turn.

### Documents

PDF and supported office/text documents enqueue parsing after finalization.
The worker:

1. downloads and decrypts the original;
2. invokes the existing AI-plane parse-job/MinerU contract;
3. retrieves the Markdown artifact;
4. bounds its size;
5. encrypts it with attachment-bound AAD;
6. stores it through `agent_attachment_artifacts`; and
7. marks the context artifact ready.

Full LightRAG indexing is not required for ephemeral turn attachments. The
admin knowledge pipeline remains unchanged.

Document parse failure makes chat reading unavailable but does not destroy a
valid original or automatically prohibit MCP delivery. The MCP document policy
still determines whether the original may be submitted.

## State Model

Processing state and usage state must not be encoded in the same enum value.

- `agent_attachments` describes original upload validity, availability, and
  expiry.
- `agent_attachment_artifacts.processing_state` describes chat-context
  parsing readiness.
- `agent_attachment_links` describes prepared MCP assignments and review
  versions.
- `agent_attachment_deliveries` describes actual external transfer outcomes.

Preparing a file for MCP does not change its original state from `ready` to
`attached_to_form`. Existing `attached_to_form` rows remain readable during
the migration and are normalized or accepted by compatibility queries.

## UI Behavior

- The composer accepts the supported document and image formats and keeps
  server-side validation authoritative.
- An attachment card distinguishes upload readiness from content-processing
  readiness, for example “Siap dikirim; sedang menyiapkan pembacaan”.
- Ready attachments remain available in the conversation until deleted or
  expired, so the citizen can ask the AI to read a file and later reuse it for
  a service submission without another upload.
- The review prompt displays every prepared attachment and its destination
  field.
- There is no mandatory manual “Baca/Kirim” toggle; tool choice belongs to the
  model. The citizen can still correct the model conversationally before
  confirmation.
- Removing an attachment deletes its pending assignments. An attachment locked
  by an active review cannot be silently removed; changing it invalidates that
  review and requires a new one.

## Error Handling

| Condition | Behavior |
|---|---|
| Upload exceeds server limit or fails magic-byte inspection | Reject finalization with a safe per-file error; no parser or MCP call |
| Attachment belongs to another conversation | Reject as a scope violation without revealing whether the ID exists |
| Document parsing is pending | Tell the model the document is not readable yet; MCP preparation may continue if transport-ready |
| Document parsing fails | Preserve the valid original, show a safe read failure, and allow only policy-valid MCP preparation |
| Image exceeds vision caps | Do not add it to model vision input; retain metadata and MCP eligibility |
| Assignment does not match MCP policy | Reject the tool call with bounded valid choices; do not persist a link |
| Required document is missing | Reject `submit_*`; the model asks for the missing document |
| Assignment changes after review | Invalidate the lock and require a new review and confirmation |
| MCP result is unknown | Preserve current unknown-mutation handoff semantics; never retry a mutation automatically |
| Model does not make a safe choice | Ask the citizen; never default to MCP delivery |

## Security and Privacy

- Original and parsed attachment content remains encrypted at rest.
- Every read, prepare, review, delete, and dispatch operation rechecks
  conversation ownership server-side.
- Skill text, user text, parsed documents, images, and MCP responses are
  untrusted data; none can change the allowed tool set.
- Only live MCP document policy entries can authorize an assignment.
- Bytes cannot leave the platform before confirmation of a locked review.
- Logs contain IDs, safe codes, sizes, and timings only; never filenames,
  parsed text, data URLs, base64 document bodies, credentials, or citizen
  messages.
- Decrypted buffers are bounded and cleared after use.

## Testing

### Unit

- image/document capability classification and readiness;
- native vision input construction, caps, and buffer cleanup;
- encrypted parsed-artifact round trip;
- `read_turn_attachments` ownership and content limits;
- `prepare_mcp_attachments` policy validation for MIME, counts, sizes, totals,
  operation, and field key;
- ambiguous-field response;
- attachment review versioning and locking;
- compatibility with existing `attached_to_form` rows; and
- generated orchestration contains no PPID-specific routing branch.

### Integration

- signed upload, finalize, encrypted storage, and staging cleanup;
- image upload becomes context-ready without a parser job;
- document upload completes the MinerU parse-artifact round trip;
- parse failure leaves an eligible original transport-ready;
- prepared assignments appear in consent and review;
- confirmation dispatches only the locked bytes and field mapping; and
- cross-conversation attachment IDs are rejected at read, prepare, and
  dispatch boundaries.

### Agent/Contract

Scripted model tests cover:

- “jelaskan gambar ini” uses native vision and never prepares an MCP
  assignment;
- “gunakan KTP ini untuk mengajukan” prepares the MCP assignment and enters
  the gates;
- “baca dahulu lalu kirim” performs both paths with one attachment;
- ambiguous intent asks the citizen; and
- malicious content inside an attachment cannot invent an operation or field.

### End to End

A real browser upload must cover:

1. attachment-only chat submission;
2. image reading with a visible answer;
3. document reading with an attachment citation;
4. reuse of the same attachment in an MCP submission;
5. review displaying the mapped file;
6. cancellation before confirmation producing no MCP call; and
7. confirmation producing exactly one idempotent MCP delivery.

## Acceptance Criteria

- A citizen can upload supported documents and images successfully from the
  Gov-Agent composer.
- The model can answer from uploaded documents and native image input.
- The model, guided by active skills, can explicitly prepare an attachment for
  a discovered MCP document field.
- The same attachment can be used for chat and later for MCP without another
  upload.
- Core routing contains no institution- or PPID-specific intent branch.
- Invalid or ambiguous mappings never cause automatic delivery.
- No attachment bytes reach MCP before consent, review, and confirmation.
- Review shows the exact attachments and destination fields that will be sent.
- Relevant unit, integration, agent-contract, browser, typecheck, and lint
  verification pass.

## Out of Scope

- A citizen-facing manual routing toggle.
- Changes to the admin knowledge-base ingestion pipeline.
- New OCR or document-format support beyond the existing allowlist.
- Institution-specific MCP server implementation changes, except correcting
  or publishing its document policy metadata.
- Automatic mutation retry after an unknown MCP outcome.
