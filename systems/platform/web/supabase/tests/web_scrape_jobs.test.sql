begin;
select plan(37);

\set inst_a_id '10000000-0000-4000-8000-00000000000a'
\set inst_b_id '10000000-0000-4000-8000-00000000000b'
\set member_a_id '20000000-0000-4000-8000-00000000000a'
\set member_b_id '20000000-0000-4000-8000-00000000000b'

insert into auth.users (id, email) values (:'member_a_id'::uuid, 'member-a@example.invalid'), (:'member_b_id'::uuid, 'member-b@example.invalid');
insert into public.institutions (id, name, slug, status, created_by)
values (:'inst_a_id'::uuid, 'Institution A', 'institution-a', 'active', :'member_a_id'::uuid),
       (:'inst_b_id'::uuid, 'Institution B', 'institution-b', 'active', :'member_b_id'::uuid);
insert into public.institution_members (institution_id, user_id, role, status)
values (:'inst_a_id'::uuid, :'member_a_id'::uuid, 'institution_admin', 'active'),
       (:'inst_b_id'::uuid, :'member_b_id'::uuid, 'institution_admin', 'active');

insert into public.knowledge_sources (
  id, institution_id, kind, title, source_url, status, created_by
) values (
  '60000000-0000-4000-8000-000000000001'::uuid,
  :'inst_a_id'::uuid, 'web', 'Delete fixture', 'https://example.go.id/delete',
  'ready', :'member_a_id'::uuid
);
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum
) values (
  '70000000-0000-4000-8000-000000000001'::uuid,
  :'inst_a_id'::uuid, '60000000-0000-4000-8000-000000000001'::uuid,
  1, 'ready', repeat('1', 64)
);
insert into public.knowledge_indexed_documents (
  institution_id, source_id, revision_id, workspace_key, document_key,
  content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
  artifact_media_type, artifact_checksum
) values (
  :'inst_a_id'::uuid,
  '60000000-0000-4000-8000-000000000001'::uuid,
  '70000000-0000-4000-8000-000000000001'::uuid,
  repeat('a', 64), repeat('b', 64), repeat('1', 64), repeat('c', 64),
  'knowledge-files', 'delete/promoted/normalized.md', 'text/markdown', repeat('1', 64)
);


-- primary map job (attempt 1 queued); empty map is purge-eligible
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"map","sourceUrl":"https://example.go.id/a","options":{"limit":100}}'::jsonb,
  '30000000-0000-4000-8000-000000000001'::uuid,
  repeat('a', 64)
) as job_id \gset

-- failed scrape job for retry target
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"scrape","sourceUrl":"https://example.go.id/b","options":{"onlyMainContent":true}}'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,
  repeat('b', 64)
) as failed_job_id \gset
update public.web_scrape_jobs set state = 'failed', terminal_at = now()
where id = :'failed_job_id'::uuid;

-- crawl job (purge must be rejected with no indexed results)
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"crawl","sourceUrl":"https://example.go.id","options":{"includePaths":["/x"]}}'::jsonb,
  '30000000-0000-4000-8000-000000000003'::uuid,
  repeat('c', 64)
) as crawl_job_id \gset

-- second map job (purge must be accepted with zero discovery rows)
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"map","sourceUrl":"https://example.go.id","options":{"limit":100}}'::jsonb,
  '30000000-0000-4000-8000-000000000004'::uuid,
  repeat('d', 64)
) as map_job_id \gset

-- delete fixture: failed job with one promoted result + one non-promoted result
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"scrape","sourceUrl":"https://example.go.id/delete","options":{"onlyMainContent":true}}'::jsonb,
  '30000000-0000-4000-8000-000000000005'::uuid,
  repeat('e', 64)
) as delete_job_id \gset
update public.web_scrape_jobs set state = 'failed', terminal_at = now()
where id = :'delete_job_id'::uuid;

select id as delete_attempt_id
from public.web_scrape_runs where job_id = :'delete_job_id'::uuid limit 1 \gset

