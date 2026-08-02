begin;
select plan(13);

-- =====================================================================
-- Fixtures: one institution with a default agent, two indexed Knowledge
-- sources. Source A is Unpublished (active_revision_id null); source B is
-- Published (active_revision_id = indexed_revision_id with serving
-- mappings), mirroring the backfill produced by the additive migration.
-- =====================================================================

\set inst_a_id '10000000-0000-4000-8000-00000000000a'
\set member_a_id '20000000-0000-4000-8000-00000000000a'

insert into auth.users (id, email) values (:'member_a_id'::uuid, 'member-a@example.invalid');
insert into public.institutions (id, name, slug, status, created_by)
values (:'inst_a_id'::uuid, 'Institution A', 'institution-a', 'active', :'member_a_id'::uuid);
insert into public.institution_members (institution_id, user_id, role, status)
values (:'inst_a_id'::uuid, :'member_a_id'::uuid, 'institution_admin', 'active');

-- Single global serving agent (Gemastik) introduced by the flat-skills cutover.
\set agent_a_id '00000000-0000-4000-8000-000000000001'

-- Source A: indexed but not serving.
insert into public.knowledge_sources (
  id, institution_id, kind, title, content_text, status, created_by
) values (
  '30000000-0000-4000-8000-000000000001'::uuid,
  :'inst_a_id'::uuid, 'text', 'Unpublished policy', 'approved content A',
  'ready', :'member_a_id'::uuid
);
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum
) values (
  '40000000-0000-4000-8000-000000000001'::uuid,
  :'inst_a_id'::uuid, '30000000-0000-4000-8000-000000000001'::uuid,
  1, 'ready', repeat('a', 64)
);
update public.knowledge_sources
set indexed_revision_id = '40000000-0000-4000-8000-000000000001'::uuid
where id = '30000000-0000-4000-8000-000000000001'::uuid;
insert into public.knowledge_indexed_documents (
  institution_id, source_id, revision_id, workspace_key, document_key,
  content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
  artifact_media_type, artifact_checksum
) values (
  :'inst_a_id'::uuid,
  '30000000-0000-4000-8000-000000000001'::uuid,
  '40000000-0000-4000-8000-000000000001'::uuid,
  repeat('1', 64), repeat('2', 64), repeat('a', 64), repeat('3', 64),
  'knowledge-files', 'indexed/a/source/a/rev/a/checksum', 'text/plain', repeat('a', 64)
);

-- Source B: published (active = indexed) with serving mappings.
insert into public.knowledge_sources (
  id, institution_id, kind, title, content_text, status, created_by
) values (
  '30000000-0000-4000-8000-000000000002'::uuid,
  :'inst_a_id'::uuid, 'text', 'Published policy', 'approved content B',
  'ready', :'member_a_id'::uuid
);
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum
) values (
  '40000000-0000-4000-8000-000000000002'::uuid,
  :'inst_a_id'::uuid, '30000000-0000-4000-8000-000000000002'::uuid,
  1, 'ready', repeat('b', 64)
);
update public.knowledge_sources
set indexed_revision_id = '40000000-0000-4000-8000-000000000002'::uuid,
    active_revision_id = '40000000-0000-4000-8000-000000000002'::uuid,
    serving_state = 'serving'::public.knowledge_serving_state
where id = '30000000-0000-4000-8000-000000000002'::uuid;
update public.knowledge_source_revisions
set serving_state = 'serving'::public.knowledge_serving_state, activated_at = now()
where id = '40000000-0000-4000-8000-000000000002'::uuid;
insert into public.knowledge_indexed_documents (
  institution_id, source_id, revision_id, workspace_key, document_key,
  content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
  artifact_media_type, artifact_checksum
) values (
  :'inst_a_id'::uuid,
  '30000000-0000-4000-8000-000000000002'::uuid,
  '40000000-0000-4000-8000-000000000002'::uuid,
  repeat('4', 64), repeat('5', 64), repeat('b', 64), repeat('6', 64),
  'knowledge-files', 'indexed/b/source/b/rev/b/checksum', 'text/plain', repeat('b', 64)
);
insert into public.lightrag_document_mappings (
  institution_id, agent_id, source_id, revision_id, workspace_key,
  document_key, content_checksum, pipeline_hash, state
) values (
  :'inst_a_id'::uuid, :'agent_a_id'::uuid,
  '30000000-0000-4000-8000-000000000002'::uuid,
  '40000000-0000-4000-8000-000000000002'::uuid,
  repeat('7', 64), repeat('8', 64), repeat('b', 64), repeat('9', 64),
  'serving'
);

