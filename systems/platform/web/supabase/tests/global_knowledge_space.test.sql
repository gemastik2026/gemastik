begin;
select plan(37);

select has_table('knowledge_spaces', 'global Knowledge space root exists');
select has_table('knowledge_cutover_state', 'cutover control exists');
select has_column('knowledge_sources', 'knowledge_space_id');
select has_column('web_scrape_jobs', 'knowledge_space_id');
select has_column('lightrag_reindex_campaigns', 'knowledge_space_id');
select col_not_null('knowledge_sources', 'knowledge_space_id');
select col_not_null('web_scrape_jobs', 'knowledge_space_id');

select is((select count(*)::int from public.knowledge_spaces), 1,
  'only the Platform knowledge space is seeded');
select is((select owner_scope::text from public.knowledge_spaces), 'platform',
  'the seeded knowledge space is Platform-owned');
select col_type_is('public', 'knowledge_spaces', 'id', 'uuid',
  'the seeded knowledge space uses a UUID id');
select is((select mode from public.knowledge_cutover_state where id = 'global'), 'active',
  'cutover starts active');

select is(
  has_function_privilege('service_role', 'private.set_knowledge_cutover_state(text, text)', 'EXECUTE'),
  true,
  'service_role can execute the controlled cutover setter'
);
select is(
  has_function_privilege('anon', 'private.set_knowledge_cutover_state(text, text)', 'EXECUTE'),
  false,
  'anon cannot execute the controlled cutover setter'
);
select is(
  has_function_privilege('authenticated', 'private.set_knowledge_cutover_state(text, text)', 'EXECUTE'),
  false,
  'authenticated cannot execute the controlled cutover setter'
);

set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select private.set_knowledge_cutover_state('maintenance', 'task-2-checkpoint-maintenance');
select is((select mode from public.knowledge_cutover_state where id = 'global'), 'maintenance',
  'service_role can move cutover state to maintenance');
select is((select checkpoint from public.knowledge_cutover_state where id = 'global'), 'task-2-checkpoint-maintenance',
  'maintenance transition stores its checkpoint');
select private.set_knowledge_cutover_state('active', 'task-2-checkpoint-active');
select is((select mode from public.knowledge_cutover_state where id = 'global'), 'active',
  'service_role can move cutover state back to active');
select is((select checkpoint from public.knowledge_cutover_state where id = 'global'), 'task-2-checkpoint-active',
  'active transition stores its checkpoint');
reset role;

select is(
  to_regprocedure('public.backfill_knowledge_revision_snapshot(uuid,text,uuid,text,uuid,uuid,text,text,text,text)'),
  null,
  'historical backfill RPC is absent after global cutover'
);
select is(
  to_regprocedure('public.finalize_knowledge_snapshot_backfill(uuid,text,uuid,text,uuid)'),
  null,
  'historical backfill finalizer RPC is absent after global cutover'
);
select is(
  (select count(*)::int
   from pg_constraint
   where conname in ('knowledge_jobs_draft_space_fkey', 'lightrag_mappings_source_space_fkey', 'web_scrape_revisions_attempt_space_fkey')),
  3,
  'owner cutover preserves draft, mapping, and scrape-attempt referential integrity'
);

select ok(not exists (
  select 1
  from (
    select knowledge_space_id from public.knowledge_sources
    union all select knowledge_space_id from public.knowledge_source_revisions
    union all select knowledge_space_id from public.knowledge_chunks
    union all select knowledge_space_id from public.knowledge_jobs
    union all select knowledge_space_id from public.knowledge_upload_batches
    union all select knowledge_space_id from public.knowledge_parse_drafts
    union all select knowledge_space_id from public.knowledge_indexed_documents
    union all select knowledge_space_id from public.knowledge_publication_jobs
    union all select knowledge_space_id from public.lightrag_document_mappings
    union all select knowledge_space_id from public.lightrag_reindex_campaigns
    union all select knowledge_space_id from public.lightrag_reindex_campaign_items
    union all select knowledge_space_id from public.web_scrape_jobs
    union all select knowledge_space_id from public.web_scrape_runs
    union all select knowledge_space_id from public.web_scrape_items
    union all select knowledge_space_id from public.web_scrape_item_revisions
    union all select knowledge_space_id from public.web_scrape_result_artifacts
    union all select knowledge_space_id from public.web_scrape_map_selections
    union all select knowledge_space_id from public.web_scrape_idempotency_keys
    union all select knowledge_space_id from public.web_scrape_workers
  ) resources
  where not exists (
    select 1 from public.knowledge_spaces space where space.id = resources.knowledge_space_id
  )
), 'every Knowledge/Web Scraping row belongs to a known Space');

select ok(not exists (
  select 1 from information_schema.columns
  where table_schema = 'public'
    and table_name in (
      'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
      'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
      'knowledge_indexed_documents', 'knowledge_publication_jobs',
      'lightrag_document_mappings', 'lightrag_reindex_campaigns',
      'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
      'web_scrape_items', 'web_scrape_item_revisions', 'web_scrape_result_artifacts',
      'web_scrape_map_selections', 'web_scrape_idempotency_keys', 'web_scrape_workers'
    )
    and column_name = 'institution_id'
), 'affected tables have no institution ownership column');

