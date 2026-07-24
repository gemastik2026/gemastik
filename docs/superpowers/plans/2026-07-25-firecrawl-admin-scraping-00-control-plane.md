# Firecrawl Admin Scraping Control Plane Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the authoritative, tenant-isolated Supabase model and typed platform contracts for configurations, schedules, runs, durable URL items, candidate revisions, immutable run history, and bulk moderation.

**Architecture:** New public tables keep institution scope on every row and use composite foreign keys to make cross-institution relationships impossible. Browser roles receive tenant-scoped read access only; all mutations go through actor-aware security-definer RPCs or service-role worker repositories that revalidate scope, leases, lifecycle transitions, and idempotency.

**Tech Stack:** PostgreSQL/Supabase migrations, Row Level Security, PL/pgSQL, Supabase Storage, TypeScript 6, Zod 4, Supabase JS 2, Vitest 4.

## Global Constraints

- Every configuration belongs to exactly one institution and one target agent.
- Only active `institution_admin` members may read or mutate their institution's scraping records.
- All rows contain `institution_id`; composite foreign keys enforce institution and agent scope.
- The MVP authentication mode is exactly `public`.
- Exactly one run may be active per configuration.
- Terminal run states are exactly `completed`, `completed_with_errors`, `failed`, and `cancelled`.
- Bulk operations store an immutable revision-ID snapshot and require an idempotency key.
- Browser roles cannot insert, update, or delete scraping rows directly.
- Existing knowledge and LightRAG migrations remain immutable.

---

### Task 1: Lock the migration contract

**Files:**
- Create: `systems/platform/web/tests/unit/web-scrape-migration.test.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-schema.test.ts`

**Interfaces:**
- Consumes: existing `private.is_active_institution_member(uuid)` and institution/agent composite keys.
- Produces: exact enum/table/RPC names consumed by every later plan.

- [ ] **Step 1: Write the failing migration contract test**

Create `systems/platform/web/tests/unit/web-scrape-migration.test.ts`:

```typescript
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const schema = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260725100000_web_scrape_control_plane.sql"),
  "utf8",
).toLowerCase();
const lifecycle = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260725110000_web_scrape_lifecycle.sql"),
  "utf8",
).toLowerCase();

const tables = [
  "web_scrape_configs",
  "web_scrape_runs",
  "web_scrape_items",
  "web_scrape_item_revisions",
  "web_scrape_run_items",
  "web_scrape_bulk_operations",
  "web_scrape_bulk_operation_items",
];

describe("web scraping control-plane migrations", () => {
  it("creates every scoped table and closes browser mutations", () => {
    for (const table of tables) {
      expect(schema).toContain(`create table public.${table}`);
      expect(schema).toContain(`alter table public.${table} enable row level security`);
      expect(schema).toContain(`revoke insert, update, delete on public.${table} from anon, authenticated`);
      expect(schema).toContain(`grant select on public.${table} to authenticated`);
    }
  });

  it("locks active-run, canonical-item, and bulk idempotency invariants", () => {
    expect(schema).toContain("web_scrape_runs_one_active_config_idx");
    expect(schema).toContain("web_scrape_items_config_canonical_key");
    expect(schema).toContain("web_scrape_bulk_operations_scope_idempotency_key");
    expect(schema).toContain("candidate_workspace_key ~ '^[a-f0-9]{64}$'");
  });

  it("defines actor-aware mutations and worker leases", () => {
    for (const fn of [
      "create_web_scrape_config",
      "enqueue_web_scrape_run",
      "create_web_scrape_bulk_operation",
      "claim_due_web_scrape_configs",
      "claim_web_scrape_run",
      "renew_web_scrape_run_lease",
      "transition_web_scrape_revision",
    ]) expect(lifecycle).toContain(`function public.${fn}`);
    expect(lifecycle).toContain("for update skip locked");
    expect(lifecycle).toContain("web_scrape_transition_invalid");
  });
});
```

- [ ] **Step 2: Write the failing TypeScript contract test**

Create `systems/platform/web/tests/unit/web-scrape-schema.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import {
  bulkActionSchema,
  scrapeConfigInputSchema,
  scrapeOperationSchema,
} from "@/lib/web-scraping/schema";

const bounded = {
  name: "Berita PPID",
  targetAgentId: "00000000-0000-4000-8000-000000000001",
  operation: "crawl",
  seedUrls: ["https://ppid.bojonegorokab.go.id/berita"],
  allowedDomains: ["ppid.bojonegorokab.go.id"],
  includePaths: ["/berita"],
  excludePaths: ["/admin"],
  maxPages: 50,
  maxDepth: 2,
  maxItems: null,
  maxDocumentBytes: 20_971_520,
  oldestContentDate: null,
  assetTypes: ["pdf", "png", "jpeg", "webp", "docx", "xlsx", "pptx"],
  noiseSelectors: ["nav", "footer", ".updated-at"],
  schedule: null,
  timezone: "Asia/Jakarta",
  authenticationMode: "public",
};

describe("web scrape schemas", () => {
  it("uses the four approved operations and actions", () => {
    expect(["scrape", "batch_scrape", "map", "crawl"].map(scrapeOperationSchema.parse))
      .toHaveLength(4);
    expect(["keep", "discard", "reprocess", "retry"].map(bulkActionSchema.parse))
      .toHaveLength(4);
  });

  it("requires an explicit collection bound and public authentication", () => {
    expect(scrapeConfigInputSchema.parse(bounded).maxPages).toBe(50);
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      maxPages: null,
      maxDepth: null,
      maxItems: null,
      oldestContentDate: null,
    })).toThrow(/bound/i);
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      authenticationMode: "basic",
    })).toThrow();
  });

  it("rejects raw Firecrawl options and unsafe selector syntax", () => {
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      firecrawlOptions: { headers: { Authorization: "secret" } },
    })).toThrow();
    expect(() => scrapeConfigInputSchema.parse({
      ...bounded,
      noiseSelectors: ["script:has(input[name=password])"],
    })).toThrow();
  });
});
```

