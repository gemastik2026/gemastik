# Audit Desktop Layout Design

## Goal

Make the workspace audit page fit the available desktop viewport so the management header and audit table are not clipped horizontally.

## Root cause

`SidebarProvider` lays out the desktop sidebar gap and `SidebarInset` as flex siblings. `SidebarInset` currently has `w-full flex-1` but no `min-w-0`, so its intrinsic content width can prevent it from shrinking after the sidebar gap is accounted for. On a 1440px viewport the rendered main area is 1389px wide at x=256, extending to x=1645; the document therefore overflows horizontally and the right side of the audit page is clipped.

Adding `min-w-0` to the shared `SidebarInset` primitive allows the flex item to shrink to the remaining width. The audit table keeps its existing internal `overflow-x-auto` behavior for genuinely wide tabular content.

## Scope

- Modify `systems/platform/web/components/ui/sidebar.tsx` so `SidebarInset` can shrink inside `SidebarProvider`.
- Add a regression test for the shared primitive's required `min-w-0` class.
- Validate `/workspace/pemkab-bojonegoro/audit` at desktop width, including document width, header fitting, table rendering, and console health.
- Do not change audit data, filters, responsive card behavior, or sidebar dimensions.

## Alternatives considered

1. Add `min-w-0` directly to `SidebarInset` (selected): smallest root-cause fix and benefits every management page using the primitive.
2. Add a scoped CSS override under `.management-theme`: same behavior, but the layout contract is less visible at the component boundary.
3. Rework the sidebar flex sizing with `basis-0`/`w-auto`: broader change with no benefit for this defect.

## Acceptance criteria

- At a 1440px desktop viewport, `document.documentElement.scrollWidth` equals the viewport width.
- The main management area ends at the viewport's right edge rather than beyond it.
- The account menu and audit table remain visible within the viewport.
- Existing narrow-screen behavior remains unchanged.
- Relevant tests, lint, typecheck, and rendered browser validation pass.