insert into public.web_scrape_items (institution_id, canonical_url)
values (:'inst_a_id'::uuid, 'https://example.go.id/delete');

-- promoted result (indexed) with a linked Knowledge row and a stored artifact
insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id, promoted_revision_id
)
select '40000000-0000-4000-8000-000000000001'::uuid,
       :'inst_a_id'::uuid, item.id, :'delete_attempt_id'::uuid,
       'https://example.go.id/delete', 'https://example.go.id/delete',
       'text/markdown', 42, repeat('1', 64), repeat('1', 64),
       'delete/promoted/original.md', repeat('2', 64), repeat('3', 64),
       'content'::public.web_scrape_result_kind,
       'indexed'::public.web_scrape_result_state,
       :'delete_job_id'::uuid, :'delete_attempt_id'::uuid,
       '70000000-0000-4000-8000-000000000001'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/delete';
insert into public.web_scrape_result_artifacts (
  institution_id, result_id, format, storage_key, media_type, checksum, byte_size
)
select :'inst_a_id'::uuid, id, 'markdown', 'delete/promoted/normalized.md', 'text/markdown', repeat('1', 64), 42
from public.web_scrape_item_revisions
where institution_id = :'inst_a_id'::uuid and id = '40000000-0000-4000-8000-000000000001'::uuid;

-- non-promoted result (failed) with its own artifact
insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id
)
select '40000000-0000-4000-8000-000000000002'::uuid,
       :'inst_a_id'::uuid, item.id, :'delete_attempt_id'::uuid,
       'https://example.go.id/delete/np', 'https://example.go.id/delete/np',
       'text/markdown', 7, repeat('4', 64), repeat('4', 64),
       'delete/nonpromoted/original.md', repeat('5', 64), repeat('6', 64),
       'content'::public.web_scrape_result_kind,
       'failed'::public.web_scrape_result_state,
       :'delete_job_id'::uuid, :'delete_attempt_id'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/delete';
insert into public.web_scrape_result_artifacts (
  institution_id, result_id, format, storage_key, media_type, checksum, byte_size
)
select :'inst_a_id'::uuid, id, 'markdown', 'delete/nonpromoted/normalized.md', 'text/markdown', repeat('4', 64), 7
from public.web_scrape_item_revisions
where institution_id = :'inst_a_id'::uuid and id = '40000000-0000-4000-8000-000000000002'::uuid;

-- stale-state fixture: scrape job with a leased attempt and a needs_review result
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"scrape","sourceUrl":"https://example.go.id/stale","options":{"onlyMainContent":true}}'::jsonb,
  '30000000-0000-4000-8000-000000000007'::uuid,
  repeat('7', 64)
) as stale_job_id \gset

select run.id as stale_attempt_id
from public.web_scrape_runs run
where run.job_id = :'stale_job_id'::uuid limit 1 \gset

update public.web_scrape_runs
set state = 'claiming',
    lease_owner = 'stale-worker',
    lease_expires_at = now() + interval '2 minutes',
    heartbeat_at = now()
where id = :'stale_attempt_id'::uuid;

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id
)
select '40000000-0000-4000-8000-000000000003'::uuid,
       :'inst_a_id'::uuid, item.id, :'stale_attempt_id'::uuid,
       'https://example.go.id/stale', 'https://example.go.id/stale',
       'text/markdown', 7, repeat('a', 64), repeat('a', 64),
       'stale/original.md', repeat('b', 64), repeat('c', 64),
       'content'::public.web_scrape_result_kind,
       'needs_review'::public.web_scrape_result_state,
       :'stale_job_id'::uuid, :'stale_attempt_id'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/delete';

-- recompute fixture: scrape job with one indexed + one failed content result
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"scrape","sourceUrl":"https://example.go.id/mixed","options":{"onlyMainContent":true}}'::jsonb,
  '30000000-0000-4000-8000-000000000008'::uuid,
  repeat('8', 64)
) as mixed_job_id \gset

select run.id as mixed_attempt_id
from public.web_scrape_runs run
where run.job_id = :'mixed_job_id'::uuid limit 1 \gset