\set source_id '30000000-0000-4000-8000-000000000001'
\set revision_id '40000000-0000-4000-8000-000000000001'
\set b_source_id '30000000-0000-4000-8000-000000000002'
\set b_revision_id '40000000-0000-4000-8000-000000000002'

-- =====================================================================
-- Test 1 (inv1): indexed revision exists while active_revision_id is null.
-- =====================================================================
select is(
  (select active_revision_id from public.knowledge_sources where id = :'source_id'::uuid),
  null::uuid,
  'isolated indexing does not publish'
);
select is(
  (select indexed_revision_id from public.knowledge_sources where id = :'source_id'::uuid),
  :'revision_id'::uuid,
  'indexed revision is retained independently'
);

-- =====================================================================
-- Test 3 (inv12): publication jobs are service-only.
-- =====================================================================
set local role authenticated;
set local request.jwt.claim.sub = :'member_a_id';
select throws_ok(
  $$ select * from public.knowledge_publication_jobs $$,
  '42501', null, 'publication jobs are service-only'
);
reset role;

-- =====================================================================
-- Test 4 (inv2): collection-visible items always have an indexed revision.
-- =====================================================================
select is(
  (select count(*) from public.knowledge_sources
    where is_active and indexed_revision_id is null),
  0::bigint,
  'collection-visible items always have an indexed revision'
);

-- =====================================================================
-- Test 5 (inv3): duplicate Publish idempotency keys converge.
-- =====================================================================
select (public.request_knowledge_publication(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'source_id'::uuid, 'publish',
  '50000000-0000-4000-8000-000000000001'::uuid, repeat('c', 64)
)).job_id as pub_job_id \gset
select (public.request_knowledge_publication(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'source_id'::uuid, 'publish',
  '50000000-0000-4000-8000-000000000001'::uuid, repeat('c', 64)
)).job_id as pub_job_id_replay \gset
select is(
  :'pub_job_id_replay'::uuid,
  :'pub_job_id'::uuid,
  'duplicate publish idempotency keys converge'
);

-- =====================================================================
-- Test 6 (inv4): only one active publication job exists per source.
-- =====================================================================
select is(
  (select count(*) from public.knowledge_publication_jobs
    where source_id = :'source_id'::uuid and status in ('pending', 'processing')),
  1::bigint,
  'only one active publication job per source'
);

-- =====================================================================
-- Test 7 (inv5): Publish requires every serving mapping to be processed.
-- =====================================================================
select (public.claim_knowledge_publication_job('publish-worker', 90)).id as claimed_job \gset
insert into public.lightrag_document_mappings (
  institution_id, agent_id, source_id, revision_id, workspace_key,
  document_key, content_checksum, pipeline_hash, state
) values (
  :'inst_a_id'::uuid, :'agent_a_id'::uuid, :'source_id'::uuid, :'revision_id'::uuid,
  repeat('a1', 32), repeat('a2', 32), repeat('a', 64), repeat('a3', 32),
  'pending'
);
select id as staged_mapping from public.lightrag_document_mappings
where source_id = :'source_id'::uuid and state = 'pending' limit 1 \gset
select throws_ok(
  'select public.complete_knowledge_publish('
    || quote_literal(:'claimed_job') || '::uuid, '
    || quote_literal('publish-worker') || ', '
    || 'array[' || quote_literal(:'staged_mapping') || '::uuid])',
  null,
  'publish requires every mapping processed'
);

