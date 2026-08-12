# Workspace Single-Institution Management Design

## Goal

Remove the institution selector from the workspace management shell and preserve a strict authorization boundary: an Institution Admin can manage only the active institution membership verified for the requested workspace, while a Platform Admin retains cross-institution management through `/platform`.

## Context

The workspace sidebar currently renders `WorkspaceSwitcher` when an account has multiple active institution memberships. Selecting an option navigates to another `/workspace/[institutionSlug]` route. The workspace pages and server actions already authorize the route slug with `requireInstitutionAdmin` or `requireInstitutionManagementContext`, and resource services derive the institution scope from that verified server-side context.

The selector is therefore navigation between memberships, not the security boundary. Removing it simplifies the workspace experience without weakening tenant isolation.

## Design

### Workspace shell

- Remove `WorkspaceSwitcher` from `AdminShell`.
- Remove the `workspaces` prop and its `WorkspaceOption[]` plumbing from `AdminShell`.
- Stop deriving and passing all active memberships from the workspace layout.
- Keep the current institution's logo and name in the sidebar as a read-only identity marker.
- Keep workspace navigation rooted at `/workspace/[institutionSlug]` so existing routes and deep links remain stable.
- Remove the unused `WorkspaceSwitcher` component after all references are gone.

### Authorization and tenant scope

- Keep the route slug as an untrusted routing value.
- Continue resolving the signed-in actor and active membership on the server.
- Continue requiring the matching active `institution_admin` membership for every workspace page and mutation.
- Continue deriving resource ownership from the trusted management context rather than from browser-submitted institution identifiers.
- A request for another institution's slug must continue to redirect to `/login?error=workspace-blocked` or return the established API authorization error.
- Platform Admin cross-institution capabilities remain available only through the `/platform` management surfaces. This change does not grant Platform Admin implicit workspace membership.

### Login and navigation

The existing login flow may continue redirecting an Institution Admin to an eligible active workspace. Once inside the workspace, no institution-selection control is shown. Account and logout behavior remain unchanged.

### Error handling

No new error state is introduced. Missing, inactive, non-admin, or mismatched institution memberships continue to use the existing workspace-blocked behavior. Removing the selector must not replace or bypass these server checks.

### Testing

- Change the Admin Shell component test to assert that no `Pilih workspace` combobox is rendered and that `AdminShell` no longer accepts a workspace list.
- Assert that the institution name/logo and workspace navigation still use the authorized current institution.
- Retain authorization tests proving an Institution Admin cannot access a different workspace slug.
- Run the focused component and authorization suites, followed by the relevant lint and type checks.

## Acceptance criteria

1. No institution selector appears anywhere in the workspace sidebar.
2. The current institution name and logo remain visible as read-only identity.
3. Workspace navigation continues to use the authorized institution slug.
4. An Institution Admin can load and mutate resources only for their verified institution scope.
5. Direct navigation or requests using another institution's slug remain blocked server-side.
6. Platform Admin can still manage all institutions through `/platform`.
7. No database schema, membership model, or public workspace URL change is required.
8. Relevant component, authorization, lint, and type checks pass.

## Non-goals

- Removing the institution slug from workspace URLs.
- Enforcing one membership row per user at the database level.
- Changing membership creation or assignment workflows.
- Changing Platform Admin management capabilities.
- Redesigning the rest of the sidebar.