select throws_ok(
  $$ insert into public.knowledge_spaces (owner_scope, institution_id)
     values ('platform', null) $$,
  '23505', null, 'another Platform knowledge space cannot be inserted'
);

select throws_ok(
  $$ select private.resolve_management_owner(null, 'platform', null, null) $$,
  '42501', 'MANAGEMENT_OWNER_UNAUTHORIZED', 'null actor fails closed'
);

select is(
  to_regprocedure('public.fail_web_scrape_job(uuid,text,uuid,text,uuid,uuid,text)'),
  'public.fail_web_scrape_job(uuid,text,uuid,text,uuid,uuid,text)'::regprocedure,
  'fail_web_scrape_job accepts actor context and no target institution'
);

select ok(not exists (
  select 1
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proargnames::text ilike '%target_institution_id%'
    and p.proname in (
      'approve_knowledge_parse_draft', 'create_knowledge_file_draft',
      'create_knowledge_text_source_with_snapshot', 'create_knowledge_url_source_with_snapshot',
      'create_web_scrape_job', 'create_web_scrape_jobs_from_map_selections',
      'deactivate_knowledge_source', 'delete_web_scrape_job',
      'find_or_create_web_scrape_source', 'prepare_web_scrape_promotion',
      'request_knowledge_publication', 'request_web_scrape_cancel',
      'request_web_scrape_retry', 'request_web_scrape_review',
      'save_knowledge_source_revision'
    )
), 'actor RPCs expose no target institution argument');

select ok(not exists (
  select 1
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname in (
      'claim_knowledge_job', 'claim_knowledge_publication_job',
      'claim_web_scrape_attempt', 'claim_web_scrape_index_result',
      'claim_web_scrape_options_purge', 'complete_knowledge_isolated_index',
      'complete_knowledge_job', 'complete_knowledge_publish',
      'complete_knowledge_publish_rollback', 'complete_knowledge_unpublish',
      'complete_lightrag_document_delete', 'complete_web_scrape_result_index',
      'fail_knowledge_job', 'fail_knowledge_publication',
      'finalize_superseded_knowledge_job', 'is_knowledge_job_latest',
      'purge_web_scrape_job_options', 'renew_knowledge_job_lease',
      'renew_knowledge_publication_lease', 'renew_web_scrape_attempt_lease',
      'transition_web_scrape_result', 'update_knowledge_job_progress'
    )
    and (p.prosrc ilike '%institution_id%' or pg_get_function_result(p.oid) ilike '%institution_id%')
), 'worker and transition RPCs have no tenant column contracts');

select ok(
  has_function_privilege('service_role', 'public.claim_web_scrape_attempt(text, integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_web_scrape_attempt(text, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_web_scrape_attempt(text, integer)', 'execute'),
  'web scrape worker RPCs are service-role only'
);

select ok(
  has_function_privilege('service_role', 'public.claim_knowledge_publication_job(text, integer)', 'execute')
  and not has_function_privilege('anon', 'public.claim_knowledge_publication_job(text, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_knowledge_publication_job(text, integer)', 'execute'),
  'publication worker RPCs are service-role only'
);

select ok(not exists (
  select 1
  from information_schema.role_table_grants
  where table_schema = 'public'
    and table_name in (
      'knowledge_sources', 'knowledge_jobs', 'knowledge_publication_jobs',
      'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_item_revisions',
      'web_scrape_result_artifacts'
    )
    and grantee in ('anon', 'authenticated')
), 'internal resource tables are not directly readable by clients');

select ok(exists (
  select 1
  from pg_policies
  where schemaname = 'storage'
    and tablename = 'objects'
    and (qual ilike '%knowledge-files%' or with_check ilike '%knowledge-files%'
      or qual ilike '%web-scrape-files%' or with_check ilike '%web-scrape-files%')
), 'owner storage policies are explicit');

select ok(not exists (
  select 1
  from pg_policies
  where schemaname = 'storage'
    and tablename = 'objects'
    and (qual ilike '%knowledge-files%' or with_check ilike '%knowledge-files%'
      or qual ilike '%web-scrape-files%' or with_check ilike '%web-scrape-files%')
    and (qual ilike '%auth.uid%' or with_check ilike '%auth.uid%'
      or qual ilike '%global/%' or with_check ilike '%global/%')
), 'storage authorization does not use browser claims or global paths');

select ok(not has_table_privilege('service_role', 'public.knowledge_cutover_state', 'UPDATE'),
  'cutover state cannot be updated directly');
select ok(not exists (
  select 1 from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'agent_knowledge_scopes'
), 'legacy agent Knowledge scope table is absent');

select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.audit_events'::regclass
    and conname = 'audit_events_owner_metadata_safe_check'
), 'owner audit metadata safety check exists');
select ok(exists (
  select 1 from pg_trigger
  where tgrelid = 'public.audit_events'::regclass
    and tgname = 'audit_events_immutable'
), 'audit event immutability trigger remains installed');

select finish();
rollback;
