# Workspace Singleton Agent and Web Scraping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce exactly one automatically created agent per workspace, route administrators directly to that agent, and create operation-valid web-scraping configurations whose target agent is derived exclusively on the server.

**Architecture:** A single atomic Supabase migration builds a deterministic institution-to-replacement-agent map, repoints restrictive web-scrape references, removes old agent graphs through existing cascades, then installs the unique constraint and institution trigger. A server-only workspace-agent resolver is the shared invariant boundary for routing and scraping actions; the browser submits a strict target-free Zod input, while the server enriches it into the existing RPC payload. The wizard uses focused pure form helpers and existing shadcn components so each operation exposes only relevant controls and every validation issue remains attached to a field.

**Tech Stack:** PostgreSQL/Supabase CLI 2.109, Supabase JS 2.110.7, Next.js 16 App Router and Server Actions, React 19, TypeScript 6, Zod 4, shadcn/base-nova with Base UI, Vitest 4 and Testing Library, Playwright 1.61.

## Global Constraints

- The database, not the UI alone, enforces one agent per workspace.
- Existing agents are not retained; their skills, versions, scenarios, conversations, and agent-specific index mappings are removed through foreign-key cascades.
- Existing `web_scrape_configs`, runs, items, revisions, candidates, and history remain available and are repointed before old agents are deleted.
- Every institution insert creates one agent in the same transaction, named exactly after the institution, with the institution `created_by` value copied to agent `created_by` and `updated_by`.
- Institution and agent names both accept 2–160 trimmed characters; no initial name truncation is allowed.
- The browser-facing scraping input must not contain `targetAgentId`; only the authenticated server action may add it.
- A missing or duplicate workspace agent produces a `WORKSPACE_AGENT_INVARIANT` domain failure, never a raw Zod `Invalid UUID` error.
- `/workspace/[institutionSlug]/agent/[agentId]` continues to validate both the agent ID and institution scope so old or cross-workspace bookmarks cannot open another workspace's agent.
- Preserve current agent draft-save behavior, optimistic locking, Skill editing, and rename behavior.
- Scrape requires exactly one seed URL; Batch Scrape accepts one or more explicit URLs; Map and Crawl each require exactly one seed URL plus at least one collection bound.
- Private or authenticated website scraping remains unsupported; `authenticationMode` stays exactly `"public"`.
- Do not add runtime dependencies; use the installed Zod, React Hook Form, shadcn, and Supabase packages.
- Keep repository engine floors exactly `node >=22 <23` and `npm >=10 <11`.
- Work around unrelated dirty-worktree files and do not stage them in the commits below.

---

## File Structure

### Database invariant

- Create `systems/platform/web/supabase/migrations/20260725170000_workspace_singleton_agent.sql`: atomic replacement-agent migration, 160-character agent-name constraint, one-agent unique constraint, and institution trigger.
- Create `systems/platform/web/tests/unit/workspace-singleton-agent-migration.test.ts`: static migration ordering and contract checks.
- Create `systems/platform/web/scripts/verify-workspace-agent-migration.mjs`: guarded disposable-local upgrade test from migration `20260725160000`.
- Modify `systems/platform/web/tests/integration/migration-contract.test.ts`: hosted catalog assertions for the unique constraint, trigger, name check, and one-row-per-institution result.

### Application singleton boundary

- Create `systems/platform/web/lib/agents/workspace-agent.ts`: server-only singleton lookup and typed invariant error.
- Create `systems/platform/web/tests/unit/workspace-agent.test.ts`: zero/one/multiple resolver behavior.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/page.tsx`: authorize, resolve, and redirect directly to the one editor.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`: remove `createAgentAction` while retaining save/reload/duplicate actions.
- Modify `systems/platform/web/lib/agents/schema.ts`: align editable agent names to 160 characters.
- Modify `systems/platform/web/components/agents/identity-section.tsx`: expose the 160-character browser limit.
- Modify `systems/platform/web/tests/unit/agent-schema.test.ts`: prove 160 is accepted and 161 rejected.
- Modify `systems/platform/web/lib/workspace/overview.ts`: remove the “create first agent” recovery copy.
- Modify `systems/platform/web/tests/unit/workspace-summary.test.ts`: expect invariant-repair copy instead of a create action.
- Delete `systems/platform/web/components/agents/agent-collection.tsx`: obsolete multi-agent list.
- Delete `systems/platform/web/lib/agents/queries.ts`: obsolete collection search/cursor query.
- Delete `systems/platform/web/tests/components/agent-collection.test.tsx`: obsolete list rendering test.
- Delete `systems/platform/web/tests/unit/agent-query.test.ts`: obsolete list query test.

### Trigger-aware data builders

- Create `systems/platform/web/tests/helpers/workspace-agent.ts`: reusable institution insert plus trigger-agent lookup.
- Create `systems/platform/web/tests/integration/workspace-agent-invariant.test.ts`: institution trigger, creator/name parity, second-agent rejection, and cleanup.
- Modify `systems/platform/web/tests/integration/helpers/supabase.ts`: use the trigger agent in `seedKnowledgeFixture`.
- Modify `systems/platform/web/scripts/bootstrap-accounts.ts`: verify the newly created institution has its trigger agent.
- Modify `systems/platform/web/scripts/bootstrap-ppid-mvp.ts`: configure/rename the singleton instead of inserting another agent.
- Modify the trigger-affected integration and contract fixtures:
  - `systems/platform/web/tests/contract/sandbox.test.ts`
  - `systems/platform/web/tests/integration/attachment-review.test.ts`
  - `systems/platform/web/tests/integration/attachment-schema.test.ts`
  - `systems/platform/web/tests/integration/gov-agent-http.test.ts`
  - `systems/platform/web/tests/integration/gov-agent-repository.test.ts`
  - `systems/platform/web/tests/integration/gov-agent-schema.test.ts`
  - `systems/platform/web/tests/integration/ppid-publication-lifecycle.test.ts`
  - `systems/platform/web/tests/integration/publication.test.ts`
  - `systems/platform/web/tests/integration/rls.test.ts`
  - `systems/platform/web/tests/integration/sandbox-review-regressions.test.ts`
  - `systems/platform/web/tests/integration/save-agent-draft.test.ts`
  - `systems/platform/web/tests/integration/security-boundaries.test.ts`
  - `systems/platform/web/tests/integration/skill-evaluation-security.test.ts`
  - `systems/platform/web/tests/integration/skill-package-revisions.test.ts`
  - `systems/platform/web/tests/integration/skill-package-security.test.ts`
- Modify the UI fixtures that currently click “Buat agent”:
  - `systems/platform/web/tests/e2e/agent-management.spec.ts`
  - `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`
  - `systems/platform/web/tests/e2e/agent-skill-evaluation.spec.ts`

### Secure scraping input and action

- Modify `systems/platform/web/lib/web-scraping/schema.ts`: separate strict browser and server-enriched schemas while keeping shared operation validation.
- Modify `systems/platform/web/lib/web-scraping/types.ts`: make `ScrapeConfigInput` target-free and add `ScrapeConfigCreateInput`.
- Modify `systems/platform/web/lib/web-scraping/repository.ts`: accept and validate only the server-enriched type.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions.ts`: authorize, validate, resolve the singleton, inject its ID, and return safe management results.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/new/page.tsx`: pass one bound Server Action and no agent options.
- Modify `systems/platform/web/components/web-scraping/configuration-wizard.tsx`: remove target state/control/summary immediately and consume `ManagementActionResult`.
- Modify `systems/platform/web/tests/unit/web-scrape-schema.test.ts`: distinguish browser and enriched schema contracts.
- Create `systems/platform/web/tests/unit/web-scrape-actions.test.ts`: server scope injection, spoof rejection, and invariant error mapping.
- Modify `systems/platform/web/tests/components/web-scrape-wizard.test.tsx`: assert no target-agent UI or payload.
- Modify `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`: keep `targetAgentId` only in direct internal RPC payloads and assert the stored target is the workspace singleton.

### Operation-aware wizard

- Create `systems/platform/web/lib/web-scraping/wizard.ts`: default values, operation metadata, relevant-field sets, normalization, step validation, and field-error mapping.
- Create `systems/platform/web/components/web-scraping/multi-value-field.tsx`: accessible add/remove UI for URL, domain, path, and selector collections.
- Create `systems/platform/web/tests/unit/web-scrape-wizard-state.test.ts`: pure defaults, visibility, normalization, and progressive validation.
- Modify `systems/platform/web/components/web-scraping/configuration-wizard.tsx`: render Basic, Scope, Limits, and Review from operation metadata with existing shadcn form controls.
- Modify `systems/platform/web/tests/components/web-scrape-wizard.test.tsx`: cover all operations, multi-value controls, field errors, and retained input after server failure.

### Rendered acceptance and operator evidence

- Rewrite `systems/platform/web/tests/e2e/web-scraping.spec.ts`: real authenticated workspace route; create Scrape, Batch Scrape, Map, and Crawl configs on desktop and mobile without choosing an agent.
- Modify `docs/quality/firecrawl-admin-scraping-acceptance.md`: record the singleton-target, operation-aware wizard, and no-Invalid-UUID acceptance commands.

---

### Task 1: Atomic Workspace-Agent Replacement Migration

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725170000_workspace_singleton_agent.sql`
- Create: `systems/platform/web/tests/unit/workspace-singleton-agent-migration.test.ts`
- Create: `systems/platform/web/scripts/verify-workspace-agent-migration.mjs`
- Modify: `systems/platform/web/tests/integration/migration-contract.test.ts`

**Interfaces:**
- Consumes: `public.institutions(id,name,created_by)`, `public.agents`, restrictive `public.web_scrape_configs(target_agent_id,institution_id)`, and existing `ON DELETE CASCADE` agent-owned tables.
- Produces: `agents_one_per_institution_key`, `private.create_default_workspace_agent()`, and trigger `institutions_create_default_agent`.
- Produces a deterministic RFC 4122-shaped replacement UUID by hashing
  `"workspace-agent:" || institution.id`, forcing version nibble `5`, and
  forcing variant nibble `a`; the result must pass the application's `z.uuid()`.

- [ ] **Step 1: Write the failing migration contract test**

Create `systems/platform/web/tests/unit/workspace-singleton-agent-migration.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260725170000_workspace_singleton_agent.sql"),
  "utf8",
).toLowerCase();

