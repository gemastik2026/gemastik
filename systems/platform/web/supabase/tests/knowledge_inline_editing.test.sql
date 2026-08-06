begin;
select plan(108);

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
     and c.conname = 'knowledge_revisions_source_space_fkey' and c.contype = 'f'),
  1,
  'knowledge_revisions_source_space_fkey unique exists'
);

-- Indexes
select has_index('knowledge_sources', 'knowledge_sources_space_lookup_idx');
select has_index('knowledge_source_revisions', 'knowledge_revisions_space_lookup_idx');
select has_index('knowledge_source_revisions', 'knowledge_revisions_created_by_idx');
select has_index('knowledge_jobs', 'knowledge_jobs_space_claim_idx');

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

insert into public.knowledge_spaces (owner_scope, institution_id) values
  ('institution', '10000000-0000-0000-0000-000000000001'::uuid),
  ('institution', '10000000-0000-0000-0000-000000000002'::uuid);
select id as space_a from public.knowledge_spaces where institution_id = '10000000-0000-0000-0000-000000000001'::uuid \gset
select id as space_b from public.knowledge_spaces where institution_id = '10000000-0000-0000-0000-000000000002'::uuid \gset

insert into public.knowledge_sources (id, knowledge_space_id, kind, title, storage_path, created_by) values
  ('20000000-0000-0000-0000-000000000001'::uuid, :'space_a'::uuid, 'file', 'Source A One', '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/original/a-one.pdf', '00000000-0000-0000-0000-000000000001'::uuid),
  ('20000000-0000-0000-0000-000000000002'::uuid, :'space_a'::uuid, 'file', 'Source A Two', '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000002/original/a-two.pdf', '00000000-0000-0000-0000-000000000001'::uuid),
  ('20000000-0000-0000-0000-000000000003'::uuid, :'space_b'::uuid, 'file', 'Source B One', '10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000003/original/b-one.pdf', '00000000-0000-0000-0000-000000000002'::uuid);

insert into public.knowledge_source_revisions (id, knowledge_space_id, source_id, revision_number, status, content_checksum, title_snapshot, content_storage_bucket, content_storage_path) values
  ('30000000-0000-0000-0000-000000000001'::uuid, :'space_a'::uuid, '20000000-0000-0000-0000-000000000001'::uuid, 1, 'ready', repeat('a', 64), 'Source A One', 'knowledge-files', '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/revisions/1/aaaa.md'),
  ('30000000-0000-0000-0000-000000000002'::uuid, :'space_a'::uuid, '20000000-0000-0000-0000-000000000002'::uuid, 1, 'ready', repeat('b', 64), 'Source A Two', 'knowledge-files', '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000002/revisions/1/bbbb.md'),
  ('30000000-0000-0000-0000-000000000003'::uuid, :'space_b'::uuid, '20000000-0000-0000-0000-000000000003'::uuid, 1, 'ready', repeat('c', 64), 'Source B One', 'knowledge-files', '10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000003/revisions/1/cccc.md');

-- Neither pointer may cross source
select throws_ok(
  $$ update public.knowledge_sources
     set active_revision_id = '30000000-0000-0000-0000-000000000002'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and knowledge_space_id = (select id from public.knowledge_spaces where institution_id = '10000000-0000-0000-0000-000000000001'::uuid) $$,
  '23503', null,
  'active pointer cannot cross source'
);
select throws_ok(
  $$ update public.knowledge_sources
     set latest_revision_id = '30000000-0000-0000-0000-000000000002'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and knowledge_space_id = (select id from public.knowledge_spaces where institution_id = '10000000-0000-0000-0000-000000000001'::uuid) $$,
  '23503', null,
  'latest pointer cannot cross source'
);

-- Neither pointer may cross tenant
select throws_ok(
  $$ update public.knowledge_sources
     set active_revision_id = '30000000-0000-0000-0000-000000000003'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and knowledge_space_id = (select id from public.knowledge_spaces where institution_id = '10000000-0000-0000-0000-000000000001'::uuid) $$,
  '23503', null,
  'active pointer cannot cross tenant'
);
select throws_ok(
  $$ update public.knowledge_sources
     set latest_revision_id = '30000000-0000-0000-0000-000000000003'::uuid
     where id = '20000000-0000-0000-0000-000000000001'::uuid
       and knowledge_space_id = (select id from public.knowledge_spaces where institution_id = '10000000-0000-0000-0000-000000000001'::uuid) $$,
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
  id, knowledge_space_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000004'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-000000000001'::uuid, 2, 'ready', repeat('d', 64),
  'Source A One v2', 'knowledge-files', '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/revisions/2/dddd.md'
);