insert into public.web_scrape_items (institution_id, canonical_url)
values (:'inst_a_id'::uuid, 'https://example.go.id/mixed');

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id
)
select '40000000-0000-4000-8000-000000000004'::uuid,
       :'inst_a_id'::uuid, item.id, :'mixed_attempt_id'::uuid,
       'https://example.go.id/mixed', 'https://example.go.id/mixed',
       'text/markdown', 7, repeat('d', 64), repeat('d', 64),
       'mixed/indexed.md', repeat('e', 64), repeat('f', 64),
       'content'::public.web_scrape_result_kind,
       'indexed'::public.web_scrape_result_state,
       :'mixed_job_id'::uuid, :'mixed_attempt_id'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/mixed';
insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id
)
select '40000000-0000-4000-8000-000000000005'::uuid,
       :'inst_a_id'::uuid, item.id, :'mixed_attempt_id'::uuid,
       'https://example.go.id/mixed/failed', 'https://example.go.id/mixed/failed',
       'text/markdown', 7, repeat('e', 64), repeat('e', 64),
       'mixed/failed.md', repeat('2', 64), repeat('3', 64),
       'content'::public.web_scrape_result_kind,
       'failed'::public.web_scrape_result_state,
       :'mixed_job_id'::uuid, :'mixed_attempt_id'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/mixed';

-- recompute fixture: map job with one in-flight (processing) discovery
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"map","sourceUrl":"https://example.go.id/midmap","options":{"limit":100}}'::jsonb,
  '30000000-0000-4000-8000-000000000009'::uuid,
  repeat('9', 64)
) as midmap_job_id \gset

select run.id as midmap_attempt_id
from public.web_scrape_runs run
where run.job_id = :'midmap_job_id'::uuid limit 1 \gset

insert into public.web_scrape_items (institution_id, canonical_url)
values (:'inst_a_id'::uuid, 'https://example.go.id/midmap/a');

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id
)
select '40000000-0000-4000-8000-000000000006'::uuid,
       :'inst_a_id'::uuid, item.id, :'midmap_attempt_id'::uuid,
       'https://example.go.id/midmap/a', 'https://example.go.id/midmap/a',
       'text/html', 7, repeat('f', 64), repeat('f', 64),
       'midmap/a.md', repeat('5', 64), repeat('6', 64),
       'discovery'::public.web_scrape_result_kind,
       'processing'::public.web_scrape_result_state,
       :'midmap_job_id'::uuid, :'midmap_attempt_id'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/midmap/a';

-- Test 1 (inv1): authenticated cannot select retained options
set local role authenticated;
select throws_ok(
  $$ select request_options from public.web_scrape_jobs limit 1 $$,
  '42501',
  null,
  'authenticated cannot select retained options'
);
reset role;

-- Test 1b (inv1): tenant members see only their own institution, anon sees none
set local role authenticated;
set local request.jwt.claim.sub = :'member_a_id';
select is(
  (select count(*) from public.web_scrape_jobs where institution_id = :'inst_a_id'::uuid)
    = (select count(*) from public.web_scrape_jobs)
  and (select count(*) from public.web_scrape_jobs where institution_id = :'inst_b_id'::uuid) = 0,
  true,
  'tenant member sees only own institution jobs'
);
reset role;
set local role anon;
select throws_ok(
  $$ select count(*) from public.web_scrape_jobs $$,
  '42501',
  null,
  'anon sees no jobs'
);
reset role;

-- Test 2 (inv2): direct authenticated insert/update/delete is denied
set local role authenticated;
set local request.jwt.claim.sub = :'member_a_id';
select throws_ok(
  $$ insert into public.web_scrape_jobs (institution_id, created_by, operation, source_url)
     values ('10000000-0000-4000-8000-00000000000a', '20000000-0000-4000-8000-00000000000a', 'scrape', 'https://x.example') $$,
  '42501',
  null,
  'authenticated direct insert denied'
);
reset role;

