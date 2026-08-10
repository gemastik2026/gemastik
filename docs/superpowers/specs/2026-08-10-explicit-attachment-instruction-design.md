# Require Explicit Instructions for Chat Attachments

## Context

The Gov-Agent composer currently allows a ready attachment to be sent while
the text field is empty. In that case, `GovAgentDialog` manufactures the user
message `Tolong baca dan jelaskan dokumen yang saya lampirkan.`. This makes an
upload without an instruction behave as an implicit document-reading request.

The desired behavior is for an upload to remain in the composer until the
citizen supplies an explicit instruction.

## Goal

When one or more images or documents are uploaded without text, the attachment
must remain in the composer and no turn may be sent. The Send button must stay
disabled until the citizen enters an instruction. Once text is entered, the
original trimmed instruction and all ready attachment IDs are sent together.

## Non-goals

- Changing upload, finalization, parsing, storage, or attachment readiness
  behavior.
- Changing the server turn contract or adding a server-side intent classifier.
- Changing the MCP review, consent, confirmation, or delivery flow.
- Changing behavior for topic cards or other non-attachment prompts.

## Design

### Composer send gate

Keep the existing attachment readiness checks and add an explicit text
requirement to `canSend`:

```text
draft.trim().length > 0
AND no attachment blocks sending
```

The presence of ready attachment IDs alone must not make the composer
sendable. Existing upload states other than `ready`, and
`contextStatus: "pending"`, continue to block sending as they do today. A
terminal context failure remains sendable when the upload itself is ready,
matching the existing attachment contract.

### Submission behavior

`submitDraft` must use only `draft.trim()` as the message. It must return
without calling `onSend` when the trimmed draft is empty. The fallback
document-reading sentence is removed entirely. With explicit text,
`onSend(trimmedText, readyAttachmentIds)` remains unchanged, and the draft is
cleared after submission.

### Data flow

```text
file picker
    |
    v
attachment state in composer
    |
    +--> ready attachment only, no text --> Send disabled; no turn
    |
    +--> ready attachment + explicit text --> send exact text + attachment IDs
```

No provider, API, database, worker, or model-prompt changes are required.

## Error handling and compatibility

The UI prevents the invalid attachment-only submission before it reaches the
existing turn API, whose message contract already requires non-empty text.
Keyboard submission and button submission use the same guard. Explicit text
continues to work with zero, one, or multiple ready attachments. Existing
blocking attachment behavior remains intact.

## Testing

Update the component coverage to prove:

1. A ready document with an empty composer keeps Send disabled and does not
   call `onSend`.
2. A ready document plus explicit text sends the trimmed text and its ready
   attachment ID.
3. The old fallback sentence is no longer produced by the composer.
4. Existing attachment readiness tests continue to pass, especially the rule
   that a pending parseable attachment blocks sending.

Run the focused component tests first in a red-green cycle, then the platform
typecheck, lint, and relevant component test suite.

## Scope

Implementation is limited to `systems/platform/web/components/gov-agent/dialog.tsx`
and its focused component tests, unless verification exposes an existing test
fixture that must be updated to express the new explicit-instruction contract.
