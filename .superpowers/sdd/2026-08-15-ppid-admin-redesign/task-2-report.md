# Task 2 Report — Remove public PPID routes and make root session-aware

Date: 2026-08-15
Commit base: `b8fb708`

## Scope completed

- Reworked `systems/ppid/web/src/main.tsx` so `/` resolves by session state and no public page tree remains in the client router.
- Preserved protected admin routing and legacy admin redirects.
- Kept login destination state preservation in `ProtectedRoute`.
- Replaced protected-route loading markup with a shared semantic loading state using `Spinner`, `role="status"`, and muted token text.
- Added focused route tests for root and former public-path redirects.
- Deleted the public layout and public page modules listed in the brief.

## TDD notes

1. Added `systems/ppid/web/tests/route-redirects.test.tsx`.
2. First red run:

   - Command: `npm run test -- tests/route-redirects.test.tsx`
   - Result: failed before executing assertions because `src/main.tsx` mounted `ReactDOM.createRoot(...)` at import time with no DOM root in the test environment.

3. Refactored `main.tsx` to export route content cleanly and only mount when `#root` exists.
4. Re-ran the focused test and observed route-level behavior was the remaining target; isolated route tests from dashboard shell internals with minimal module mocks.
5. Final focused route test passed.

## Verification

- `npm run test -- tests/route-redirects.test.tsx`
  - Passed: 1 file, 3 tests
- `npm run typecheck`
  - Passed
- `npm run lint`
  - Failed due to a pre-existing unrelated lint error in `systems/ppid/web/src/components/ui/badge.tsx:48`
  - Error: `react-refresh/only-export-components`

## Files changed

- Modified: `systems/ppid/web/src/main.tsx`
- Modified: `systems/ppid/web/src/components/ProtectedRoute.tsx`
- Added: `systems/ppid/web/tests/route-redirects.test.tsx`
- Deleted: `systems/ppid/web/src/layouts/PublicLayout.tsx`
- Deleted: `systems/ppid/web/src/pages/public/HomePage.tsx`
- Deleted: `systems/ppid/web/src/pages/public/ApplicationFormPage.tsx`
- Deleted: `systems/ppid/web/src/pages/public/ObjectionFormPage.tsx`
- Deleted: `systems/ppid/web/src/pages/public/ApplicationArchivePage.tsx`
- Deleted: `systems/ppid/web/src/pages/public/StatusCheckPage.tsx`

## Notes / concerns

- The login page still contains a “Kembali ke Beranda” link that now lands on `/`, which immediately resolves back to `/admin/login` for unauthenticated users. I left this unchanged because the brief scoped this task to route cleanup rather than login-page copy/layout changes.
- The workspace already has an unrelated lint failure in `src/components/ui/badge.tsx`, so the task-specific code is type-safe and test-verified, but the repo is not fully lint-clean at this commit.

## Review follow-up — remove misleading login CTA

- Review request: remove the login page’s “Kembali ke Beranda” link because `/` is now session-aware and loops unauthenticated visitors back to `/admin/login`.
- Scope kept intentionally small: removed only the misleading CTA from `systems/ppid/web/src/pages/loginPage.tsx`; no auth logic, submit flow, redirects, or alternative destination were added.

### Follow-up TDD note

1. Extended `systems/ppid/web/tests/route-redirects.test.tsx` with:
   - `it("does not show a misleading public return link on the login page", ...)`
2. Red run:
   - Command: `npm run test -- tests/route-redirects.test.tsx`
   - Result: failed as expected because the login page still rendered a link named “Kembali ke Beranda” pointing to `/`.
3. Removed the CTA and its now-unused icon/router imports from `loginPage.tsx`.
4. Re-ran verification successfully.

### Follow-up verification

- `npm run test -- tests/route-redirects.test.tsx`
  - Passed: 1 file, 4 tests
- `npm run typecheck`
  - Passed

### Updated concern state

- The misleading public CTA concern is resolved by this follow-up fix.
- The unrelated pre-existing lint error in `systems/ppid/web/src/components/ui/badge.tsx:48` still remains outside this review-fix scope.
