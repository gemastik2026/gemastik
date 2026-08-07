begin;
select plan(71);

select has_table('public', 'knowledge_spaces', 'owner-scoped Knowledge Spaces exist');
select col_type_is('public', 'knowledge_spaces', 'id', 'uuid', 'Knowledge Space ids are UUIDs');
select col_not_null('knowledge_spaces', 'owner_scope');
select col_is_null('knowledge_spaces', 'institution_id');
select col_type_is('knowledge_spaces', 'owner_scope', 'public.skill_owner_scope');

select is(
  (select count(*)::int from public.knowledge_spaces
   where owner_scope = 'platform' and institution_id is null),
  1,
  'one Platform Space exists'
);
select is(
  (select count(*)::int from public.knowledge_spaces where owner_scope = 'institution'),
  0,
  'no institution Space is seeded before an institution exists'
);

select ok(exists (
  select 1 from pg_indexes
  where schemaname = 'public' and tablename = 'knowledge_spaces'
    and indexname = 'knowledge_spaces_one_platform'
), 'Platform Space is singleton');
select ok(exists (
  select 1 from pg_indexes
  where schemaname = 'public' and tablename = 'knowledge_spaces'
    and indexname = 'knowledge_spaces_one_institution'
), 'institution Space is singleton per institution');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.knowledge_spaces'::regclass
    and conname = 'knowledge_spaces_owner_shape'
), 'Space owner shape is constrained');

select is(
  (select count(*)::int from information_schema.columns
   where table_schema = 'public'
     and table_name in (
       'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
       'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
       'knowledge_indexed_documents', 'knowledge_publication_jobs',
       'lightrag_document_mappings', 'lightrag_reindex_campaigns',
       'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
       'web_scrape_items', 'web_scrape_item_revisions',
       'web_scrape_result_artifacts', 'web_scrape_map_selections',
       'web_scrape_idempotency_keys', 'web_scrape_workers'
     ) and column_name = 'institution_id'),
  0,
  'Knowledge and Web Scraping children have no owner duplicate'
);

select is(
  (select count(*)::int from information_schema.columns
   where table_schema = 'public'
     and table_name in (
       'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
       'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
       'knowledge_indexed_documents', 'knowledge_publication_jobs',
       'lightrag_document_mappings', 'lightrag_reindex_campaigns',
       'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
       'web_scrape_items', 'web_scrape_item_revisions',
       'web_scrape_result_artifacts', 'web_scrape_map_selections',
       'web_scrape_idempotency_keys', 'web_scrape_workers'
     ) and column_name = 'knowledge_space_id' and data_type = 'uuid'
     and is_nullable = 'NO'),
  19,
  'all affected resources require UUID Space ownership'
);

select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.knowledge_sources'::regclass
    and conname = 'knowledge_sources_id_space_key'
), 'sources have a same-Space parent key');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.knowledge_source_revisions'::regclass
    and conname = 'knowledge_revisions_source_space_fkey'
), 'revisions enforce same-Space source ownership');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.knowledge_chunks'::regclass
    and conname = 'knowledge_chunks_revision_space_fkey'
), 'chunks enforce same-Space revision ownership');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.web_scrape_runs'::regclass
    and conname = 'web_scrape_runs_job_space_fkey'
), 'scrape runs enforce same-Space job ownership');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.web_scrape_item_revisions'::regclass
    and conname = 'web_scrape_revisions_item_space_fkey'
), 'scrape results enforce same-Space item ownership');
select ok(exists (
  select 1 from pg_constraint
  where conrelid = 'public.web_scrape_result_artifacts'::regclass
    and conname = 'web_scrape_artifacts_result_space_fkey'
), 'artifacts enforce same-Space result ownership');
select is(
  (select confdeltype::text
   from pg_constraint
   where conrelid = 'public.knowledge_parse_drafts'::regclass
     and conname = 'knowledge_drafts_batch_space_fkey'),
  'c',
  'batch deletion cascades drafts without nullifying required Space ownership'
);