-- =====================================================================
-- Test 8 (inv6): Publish failure cleans partial documents and leaves the
-- item Unpublished.
-- =====================================================================
select public.mark_knowledge_publication_remote_started(:'claimed_job'::uuid, 'publish-worker');
update public.lightrag_document_mappings
set state = 'deleted', deleted_at = now(), updated_at = now()
where id = :'staged_mapping'::uuid;
select public.complete_knowledge_publish_rollback(
  :'claimed_job'::uuid, 'publish-worker',
  array[:'staged_mapping'::uuid],
  '{"code":"PUBLISH_STAGE_FAILED","message":"partial staging removed"}'
);
select is(
  (select active_revision_id is null
     from public.knowledge_sources where id = :'source_id'::uuid)
  and (select publication_action is null
     from public.knowledge_sources where id = :'source_id'::uuid)
  and (select status = 'failed'
     from public.knowledge_publication_jobs where id = :'claimed_job'::uuid)
  and (select state = 'deleted'
     from public.lightrag_document_mappings where id = :'staged_mapping'::uuid),
  true,
  'publish failure cleans partial serving documents and leaves the item unpublished'
);

-- =====================================================================
-- Test 9 (inv3 extension): replay of a terminal (failed) job reports a
-- null pending action and the stable state, never the stale action.
-- =====================================================================
select is(
  (select publication_state = 'unpublished' and pending_action is null
     from public.request_knowledge_publication(
       :'member_a_id'::uuid, :'inst_a_id'::uuid, :'source_id'::uuid, 'publish',
       '50000000-0000-4000-8000-000000000001'::uuid, repeat('c', 64)
     )),
  true,
  'replay of a terminal publish job reports null pending action'
);

-- =====================================================================
-- Test 10 (inv7): Unpublish leaves the stable item Published until remote
-- deletion and database completion both succeed.
-- =====================================================================
select (public.request_knowledge_publication(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'b_source_id'::uuid, 'unpublish',
  '50000000-0000-4000-8000-000000000002'::uuid, repeat('d', 64)
)).job_id as unpub_job_id \gset
select (public.claim_knowledge_publication_job('unpublish-worker', 90)).id as claimed_unpub \gset
select is(
  (select active_revision_id = :'b_revision_id'::uuid
     from public.knowledge_sources where id = :'b_source_id'::uuid)
  and (select count(*) from public.lightrag_document_mappings
     where source_id = :'b_source_id'::uuid and state = 'serving') = 1::bigint,
  true,
  'unpublish leaves the stable item published until remote deletion and completion'
);

-- =====================================================================
-- Test 11 (inv8): a pre-deletion Unpublish failure clears the pending
-- action and preserves Published.
-- =====================================================================
-- Claim/fail until attempt reaches max_attempts (no remote mutation yet).
-- The slot-9 claim still holds a valid lease, so expire it first.
update public.knowledge_publication_jobs
set lease_expires_at = now() - interval '1 minute'
where id = :'claimed_unpub'::uuid;
select (public.claim_knowledge_publication_job('unpublish-worker', 90)).id as claimed_unpub \gset
select public.fail_knowledge_publication(
  :'claimed_unpub'::uuid, 'unpublish-worker',
  '{"code":"UNPUBLISH_PRE_DELETE_FAILED","message":"before deletion"}'
);
select (public.claim_knowledge_publication_job('unpublish-worker', 90)).id as claimed_unpub \gset
select public.fail_knowledge_publication(
  :'claimed_unpub'::uuid, 'unpublish-worker',
  '{"code":"UNPUBLISH_PRE_DELETE_FAILED","message":"before deletion"}'
);
select is(
  (select publication_action is null
     from public.knowledge_sources where id = :'b_source_id'::uuid)
  and (select active_revision_id = :'b_revision_id'::uuid
     from public.knowledge_sources where id = :'b_source_id'::uuid)
  and (select status = 'failed'
     from public.knowledge_publication_jobs where id = :'claimed_unpub'::uuid),
  true,
  'pre-deletion unpublish failure clears the pending action and preserves Published'
);