describe("workspace singleton agent migration", () => {
  it("repoints restrictive scrape references before deleting old agents", () => {
    const map = sql.indexOf("create temporary table workspace_agent_replacements");
    const replacements = sql.indexOf("insert into public.agents");
    const repoint = sql.indexOf("update public.web_scrape_configs");
    const removeOld = sql.indexOf("delete from public.agents");
    const unique = sql.indexOf("agents_one_per_institution_key");

    expect(map).toBeGreaterThan(-1);
    expect(replacements).toBeGreaterThan(map);
    expect(repoint).toBeGreaterThan(replacements);
    expect(removeOld).toBeGreaterThan(repoint);
    expect(unique).toBeGreaterThan(removeOld);
    expect(sql).toContain("md5('workspace-agent:' || institution.id::text)");
    expect(sql).toContain("substr(digest.hex, 9, 4) || '-5'");
    expect(sql).toContain("substr(digest.hex, 14, 3) || '-a'");
  });

  it("aligns names and creates one trigger agent with the institution creator", () => {
    expect(sql).toContain("char_length(trim(name)) between 2 and 160");
    expect(sql).toContain("create or replace function private.create_default_workspace_agent()");
    expect(sql).toContain("values (new.id, new.name, new.created_by, new.created_by)");
    expect(sql).toContain("create trigger institutions_create_default_agent");
    expect(sql).toContain("after insert on public.institutions");
  });
});
```

- [ ] **Step 2: Run the unit test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/workspace-singleton-agent-migration.test.ts
```

Expected: FAIL with `ENOENT` because the migration file does not exist.

- [ ] **Step 3: Create the migration with explicit foreign-key-aware ordering**

From `systems/platform/web`, first confirm the installed CLI command:

```bash
npx supabase migration new --help
```

Create the migration through the CLI, then use the repository’s next ordered migration name `20260725170000_workspace_singleton_agent.sql` for the committed file:

```bash
npx supabase migration new workspace_singleton_agent
generated_migration="$(find supabase/migrations -maxdepth 1 -type f -name '*_workspace_singleton_agent.sql' -printf '%T@ %p\n' | sort -nr | head -n 1 | cut -d' ' -f2-)"
test -n "$generated_migration"
mv "$generated_migration" supabase/migrations/20260725170000_workspace_singleton_agent.sql
```

Put this SQL in `systems/platform/web/supabase/migrations/20260725170000_workspace_singleton_agent.sql`:

```sql
alter table public.agents
  drop constraint agents_name_check;

alter table public.agents
  add constraint agents_name_check
  check (char_length(trim(name)) between 2 and 160);

create temporary table workspace_agent_replacements (
  institution_id uuid primary key,
  replacement_agent_id uuid not null unique
) on commit drop;

insert into workspace_agent_replacements (institution_id, replacement_agent_id)
select
  institution.id,
  (
    substr(digest.hex, 1, 8) || '-' ||
    substr(digest.hex, 9, 4) || '-5' ||
    substr(digest.hex, 14, 3) || '-a' ||
    substr(digest.hex, 18, 3) || '-' ||
    substr(digest.hex, 21, 12)
  )::uuid
from public.institutions institution
cross join lateral (
  select md5('workspace-agent:' || institution.id::text) as hex
) digest
order by institution.id;

insert into public.agents (
  id,
  institution_id,
  name,
  description,
  instructions,
  fallback_message,
  status,
  active_version_id,
  lock_version,
  created_by,
  updated_by
)
select
  replacement.replacement_agent_id,
  institution.id,
  institution.name,
  '',
  '',
  'Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.',
  'draft',
  null,
  1,
  institution.created_by,
  institution.created_by
from public.institutions institution
join workspace_agent_replacements replacement
  on replacement.institution_id = institution.id
order by institution.id;

update public.web_scrape_configs config
set target_agent_id = replacement.replacement_agent_id,
    updated_at = now()
from workspace_agent_replacements replacement
where replacement.institution_id = config.institution_id;

delete from public.agents agent
where not exists (
  select 1
  from workspace_agent_replacements replacement
  where replacement.replacement_agent_id = agent.id
);

alter table public.agents
  add constraint agents_one_per_institution_key
  unique (institution_id);

create or replace function private.create_default_workspace_agent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.agents (
    institution_id,
    name,
    created_by,
    updated_by
  )
  values (new.id, new.name, new.created_by, new.created_by);
  return new;
end;
$$;

revoke all on function private.create_default_workspace_agent() from public, anon, authenticated;

create trigger institutions_create_default_agent
after insert on public.institutions
for each row
execute function private.create_default_workspace_agent();
```

Do not disable constraints, defer the restrictive web-scrape FK, or delete agents before the `web_scrape_configs` update. The single migration transaction is the rollback boundary.

- [ ] **Step 4: Add hosted catalog assertions**

Append to the `confirmed hosted migration catalog` suite in `tests/integration/migration-contract.test.ts`:

```ts
it("enforces the workspace singleton agent catalog", () => {
  expect(query(`
    select conname
    from pg_constraint
    where conrelid = 'public.agents'::regclass
      and conname = 'agents_one_per_institution_key'
      and contype = 'u'
  `)).toEqual(["agents_one_per_institution_key"]);

  expect(query(`
    select tgname
    from pg_trigger
    where tgrelid = 'public.institutions'::regclass
      and tgname = 'institutions_create_default_agent'
      and not tgisinternal
  `)).toEqual(["institutions_create_default_agent"]);

  expect(query(`
    select pg_get_constraintdef(oid)
    from pg_constraint
    where conrelid = 'public.agents'::regclass
      and conname = 'agents_name_check'
  `)[0]).toMatch(/between 2 and 160/i);

  expect(query(`
    select institution.id::text
    from public.institutions institution
    left join public.agents agent on agent.institution_id = institution.id
    group by institution.id
    having count(agent.id) <> 1
  `)).toEqual([]);
});
```

- [ ] **Step 5: Add a guarded local migration upgrade test**

Create `scripts/verify-workspace-agent-migration.mjs`:

```js
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

if (process.env.VERIFY_LOCAL_MIGRATION_UPGRADE !== "true") {
  throw new Error(
    "Set VERIFY_LOCAL_MIGRATION_UPGRADE=true to reset the local Supabase database.",
  );
}

function cli(...args) {
  return execFileSync("npx", ["supabase", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function localEnvironment() {
  const output = cli("status", "-o", "env");
  return Object.fromEntries(output.trim().split("\n").map((line) => {
    const separator = line.indexOf("=");
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1).replace(/^"|"$/g, "");
    return [key, value];
  }));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function seedPreSingletonDatabase() {
  const env = localEnvironment();
  const db = createClient(env.API_URL, env.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const suffix = randomUUID();
  const email = `migration-${suffix}@example.invalid`;
  const createdUser = await db.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (createdUser.error) throw createdUser.error;
  const actorId = createdUser.data.user.id;
  const profile = await db.from("profiles").upsert({ id: actorId, email });
  if (profile.error) throw profile.error;

  const institution = await db.from("institutions").insert({
    name: `Migration Institution ${suffix}`,
    slug: `migration-${suffix}`,
    created_by: actorId,
  }).select("id,name").single();
  if (institution.error) throw institution.error;

  const oldAgents = await db.from("agents").insert([
    {
      institution_id: institution.data.id,
      name: "Legacy Agent One",
      created_by: actorId,
      updated_by: actorId,
    },
    {
      institution_id: institution.data.id,
      name: "Legacy Agent Two",
      created_by: actorId,
      updated_by: actorId,
    },
  ]).select("id");
  if (oldAgents.error) throw oldAgents.error;

  const legacySkill = await db.from("skills").insert({
    institution_id: institution.data.id,
    agent_id: oldAgents.data[0].id,
    name: "Legacy Skill",
  });
  if (legacySkill.error) throw legacySkill.error;

  const config = await db.from("web_scrape_configs").insert({
    institution_id: institution.data.id,
    target_agent_id: oldAgents.data[1].id,
    name: "Retained configuration",
    operation: "scrape",
    seed_urls: ["https://example.go.id/"],
    allowed_domains: ["example.go.id"],
    max_document_bytes: 10_485_760,
    timezone: "Asia/Jakarta",
    created_by: actorId,
    updated_by: actorId,
  }).select("id").single();
  if (config.error) throw config.error;

  const run = await db.from("web_scrape_runs").insert({
    institution_id: institution.data.id,
    config_id: config.data.id,
    config_version: 1,
    config_snapshot: {},
    operation: "scrape",
    trigger: "manual",
    state: "completed",
  }).select("id").single();
  if (run.error) throw run.error;

  const item = await db.from("web_scrape_items").insert({
    institution_id: institution.data.id,
    config_id: config.data.id,
    canonical_url: "https://example.go.id/",
  }).select("id").single();
  if (item.error) throw item.error;

  const candidate = await db.from("web_scrape_item_revisions").insert({
    institution_id: institution.data.id,
    item_id: item.data.id,
    run_id: run.data.id,
    canonical_url: "https://example.go.id/",
    final_url: "https://example.go.id/",
    media_type: "text/html",
    byte_size: 128,
    raw_checksum: "a".repeat(64),
    normalized_checksum: "b".repeat(64),
    original_storage_key: `${institution.data.id}/migration/original`,
    candidate_workspace_key: "c".repeat(64),
    candidate_document_key: "d".repeat(64),
    state: "ready_for_review",
  }).select("id").single();
  if (candidate.error) throw candidate.error;

  return {
    db,
    institution: institution.data,
    actorId,
    oldAgentIds: oldAgents.data.map(({ id }) => id),
    configId: config.data.id,
    runId: run.data.id,
    candidateId: candidate.data.id,
  };
}

try {
  cli(
    "db", "reset", "--local", "--no-seed",
    "--version", "20260725160000",
  );
  const fixture = await seedPreSingletonDatabase();
  cli("migration", "up", "--local");

  const agents = await fixture.db.from("agents")
    .select("id,name,created_by,updated_by")
    .eq("institution_id", fixture.institution.id);
  assert(!agents.error, agents.error?.message ?? "Agent query failed.");
  assert(agents.data.length === 1, "Migration did not leave exactly one agent.");
  assert(
    agents.data[0].name === fixture.institution.name,
    "Replacement agent name differs from institution name.",
  );
  assert(
    agents.data[0].created_by === fixture.actorId
      && agents.data[0].updated_by === fixture.actorId,
    "Replacement creator fields differ from institution creator.",
  );
  assert(
    !fixture.oldAgentIds.includes(agents.data[0].id),
    "A legacy agent was retained.",
  );

  const config = await fixture.db.from("web_scrape_configs")
    .select("target_agent_id")
    .eq("id", fixture.configId)
    .single();
  assert(!config.error, config.error?.message ?? "Config query failed.");
  assert(
    config.data.target_agent_id === agents.data[0].id,
    "Scrape config was not repointed to the replacement agent.",
  );

  const run = await fixture.db.from("web_scrape_runs")
    .select("id")
    .eq("id", fixture.runId)
    .single();
  assert(!run.error && run.data.id === fixture.runId, "Scrape run was not retained.");

  const candidate = await fixture.db.from("web_scrape_item_revisions")
    .select("id,state")
    .eq("id", fixture.candidateId)
    .single();
  assert(
    !candidate.error
      && candidate.data.id === fixture.candidateId
      && candidate.data.state === "ready_for_review",
    "Scrape candidate was not retained.",
  );

  const skills = await fixture.db.from("skills")
    .select("id")
    .eq("institution_id", fixture.institution.id);
  assert(!skills.error && skills.data.length === 0, "Legacy agent skills were retained.");

  const duplicate = await fixture.db.from("agents").insert({
    institution_id: fixture.institution.id,
    name: "Forbidden second agent",
    created_by: fixture.actorId,
    updated_by: fixture.actorId,
  });
  assert(duplicate.error?.code === "23505", "A second agent was not rejected.");
} finally {
  cli("db", "reset", "--local", "--no-seed");
}
```

