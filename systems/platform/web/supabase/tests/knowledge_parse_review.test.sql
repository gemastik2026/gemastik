begin;
select plan(18);

\set actor_id '00000000-0000-0000-0000-0000000000a1'
\set fixture_source_id '20000000-0000-0000-0000-000000000010'

select has_column('knowledge_upload_batches', 'knowledge_space_id');
select has_column('knowledge_parse_drafts', 'knowledge_space_id');
select is(
  (select count(*)::int
   from information_schema.columns
   where table_schema = 'public'
     and table_name in (
       'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
       'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts'
     )
     and column_name in ('institution_id', 'target_institution_id')),
  0,
  'parse resources have no institution ownership columns'
);
select is(
  has_function_privilege(
    'authenticated',
    'public.approve_knowledge_parse_draft(uuid,text,uuid,text,uuid,uuid,integer,uuid,text,text,text,text)',
    'EXECUTE'
  ),
  false,
  'parse approval is not executable by authenticated clients'
);
select is(
  has_function_privilege(
    'service_role',
    'public.complete_knowledge_parse(uuid,uuid,text,text,text,text,jsonb,jsonb,jsonb)',
    'EXECUTE'
  ),
  true,
  'parse completion is executable by service role'
);

insert into auth.users (id, email)
values (:'actor_id'::uuid, 'knowledge-parse@example.invalid');
insert into public.profiles (id, email, global_role)
values (:'actor_id'::uuid, 'knowledge-parse@example.invalid', 'platform_admin')
on conflict (id) do update set global_role = excluded.global_role, disabled_at = null;

select throws_ok(
  $$ select public.create_knowledge_upload_batch(
    '00000000-0000-0000-0000-0000000000a1'::uuid,
    'platform',
    gen_random_uuid(),
    null::text,
    1,
    1024
  ) $$,
  '42501',
  'MANAGEMENT_OWNER_UNAUTHORIZED',
  'platform actor cannot supply workspace context'
);

select public.create_knowledge_upload_batch(
  :'actor_id'::uuid, 'platform', null::uuid, null::text, 1, 1024
) as batch_id \gset batch_

select is(
  (select knowledge_space_id from public.knowledge_upload_batches where id = :'batch_batch_id'::uuid),
  (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null),
  'upload batch is platform-owned'
);

select * from public.create_knowledge_file_draft(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  :'batch_batch_id'::uuid,
  :'actor_id'::uuid,
  'Parse review fixture',
  'text/plain',
  12,
  repeat('a', 64),
  concat('platform/', :'fixture_source_id', '/uploads/parse-fixture.txt'),
  'file'
) \gset draft_

select is(
  (select count(*)::int
   from public.knowledge_sources s
   join public.knowledge_parse_drafts d on d.source_id = s.id
   join public.knowledge_jobs j on j.draft_id = d.id
   where s.id = :'draft_source_id'::uuid
     and d.id = :'draft_draft_id'::uuid
     and j.id = :'draft_job_id'::uuid
     and s.knowledge_space_id = (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)
     and d.knowledge_space_id = (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)
     and j.knowledge_space_id = (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)),
  1,
  'source, draft, and parse job share the platform Space before approval'
);
select is(
  (select revision_id from public.knowledge_parse_drafts where id = :'draft_draft_id'::uuid),
  null,
  'new parse draft has no revision linkage before approval'
);
select is(
  (select review_status::text from public.knowledge_parse_drafts where id = :'draft_draft_id'::uuid),
  'parsing',
  'new parse draft starts in parsing state'
);
select is(
  (select status::text from public.knowledge_jobs where id = :'draft_job_id'::uuid),
  'pending',
  'new parse job starts pending'
);

select throws_ok(
  $$ select public.complete_knowledge_parse(
    (select id from public.knowledge_jobs
     where source_id = '20000000-0000-0000-0000-000000000010'::uuid
       and operation = 'parse_document' limit 1),
    (select id from public.knowledge_parse_drafts
     where source_id = '20000000-0000-0000-0000-000000000010'::uuid limit 1),
    'parser-v1',
    'pipeline-v1',
    'tenant-a/not-platform.md',
    '',
    '{}'::jsonb,
    '{}'::jsonb,
    '[]'::jsonb
  ) $$,
  '22023',
  'OWNER_STORAGE_PATH_INVALID',
  'parser rejects non-owner storage paths'
);

set local role service_role;
select public.complete_knowledge_parse(
  :'draft_job_id'::uuid,
  :'draft_draft_id'::uuid,
  'parser-v1',
  'pipeline-v1',
  concat('platform/', :'draft_source_id', '/drafts/', :'draft_draft_id', '/parser.md'),
  concat('platform/', :'draft_source_id', '/drafts/', :'draft_draft_id', '/derivative.json'),
  '{"pages":1}'::jsonb,
  '{"characters":12}'::jsonb,
  '[]'::jsonb
);
reset role;

select is(
  (select review_status::text from public.knowledge_parse_drafts where id = :'draft_draft_id'::uuid),
  'awaiting_review',
  'parse completion moves the draft to awaiting review'
);
select is(
  (select status::text from public.knowledge_jobs where id = :'draft_job_id'::uuid),
  'ready',
  'parse completion makes the parse job ready'
);

\set draft_revision_id '50000000-0000-0000-0000-000000000001'
select * from public.approve_knowledge_parse_draft(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  :'draft_source_id'::uuid,
  :'draft_draft_id'::uuid,
  1,
  :'draft_revision_id'::uuid,
  'Parse review fixture',
  'knowledge-files',
  concat('platform/', :'draft_source_id', '/revisions/', :'draft_revision_id', '/', repeat('b', 64), '.md'),
  repeat('b', 64)
) \gset approval_

select is(:'approval_status'::text, 'indexing'::text, 'approval returns an indexing state');
select is(
  (select review_status::text from public.knowledge_parse_drafts where id = :'draft_draft_id'::uuid),
  'approved',
  'approval marks the parse draft approved'
);
select is(
  (select status::text from public.knowledge_source_revisions where id = :'draft_revision_id'::uuid),
  'indexing',
  'approval queues the approved revision for indexing'
);
select is(
  (select count(*)::int from public.knowledge_jobs
   where source_id = :'draft_source_id'::uuid
     and knowledge_space_id = (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)),
  2,
  'approval preserves the parse job and adds one platform index job'
);

select * from finish();
rollback;
