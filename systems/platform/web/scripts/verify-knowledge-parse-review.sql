-- Knowledge Parse Review — Read-only hosted verification queries
-- Run: supabase db query --file scripts/verify-knowledge-parse-review.sql --linked

-- 1. Verify new enums exist
select
  e.enumlabel as review_status_value
from pg_enum e
join pg_type t on t.oid = e.enumtypid
where t.typname = 'knowledge_review_status'
order by e.enumsortorder;

select
  e.enumlabel as batch_status_value
from pg_enum e
join pg_type t on t.oid = e.enumtypid
where t.typname = 'knowledge_batch_status'
order by e.enumsortorder;

-- 2. Verify extended enums
select
  e.enumlabel as job_operation_value
from pg_enum e
join pg_type t on t.oid = e.enumtypid
where t.typname = 'knowledge_job_operation'
order by e.enumsortorder;

select
  e.enumlabel as processing_status_value
from pg_enum e
join pg_type t on t.oid = e.enumtypid
where t.typname = 'processing_status'
order by e.enumsortorder;

select
  e.enumlabel as job_status_value
from pg_enum e
join pg_type t on t.oid = e.enumtypid
where t.typname = 'job_status'
order by e.enumsortorder;

-- 3. Verify new tables exist with correct columns
select
  column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'knowledge_upload_batches'
order by ordinal_position;

select
  column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'knowledge_parse_drafts'
order by ordinal_position;

-- 4. Verify knowledge_jobs has draft_id column
select
  column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'knowledge_jobs'
  and column_name = 'draft_id';

-- 5. Verify RLS is enabled on new tables
select
  tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('knowledge_upload_batches', 'knowledge_parse_drafts');

-- 6. Verify RLS policies exist
select
  schemaname, tablename, policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('knowledge_upload_batches', 'knowledge_parse_drafts')
order by tablename, policyname;

-- 7. Verify storage policy exists
select
  schemaname, tablename, policyname, cmd
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
  and policyname like '%knowledge_files%';

-- 8. Verify function signatures exist
select
  p.proname as function_name,
  pg_get_function_arguments(p.oid) as arguments,
  case when p.prorettype = 'void'::regtype then 'void' else pg_get_function_result(p.oid) end as return_type
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'create_knowledge_upload_batch',
    'create_knowledge_file_draft',
    'complete_knowledge_parse',
    'save_knowledge_draft',
    'reset_knowledge_draft',
    'reject_knowledge_draft',
    'approve_knowledge_draft',
    'reparse_knowledge_source',
    'retry_knowledge_parse',
    'retry_knowledge_index',
    'refresh_knowledge_batch_status',
    'update_knowledge_job_progress'
  )
order by p.proname;

-- 9. Verify function privileges (no EXECUTE granted to PUBLIC for privileged functions)
select
  p.proname as function_name,
  has_function_privilege('public', p.oid, 'execute') as public_executable,
  has_function_privilege('anon', p.oid, 'execute') as anon_executable,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executable
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'create_knowledge_upload_batch',
    'create_knowledge_file_draft',
    'complete_knowledge_parse',
    'update_knowledge_job_progress'
  )
order by p.proname;

-- 10. Verify authenticated-accessible functions
select
  p.proname as function_name,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_executable
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'save_knowledge_draft',
    'reset_knowledge_draft',
    'reject_knowledge_draft',
    'approve_knowledge_draft',
    'reparse_knowledge_source',
    'retry_knowledge_parse',
    'retry_knowledge_index'
  )
order by p.proname;

-- 11. Verify index existence
select
  indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename in ('knowledge_parse_drafts', 'knowledge_jobs')
  and indexname like '%knowledge_parse%' or indexname like '%knowledge_jobs_draft%'
order by indexname;

-- 12. Verify bucket file_size_limit update
select
  id, file_size_limit, public
from storage.buckets
where id = 'knowledge-files';

-- 13. Cross-tenant isolation: verify RLS policies reference institution_members
select
  schemaname, tablename, policyname, qual
from pg_policies
where schemaname = 'public'
  and tablename in ('knowledge_upload_batches', 'knowledge_parse_drafts');

-- 14. Verify constraint on knowledge_upload_batches
select
  conname, contype
from pg_constraint
where conrelid = 'public.knowledge_upload_batches'::regclass
order by conname;

-- 15. Verify constraint on knowledge_parse_drafts
select
  conname, contype
from pg_constraint
where conrelid = 'public.knowledge_parse_drafts'::regclass
order by conname;

-- 16. Verify knowledge_jobs constraint includes parse_document
select
  conname, contype, pg_get_constraintdef(oid) as constraint_def
from pg_constraint
where conrelid = 'public.knowledge_jobs'::regclass
  and conname = 'knowledge_jobs_operation_shape_check';