This script is an integration test for the real migration: it resets only the
local database to the immediately preceding version, seeds two legacy agents,
agent-owned data, one scrape configuration, and one run, applies pending
migrations, asserts the approved cutover semantics, then restores a clean
fully migrated local database even after an assertion failure.

Run:

```bash
cd systems/platform/web
VERIFY_LOCAL_MIGRATION_UPGRADE=true node scripts/verify-workspace-agent-migration.mjs
```

Expected: exit 0 after proving one new same-name agent, removed legacy IDs and
Skill, repointed configuration, retained run/candidate history, and unique
rejection.

- [ ] **Step 6: Run the focused tests and verify GREEN**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/workspace-singleton-agent-migration.test.ts
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/migration-contract.test.ts
```

Expected: unit test PASS; hosted catalog test PASS when the explicit integration environment gate is enabled, otherwise it is reported as skipped.

- [ ] **Step 7: Commit the database invariant**

```bash
git add \
  systems/platform/web/supabase/migrations/20260725170000_workspace_singleton_agent.sql \
  systems/platform/web/tests/unit/workspace-singleton-agent-migration.test.ts \
  systems/platform/web/scripts/verify-workspace-agent-migration.mjs \
  systems/platform/web/tests/integration/migration-contract.test.ts
git commit -m "feat: enforce one workspace agent"
```

---

### Task 2: Singleton Resolver and Direct Agent Entry Point

**Files:**
- Create: `systems/platform/web/lib/agents/workspace-agent.ts`
- Create: `systems/platform/web/tests/unit/workspace-agent.test.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/page.tsx`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts`
- Modify: `systems/platform/web/lib/agents/schema.ts`
- Modify: `systems/platform/web/components/agents/identity-section.tsx`
- Modify: `systems/platform/web/tests/unit/agent-schema.test.ts`
- Modify: `systems/platform/web/lib/workspace/overview.ts`
- Modify: `systems/platform/web/tests/unit/workspace-summary.test.ts`
- Delete: `systems/platform/web/components/agents/agent-collection.tsx`
- Delete: `systems/platform/web/lib/agents/queries.ts`
- Delete: `systems/platform/web/tests/components/agent-collection.test.tsx`
- Delete: `systems/platform/web/tests/unit/agent-query.test.ts`

**Interfaces:**
- Produces `WorkspaceAgent = { id: string; name: string }`.
- Produces `WorkspaceAgentInvariantError` with `code: "WORKSPACE_AGENT_INVARIANT"`, `institutionId`, and `count`.
- Produces `requireSingleWorkspaceAgent(institutionId: string, agents: readonly WorkspaceAgent[]): WorkspaceAgent`.
- Produces `getWorkspaceAgent(institutionId: string): Promise<WorkspaceAgent>`.
- Consumes the resolver from the agent page now and the scraping action in Task 4.

- [ ] **Step 1: Write the failing resolver and name-bound tests**

Create `tests/unit/workspace-agent.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  WorkspaceAgentInvariantError,
  requireSingleWorkspaceAgent,
} from "@/lib/agents/workspace-agent";

const institutionId = "00000000-0000-4000-8000-000000000101";
const agent = {
  id: "00000000-0000-4000-8000-000000000102",
  name: "Dinas Informasi",
};

describe("workspace agent invariant", () => {
  it("returns the only workspace agent", () => {
    expect(requireSingleWorkspaceAgent(institutionId, [agent])).toEqual(agent);
  });

  it.each([[], [agent, { ...agent, id: "00000000-0000-4000-8000-000000000103" }]])(
    "rejects an invariant count of %s",
    (agents) => {
      expect(() => requireSingleWorkspaceAgent(institutionId, agents))
        .toThrow(WorkspaceAgentInvariantError);
      try {
        requireSingleWorkspaceAgent(institutionId, agents);
      } catch (error) {
        expect(error).toMatchObject({
          code: "WORKSPACE_AGENT_INVARIANT",
          institutionId,
          count: agents.length,
        });
      }
    },
  );
});
```

Append to `tests/unit/agent-schema.test.ts`:

```ts
it("aligns editable agent names with the 160-character institution limit", () => {
  expect(agentDraftSchema.safeParse({
    ...validDraft,
    name: "a".repeat(160),
  }).success).toBe(true);
  expect(agentDraftSchema.safeParse({
    ...validDraft,
    name: "a".repeat(161),
  }).success).toBe(false);
});
```

- [ ] **Step 2: Run the tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/workspace-agent.test.ts \
  tests/unit/agent-schema.test.ts
```

Expected: FAIL because `workspace-agent.ts` is missing and the agent schema still rejects 160 characters.

- [ ] **Step 3: Implement the server-only singleton resolver**

Create `lib/agents/workspace-agent.ts`:

```ts
import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";

export type WorkspaceAgent = {
  id: string;
  name: string;
};

export class WorkspaceAgentInvariantError extends Error {
  readonly code = "WORKSPACE_AGENT_INVARIANT" as const;

  constructor(
    readonly institutionId: string,
    readonly count: number,
  ) {
    super(`Workspace ${institutionId} must contain exactly one agent; found ${count}.`);
    this.name = "WorkspaceAgentInvariantError";
  }
}

export function requireSingleWorkspaceAgent(
  institutionId: string,
  agents: readonly WorkspaceAgent[],
): WorkspaceAgent {
  if (agents.length !== 1) {
    throw new WorkspaceAgentInvariantError(institutionId, agents.length);
  }
  return agents[0];
}

export async function getWorkspaceAgent(
  institutionId: string,
): Promise<WorkspaceAgent> {
  const parsedInstitutionId = z.uuid().parse(institutionId);
  const { data, error } = await createAdminSupabase()
    .from("agents")
    .select("id,name")
    .eq("institution_id", parsedInstitutionId)
    .limit(2);
  if (error) throw new Error("Agent workspace tidak dapat dimuat.");
  return requireSingleWorkspaceAgent(parsedInstitutionId, data);
}
```

The two-row limit distinguishes zero, one, and duplicate states without serializing obsolete collection data into a Server Component.

- [ ] **Step 4: Route the Agent & Skill entry point directly**

Replace `app/(management)/workspace/[institutionSlug]/agent/page.tsx` with:

```tsx
import { redirect } from "next/navigation";
import { getWorkspaceAgent } from "@/lib/agents/workspace-agent";
import { requireInstitutionAdmin } from "@/lib/auth/access";

export default async function WorkspaceAgentPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const agent = await getWorkspaceAgent(membership.institutionId);
  redirect(`/workspace/${institutionSlug}/agent/${agent.id}`);
}
```

Remove only `createAgentAction` and its `redirect`/admin-client imports from `agent/actions.ts`. Keep `saveAgentAction`, `loadLatestAgentAction`, and `duplicateSkillWithPackageAction` unchanged so optimistic locking and editor behavior stay intact.

Delete the obsolete list component, collection query, and their two tests listed in this task.

- [ ] **Step 5: Align editable names and remove create-agent recovery copy**

In `lib/agents/schema.ts`, change only the agent identity name in `agentDraftSchema`:

```ts
name: z.string().trim().min(2).max(160),
```

Do not change the separate Skill name limit.

In `components/agents/identity-section.tsx`, set:

```tsx
<Input aria-label="Nama agent" maxLength={160} {...register("name")} />
```

In `lib/workspace/overview.ts`, replace the zero-agent blocker and next action with invariant-repair copy:

```ts
...(!input.agents.length
  ? [{ label: "Invariant agent workspace bermasalah", href: `${base}/agent` }]
  : []),
```

```ts
const nextAction = !input.agents.length
  ? { label: "Periksa Agent & Skill", href: `${base}/agent` }
  : unconfiguredAgent
```

Update the zero-agent assertion in `workspace-summary.test.ts`:

```ts
expect(view.nextAction).toEqual({
  label: "Periksa Agent & Skill",
  href: "/workspace/ppid-bojonegoro/agent",
});
expect(view.blockers[0]?.label).toBe("Invariant agent workspace bermasalah");
```

- [ ] **Step 6: Run focused tests and typecheck**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/workspace-agent.test.ts \
  tests/unit/agent-schema.test.ts \
  tests/unit/workspace-summary.test.ts \
  tests/components/agent-editor.test.tsx
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS; no remaining import references to `AgentCollection`, `getAgentCollection`, `parseAgentCollectionQuery`, or `createAgentAction`.

- [ ] **Step 7: Commit the singleton application boundary**

```bash
git add -A -- \
  systems/platform/web/lib/agents/workspace-agent.ts \
  systems/platform/web/lib/agents/queries.ts \
  systems/platform/web/lib/agents/schema.ts \
  systems/platform/web/components/agents/agent-collection.tsx \
  systems/platform/web/components/agents/identity-section.tsx \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/page.tsx' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts' \
  systems/platform/web/lib/workspace/overview.ts \
  systems/platform/web/tests/unit/workspace-agent.test.ts \
  systems/platform/web/tests/unit/agent-schema.test.ts \
  systems/platform/web/tests/unit/workspace-summary.test.ts \
  systems/platform/web/tests/components/agent-collection.test.tsx \
  systems/platform/web/tests/unit/agent-query.test.ts