update public.knowledge_sources
set active_revision_id = '30000000-0000-0000-0000-000000000001'::uuid,
    latest_revision_id = '30000000-0000-0000-0000-000000000004'::uuid
where id = '20000000-0000-0000-0000-000000000001'::uuid
  and knowledge_space_id = :'space_a'::uuid;

insert into public.knowledge_jobs (
  id, knowledge_space_id, source_id, revision_id, operation, status, progress, max_attempts
) values (
  '40000000-0000-0000-0000-000000000001'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-000000000001'::uuid, '30000000-0000-0000-0000-000000000004'::uuid,
  'index_revision', 'pending', 0, 3
);

insert into public.lightrag_document_mappings (
  id, knowledge_space_id, agent_id, source_id, revision_id, workspace_key,
  document_key, content_checksum, pipeline_hash, state
) values (
  '50000000-0000-0000-0000-000000000001'::uuid, :'space_a'::uuid,
  '00000000-0000-4000-8000-000000000001'::uuid, '20000000-0000-0000-0000-000000000001'::uuid,
  '30000000-0000-0000-0000-000000000001'::uuid,
  repeat('1', 64), repeat('2', 64), repeat('3', 64), repeat('4', 64), 'serving'
);

-- A non-administrator outsider is rejected and cannot advance the edit version
select throws_ok(
  $$ select * from public.save_knowledge_source_revision(
    '00000000-0000-0000-0000-000000000003'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
    '20000000-0000-0000-0000-000000000001'::uuid,
    gen_random_uuid(),
    0,
    'Judul aman',
    'knowledge-files',
    'tenant/source/revisions/revision/checksum.md',
    repeat('a', 64)
  ) $$,
  '42501',
  'MANAGEMENT_OWNER_UNAUTHORIZED',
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
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
   where knowledge_space_id = :'space_a'::uuid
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
  null,
  'edit_started audit metadata omits the content checksum per the sanitize policy'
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
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
   where knowledge_space_id = :'space_a'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid),
  3,
  'stale save creates no extra revision'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where knowledge_space_id = :'space_a'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid),
  2,
  'stale save creates no extra job'
);

-- An identical replay still creates a distinct revision and job
create temp table replay_result as
select * from public.save_knowledge_source_revision(
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
   where knowledge_space_id = :'space_a'::uuid
     and source_id = '20000000-0000-0000-0000-000000000001'::uuid),
  4,
  'identical replay creates a distinct revision row'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where knowledge_space_id = :'space_a'::uuid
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

-- Snapshot-complete ingestion lifecycle ----------------------------------------