select has_trigger('skills', 'skills_owner_immutable');
select has_trigger('mcp_connections', 'mcp_connections_owner_immutable');
select has_trigger('knowledge_spaces', 'knowledge_spaces_owner_immutable');
select has_trigger('mcp_tools', 'mcp_tools_connection_immutable');
select has_trigger('skill_packages', 'skill_packages_owner_derived');
select has_trigger('skill_package_revisions', 'skill_package_revisions_owner_derived');
select has_trigger('skill_package_files', 'skill_package_files_owner_derived');
select has_trigger('skill_package_cleanup_jobs', 'skill_package_cleanup_jobs_owner_derived');
select ok(
  not exists (
    select 1
    from pg_trigger
    where tgrelid = 'public.audit_events'::regclass
      and not tgisinternal
      and tgname = 'audit_events_reject_mutation'
  ),
  'legacy audit immutability trigger is removed for the controlled cutover purge'
);

select has_function('private', 'resolve_management_owner', array['uuid', 'text', 'uuid', 'text']);
select has_function('private', 'append_resource_audit', array['uuid', 'text', 'text', 'public.skill_owner_scope', 'uuid', 'text', 'boolean', 'text', 'text', 'text', 'jsonb']);
select has_function('private', 'claim_web_scrape_mutation_request', array['uuid', 'uuid', 'text', 'uuid', 'uuid', 'text']);
select has_function('private', 'record_web_scrape_mutation_request', array['uuid', 'uuid', 'text', 'uuid', 'uuid', 'text']);
select is(
  (select count(*)::int
   from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('request_web_scrape_retry', 'request_web_scrape_cancel',
                       'request_web_scrape_review', 'fail_web_scrape_job',
                       'delete_web_scrape_job')
     and pg_get_functiondef(p.oid) ilike '%claim_web_scrape_mutation_request%'
     and pg_get_functiondef(p.oid) ilike '%record_web_scrape_mutation_request%'),
  5,
  'all web scrape mutations consume their idempotency key and checksum'
);
select ok(
  (select pg_get_functiondef('private.append_resource_audit(uuid,text,text,public.skill_owner_scope,uuid,text,boolean,text,text,text,jsonb)'::regprocedure)
   ilike '%v_actor_kind := private.owner_actor_kind%'
   and pg_get_functiondef('private.append_resource_audit(uuid,text,text,public.skill_owner_scope,uuid,text,boolean,text,text,text,jsonb)'::regprocedure)
       ilike '%v_portal := ''platform''%'
   and pg_get_functiondef('private.append_resource_audit(uuid,text,text,public.skill_owner_scope,uuid,text,boolean,text,text,text,jsonb)'::regprocedure)
       ilike '%v_cross_owner := p_owner_scope = ''institution''%'),
  'audit metadata is derived from the actor and target owner'
);
select ok(
  (select pg_get_functiondef('private.assert_management_target(uuid,public.skill_owner_scope,uuid)'::regprocedure)
   ilike '%p.global_role = ''platform_admin''%'),
  'Platform admins may target an active institution for cross-owner mutations'
);
select ok(
  (select pg_get_functiondef(
    'public.create_mcp_connection(uuid,text,uuid,text,text,text,boolean,public.mcp_auth_type,bytea,bytea,bytea)'::regprocedure
  ) ilike '%::public.skill_owner_scope%'),
  'MCP connection creation casts derived owner scope to its enum type'
);

