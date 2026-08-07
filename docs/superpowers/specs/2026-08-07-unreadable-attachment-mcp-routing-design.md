# Unreadable Attachment Reading and MCP Routing

## Context

The platform already tracks two independent properties for a conversation attachment:

- `contextState` describes whether the attachment can be read by the model (`pending`, `ready`, `failed`, or `unavailable`).
- `transportReady` describes whether the original bytes are available for downstream service delivery.

MinerU failures and unsupported formats therefore do not necessarily make the original file undeliverable. The current model manifest exposes the state, but it does not give Gemma an explicit, reliable instruction for the `failed` and `unavailable` cases. The attachment read tool also has no defensive behavior for a model that selects an unreadable attachment.

## Goal

When a citizen asks Gemma to read, summarize, explain, or extract information from an attachment whose context is `failed` or `unavailable`, Gemma must clearly say that it cannot read that file format and must not invent content. The same attachment must remain eligible for MCP preparation and delivery when the citizen separately asks to use or send it in a supported service operation.

## Non-goals

- Changing MinerU, the LightRAG adapter, or parser status persistence.
- Changing the attachment upload, storage, or MCP transfer contracts.
- Detecting user intent with a new server-side natural-language classifier.
- Exposing raw MinerU failure codes to Gemma or the citizen.
- Changing behavior for native images or successfully parsed documents.

## Design

### 1. Server-generated attachment readability policy

Extend the trusted model input built by `buildTurnModelInput` with a server-generated policy derived from the existing attachment manifest. The policy must distinguish:

- `contextState: "pending"`: the document is still being parsed; the existing send/readiness behavior remains unchanged.
- `contextState: "ready"`: the model may use `read_turn_attachments` for document contents.
- `contextState: "failed"` or `"unavailable"`: the model must not claim to have read the content, must not summarize or extract facts from it, and must answer in Indonesian with the fixed safe message `Maaf, saya tidak bisa membaca file format tersebut.` when the citizen asks for its contents.

The policy may include the sanitized display name, detected MIME, opaque attachment ID, context state, and `transportReady`. It must not include object references, encryption material, checksums, or raw failure codes. The policy is trusted server metadata and remains separate from untrusted attachment content and citizen-controlled text.

The policy must also state that an unreadable attachment can still be used with `prepare_mcp_attachments` when the citizen asks to submit/send it and the live document policy has an exact matching field. This keeps model routing aware of the distinction between reading and transport.

### 2. Static agent instruction

Add a concise attachment-routing rule to the compiled Gov Agent instructions. This is defense in depth for model calls that include a manifest from a previous or current turn: `failed`/`unavailable` means unreadable content, not an unavailable original file. The rule must preserve the existing MCP approval, review, and confirmation flow and must not override the current native-image instructions.

### 3. Read-tool guard

Guard `read_turn_attachments` at execution time using the same `availableAttachments` snapshot used to build the agent. If the model requests an attachment with `contextState: "failed"` or `"unavailable"`, return a safe, explicit tool result that identifies the file as unreadable without exposing the internal failure code. Do not download the original or artifact in this path. Readable attachments continue through the existing dependency and citation flow.

The guard is not a transport guard. `prepare_mcp_attachments` continues to receive the complete attachment catalog, and `assertTurnAttachmentsSendable` continues to allow transport-ready attachments whose parse state is terminal (`ready`, `failed`, or `unavailable`). Pending parseable documents remain blocked by the existing readiness contract.

## Data flow

```text
attachment rows + artifact status
        |
        v
TurnAttachment { contextState, transportReady }
        |
        +--> buildTurnModelInput --> trusted manifest + readability policy --> Gemma
        |                                      |
        |                                      +--> read request --> guarded read tool
        |                                      |                       |
        |                                      |                       +--> safe refusal for failed/unavailable
        |                                      |                       +--> artifact read for ready
        |                                      |
        |                                      +--> send/use request --> prepare_mcp_attachments
        |                                                              |
        +--------------------------------------------------------------+--> MCP review/confirmation/delivery
```

## User-visible behavior

For an unreadable document:

- Citizen: “Tolong baca isi `arsip.zip`.”
- Gemma: “Maaf, saya tidak bisa membaca file format tersebut.”
- Gemma must not invent a summary, claim to have inspected the file, or reveal `MINERU_FAILED`/similar internal codes.

For the same attachment:

- Citizen: “Kirimkan file itu sebagai lampiran pengajuan.”
- Gemma may use `prepare_mcp_attachments` if the operation and field mapping are valid, then continue through the existing review and approval steps.

When a message contains both readable and unreadable attachments, Gemma may read only the readable ones and must explicitly limit any answer to those contents.

## Testing

Add focused unit coverage for:

1. `buildTurnModelInput` emits an unreadable-attachment policy for `failed` and `unavailable`, includes safe metadata, and omits internal storage/error fields.
2. The compiled agent instructions include the unreadable-versus-transport routing rule.
3. `read_turn_attachments` returns a safe refusal for unreadable attachments without invoking the read dependency.
4. `read_turn_attachments` continues to invoke the dependency for a `ready` document.
5. Existing attachment runtime coverage continues to prove terminal failed/unavailable attachments are sendable while pending documents are not.

The focused tests must be run through a red-green cycle before the production changes are finalized, followed by the platform typecheck, lint, and relevant full test suite.

## Security and compatibility

- No binary attachment bytes are added to the unreadable path.
- The model receives only sanitized server metadata and explicit routing instructions.
- Attachment IDs remain opaque UUIDs and are still validated by existing tool schemas and repository checks.
- MCP delivery remains subject to exact field policy, review-version locking, citizen approval, and the existing transfer adapter.
- Existing API, database, and worker contracts remain unchanged.