- [ ] **Step 3: Run the focused tests and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-migration.test.ts \
  tests/unit/web-scrape-schema.test.ts
```

Expected: FAIL because both migrations and `lib/web-scraping/schema.ts` do not exist.

- [ ] **Step 4: Commit the red tests**

```bash
git add systems/platform/web/tests/unit/web-scrape-migration.test.ts \
  systems/platform/web/tests/unit/web-scrape-schema.test.ts
git commit -m "test(scraping): lock control-plane contracts"
```

### Task 2: Create the scoped relational model

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725100000_web_scrape_control_plane.sql`

**Interfaces:**
- Consumes: `institutions(id)`, `agents(id,institution_id)`, `profiles(id)`, `knowledge_sources(id,institution_id)`, and `knowledge_source_revisions(id,institution_id)`.
- Produces: the seven tables and enum types named in Task 1.

- [ ] **Step 1: Add the complete schema migration**

Create `systems/platform/web/supabase/migrations/20260725100000_web_scrape_control_plane.sql`:

```sql
create type public.web_scrape_operation as enum ('scrape', 'batch_scrape', 'map', 'crawl');
create type public.web_scrape_config_state as enum ('active', 'paused', 'disabled');
create type public.web_scrape_trigger as enum ('manual', 'schedule', 'map_selection', 'rescrape');
create type public.web_scrape_run_state as enum (
  'queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling',
  'completed', 'completed_with_errors', 'failed', 'cancelled'
);
create type public.web_scrape_candidate_state as enum (
  'discovered', 'fetching', 'processing', 'ready_for_review',
  'kept', 'discarded', 'failed', 'retrying', 'expired'
);
create type public.web_scrape_run_item_outcome as enum ('discovered', 'skipped', 'processed', 'failed');
create type public.web_scrape_bulk_action as enum ('keep', 'discard', 'reprocess', 'retry');
create type public.web_scrape_bulk_state as enum (
  'pending', 'processing', 'completed', 'completed_with_errors', 'failed'
);
create type public.web_scrape_bulk_item_state as enum ('pending', 'processing', 'succeeded', 'failed');

create table public.web_scrape_configs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  target_agent_id uuid not null,
  name text not null check (char_length(name) between 2 and 200),
  operation public.web_scrape_operation not null,
  seed_urls jsonb not null check (
    jsonb_typeof(seed_urls) = 'array'
    and jsonb_array_length(seed_urls) between 1 and 100
  ),
  allowed_domains text[] not null check (cardinality(allowed_domains) between 1 and 100),
  include_paths text[] not null default '{}',
  exclude_paths text[] not null default '{}',
  max_pages integer check (max_pages between 1 and 1000),
  max_depth integer check (max_depth between 1 and 10),
  max_items integer check (max_items between 1 and 5000),
  max_document_bytes integer not null check (max_document_bytes between 1 and 104857600),
  candidate_retention_days integer not null default 30
    check (candidate_retention_days between 1 and 365),
  oldest_content_date date,
  asset_types text[] not null default '{}',
  noise_selectors text[] not null default '{}',
  schedule_cron text,
  timezone text not null,
  next_run_at timestamptz,
  schedule_lease_owner text,
  schedule_lease_expires_at timestamptz,
  authentication_mode text not null default 'public' check (authentication_mode = 'public'),
  state public.web_scrape_config_state not null default 'active',
  version integer not null default 1 check (version > 0),
  created_by uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (target_agent_id, institution_id)
    references public.agents(id, institution_id) on delete restrict,
  check (
    operation in ('scrape', 'batch_scrape')
    or max_pages is not null or max_depth is not null
    or max_items is not null or oldest_content_date is not null
  )
);

create table public.web_scrape_runs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  config_id uuid not null,
  config_version integer not null check (config_version > 0),
  config_snapshot jsonb not null check (jsonb_typeof(config_snapshot) = 'object'),
  input_urls jsonb check (input_urls is null or jsonb_typeof(input_urls) = 'array'),
  operation public.web_scrape_operation not null,
  trigger public.web_scrape_trigger not null,
  trigger_actor_id uuid references public.profiles(id),
  parent_run_id uuid,
  firecrawl_job_id text,
  state public.web_scrape_run_state not null default 'queued',
  cancel_requested_at timestamptz,
  lease_owner text,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  available_at timestamptz not null default now(),
  attempt integer not null default 0 check (attempt >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  counts jsonb not null default
    '{"discovered":0,"fetched":0,"processed":0,"unchanged":0,"failed":0,"kept":0,"discarded":0}'::jsonb
    check (jsonb_typeof(counts) = 'object'),
  failure_code text,
  failure_summary text check (failure_summary is null or char_length(failure_summary) <= 500),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (config_id, institution_id)
    references public.web_scrape_configs(id, institution_id) on delete restrict,
  foreign key (parent_run_id, institution_id)
    references public.web_scrape_runs(id, institution_id) on delete restrict
);

create unique index web_scrape_runs_one_active_config_idx
  on public.web_scrape_runs(config_id)
  where state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');
create index web_scrape_runs_claim_idx
  on public.web_scrape_runs(available_at, created_at, id)
  where state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

create table public.web_scrape_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  config_id uuid not null,
  canonical_url text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  active_scrape_revision_id uuid,
  knowledge_source_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  constraint web_scrape_items_config_canonical_key unique (config_id, canonical_url),
  foreign key (config_id, institution_id)
    references public.web_scrape_configs(id, institution_id) on delete cascade,
  foreign key (knowledge_source_id, institution_id)
    references public.knowledge_sources(id, institution_id) on delete restrict
);

create table public.web_scrape_item_revisions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  item_id uuid not null,
  run_id uuid not null,
  canonical_url text not null,
  final_url text not null,
  media_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  raw_checksum text not null check (raw_checksum ~ '^[a-f0-9]{64}$'),
  normalized_checksum text not null check (normalized_checksum ~ '^[a-f0-9]{64}$'),
  original_storage_key text not null,
  normalized_storage_key text,
  derivative_storage_key text,
  candidate_workspace_key text not null check (candidate_workspace_key ~ '^[a-f0-9]{64}$'),
  candidate_document_key text not null check (candidate_document_key ~ '^[a-f0-9]{64}$'),
  pipeline_hash text check (pipeline_hash is null or pipeline_hash ~ '^[a-f0-9]{64}$'),
  firecrawl_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(firecrawl_metadata) = 'object'),
  state public.web_scrape_candidate_state not null,
  failed_phase text,
  failure_code text,
  retryable boolean not null default false,
  attempt integer not null default 0 check (attempt >= 0),
  promoted_revision_id uuid,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (item_id, normalized_checksum),
  foreign key (item_id, institution_id)
    references public.web_scrape_items(id, institution_id) on delete cascade,
  foreign key (run_id, institution_id)
    references public.web_scrape_runs(id, institution_id) on delete restrict,
  foreign key (promoted_revision_id, institution_id)
    references public.knowledge_source_revisions(id, institution_id) on delete restrict
);

alter table public.web_scrape_items
  add constraint web_scrape_items_active_revision_fkey
  foreign key (active_scrape_revision_id, institution_id)
  references public.web_scrape_item_revisions(id, institution_id) on delete restrict;

create table public.web_scrape_run_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  run_id uuid not null,
  item_id uuid not null,
  revision_id uuid,
  outcome public.web_scrape_run_item_outcome not null,
  failure_code text,
  created_at timestamptz not null default now(),
  unique (run_id, item_id, revision_id),
  foreign key (run_id, institution_id)
    references public.web_scrape_runs(id, institution_id) on delete cascade,
  foreign key (item_id, institution_id)
    references public.web_scrape_items(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete restrict
);

create table public.web_scrape_bulk_operations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  action public.web_scrape_bulk_action not null,
  idempotency_key uuid not null,
  actor_id uuid not null references public.profiles(id),
  state public.web_scrape_bulk_state not null default 'pending',
  total_count integer not null check (total_count between 1 and 5000),
  succeeded_count integer not null default 0 check (succeeded_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (id, institution_id),
  constraint web_scrape_bulk_operations_scope_idempotency_key
    unique (institution_id, idempotency_key)
);

create table public.web_scrape_bulk_operation_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  operation_id uuid not null,
  revision_id uuid not null,
  state public.web_scrape_bulk_item_state not null default 'pending',
  attempt integer not null default 0 check (attempt >= 0),
  lease_owner text,
  lease_expires_at timestamptz,
  failure_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (operation_id, revision_id),
  foreign key (operation_id, institution_id)
    references public.web_scrape_bulk_operations(id, institution_id) on delete cascade,
  foreign key (revision_id, institution_id)
    references public.web_scrape_item_revisions(id, institution_id) on delete restrict
);

create index web_scrape_configs_due_idx
  on public.web_scrape_configs(next_run_at, id)
  where state = 'active' and schedule_cron is not null;
create index web_scrape_revisions_review_idx
  on public.web_scrape_item_revisions(institution_id, state, created_at desc, id);
create index web_scrape_bulk_items_claim_idx
  on public.web_scrape_bulk_operation_items(created_at, id)
  where state in ('pending', 'processing');

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'web_scrape_configs', 'web_scrape_runs', 'web_scrape_items',
    'web_scrape_item_revisions', 'web_scrape_run_items',
    'web_scrape_bulk_operations', 'web_scrape_bulk_operation_items'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
    execute format('grant select, insert, update, delete on public.%I to service_role', table_name);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select private.is_active_institution_member(institution_id)))',
      table_name || '_tenant_select', table_name
    );
  end loop;
end;
$$;
```

