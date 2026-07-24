# Firecrawl Review, Promotion, and Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement availability-first Keep, safe Discard, Reprocess, Retry, idempotent bulk execution, candidate expiry, and explicit Rescrape migration for existing URL sources.

**Architecture:** Bulk operation items are the durable work queue. Keep atomically prepares or updates a `web` knowledge source and leases its new knowledge job to the scraping worker, which reuses stored originals/derivatives, re-ingests into the stable serving workspace, probes references, and uses the existing activation transaction; all other actions mutate only the candidate workspace and candidate artifacts.

**Tech Stack:** PostgreSQL/Supabase RPCs, TypeScript 6, existing LightRAG client/lifecycle, Supabase Storage, Vitest integration tests.

## Global Constraints

- Only `ready_for_review` candidates may be kept, discarded, or reprocessed; Retry requires a retryable failed phase.
- Keep re-ingests into the stable serving workspace; candidate graph state is never copied into serving storage.
- A previous serving revision remains active until processing, bounded reference probe, and atomic activation complete.
- Failed promotion leaves the candidate retryable and old serving knowledge unchanged.
- Discard and expiry delete only candidate documents/non-required artifacts.
- Reprocess uses the current pipeline profile and returns to `ready_for_review`.
- Bulk selections are immutable, idempotent, bounded, replayable, and retain per-item outcomes.
- Existing URL sources migrate only after explicit Rescrape and successful Keep.

---

### Task 1: Add web knowledge-source and promotion preparation contracts

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260725115000_web_source_kind.sql`
- Create: `systems/platform/web/supabase/migrations/20260725120000_web_scrape_promotion.sql`
- Create: `systems/platform/web/tests/unit/web-scrape-promotion-migration.test.ts`
- Modify: `systems/platform/web/lib/knowledge/types.ts`
- Modify: `systems/platform/web/components/knowledge/knowledge-collection.tsx`
- Modify: `systems/platform/web/lib/knowledge/queries.ts`

**Interfaces:**
- Consumes: candidate revision/config/item, `knowledge_sources`, `agent_knowledge_scopes`, `knowledge_source_revisions`, and `knowledge_jobs`.
- Produces:
  - source kind `web`
  - `prepare_web_scrape_promotion(actor_id, institution_id, candidate_revision_id, worker_id, lease_seconds) returns table(source_id, revision_id, job_id, agent_id)`
  - `complete_web_scrape_keep(candidate_revision_id, actor_id, target_promoted_revision_id) returns void`
  - `claim_abandoned_web_scrape_promotion(worker_id, lease_seconds) returns setof knowledge_jobs`
  - `fail_web_scrape_promotion(job_id, worker_id, failure) returns void`

- [ ] **Step 1: Write the failing migration contract**

Create `systems/platform/web/tests/unit/web-scrape-promotion-migration.test.ts`:

```typescript
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sourceKindSql = readFileSync(resolve(
  process.cwd(),
  "supabase/migrations/20260725115000_web_source_kind.sql",
), "utf8").toLowerCase();
const sql = readFileSync(resolve(
  process.cwd(),
  "supabase/migrations/20260725120000_web_scrape_promotion.sql",
), "utf8").toLowerCase();

describe("web scrape promotion migration", () => {
  it("adds a stored web source and availability-first promotion RPCs", () => {
    expect(sourceKindSql).toContain("alter type public.source_kind add value 'web'");
    expect(sql).toContain("function public.prepare_web_scrape_promotion");
    expect(sql).toContain("function public.complete_web_scrape_keep");
    expect(sql).toContain("for update");
    expect(sql).toContain("web_scrape_candidate_not_ready");
    expect(sql).not.toContain("active_revision_id = null");
  });
});
```

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-promotion-migration.test.ts
```

Expected: FAIL because the migration does not exist.

- [ ] **Step 3: Add the enum value in its own committed migration**

Create `systems/platform/web/supabase/migrations/20260725115000_web_source_kind.sql`:

```sql
alter type public.source_kind add value 'web';
```

Keeping this in its own migration ensures PostgreSQL commits the enum change
before the next migration uses `web` in constraints and inserts.