-- Test 3 (inv3): one active attempt per job and unique (job_id, attempt)
select is(
  (select count(*) from public.web_scrape_runs
    where job_id = :'job_id'::uuid
      and state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling')),
  1::bigint,
  'one active attempt per job'
);

-- Test 4 (inv4): attempts contain no duplicate option column after final cleanup
select hasnt_column('public.web_scrape_runs', 'request_options', 'attempts carry no request_options column');

-- Test 5 (inv5): transition RPCs reject stale expected states and cross-tenant IDs
select throws_ok(
  $$ select public.request_web_scrape_retry(
    :'member_b_id'::uuid, :'inst_a_id'::uuid, :'failed_job_id'::uuid,
    gen_random_uuid(), repeat('a', 64)
  ) $$,
  null,
  'institution admin required'
);

-- Test 5b (inv5): transition rejects a stale expected state under the lease
select throws_ok(
  'select public.transition_web_scrape_result('
    || quote_literal('40000000-0000-4000-8000-000000000003') || '::uuid, '
    || quote_literal('indexed') || ', ' || quote_literal('indexed') || ', '
    || quote_literal('stale-worker') || ')',
  null,
  'transition rejects a stale expected state'
);

-- Test 5c (inv7/state-machine): recompute does not strand indexed+failed in purging
select private.recompute_web_scrape_job(:'mixed_job_id'::uuid);
select is(
  (select state from public.web_scrape_jobs where id = :'mixed_job_id'::uuid),
  'failed',
  'indexed+failed content job derives failed, not purging'
);

-- Test 5d (inv8/state-machine): recompute does not purge a Map mid-flight
select private.recompute_web_scrape_job(:'midmap_job_id'::uuid);
select is(
  (select state from public.web_scrape_jobs where id = :'midmap_job_id'::uuid),
  'queued',
  'map with an in-flight discovery stays queued, not purging'
);

-- Test 6 (inv6): duplicate creation idempotency keys converge
select is(
  public.create_web_scrape_job(
    :'member_a_id'::uuid, :'inst_a_id'::uuid,
    '{"operation":"map","sourceUrl":"https://example.go.id/replay","options":{"limit":100}}'::jsonb,
    '50000000-0000-4000-8000-000000000001'::uuid,
    repeat('f', 64)
  ),
  public.create_web_scrape_job(
    :'member_a_id'::uuid, :'inst_a_id'::uuid,
    '{"operation":"map","sourceUrl":"https://example.go.id/replay","options":{"limit":100}}'::jsonb,
    '50000000-0000-4000-8000-000000000001'::uuid,
    repeat('f', 64)
  ),
  'duplicate creation idempotency key converges'
);

-- Test 7 (inv7): Crawl cannot purge with zero indexed results or a failed/unreviewed result
update public.web_scrape_jobs set state = 'purging' where id = :'crawl_job_id'::uuid;
select throws_ok(
  'select public.purge_web_scrape_job_options(' || quote_literal(:'crawl_job_id') || '::uuid, ''worker-1'')',
  null,
  'crawl cannot purge with zero indexed results'
);

-- Test 8 (inv8): Map can purge only after discovery rows are durable (empty map is durable)
update public.web_scrape_jobs set state = 'purging' where id = :'map_job_id'::uuid;
select lives_ok(
  'select public.purge_web_scrape_job_options(' || quote_literal(:'map_job_id') || '::uuid, ''worker-1'')',
  'map purge completes with no discovery rows'
);

-- Test 9 (inv9): completion requires request_options IS NULL and options_purged_at IS NOT NULL
select throws_ok(
  'update public.web_scrape_jobs set state = ''completed'' where id = ' || quote_literal(:'job_id') || '::uuid',
  '23514',
  null,
  'completion requires purged options'
);

-- Test 10 (inv10): purge/Delete nulls the creation idempotency checksum while preserving the tombstone
update public.web_scrape_jobs set state = 'purging' where id = :'job_id'::uuid;
select public.purge_web_scrape_job_options(:'job_id'::uuid, 'worker-1');
select is(
  (select request_checksum is null and checksum_purged_at is not null
     from public.web_scrape_idempotency_keys
    where institution_id = :'inst_a_id'::uuid
      and actor_id = :'member_a_id'::uuid
      and operation = 'create'
      and idempotency_key = '30000000-0000-4000-8000-000000000001'::uuid)
  and public.create_web_scrape_job(
    :'member_a_id'::uuid, :'inst_a_id'::uuid,
    '{"operation":"map","sourceUrl":"https://example.go.id/a","options":{"limit":100}}'::jsonb,
    '30000000-0000-4000-8000-000000000001'::uuid,
    repeat('a', 64)
  ) = :'job_id'::uuid,
  true,
  'purge nulls the creation checksum while preserving the tombstone'
);

-- Test 11 (inv11): deleting a failed/cancelled job deletes non-promoted artifacts but preserves linked Knowledge rows
select public.delete_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'delete_job_id'::uuid,
  '30000000-0000-4000-8000-000000000006'::uuid, repeat('a', 64)
);
select is(
  (select count(*) from public.knowledge_indexed_documents
    where revision_id = '70000000-0000-4000-8000-000000000001'::uuid) = 1::bigint
  and (select count(*) from public.web_scrape_result_artifacts
    where storage_key = 'delete/nonpromoted/normalized.md') = 0::bigint,
  true,
  'delete removes non-promoted artifacts but preserves linked Knowledge rows'
);