select is(
  to_regprocedure('public.request_knowledge_publication(uuid,text,uuid,text,uuid,integer,uuid)')::text,
  'request_knowledge_publication(uuid,text,uuid,text,uuid,integer,uuid)',
  'publication target RPC loads ownership from the source'
);
select is(
  pg_get_function_result('public.request_knowledge_publication(uuid,text,uuid,text,uuid,integer,uuid)'::regprocedure),
  'uuid',
  'publication target RPC returns a job id'
);
select ok(
  not (
    pg_get_functiondef('public.claim_knowledge_publication_job(text,integer)'::regprocedure)
      ilike '%platform_knowledge_space_id%'
  ),
  'publication worker claims jobs from every owner Space'
);
select ok(
  not (
    pg_get_functiondef('public.complete_knowledge_publish(uuid,text,uuid[])'::regprocedure)
      ilike '%platform_knowledge_space_id%'
  )
  and pg_get_functiondef('public.complete_knowledge_publish(uuid,text,uuid[])'::regprocedure)
      ilike '%knowledge_space_id = v_job.knowledge_space_id%',
  'publication completion stays within the claimed job Space'
);
select ok(
  not (
    pg_get_functiondef('public.complete_knowledge_unpublish(uuid,text,uuid[])'::regprocedure)
      ilike '%platform_knowledge_space_id%'
  )
  and pg_get_functiondef('public.complete_knowledge_unpublish(uuid,text,uuid[])'::regprocedure)
      ilike '%knowledge_space_id = v_job.knowledge_space_id%',
  'unpublication completion stays within the claimed job Space'
);
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (
    'request_knowledge_publication', 'create_knowledge_text_source_with_snapshot',
    'create_knowledge_url_source_with_snapshot', 'create_web_scrape_job',
    'request_web_scrape_retry', 'request_web_scrape_cancel', 'delete_web_scrape_job'
  ) and p.proargnames::text ilike '%target_institution_id%'
), 'actor RPCs have no target institution argument');
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in (
    'request_knowledge_publication', 'create_knowledge_text_source_with_snapshot',
    'create_knowledge_url_source_with_snapshot', 'create_web_scrape_job'
  ) and p.proargnames::text ilike '%knowledge_space%'
), 'actor RPCs have no caller-selected Space argument');

select ok(not has_function_privilege('anon', 'private.resolve_management_owner(uuid,text,uuid,text)', 'EXECUTE'), 'anon cannot resolve owners');
select ok(not has_function_privilege('authenticated', 'private.resolve_management_owner(uuid,text,uuid,text)', 'EXECUTE'), 'authenticated cannot resolve owners');
select ok(has_function_privilege('service_role', 'private.resolve_management_owner(uuid,text,uuid,text)', 'EXECUTE'), 'service_role can resolve owners');
select ok(not has_table_privilege('anon', 'public.knowledge_sources', 'SELECT'), 'anon cannot read Knowledge resources');
select ok(not has_table_privilege('authenticated', 'public.web_scrape_jobs', 'SELECT'), 'authenticated cannot read Scraping resources');
select ok(has_table_privilege('authenticated', 'public.audit_events', 'SELECT'), 'authenticated can read workspace audit events');
select ok(exists (
  select 1
  from pg_policies
  where schemaname = 'public'
    and tablename = 'audit_events'
    and policyname = 'audit_events_tenant_select'
    and 'authenticated' = any(roles)
    and qual ilike '%private.is_active_institution_member%'
), 'workspace audit reads remain tenant-scoped');

select ok(not exists (
  select 1 from pg_policies
  where schemaname = 'storage' and tablename = 'objects'
    and (qual ilike '%global/%' or with_check ilike '%global/%'
      or qual ilike '%auth.uid%' or with_check ilike '%auth.uid%')
), 'Storage policies reject global paths and browser claims');
select ok(not exists (
  select 1 from pg_policies
  where schemaname = 'storage' and tablename = 'objects'
    and (qual ilike '%foldername(name))[1]::uuid%' or with_check ilike '%foldername(name))[1]::uuid%')
), 'Storage policies do not authorize arbitrary first segments');

