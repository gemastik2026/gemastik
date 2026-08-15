# Task 3 Report — PPID admin shell primitives

Date: 2026-08-15
Commit base: `df14c4e`

## Scope completed

- Added shared admin presentation primitives:
  - `PageHeader`
  - `AdminStatusBadge`
  - `CollectionShell`
  - `MetadataCard`
- Replaced the legacy `StatusBadge` implementation with the new shared admin badge API while preserving the existing default import path for current pages.
- Refactored `LayoutSidebar` to use the PPID semantic shell surface and a centered `1280px` content wrapper.
- Refactored `app-sidebar` to remove raw Slate/Blue overrides in favor of semantic sidebar tokens while preserving the existing navigation URLs, grouping, and footer logout menu.
- Fixed the known `react-refresh/only-export-components` lint error in `src/components/ui/badge.tsx` because this task touched the badge path directly.
- Added focused regression coverage for shared admin shell behavior.

## TDD notes

1. Added `systems/ppid/web/tests/admin-components.test.tsx`.
2. First red run:
   - Command: `npm run test -- tests/admin-components.test.tsx`
   - Result: failed as expected because the new `@/components/admin/*` modules did not exist yet.
3. Implemented the minimal shared shell primitives and sidebar refactor needed to satisfy the brief.
4. Re-ran the focused suite and adjusted one metadata assertion to verify the composed `card-content` wrapper rather than the nested child element itself.
5. Final focused suite passed.

## Verification

- `npm run test -- tests/admin-components.test.tsx`
  - Passed: 1 file, 6 tests
- `npm run lint`
  - Passed
- `npm run typecheck`
  - Passed

## Files changed

- Modified: `systems/ppid/web/src/layouts/LayoutSidebar.tsx`
- Modified: `systems/ppid/web/src/components/app-sidebar.tsx`
- Modified: `systems/ppid/web/src/components/StatusBadge.tsx`
- Modified: `systems/ppid/web/src/components/ui/badge.tsx`
- Added: `systems/ppid/web/src/components/admin/page-header.tsx`
- Added: `systems/ppid/web/src/components/admin/status-badge.tsx`
- Added: `systems/ppid/web/src/components/admin/collection-shell.tsx`
- Added: `systems/ppid/web/src/components/admin/metadata-card.tsx`
- Added: `systems/ppid/web/tests/admin-components.test.tsx`

## Notes / concerns

- The new shared primitives are intentionally introduced without refactoring the dashboard, list, or detail pages yet; those consumers still need to be migrated in the later redesign tasks.
- `CollectionShell` currently accepts caller-provided empty and pagination nodes so Task 4/5 can plug in existing list logic without changing query behavior.

## Review fix follow-up — 2026-08-15

Status: completed

Summary:
- Added the missing `px-4 md:px-6` shell gutters to the shared 1280px content wrapper in `LayoutSidebar`.
- Replaced oversized `rounded-lg` and `rounded-xl` interactive control radii in `app-sidebar` with the semantic default control radius.
- Removed the raw rejected-badge color override from `status-badge.tsx` and switched the shared destructive badge styling to a semantic `destructive-foreground` token.
- Strengthened `admin-components.test.tsx` to verify the full status-to-variant matrix plus shell gutter and control-radius expectations.

Commands run and outputs:
- Command: `cd /home/faishal/gemastik/systems/ppid/web && npm run test -- tests/admin-components.test.tsx`
  - Result: passed (`1 passed`, `8 tests`).
- Command: `cd /home/faishal/gemastik/systems/ppid/web && npm run lint`
  - Result: passed.
- Command: `cd /home/faishal/gemastik/systems/ppid/web && npm run typecheck`
  - Result: passed.

Notes:
- Page consumers remain intentionally unchanged; this follow-up only corrects the shell primitives and their focused regression coverage.