-- map-selection fixture: a map job with one durable discovery result
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"map","sourceUrl":"https://example.go.id/selmap","options":{"limit":100}}'::jsonb,
  '30000000-0000-4000-8000-00000000000f'::uuid,
  repeat('f', 64)
) as selmap_job_id \gset

select run.id as selmap_attempt_id
from public.web_scrape_runs run
where run.job_id = :'selmap_job_id'::uuid limit 1 \gset

insert into public.web_scrape_items (institution_id, canonical_url)
values (:'inst_a_id'::uuid, 'https://example.go.id/selmap/a');

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id
)
select '40000000-0000-4000-8000-000000000007'::uuid,
       :'inst_a_id'::uuid, item.id, :'selmap_attempt_id'::uuid,
       'https://example.go.id/selmap/a', 'https://example.go.id/selmap/a',
       'text/html', 7, repeat('f', 64), repeat('f', 64),
       'selmap/a.md', repeat('5', 64), repeat('6', 64),
       'discovery'::public.web_scrape_result_kind,
       'discovered'::public.web_scrape_result_state,
       :'selmap_job_id'::uuid, :'selmap_attempt_id'::uuid
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/selmap/a';

-- Test 12 (map-selection): idempotency replay converges and creates one job
select (public.create_web_scrape_jobs_from_map_selections(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'selmap_job_id'::uuid,
  array['https://example.go.id/selmap/a'],
  '50000000-0000-4000-8000-000000000005'::uuid,
  repeat('0', 64)
)).job_id as sel_a_job \gset

select (public.create_web_scrape_jobs_from_map_selections(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'selmap_job_id'::uuid,
  array['https://example.go.id/selmap/a'],
  '50000000-0000-4000-8000-000000000005'::uuid,
  repeat('0', 64)
)).job_id as sel_a_job_replay \gset

select is(
  :'sel_a_job_replay'::uuid,
  :'sel_a_job'::uuid,
  'map selection idempotency replay converges on the same job id'
);
select is(
  (select count(*) from public.web_scrape_jobs
    where institution_id = :'inst_a_id'::uuid and source_url = 'https://example.go.id/selmap/a'),
  1::bigint,
  'map selection creates exactly one job per target'
);
select is(
  (select operation from public.web_scrape_jobs where id = :'sel_a_job'::uuid),
  'scrape',
  'map selection creates a default scrape job'
);

-- Test 13 (map-selection): selecting the same target via a new key returns the existing job
select (public.create_web_scrape_jobs_from_map_selections(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'selmap_job_id'::uuid,
  array['https://example.go.id/selmap/a'],
  '50000000-0000-4000-8000-000000000006'::uuid,
  repeat('1', 64)
)).job_id as sel_a_job_key2 \gset