- [ ] **Step 4: Create the promotion migration**

Create `systems/platform/web/supabase/migrations/20260725120000_web_scrape_promotion.sql`:

```sql
alter table public.knowledge_sources drop constraint knowledge_sources_check;
alter table public.knowledge_sources add constraint knowledge_sources_check check (
  (kind = 'file' and storage_path is not null and content_text is null and source_url is null)
  or (kind = 'text' and content_text is not null and storage_path is null and source_url is null)
  or (kind = 'url' and source_url is not null and storage_path is null and content_text is null)
  or (kind = 'web' and source_url is not null and storage_path is not null and content_text is null)
);
alter table public.knowledge_sources drop constraint knowledge_sources_byte_size_check;
alter table public.knowledge_sources add constraint knowledge_sources_byte_size_check check (
  byte_size is null
  or (kind <> 'web' and byte_size between 0 and 20971520)
  or (kind = 'web' and byte_size between 0 and 104857600)
);

create or replace function public.prepare_web_scrape_promotion(
  actor_id uuid,
  target_institution_id uuid,
  candidate_revision_id uuid,
  worker_id text,
  lease_seconds integer default 90
) returns table (source_id uuid, revision_id uuid, job_id uuid, agent_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare candidate public.web_scrape_item_revisions%rowtype;
declare item public.web_scrape_items%rowtype;
declare config public.web_scrape_configs%rowtype;
declare target_source public.knowledge_sources%rowtype;
declare next_number integer;
begin
  perform private.assert_web_scrape_admin(actor_id, target_institution_id);
  select * into candidate from public.web_scrape_item_revisions
  where id = candidate_revision_id and institution_id = target_institution_id
  for update;
  if candidate.id is null or candidate.state <> 'ready_for_review' then
    raise exception 'WEB_SCRAPE_CANDIDATE_NOT_READY';
  end if;
  select * into item from public.web_scrape_items
  where id = candidate.item_id and institution_id = target_institution_id
  for update;
  select config_row.* into config
  from public.web_scrape_configs config_row
  where config_row.id = item.config_id
    and config_row.institution_id = target_institution_id
  for update;

  if item.knowledge_source_id is null then
    insert into public.knowledge_sources (
      institution_id, kind, title, storage_path, source_url, mime_type,
      byte_size, status, created_by
    ) values (
      target_institution_id,
      'web',
      left(coalesce(candidate.firecrawl_metadata->>'title', candidate.canonical_url), 200),
      candidate.original_storage_key,
      candidate.canonical_url,
      candidate.media_type,
      candidate.byte_size,
      'pending',
      actor_id
    ) returning * into target_source;
    insert into public.agent_knowledge_scopes (
      institution_id, agent_id, source_id, is_required
    ) values (
      target_institution_id, config.target_agent_id, target_source.id, false
    );
    update public.web_scrape_items
    set knowledge_source_id = target_source.id, updated_at = now()
    where id = item.id and institution_id = target_institution_id;
  else
    select * into target_source from public.knowledge_sources
    where id = item.knowledge_source_id
      and institution_id = target_institution_id and is_active
    for update;
    if target_source.id is null then raise exception 'WEB_SCRAPE_SOURCE_UNAVAILABLE'; end if;
    update public.knowledge_sources
    set kind = 'web',
        storage_path = candidate.original_storage_key,
        source_url = candidate.canonical_url,
        mime_type = candidate.media_type,
        byte_size = candidate.byte_size,
        status = case when active_revision_id is null then 'pending' else 'ready' end,
        updated_at = now()
    where id = target_source.id and institution_id = target_institution_id;
  end if;

  select coalesce(max(row.revision_number), 0) + 1 into next_number
  from public.knowledge_source_revisions row
  where row.source_id = target_source.id;
  insert into public.knowledge_source_revisions (
    institution_id, source_id, revision_number, status
  ) values (
    target_institution_id, target_source.id, next_number, 'processing'
  ) returning id into revision_id;
  insert into public.knowledge_jobs (
    institution_id, source_id, revision_id, status, operation, attempt,
    lease_owner, lease_expires_at, available_at, started_at
  ) values (
    target_institution_id, target_source.id, revision_id, 'processing',
    'index_revision', 1, worker_id,
    now() + make_interval(secs => lease_seconds), 'infinity'::timestamptz, now()
  ) returning id into job_id;
  update public.web_scrape_item_revisions
  set promoted_revision_id = revision_id, updated_at = now()
  where id = candidate.id and institution_id = candidate.institution_id;
  source_id := target_source.id;
  agent_id := config.target_agent_id;
  return next;
end;
$$;

create or replace function public.claim_abandoned_web_scrape_promotion(
  worker_id text,
  lease_seconds integer default 90
) returns setof public.knowledge_jobs
language plpgsql security definer set search_path = ''
as $$
declare claimed public.knowledge_jobs%rowtype;
begin
  select job.* into claimed
  from public.knowledge_jobs job
  join public.web_scrape_item_revisions candidate
    on candidate.promoted_revision_id = job.revision_id
    and candidate.institution_id = job.institution_id
  where job.operation = 'index_revision'
    and job.status = 'processing'
    and job.available_at = 'infinity'::timestamptz
    and job.lease_expires_at < now()
    and candidate.state = 'ready_for_review'
  order by job.lease_expires_at, job.id
  for update of job skip locked
  limit 1;
  if claimed.id is null then return; end if;
  update public.knowledge_jobs
  set lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      attempt = attempt + 1
  where id = claimed.id
  returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.fail_web_scrape_promotion(
  job_id uuid,
  worker_id text,
  failure jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare job public.knowledge_jobs%rowtype;
begin
  select * into job from public.knowledge_jobs
  where id = job_id for update;
  if job.id is null or job.status <> 'processing'
    or job.lease_owner <> worker_id or job.lease_expires_at <= now()
    or job.available_at <> 'infinity'::timestamptz
  then raise exception 'WEB_SCRAPE_PROMOTION_LEASE_INVALID'; end if;
  update public.knowledge_jobs
  set status = 'failed', completed_at = now(), lease_owner = null,
      lease_expires_at = null, error = failure
  where id = job.id;
  update public.knowledge_source_revisions
  set status = 'failed', error = failure
  where id = job.revision_id and institution_id = job.institution_id;
  update public.knowledge_sources
  set status = case
        when active_revision_id is null then 'failed'::public.processing_status
        else 'ready'::public.processing_status
      end,
      last_error = failure, updated_at = now()
  where id = job.source_id and institution_id = job.institution_id;
end;
$$;

create or replace function public.complete_web_scrape_keep(
  candidate_revision_id uuid,
  actor_id uuid,
  target_promoted_revision_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $$
declare candidate public.web_scrape_item_revisions%rowtype;
begin
  select * into candidate from public.web_scrape_item_revisions
  where id = candidate_revision_id for update;
  if candidate.id is null then raise exception 'WEB_SCRAPE_CANDIDATE_NOT_FOUND'; end if;
  perform private.assert_web_scrape_admin(actor_id, candidate.institution_id);
  if candidate.state <> 'ready_for_review' then
    raise exception 'WEB_SCRAPE_CANDIDATE_NOT_READY';
  end if;
  if not exists (
    select 1
    from public.knowledge_source_revisions revision
    join public.knowledge_sources source
      on source.id = revision.source_id and source.institution_id = revision.institution_id
    join public.web_scrape_items item
      on item.knowledge_source_id = source.id and item.institution_id = source.institution_id
    where revision.id = target_promoted_revision_id
      and revision.institution_id = candidate.institution_id
      and revision.serving_state = 'serving'
      and item.id = candidate.item_id
  ) then raise exception 'WEB_SCRAPE_PROMOTION_NOT_SERVING'; end if;
  update public.web_scrape_item_revisions
  set state = 'kept',
      promoted_revision_id = target_promoted_revision_id,
      reviewed_by = actor_id,
      reviewed_at = now(),
      updated_at = now()
  where id = candidate.id and institution_id = candidate.institution_id;
  update public.web_scrape_items
  set active_scrape_revision_id = candidate.id, updated_at = now()
  where id = candidate.item_id and institution_id = candidate.institution_id;
end;
$$;

revoke all on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.complete_web_scrape_keep(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, integer)
  to service_role;
grant execute on function public.complete_web_scrape_keep(uuid, uuid, uuid)
  to service_role;
revoke all on function public.claim_abandoned_web_scrape_promotion(text, integer)
  from public, anon, authenticated;
revoke all on function public.fail_web_scrape_promotion(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.claim_abandoned_web_scrape_promotion(text, integer)
  to service_role;
grant execute on function public.fail_web_scrape_promotion(uuid, text, jsonb)
  to service_role;
```