-- =====================================================================
-- Test 12 (inv9): after confirmed remote deletion, database finalization
-- retries instead of reporting a terminally failed Published item.
-- =====================================================================
select (public.request_knowledge_publication(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'b_source_id'::uuid, 'unpublish',
  '50000000-0000-4000-8000-000000000003'::uuid, repeat('e', 64)
)).job_id as unpub_job_id \gset
select (public.claim_knowledge_publication_job('unpublish-worker', 90)).id as claimed_unpub \gset
select public.mark_knowledge_publication_remote_started(:'claimed_unpub'::uuid, 'unpublish-worker');
update public.lightrag_document_mappings
set state = 'deleted', deleted_at = now(), updated_at = now()
where source_id = :'b_source_id'::uuid and state = 'serving';
select public.fail_knowledge_publication(
  :'claimed_unpub'::uuid, 'unpublish-worker',
  '{"code":"UNPUBLISH_DB_COMPLETE_FAILED","message":"completion failed after deletion"}'
);
select is(
  (select status = 'pending'
     from public.knowledge_publication_jobs where id = :'claimed_unpub'::uuid)
  and (select publication_action = 'unpublish'
     from public.knowledge_sources where id = :'b_source_id'::uuid)
  and (select active_revision_id = :'b_revision_id'::uuid
     from public.knowledge_sources where id = :'b_source_id'::uuid),
  true,
  'after confirmed remote deletion, finalization retries instead of failing a Published item'
);

-- =====================================================================
-- Test 13 (inv10 + inv11): Unpublish preserves the source, revision,
-- normalized artifact, isolated index metadata, and scrape provenance;
-- a later Publish recreates serving mappings from stored approved bytes.
-- =====================================================================
select (public.claim_knowledge_publication_job('unpublish-worker', 90)).id as claimed_unpub \gset
select public.complete_knowledge_unpublish(
  :'claimed_unpub'::uuid, 'unpublish-worker', '{}'::uuid[]
);
select
  (active_revision_id is null) as u_active_null,
  (indexed_revision_id = :'b_revision_id'::uuid) as u_indexed,
  (publication_action is null) as u_action
from public.knowledge_sources where id = :'b_source_id'::uuid \gset
select
  (exists (
    select 1 from public.knowledge_indexed_documents
    where source_id = :'b_source_id'::uuid and revision_id = :'b_revision_id'::uuid
      and artifact_bucket = 'knowledge-files'
  )) as u_doc
\gset

-- Republish B from its stored artifact.
select (public.request_knowledge_publication(
  :'member_a_id'::uuid, :'inst_a_id'::uuid, :'b_source_id'::uuid, 'publish',
  '50000000-0000-4000-8000-000000000004'::uuid, repeat('f', 64)
)).job_id as repub_job_id \gset
select (public.claim_knowledge_publication_job('publish-worker', 90)).id as claimed_repub \gset
insert into public.lightrag_document_mappings (
  institution_id, agent_id, source_id, revision_id, workspace_key,
  document_key, content_checksum, pipeline_hash, state
) values (
  :'inst_a_id'::uuid, :'agent_a_id'::uuid, :'b_source_id'::uuid, :'b_revision_id'::uuid,
  repeat('c1', 32), repeat('c2', 32), repeat('b', 64), repeat('c3', 32),
  'processed'
);
select id as recreated_mapping from public.lightrag_document_mappings
where source_id = :'b_source_id'::uuid and state = 'processed' limit 1 \gset
select public.complete_knowledge_publish(
  :'claimed_repub'::uuid, 'publish-worker', array[:'recreated_mapping'::uuid]
);
select
  (active_revision_id = indexed_revision_id) as r_active,
  (exists (
    select 1 from public.lightrag_document_mappings
    where source_id = :'b_source_id'::uuid and state = 'serving'
  )) as r_serving
from public.knowledge_sources where id = :'b_source_id'::uuid \gset

select is(
  (:'u_active_null')::boolean and (:'u_indexed')::boolean
  and (:'u_action')::boolean and (:'u_doc')::boolean
  and (:'r_active')::boolean and (:'r_serving')::boolean,
  true,
  'unpublish preserves metadata; later publish recreates serving mappings from stored bytes'
);

select * from finish();
rollback;
