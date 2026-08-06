# PPID MCP Owner Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ensure every PPID MCP connection is owned by the `ppid` institution, repair the existing misowned `PPID Adapter`, and prevent future bootstrap calls from assigning it to Pemkab.

**Architecture:** Add one small owner-invariant module shared by the PPID bootstrap and MCP sync service. Keep the existing immutable connection/tool IDs and repair only the owner-bearing database columns plus qualified tool namespaces in a forward migration. Update deployment defaults and operational examples to target `ppid`.

**Tech Stack:** TypeScript, Next.js/Node.js, Vitest, PostgreSQL/Supabase SQL migrations, Docker Compose.

## Global Constraints

- The canonical PPID institution slug is exactly `ppid`.
- The repair targets only institution-owned connections named `PPID Adapter` under `pemkab-bojonegoro`.
- Connection IDs, tool IDs, credentials, endpoint, discovery revision, and health state must be preserved.
- The migration must fail closed on missing PPID or owner/key conflicts and recreate `mcp_connections_owner_immutable` before completion.
- Do not move agents, Skills, Knowledge, unrelated MCP connections, or rewrite historical audit rows.
- Never print bearer tokens, encrypted credentials, raw MCP payloads, or personal data in tests or logs.

---

### Task 1: Add and enforce the PPID MCP owner invariant

**Files:**
- Create: `systems/platform/web/lib/mcp/ppid-owner.ts`
- Modify: `systems/platform/web/lib/mcp/service.ts`
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`
- Test: `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts`
- Test: `systems/platform/web/tests/unit/bootstrap-ppid-mvp-caller.test.ts`

**Interfaces:**
- Produces `PPID_INSTITUTION_SLUG`, `assertPpidInstitutionSlug(slug: string): void`, and `assertPpidMcpOwner(management: ManagementActorContext, institutionId?: string): void` from `lib/mcp/ppid-owner.ts`.
- `syncPpidAdapterConnection` calls `assertPpidMcpOwner(input.management, input.institutionId)` before finding or saving a connection.
- The bootstrap CLI calls `assertPpidInstitutionSlug(slug)` before looking up the institution.

- [ ] **Step 1: Write failing tests for the invariant**

Add an accepted trusted `ppid` context and a rejected trusted `pemkab-bojonegoro` context to the existing `syncPpidAdapterConnection` test helpers. Assert that the rejected call fails with `PPID_MCP_OWNER_INVALID` before `findExisting` or `saveConnection` is called. Change the bootstrap caller fixture to use the `ppid` slug and assert that the verified management scope passes `institutionSlug: "ppid"`.

Add a bootstrap CLI test that calls `assertPpidInstitutionSlug("pemkab-bojonegoro")` and expects `PPID_MCP_OWNER_INVALID`, while `assertPpidInstitutionSlug("ppid")` does not throw.

- [ ] **Step 2: Run the focused tests and verify the new contract fails**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts tests/unit/bootstrap-ppid-mvp-caller.test.ts
```

Expected: the new owner assertions fail because the helper and service guard do not exist yet.

- [ ] **Step 3: Implement the shared owner guard**

Create `lib/mcp/ppid-owner.ts` with:

```ts
export const PPID_INSTITUTION_SLUG = "ppid" as const;

export function assertPpidInstitutionSlug(slug: string): void {
  if (slug !== PPID_INSTITUTION_SLUG) throw new Error("PPID_MCP_OWNER_INVALID");
}

export function assertPpidMcpOwner(
  management: ManagementActorContext,
  institutionId?: string,
): void {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("PPID_MCP_OWNER_INVALID");
  }
  if (
    management.kind !== "institution_admin"
    || management.scope.institutionSlug !== PPID_INSTITUTION_SLUG
    || (institutionId !== undefined && management.scope.institutionId !== institutionId)
  ) {
    throw new Error("PPID_MCP_OWNER_INVALID");
  }
}
```

