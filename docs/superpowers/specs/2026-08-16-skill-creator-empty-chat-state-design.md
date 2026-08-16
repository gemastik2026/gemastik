# Skill Creator Empty Chat State Design

## Goal

Show a single instructional empty state when a Skill Creator session has no user-initiated conversation. Remove the technical session card and the synthetic opening AI message from the visible conversation.

## Behavior

- Starting a creator session remains an internal handshake. It must not add a visible `Workflow Creator aktif` card.
- The handshake must leave the creator ready and waiting for the administrator without adding the synthetic `Berikan instruksi bisnis untuk membuat atau memperbarui skill.` transcript message.
- While no visible transcript or activity exists, the activity stream shows only: `Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.`
- Submitting the first administrator message immediately hides the empty state and shows that message.
- AI replies and all business-relevant activity cards produced after the first message remain visible in timeline order.

## Implementation Boundaries

The runner will stop emitting the synthetic opening `admin_question`, while preserving the session handshake and its waiting state. The activity stream will treat the bootstrap-only `session_started` and `operation_completed` events as internal and exclude them from rendered timeline entries. Empty-state visibility will be derived from the remaining visible entries, not the raw timeline length.

No event contract or persistence schema changes are required. Existing activity event rendering remains unchanged.

## Error Handling

Session startup errors continue to use the existing error flow. Suppressing the successful handshake UI must not suppress error events or recovery actions.

## Testing

- A runner test will verify that an empty handshake reaches its existing completion state without emitting a synthetic `admin_question`.
- A component test will verify that a timeline containing only `session_started` displays the empty-state instruction and not the workflow card.
- A component test will verify that the empty state disappears once a real transcript entry exists, while later activity cards still render.
- Focused tests, type checking, and the relevant broader component/unit suite will be run before completion.