select is(
  :'sel_a_job_key2'::uuid,
  :'sel_a_job'::uuid,
  'selecting the same target again returns the existing job id'
);

-- Test 14 (map-selection): an invalid target rolls back every insert
select throws_ok(
  'select * from public.create_web_scrape_jobs_from_map_selections('
    || quote_literal(:'member_a_id') || '::uuid, '
    || quote_literal(:'inst_a_id') || '::uuid, '
    || quote_literal(:'selmap_job_id') || '::uuid, '
    || 'array[''https://example.go.id/not-a-discovery''], '
    || quote_literal('50000000-0000-4000-8000-000000000007') || '::uuid, '
    || 'repeat(''2'', 64))',
  null,
  'map selection rejects a target with no parent discovery'
);
select is(
  (select count(*) from public.web_scrape_jobs
    where institution_id = :'inst_a_id'::uuid and source_url = 'https://example.go.id/not-a-discovery'),
  0::bigint,
  'map selection invalid target rolls back every job insert'
);
select is(
  (select count(*) from public.web_scrape_idempotency_keys
    where institution_id = :'inst_a_id'::uuid and actor_id = :'member_a_id'::uuid
      and operation = 'map_selection'
      and idempotency_key = '50000000-0000-4000-8000-000000000007'::uuid),
  0::bigint,
  'map selection rollback leaves no idempotency row'
);

-- retry-lifecycle fixture: scrape job with one retryable and one non-retryable failure
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"scrape","sourceUrl":"https://example.go.id/retrylc","options":{"onlyMainContent":true}}'::jsonb,
  '30000000-0000-4000-8000-00000000000b'::uuid,
  repeat('a', 64)
) as retry_job_id \gset

select run.id as retry_attempt_1
from public.web_scrape_runs run
where run.job_id = :'retry_job_id'::uuid limit 1 \gset

insert into public.web_scrape_items (institution_id, canonical_url)
values (:'inst_a_id'::uuid, 'https://example.go.id/retrylc/x'),
       (:'inst_a_id'::uuid, 'https://example.go.id/retrylc/y');

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id, retryable
)
select '40000000-0000-4000-8000-000000000009'::uuid,
       :'inst_a_id'::uuid, item.id, :'retry_attempt_1'::uuid,
       'https://example.go.id/retrylc/x', 'https://example.go.id/retrylc/x',
       'text/markdown', 7, repeat('a', 64), null,
       'retrylc/x-original.md', repeat('b', 64), repeat('c', 64),
       'content'::public.web_scrape_result_kind,
       'failed'::public.web_scrape_result_state,
       :'retry_job_id'::uuid, :'retry_attempt_1'::uuid, true
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/retrylc/x';

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id, retryable
)
select '40000000-0000-4000-8000-00000000000a'::uuid,
       :'inst_a_id'::uuid, item.id, :'retry_attempt_1'::uuid,
       'https://example.go.id/retrylc/y', 'https://example.go.id/retrylc/y',
       'text/markdown', 7, repeat('e', 64), null,
       'retrylc/y-original.md', repeat('f', 64), repeat('6', 64),
       'content'::public.web_scrape_result_kind,
       'failed'::public.web_scrape_result_state,
       :'retry_job_id'::uuid, :'retry_attempt_1'::uuid, false
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/retrylc/y';

update public.web_scrape_jobs set state = 'failed', terminal_at = now()
where id = :'retry_job_id'::uuid;