git commit -m "refactor: open the singleton workspace agent"
```

---

### Task 3: Trigger-Aware Fixtures, Bootstraps, and Database Behavior

**Files:**
- Create: `systems/platform/web/tests/helpers/workspace-agent.ts`
- Create: `systems/platform/web/tests/integration/workspace-agent-invariant.test.ts`
- Modify: every script, integration fixture, contract fixture, and agent E2E file listed under “Trigger-aware data builders” in the File Structure.

**Interfaces:**
- Produces `insertInstitutionWithDefaultAgent(db, input): Promise<{ institutionId: string; agentId: string; agentName: string; createdBy: string; updatedBy: string }>`.
- Optional input `agentName` renames the trigger agent after verifying its initial name; it never inserts a second agent.
- All test fixtures consume the trigger-created ID instead of calling `.from("agents").insert(...)`.

- [ ] **Step 1: Write the failing hosted invariant test**

Create `tests/integration/workspace-agent-invariant.test.ts`:

```ts
import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { insertInstitutionWithDefaultAgent } from "../helpers/workspace-agent";

const suite = integrationEnabled ? describe : describe.skip;

suite("workspace singleton agent invariant", () => {
  const db = integrationEnabled ? adminClient() : null;
  const institutionIds: string[] = [];
  const userIds: string[] = [];

  afterEach(async () => {
    for (const institutionId of institutionIds.splice(0)) {
      await db!.from("institutions").delete().eq("id", institutionId);
    }
    for (const userId of userIds.splice(0)) {
      await db!.auth.admin.deleteUser(userId);
    }
  });

  it("creates one same-name agent and blocks a second agent", async () => {
    const suffix = crypto.randomUUID();
    const email = `singleton-${suffix}@example.invalid`;
    const user = await db!.auth.admin.createUser({ email, email_confirm: true });
    if (user.error) throw user.error;
    userIds.push(user.data.user.id);
    await db!.from("profiles").upsert({ id: user.data.user.id, email });

    const created = await insertInstitutionWithDefaultAgent(db!, {
      name: `Singleton Institution ${suffix}`,
      slug: `singleton-${suffix}`,
      createdBy: user.data.user.id,
    });
    institutionIds.push(created.institutionId);

    expect(created).toMatchObject({
      agentName: `Singleton Institution ${suffix}`,
      createdBy: user.data.user.id,
      updatedBy: user.data.user.id,
    });

    const rows = await db!.from("agents")
      .select("id")
      .eq("institution_id", created.institutionId);
    expect(rows.error).toBeNull();
    expect(rows.data).toHaveLength(1);

    const duplicate = await db!.from("agents").insert({
      institution_id: created.institutionId,
      name: "Second agent",
      created_by: user.data.user.id,
      updated_by: user.data.user.id,
    });
    expect(duplicate.error).toMatchObject({ code: "23505" });
  });
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/workspace-agent-invariant.test.ts
```

Expected: FAIL because `tests/helpers/workspace-agent.ts` does not exist.

- [ ] **Step 3: Add the reusable trigger-aware builder**

Create `tests/helpers/workspace-agent.ts`:

```ts
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

export async function insertInstitutionWithDefaultAgent(
  db: SupabaseClient<Database>,
  input: {
    name: string;
    slug: string;
    createdBy: string;
    agentName?: string;
  },
) {
  const institution = await db.from("institutions")
    .insert({
      name: input.name,
      slug: input.slug,
      created_by: input.createdBy,
    })
    .select("id")
    .single();
  if (institution.error) throw institution.error;

  const initialAgent = await db.from("agents")
    .select("id,name,created_by,updated_by")
    .eq("institution_id", institution.data.id)
    .single();
  if (initialAgent.error) throw initialAgent.error;
  if (initialAgent.data.name !== input.name) {
    throw new Error("Trigger agent name did not match its institution.");
  }

  let agent = initialAgent.data;
  if (input.agentName && input.agentName !== input.name) {
    const renamed = await db.from("agents")
      .update({ name: input.agentName, updated_by: input.createdBy })
      .eq("id", initialAgent.data.id)
      .eq("institution_id", institution.data.id)
      .select("id,name,created_by,updated_by")
      .single();
    if (renamed.error) throw renamed.error;
    agent = renamed.data;
  }

  return {
    institutionId: institution.data.id,
    agentId: agent.id,
    agentName: agent.name,
    createdBy: agent.created_by,
    updatedBy: agent.updated_by,
  };
}
```

- [ ] **Step 4: Convert all database fixtures to consume the trigger agent**

For each trigger-affected test file listed in this task’s File Structure, import `insertInstitutionWithDefaultAgent` and replace the institution-plus-agent insert pair with an explicit call. Use one call per institution:

```ts
const tenantA = await insertInstitutionWithDefaultAgent(admin!, {
  name: `Save tenant A ${suffix}`,
  slug: `save-a-${suffix}`,
  createdBy: platformId,
  agentName: "Agent save A",
});
institutionAId = tenantA.institutionId;
agentAId = tenantA.agentId;
```

Apply these exact ownership rules:

- `save-agent-draft`, `publication`, `skill-package-revisions`, and `skill-package-security`: create two institutions and use each institution’s returned agent for cross-tenant assertions.
- `rls`: keep agent names `"Agent A"` and `"Agent B"` through `agentName`, then preserve the existing RLS expected rows.
- `security-boundaries`: use the returned agent from Task16 institution A; institution B retains its own unused trigger agent.
- `attachment-review`, `attachment-schema`, `gov-agent-http`, `gov-agent-repository`, `gov-agent-schema`, `sandbox-review-regressions`, `ppid-publication-lifecycle`, `skill-evaluation-security`, and `contract/sandbox`: remove their explicit agent insert and use the returned ID from their single institution.
- `skill-evaluation-security`: remove the redundant direct agent delete from
  `afterAll`; deleting the institution remains the cleanup path and cascades its
  singleton agent.
- No converted fixture may use `.from("agents").insert(...)`.

In `tests/integration/helpers/supabase.ts`, replace the direct agent insert in `seedKnowledgeFixture` with the builder result, then update that row to `status: "published"` before creating its version:

```ts
const workspace = await insertInstitutionWithDefaultAgent(db, {
  name: `LightRAG ${suffix}`,
  slug: `lightrag-${suffix}`,
  createdBy: adminId,
  agentName: `LightRAG Agent ${suffix}`,
});
const institutionId = workspace.institutionId;
const agentId = workspace.agentId;
await db.from("agents")
  .update({ status: "published", updated_by: adminId })
  .eq("id", agentId)
  .eq("institution_id", institutionId);
```

Use `agentId` for the version and return value.

- [ ] **Step 5: Convert bootstraps to verify/configure the singleton**

In `scripts/bootstrap-accounts.ts`, after either finding or inserting the institution, query:

```ts
const { data: agent, error: agentError } = await supabase
  .from("agents")
  .select("id,name")
  .eq("institution_id", institutionId)
  .single();
if (agentError || !agent) {
  throw new Error(`Default agent verification failed: ${agentError?.message}`);
}
console.log(`  Default agent ready (id: ${agent.id}, name: ${agent.name})`);
```

Retain an `institutionId` variable in both the existing and created branches.

Replace `ensureAgent` in `scripts/bootstrap-ppid-mvp.ts` with a singleton query followed by an idempotent configuration update:

```ts
const existing = await supabase.from("agents")
  .select("id,lock_version")
  .eq("institution_id", institutionId)
  .single();
if (existing.error) {
  throw new Error(`Workspace agent lookup failed: ${existing.error.message}`);
}
const configured = await supabase.from("agents")
  .update({
    name: "PPID Agent",
    description: "Asisten pelayanan informasi publik PPID Kabupaten Bojonegoro.",
    instructions: "Bantu pemohon mengecek status permohonan dan mengajukan permohonan informasi publik. Gunakan data resmi PPID.",
    fallback_message: "Informasi belum tersedia. Silakan hubungi PPID secara langsung.",
    updated_by: adminId,
  })
  .eq("id", existing.data.id)
  .eq("institution_id", institutionId)
  .select("id,lock_version")
  .single();
if (configured.error) {
  throw new Error(`Workspace agent configuration failed: ${configured.error.message}`);
}
return { agentId: configured.data.id, lockVersion: configured.data.lock_version };
```

Remove the now-unused `randomUUID` import only if no other function in that script consumes it.

- [ ] **Step 6: Convert rendered agent journeys to direct entry**

In each of `agent-management.spec.ts`, `agent-skill-studio.spec.ts`, and `agent-skill-evaluation.spec.ts`, replace the create-button sequence with:

```ts
await page.goto(`${base}/agent`);
await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);
const agentId = page.url().split("/").at(-1)!;
```

Then keep the existing editor fill/save work and cross-tenant bookmark assertion. Rename helper functions from `createAgent` to `configureWorkspaceAgent` where applicable.

- [ ] **Step 7: Run trigger-aware regression tests**

Run:

```bash
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/workspace-agent-invariant.test.ts \
  tests/integration/save-agent-draft.test.ts \
  tests/integration/rls.test.ts \
  tests/integration/publication.test.ts \
  tests/integration/skill-package-revisions.test.ts \
  tests/integration/skill-package-security.test.ts \
  tests/integration/security-boundaries.test.ts \
  tests/integration/web-scrape-control-plane.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: enabled hosted suites PASS; gated suites skip cleanly; `rg -n -U '\.from\(["'"]agents["'"]\)\s*\n?\s*\.insert' systems/platform/web/tests systems/platform/web/scripts` finds only the deliberate second-agent rejection in `workspace-agent-invariant.test.ts`.

- [ ] **Step 8: Commit trigger-aware fixtures**

```bash
git add \
  systems/platform/web/tests/helpers/workspace-agent.ts \
  systems/platform/web/tests/integration/workspace-agent-invariant.test.ts \
  systems/platform/web/tests/integration/helpers/supabase.ts \
  systems/platform/web/tests/integration/attachment-review.test.ts \
  systems/platform/web/tests/integration/attachment-schema.test.ts \
  systems/platform/web/tests/integration/gov-agent-http.test.ts \
  systems/platform/web/tests/integration/gov-agent-repository.test.ts \
  systems/platform/web/tests/integration/gov-agent-schema.test.ts \
  systems/platform/web/tests/integration/ppid-publication-lifecycle.test.ts \
  systems/platform/web/tests/integration/publication.test.ts \
  systems/platform/web/tests/integration/rls.test.ts \
  systems/platform/web/tests/integration/sandbox-review-regressions.test.ts \
  systems/platform/web/tests/integration/save-agent-draft.test.ts \
  systems/platform/web/tests/integration/security-boundaries.test.ts \
  systems/platform/web/tests/integration/skill-evaluation-security.test.ts \
  systems/platform/web/tests/integration/skill-package-revisions.test.ts \
  systems/platform/web/tests/integration/skill-package-security.test.ts \
  systems/platform/web/tests/contract/sandbox.test.ts \
  systems/platform/web/tests/e2e/agent-management.spec.ts \
  systems/platform/web/tests/e2e/agent-skill-studio.spec.ts \
  systems/platform/web/tests/e2e/agent-skill-evaluation.spec.ts \
  systems/platform/web/scripts/bootstrap-accounts.ts \
  systems/platform/web/scripts/bootstrap-ppid-mvp.ts
git commit -m "test: consume trigger-created workspace agents"
```

---

### Task 4: Server-Derived Scraping Target

**Files:**
- Modify: `systems/platform/web/lib/web-scraping/schema.ts`
- Modify: `systems/platform/web/lib/web-scraping/types.ts`
- Modify: `systems/platform/web/lib/web-scraping/repository.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/new/page.tsx`
- Modify: `systems/platform/web/components/web-scraping/configuration-wizard.tsx`
- Modify: `systems/platform/web/tests/unit/web-scrape-schema.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-actions.test.ts`
- Modify: `systems/platform/web/tests/components/web-scrape-wizard.test.tsx`
- Modify: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`

**Interfaces:**
- Produces `scrapeConfigInputSchema` and `ScrapeConfigInput` with no `targetAgentId`.
- Produces `scrapeConfigCreateSchema` and `ScrapeConfigCreateInput` with required `targetAgentId: string`.
- `WebScrapeRepository.createConfig` accepts `config: ScrapeConfigCreateInput`.
- `createConfigurationAction(institutionSlug: string, input: unknown)` returns `Promise<ManagementActionResult<{ id: string }>>`.
- Consumes `getWorkspaceAgent(institutionId)` from Task 2 after `requireInstitutionAdmin`.

- [ ] **Step 1: Write failing schema and action tests**

Update the valid browser fixture in `web-scrape-schema.test.ts` by removing `targetAgentId`, import `scrapeConfigCreateSchema`, and add:

```ts
it("keeps the browser input target-free and requires a target after enrichment", () => {
  expect(scrapeConfigInputSchema.parse(bounded)).not.toHaveProperty("targetAgentId");
  expect(() => scrapeConfigInputSchema.parse({
    ...bounded,
    targetAgentId: "00000000-0000-4000-8000-000000000001",
  })).toThrow();
  expect(scrapeConfigCreateSchema.parse({
    ...bounded,
    targetAgentId: "00000000-0000-4000-8000-000000000001",
  }).targetAgentId).toBe("00000000-0000-4000-8000-000000000001");
});
```

Create `tests/unit/web-scrape-actions.test.ts` with hoisted mocks:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceAgentInvariantError } from "@/lib/agents/workspace-agent";

const mocks = vi.hoisted(() => ({
  requireInstitutionAdmin: vi.fn(),
  getWorkspaceAgent: vi.fn(),
  createConfig: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/access", () => ({
  requireInstitutionAdmin: mocks.requireInstitutionAdmin,
}));
vi.mock("@/lib/agents/workspace-agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agents/workspace-agent")>();
  return { ...actual, getWorkspaceAgent: mocks.getWorkspaceAgent };
});
vi.mock("@/lib/web-scraping/repository", () => ({
  createWebScrapeRepository: () => ({ createConfig: mocks.createConfig }),
}));

import { createConfigurationAction } from "@/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions";

const actorId = "00000000-0000-4000-8000-000000000201";
const institutionId = "00000000-0000-4000-8000-000000000202";
const agentId = "00000000-0000-4000-8000-000000000203";
const configId = "00000000-0000-4000-8000-000000000204";
const input = {
  name: "PPID Scrape",
  operation: "scrape",
  seedUrls: ["https://ppid.example.go.id/"],
  allowedDomains: ["ppid.example.go.id"],
  includePaths: [],
  excludePaths: [],
  maxPages: null,
  maxDepth: null,
  maxItems: null,
  maxDocumentBytes: 10_485_760,
  oldestContentDate: null,
  assetTypes: ["pdf"],
  noiseSelectors: [],
  candidateRetentionDays: 30,
  scheduleCron: null,
  timezone: "Asia/Jakarta",
  authenticationMode: "public",
} as const;

describe("web scrape create action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireInstitutionAdmin.mockResolvedValue({
      actor: { id: actorId },
      membership: { institutionId },
    });
    mocks.getWorkspaceAgent.mockResolvedValue({ id: agentId, name: "PPID" });
    mocks.createConfig.mockResolvedValue(configId);
  });

  it("authorizes then injects the singleton agent", async () => {
    const result = await createConfigurationAction("ppid", input);
    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("ppid");
    expect(mocks.getWorkspaceAgent).toHaveBeenCalledWith(institutionId);
    expect(mocks.createConfig).toHaveBeenCalledWith({
      actorId,
      institutionId,
      config: { ...input, targetAgentId: agentId },
    });
    expect(result).toMatchObject({ status: "success", data: { id: configId } });
  });

  it("rejects a browser-supplied target before persistence", async () => {
    const result = await createConfigurationAction("ppid", {
      ...input,
      targetAgentId: "00000000-0000-4000-8000-000000000299",
    });
    expect(result.status).toBe("validation");
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("maps missing or duplicate agents to an invariant domain failure", async () => {
    mocks.getWorkspaceAgent.mockRejectedValue(
      new WorkspaceAgentInvariantError(institutionId, 0),
    );
    const result = await createConfigurationAction("ppid", input);
    expect(result).toMatchObject({
      status: "blocked",
      message: expect.stringMatching(/exactly one agent|tepat satu agent/i),
    });
  });
});
```

- [ ] **Step 2: Run the tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-schema.test.ts \
  tests/unit/web-scrape-actions.test.ts
```

Expected: FAIL because the schemas are not split and the action still parses `targetAgentId` from browser input.

- [ ] **Step 3: Split browser and server-enriched schemas**

Refactor `lib/web-scraping/schema.ts` around shared fields:

```ts
const scrapeConfigFields = {
  name: z.string().trim().min(2).max(200),
  operation: scrapeOperationSchema,
  seedUrls: z.array(httpUrl).min(1).max(100),
  allowedDomains: z.array(domain).min(1).max(100),
  includePaths: z.array(pathPattern).max(100),
  excludePaths: z.array(pathPattern).max(100),
  maxPages: z.number().int().min(1).max(1000).nullable(),
  maxDepth: z.number().int().min(1).max(10).nullable(),
  maxItems: z.number().int().min(1).max(5000).nullable(),
  maxDocumentBytes: z.number().int().min(1).max(104_857_600),
  oldestContentDate: z.iso.date().nullable(),
  assetTypes: z.array(z.enum(["pdf", "png", "jpeg", "webp", "docx", "xlsx", "pptx"])),
  noiseSelectors: z.array(safeSelector).max(50),
  candidateRetentionDays: z.number().int().min(1).max(365).default(30),
  scheduleCron: z.string().trim().min(9).max(100).nullable(),
  timezone: z.string().trim().min(1).max(100),
  authenticationMode: z.literal("public"),
};

type SharedScrapeConfig = z.infer<z.ZodObject<typeof scrapeConfigFields>>;

function validateOperation(
  value: SharedScrapeConfig,
  context: z.RefinementCtx,
) {
  if (
    (value.operation === "map" || value.operation === "crawl")
    && value.maxPages === null
    && value.maxDepth === null
    && value.maxItems === null
    && value.oldestContentDate === null
  ) {
    context.addIssue({
      code: "custom",
      path: ["maxPages"],
      message: "A collection bound is required.",
    });
  }
  if (value.operation !== "batch_scrape" && value.seedUrls.length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["seedUrls"],
      message: "Only Batch Scrape accepts multiple explicit URLs.",
    });
  }
}