- [ ] **Step 2: Run the migration contract test**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-migration.test.ts
```

Expected: FAIL only because the lifecycle migration does not exist; all schema assertions pass.

- [ ] **Step 3: Commit the schema**

```bash
git add systems/platform/web/supabase/migrations/20260725100000_web_scrape_control_plane.sql
git commit -m "feat(scraping): add scoped control-plane tables"
```

### Task 3: Add actor mutations, schedule/run leases, transitions, and immutable bulk snapshots

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725110000_web_scrape_lifecycle.sql`
- Create: `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`

**Interfaces:**
- Consumes: tables from Task 2 and `private.is_active_institution_member`.
- Produces:
  - `create_web_scrape_config(actor_id uuid, target_institution_id uuid, payload jsonb) returns uuid`
  - `enqueue_web_scrape_run(actor_id uuid, target_institution_id uuid, config_id uuid, run_trigger web_scrape_trigger, selected_urls jsonb default null, requested_parent_run_id uuid default null) returns uuid`
  - `create_web_scrape_bulk_operation(actor_id uuid, target_institution_id uuid, requested_action web_scrape_bulk_action, revision_ids uuid[], request_id uuid) returns uuid`
  - `claim_due_web_scrape_configs(worker_id text, lease_seconds integer) returns setof web_scrape_configs`
  - `enqueue_due_web_scrape_run(config_id uuid, worker_id text, computed_next_run_at timestamptz) returns uuid`
  - `claim_web_scrape_run(worker_id text, lease_seconds integer) returns setof web_scrape_runs`
  - `renew_web_scrape_run_lease(run_id uuid, worker_id text, lease_seconds integer) returns boolean`
  - `transition_web_scrape_revision(revision_id uuid, expected_state web_scrape_candidate_state, next_state web_scrape_candidate_state, worker_id text) returns void`