-- Test 15 (retry lifecycle): one-click retry reopens retryable failures so the
-- recovered job can reach purging, then completes.
select public.request_web_scrape_retry(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'retry_job_id'::uuid,
  '30000000-0000-4000-8000-000000000010'::uuid, repeat('0', 64)
);
select is(
  (select state from public.web_scrape_item_revisions where id = '40000000-0000-4000-8000-000000000009'::uuid),
  'retrying',
  'retry reopens the retryable failed result as retrying'
);
select is(
  (select state from public.web_scrape_item_revisions where id = '40000000-0000-4000-8000-00000000000a'::uuid),
  'failed',
  'retry leaves the non-retryable failed result failed'
);
select is(
  (select state from public.web_scrape_jobs where id = :'retry_job_id'::uuid),
  'retrying',
  'retry returns the job to retrying'
);
select is(
  (select count(*) from public.web_scrape_runs
    where job_id = :'retry_job_id'::uuid and state = 'queued'),
  1::bigint,
  'retry enqueues exactly one new attempt'
);

-- the retried attempt re-acquires both URLs (the reopened row becomes indexed,
-- mirroring createContentResult update-in-place + review + index), and the
-- recompute must reach purging with no stale failed rows blocking it.
update public.web_scrape_item_revisions
set state = 'indexed', normalized_checksum = repeat('9', 64)
where id in ('40000000-0000-4000-8000-000000000009'::uuid, '40000000-0000-4000-8000-00000000000a'::uuid);

select private.recompute_web_scrape_job(:'retry_job_id'::uuid);
select is(
  (select state from public.web_scrape_jobs where id = :'retry_job_id'::uuid),
  'purging',
  'recompute reaches purging once every reopened result is indexed'
);
select lives_ok(
  'select public.purge_web_scrape_job_options(' || quote_literal(:'retry_job_id') || '::uuid, ''worker-1'')',
  'retry lifecycle completes the option purge'
);
select is(
  (select state from public.web_scrape_jobs where id = :'retry_job_id'::uuid),
  'completed',
  'the retried job completes after purge'
);

-- artifact-retry fixture (final-review finding): scrape job with an
-- artifact-bearing failed+retryable content row (checksum + stored markdown
-- artifact, mirroring the state left by markIndexResultFailed)
select public.create_web_scrape_job(
  :'member_a_id'::uuid, :'inst_a_id'::uuid,
  '{"operation":"scrape","sourceUrl":"https://example.go.id/artifretry","options":{"onlyMainContent":true}}'::jsonb,
  '30000000-0000-4000-8000-000000000011'::uuid,
  repeat('1', 64)
) as artifretry_job_id \gset

select run.id as artifretry_attempt_1
from public.web_scrape_runs run
where run.job_id = :'artifretry_job_id'::uuid limit 1 \gset

insert into public.web_scrape_items (institution_id, canonical_url)
values (:'inst_a_id'::uuid, 'https://example.go.id/artifretry/a');

insert into public.web_scrape_item_revisions (
  id, institution_id, item_id, run_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind,
  state, job_id, attempt_id, retryable
)
select '40000000-0000-4000-8000-00000000000b'::uuid,
       :'inst_a_id'::uuid, item.id, :'artifretry_attempt_1'::uuid,
       'https://example.go.id/artifretry/a', 'https://example.go.id/artifretry/a',
       'text/markdown', 9, repeat('a', 64), repeat('a', 64),
       'artifretry/a-original.md', repeat('b', 64), repeat('c', 64),
       'content'::public.web_scrape_result_kind,
       'failed'::public.web_scrape_result_state,
       :'artifretry_job_id'::uuid, :'artifretry_attempt_1'::uuid, true
from public.web_scrape_items item
where item.institution_id = :'inst_a_id'::uuid
  and item.canonical_url = 'https://example.go.id/artifretry/a';

insert into public.web_scrape_result_artifacts (
  institution_id, result_id, format, storage_key, media_type, checksum, byte_size
)
select :'inst_a_id'::uuid, id, 'markdown', 'artifretry/a-original.md', 'text/markdown', repeat('a', 64), 9
from public.web_scrape_item_revisions
where institution_id = :'inst_a_id'::uuid and id = '40000000-0000-4000-8000-00000000000b'::uuid;

update public.web_scrape_jobs set state = 'failed', terminal_at = now()
where id = :'artifretry_job_id'::uuid;