export const scrapeConfigInputSchema = z
  .object(scrapeConfigFields)
  .strict()
  .superRefine(validateOperation);

export const scrapeConfigCreateSchema = z
  .object({ ...scrapeConfigFields, targetAgentId: z.uuid() })
  .strict()
  .superRefine(validateOperation);
```

In `types.ts`, derive the two types:

```ts
import type { z } from "zod";
import type {
  scrapeConfigCreateSchema,
  scrapeConfigInputSchema,
} from "./schema";

export type ScrapeConfigInput = z.infer<typeof scrapeConfigInputSchema>;
export type ScrapeConfigCreateInput = z.infer<typeof scrapeConfigCreateSchema>;
```

Remove the old handwritten `ScrapeConfigInput` declaration. Retain unrelated worker and candidate types.

In `repository.ts`, import `scrapeConfigCreateSchema` and `ScrapeConfigCreateInput`; change `createConfig` to accept the enriched type and parse with that schema before the RPC.

- [ ] **Step 4: Implement authenticated enrichment and safe action results**

Change `createConfigurationAction` to:

```ts
export async function createConfigurationAction(
  institutionSlug: string,
  input: unknown,
): Promise<ManagementActionResult<{ id: string }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = scrapeConfigInputSchema.safeParse(input);
  if (!parsed.success) {
    return managementFailure(
      "validation",
      "Periksa konfigurasi web scraping.",
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  try {
    const agent = await getWorkspaceAgent(membership.institutionId);
    const id = await createWebScrapeRepository().createConfig({
      actorId: actor.id,
      institutionId: membership.institutionId,
      config: { ...parsed.data, targetAgentId: agent.id },
    });
    refresh(institutionSlug);
    return managementSuccess("Konfigurasi web scraping dibuat.", { id });
  } catch (error) {
    if (error instanceof WorkspaceAgentInvariantError) {
      return managementFailure(
        "blocked",
        `Workspace harus memiliki tepat satu agent; ditemukan ${error.count}.`,
      );
    }
    return managementFailure(
      "unavailable",
      "Konfigurasi tidak dapat dibuat. Input Anda tetap tersedia.",
    );
  }
}
```

Add imports for `getWorkspaceAgent`, `WorkspaceAgentInvariantError`, `managementFailure`, `managementSuccess`, and `ManagementActionResult`.

In `new/page.tsx`, remove the empty `agents` array and inline action. Bind the exported action:

```tsx
const onSubmit = createConfigurationAction.bind(null, institutionSlug);

return <div className="flex flex-col gap-6">
  <ScrapingTabs institutionSlug={institutionSlug} active="configurations" />
  <ConfigurationWizard
    configurationsHref={`/workspace/${institutionSlug}/knowledge/web-scraping`}
    onSubmit={onSubmit}
  />
</div>;
```

- [ ] **Step 5: Remove target-agent UI and handle action failures without clearing state**

As the minimal secure intermediate version of `ConfigurationWizard`:

- Remove `AgentOption`, the `agents` prop, `targetAgentId` state, both payload properties, the target chooser, and the review row.
- Change `onSubmit` to return `ManagementActionResult<{ id: string }>` and add `configurationsHref: string`.
- In `handleSubmit`, keep all local state and map a non-success result into the existing review-step alert:

```ts
const actionResult = await onSubmit(result.data);
if (actionResult.status !== "success") {
  setError(actionResult.message);
  return;
}
router.push(configurationsHref);
```

Update the component test render call and assert:

```ts
expect(screen.queryByText("Target agent")).not.toBeInTheDocument();
expect(screen.queryByRole("button", { name: "PPID Agent" })).not.toBeInTheDocument();
expect(submit.mock.calls[0]?.[0]).not.toHaveProperty("targetAgentId");
```

- [ ] **Step 6: Preserve the internal RPC contract in integration**

In `web-scrape-control-plane.test.ts`, keep `targetAgentId: fixture.agentId` because this test calls the internal RPC directly. After creation, assert:

```ts
const stored = await db.from("web_scrape_configs")
  .select("target_agent_id")
  .eq("id", created.data!)
  .single();
expect(stored.error).toBeNull();
expect(stored.data?.target_agent_id).toBe(fixture.agentId);
```

- [ ] **Step 7: Run the secure-boundary tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-schema.test.ts \
  tests/unit/web-scrape-actions.test.ts \
  tests/components/web-scrape-wizard.test.tsx
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-control-plane.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS; browser/component/action test values contain no `targetAgentId`, while the internal repository/RPC payload does.

- [ ] **Step 8: Commit the server-derived target**

```bash
git add \
  systems/platform/web/lib/web-scraping/schema.ts \
  systems/platform/web/lib/web-scraping/types.ts \
  systems/platform/web/lib/web-scraping/repository.ts \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/actions.ts' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/new/page.tsx' \
  systems/platform/web/components/web-scraping/configuration-wizard.tsx \
  systems/platform/web/tests/unit/web-scrape-schema.test.ts \
  systems/platform/web/tests/unit/web-scrape-actions.test.ts \
  systems/platform/web/tests/components/web-scrape-wizard.test.tsx \
  systems/platform/web/tests/integration/web-scrape-control-plane.test.ts
git commit -m "fix: derive scrape target from workspace"
```

---

### Task 5: Operation-Aware Progressive Scraping Wizard

**Files:**
- Create: `systems/platform/web/lib/web-scraping/wizard.ts`
- Create: `systems/platform/web/components/web-scraping/multi-value-field.tsx`
- Create: `systems/platform/web/tests/unit/web-scrape-wizard-state.test.ts`
- Modify: `systems/platform/web/components/web-scraping/configuration-wizard.tsx`
- Modify: `systems/platform/web/tests/components/web-scrape-wizard.test.tsx`

**Interfaces:**
- Produces `WizardStep = 0 | 1 | 2 | 3`.
- Produces `SCRAPE_OPERATION_UI: Record<ScrapeOperation, { label: string; description: string }>`.
- Produces `createDefaultScrapeConfig(): ScrapeConfigInput`.
- Produces `normalizeScrapeOperation(input: ScrapeConfigInput, operation: ScrapeOperation): ScrapeConfigInput`.
- Produces `validateScrapeWizardStep(input: ScrapeConfigInput, step: WizardStep): ScrapeWizardErrors`.
- Produces `MultiValueField` with accessible add and per-item remove controls.

- [ ] **Step 1: Write failing pure wizard-state tests**

Create `tests/unit/web-scrape-wizard-state.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  createDefaultScrapeConfig,
  normalizeScrapeOperation,
  validateScrapeWizardStep,
} from "@/lib/web-scraping/wizard";