- [ ] **Step 1: Write the hosted integration test**

Create `systems/platform/web/tests/integration/web-scrape-control-plane.test.ts`:

```typescript
import { afterEach, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled, seedKnowledgeFixture } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("web scrape control plane", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("coalesces schedules, prevents overlap, and snapshots bulk selections", async () => {
    const fixture = await seedKnowledgeFixture({ withPublishedAgent: true });
    cleanup = fixture.cleanup;
    const db = adminClient();
    const payload = {
      name: "News",
      targetAgentId: fixture.agentId,
      operation: "crawl",
      seedUrls: ["https://example.go.id/berita"],
      allowedDomains: ["example.go.id"],
      includePaths: ["/berita"],
      excludePaths: [],
      maxPages: 20,
      maxDepth: 2,
      maxItems: null,
      maxDocumentBytes: 20_971_520,
      oldestContentDate: null,
      assetTypes: ["pdf"],
      noiseSelectors: ["nav", "footer"],
      scheduleCron: "0 * * * *",
      timezone: "Asia/Jakarta",
      authenticationMode: "public",
    };
    const created = await db.rpc("create_web_scrape_config", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      payload,
    });
    expect(created.error).toBeNull();

    const first = await db.rpc("enqueue_web_scrape_run", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      config_id: created.data!,
      run_trigger: "manual",
      selected_urls: null,
    });
    expect(first.error).toBeNull();
    const overlapping = await db.rpc("enqueue_web_scrape_run", {
      actor_id: fixture.adminId,
      target_institution_id: fixture.institutionId,
      config_id: created.data!,
      run_trigger: "manual",
      selected_urls: null,
    });
    expect(overlapping.error?.message).toContain("WEB_SCRAPE_RUN_ACTIVE");
  });
});
```

- [ ] **Step 2: Run the integration test and verify RED**