select has_function(
  'public',
  'purge_owner_scoped_resource_audit_events',
  array['text[]', 'text[]']
);
select ok(
  not has_function_privilege(
    'anon',
    'public.purge_owner_scoped_resource_audit_events(text[],text[])',
    'EXECUTE'
  ),
  'anon cannot purge owner-scoped resource audits'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.purge_owner_scoped_resource_audit_events(text[],text[])',
    'EXECUTE'
  ),
  'authenticated cannot purge owner-scoped resource audits'
);
select ok(
  has_function_privilege(
    'service_role',
    'public.purge_owner_scoped_resource_audit_events(text[],text[])',
    'EXECUTE'
  ),
  'service_role can invoke the controlled audit purge'
);
select ok(
  pg_get_functiondef(
    'public.purge_owner_scoped_resource_audit_events(text[],text[])'::regprocedure
  ) ilike '%AUDIT_PURGE_OBJECT_TYPE_INVALID%',
  'audit purge rejects object types outside the cutover allowlist'
);
select ok(
  pg_get_functiondef(
    'public.commit_skill_revision(uuid,text,uuid,text,uuid,uuid,integer,text,text,text,text,text,jsonb,text,text,jsonb,text)'::regprocedure
  ) ilike '%a.institution_id is null%',
  'institution-owned Skills still attach only to the one global Agent'
);

-- Task 10: MCP mutation idempotency claim is owner-scoped.
select is(
  to_regprocedure('public.claim_mcp_mutation_idempotency(uuid,text,uuid,text,uuid,uuid)')::text,
  'claim_mcp_mutation_idempotency(uuid,text,uuid,text,uuid,uuid)',
  'idempotency claim takes the owner-scoped boundary plus tool and key'
);
select ok(
  not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_mcp_mutation_idempotency'
      and p.proargnames::text ilike '%target_institution_id%'
  ),
  'no global-era idempotency overload survives'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.claim_mcp_mutation_idempotency(uuid,text,uuid,text,uuid,uuid)',
    'EXECUTE'
  ),
  'anon cannot claim MCP mutation idempotency'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.claim_mcp_mutation_idempotency(uuid,text,uuid,text,uuid,uuid)',
    'EXECUTE'
  ),
  'authenticated cannot claim MCP mutation idempotency'
);
select ok(
  has_function_privilege(
    'service_role',
    'public.claim_mcp_mutation_idempotency(uuid,text,uuid,text,uuid,uuid)',
    'EXECUTE'
  ),
  'service_role can claim MCP mutation idempotency'
);
select ok(
  pg_get_functiondef(
    'public.claim_mcp_mutation_idempotency(uuid,text,uuid,text,uuid,uuid)'::regprocedure
  ) ilike '%assert_management_target%',
  'idempotency claim resolves the tool owner in-DB and asserts the actor target'
);
select is(
  (select is_nullable::text from information_schema.columns
   where table_schema = 'public' and table_name = 'mcp_mutation_idempotency'
     and column_name = 'institution_id'),
  'YES',
  'mcp_mutation_idempotency allows Platform-owned tools without an institution'
);
select ok(exists (
  select 1 from pg_indexes
  where schemaname = 'public' and tablename = 'mcp_mutation_idempotency'
    and indexname = 'mcp_mutation_idempotency_tool_key'
), 'mcp idempotency claims are unique per tool and key');

-- Task 10: active-institution runtime predicates and no final global fallback.
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosrc ilike '%knowledge_space_id%'
    and (p.prosrc ~ 'knowledge_space_id[[:space:]]*=[[:space:]]*''global'''
      or p.prosrc ~ 'knowledge_space_id[[:space:]]*=[[:space:]]*''global''::text')
), 'no function filters on the legacy global Space');
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosrc ~ 'split_part\([^,]+,[[:space:]]*''/'',[[:space:]]*1\)[[:space:]]*=[[:space:]]*''global'''
), 'no function uses a global first path segment as an owner key');
select ok(not exists (
  select 1 from pg_policies
  where schemaname = 'storage' and tablename = 'objects'
    and (qual ilike '%global/%' or with_check ilike '%global/%')
), 'no Storage policy authorizes a legacy global prefix');
select ok(exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'find_or_create_web_scrape_source'
    and pg_get_function_identity_arguments(p.oid) = 'p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_candidate_revision_id uuid'
), 'web scraping promotion entry point is owner-boundary and Space-aware');
select ok(exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'prepare_web_scrape_promotion'
    and pg_get_function_identity_arguments(p.oid) like 'p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text%'
), 'web scraping promotion prepares the candidate in its exact Space');

select * from finish();
rollback;