describe("web scrape wizard state", () => {
  it("starts public-only without any browser target", () => {
    const input = createDefaultScrapeConfig();
    expect(input).toMatchObject({
      operation: "scrape",
      authenticationMode: "public",
      candidateRetentionDays: 30,
      timezone: "Asia/Jakarta",
    });
    expect(input).not.toHaveProperty("targetAgentId");
  });

  it("drops extra URLs and crawl-only scheduling when changing operation", () => {
    const crawl = {
      ...createDefaultScrapeConfig(),
      operation: "crawl" as const,
      seedUrls: ["https://one.example.go.id", "https://two.example.go.id"],
      scheduleCron: "0 8 * * *",
    };
    expect(normalizeScrapeOperation(crawl, "scrape")).toMatchObject({
      operation: "scrape",
      seedUrls: ["https://one.example.go.id"],
      scheduleCron: null,
    });
  });

  it("defers collection-bound errors until Limits but keeps URL errors in Basic", () => {
    const map = {
      ...createDefaultScrapeConfig(),
      name: "Map PPID",
      operation: "map" as const,
      seedUrls: ["bad-url"],
      allowedDomains: ["ppid.example.go.id"],
    };
    expect(validateScrapeWizardStep(map, 0)).toHaveProperty("seedUrls");

    map.seedUrls = ["https://ppid.example.go.id"];
    expect(validateScrapeWizardStep(map, 0)).not.toHaveProperty("maxPages");
    expect(validateScrapeWizardStep(map, 2)).toHaveProperty("maxPages");
  });
});
```

- [ ] **Step 2: Expand failing component coverage**

Replace the single wizard component test with these behaviors:

```tsx
it("never renders or submits a target-agent control", async () => {
  const { submit } = renderWizard();
  expect(screen.queryByText(/target agent/i)).not.toBeInTheDocument();
  await completeValidScrape();
  await userEvent.click(screen.getByRole("button", { name: "Create configuration" }));
  expect(submit.mock.calls[0]?.[0]).not.toHaveProperty("targetAgentId");
});

it.each([
  ["Scrape", ["Maximum document size", "Noise selectors", "Candidate retention"], ["Maximum depth", "Schedule"]],
  ["Batch Scrape", ["Explicit URLs", "Maximum items", "Asset types"], ["Maximum depth", "Schedule"]],
  ["Map", ["Maximum pages", "Maximum depth", "Oldest content date"], ["Asset types", "Schedule"]],
  ["Crawl", ["Maximum pages", "Maximum depth", "Asset types", "Schedule", "Timezone"], []],
])("shows relevant %s controls", async (operation, visible, hidden) => {
  renderWizard();
  await userEvent.click(screen.getByRole("radio", { name: operation }));
  await openLimitsStepWithValidCommonFields(operation);
  for (const label of visible) {
    expect(screen.getByLabelText(label)).toBeInTheDocument();
  }
  for (const label of hidden) {
    expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  }
});

it("adds and removes domains, paths, selectors, URLs, and asset types", async () => {
  renderWizard();
  await userEvent.click(screen.getByRole("radio", { name: "Batch Scrape" }));
  await addValue("Explicit URLs", "https://one.example.go.id");
  await addValue("Explicit URLs", "https://two.example.go.id");
  await userEvent.click(screen.getByRole("button", {
    name: "Remove https://one.example.go.id",
  }));
  expect(screen.queryByText("https://one.example.go.id")).not.toBeInTheDocument();
  expect(screen.getByText("https://two.example.go.id")).toBeInTheDocument();
});

it("attaches domain and path errors to their scope fields", async () => {
  renderWizard();
  await userEvent.click(screen.getByRole("radio", { name: "Map" }));
  await userEvent.type(screen.getByLabelText("Name"), "Invalid scope");
  await userEvent.type(
    screen.getByLabelText("Seed URL"),
    "https://example.go.id/map",
  );
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  await addValue("Allowed domains", "not a domain");
  await addValue("Include paths", "missing-leading-slash");
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByLabelText("Allowed domains").closest('[data-slot="field"]'))
    .toHaveAttribute("data-invalid", "true");
  expect(screen.getByLabelText("Include paths").closest('[data-slot="field"]'))
    .toHaveAttribute("data-invalid", "true");
});

it("attaches selector and collection-bound errors in Limits", async () => {
  renderWizard();
  await openLimitsStepWithValidCommonFields("Crawl");
  await addValue("Noise selectors", "script:has(input[name=password])");
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByLabelText("Noise selectors").closest('[data-slot="field"]'))
    .toHaveAttribute("data-invalid", "true");
  expect(screen.getByLabelText("Maximum pages").closest('[data-slot="field"]'))
    .toHaveAttribute("data-invalid", "true");
  expect(screen.getByText("A collection bound is required."))
    .toBeInTheDocument();
});

it("labels field errors and retains review input after a server failure", async () => {
  const submit = vi.fn().mockResolvedValue({
    status: "blocked",
    message: "Workspace harus memiliki tepat satu agent; ditemukan 0.",
  });
  renderWizard(submit);
  await completeValidCrawl("Berita retained");
  await userEvent.click(screen.getByRole("button", { name: "Create configuration" }));
  expect(screen.getByRole("alert")).toHaveTextContent("tepat satu agent");
  expect(screen.getByText("Berita retained")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByLabelText("Name")).toHaveValue("Berita retained");
});
```

Define `renderWizard`, `completeValidScrape`, `openLimitsStepWithValidCommonFields`, `addValue`, and `completeValidCrawl` in the test file with concrete Testing Library interactions; do not bypass the UI by mutating component state.

- [ ] **Step 3: Run the new tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-wizard-state.test.ts \
  tests/components/web-scrape-wizard.test.tsx
```