- [ ] **Step 5: Add `web` to platform projections**

Change:

```typescript
export type KnowledgeSourceKind = "file" | "text" | "url" | "web";
```

Add `"web": "Web"` to `kindLabels` and accept `web` in knowledge query parsing. Do not change file/text/URL create actions.

- [ ] **Step 6: Run focused regressions and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-promotion-migration.test.ts \
  tests/unit/knowledge-queries.test.ts \
  tests/components/management-patterns.test.tsx
npm run typecheck --workspace @gemastik/platform-web
```

Expected: PASS.

```bash
git add systems/platform/web/supabase/migrations/20260725115000_web_source_kind.sql \
  systems/platform/web/supabase/migrations/20260725120000_web_scrape_promotion.sql \
  systems/platform/web/tests/unit/web-scrape-promotion-migration.test.ts \
  systems/platform/web/lib/knowledge/types.ts \
  systems/platform/web/components/knowledge/knowledge-collection.tsx \
  systems/platform/web/lib/knowledge/queries.ts
git commit -m "feat(scraping): prepare web source promotions"
```

### Task 2: Add bounded reference probe and availability-first Keep

**Files:**
- Modify: `systems/platform/web/lib/lightrag/lifecycle.ts`
- Create: `systems/platform/web/lib/web-scraping/moderation.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-moderation.test.ts`
- Modify: `systems/platform/web/tests/unit/lightrag-lifecycle.test.ts`

**Interfaces:**
- Consumes: `prepare_web_scrape_promotion`, stored artifact bytes, `indexRevisionForScopes`.
- Produces:
  - `promoteCandidate(input): Promise<{ sourceId: string; revisionId: string }>`
  - `referenceProbe(client, workspaceKey, documentKey, signal): Promise<void>`

- [ ] **Step 1: Write failing promotion tests**

Create `systems/platform/web/tests/unit/web-scrape-moderation.test.ts`:

```typescript
it("activates only after the new document is processed and referenced", async () => {
  const trace: string[] = [];
  const ports = moderationPorts({
    onPrepare: () => trace.push("prepare"),
    onUpload: () => trace.push("upload"),
    onProcessed: () => trace.push("processed"),
    onProbe: () => trace.push("probe"),
    onActivate: () => trace.push("activate"),
    onCompleteKeep: () => trace.push("complete-keep"),
  });
  await promoteCandidate(candidateFixture(), ports, AbortSignal.timeout(5_000));
  expect(trace).toEqual([
    "prepare", "upload", "processed", "probe", "activate", "complete-keep",
  ]);
});

