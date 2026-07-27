begin;
select plan(10);

select has_table('knowledge_upload_batches');
select has_table('knowledge_parse_drafts');
select has_type('knowledge_batch_status');
select has_type('knowledge_review_status');
select col_type_is('knowledge_jobs', 'draft_id', 'uuid');
select ok(
  'parse_document' = any(enum_range(null::public.knowledge_job_operation)::text[]),
  'parse_document operation exists'
);
select throws_ok(
  $$ select * from public.approve_knowledge_draft(
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    1, repeat('a', 64)
  ) $$,
  'P0001',
  'DRAFT_NOT_FOUND',
  'approve with nonexistent draft raises error'
);
select is(
  (select enumlabel from pg_enum join pg_type on pg_type.oid = pg_enum.enumtypid
   where pg_type.typname = 'knowledge_job_operation' and enumlabel = 'parse_document'),
  'parse_document',
  'parse_document enum value exists'
);
select is(
  (select count(*)::int from pg_type where typname = 'knowledge_batch_status'),
  1,
  'knowledge_batch_status type exists'
);
select is(
  (select count(*)::int from pg_type where typname = 'knowledge_review_status'),
  1,
  'knowledge_review_status type exists'
);

select * from finish();
rollback;
