begin;
select plan(124);

-- Columns added for immutable revision snapshots and latest-wins editing
select has_column('knowledge_sources', 'latest_revision_id');
select has_column('knowledge_sources', 'edit_version');
select has_column('knowledge_source_revisions', 'title_snapshot');
select has_column('knowledge_source_revisions', 'content_storage_bucket');
select has_column('knowledge_source_revisions', 'content_storage_path');
select has_column('knowledge_source_revisions', 'superseded_at');
select has_column('knowledge_jobs', 'superseded_at');
select has_column('knowledge_source_revisions', 'created_by');
select col_is_null('knowledge_jobs', 'revision_id');
select col_is_null('knowledge_parse_drafts', 'revision_id');

-- Defaults
select is(
  (select column_default from information_schema.columns
   where table_schema = 'public' and table_name = 'knowledge_sources' and column_name = 'edit_version'),
  '0',
  'edit_version defaults to 0'
);
select is(
  (select column_default from information_schema.columns
   where table_schema = 'public' and table_name = 'knowledge_source_revisions' and column_name = 'content_storage_bucket'),
  '''knowledge-files''::text',
  'content_storage_bucket defaults to knowledge-files'
);

-- Enum labels
select ok(
  'superseded' = any(enum_range(null::public.job_status)::text[]),
  'job_status superseded label exists'
);
select ok(
  'superseded' = any(enum_range(null::public.processing_status)::text[]),
  'processing_status superseded label exists'
);

-- Constraints
select is(
  (select count(*)::int from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public' and t.relname = 'knowledge_sources'
     and c.conname = 'knowledge_sources_edit_version_check'),
  1,
  'knowledge_sources_edit_version_check exists'
);
select is(
  (select count(*)::int from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public' and t.relname = 'knowledge_source_revisions'
     and c.conname = 'knowledge_revisions_title_snapshot_check'),
  1,
  'knowledge_revisions_title_snapshot_check exists'
);
select is(
  (select count(*)::int from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public' and t.relname = 'knowledge_source_revisions'
     and c.conname = 'knowledge_revisions_complete_payload_check'),
  1,
  'knowledge_revisions_complete_payload_check exists'
);
select is(
  (select count(*)::int from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public' and t.relname = 'knowledge_jobs'
     and c.conname = 'knowledge_jobs_operation_shape_check'),
  1,
  'knowledge_jobs_operation_shape_check exists'
);
select is(
  (select count(*)::int from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public' and t.relname = 'knowledge_jobs'
     and c.conname = 'knowledge_jobs_superseded_state_check'),
  1,
  'knowledge_jobs_superseded_state_check exists'
);
select is(
  (select count(*)::int from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
   where n.nspname = 'public' and t.relname = 'knowledge_source_revisions'
     and c.conname = 'knowledge_source_revisions_tenant_key' and c.contype = 'u'),
  1,
  'knowledge_source_revisions_tenant_key unique exists'
);

-- Indexes
select has_index('knowledge_sources', 'knowledge_sources_latest_revision_idx');
select has_index('knowledge_source_revisions', 'knowledge_revisions_incomplete_payload_idx');
select has_index('knowledge_source_revisions', 'knowledge_revisions_created_by_idx');
select has_index('knowledge_jobs', 'knowledge_jobs_claimable_idx');

-- Fixtures: two tenants, two sources in tenant A, one source in tenant B
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000001'::uuid, 'fixture-a@example.com'),
  ('00000000-0000-0000-0000-000000000002'::uuid, 'fixture-b@example.com');
insert into public.profiles (id, email) values
  ('00000000-0000-0000-0000-000000000001'::uuid, 'fixture-a@example.com'),
  ('00000000-0000-0000-0000-000000000002'::uuid, 'fixture-b@example.com')
  on conflict (id) do nothing;

insert into public.institutions (id, name, slug, created_by) values
  ('10000000-0000-0000-0000-000000000001'::uuid, 'Tenant A', 'tenant-a', '00000000-0000-0000-0000-000000000001'::uuid),
  ('10000000-0000-0000-0000-000000000002'::uuid, 'Tenant B', 'tenant-b', '00000000-0000-0000-0000-000000000002'::uuid);

insert into public.knowledge_sources (id, institution_id, kind, title, storage_path, created_by) values
  ('20000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-0000-0000-000000000001'::uuid, 'file', 'Source A One', 'a/one', '00000000-0000-0000-0000-000000000001'::uuid),
  ('20000000-0000-0000-0000-000000000002'::uuid, '10000000-0000-0000-0000-000000000001'::uuid, 'file', 'Source A Two', 'a/two', '00000000-0000-0000-0000-000000000001'::uuid),
  ('20000000-0000-0000-0000-000000000003'::uuid, '10000000-0000-0000-0000-000000000002'::uuid, 'file', 'Source B One', 'b/one', '00000000-0000-0000-0000-000000000002'::uuid);

insert into public.knowledge_source_revisions (id, institution_id, source_id, revision_number, status, content_checksum, title_snapshot, content_storage_bucket, content_storage_path) values
  ('30000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-0000-0000-000000000001'::uuid, '20000000-0000-0000-0000-000000000001'::uuid, 1, 'ready', repeat('a', 64), 'Source A One', 'knowledge-files', 'a-one/rev1/aaaa.md'),
  ('30000000-0000-0000-0000-000000000002'::uuid, '10000000-0000-0000-0000-000000000001'::uuid, '20000000-0000-0000-0000-000000000002'::uuid, 1, 'ready', repeat('b', 64), 'Source A Two', 'knowledge-files', 'a-two/rev1/bbbb.md'),
  ('30000000-0000-0000-0000-000000000003'::uuid, '10000000-0000-0000-0000-000000000002'::uuid, '20000000-0000-0000-0000-000000000003'::uuid, 1, 'ready', repeat('c', 64), 'Source B One', 'knowledge-files', 'b-one/rev1/cccc.md');

-- Neither pointer may cross source
select throws_ok(
  $$ update public.knowledge_sources
     set active_revision_id = '30000000-0000-0000-0000-000000000002'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and institution_id = '10000000-0000-0000-0000-000000000001'::uuid $$,
  '23503', null,
  'active pointer cannot cross source'
);
select throws_ok(
  $$ update public.knowledge_sources
     set latest_revision_id = '30000000-0000-0000-0000-000000000002'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and institution_id = '10000000-0000-0000-0000-000000000001'::uuid $$,
  '23503', null,
  'latest pointer cannot cross source'
);

-- Neither pointer may cross tenant
select throws_ok(
  $$ update public.knowledge_sources
     set active_revision_id = '30000000-0000-0000-0000-000000000003'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and institution_id = '10000000-0000-0000-0000-000000000001'::uuid $$,
  '23503', null,
  'active pointer cannot cross tenant'
);
select throws_ok(
  $$ update public.knowledge_sources
     set latest_revision_id = '30000000-0000-0000-0000-000000000003'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and institution_id = '10000000-0000-0000-0000-000000000001'::uuid $$,
  '23503', null,
  'latest pointer cannot cross tenant'
);

-- Optimistic save / latest-wins lifecycle fixtures: a second active admin for
-- tenant B, an outsider, an old latest-ready revision plus an eligible index
-- job, a serving mapping, and an active pointer.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000003'::uuid, 'fixture-outsider@example.com');
insert into public.profiles (id, email) values
  ('00000000-0000-0000-0000-000000000003'::uuid, 'fixture-outsider@example.com')
  on conflict (id) do nothing;

insert into public.institution_members (institution_id, user_id, role, status) values
  ('10000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000001'::uuid, 'institution_admin', 'active'),
  ('10000000-0000-0000-0000-000000000002'::uuid, '00000000-0000-0000-0000-000000000002'::uuid, 'institution_admin', 'active')
  on conflict (institution_id, user_id) do nothing;

insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000004'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000001'::uuid, 2, 'ready', repeat('d', 64),
  'Source A One v2', 'knowledge-files', 'a-one/rev2/dddd.md'
);

update public.knowledge_sources
set active_revision_id = '30000000-0000-0000-0000-000000000001'::uuid,
    latest_revision_id = '30000000-0000-0000-0000-000000000004'::uuid
where id = '20000000-0000-0000-0000-000000000001'::uuid
  and institution_id = '10000000-0000-0000-0000-000000000001'::uuid;

insert into public.knowledge_jobs (
  id, institution_id, source_id, revision_id, operation, status, progress, max_attempts
) values (
  '40000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000001'::uuid, '30000000-0000-0000-0000-000000000004'::uuid,
  'index_revision', 'pending', 0, 3
);

insert into public.lightrag_document_mappings (
  id, institution_id, agent_id, source_id, revision_id, workspace_key,
  document_key, content_checksum, pipeline_hash, state
) values (
  '50000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '00000000-0000-4000-8000-000000000001'::uuid, '20000000-0000-0000-0000-000000000001'::uuid,
  '30000000-0000-0000-0000-000000000001'::uuid,
  repeat('1', 64), repeat('2', 64), repeat('3', 64), repeat('4', 64), 'serving'
);

-- A non-administrator outsider is rejected and cannot advance the edit version
select throws_ok(
  $$ select * from public.save_knowledge_source_revision(
    '00000000-0000-0000-0000-000000000003'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    '20000000-0000-0000-0000-000000000001'::uuid,
    gen_random_uuid(),
    0,
    'Judul aman',
    'knowledge-files',
    'tenant/source/revisions/revision/checksum.md',
    repeat('a', 64)
  ) $$,
  '42501',
  'Actor is not an active institution administrator',
  'outsider cannot save a source revision'
);
select is(
  (select edit_version from public.knowledge_sources where id = '20000000-0000-0000-0000-000000000001'::uuid),
  0,
  'a rejected actor cannot advance edit_version'
);

-- Save as the valid admin
create temp table save_result as
select * from public.save_knowledge_source_revision(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000001'::uuid,
  '30000000-0000-0000-0000-00000000000a'::uuid,
  0,
  'Judul aman v3',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/revisions/30000000-0000-0000-0000-00000000000a/', repeat('a', 64), '.md'),
  repeat('a', 64)
);

select is(
  (select revision_number from save_result),
  3,
  'save assigns the old maximum revision number plus one'
);
select is(
  (select edit_version from save_result),
  1,
  'save returns edit_version one'
);
select is(
  (select latest_revision_id from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  '30000000-0000-0000-0000-00000000000a',
  'latest pointer moves to the new revision'
);
select is(
  (select active_revision_id from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  '30000000-0000-0000-0000-000000000001',
  'active pointer still points to the old revision'
);
select is(
  (select title from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  'Judul aman v3',
  'source title updates atomically with the save'
);
select is(
  (select status from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  'indexing',
  'source status becomes indexing'
);
select is(
  (select edit_version from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  1,
  'source edit_version advances to one'
);
select is(
  (select status from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-000000000004'::uuid),
  'superseded',
  'old latest-ready revision is superseded'
);
select ok(
  (select superseded_at is not null from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-000000000004'::uuid),
  'old latest-ready revision gets a superseded_at timestamp'
);
select is(
  (select status from public.knowledge_jobs
   where id = '40000000-0000-0000-0000-000000000001'::uuid),
  'superseded',
  'the old eligible index job is superseded'
);
select ok(
  (select superseded_at is not null and completed_at is not null
   from public.knowledge_jobs
   where id = '40000000-0000-0000-0000-000000000001'::uuid),
  'superseded index job gets supersession timestamps'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid
     and operation = 'index_revision'
     and status = 'pending'),
  1,
  'exactly one pending index job exists for the new revision'
);
select is(
  (select revision_id from public.knowledge_jobs where id = (select job_id from save_result)),
  '30000000-0000-0000-0000-00000000000a',
  'the pending index job targets the new revision'
);
select is(
  (select metadata->>'revision_id' from public.audit_events
   where action = 'knowledge.source.edit_started'
     and object_id = '20000000-0000-0000-0000-000000000001'::text),
  '30000000-0000-0000-0000-00000000000a',
  'edit_started audit metadata records the new revision id'
);
select is(
  (select metadata->>'revision_number' from public.audit_events
   where action = 'knowledge.source.edit_started'
     and object_id = '20000000-0000-0000-0000-000000000001'::text),
  '3',
  'edit_started audit metadata records the new revision number'
);
select is(
  (select metadata->>'content_checksum' from public.audit_events
   where action = 'knowledge.source.edit_started'
     and object_id = '20000000-0000-0000-0000-000000000001'::text),
  repeat('a', 64),
  'edit_started audit metadata carries the content checksum'
);
select ok(
  not exists (
    select 1 from public.audit_events
    where action = 'knowledge.source.edit_started'
      and (metadata ? 'markdown' or metadata ? 'contentStoragePath' or metadata ? 'storage_path')
  ),
  'edit_started audit metadata contains no Markdown or Storage path'
);
select is(
  (select metadata->>'revision_id' from public.audit_events
   where action = 'knowledge.source.edit_superseded'
     and object_id = '20000000-0000-0000-0000-000000000001'::text),
  '30000000-0000-0000-0000-000000000004',
  'edit_superseded audit metadata records the superseded revision id'
);
select is(
  (select metadata->>'job_id' from public.audit_events
   where action = 'knowledge.source.edit_superseded'
     and object_id = '20000000-0000-0000-0000-000000000001'::text),
  '40000000-0000-0000-0000-000000000001',
  'edit_superseded audit metadata records the superseded job id'
);
select is(
  (select state from public.lightrag_document_mappings
   where id = '50000000-0000-0000-0000-000000000001'::uuid),
  'serving',
  'serving mapping is untouched by the save'
);

-- A stale expected edit version is rejected without side effects
select throws_ok(
  $$ select * from public.save_knowledge_source_revision(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    '20000000-0000-0000-0000-000000000001'::uuid,
    gen_random_uuid(),
    0,
    'Judul aman v3',
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/revisions/', gen_random_uuid(), '/', repeat('a', 64), '.md'),
    repeat('a', 64)
  ) $$,
  '40001',
  'VERSION_CONFLICT:1',
  'stale expected edit version raises a machine-readable conflict'
);
select is(
  (select count(*)::int from public.knowledge_source_revisions
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid),
  3,
  'stale save creates no extra revision'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid),
  2,
  'stale save creates no extra job'
);

-- An identical replay still creates a distinct revision and job
create temp table replay_result as
select * from public.save_knowledge_source_revision(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000001'::uuid,
  '30000000-0000-0000-0000-00000000000b'::uuid,
  1,
  'Judul aman v3',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/revisions/30000000-0000-0000-0000-00000000000b/', repeat('a', 64), '.md'),
  repeat('a', 64)
);

select is(
  (select revision_number from replay_result),
  4,
  'identical replay assigns the next revision number'
);
select is(
  (select edit_version from replay_result),
  2,
  'identical replay advances edit_version to two'
);
select is(
  (select latest_revision_id from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  '30000000-0000-0000-0000-00000000000b',
  'latest pointer moves to the replayed revision'
);
select is(
  (select count(*)::int from public.knowledge_source_revisions
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid),
  4,
  'identical replay creates a distinct revision row'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid
     and operation = 'index_revision'
     and status = 'pending'),
  1,
  'identical replay leaves exactly one pending job'
);
select ok(
  (select job_id from replay_result) <> (select job_id from save_result),
  'identical replay creates a distinct job id'
);

-- Backfill fixtures: a legacy URL source in tenant B with one incomplete
-- revision (legacy raw checksum, null title/path) plus a complete revision 2.
insert into public.knowledge_sources (id, institution_id, kind, title, source_url, created_by) values
  ('20000000-0000-0000-0000-000000000004'::uuid, '10000000-0000-0000-0000-000000000002'::uuid, 'url', 'URL Legacy B', 'https://legacy-b.example.com/doc', '00000000-0000-0000-0000-000000000002'::uuid);

-- Two legacy incomplete revisions (raw checksum, null title/path).
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000005'::uuid, '10000000-0000-0000-0000-000000000002'::uuid,
  '20000000-0000-0000-0000-000000000004'::uuid, 1, 'ready', repeat('f', 64),
  null, null, null
), (
  '30000000-0000-0000-0000-000000000006'::uuid, '10000000-0000-0000-0000-000000000002'::uuid,
  '20000000-0000-0000-0000-000000000004'::uuid, 2, 'ready', repeat('a', 64),
  null, null, null
);

-- An incomplete URL remains with a null latest pointer before backfill.
select lives_ok(
  $$ select public.finalize_knowledge_snapshot_backfill(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid
  ) $$,
  'finalize runs before backfill'
);
select is(
  (select latest_revision_id from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000004'::uuid),
  null,
  'incomplete URL keeps a null latest pointer'
);
select is(
  (select edit_version from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000004'::uuid),
  0,
  'incomplete URL keeps edit_version zero'
);

-- The same payload fill is applied once, then an exact replay is a no-op.
select is(
  (select public.backfill_knowledge_revision_snapshot(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid,
    '30000000-0000-0000-0000-000000000005'::uuid,
    'URL B diisi',
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000004/revisions/30000000-0000-0000-0000-000000000005/', repeat('e', 64), '.md'),
    repeat('e', 64)
  )),
  true,
  'backfill fills a legacy-incomplete revision payload'
);
select is(
  (select title_snapshot from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-000000000005'::uuid),
  'URL B diisi',
  'backfill stores the title snapshot'
);
select is(
  (select content_checksum from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-000000000005'::uuid),
  repeat('e', 64),
  'backfill replaces the legacy raw checksum with the canonical markdown checksum'
);
select is(
  (select public.backfill_knowledge_revision_snapshot(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid,
    '30000000-0000-0000-0000-000000000005'::uuid,
    'URL B diisi',
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000004/revisions/30000000-0000-0000-0000-000000000005/', repeat('e', 64), '.md'),
    repeat('e', 64)
  )),
  false,
  'an exact backfill replay is a no-op'
);
select throws_ok(
  $$ select public.backfill_knowledge_revision_snapshot(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid,
    '30000000-0000-0000-0000-000000000005'::uuid,
    'URL B diisi',
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000004/revisions/30000000-0000-0000-0000-000000000005/', repeat('f', 64), '.md'),
    repeat('f', 64)
  ) $$,
  'P0001',
  'SNAPSHOT_CHECKSUM_CONFLICT',
  'a differing backfill payload raises a checksum conflict'
);
select is(
  (select revision_number from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-000000000005'::uuid),
  1,
  'backfill fill keeps the legacy revision number'
);

-- The second legacy revision is filled the same way.
select is(
  (select public.backfill_knowledge_revision_snapshot(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid,
    '30000000-0000-0000-0000-000000000006'::uuid,
    'URL B v2',
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000004/revisions/30000000-0000-0000-0000-000000000006/', repeat('a', 64), '.md'),
    repeat('a', 64)
  )),
  true,
  'backfill fills the second legacy-incomplete revision'
);

-- Finalization: the highest complete revision becomes latest, edit version
-- becomes at least one, and active pointers and jobs are untouched.
select lives_ok(
  $$ select public.finalize_knowledge_snapshot_backfill(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid
  ) $$,
  'backfill finalize runs for the filled source'
);
select is(
  (select latest_revision_id from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000004'::uuid),
  '30000000-0000-0000-0000-000000000006',
  'finalize assigns the highest complete revision as latest'
);
select ok(
  (select edit_version >= 1 from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000004'::uuid),
  'finalize sets edit_version to at least one'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where institution_id = '10000000-0000-0000-0000-000000000002'::uuid
     and source_id = '20000000-0000-0000-0000-000000000004'::uuid),
  0,
  'finalize creates no index jobs'
);
select is(
  (select active_revision_id from public.knowledge_sources
   where id = '20000000-0000-0000-0000-000000000001'::uuid),
  '30000000-0000-0000-0000-000000000001',
  'finalize never moves the active pointer of another source'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid
     and status in ('pending', 'processing')),
  1,
  'finalize never touches pending jobs of another source'
);

-- Backfill rejects a missing revision on a source that already has revisions.
select throws_ok(
  $$ select public.backfill_knowledge_revision_snapshot(
    '10000000-0000-0000-0000-000000000002'::uuid,
    '20000000-0000-0000-0000-000000000004'::uuid,
    gen_random_uuid(),
    'URL B diisi',
    'knowledge-files',
    'x/y.md',
    repeat('e', 64)
  ) $$,
  'P0001',
  'KNOWLEDGE_REVISION_NOT_FOUND',
  'backfill rejects a missing revision when the source already has revisions'
);

-- Snapshot-complete ingestion lifecycle ----------------------------------------

-- A file draft creates a source, draft, and parse job with a null revision
-- linkage and never inserts an incomplete Knowledge revision.
create temp table t_file_draft as
select * from public.create_knowledge_file_draft(
  '10000000-0000-0000-0000-000000000001'::uuid,
  null,
  '00000000-0000-0000-0000-000000000001'::uuid,
  'Draft baru',
  'text/markdown',
  15,
  repeat('a', 64),
  'tenant-a/file/original.md',
  'file'
);
select is(
  (select revision_id from t_file_draft),
  null,
  'file draft carries a null revision linkage'
);
select is(
  (select count(*)::int from public.knowledge_source_revisions
   where source_id = (select source_id from t_file_draft)),
  0,
  'file draft creates no Knowledge revision'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where draft_id = (select draft_id from t_file_draft)
     and operation = 'parse_document'
     and revision_id is null),
  1,
  'file draft queues one parse job with a null revision'
);

-- Approval transitions the draft to awaiting_review and freezes the immutable
-- snapshot as the first complete revision plus one index job.
select lives_ok(
  $$ select public.complete_knowledge_parse(
    (select job_id from t_file_draft),
    (select draft_id from t_file_draft),
    'parser-1', 'pipeline-1', 'tenant-a/file/drafts/parser.md', '',
    '{}'::jsonb, '{}'::jsonb, '[]'::jsonb
  ) $$,
  'complete_knowledge_parse transitions a file draft'
);
create temp table t_approval as
select * from public.approve_knowledge_parse_draft(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  (select source_id from t_file_draft),
  (select draft_id from t_file_draft),
  1,
  '30000000-0000-0000-0000-00000000000c'::uuid,
  'Judul disetujui',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/', (select source_id from t_file_draft), '/revisions/30000000-0000-0000-0000-00000000000c/', repeat('b', 64), '.md'),
  repeat('b', 64)
);
select is(
  (select edit_version from t_approval),
  1,
  'file approval advances the source edit_version to one'
);
select is(
  (select status from t_approval),
  'indexing',
  'file approval returns an indexing status'
);
select is(
  (select count(*)::int from public.knowledge_source_revisions r
   where r.id = '30000000-0000-0000-0000-00000000000c'::uuid
     and r.title_snapshot = 'Judul disetujui'
     and r.content_storage_bucket = 'knowledge-files'
     and r.content_storage_path is not null
     and r.content_checksum = repeat('b', 64)),
  1,
  'file approval creates a revision with all four payload fields'
);
create temp table t_approval_replay as
select * from public.approve_knowledge_parse_draft(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  (select source_id from t_file_draft),
  (select draft_id from t_file_draft),
  1,
  '30000000-0000-0000-0000-00000000000c'::uuid,
  'Judul disetujui',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/', (select source_id from t_file_draft), '/revisions/30000000-0000-0000-0000-00000000000c/', repeat('b', 64), '.md'),
  repeat('b', 64)
);
select is(
  (select job_id from t_approval_replay),
  (select job_id from t_approval),
  'duplicate approval returns the prior index job'
);

-- A pre-support draft carries a non-null revision linkage: approval fills the
-- existing incomplete revision instead of inserting a new one.
insert into public.knowledge_sources (id, institution_id, kind, title, storage_path, created_by) values
  ('20000000-0000-0000-0000-000000000007'::uuid, '10000000-0000-0000-0000-000000000001'::uuid, 'file', 'Pre-support file', 'tenant-a/presupport/original.md', '00000000-0000-0000-0000-000000000001'::uuid);
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000011'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, 1, 'pending', repeat('e', 64),
  null, null, null
);
insert into public.knowledge_parse_drafts (
  id, institution_id, source_id, revision_id, version, review_status, original_checksum
) values (
  '60000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, '30000000-0000-0000-0000-000000000011'::uuid,
  1, 'awaiting_review', repeat('d', 64)
);
create temp table t_presupport_approval as
select * from public.approve_knowledge_parse_draft(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid,
  '60000000-0000-0000-0000-000000000001'::uuid,
  1,
  '30000000-0000-0000-0000-000000000011'::uuid,
  'Pre-support disetujui',
  'knowledge-files',
  '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/revisions/30000000-0000-0000-0000-000000000011/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.md',
  repeat('e', 64)
);
select is(
  (select count(*)::int from public.knowledge_source_revisions r
   where r.id = '30000000-0000-0000-0000-000000000011'::uuid
     and r.title_snapshot = 'Pre-support disetujui'
     and r.content_storage_bucket = 'knowledge-files'
     and r.content_storage_path = '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/revisions/30000000-0000-0000-0000-000000000011/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.md'
     and r.content_checksum = repeat('e', 64)
     and r.status = 'indexing'),
  1,
  'approval fills a pre-support incomplete revision with the snapshot payload'
);
select is(
  (select edit_version from t_presupport_approval),
  1,
  'pre-support approval advances the source edit_version to one'
);
select is(
  (select count(*)::int from public.knowledge_parse_drafts
   where id = '60000000-0000-0000-0000-000000000001'::uuid
     and review_status = 'approved'
     and revision_id = '30000000-0000-0000-0000-000000000011'::uuid
     and final_markdown_path = '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/revisions/30000000-0000-0000-0000-000000000011/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.md'
     and final_markdown_checksum = repeat('e', 64)),
  1,
  'pre-support approval freezes the draft edited and final paths to the snapshot'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where draft_id = '60000000-0000-0000-0000-000000000001'::uuid
     and operation = 'index_revision'
     and revision_id = '30000000-0000-0000-0000-000000000011'::uuid),
  1,
  'pre-support approval queues exactly one index job'
);
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000013'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, 2, 'pending', repeat('f', 64),
  null, null, null
);
insert into public.knowledge_parse_drafts (
  id, institution_id, source_id, revision_id, version, review_status, original_checksum
) values (
  '60000000-0000-0000-0000-000000000002'::uuid, '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, '30000000-0000-0000-0000-000000000013'::uuid,
  1, 'awaiting_review', repeat('d', 64)
);
select throws_ok(
  $$ select * from public.approve_knowledge_parse_draft(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    '20000000-0000-0000-0000-000000000007'::uuid,
    '60000000-0000-0000-0000-000000000002'::uuid,
    1,
    '30000000-0000-0000-0000-000000000012'::uuid,
    'Pre-support disetujui',
    'knowledge-files',
    '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/revisions/30000000-0000-0000-0000-000000000012/ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff.md',
    repeat('f', 64)
  ) $$,
  'REVISION_ID_CONFLICT',
  'pre-support approval rejects a revision id that does not match the draft linkage'
);
select is(
  (select count(*)::int from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-000000000012'::uuid),
  0,
  'pre-support approval conflict creates no revision'
);

-- Text ingestion inserts a complete snapshot revision with edit_version one.
create temp table t_text_source as
select * from public.create_knowledge_text_source_with_snapshot(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-00000000000e'::uuid,
  '30000000-0000-0000-0000-00000000000e'::uuid,
  'Sumber teks',
  'Konten teks',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-00000000000e/revisions/30000000-0000-0000-0000-00000000000e/', repeat('c', 64), '.md'),
  repeat('c', 64)
);
select is(
  (select count(*)::int from public.knowledge_source_revisions r
   where r.id = '30000000-0000-0000-0000-00000000000e'::uuid
     and r.title_snapshot = 'Sumber teks'
     and r.content_storage_bucket = 'knowledge-files'
     and r.content_storage_path is not null
     and r.content_checksum = repeat('c', 64)),
  1,
  'text ingestion creates a revision with all four payload fields'
);
select is(
  (select edit_version from public.knowledge_sources
   where id = '20000000-0000-0000-0000-00000000000e'::uuid),
  1,
  'text ingestion sets the source edit_version to one'
);

-- URL ingestion inserts a complete snapshot revision with edit_version one.
create temp table t_url_source as
select * from public.create_knowledge_url_source_with_snapshot(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  '20000000-0000-0000-0000-00000000000f'::uuid,
  '30000000-0000-0000-0000-00000000000f'::uuid,
  'Berita URL',
  'https://example.go.id/doc',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-00000000000f/revisions/30000000-0000-0000-0000-00000000000f/', repeat('d', 64), '.md'),
  repeat('d', 64)
);
select is(
  (select count(*)::int from public.knowledge_source_revisions r
   where r.id = '30000000-0000-0000-0000-00000000000f'::uuid
     and r.title_snapshot = 'Berita URL'
     and r.content_storage_bucket = 'knowledge-files'
     and r.content_storage_path is not null
     and r.content_checksum = repeat('d', 64)),
  1,
  'URL ingestion creates a revision with all four payload fields'
);
select is(
  (select edit_version from public.knowledge_sources
   where id = '20000000-0000-0000-0000-00000000000f'::uuid),
  1,
  'URL ingestion sets the source edit_version to one'
);

-- Web promotion prepares a complete revision and leases one index job.
create temp table t_web_config as
select public.create_web_scrape_config(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  jsonb_build_object(
    'name', 'Konfigurasi web',
    'targetAgentId', '00000000-0000-4000-8000-000000000001',
    'operation', 'scrape',
    'seedUrls', jsonb_build_array('https://web.example.go.id/doc'),
    'allowedDomains', jsonb_build_array('web.example.go.id'),
    'includePaths', jsonb_build_array(),
    'excludePaths', jsonb_build_array(),
    'maxDocumentBytes', 20971520,
    'assetTypes', jsonb_build_array(),
    'noiseSelectors', jsonb_build_array(),
    'candidateRetentionDays', 30,
    'timezone', 'Asia/Jakarta',
    'authenticationMode', 'public'
  )
) as config_id;
select lives_ok(
  $$ select public.enqueue_web_scrape_run(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    (select config_id from t_web_config),
    'manual',
    null,
    null
  ) $$,
  'web config and run are created for promotion'
);
insert into public.web_scrape_items (institution_id, config_id, canonical_url)
values (
  '10000000-0000-0000-0000-000000000001'::uuid,
  (select config_id from t_web_config),
  'https://web.example.go.id/doc'
);
insert into public.web_scrape_item_revisions (
  institution_id, item_id, run_id, canonical_url, final_url, media_type, byte_size,
  raw_checksum, normalized_checksum, original_storage_key, normalized_storage_key,
  candidate_workspace_key, candidate_document_key, state
) values (
  '10000000-0000-0000-0000-000000000001'::uuid,
  (select id from public.web_scrape_items where canonical_url = 'https://web.example.go.id/doc'),
  (select id from public.web_scrape_runs where config_id = (select config_id from t_web_config) order by created_at desc limit 1),
  'https://web.example.go.id/doc', 'https://web.example.go.id/doc',
  'text/markdown', 13, repeat('a', 64), repeat('b', 64), 'orig/key', 'norm/key',
  repeat('c', 64), repeat('d', 64), 'ready_for_review'
);
select lives_ok(
  $$ select public.find_or_create_web_scrape_source(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    (select id from public.web_scrape_item_revisions
     where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
       and state = 'ready_for_review')
  ) $$,
  'find_or_create_web_scrape_source resolves the web source'
);
create temp table t_web_source as
select public.find_or_create_web_scrape_source(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  (select id from public.web_scrape_item_revisions
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and state = 'ready_for_review')
) as source_id;
create temp table t_web_promotion as
select * from public.prepare_web_scrape_promotion(
  '00000000-0000-0000-0000-000000000001'::uuid,
  '10000000-0000-0000-0000-000000000001'::uuid,
  (select id from public.web_scrape_item_revisions
   where institution_id = '10000000-0000-0000-0000-000000000001'::uuid
     and state = 'ready_for_review'),
  'pg-tap-worker',
  '30000000-0000-0000-0000-000000000010'::uuid,
  'Berita web',
  'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/', (select source_id from t_web_source), '/revisions/30000000-0000-0000-0000-000000000010/', repeat('e', 64), '.md'),
  repeat('e', 64),
  90
);
select is(
  (select count(*)::int from public.knowledge_source_revisions r
   where r.id = '30000000-0000-0000-0000-000000000010'::uuid
     and r.title_snapshot = 'Berita web'
     and r.content_storage_bucket = 'knowledge-files'
     and r.content_storage_path is not null
     and r.content_checksum = repeat('e', 64)),
  1,
  'web promotion creates a revision with all four payload fields'
);
select is(
  (select status from public.knowledge_jobs where id = (select job_id from t_web_promotion)),
  'processing',
  'web promotion leases an index job'
);

-- A cross-tenant bucket/path is rejected before any source or revision is made.
select throws_ok(
  $$ select * from public.create_knowledge_text_source_with_snapshot(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    gen_random_uuid(),
    gen_random_uuid(),
    'Judul aman',
    'Teks',
    'knowledge-files',
    '99999999-9999-4999-8999-999999999999/source/revisions/rev/cccc.md',
    repeat('c', 64)
  ) $$,
  '22023',
  'Invalid complete revision payload',
  'a cross-tenant snapshot path is rejected'
);

-- Only parse jobs carry a null revision; every index job references one.
select ok(
  exists (
    select 1 from public.knowledge_jobs
    where operation = 'parse_document' and revision_id is null
  ),
  'only parse jobs carry a null revision'
);
select ok(
  not exists (
    select 1 from public.knowledge_jobs
    where operation = 'index_revision' and revision_id is null
  ),
  'every index job references a revision'
);

-- Old incomplete entry points are unavailable to browser roles; a regular
-- member cannot invoke ingestion; new functions are service-role only.
select is(
  has_function_privilege('anon', 'public.approve_knowledge_draft(uuid, uuid, uuid, integer, text)', 'EXECUTE'),
  false,
  'old approve_knowledge_draft is unavailable to anon'
);
select is(
  to_regprocedure('public.retry_knowledge_index(uuid, uuid)'),
  null,
  'old retry_knowledge_index is dropped after enforcement'
);
select is(
  has_function_privilege('authenticated', 'public.save_knowledge_draft(uuid, uuid, text, integer)', 'EXECUTE'),
  false,
  'save_knowledge_draft is service-role only'
);
select is(
  has_function_privilege('authenticated', 'public.reparse_knowledge_source(uuid, uuid, text)', 'EXECUTE'),
  false,
  'reparse_knowledge_source is service-role only'
);
select is(
  has_function_privilege('authenticated', 'public.create_knowledge_text_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot invoke text ingestion'
);
select is(
  has_function_privilege('authenticated', 'public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot approve a file draft'
);
select is(
  has_function_privilege('authenticated', 'public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, uuid, text, text, text, text, integer)', 'EXECUTE'),
  false,
  'a regular member cannot promote a web candidate'
);

-- An already-backfilled incomplete URL row stays readable at the database level.
insert into public.knowledge_source_revisions (
  id, institution_id, source_id, revision_number, status, content_checksum
) values (
  '30000000-0000-0000-0000-00000000000d'::uuid,
  '10000000-0000-0000-0000-000000000002'::uuid,
  '20000000-0000-0000-0000-000000000004'::uuid,
  3, 'ready', repeat('d', 64)
);
select is(
  (select count(*)::int from public.knowledge_source_revisions
   where id = '30000000-0000-0000-0000-00000000000d'::uuid
     and title_snapshot is null
     and content_storage_path is null
     and content_checksum = repeat('d', 64)),
  1,
  'an already-backfilled incomplete URL row remains readable at the database level'
);

-- Final enforcement: the four legacy snapshot-ingestion functions are dropped
-- after the observation window, and every remaining write path stays
-- complete-payload only through the table check constraint.

-- Legacy function absence after reset (final enforcement migration applied).
select is(
  to_regprocedure('public.reindex_knowledge_source(uuid, uuid, uuid)'),
  null,
  'reindex_knowledge_source is dropped'
);
select is(
  to_regprocedure('public.create_knowledge_revision(uuid, uuid, uuid)'),
  null,
  'create_knowledge_revision is dropped'
);
select is(
  to_regprocedure('public.retry_knowledge_source(uuid, uuid, uuid)'),
  null,
  'retry_knowledge_source is dropped'
);
select is(
  to_regprocedure('public.retry_knowledge_index(uuid, uuid)'),
  null,
  'retry_knowledge_index is dropped'
);
select is(
  (select count(*)::int from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('reindex_knowledge_source', 'create_knowledge_revision', 'retry_knowledge_source', 'retry_knowledge_index')),
  0,
  'no residual overloads of the four legacy functions remain'
);

-- Remaining creation/approval/promotion functions are service-role only.
select is(
  has_function_privilege('service_role', 'public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text)', 'EXECUTE'),
  true,
  'approve_knowledge_parse_draft is service-role executable'
);
select is(
  has_function_privilege('service_role', 'public.create_knowledge_text_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  true,
  'create_knowledge_text_source_with_snapshot is service-role executable'
);
select is(
  has_function_privilege('service_role', 'public.create_knowledge_url_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  true,
  'create_knowledge_url_source_with_snapshot is service-role executable'
);
select is(
  has_function_privilege('authenticated', 'public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot approve a file draft after enforcement'
);
select is(
  has_function_privilege('authenticated', 'public.create_knowledge_url_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot ingest a URL after enforcement'
);
select is(
  has_function_privilege('authenticated', 'public.find_or_create_web_scrape_source(uuid, uuid, uuid)', 'EXECUTE'),
  false,
  'a regular member cannot resolve a web source after enforcement'
);

-- Nullable snapshot columns are preserved (no column drops in the enforcement).
select is(
  (select count(*)::int from information_schema.columns
   where table_schema = 'public' and table_name = 'knowledge_source_revisions'
     and column_name in ('title_snapshot', 'content_storage_bucket', 'content_storage_path', 'content_checksum')
     and is_nullable = 'YES'),
  4,
  'all four snapshot payload columns remain nullable'
);

-- Historical content_unavailable rows stay writable: a null-title, null-path
-- row is permitted by the complete-payload check.
select lives_ok(
  $$ insert into public.knowledge_source_revisions (
       id, institution_id, source_id, revision_number, status, content_checksum
     ) values (
       '30000000-0000-0000-0000-000000000015'::uuid,
       '10000000-0000-0000-0000-000000000002'::uuid,
       '20000000-0000-0000-0000-000000000004'::uuid,
       4, 'ready', repeat('a', 64)
     ) $$,
  'a content_unavailable revision (null title/path) remains insertable'
);

-- Every remaining creation/approval/promotion function still rejects
-- incomplete payloads (through payload validation and the table constraint).
select throws_ok(
  $$ select * from public.approve_knowledge_parse_draft(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    '20000000-0000-0000-0000-000000000007'::uuid,
    '60000000-0000-0000-0000-000000000002'::uuid,
    1,
    '30000000-0000-0000-0000-000000000013'::uuid,
    null,
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/revisions/30000000-0000-0000-0000-000000000013/', repeat('f', 64), '.md'),
    repeat('f', 64)
  ) $$,
  '23514', null,
  'approve_knowledge_parse_draft rejects a null title snapshot via the payload check'
);
select throws_ok(
  $$ select * from public.create_knowledge_text_source_with_snapshot(
    '00000000-0000-0000-0000-000000000001'::uuid,
    '10000000-0000-0000-0000-000000000001'::uuid,
    '20000000-0000-0000-0000-000000000099'::uuid,
    '30000000-0000-0000-0000-000000000099'::uuid,
    'Judul aman',
    null,
    'knowledge-files',
    concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000099/revisions/30000000-0000-0000-0000-000000000099/', repeat('c', 64), '.md'),
    repeat('c', 64)
  ) $$,
  'P0001', null,
  'create_knowledge_text_source_with_snapshot rejects null content'
);

select * from finish();
rollback;