Expected: FAIL because the helper and multi-value component do not exist and operation-specific controls are not rendered.

- [ ] **Step 4: Implement pure defaults, normalization, and progressive validation**

Create `lib/web-scraping/wizard.ts`:

```ts
import { scrapeConfigInputSchema } from "./schema";
import type { ScrapeConfigInput, ScrapeOperation } from "./types";

export type WizardStep = 0 | 1 | 2 | 3;
export type ScrapeWizardErrors = Partial<
  Record<keyof ScrapeConfigInput, string[]>
>;

export const SCRAPE_OPERATION_UI: Record<
  ScrapeOperation,
  { label: string; description: string }
> = {
  scrape: {
    label: "Scrape",
    description: "Fetch one explicit public page and its selected assets.",
  },
  batch_scrape: {
    label: "Batch Scrape",
    description: "Fetch one or more explicit public URLs without discovery.",
  },
  map: {
    label: "Map",
    description: "Discover bounded URLs without downloading document assets.",
  },
  crawl: {
    label: "Crawl",
    description: "Discover and fetch bounded public content, optionally on a schedule.",
  },
};

const STEP_FIELDS: Record<WizardStep, ReadonlySet<keyof ScrapeConfigInput>> = {
  0: new Set(["name", "operation", "seedUrls"]),
  1: new Set([
    "allowedDomains",
    "includePaths",
    "excludePaths",
    "authenticationMode",
  ]),
  2: new Set([
    "maxPages",
    "maxDepth",
    "maxItems",
    "maxDocumentBytes",
    "oldestContentDate",
    "assetTypes",
    "noiseSelectors",
    "candidateRetentionDays",
    "scheduleCron",
    "timezone",
  ]),
  3: new Set([
    "name", "operation", "seedUrls", "allowedDomains", "includePaths",
    "excludePaths", "maxPages", "maxDepth", "maxItems",
    "maxDocumentBytes", "oldestContentDate", "assetTypes",
    "noiseSelectors", "candidateRetentionDays", "scheduleCron",
    "timezone", "authenticationMode",
  ]),
};

export function createDefaultScrapeConfig(): ScrapeConfigInput {
  return {
    name: "",
    operation: "scrape",
    seedUrls: [],
    allowedDomains: [],
    includePaths: [],
    excludePaths: [],
    maxPages: null,
    maxDepth: null,
    maxItems: null,
    maxDocumentBytes: 10_485_760,
    oldestContentDate: null,
    assetTypes: ["pdf"],
    noiseSelectors: [],
    candidateRetentionDays: 30,
    scheduleCron: null,
    timezone: "Asia/Jakarta",
    authenticationMode: "public",
  };
}

export function normalizeScrapeOperation(
  input: ScrapeConfigInput,
  operation: ScrapeOperation,
): ScrapeConfigInput {
  return {
    ...input,
    operation,
    seedUrls: operation === "batch_scrape"
      ? input.seedUrls
      : input.seedUrls.slice(0, 1),
    assetTypes: operation === "map" ? [] : input.assetTypes,
    scheduleCron: operation === "crawl" ? input.scheduleCron : null,
  };
}

export function validateScrapeWizardStep(
  input: ScrapeConfigInput,
  step: WizardStep,
): ScrapeWizardErrors {
  const parsed = scrapeConfigInputSchema.safeParse(input);
  if (parsed.success) return {};
  const allowed = STEP_FIELDS[step];
  const errors: ScrapeWizardErrors = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (typeof field !== "string" || !allowed.has(field as keyof ScrapeConfigInput)) {
      continue;
    }
    const key = field as keyof ScrapeConfigInput;
    errors[key] = [...(errors[key] ?? []), issue.message];
  }
  return errors;
}
```

- [ ] **Step 5: Implement accessible collection editing**

Create `components/web-scraping/multi-value-field.tsx` using the installed `Field`, `Input`, and `Button`:

```tsx
"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function MultiValueField({
  id,
  label,
  addLabel,
  placeholder,
  items,
  errors,
  onChange,
}: {
  id: string;
  label: string;
  addLabel: string;
  placeholder: string;
  items: string[];
  errors?: string[];
  onChange: (items: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const invalid = Boolean(errors?.length);

  function add() {
    const value = draft.trim();
    if (value && !items.includes(value)) onChange([...items, value]);
    setDraft("");
  }

  return <Field data-invalid={invalid}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <div className="flex gap-2">
      <Input
        id={id}
        aria-invalid={invalid}
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
      />
      <Button type="button" variant="outline" onClick={add}>{addLabel}</Button>
    </div>
    {items.length ? <ul className="flex flex-col gap-2">
      {items.map((item) => <li key={item} className="flex items-center gap-2">
        <span className="min-w-0 flex-1 break-all text-sm">{item}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${item}`}
          onClick={() => onChange(items.filter((candidate) => candidate !== item))}
        >
          <X data-icon="inline-start" aria-hidden="true" />
        </Button>
      </li>)}
    </ul> : null}
    <FieldError errors={errors?.map((message) => ({ message }))} />
  </Field>;
}
```

- [ ] **Step 6: Rebuild the four wizard steps from operation metadata**

In `configuration-wizard.tsx`:

- Keep `"use client"` and use `useRouter`, `useState`, and `useTransition`.
- Store one `ScrapeConfigInput` from `createDefaultScrapeConfig`, one `ScrapeWizardErrors`, one review submission message, and `WizardStep`.
- Render operation choices with `FieldSet`, `FieldLegend`, `FieldDescription`, `ToggleGroup value={[input.operation]}`, and `ToggleGroupItem` with `role="radio"`.
- Basic: Name plus a single URL `Input` for Scrape/Map/Crawl or `MultiValueField` labelled `Explicit URLs` for Batch Scrape.
- Scope: `MultiValueField` for allowed domains, include paths, and exclude paths; render a checked disabled `Switch` labelled `Public pages only`.
- Limits:
  - Scrape: asset types, maximum document size, noise selectors, candidate retention.
  - Batch Scrape: maximum items plus the Scrape controls.
  - Map: maximum pages, maximum depth, maximum items, oldest content date, candidate retention.
  - Crawl: Map controls plus asset types, maximum document size, noise selectors, schedule, timezone.
- Asset types use `ToggleGroup` and `ToggleGroupItem`, with the selected array passed directly as `value`.
- Each numeric input converts `""` to `null` where nullable and otherwise uses `Number(event.target.value)`.
- Continue calls `validateScrapeWizardStep(input, step)` and advances only when it returns no keys.
- Review calls step `3` validation, renders only fields relevant to the operation, and displays action failures in a `role="alert"` without resetting `input`.
- Buttons use the installed variants and a `Spinner` while the submission transition is pending.

Use this common field pattern for every control:

```tsx
<Field data-invalid={Boolean(errors.maxPages?.length)}>
  <FieldLabel htmlFor="max-pages">Maximum pages</FieldLabel>
  <Input
    id="max-pages"
    type="number"
    min={1}
    max={1000}
    aria-invalid={Boolean(errors.maxPages?.length)}
    value={input.maxPages ?? ""}
    onChange={(event) => setInput((current) => ({
      ...current,
      maxPages: event.target.value ? Number(event.target.value) : null,
    }))}
  />
  <FieldError errors={errors.maxPages?.map((message) => ({ message }))} />
</Field>
```

Use the exact operation change:

```ts
onValueChange={(values) => {
  const operation = values[0] as ScrapeOperation | undefined;
  if (operation) {
    setInput((current) => normalizeScrapeOperation(current, operation));
    setErrors({});
  }
}}
```

- [ ] **Step 7: Run the focused wizard tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-schema.test.ts \
  tests/unit/web-scrape-wizard-state.test.ts \
  tests/components/web-scrape-wizard.test.tsx \
  tests/unit/web-scrape-actions.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS for all four operation matrices, collection add/remove behavior, field-labelled validation, server failure retention, and target-free submission.

- [ ] **Step 8: Commit the operation-aware wizard**

```bash
git add \
  systems/platform/web/lib/web-scraping/wizard.ts \
  systems/platform/web/components/web-scraping/multi-value-field.tsx \
  systems/platform/web/components/web-scraping/configuration-wizard.tsx \
  systems/platform/web/tests/unit/web-scrape-wizard-state.test.ts \
  systems/platform/web/tests/components/web-scrape-wizard.test.tsx
git commit -m "feat: complete operation-aware scrape wizard"
```

---

### Task 6: Desktop/Mobile Acceptance and Full Verification

**Files:**
- Modify: `systems/platform/web/tests/e2e/web-scraping.spec.ts`
- Modify: `docs/quality/firecrawl-admin-scraping-acceptance.md`

**Interfaces:**
- Consumes: `platformE2EEnabled`, `withPlatformFixture`, and `login` from `tests/e2e/helpers/platform-fixture.ts`.
- Proves each operation creates a durable configuration through `/workspace/[slug]/knowledge/web-scraping/new`.
- Produces desktop and mobile screenshots under `/tmp` for manual visual review without adding binary baselines to the repository.

- [ ] **Step 1: Replace the obsolete skipped admin-route E2E with the real workspace flow**

Rewrite the configuration-creation portion of `tests/e2e/web-scraping.spec.ts` to:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login,
  platformE2EEnabled,
  withPlatformFixture,
  type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });

async function expectAccessible(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(
    scan.violations.filter(({ impact }) =>
      impact === "serious" || impact === "critical"
    ),
  ).toEqual([]);
}

async function createInstitutionAndMembership(
  page: Page,
  fixture: PlatformFixture,
) {
  const name = `Scraping Tenant ${fixture.tag}`;
  const slug = `scraping-${fixture.tag}`;
  await login(page, fixture.emails.platform);
  await page.goto("/platform");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(name);
  await page.getByLabel("Slug").fill(slug);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  const institution = await fixture.admin.from("institutions")
    .select("id")
    .eq("slug", slug)
    .single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  await page.getByRole("link", { name }).click();
  await page.getByLabel("Email admin instansi").fill(fixture.emails.tenantA);
  await page.getByRole("button", { name: "Kirim undangan" }).click();
  const invitation = await fixture.admin.from("invitations")
    .select("id")
    .eq("institution_id", institution.data.id)
    .eq("email", fixture.emails.tenantA)
    .single();
  if (invitation.error) throw invitation.error;
  await fixture.bridgeInvitation(invitation.data.id, fixture.emails.tenantA);
  return { base: `/workspace/${slug}`, institutionId: institution.data.id };
}
```