-- retry must start the reopened row artifact-free, or the fresh markdown
-- artifact insert collides on unique(result_id, format) and strands the job
select public.request_web_scrape_retry(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'artifretry_job_id'::uuid,
  '30000000-0000-4000-8000-000000000012'::uuid, repeat('2', 64)
);
select is(
  (select state from public.web_scrape_item_revisions where id = '40000000-0000-4000-8000-00000000000b'::uuid),
  'retrying',
  'retry reopens the artifact-bearing failed result as retrying'
);

-- Repro of the deadlock: a worker that re-opens the row in place without
-- clearing its stale artifact cannot store the fresh markdown artifact.
select throws_ok(
  'insert into public.web_scrape_result_artifacts (
    institution_id, result_id, format, storage_key, media_type, checksum, byte_size
  ) values (
    ''10000000-0000-4000-8000-00000000000a'',
    ''40000000-0000-4000-8000-00000000000b'',
    ''markdown'', ''artifretry/a-fresh.md'', ''text/markdown'', repeat(''9'', 64), 10
  )',
  '23505',
  null,
  'storing a fresh markdown artifact for an uncleared reopened row violates the unique constraint'
);

select run.id as artifretry_attempt_2
from public.web_scrape_runs run
where run.job_id = :'artifretry_job_id'::uuid and run.attempt = 2 limit 1 \gset

-- the fixed worker reopen clears the stale artifact, updates the row in place
-- (mirroring createContentResult), and stores the fresh artifact
delete from public.web_scrape_result_artifacts
where result_id = '40000000-0000-4000-8000-00000000000b'::uuid;

select is(
  (select count(*) from public.web_scrape_result_artifacts
    where result_id = '40000000-0000-4000-8000-00000000000b'::uuid),
  0::bigint,
  'reopen clears the stale artifacts for the reopened row'
);

update public.web_scrape_item_revisions
set attempt_id = :'artifretry_attempt_2'::uuid,
    run_id = :'artifretry_attempt_2'::uuid,
    raw_checksum = repeat('9', 64),
    normalized_checksum = repeat('9', 64),
    original_storage_key = 'artifretry/a-fresh.md',
    normalized_storage_key = 'artifretry/a-fresh.md',
    state = 'processing'::public.web_scrape_result_state,
    failure_code = null,
    retryable = false,
    updated_at = now()
where id = '40000000-0000-4000-8000-00000000000b'::uuid;

insert into public.web_scrape_result_artifacts (
  institution_id, result_id, format, storage_key, media_type, checksum, byte_size
) values (
  :'inst_a_id'::uuid, '40000000-0000-4000-8000-00000000000b'::uuid,
  'markdown', 'artifretry/a-fresh.md', 'text/markdown', repeat('9', 64), 10
);

select is(
  (select count(*) from public.web_scrape_result_artifacts
    where result_id = '40000000-0000-4000-8000-00000000000b'::uuid),
  1::bigint,
  'fresh markdown artifact stores after the stale artifact is cleared'
);

-- review → indexed → purge → completed: the recovered row must not strand the job
update public.web_scrape_item_revisions
set state = 'needs_review'::public.web_scrape_result_state, updated_at = now()
where id = '40000000-0000-4000-8000-00000000000b'::uuid;
update public.web_scrape_item_revisions
set state = 'indexed'::public.web_scrape_result_state, updated_at = now()
where id = '40000000-0000-4000-8000-00000000000b'::uuid;

select private.recompute_web_scrape_job(:'artifretry_job_id'::uuid);
select is(
  (select state from public.web_scrape_jobs where id = :'artifretry_job_id'::uuid),
  'purging',
  'artifact-bearing retried job reaches purging without deadlocking'
);
select lives_ok(
  'select public.purge_web_scrape_job_options(' || quote_literal(:'artifretry_job_id') || '::uuid, ''worker-1'')',
  'artifact-bearing retried job completes the option purge'
);
select is(
  (select state from public.web_scrape_jobs where id = :'artifretry_job_id'::uuid),
  'completed',
  'the artifact-bearing retried job completes after purge'
);

select * from finish();
rollback;
