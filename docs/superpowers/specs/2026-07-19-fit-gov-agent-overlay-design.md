# Fit Gov-Agent Overlay Design

## Goal

Make the Gov-Agent overlay show its complete initial interface without requiring vertical scrolling. The header, welcome section, all six service topics, composer, and security footer must remain visible together across supported desktop, short-laptop, and mobile viewports.

Once a conversation starts, only the message history may scroll internally as messages accumulate. The overlay itself and its main content body must not become vertically scrollable.

## Current Constraint

The dialog currently combines a viewport-relative height with a fixed `650px` minimum height, while its body uses `overflow-y: auto`. On a short viewport, the minimum height can exceed the available safe area. On other viewport sizes, the fixed minimum heights, padding, and topic-card dimensions can make the dialog body scroll even before a conversation begins.

## Chosen Approach

Use an adaptive layout driven by both viewport width and viewport height. Keep the existing visual hierarchy and content, but allow vertical spacing, welcome height, mascot size, topic-card height, and internal gaps to become denser on short screens.

The dialog will:

- fit inside `100dvh` with a consistent safe margin;
- remove the desktop fixed minimum height that can exceed a short viewport;
- keep the header and footer as non-scrolling flex items;
- make the main body a bounded, non-scrolling layout;
- keep the welcome section and six topic cards visible in the initial state;
- keep the composer visible at the bottom of the body; and
- constrain the conversation message list to its own scrollable area after messages appear.

This avoids scaling the complete interface, which would reduce text and control sizes, and avoids hiding content, which would conflict with the requirement that the entire initial interface remain visible.

## Responsive Behavior

### Standard desktop

The current spacious presentation remains the baseline. The dialog continues to appear centered with the established maximum width and rounded container. Existing typography, three-column topic grid, mascot treatment, and visual styling remain intact.

### Short desktop and laptop viewports

Height-based media queries compact vertical padding, the welcome area, mascot footprint, topic cards, and inter-section gaps. The dialog remains centered and never exceeds the viewport safe area. All initial sections remain visible without scrolling at a representative 1366 × 768 viewport.

### Mobile

The existing width-based adaptations remain: a two-column topic grid, compact topic cards, reduced padding, and the smallest-screen mascot rule. Height-aware sizing will ensure the initial interface fits within a representative 390 × 844 viewport without vertical or horizontal page overflow.

## Conversation Behavior

The initial state reserves space for the composer instead of relying on a sticky control inside a scrolling body. When the first message is sent, the conversation section appears in the available bounded region. Its message list uses internal vertical scrolling and automatically brings the newest message into view. The welcome, topics, composer, and footer do not become part of that scroll area.

Message submission, simulated replies, topic selection, focus trapping, Escape handling, focus restoration, backdrop closing, and body scroll locking remain unchanged.

## Accessibility

The solution will not use whole-dialog scaling. Existing readable font sizes, focus indicators, semantic sections, accessible labels, and keyboard behavior remain unchanged. Compact rules may reduce spacing and artwork dimensions, but interactive controls will retain practical touch targets.

## Verification

Automated browser checks will verify that:

1. At 1440 × 1000, 1366 × 768, and 390 × 844, the dialog stays within the viewport.
2. In the initial state, the dialog body has no vertical overflow and the header, welcome section, all six topics, composer, and footer are visible.
3. The document does not gain horizontal overflow.
4. After enough messages are present, the message history can scroll internally while the composer and footer remain visible.
5. Existing Gov-Agent interaction and component tests continue to pass.

## Out of Scope

- Changing overlay copy, service topics, icons, colors, or general visual identity.
- Removing or collapsing any initial overlay section.
- Changing Gov-Agent response logic or message timing.
- Redesigning the floating assistant or the hero chat entry.