Import and call `assertPpidMcpOwner` at the top of `syncPpidAdapterConnection`. Import and call `assertPpidInstitutionSlug` in `main()` immediately after validating the two CLI arguments and before the institution lookup.

- [ ] **Step 4: Run the focused tests and verify they pass**

Run the command from Step 2. Expected: all selected tests pass, including the rejection of Pemkab ownership.

- [ ] **Step 5: Commit the invariant change**

```bash
git add systems/platform/web/lib/mcp/ppid-owner.ts \
  systems/platform/web/lib/mcp/service.ts \
  systems/platform/web/scripts/bootstrap-ppid-mvp.ts \
  systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts \
  systems/platform/web/tests/unit/bootstrap-ppid-mvp-caller.test.ts
git commit -m "fix: bind PPID MCP bootstrap to PPID owner"
```

### Task 2: Align deployment defaults and operational examples

**Files:**
- Modify: `systems/platform/compose.yml`
- Modify: `systems/platform/compose.dev.yml`
- Modify: `systems/platform/.env.example`
- Modify: `.env.example`
- Modify: `README.md`

**Interfaces:**
- All `GOV_AGENT_INSTITUTION_SLUG` Compose fallbacks use `ppid`.
- The aggregate and standalone environment examples document `GOV_AGENT_INSTITUTION_SLUG=ppid`.
- Both root PPID bootstrap examples pass `ppid` as the institution slug.

- [ ] **Step 1: Add a regression test for the configuration contract**

Extend `systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts` with a file-content contract that reads the root README, both Compose files, and both environment examples. Assert that every relevant fallback/example contains `ppid` and that the two root bootstrap commands do not contain `pemkab-bojonegoro`.

- [ ] **Step 2: Run the new configuration test and verify it fails**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
```

Expected: the new assertions fail against the current Pemkab defaults/examples.

- [ ] **Step 3: Update only the active defaults and examples**

Replace the six active Compose fallbacks `${GOV_AGENT_INSTITUTION_SLUG:-pemkab-bojonegoro}` with `${GOV_AGENT_INSTITUTION_SLUG:-ppid}`. Add `GOV_AGENT_INSTITUTION_SLUG=ppid` to the aggregate and Platform environment examples. Change the two root README bootstrap invocations from `pemkab-bojonegoro` to `ppid`. Leave historical planning documents and unrelated Pemkab branding unchanged.

- [ ] **Step 4: Run the configuration test and lint the changed files**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/bootstrap-ppid-mvp.test.ts
npm run lint --workspace @gemastik/platform-web
```

Expected: the contract test and lint pass.

- [ ] **Step 5: Commit the default/configuration change**

```bash
git add systems/platform/compose.yml systems/platform/compose.dev.yml \
  systems/platform/.env.example .env.example README.md \
  systems/platform/web/tests/unit/bootstrap-ppid-mvp.test.ts
git commit -m "chore: point PPID defaults at PPID institution"
```

### Task 3: Repair existing MCP ownership in a forward migration

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260806140000_reassign_ppid_mcp_owner.sql`
- Create: `systems/platform/web/tests/unit/ppid-mcp-owner-migration.test.ts`

**Interfaces:**
- The migration retains the existing `mcp_connections.id` and all connection credentials.
- The migration updates `mcp_connections.institution_id`, `mcp_tools.qualified_name`, `mcp_tool_access_policies.institution_id`, `mcp_document_policy_mappings.institution_id`, and `mcp_mutation_idempotency.institution_id` for the selected connection/tools.
- The migration records `mcp.connection_owner_reassigned` in `audit_events` for each moved connection without rewriting prior events.

- [ ] **Step 1: Write the migration contract test first**

Create a Vitest test that reads the migration SQL and asserts it contains all of the following exact safeguards and operations:

```ts
expect(sql).toContain("lower(btrim(connection.name)) = 'ppid adapter'");
expect(sql).toContain("slug::text = 'pemkab-bojonegoro'");
expect(sql).toContain("slug::text = 'ppid'");
expect(sql).toContain("PPID_MCP_OWNER_TARGET_MISSING");
expect(sql).toContain("PPID_MCP_OWNER_CONFLICT");
expect(sql).toContain("drop trigger if exists mcp_connections_owner_immutable");
expect(sql).toContain("create trigger mcp_connections_owner_immutable");
expect(sql).toContain("update public.mcp_connections");
expect(sql).toContain("update public.mcp_tools");
expect(sql).toContain("update public.mcp_tool_access_policies");
expect(sql).toContain("update public.mcp_document_policy_mappings");
expect(sql).toContain("update public.mcp_mutation_idempotency");
expect(sql).toContain("mcp.connection_owner_reassigned");
```

- [ ] **Step 2: Run the migration contract test and verify it fails**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/ppid-mcp-owner-migration.test.ts
```

