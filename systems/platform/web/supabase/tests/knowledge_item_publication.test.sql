begin;
select plan(17);

\set actor_id '00000000-0000-0000-0000-0000000000c1'
\set source_id '10000000-0000-0000-0000-0000000000c1'
\set revision_id '20000000-0000-0000-0000-0000000000c1'
\set mapping_id '30000000-0000-0000-0000-0000000000c1'
\set agent_id '00000000-0000-4000-8000-000000000001'
\set publish_key '40000000-0000-4000-8000-000000000001'
\set unpublish_key '40000000-0000-4000-8000-000000000002'

select has_column('knowledge_publication_jobs', 'knowledge_space_id');
select has_column('knowledge_indexed_documents', 'knowledge_space_id');
select is(
  (select count(*)::int
   from information_schema.columns
   where table_schema = 'public'
     and table_name in (
       'knowledge_sources', 'knowledge_source_revisions',
       'knowledge_indexed_documents', 'knowledge_publication_jobs',
       'lightrag_document_mappings'
     )
     and column_name in ('institution_id', 'target_institution_id')),
  0,
  'publication resources have no institution ownership columns'
);

insert into auth.users (id, email)
values (:'actor_id'::uuid, 'knowledge-publication@example.invalid');
insert into public.profiles (id, email, global_role)
values (:'actor_id'::uuid, 'knowledge-publication@example.invalid', 'platform_admin')
on conflict (id) do update set global_role = excluded.global_role, disabled_at = null;

insert into public.knowledge_sources (
  id, kind, title, storage_path, status, created_by, knowledge_space_id, edit_version
) values (
  :'source_id'::uuid, 'file', 'Publication fixture', 'platform/publication/source.md',
  'ready', :'actor_id'::uuid,
  (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null),
  0
);
insert into public.knowledge_source_revisions (
  id, source_id, revision_number, status, content_checksum, title_snapshot,
  content_storage_bucket, content_storage_path, created_by, knowledge_space_id
) values (
  :'revision_id'::uuid, :'source_id'::uuid, 1, 'ready', repeat('a', 64),
  'Publication fixture', 'knowledge-files',
  'platform/publication/revision.md', :'actor_id'::uuid,
  (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)
);
update public.knowledge_sources
set indexed_revision_id = :'revision_id'::uuid
where id = :'source_id'::uuid;
insert into public.knowledge_indexed_documents (
  source_id, revision_id, workspace_key, document_key, content_checksum,
  pipeline_hash, artifact_bucket, artifact_storage_key, artifact_media_type,
  artifact_checksum, knowledge_space_id
) values (
  :'source_id'::uuid, :'revision_id'::uuid, repeat('1', 64), repeat('2', 64),
  repeat('a', 64), repeat('3', 64), 'knowledge-files',
  'platform/publication/indexed.md', 'text/markdown', repeat('a', 64),
  (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)
);
insert into public.lightrag_document_mappings (
  id, agent_id, source_id, revision_id, workspace_key, document_key,
  content_checksum, pipeline_hash, state, knowledge_space_id
) values (
  :'mapping_id'::uuid, :'agent_id'::uuid, :'source_id'::uuid, :'revision_id'::uuid,
  repeat('4', 64), repeat('5', 64), repeat('a', 64), repeat('6', 64),
  'processed', (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null)
);

select public.request_knowledge_publication(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  :'source_id'::uuid,
  0,
  :'publish_key'::uuid
) as publication_id \gset publish_

select is(
  (select action::text from public.knowledge_publication_jobs where id = :'publish_publication_id'::uuid),
  'publish',
  'publish request records its pending action'
);
select is(
  (select status::text from public.knowledge_publication_jobs where id = :'publish_publication_id'::uuid),
  'pending',
  'publish request starts a pending platform job'
);
select is(
  (select knowledge_space_id from public.knowledge_publication_jobs where id = :'publish_publication_id'::uuid),
  (select id from public.knowledge_spaces where owner_scope = 'platform' and institution_id is null),
  'publication job is platform-owned'
);

select public.request_knowledge_publication(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  :'source_id'::uuid,
  0,
  :'publish_key'::uuid
) as publication_id \gset replay_
select is(
  :'replay_publication_id'::uuid,
  :'publish_publication_id'::uuid,
  'duplicate publish idempotency converges'
);
select is(
  (select count(*)::int from public.knowledge_publication_jobs
   where source_id = :'source_id'::uuid and status in ('pending', 'processing')),
  1,
  'only one active publication job exists'
);

select is(
  has_table_privilege('authenticated', 'public.knowledge_publication_jobs', 'SELECT'),
  false,
  'authenticated clients cannot read publication jobs'
);
select is(
  has_function_privilege(
    'authenticated',
    'public.claim_knowledge_publication_job(text,integer)',
    'EXECUTE'
  ),
  false,
  'publication claiming is service-role only'
);

set local role service_role;
select id as claimed_job, status::text as claimed_status
from public.claim_knowledge_publication_job('publication-worker', 90)
\gset claim_
select public.mark_knowledge_publication_remote_started(
  :'claim_claimed_job'::uuid, 'publication-worker'
);
select public.complete_knowledge_publish(
  :'claim_claimed_job'::uuid,
  'publication-worker',
  array[:'mapping_id'::uuid]
);
reset role;

select is(:'claim_claimed_status'::text, 'processing'::text, 'publication worker claim enters processing');
select is(
  (select status::text from public.knowledge_publication_jobs where id = :'claim_claimed_job'::uuid),
  'completed',
  'publish completion is terminal'
);
select is(
  (select active_revision_id from public.knowledge_sources where id = :'source_id'::uuid),
  :'revision_id'::uuid,
  'publish activates the indexed revision'
);
select is(
  (select state::text from public.lightrag_document_mappings where id = :'mapping_id'::uuid),
  'serving',
  'publish makes the platform mapping serving'
);

select public.request_knowledge_unpublication(
  :'actor_id'::uuid,
  'platform',
  null::uuid,
  null::text,
  :'source_id'::uuid,
  0,
  :'unpublish_key'::uuid
) as publication_id \gset unpublish_

select is(
  (select action::text from public.knowledge_publication_jobs where id = :'unpublish_publication_id'::uuid),
  'unpublish',
  'unpublish request records its pending action'
);

set local role service_role;
select id as claimed_job, status::text as claimed_status
from public.claim_knowledge_publication_job('publication-worker', 90)
\gset unpublish_claim_
update public.lightrag_document_mappings
set state = 'deleted', deleted_at = now(), updated_at = now()
where id = :'mapping_id'::uuid;
select public.complete_knowledge_unpublish(
  :'unpublish_claim_claimed_job'::uuid,
  'publication-worker',
  array[:'mapping_id'::uuid]
);
reset role;

select is(
  (select active_revision_id is null and serving_state::text = 'not_serving'
   from public.knowledge_sources where id = :'source_id'::uuid),
  true,
  'unpublish removes the active serving revision'
);
select is(
  (select state::text from public.lightrag_document_mappings where id = :'mapping_id'::uuid),
  'deleted',
  'unpublish deletes the platform mapping'
);

select * from finish();
rollback;
