begin;
select plan(25);

\set actor_id '00000000-0000-0000-0000-0000000000d1'
\set first_key '10000000-0000-0000-0000-0000000000d1'
\set retry_key '10000000-0000-0000-0000-0000000000d2'
\set cancel_key '10000000-0000-0000-0000-0000000000d3'
\set review_key '10000000-0000-0000-0000-0000000000d4'
\set worker_key '10000000-0000-0000-0000-0000000000d5'
\set item_id '20000000-0000-0000-0000-0000000000d1'
\set result_id '30000000-0000-0000-0000-0000000000d1'

select id as platform_space_id
from public.knowledge_spaces
where owner_scope = 'platform' and institution_id is null
\gset

select has_column('web_scrape_jobs', 'knowledge_space_id');
select has_column('web_scrape_runs', 'knowledge_space_id');
select is(
  (select count(*)::int
   from information_schema.columns
   where table_schema = 'public'
     and table_name in (
       'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
       'web_scrape_item_revisions', 'web_scrape_result_artifacts',
       'web_scrape_map_selections', 'web_scrape_idempotency_keys',
       'web_scrape_workers'
     )
     and column_name in ('institution_id', 'target_institution_id')),
  0,
  'web scrape resources have no institution ownership columns'
);
select is(
  (select column_default
   from information_schema.columns
   where table_schema = 'public'
     and table_name = 'web_scrape_jobs'
     and column_name = 'knowledge_space_id'),
  null,
  'web scrape owner Space has no default'
);

insert into auth.users (id, email)
values (:'actor_id'::uuid, 'web-scrape@example.invalid');
insert into public.profiles (id, email, global_role)
values (:'actor_id'::uuid, 'web-scrape@example.invalid', 'platform_admin')
on conflict (id) do update set global_role = excluded.global_role, disabled_at = null;

select public.create_web_scrape_job(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  '{"operation":"scrape","sourceUrl":"https://example.invalid/one","options":{"onlyMainContent":true}}'::jsonb,
  :'first_key'::uuid,
  repeat('a', 64)
) as job_id \gset first_

select is(
  (select knowledge_space_id from public.web_scrape_jobs where id = :'first_job_id'::uuid),
  :'platform_space_id'::uuid,
  'created web scrape job uses the Platform Space'
);
select is(
  (select knowledge_space_id from public.web_scrape_runs where job_id = :'first_job_id'::uuid),
  :'platform_space_id'::uuid,
  'created web scrape run uses the Platform Space'
);

select public.create_web_scrape_job(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  '{"operation":"scrape","sourceUrl":"https://example.invalid/one","options":{"onlyMainContent":true}}'::jsonb,
  :'first_key'::uuid,
  repeat('a', 64)
) as job_id \gset replay_
select is(
  :'replay_job_id'::uuid,
  :'first_job_id'::uuid,
  'duplicate web scrape create converges by idempotency key'
);
select throws_ok(
  $$ select public.create_web_scrape_job(
    '00000000-0000-0000-0000-0000000000d1'::uuid,
    'platform',
    null::uuid,
    null::text,
    '{"operation":"scrape","sourceUrl":"https://example.invalid/one"}'::jsonb,
    '10000000-0000-0000-0000-0000000000d1'::uuid,
    repeat('b', 64)
  ) $$,
  null,
  'WEB_SCRAPE_IDEMPOTENCY_CONFLICT',
  'idempotency key rejects a changed request checksum'
);