it("keeps the previous serving revision active when probe fails", async () => {
  const ports = moderationPorts({ probeFailure: new Error("REFERENCE_PROBE_FAILED") });
  await expect(promoteCandidate(
    changedCandidateFixture(),
    ports,
    AbortSignal.timeout(5_000),
  )).rejects.toThrow("REFERENCE_PROBE_FAILED");
  expect(ports.activate).not.toHaveBeenCalled();
  expect(ports.previousServingState()).toBe("serving");
});
```

Define the typed in-memory `moderationPorts` in the same file and assert it never consumes candidate workspace bytes from LightRAG; it consumes object-storage bytes.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/web-scrape-moderation.test.ts
```

Expected: FAIL because moderation module does not exist.

- [ ] **Step 3: Split processing from activation in the LightRAG lifecycle**

Add an optional callback to `indexRevisionForScopes`:

```typescript
beforeActivate?: (mappings: Array<{
  id: string;
  workspaceKey: string;
  documentKey: string;
  agentId: string;
}>) => Promise<void>;
```

After all mappings are processed and before the activation RPC:

```typescript
await input.beforeActivate?.(mappings.map((mapping) => ({
  id: mapping.id,
  workspaceKey: mapping.workspace_key,
  documentKey: mapping.document_key,
  agentId: mapping.agent_id,
})));
```