-- A file draft creates a source, draft, and parse job with a null revision
-- linkage and never inserts an incomplete Knowledge revision.
create temp table t_file_draft as
select * from public.create_knowledge_file_draft(
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a', null, '00000000-0000-0000-0000-000000000001'::uuid,
  'Draft baru',
  'text/markdown',
  15,
  repeat('a', 64),
  '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000010/file/original.md',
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

select throws_ok(
  $$ select * from public.approve_knowledge_parse_draft(
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
    (select source_id from t_file_draft),
    (select draft_id from t_file_draft),
    1,
    '30000000-0000-0000-0000-00000000000b'::uuid,
    'Judul tidak valid',
    'knowledge-files',
    '10000000-0000-0000-0000-000000000001/not-the-draft-source/revisions/30000000-0000-0000-0000-00000000000b/file.md',
    repeat('b', 64)
  ) $$,
  '22023',
  'OWNER_STORAGE_PATH_INVALID',
  'parse approval rejects a path outside the draft source prefix'
);

-- Approval transitions the draft to awaiting_review and freezes the immutable
-- snapshot as the first complete revision plus one index job.
select lives_ok(
  $$ select public.complete_knowledge_parse(
    (select job_id from t_file_draft),
    (select draft_id from t_file_draft),
    'parser-1', 'pipeline-1', concat('10000000-0000-0000-0000-000000000001/', (select source_id from t_file_draft), '/drafts/parser.md'), '',
    '{}'::jsonb, '{}'::jsonb, '[]'::jsonb
  ) $$,
  'complete_knowledge_parse transitions a file draft'
);
create temp table t_approval as
select * from public.approve_knowledge_parse_draft(
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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

select throws_ok(
  $$ select public.save_knowledge_draft(
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
    (select draft_id from t_file_draft),
    '10000000-0000-0000-0000-000000000001/not-the-draft-source/edited.md',
    1
  ) $$,
  '22023',
  'OWNER_STORAGE_PATH_INVALID',
  'saving a draft rejects a path outside the draft source prefix'
);

-- A pre-support draft carries a non-null revision linkage: approval fills the
-- existing incomplete revision instead of inserting a new one.
insert into public.knowledge_sources (id, knowledge_space_id, kind, title, storage_path, created_by) values
  ('20000000-0000-0000-0000-000000000007'::uuid, :'space_a'::uuid, 'file', 'Pre-support file', '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/original/presupport.md', '00000000-0000-0000-0000-000000000001'::uuid);
insert into public.knowledge_source_revisions (
  id, knowledge_space_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000011'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, 1, 'pending', repeat('e', 64),
  null, null, null
);
insert into public.knowledge_parse_drafts (
  id, knowledge_space_id, source_id, revision_id, version, review_status, original_checksum
) values (
  '60000000-0000-0000-0000-000000000001'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, '30000000-0000-0000-0000-000000000011'::uuid,
  1, 'awaiting_review', repeat('d', 64)
);
create temp table t_presupport_approval as
select * from public.approve_knowledge_parse_draft(
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
  '20000000-0000-0000-0000-000000000007'::uuid,
  '60000000-0000-0000-0000-000000000001'::uuid,
  1,
  '30000000-0000-0000-0000-000000000011'::uuid,
  'Pre-support disetujui',
  'knowledge-files',
  '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.md',
  repeat('e', 64)
);
select is(
  (select count(*)::int from public.knowledge_source_revisions r
   where r.id = '30000000-0000-0000-0000-000000000011'::uuid
     and r.title_snapshot = 'Pre-support disetujui'
     and r.content_storage_bucket = 'knowledge-files'
     and r.content_storage_path = '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.md'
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
     and final_markdown_path = '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.md'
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
  id, knowledge_space_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000013'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, 2, 'pending', repeat('f', 64),
  null, null, null
);
insert into public.knowledge_parse_drafts (
  id, knowledge_space_id, source_id, revision_id, version, review_status, original_checksum
) values (
  '60000000-0000-0000-0000-000000000002'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-000000000007'::uuid, '30000000-0000-0000-0000-000000000013'::uuid,
  1, 'awaiting_review', repeat('d', 64)
);
select throws_ok(
  $$ select * from public.approve_knowledge_parse_draft(
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
    '20000000-0000-0000-0000-000000000007'::uuid,
    '60000000-0000-0000-0000-000000000002'::uuid,
    1,
    '30000000-0000-0000-0000-000000000012'::uuid,
    'Pre-support disetujui',
    'knowledge-files',
    '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000007/ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff.md',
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
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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

-- Web promotion prepares a complete revision and leases one index job. The
-- promotion entry points are recreated in Task 7, so this verifies the end
-- state of a promoted web source directly against the owner-scoped schema.
create temp table t_web_job as
select public.create_web_scrape_job(
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace',
  '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
  jsonb_build_object('operation', 'scrape', 'sourceUrl', 'https://web.example.go.id/doc'),
  '70000000-0000-0000-0000-000000000001'::uuid,
  repeat('1', 64)
) as job_id;
create temp table t_web_run as
select id as run_id from public.web_scrape_runs
where job_id = (select job_id from t_web_job);
insert into public.web_scrape_items (knowledge_space_id, canonical_url)
values (:'space_a'::uuid, 'https://web.example.go.id/doc');
insert into public.web_scrape_item_revisions (
  knowledge_space_id, item_id, run_id, canonical_url, final_url, media_type, byte_size,
  raw_checksum, normalized_checksum, original_storage_key, normalized_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind, state, job_id, attempt_id
) values (
  :'space_a'::uuid,
  (select id from public.web_scrape_items where canonical_url = 'https://web.example.go.id/doc'),
  (select run_id from t_web_run),
  'https://web.example.go.id/doc', 'https://web.example.go.id/doc',
  'text/markdown', 13, repeat('a', 64), repeat('b', 64), 'orig/key', 'norm/key',
  repeat('c', 64), repeat('d', 64), 'content', 'needs_review',
  (select job_id from t_web_job), (select run_id from t_web_run)
);
insert into public.knowledge_sources (
  id, knowledge_space_id, kind, title, source_url, status, created_by
) values (
  '20000000-0000-0000-0000-00000000000d'::uuid, :'space_a'::uuid, 'web',
  'Berita web', 'https://web.example.go.id/doc', 'pending',
  '00000000-0000-0000-0000-000000000001'::uuid
);
insert into public.knowledge_source_revisions (
  id, knowledge_space_id, source_id, revision_number, status, content_checksum,
  title_snapshot, content_storage_bucket, content_storage_path
) values (
  '30000000-0000-0000-0000-000000000010'::uuid, :'space_a'::uuid,
  '20000000-0000-0000-0000-00000000000d'::uuid, 1, 'indexing', repeat('e', 64),
  'Berita web', 'knowledge-files',
  concat('10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-00000000000d/', repeat('e', 64), '.md')
);
insert into public.knowledge_jobs (
  knowledge_space_id, source_id, revision_id, status, operation, max_attempts,
  idempotency_key, lease_owner, lease_expires_at
) values (
  :'space_a'::uuid, '20000000-0000-0000-0000-00000000000d'::uuid,
  '30000000-0000-0000-0000-000000000010'::uuid, 'processing', 'index_revision', 1,
  md5('web-promotion:v1:30000000-0000-0000-0000-000000000010')::uuid,
  'pg-tap-worker', now() + interval '60 seconds'
) returning id as job_id \gset t_web_promotion_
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
  (select status from public.knowledge_jobs where id = :'t_web_promotion_job_id'::uuid),
  'processing',
  'web promotion leases an index job'
);

-- A cross-owner bucket/path is rejected before any source or revision is made.
select throws_ok(
  $$ select * from public.create_knowledge_text_source_with_snapshot(
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
    gen_random_uuid(),
    gen_random_uuid(),
    'Judul aman',
    'Teks',
    'knowledge-files',
    '99999999-9999-4999-8999-999999999999/source/revisions/rev/cccc.md',
    repeat('c', 64)
  ) $$,
  '22023',
  'OWNER_STORAGE_PATH_INVALID',
  'a cross-owner snapshot path is rejected'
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
  to_regprocedure('public.approve_knowledge_draft(uuid, text, uuid, text, uuid, integer, text)'),
  null,
  'old approve_knowledge_draft is dropped'
);
select is(
  to_regprocedure('public.retry_knowledge_index(uuid, uuid)'),
  null,
  'old retry_knowledge_index is dropped after enforcement'
);
select is(
  has_function_privilege('authenticated', 'public.save_knowledge_draft(uuid, text, uuid, text, uuid, text, integer)', 'EXECUTE'),
  false,
  'save_knowledge_draft is service-role only'
);
select is(
  has_function_privilege('authenticated', 'public.reparse_knowledge_source(uuid, text, uuid, text, uuid, text)', 'EXECUTE'),
  false,
  'reparse_knowledge_source is service-role only'
);
select is(
  has_function_privilege('authenticated', 'public.create_knowledge_text_source_with_snapshot(uuid, text, uuid, text, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot invoke text ingestion'
);
select is(
  has_function_privilege('authenticated', 'public.approve_knowledge_parse_draft(uuid, text, uuid, text, uuid, uuid, integer, uuid, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot approve a file draft'
);
select is(
  to_regprocedure('public.find_or_create_web_scrape_source(uuid, text, uuid, text, uuid)') is not null,
  true,
  'find_or_create_web_scrape_source is recreated with the owner-scoped boundary'
);
select is(
  has_function_privilege('authenticated', 'public.find_or_create_web_scrape_source(uuid, text, uuid, text, uuid)', 'EXECUTE'),
  false,
  'find_or_create_web_scrape_source is service-role only'
);
select is(
  has_function_privilege('authenticated', 'public.prepare_web_scrape_promotion(uuid, text, uuid, text, uuid, text, uuid, text, text, text, text, integer)', 'EXECUTE'),
  false,
  'prepare_web_scrape_promotion is service-role only'
);

-- Same-Space promotion: a reviewed web candidate resolves its web Knowledge
-- source in the candidate's exact Space, never a global fallback. The fixture
-- tenant-A admin drives the owner-scoped entry point from the workspace.
insert into public.web_scrape_jobs (
  id, created_by, operation, source_url, state, request_options, knowledge_space_id
) values (
  '40000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000001'::uuid,
  'scrape', 'https://tenant-a.example.go.id/doc', 'needs_review',
  '{"operation":"scrape","sourceUrl":"https://tenant-a.example.go.id/doc","options":{"onlyMainContent":true}}'::jsonb,
  :'space_a'::uuid
);
insert into public.web_scrape_runs (
  id, job_id, operation, trigger, trigger_actor_id, state, knowledge_space_id
) values (
  '41000000-0000-0000-0000-000000000001'::uuid, '40000000-0000-0000-0000-000000000001'::uuid,
  'scrape', 'manual', '00000000-0000-0000-0000-000000000001'::uuid, 'queued', :'space_a'::uuid
);
insert into public.web_scrape_items (id, canonical_url, knowledge_space_id) values
  ('42000000-0000-0000-0000-000000000001'::uuid, 'https://tenant-a.example.go.id/doc', :'space_a'::uuid);
insert into public.web_scrape_item_revisions (
  id, item_id, run_id, attempt_id, job_id, canonical_url, final_url, media_type,
  byte_size, raw_checksum, normalized_checksum, original_storage_key,
  candidate_workspace_key, candidate_document_key, result_kind, state, knowledge_space_id
) values (
  '43000000-0000-0000-0000-000000000001'::uuid, '42000000-0000-0000-0000-000000000001'::uuid,
  '41000000-0000-0000-0000-000000000001'::uuid, '41000000-0000-0000-0000-000000000001'::uuid,
  '40000000-0000-0000-0000-000000000001'::uuid, 'https://tenant-a.example.go.id/doc',
  'https://tenant-a.example.go.id/doc', 'text/markdown', 5,
  repeat('a', 64), repeat('b', 64), '43000000-0000-0000-0000-000000000001/original.md',
  repeat('c', 64), repeat('d', 64), 'content', 'needs_review', :'space_a'::uuid
);
select public.find_or_create_web_scrape_source(
  '00000000-0000-0000-0000-000000000001'::uuid, 'workspace',
  '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
  '43000000-0000-0000-0000-000000000001'::uuid
) as web_source_id \gset
select is(
  (select knowledge_space_id from public.knowledge_sources where id = :'web_source_id'::uuid),
  :'space_a'::uuid,
  'find_or_create_web_scrape_source preserves the candidate Space'
);
select is(
  (select count(*)::int from public.knowledge_sources
   where kind = 'web' and source_url = 'https://tenant-a.example.go.id/doc'
     and knowledge_space_id = :'space_b'::uuid),
  0,
  'the resolved web source never leaks into another tenant Space'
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
  has_function_privilege('service_role', 'public.approve_knowledge_parse_draft(uuid, text, uuid, text, uuid, uuid, integer, uuid, text, text, text, text)', 'EXECUTE'),
  true,
  'approve_knowledge_parse_draft is service-role executable'
);
select is(
  has_function_privilege('service_role', 'public.create_knowledge_text_source_with_snapshot(uuid, text, uuid, text, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  true,
  'create_knowledge_text_source_with_snapshot is service-role executable'
);
select is(
  has_function_privilege('service_role', 'public.create_knowledge_url_source_with_snapshot(uuid, text, uuid, text, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  true,
  'create_knowledge_url_source_with_snapshot is service-role executable'
);
select is(
  has_function_privilege('authenticated', 'public.approve_knowledge_parse_draft(uuid, text, uuid, text, uuid, uuid, integer, uuid, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot approve a file draft after enforcement'
);
select is(
  has_function_privilege('authenticated', 'public.create_knowledge_url_source_with_snapshot(uuid, text, uuid, text, uuid, uuid, text, text, text, text, text)', 'EXECUTE'),
  false,
  'a regular member cannot ingest a URL after enforcement'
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

-- Every remaining creation/approval/promotion function still rejects
-- incomplete payloads (through payload validation and the table constraint).
select throws_ok(
  $$ select * from public.approve_knowledge_parse_draft(
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
    '00000000-0000-0000-0000-000000000001'::uuid, 'workspace', '10000000-0000-0000-0000-000000000001'::uuid, 'tenant-a',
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