select public.create_web_scrape_job(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  '{"operation":"scrape","sourceUrl":"https://example.invalid/retry"}'::jsonb,
  :'retry_key'::uuid, repeat('c', 64)
) as job_id \gset retry_
update public.web_scrape_jobs
set state = 'failed', terminal_at = now()
where id = :'retry_job_id'::uuid;
select throws_ok(
  format($$ select public.request_web_scrape_retry(
    %L::uuid, 'platform', null::uuid, null::text,
    %L::uuid, %L::uuid, 'not-a-checksum'
  ) $$, :'actor_id'::uuid, :'retry_job_id'::uuid, :'retry_key'::uuid),
  '22023',
  'WEB_SCRAPE_REQUEST_INVALID',
  'retry rejects an invalid checksum before mutating the job'
);
select public.request_web_scrape_retry(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  :'retry_job_id'::uuid, :'retry_key'::uuid, repeat('c', 64)
);
select is(
  (select state::text from public.web_scrape_jobs where id = :'retry_job_id'::uuid),
  'retrying',
  'failed web scrape job can enter retrying state'
);
select is(
  public.request_web_scrape_retry(
    :'actor_id'::uuid, 'platform', null::uuid, null::text,
    :'retry_job_id'::uuid, :'retry_key'::uuid, repeat('c', 64)
  ),
  :'retry_job_id'::uuid,
  'retry replay converges without a second state transition'
);
select throws_ok(
  format($$ select public.request_web_scrape_retry(
    %L::uuid, 'platform', null::uuid, null::text,
    %L::uuid, %L::uuid, repeat('b', 64)
  ) $$, :'actor_id'::uuid, :'retry_job_id'::uuid, :'retry_key'::uuid),
  '23505',
  'WEB_SCRAPE_IDEMPOTENCY_CONFLICT',
  'retry rejects a conflicting checksum for an existing mutation key'
);

select public.create_web_scrape_job(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  '{"operation":"scrape","sourceUrl":"https://example.invalid/cancel"}'::jsonb,
  :'cancel_key'::uuid, repeat('d', 64)
) as job_id \gset cancel_
select public.request_web_scrape_cancel(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  :'cancel_job_id'::uuid, :'cancel_key'::uuid, repeat('d', 64)
);
select is(
  (select state::text from public.web_scrape_jobs where id = :'cancel_job_id'::uuid),
  'cancelled',
  'queued web scrape job can enter cancelled state'
);

select public.create_web_scrape_job(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  '{"operation":"scrape","sourceUrl":"https://example.invalid/review"}'::jsonb,
  :'review_key'::uuid, repeat('e', 64)
) as job_id \gset review_
select public.request_web_scrape_review(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  :'review_job_id'::uuid, '{}'::jsonb, :'review_key'::uuid, repeat('e', 64)
);
select is(
  (select state::text from public.web_scrape_jobs where id = :'review_job_id'::uuid),
  'needs_review',
  'web scrape review request enters needs_review'
);
select public.fail_web_scrape_job(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  :'review_job_id'::uuid, :'review_key'::uuid, repeat('e', 64)
);
select is(
  (select state::text from public.web_scrape_jobs where id = :'review_job_id'::uuid),
  'failed',
  'review failure enters a terminal failed state'
);

select public.create_web_scrape_job(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  '{"operation":"scrape","sourceUrl":"https://example.invalid/worker"}'::jsonb,
  :'worker_key'::uuid, repeat('f', 64)
) as job_id \gset worker_
update public.web_scrape_runs
set state = 'completed', completed_at = now()
where job_id in (:'first_job_id'::uuid, :'retry_job_id'::uuid, :'cancel_job_id'::uuid, :'review_job_id'::uuid);

set local role service_role;
select id as attempt_id, job_id, state::text as attempt_state
from public.claim_web_scrape_attempt('scrape-worker', 90)
\gset claim_
select public.renew_web_scrape_attempt_lease(:'claim_attempt_id'::uuid, 'scrape-worker', 90)
  is not null as lease_renewed;
reset role;

select is(:'claim_attempt_state'::text, 'claiming'::text, 'worker claim enters claiming state');
select is(
  (select knowledge_space_id from public.web_scrape_runs where id = :'claim_attempt_id'::uuid),
  :'platform_space_id'::uuid,
  'claimed attempt remains in the Platform Space'
);

insert into public.web_scrape_items (id, canonical_url, knowledge_space_id)
values (:'item_id'::uuid, 'https://example.invalid/worker', :'platform_space_id'::uuid);
insert into public.web_scrape_item_revisions (
  id, item_id, run_id, canonical_url, final_url, media_type, byte_size,
  raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind, state,
  job_id, attempt_id, knowledge_space_id
) values (
  :'result_id'::uuid, :'item_id'::uuid, :'claim_attempt_id'::uuid,
  'https://example.invalid/worker', 'https://example.invalid/worker',
  'text/markdown', 7, repeat('1', 64), repeat('1', 64),
  'platform/web/original.md', repeat('2', 64), repeat('3', 64),
  'content'::public.web_scrape_result_kind,
  'discovered'::public.web_scrape_result_state,
  :'claim_job_id'::uuid, :'claim_attempt_id'::uuid, :'platform_space_id'::uuid
);
insert into public.web_scrape_result_artifacts (
  result_id, format, storage_key, media_type, checksum, byte_size, knowledge_space_id
) values (
  :'result_id'::uuid, 'markdown', 'platform/web/normalized.md',
  'text/markdown', repeat('1', 64), 7, :'platform_space_id'::uuid
);

