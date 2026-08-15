# PPID Full-Width Content After Sidebar Collapse

**Date:** 2026-08-15  
**Status:** Approved

## Objective

Make the PPID admin collection cards, including **Antrian Permohonan**, use the full width available inside the main shell when the sidebar is collapsed, while retaining a 24px desktop gutter and the existing mobile gutter.

## Root Cause

`systems/ppid/web/src/layouts/LayoutSidebar.tsx` applies `max-w-[1280px]` to both the sticky header wrapper and the outlet content wrapper. The `SidebarInset` already grows with the available flex space, but its child remains capped at 1280px after the sidebar is collapsed. The result is unused horizontal space beside the collection card.

## Chosen Design

Remove the fixed `max-w-[1280px]` constraint from both shell wrappers in `LayoutSidebar` and keep their existing full-width, minimum-width, and gutter classes:

- The header wrapper remains `w-full` with `px-4 md:px-6`.
- The outlet wrapper remains `min-w-0 flex-1` with `px-4 md:px-6`.
- Collection pages continue to own their card/table/mobile responsive behavior; no page-level API or data-flow changes are needed.

Using the same full-width rule for the header and outlet keeps the breadcrumb aligned with the expanded collection surface. The behavior is consistent whether the sidebar is expanded or collapsed; the content simply uses all space offered by the shell.

## Alternatives Considered

1. **State-dependent max width:** preserve 1280px when expanded and remove it only when collapsed. This couples the content shell to sidebar state and causes a large layout jump when toggling.
2. **Collection-only breakout:** widen only the queue card. This creates a special case and misaligns the card with shared shell chrome and other admin pages.

The selected approach is the smallest change that directly satisfies the requested full-width behavior and preserves alignment.

## Scope

Included:

- Update the shared PPID admin shell wrappers.
- Update the shell contract test to assert full-width layout with responsive gutters.
- Verify the queue route at desktop and mobile widths.

Excluded:

- Changes to sidebar state management or persistence.
- Changes to table columns, search, pagination, API requests, or workflow actions.
- Changes to the PPID design tokens or page-specific card components.

## Acceptance Criteria

1. On a desktop viewport, the main content wrapper has no `max-w-[1280px]` cap.
2. The queue card fills the available main area with `px-4 md:px-6` shell gutters.
3. The header breadcrumb uses the same horizontal alignment as the queue card.
4. Mobile layout retains the existing fluid width and 16px gutter.
5. Existing PPID tests, lint, typecheck, and production build remain passing.
6. No relevant browser console errors or unintended horizontal overflow are introduced.