Expected: FAIL because the new migration file does not exist.

- [ ] **Step 3: Implement the conditional, fail-closed SQL repair**

Implement the migration with these exact behaviors:

1. Resolve source and target institution IDs by `slug::text`, return without changes when the source institution or a matching source connection is absent, and raise `PPID_MCP_OWNER_TARGET_MISSING` when a matching source exists but `ppid` does not.
2. Select source connections where `owner_scope = 'institution'`, `institution_id` is the Pemkab ID, and `lower(btrim(name)) = 'ppid adapter'`.
3. Raise `PPID_MCP_OWNER_CONFLICT` before mutation when a PPID connection with the same normalized name exists, when an active target qualified name (`ppid/<tool name>`) already exists for another tool, or when any target child policy/idempotency key would collide.
4. Drop `mcp_connections_owner_immutable`, update the selected parent rows to the PPID ID, rewrite every selected tool row to `ppid/` plus its discovered `name`, and update the four child owner columns. Recreate the exact owner-immutability trigger using `private.prevent_resource_owner_change()` before the block ends.
5. Insert one audit event per moved connection with `institution_id` set to the PPID ID, `actor_id` set to the connection's existing `created_by`, `action = 'mcp.connection_owner_reassigned'`, `object_type = 'mcp_connection'`, `result = 'success'`, and metadata containing both source and target slugs.

Keep the migration inside the normal Supabase migration transaction so any raised conflict rolls back the trigger drop and all row updates.

- [ ] **Step 4: Run the migration contract test**

Run the command from Step 2. Expected: PASS.

- [ ] **Step 5: Commit the data repair**

```bash
git add systems/platform/web/supabase/migrations/20260806140000_reassign_ppid_mcp_owner.sql \
  systems/platform/web/tests/unit/ppid-mcp-owner-migration.test.ts
git commit -m "fix: reassign PPID MCP resources to PPID"
```

### Task 4: Full focused verification and handoff

**Files:**
- No new files. Review the commits and worktree diff.

**Interfaces:**
- The final branch contains the design commit, invariant commit, configuration commit, and migration commit.

- [ ] **Step 1: Run all Platform tests**

Run:

```bash
npm test --workspace @gemastik/platform-web
```

Expected: all Platform tests pass.

- [ ] **Step 2: Run typecheck and repository ownership checks**

Run:

```bash
npm run typecheck --workspace @gemastik/platform-web
npm run verify:layout
npm run verify:ppid-mcp-cutover
```

Expected: all commands pass.

- [ ] **Step 3: Inspect the final diff and worktree state**

Run:

```bash
git diff main...HEAD --check
git diff --stat main...HEAD
git status --short --branch
```

Confirm no secrets, generated dependencies, unrelated planning documents, or checkout-main changes are present.

- [ ] **Step 4: Report the isolated worktree and verification results**

Hand off the worktree path `/home/faishal/gemastik/.worktrees/fix-ppid-mcp-owner`, branch `fix/ppid-mcp-owner`, commits, tests passed, and any baseline/environment limitations separately from implementation failures.
