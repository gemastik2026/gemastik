# Task 5 Report: Redesign application/objection collections and detail workflows

Date: 2026-08-15
Base commit: `92d7575`

## Summary

Implemented the PPID admin redesign for:

- `systems/ppid/web/src/pages/admin/AdminApplicationsPage.tsx`
- `systems/ppid/web/src/pages/admin/AdminObjectionsPage.tsx`
- `systems/ppid/web/src/pages/admin/AdminApplicationDetailPage.tsx`
- `systems/ppid/web/src/pages/admin/AdminObjectionDetailPage.tsx`

Preserved:

- Existing API endpoints and query strings
- Pagination and search behavior
- Detail links and back-link selection
- Download endpoints
- Approval/rejection/response payload shapes
- Indonesian labels and workflow copy

Updated the pages to use the redesign primitives:

- `CollectionShell`
- `PageHeader`
- `MetadataCard`
- `AdminStatusBadge`
- shadcn `Table`, `Card`, `Badge`, `Alert`, `Empty`, `Skeleton`, `Field`, `Dialog`, and `Spinner`

## Tests added/updated

Expanded regression coverage in:

- `systems/ppid/web/tests/admin-components.test.tsx`
- `systems/ppid/web/tests/route-redirects.test.tsx`

Coverage now includes:

- Queue/history status query values for applications and objections
- Search submission resetting page to `1`
- Desktop table plus mobile card rendering for collection pages
- Detail links and protected detail routes
- Application and objection back-link logic
- Download endpoint invocation
- Approve/reject/respond payload preservation
- Accessible invalid-state handling for decision dialogs

## Verification

Ran successfully in `systems/ppid/web`:

- `npm run test -- tests`
- `npm run lint`
- `npm run typecheck`

Raw-palette / forbidden-spacing audit:

- Targeted grep of the modified Task 5 files returned no matches for raw palette classes or `space-x` / `space-y`.
- Broader grep across `src/pages src/layouts src/components` still reports pre-existing matches in non-Task-5 files such as `src/components/RouteHelpers.tsx`, `src/components/ui/ErrorState.tsx`, and `src/components/ui/dialog.tsx`.

## Notes

- I did not modify API contracts or routing structure beyond adding route coverage in tests.
- I did not change `dialog.tsx` because the redesigned dialogs already use `DialogHeader`, `DialogTitle`, and `DialogDescription` correctly from the page layer.