set local role service_role;
select public.transition_web_scrape_result(
  :'result_id'::uuid,
  'discovered'::public.web_scrape_result_state,
  'processing'::public.web_scrape_result_state,
  'scrape-worker'
);
select is(
  (select state::text from public.web_scrape_item_revisions where id = :'result_id'::uuid),
  'processing',
  'worker transition moves a discovered result to processing'
);
select public.transition_web_scrape_result(
  :'result_id'::uuid,
  'processing'::public.web_scrape_result_state,
  'indexing'::public.web_scrape_result_state,
  'scrape-worker'
);
select is(
  (select state::text from public.web_scrape_item_revisions where id = :'result_id'::uuid),
  'indexing',
  'worker transition moves a result to indexing'
);
select result_id as indexed_result
from public.claim_web_scrape_index_result('scrape-worker', 90)
\gset index_
select public.complete_web_scrape_result_index(
  :'index_indexed_result'::uuid,
  'scrape-worker',
  repeat('4', 64),
  repeat('5', 64),
  repeat('1', 64),
  repeat('6', 64)
);
reset role;

select is(
  (select state::text from public.web_scrape_item_revisions where id = :'result_id'::uuid),
  'indexed',
  'worker index completion is terminal'
);
select is(
  has_function_privilege(
    'authenticated',
    'public.claim_web_scrape_attempt(text,integer)',
    'EXECUTE'
  ),
  false,
  'web scrape worker claims are service-role only'
);
select is(
  has_table_privilege('authenticated', 'public.web_scrape_jobs', 'SELECT'),
  false,
  'authenticated clients cannot directly read web scrape jobs'
);

-- Map children inherit the parent job's Space.
select public.create_web_scrape_job(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  '{"operation":"map","sourceUrl":"https://example.invalid/map","options":{"onlyMainContent":true}}'::jsonb,
  '10000000-0000-0000-0000-0000000000d6'::uuid, repeat('a', 64)
) as job_id \gset parent_
insert into public.web_scrape_items (id, canonical_url, knowledge_space_id)
values ('20000000-0000-0000-0000-0000000000d2'::uuid, 'https://example.invalid/child', :'platform_space_id'::uuid);
select id as run_id
from public.web_scrape_runs
where job_id = :'parent_job_id'::uuid
\gset parent_
insert into public.web_scrape_item_revisions (
  id, item_id, run_id, attempt_id, job_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind, state, knowledge_space_id
) values (
  '30000000-0000-0000-0000-0000000000d2'::uuid, '20000000-0000-0000-0000-0000000000d2'::uuid,
  :'parent_run_id'::uuid, :'parent_run_id'::uuid, :'parent_job_id'::uuid,
  'https://example.invalid/child', 'https://example.invalid/child',
  'text/markdown', 5, repeat('1', 64), repeat('1', 64), 'platform/discovery/original.md',
  repeat('2', 64), repeat('3', 64), 'discovery'::public.web_scrape_result_kind,
  'discovered'::public.web_scrape_result_state, :'platform_space_id'::uuid
);
select (public.create_web_scrape_jobs_from_map_selections(
  :'actor_id'::uuid, 'platform', null::uuid, null::text,
  :'parent_job_id'::uuid,
  array['https://example.invalid/child']::text[],
  '10000000-0000-0000-0000-0000000000d7'::uuid, repeat('b', 64)
)).job_id as child_job_id \gset
select is(
  (select knowledge_space_id from public.web_scrape_jobs where id = :'child_job_id'::uuid),
  :'platform_space_id'::uuid,
  'map-selection child job inherits the parent Space'
);
select is(
  (select knowledge_space_id from public.web_scrape_runs where job_id = :'child_job_id'::uuid),
  :'platform_space_id'::uuid,
  'map-selection child run inherits the parent Space'
);
select is(
  (select knowledge_space_id from public.web_scrape_map_selections where created_job_id = :'child_job_id'::uuid),
  :'platform_space_id'::uuid,
  'map-selection row inherits the parent Space'
);

select * from finish();
rollback;