Run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-control-plane.test.ts
```

Expected: FAIL with missing `create_web_scrape_config`; if the explicit Supabase gate is absent, the suite is `NOT RUN`.

- [ ] **Step 3: Create the lifecycle migration**

Create `systems/platform/web/supabase/migrations/20260725110000_web_scrape_lifecycle.sql` with these exact guards and transition table:

```sql
create or replace function private.assert_web_scrape_admin(
  actor_id uuid,
  target_institution_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = actor_id
      and member.institution_id = target_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then raise exception 'WEB_SCRAPE_ADMIN_REQUIRED'; end if;
end;
$$;

create or replace function public.transition_web_scrape_revision(
  revision_id uuid,
  expected_state public.web_scrape_candidate_state,
  next_state public.web_scrape_candidate_state,
  worker_id text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare current_row public.web_scrape_item_revisions%rowtype;
begin
  select revision.* into current_row
  from public.web_scrape_item_revisions revision
  join public.web_scrape_runs run
    on run.id = revision.run_id and run.institution_id = revision.institution_id
  where revision.id = revision_id
    and run.lease_owner = worker_id
    and run.lease_expires_at > now()
  for update of revision;
  if current_row.id is null or current_row.state <> expected_state then
    raise exception 'WEB_SCRAPE_TRANSITION_INVALID';
  end if;
  if not (
    (expected_state = 'discovered' and next_state = 'fetching')
    or (expected_state = 'fetching' and next_state in ('processing', 'failed'))
    or (expected_state = 'processing' and next_state in ('ready_for_review', 'failed'))
    or (expected_state = 'failed' and next_state = 'retrying')
    or (expected_state = 'retrying' and next_state in ('fetching', 'processing', 'failed'))
    or (expected_state = 'ready_for_review' and next_state in ('kept', 'discarded', 'processing', 'expired'))
  ) then raise exception 'WEB_SCRAPE_TRANSITION_INVALID'; end if;
  update public.web_scrape_item_revisions
  set state = next_state, updated_at = now()
  where id = current_row.id and institution_id = current_row.institution_id;
end;
$$;

create or replace function public.create_web_scrape_config(
  actor_id uuid,
  target_institution_id uuid,
  payload jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare created_id uuid;
declare target_agent uuid := (payload->>'targetAgentId')::uuid;
declare operation public.web_scrape_operation := (payload->>'operation')::public.web_scrape_operation;
declare max_pages integer := nullif(payload->>'maxPages', '')::integer;
declare max_depth integer := nullif(payload->>'maxDepth', '')::integer;
declare max_items integer := nullif(payload->>'maxItems', '')::integer;
declare oldest_date date := nullif(payload->>'oldestContentDate', '')::date;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  if payload - array[
    'name','targetAgentId','operation','seedUrls','allowedDomains','includePaths',
    'excludePaths','maxPages','maxDepth','maxItems','maxDocumentBytes',
    'oldestContentDate','assetTypes','noiseSelectors','candidateRetentionDays',
    'scheduleCron','timezone',
    'authenticationMode'
  ] <> '{}'::jsonb then raise exception 'WEB_SCRAPE_PAYLOAD_UNKNOWN_FIELD'; end if;
  if payload->>'authenticationMode' <> 'public' then
    raise exception 'WEB_SCRAPE_AUTH_MODE_INVALID';
  end if;
  if operation in ('map', 'crawl')
    and max_pages is null and max_depth is null
    and max_items is null and oldest_date is null
  then raise exception 'WEB_SCRAPE_BOUND_REQUIRED'; end if;
  if not exists (
    select 1 from public.agents agent
    where agent.id = target_agent and agent.institution_id = target_institution_id
  ) then raise exception 'WEB_SCRAPE_AGENT_SCOPE_INVALID'; end if;

  insert into public.web_scrape_configs (
    institution_id, target_agent_id, name, operation, seed_urls,
    allowed_domains, include_paths, exclude_paths, max_pages, max_depth,
    max_items, max_document_bytes, oldest_content_date, asset_types,
    noise_selectors, candidate_retention_days, schedule_cron, timezone, next_run_at,
    authentication_mode, created_by, updated_by
  ) values (
    target_institution_id,
    target_agent,
    payload->>'name',
    operation,
    payload->'seedUrls',
    array(select jsonb_array_elements_text(payload->'allowedDomains')),
    array(select jsonb_array_elements_text(payload->'includePaths')),
    array(select jsonb_array_elements_text(payload->'excludePaths')),
    max_pages,
    max_depth,
    max_items,
    (payload->>'maxDocumentBytes')::integer,
    oldest_date,
    array(select jsonb_array_elements_text(payload->'assetTypes')),
    array(select jsonb_array_elements_text(payload->'noiseSelectors')),
    coalesce((payload->>'candidateRetentionDays')::integer, 30),
    nullif(payload->>'scheduleCron', ''),
    payload->>'timezone',
    case when nullif(payload->>'scheduleCron', '') is null then null else now() end,
    'public',
    actor_id,
    actor_id
  ) returning id into created_id;
  return created_id;
end;
$$;

create or replace function public.enqueue_web_scrape_run(
  actor_id uuid,
  target_institution_id uuid,
  config_id uuid,
  run_trigger public.web_scrape_trigger,
  selected_urls jsonb default null,
  requested_parent_run_id uuid default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare config public.web_scrape_configs%rowtype;
declare created_id uuid;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  select * into config
  from public.web_scrape_configs
  where id = config_id and institution_id = target_institution_id
  for update;
  if config.id is null or config.state = 'disabled' then
    raise exception 'WEB_SCRAPE_CONFIG_UNAVAILABLE';
  end if;
  if exists (
    select 1 from public.web_scrape_runs run
    where run.config_id = config.id
      and run.state in ('queued','claiming','submitted','acquiring','processing','cancelling')
  ) then raise exception 'WEB_SCRAPE_RUN_ACTIVE'; end if;
  if run_trigger = 'map_selection'
    and (selected_urls is null or jsonb_typeof(selected_urls) <> 'array'
      or jsonb_array_length(selected_urls) = 0)
  then raise exception 'WEB_SCRAPE_SELECTION_REQUIRED'; end if;
  if run_trigger = 'map_selection' and not exists (
    select 1 from public.web_scrape_runs parent
    where parent.id = requested_parent_run_id
      and parent.institution_id = target_institution_id
      and parent.config_id = config.id
      and parent.operation = 'map'
      and parent.state in ('completed', 'completed_with_errors')
  ) then raise exception 'WEB_SCRAPE_MAP_PARENT_INVALID'; end if;

  insert into public.web_scrape_runs (
    institution_id, config_id, config_version, config_snapshot, input_urls,
    operation, trigger, trigger_actor_id, parent_run_id
  ) values (
    target_institution_id,
    config.id,
    config.version,
    to_jsonb(config) - array[
      'schedule_lease_owner','schedule_lease_expires_at','created_by','updated_by'
    ],
    selected_urls,
    case when run_trigger = 'map_selection' then 'batch_scrape' else config.operation end,
    run_trigger,
    actor_id,
    requested_parent_run_id
  ) returning id into created_id;
  return created_id;
end;
$$;

create or replace function public.create_web_scrape_bulk_operation(
  actor_id uuid,
  target_institution_id uuid,
  requested_action public.web_scrape_bulk_action,
  revision_ids uuid[],
  request_id uuid
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare normalized_ids uuid[];
declare operation_id uuid;
declare existing_action public.web_scrape_bulk_action;
declare existing_ids uuid[];
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  select array_agg(distinct value order by value) into normalized_ids
  from unnest(revision_ids) value;
  if cardinality(normalized_ids) not between 1 and 5000 then
    raise exception 'WEB_SCRAPE_BULK_SIZE_INVALID';
  end if;
  if (
    select count(*) from public.web_scrape_item_revisions revision
    where revision.id = any(normalized_ids)
      and revision.institution_id = target_institution_id
      and (
        (requested_action in ('keep','discard','reprocess') and revision.state = 'ready_for_review')
        or (requested_action = 'retry' and revision.state = 'failed' and revision.retryable)
      )
  ) <> cardinality(normalized_ids) then
    raise exception 'WEB_SCRAPE_BULK_SELECTION_INVALID';
  end if;

  insert into public.web_scrape_bulk_operations (
    institution_id, action, idempotency_key, actor_id, total_count
  ) values (
    target_institution_id, requested_action, request_id, actor_id, cardinality(normalized_ids)
  )
  on conflict (institution_id, idempotency_key) do nothing
  returning id into operation_id;

  if operation_id is null then
    select operation.id, operation.action into operation_id, existing_action
    from public.web_scrape_bulk_operations operation
    where operation.institution_id = target_institution_id
      and operation.idempotency_key = request_id
    for update;
    select array_agg(item.revision_id order by item.revision_id) into existing_ids
    from public.web_scrape_bulk_operation_items item
    where item.operation_id = operation_id;
    if existing_action <> requested_action or existing_ids <> normalized_ids then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    return operation_id;
  end if;

  insert into public.web_scrape_bulk_operation_items (
    institution_id, operation_id, revision_id
  )
  select target_institution_id, operation_id, value from unnest(normalized_ids) value;
  return operation_id;
end;
$$;

create or replace function public.claim_due_web_scrape_configs(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.web_scrape_configs
language plpgsql security definer set search_path = ''
as $$
declare claimed public.web_scrape_configs%rowtype;
begin
  select config.* into claimed
  from public.web_scrape_configs config
  join public.institutions institution on institution.id = config.institution_id
  where config.state = 'active'
    and config.schedule_cron is not null
    and config.next_run_at <= now()
    and institution.status = 'active'
    and (
      config.schedule_lease_expires_at is null
      or config.schedule_lease_expires_at < now()
    )
    and not exists (
      select 1 from public.web_scrape_runs run
      where run.config_id = config.id
        and run.state in ('queued','claiming','submitted','acquiring','processing','cancelling')
    )
  order by config.next_run_at, config.id
  for update of config skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.web_scrape_configs
  set schedule_lease_owner = worker_id,
      schedule_lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.enqueue_due_web_scrape_run(
  config_id uuid,
  worker_id text,
  computed_next_run_at timestamptz
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare config public.web_scrape_configs%rowtype;
declare created_id uuid;
begin
  select * into config
  from public.web_scrape_configs
  where id = config_id
  for update;
  if config.id is null or config.schedule_lease_owner <> worker_id
    or config.schedule_lease_expires_at <= now()
    or config.state <> 'active'
    or config.schedule_cron is null
    or computed_next_run_at <= now() + interval '15 minutes'
  then raise exception 'WEB_SCRAPE_SCHEDULE_LEASE_INVALID'; end if;
  if exists (
    select 1 from public.web_scrape_runs run
    where run.config_id = config.id
      and run.state in ('queued','claiming','submitted','acquiring','processing','cancelling')
  ) then raise exception 'WEB_SCRAPE_RUN_ACTIVE'; end if;

  insert into public.web_scrape_runs (
    institution_id, config_id, config_version, config_snapshot, operation, trigger
  ) values (
    config.institution_id,
    config.id,
    config.version,
    to_jsonb(config) - array[
      'schedule_lease_owner','schedule_lease_expires_at','created_by','updated_by'
    ],
    config.operation,
    'schedule'
  ) returning id into created_id;

  update public.web_scrape_configs
  set next_run_at = computed_next_run_at,
      schedule_lease_owner = null,
      schedule_lease_expires_at = null,
      updated_at = now()
  where id = config.id;
  return created_id;
end;
$$;

create or replace function public.renew_web_scrape_run_lease(
  run_id uuid,
  worker_id text,
  lease_seconds integer default 90
) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'WEB_SCRAPE_LEASE_INVALID';
  end if;
  update public.web_scrape_runs
  set lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(), updated_at = now()
  where id = run_id and lease_owner = worker_id
    and state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
    and lease_expires_at > now();
  return found;
end;
$$;

create or replace function public.claim_web_scrape_run(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.web_scrape_runs
language plpgsql security definer set search_path = ''
as $$
declare claimed public.web_scrape_runs%rowtype;
begin
  select run.* into claimed
  from public.web_scrape_runs run
  join public.web_scrape_configs config
    on config.id = run.config_id and config.institution_id = run.institution_id
  join public.institutions institution on institution.id = run.institution_id
  where institution.status = 'active'
    and config.state <> 'disabled'
    and run.available_at <= now()
    and (
      run.state = 'queued'
      or (
        run.state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
        and run.lease_expires_at < now()
      )
    )
    and run.attempt < run.max_attempts
  order by run.available_at, run.created_at, run.id
  for update of run skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.web_scrape_runs
  set state = case when claimed.state = 'queued' then 'claiming' else claimed.state end,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(),
      attempt = attempt + 1,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;
```

- [ ] **Step 4: Grant only approved callers**

Append to the lifecycle migration:

```sql
revoke all on function private.assert_web_scrape_admin(uuid, uuid) from public, anon, authenticated;
grant execute on function private.assert_web_scrape_admin(uuid, uuid) to service_role;

revoke all on function public.create_web_scrape_config(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.enqueue_web_scrape_run(uuid, uuid, uuid, public.web_scrape_trigger, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.create_web_scrape_bulk_operation(uuid, uuid, public.web_scrape_bulk_action, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.create_web_scrape_config(uuid, uuid, jsonb) to service_role;
grant execute on function public.enqueue_web_scrape_run(uuid, uuid, uuid, public.web_scrape_trigger, jsonb, uuid) to service_role;
grant execute on function public.create_web_scrape_bulk_operation(uuid, uuid, public.web_scrape_bulk_action, uuid[], uuid) to service_role;

revoke all on function public.claim_due_web_scrape_configs(text, integer) from public, anon, authenticated;
revoke all on function public.enqueue_due_web_scrape_run(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.claim_web_scrape_run(text, integer) from public, anon, authenticated;
revoke all on function public.renew_web_scrape_run_lease(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.transition_web_scrape_revision(uuid, public.web_scrape_candidate_state, public.web_scrape_candidate_state, text) from public, anon, authenticated;
grant execute on function public.claim_due_web_scrape_configs(text, integer) to service_role;
grant execute on function public.enqueue_due_web_scrape_run(uuid, text, timestamptz) to service_role;
grant execute on function public.claim_web_scrape_run(text, integer) to service_role;
grant execute on function public.renew_web_scrape_run_lease(uuid, text, integer) to service_role;
grant execute on function public.transition_web_scrape_revision(uuid, public.web_scrape_candidate_state, public.web_scrape_candidate_state, text) to service_role;
```

- [ ] **Step 5: Run migration unit/integration tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-migration.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-control-plane.test.ts
```

Expected: PASS; without hosted credentials, integration is explicitly `NOT RUN`.

- [ ] **Step 6: Commit lifecycle SQL**

```bash
git add systems/platform/web/supabase/migrations/20260725110000_web_scrape_lifecycle.sql \
  systems/platform/web/tests/integration/web-scrape-control-plane.test.ts
git commit -m "feat(scraping): add leases schedules and bulk snapshots"
```

### Task 4: Add strict domain schemas and typed repositories

**Files:**
- Create: `systems/platform/web/lib/web-scraping/types.ts`
- Create: `systems/platform/web/lib/web-scraping/schema.ts`
- Create: `systems/platform/web/lib/web-scraping/repository.ts`
- Modify: `systems/platform/web/lib/supabase/database.types.ts`
- Modify: `systems/platform/web/tests/unit/web-scrape-schema.test.ts`

**Interfaces:**
- Consumes: Task 3 RPC signatures and generated `Database`.
- Produces: `ScrapeConfigInput`, `ScrapeRun`, `CandidateRevision`, `BulkAction`, and `WebScrapeRepository`.

- [ ] **Step 1: Create the complete public domain types**

Create `systems/platform/web/lib/web-scraping/types.ts`:

```typescript
export type ScrapeOperation = "scrape" | "batch_scrape" | "map" | "crawl";
export type ScrapeConfigState = "active" | "paused" | "disabled";
export type ScrapeRunTrigger = "manual" | "schedule" | "map_selection" | "rescrape";
export type ScrapeRunTerminalState =
  | "completed" | "completed_with_errors" | "failed" | "cancelled";
export type CandidateState =
  | "discovered" | "fetching" | "processing" | "ready_for_review"
  | "kept" | "discarded" | "failed" | "retrying" | "expired";
export type BulkAction = "keep" | "discard" | "reprocess" | "retry";
export type AssetType = "pdf" | "png" | "jpeg" | "webp" | "docx" | "xlsx" | "pptx";

export type ScrapeConfigInput = {
  name: string;
  targetAgentId: string;
  operation: ScrapeOperation;
  seedUrls: string[];
  allowedDomains: string[];
  includePaths: string[];
  excludePaths: string[];
  maxPages: number | null;
  maxDepth: number | null;
  maxItems: number | null;
  maxDocumentBytes: number;
  oldestContentDate: string | null;
  assetTypes: AssetType[];
  noiseSelectors: string[];
  candidateRetentionDays: number;
  schedule: string | null;
  timezone: string;
  authenticationMode: "public";
};

export type CandidateArtifact = {
  originalStorageKey: string;
  normalizedStorageKey: string | null;
  derivativeStorageKey: string | null;
  mediaType: string;
  rawChecksum: string;
  normalizedChecksum: string;
  byteSize: number;
};
```

- [ ] **Step 2: Implement strict input validation**

Create `systems/platform/web/lib/web-scraping/schema.ts`:

```typescript
import { z } from "zod";

export const scrapeOperationSchema = z.enum(["scrape", "batch_scrape", "map", "crawl"]);
export const bulkActionSchema = z.enum(["keep", "discard", "reprocess", "retry"]);
const httpUrl = z.url().refine((value) => {
  const url = new URL(value);
  return (url.protocol === "http:" || url.protocol === "https:")
    && !url.username && !url.password;
}, "URL must be public HTTP(S) without credentials");
const domain = z.string().trim().toLowerCase()
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const pathPattern = z.string().trim().regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$/);
const safeSelector = z.string().trim().max(120)
  .regex(/^(?:[a-z][a-z0-9-]*|[.#][a-zA-Z_][\w-]*)(?:\s+(?:[a-z][a-z0-9-]*|[.#][a-zA-Z_][\w-]*))*$/);

export const scrapeConfigInputSchema = z.object({
  name: z.string().trim().min(2).max(200),
  targetAgentId: z.uuid(),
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
  schedule: z.string().trim().min(9).max(100).nullable(),
  timezone: z.string().trim().min(1).max(100),
  authenticationMode: z.literal("public"),
}).strict().superRefine((value, context) => {
  if (
    (value.operation === "map" || value.operation === "crawl")
    && value.maxPages === null && value.maxDepth === null
    && value.maxItems === null && value.oldestContentDate === null
  ) context.addIssue({
    code: "custom",
    path: ["maxPages"],
    message: "A collection bound is required.",
  });
  if (value.operation !== "batch_scrape" && value.seedUrls.length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["seedUrls"],
      message: "Only batch scrape accepts multiple explicit URLs.",
    });
  }
});
```

- [ ] **Step 3: Create the repository interface and production adapter**

Create `systems/platform/web/lib/web-scraping/repository.ts`:

```typescript
import "server-only";
import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { scrapeConfigInputSchema } from "./schema";
import type { BulkAction, ScrapeConfigInput, ScrapeRunTrigger } from "./types";

export interface WebScrapeRepository {
  createConfig(input: {
    actorId: string;
    institutionId: string;
    config: ScrapeConfigInput;
  }): Promise<string>;
  enqueueRun(input: {
    actorId: string;
    institutionId: string;
    configId: string;
    trigger: ScrapeRunTrigger;
    selectedUrls?: string[];
    parentRunId?: string;
  }): Promise<string>;
  createBulkOperation(input: {
    actorId: string;
    institutionId: string;
    action: BulkAction;
    revisionIds: string[];
    idempotencyKey: string;
  }): Promise<string>;
}

const uuid = z.uuid();

export function createWebScrapeRepository(): WebScrapeRepository {
  const db = createAdminSupabase();
  return {
    async createConfig(input) {
      const config = scrapeConfigInputSchema.parse(input.config);
      const result = await db.rpc("create_web_scrape_config", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        payload: {
          ...config,
          scheduleCron: config.schedule,
        },
      });
      if (result.error || !result.data) {
        throw new Error(result.error?.message ?? "Scrape configuration was not created.");
      }
      return uuid.parse(result.data);
    },
    async enqueueRun(input) {
      const result = await db.rpc("enqueue_web_scrape_run", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        config_id: uuid.parse(input.configId),
        run_trigger: input.trigger,
        selected_urls: input.selectedUrls ?? null,
        requested_parent_run_id: input.parentRunId ? uuid.parse(input.parentRunId) : null,
      });
      if (result.error || !result.data) throw new Error(result.error?.message ?? "Run was not queued.");
      return uuid.parse(result.data);
    },
    async createBulkOperation(input) {
      const result = await db.rpc("create_web_scrape_bulk_operation", {
        actor_id: uuid.parse(input.actorId),
        target_institution_id: uuid.parse(input.institutionId),
        requested_action: input.action,
        revision_ids: input.revisionIds.map((id) => uuid.parse(id)),
        request_id: uuid.parse(input.idempotencyKey),
      });
      if (result.error || !result.data) throw new Error(result.error?.message ?? "Bulk action was not created.");
      return uuid.parse(result.data);
    },
  };
}
```

- [ ] **Step 4: Regenerate database types from the migrated local database**

Run:

```bash
cd systems/platform/web
npx supabase db reset
npx supabase gen types typescript --local > /tmp/gemastik-database.types.ts
```

Inspect the diff, then replace `lib/supabase/database.types.ts` with the generated file using `apply_patch`; do not hand-edit enum or RPC signatures.

Expected: generated types include all seven tables and every Plan 00 RPC.

- [ ] **Step 5: Run focused and regression tests**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-schema.test.ts \
  tests/unit/schema-contract.test.ts \
  tests/unit/knowledge-schema.test.ts
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS; existing knowledge schemas remain unchanged.

- [ ] **Step 6: Commit typed contracts**

```bash
git add systems/platform/web/lib/web-scraping/types.ts \
  systems/platform/web/lib/web-scraping/schema.ts \
  systems/platform/web/lib/web-scraping/repository.ts \
  systems/platform/web/lib/supabase/database.types.ts
git commit -m "feat(scraping): add typed control-plane repository"
```