Update lifecycle tests to prove callback failure prevents activation.

- [ ] **Step 4: Implement the fixed reference probe**

In `moderation.ts`, query the serving workspace with the fixed server-owned text:

```typescript
const PROBE_QUERY =
  "Return one short factual statement supported by the newly indexed document.";
```

Consume the NDJSON stream without forwarding tokens. Require the first event to be references and require `documentKey` in its list before any token; bound the probe to 20 seconds and 100 references. A missing/mismatched reference throws non-retryable `REFERENCE_PROBE_FAILED`.

- [ ] **Step 5: Implement Keep orchestration**

`promoteCandidate()` must:

1. call `prepare_web_scrape_promotion`;
2. download and checksum-verify the institution-prefixed original; for Office
   input, also download and verify the cached PDF derivative and use that PDF as
   the serving-ingestion bytes without invoking LibreOffice again;
3. call `indexRevisionForScopes` for exactly the configuration target agent;
4. run the reference probe through `beforeActivate`;
5. call `complete_web_scrape_keep`;
6. retain the original and, for Office, the cached PDF derivative on the
   now-`kept` scrape revision; `knowledge_sources.storage_path` continues to
   reference that original, and kept revisions are excluded from expiry
   cleanup. After Keep metadata commits, enqueue deletion of only the
   candidate-workspace LightRAG document, not its retained storage artifacts;
7. on failure call `fail_web_scrape_promotion`; the job/revision fail, the
   previous active source remains `ready`, and the candidate remains reviewable.

Promotion jobs use `available_at = 'infinity'`, so the existing knowledge worker
cannot claim them. The scraping worker calls
`claim_abandoned_web_scrape_promotion` to recover only expired promotion leases
with the same document/idempotency keys.

Use the promotion knowledge job's leased worker ID in every existing lifecycle RPC.

- [ ] **Step 6: Run tests and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-moderation.test.ts \
  tests/unit/lightrag-lifecycle.test.ts
```

Expected: PASS.

```bash
git add systems/platform/web/lib/lightrag/lifecycle.ts \
  systems/platform/web/lib/web-scraping/moderation.ts \
  systems/platform/web/tests/unit/web-scrape-moderation.test.ts \
  systems/platform/web/tests/unit/lightrag-lifecycle.test.ts
git commit -m "feat(scraping): promote candidates availability-first"
```

### Task 3: Implement all bulk actions and replay

**Files:**
- Create: `systems/platform/web/lib/web-scraping/bulk-worker.ts`
- Modify: `systems/platform/web/worker/scraping-worker.ts`
- Create: `systems/platform/web/tests/integration/web-scrape-bulk.test.ts`

**Interfaces:**
- Consumes: `web_scrape_bulk_operation_items`.
- Produces: `processBulkItem(item, ports, signal): Promise<void>`.

- [ ] **Step 1: Write the hosted partial-success test**

Create `systems/platform/web/tests/integration/web-scrape-bulk.test.ts` to seed three revisions, create one Keep snapshot, force the middle probe to fail, and assert:

```typescript
expect(operation.state).toBe("completed_with_errors");
expect(outcomes).toEqual([
  { revision_id: first, state: "succeeded", failure_code: null },
  { revision_id: second, state: "failed", failure_code: "REFERENCE_PROBE_FAILED" },
  { revision_id: third, state: "succeeded", failure_code: null },
]);
```

Replay the same idempotency key and assert the same operation ID and no duplicate knowledge revision.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-bulk.test.ts
```

Expected: FAIL because bulk worker execution is absent; without explicit credentials the suite is `NOT RUN`.

- [ ] **Step 3: Implement bounded action handlers**

Create `bulk-worker.ts` with exact handlers:

- `keep`: call `promoteCandidate`.
- `discard`: delete candidate document idempotently, remove normalized/derivative objects, retain original only when required by audit policy, then transition to `discarded`.
- `reprocess`: delete candidate document, normalize again from original with the current profile, ingest with the same candidate document key and a new attempt count, transition to `ready_for_review`.
- `retry`: inspect `failed_phase`; resume storage upload, candidate upload, status poll, or deletion from the earliest incomplete boundary and transition back to review.

Each handler validates action/state again after locking the revision. Claim at most one item per worker loop with `FOR UPDATE SKIP LOCKED`. Aggregate counts update in the same transaction as item completion.

- [ ] **Step 4: Integrate the bulk queue**

In `ScrapingWorker.run()`, claim one bulk item before a new acquisition run, but respect the same global and per-institution concurrency admission. Renew the bulk item lease every 30 seconds and never hold a database transaction across Storage/LightRAG calls.

- [ ] **Step 5: Run integration and commit**

Run:

```bash
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-bulk.test.ts \
  tests/integration/lightrag-control-plane.test.ts
```

Expected: PASS or explicit `NOT RUN`.

```bash
git add systems/platform/web/lib/web-scraping/bulk-worker.ts \
  systems/platform/web/worker/scraping-worker.ts \
  systems/platform/web/tests/integration/web-scrape-bulk.test.ts
git commit -m "feat(scraping): execute idempotent bulk moderation"
```

### Task 4: Add candidate retention and explicit legacy URL Rescrape

**Files:**
- Create: `systems/platform/web/lib/web-scraping/retention.ts`
- Modify: `systems/platform/web/lib/knowledge/service.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts`
- Create: `systems/platform/web/tests/unit/web-scrape-retention.test.ts`
- Create: `systems/platform/web/tests/integration/web-scrape-rescrape.test.ts`

**Interfaces:**
- Consumes: ready candidate expiry timestamp and an existing `url` source.
- Produces:
  - `expireCandidates(now, limit, ports): Promise<number>`
  - `rescrapeUrlSource({ actorId, institutionId, sourceId }): Promise<{ runId: string }>`

- [ ] **Step 1: Write failing retention and Rescrape tests**

Assert:

```typescript
expect(await expireCandidates(now, 100, ports)).toBe(1);
expect(ports.deleteCandidate).toHaveBeenCalledOnce();
expect(ports.deleteServingDocument).not.toHaveBeenCalled();
expect(expired.state).toBe("expired");
```

For a legacy URL source, assert explicit Rescrape creates a page configuration linked to the source/item and one `rescrape` run; unchanged content creates no candidate revision and leaves the existing active source untouched.

- [ ] **Step 2: Run and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-retention.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-rescrape.test.ts
```

Expected: missing functions; hosted test may be `NOT RUN`.

- [ ] **Step 3: Implement expiry**

Claim at most 100 expired `ready_for_review` candidates with `FOR UPDATE SKIP LOCKED`, transition to `expired`, delete candidate document and normalized/derivative artifacts, preserve checksum/safe metadata/original according to configured retention, and record an audit event. A failed deletion leaves a retryable cleanup record and never changes serving mappings.

- [ ] **Step 4: Implement explicit legacy migration**

`rescrapeUrlSource()` authorizes the admin, locks an active `kind = 'url'` source, creates a manual one-page Scrape configuration when no linked item exists, links the item to the existing `knowledge_source_id`, and enqueues a `rescrape` run. Do not update the source kind/storage path until Keep invokes the promotion RPC.

- [ ] **Step 5: Run regressions and commit**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/web-scrape-retention.test.ts \
  tests/unit/knowledge-service.test.ts
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:integration --workspace @gemastik/platform-web -- \
  tests/integration/web-scrape-rescrape.test.ts
```

Expected: PASS or explicit `NOT RUN`; file/text source tests remain green.

```bash
git add systems/platform/web/lib/web-scraping/retention.ts \
  systems/platform/web/lib/knowledge/service.ts \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/actions.ts' \
  systems/platform/web/tests/unit/web-scrape-retention.test.ts \
  systems/platform/web/tests/integration/web-scrape-rescrape.test.ts
git commit -m "feat(scraping): expire candidates and rescrape legacy URLs"
```
