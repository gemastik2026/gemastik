# Center Gov-Agent Content Design

## Goal

Improve the Gov-Agent overlay composition by vertically centering the welcome and service-topic content, fixing the character counter placement, and removing the security footer.

## Initial Overlay Layout

The dialog container remains centered in the viewport. Its header stays fixed at the top, and the composer remains available below the main content.

The welcome section and the six service-topic cards will be grouped into a single main-content region. In the initial state, that region will consume the available space above the composer and center its contents vertically. This keeps the welcome copy, mascot, and topic cards visually balanced instead of anchoring them to the top of a tall overlay.

The existing responsive compaction rules remain in place. On short and mobile viewports, content must still fit within the dialog without introducing body-level scrolling or hiding service topics.

## Conversation Layout

When a conversation exists or Gov-Agent is typing, the layout will continue to allocate bounded space to the conversation. The message history remains the only internally scrollable region, while the composer stays visible.

The centered initial-content treatment must not reduce the usable conversation area or change message submission, topic selection, focus behavior, Escape handling, backdrop closing, or body scroll locking.

## Character Counter

The `0/500` character counter will move below the composer field and align to its right edge. The composer will reserve explicit vertical space for the counter so it does not overlap or become clipped by the field border. The counter continues to update from the current draft length and remains associated visually with the text field.

## Footer Removal

The security footer containing the lock icon and the text “Percakapan aman dan data Anda dilindungi.” will be removed entirely from the dialog markup. Its CSS rules and unused icon import will also be removed. The reclaimed space becomes available to the main overlay layout.

## Implementation Direction

Introduce a focused wrapper around the welcome and topic sections rather than centering the entire dialog body. Centering the entire body would also move the composer, while spacer-only CSS would be fragile across viewport heights.

The wrapper will use the existing flex layout to center the initial content. Conversation-state styling will allow the content and message region to share the bounded body area without making the body itself scrollable.

## Accessibility

Existing dialog semantics, headings, labels, focus trap, initial focus, and keyboard controls remain unchanged. Removing the informational footer does not remove an interactive control or required status announcement. The character counter remains readable and must not obstruct the input or attachment button.

## Verification

Automated component and browser tests will verify that:

1. The initial welcome-and-topics group is vertically centered within its available region.
2. All six topic cards and the composer remain visible at supported desktop, short-laptop, and mobile viewports.
3. The character counter is below the field, right-aligned, and not clipped or overlapping the field border.
4. The security footer and its copy are absent.
5. Conversation messages still scroll internally while the composer remains visible.
6. Existing Gov-Agent interactions and accessibility behavior continue to pass.

## Out of Scope

- Changing overlay copy other than removing the security footer.
- Changing topic cards, icons, colors, mascot artwork, or Gov-Agent response logic.
- Redesigning the floating assistant or hero chat entry.
