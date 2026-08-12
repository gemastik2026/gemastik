# Single Active Institution Membership Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce one active institution membership per account across the database, invitation lifecycle, authorization layer, and deployed development fixture.

**Architecture:** A partial unique index provides the database invariant while a reconciliation CTE keeps the oldest active membership and deactivates later duplicates. Invitation RPCs reject already-assigned accounts, and authorization rejects ambiguous actors as defense in depth. Platform Admin authorization remains independent of institution membership.

**Tech Stack:** PostgreSQL/Supabase migrations, Next.js server authorization, TypeScript, Vitest, Playwright.

## Global Constraints

- At most one `active` institution membership exists for each user.
- Existing duplicate rows are deactivated deterministically by `created_at, id`; no accounts, institutions, or resources are deleted.
- Platform Admin retains cross-institution management through `/platform`.
- Workspace URLs and the selector-free shell remain unchanged.
- Invitation errors stay generic and do not reveal account membership details.

---

### Task 1: Add failing tests for the single-membership contract

**Files:**
- Modify: `systems/platform/web/tests/unit/auth-access.test.ts`
- Modify: `systems/platform/web/tests/unit/schema-contract.test.ts`

**Interfaces:**
- Consumes: current `authorizeWorkspace` behavior and migration file discovery helpers.
- Produces: RED tests for ambiguous actor rejection and the required migration contract.

- [ ] **Step 1: Write the failing authorization test**

Add an actor with two active `institution_admin` memberships and assert that `authorizeWorkspace` throws `single active institution membership required` before returning either membership.

- [ ] **Step 2: Run the authorization test and verify RED**

Run: `npm test -- --run tests/unit/auth-access.test.ts`

Expected: FAIL because `authorizeWorkspace` currently accepts either active membership.

- [ ] **Step 3: Write the failing migration contract test**

Add a helper that reads the filename ending in `_single_active_institution_membership.sql`, then assert that its SQL contains the unique index name, `row_number() over`, `create or replace function public.accept_invitation`, and `account already assigned to an active institution`.

- [ ] **Step 4: Run the schema contract test and verify RED**

Run: `npm test -- --run tests/unit/schema-contract.test.ts`

Expected: FAIL because the migration file does not yet exist.

### Task 2: Add the database migration and invitation guards

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260812150000_single_active_institution_membership.sql`

**Interfaces:**
- Consumes: existing `public.institution_members`, `public.invitations`, `public.profiles`, and `public.accept_invitation` contracts.
- Produces: one-active-membership invariant, deterministic duplicate reconciliation, and guarded invitation acceptance/creation.

- [ ] **Step 1: Reconcile duplicate active memberships**

Use a CTE ranked by `created_at asc, id asc`, update rows with `row_number() > 1` to `status = 'inactive'`, and set `updated_at = now()`.

- [ ] **Step 2: Create the partial unique index**

Create `institution_members_one_active_user_idx` on `(user_id)` with `where status = 'active'`.

- [ ] **Step 3: Guard new invitations**

Replace `public.create_pending_invitation` with the current implementation plus an early check joining `profiles` and active `institution_members` by normalized email. Raise a generic `check_violation` with message `account already assigned to an active institution` before inserting an invitation.

- [ ] **Step 4: Guard invitation acceptance**

Replace `public.accept_invitation` with the current implementation plus a check after invitation email validation: an existing active membership in a different institution raises the same generic error. An existing inactive row for the invited institution can still be reactivated; the unique index protects races.

- [ ] **Step 5: Run migration contract tests and SQL syntax validation**

Run: `npm test -- --run tests/unit/schema-contract.test.ts`

Apply the migration to the local Supabase database with `psql --set ON_ERROR_STOP=1`; never apply it twice to a production target.

### Task 3: Add authorization defense in depth

**Files:**
- Modify: `systems/platform/web/lib/auth/authorization.ts`
- Modify: `systems/platform/web/tests/unit/auth-access.test.ts`

**Interfaces:**
- Consumes: `VerifiedActor.memberships` loaded by `getVerifiedActor`.
- Produces: workspace authorization that rejects actors with more than one active membership.

- [ ] **Step 1: Implement the minimal active-membership count check**

In `authorizeWorkspace`, derive active memberships by `membershipStatus === "active"` and throw `single active institution membership required` when the count is greater than one before resolving the requested slug.

- [ ] **Step 2: Run authorization tests and verify GREEN**

Run: `npm test -- --run tests/unit/auth-access.test.ts`

Expected: the new ambiguous-actor test and all existing authorization tests pass.

### Task 4: Verify and reconcile the live local development account

**Files:**
- Verify only: local Supabase `profiles`, `institution_members`, and `institutions` rows.

**Interfaces:**
- Consumes: the migration and current database account used by the E2E smoke test.
- Produces: exactly one active membership for `chadlebased@gmail.com`, retaining its oldest membership.

- [ ] **Step 1: Query active membership counts without printing secrets**

Report only email, institution slug, status, and created timestamp.

- [ ] **Step 2: Confirm reconciliation result**

Expected: one `active` row for the oldest institution; any retained history is `inactive`.

- [ ] **Step 3: Confirm second active assignment is rejected**

Attempt an isolated second active membership insert for the same user inside a transaction and roll it back. Expect a unique violation from `institution_members_one_active_user_idx`.

### Task 5: Run full verification and commit

**Files:**
- Verify: all implementation and migration files from Tasks 1-4.

**Interfaces:**
- Consumes: single-membership database and authorization behavior.
- Produces: verified commits and clean E2E evidence.

- [ ] **Step 1: Run focused unit tests**

Run: `npm test -- --run tests/unit/auth-access.test.ts tests/unit/schema-contract.test.ts`

- [ ] **Step 2: Run typecheck, full unit suite, and build**

Run: `npm run typecheck`, `npm test`, and `npm run build`.

- [ ] **Step 3: Run E2E with the database account**

Run the existing `workspace-ppid.spec.ts` with the DB account environment variables. Verify the retained workspace loads, `comboboxes = 0), and the formerly second workspace redirects to `workspace-blocked`.

- [ ] **Step 4: Review and commit**

Run `git diff --check`, verify `git status --short`, then commit with message `feat: enforce one active institution per account`.