Wrap the new authenticated wizard journey in:

```ts
test.describe("workspace web scraping configuration wizard", () => {
  test.skip(
    !platformE2EEnabled(),
    "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true",
  );
});
```

Add a helper that fills the visible operation-specific fields through their labels, advances all four steps, and clicks `Create configuration`. For each operation use:

```ts
const cases = [
  { label: "Scrape", name: "E2E Scrape", url: "https://example.go.id/scrape" },
  {
    label: "Batch Scrape",
    name: "E2E Batch",
    urls: [
      "https://example.go.id/batch-1",
      "https://example.go.id/batch-2",
    ],
    maxItems: "2",
  },
  {
    label: "Map",
    name: "E2E Map",
    url: "https://example.go.id/map",
    maxPages: "10",
  },
  {
    label: "Crawl",
    name: "E2E Crawl",
    url: "https://example.go.id/crawl",
    maxDepth: "2",
    schedule: "0 8 * * *",
  },
] as const;
```

Add these concrete interaction helpers:

```ts
async function addCollectionValue(
  page: Page,
  inputLabel: string,
  addButton: string,
  value: string,
) {
  await page.getByLabel(inputLabel).fill(value);
  await page.getByRole("button", { name: addButton }).click();
  await expect(page.getByText(value, { exact: true })).toBeVisible();
}

async function fillConfiguration(
  page: Page,
  base: string,
  input: typeof cases[number],
) {
  await page.goto(`${base}/knowledge/web-scraping/new`);
  await expect(page.getByText(/target agent/i)).toHaveCount(0);
  await page.getByRole("radio", { name: input.label }).click();
  await page.getByLabel("Name").fill(input.name);

  if ("urls" in input) {
    for (const url of input.urls) {
      await addCollectionValue(page, "Explicit URLs", "Add URL", url);
    }
  } else {
    await page.getByLabel("Seed URL").fill(input.url);
  }
  await page.getByRole("button", { name: "Continue" }).click();

  await addCollectionValue(
    page,
    "Allowed domains",
    "Add domain",
    "example.go.id",
  );
  await page.getByRole("button", { name: "Continue" }).click();

  if ("maxItems" in input) {
    await page.getByLabel("Maximum items").fill(input.maxItems);
  }
  if ("maxPages" in input) {
    await page.getByLabel("Maximum pages").fill(input.maxPages);
  }
  if ("maxDepth" in input) {
    await page.getByLabel("Maximum depth").fill(input.maxDepth);
  }
  if ("schedule" in input) {
    await page.getByLabel("Schedule").fill(input.schedule);
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", {
    name: "Review configuration",
  })).toBeVisible();
}
```

Inside the platform-gated describe, add the full desktop/mobile test:

```ts
test("creates all four configurations with the workspace agent", async ({
  page,
}, testInfo) => {
  await withPlatformFixture(async (fixture) => {
    const { base, institutionId } = await createInstitutionAndMembership(
      page,
      fixture,
    );
    await page.context().clearCookies();
    await login(page, fixture.emails.tenantA);

    await page.goto(`${base}/agent`);
    await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
    await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);

    for (const [index, input] of cases.entries()) {
      await fillConfiguration(page, base, input);
      await expect(page.getByText(/invalid uuid/i)).toHaveCount(0);

      if (index === 0) {
        await expectAccessible(page);
        expect(await page.evaluate(
          () => document.documentElement.scrollWidth
            <= document.documentElement.clientWidth,
        )).toBe(true);
        await page.screenshot({
          path: `/tmp/workspace-web-scraping-${testInfo.project.name}.png`,
          fullPage: true,
        });
      }

      await page.getByRole("button", {
        name: "Create configuration",
      }).click();
      await expect(page).toHaveURL(
        new RegExp(`${base}/knowledge/web-scraping$`),
      );
      await expect(page.getByText(input.name, { exact: true })).toBeVisible();
    }

    const stored = await fixture.admin.from("web_scrape_configs")
      .select("name,target_agent_id")
      .eq("institution_id", institutionId)
      .in("name", cases.map(({ name }) => name));
    expect(stored.error).toBeNull();
    expect(stored.data).toHaveLength(4);
    expect(new Set(stored.data?.map((row) => row.target_agent_id)).size).toBe(1);
  });
});
```

Keep the existing Firecrawl acquisition, moderation, preview, cancellation, and
retention tests in a separate `test.describe("Firecrawl scraping worker", ...)`
block with their existing `RUN_FIRECRAWL_E2E` gate. Remove only their obsolete
`"creates Scrape, Batch, Map, and Crawl configurations"` test because the real
workspace journey above replaces it. This prevents the platform-only command
from accidentally running Firecrawl-dependent cases.

The test proves:

1. Log in as the invited tenant.
2. Assert `/agent` redirects to an agent ID and no “Buat agent” button exists.
3. Visit the new scraping route for each case.
4. Assert no target-agent text/control exists.
5. Add `example.go.id` through the Allowed domains collection control.
6. Supply the case-specific bound/options.
7. Submit and assert the configuration name appears on the configurations page.
8. Query `web_scrape_configs` by institution and assert four rows share the same `target_agent_id`.
9. Assert no visible text matches `/Invalid UUID/i`.

- [ ] **Step 2: Add desktop and mobile visual/accessibility checks**

Run the same journey under both configured Playwright projects. Before the first submit in each project:

```ts
await expectAccessible(page);
expect(
  await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
  ),
).toBe(true);
await page.screenshot({
  path: `/tmp/workspace-web-scraping-${testInfo.project.name}.png`,
  fullPage: true,
});
```

Expected artifacts:

- `/tmp/workspace-web-scraping-desktop-chromium.png`
- `/tmp/workspace-web-scraping-mobile-chromium.png`

- [ ] **Step 3: Update acceptance evidence**

Append these rows to `docs/quality/firecrawl-admin-scraping-acceptance.md`:

```markdown
| 26 | Every workspace has one database-enforced default agent | `20260725170000_workspace_singleton_agent.sql` repoints scrape configs, cascades old agent data, adds `agents_one_per_institution_key`, and installs `institutions_create_default_agent` | `tests/unit/workspace-singleton-agent-migration.test.ts`; `tests/integration/workspace-agent-invariant.test.ts` | `npm test --workspace @gemastik/platform-web -- tests/unit/workspace-singleton-agent-migration.test.ts`; hosted integration command below | PASS | Migration ordering and hosted trigger/unique behavior | Default name and creator fields match the institution |
| 27 | Browser clients cannot select or spoof a scrape target agent | Strict `scrapeConfigInputSchema` excludes `targetAgentId`; authenticated action injects `getWorkspaceAgent()` result | `tests/unit/web-scrape-actions.test.ts`; `tests/components/web-scrape-wizard.test.tsx` | focused Vitest command below | PASS | Action mock proves server enrichment; component payload has no target field | Zero/multiple rows return `WORKSPACE_AGENT_INVARIANT` copy |
| 28 | Scrape, Batch Scrape, Map, and Crawl are creatable on desktop/mobile without Invalid UUID | Operation-aware progressive wizard and real workspace route | `tests/e2e/web-scraping.spec.ts` | `RUN_PLATFORM_E2E=true npm run test:e2e --workspace @gemastik/platform-web -- tests/e2e/web-scraping.spec.ts --project=desktop-chromium --project=mobile-chromium` | PASS | Four durable configs share one target; `/tmp/workspace-web-scraping-*.png` | Public-only mode and field-level validation remain visible |
```

- [ ] **Step 4: Rebuild the local database and run Supabase checks**

These commands target the local Supabase database only:

```bash
cd systems/platform/web
npx supabase db reset --local --no-seed
npx supabase migration list --local
npx supabase db lint --local --schema public --level error --fail-on error
npx supabase db advisors --local --type security --level warn --fail-on error
npx supabase db advisors --local --type performance --level warn --fail-on error
```

Expected: reset applies every migration including `20260725170000`; migration list shows it locally; lint and advisors report no error-level regressions introduced by this change.

- [ ] **Step 5: Run the full targeted verification matrix**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/workspace-singleton-agent-migration.test.ts \
  tests/unit/workspace-agent.test.ts \
  tests/unit/agent-schema.test.ts \
  tests/unit/workspace-summary.test.ts \
  tests/unit/web-scrape-schema.test.ts \
  tests/unit/web-scrape-wizard-state.test.ts \
  tests/unit/web-scrape-actions.test.ts \
  tests/components/agent-editor.test.tsx \
  tests/components/web-scrape-wizard.test.tsx

npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/workspace-agent-invariant.test.ts \
  tests/integration/migration-contract.test.ts \
  tests/integration/save-agent-draft.test.ts \
  tests/integration/rls.test.ts \
  tests/integration/publication.test.ts \
  tests/integration/skill-package-revisions.test.ts \
  tests/integration/skill-package-security.test.ts \
  tests/integration/security-boundaries.test.ts \
  tests/integration/web-scrape-control-plane.test.ts

npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
```

Expected: all unit/component suites PASS; enabled integration suites PASS and gated suites skip with their explicit reason; lint and typecheck exit 0.

- [ ] **Step 6: Run rendered Playwright verification**

Run:

```bash
RUN_PLATFORM_E2E=true npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/web-scraping.spec.ts \
  tests/e2e/agent-management.spec.ts \
  tests/e2e/agent-skill-studio.spec.ts \
  tests/e2e/agent-skill-evaluation.spec.ts \
  --project=desktop-chromium \
  --project=mobile-chromium
```

Expected: desktop and mobile flows PASS; all four scrape configurations are created without `Invalid UUID`; direct agent routing, editing, Skill flows, optimistic locking, and cross-tenant old-bookmark rejection remain green.

- [ ] **Step 7: Commit acceptance evidence**

```bash
git add \
  systems/platform/web/tests/e2e/web-scraping.spec.ts \
  docs/quality/firecrawl-admin-scraping-acceptance.md
git commit -m "test: verify singleton scraping flows"
```
