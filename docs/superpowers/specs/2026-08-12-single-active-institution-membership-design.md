# Single Active Institution Membership Design

## Goal

Ensure one account can manage only one active institution workspace, while Platform Admin accounts retain cross-institution management through `/platform`.

## Context

The workspace selector has been removed, but the current `institution_members` schema only prevents duplicate membership rows for the same institution. An account can still have active memberships for multiple institutions and reach both workspaces through direct URLs. The development database currently contains one such account.

## Design

### Database invariant

- Add a partial unique index on `institution_members(user_id)` for rows with `status = 'active'`.
- Before creating the index, rank each user's active memberships by `created_at, id`, keep the oldest row active, and mark later rows inactive. This preserves history and avoids destructive deletes.
- Keep the existing `(institution_id, user_id)` uniqueness constraint.

### Invitation lifecycle

- `create_pending_invitation` rejects an email that already belongs to an account with an active institution membership.
- `accept_invitation` rejects an authenticated invitee who already has an active membership, unless the existing row is the same institution membership being reactivated.
- The unique index remains the final concurrency guard for simultaneous acceptance.
- Existing invitation error mapping remains generic and does not disclose account or membership details.

### Server authorization

- `authorizeWorkspace` and `authorizeInstitutionAdmin` require exactly one active membership for an institution-admin actor.
- Platform Admin authorization remains unchanged and does not depend on institution memberships.
- Inactive memberships may remain as history, but they cannot authorize workspace access.

### Existing data

The development account with duplicate active memberships is reconciled by the migration, retaining its oldest active institution. No account or institution rows are deleted.

## Testing

- Unit authorization test: an actor with two active institution memberships is rejected as ambiguous.
- Migration contract test: the new unique index, deterministic cleanup, and invitation guards are present.
- Integration/database verification: duplicate active membership insertion or second invitation acceptance is rejected.
- E2E with the database account: the retained workspace loads, no selector appears, an unassigned institution slug is blocked, and the former second membership no longer loads after reconciliation.

## Acceptance criteria

1. At most one active institution membership exists for each user.
2. Existing duplicate active memberships are reconciled without deleting accounts, institutions, or resource data.
3. An account with one active membership cannot manage another institution by direct URL.
4. A second institution invitation cannot be accepted by an already-assigned account.
5. Workspace selector remains absent.
6. Platform Admin cross-institution management remains available.
7. Unit, integration, typecheck, build, and E2E verification pass.

## Non-goals

- Removing inactive membership history.
- Changing Platform Admin permissions.
- Removing the institution slug from workspace URLs.
- Deleting accounts or institution data during reconciliation.
