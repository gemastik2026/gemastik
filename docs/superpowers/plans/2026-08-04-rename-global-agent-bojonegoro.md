# Rename Global Agent to Agen Bojonegoro Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Change the persisted global Gov-Agent persona name from `Gemastik` to `Agen Bojonegoro`.

**Architecture:** Keep the runtime identity flow unchanged: the Gov-Agent loads the single global row from `public.agents`, and the prompt compiler uses that row's `name`. Add an additive imperative migration so existing databases are updated without rewriting historical migrations, plus a migration contract test that prevents accidentally targeting another agent.

**Tech Stack:** Supabase/Postgres imperative migrations, TypeScript, Vitest, npm workspaces.

## Global Constraints

- The target is the single global agent ID `00000000-0000-4000-8000-000000000001`.
- The old name must be `Gemastik` before the update; the new name must be exactly `Agen Bojonegoro`.
- Do not change the runtime prompt compiler, model, UI branding, or legacy `GOV_AGENT_AGENT_NAME` environment variable.
- Preserve unrelated working-tree changes.

---

### Task 1: Add the migration regression test

**Files:**
- Create: `systems/platform/web/tests/unit/rename-global-agent-migration.test.ts`
- Read: `systems/platform/web/supabase/migrations/20260804120000_rename_global_agent_bojonegoro.sql`

**Interfaces:**
- Consumes the migration file as text, following existing migration contract tests.
- Produces assertions that the migration targets only the global agent, checks the old name, and sets the exact new name.

- [ ] **Step 1: Write the failing test**

  Add a test that reads the migration by filename and expects these SQL fragments:

  ```ts
  expect(sql).toMatch(/update public\.agents/i);
  expect(sql).toContain("id = '00000000-0000-4000-8000-000000000001'::uuid");
  expect(sql).toContain("name = 'Gemastik'");
  expect(sql).toContain("'Agen Bojonegoro'");
  ```

- [ ] **Step 2: Run the test to verify it fails**

  Run:

  ```bash
  npm test --workspace @gemastik/platform-web -- tests/unit/rename-global-agent-migration.test.ts
  ```

  Expected: the test fails because the new migration file does not exist.

### Task 2: Add the additive migration

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260804120000_rename_global_agent_bojonegoro.sql`

**Interfaces:**
- Consumes the global agent ID and existing persisted name.
- Produces an idempotent database update for the global persona name.

- [ ] **Step 1: Create the migration using the repository's imperative migration convention**

  The migration body must be:

  ```sql
  update public.agents
  set name = 'Agen Bojonegoro',
      updated_at = now()
  where id = '00000000-0000-4000-8000-000000000001'::uuid
    and name = 'Gemastik';
  ```

- [ ] **Step 2: Run the focused migration test**

  Run:

  ```bash
  npm test --workspace @gemastik/platform-web -- tests/unit/rename-global-agent-migration.test.ts
  ```

  Expected: PASS.

### Task 3: Apply and verify the live Supabase change

**Files:**
- No additional source files.

**Interfaces:**
- Consumes the new migration SQL and the configured Supabase service connection.
- Produces a database row whose global agent name is exactly `Agen Bojonegoro`.

- [ ] **Step 1: Apply the migration to the configured Supabase database**

  Use the repository's Supabase migration workflow after checking the CLI help and migration status; do not rewrite or reset existing migration history.

- [ ] **Step 2: Run a read-only verification query**

  Query the global agent by ID and select only `id,name`; expect one row with `name = 'Agen Bojonegoro'`.

- [ ] **Step 3: Run the focused and related tests**

  Run:

  ```bash
  npm test --workspace @gemastik/platform-web -- tests/unit/rename-global-agent-migration.test.ts tests/unit/gov-agent-agent-instructions.test.ts
  npm run typecheck --workspace @gemastik/platform-web
  ```

  Expected: both commands exit successfully with no new failures.
