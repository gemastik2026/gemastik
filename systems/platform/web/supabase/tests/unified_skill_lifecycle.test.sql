begin;
select plan(17);

-- publication_status type exists
select has_type('public.skill_publication_status');

-- skills table has new columns
select has_column('skills', 'publication_status');
select has_column('skills', 'archived_at');
select has_column('skills', 'lock_version');

-- check column types
select col_type_is('skills', 'publication_status', 'public.skill_publication_status');
select col_type_is('skills', 'archived_at', 'timestamp with time zone');
select col_type_is('skills', 'lock_version', 'integer');

-- check indexes
select has_index('skills', 'skills_institution_lifecycle_idx');
select has_index('skills', 'skills_agent_runtime_idx');

-- immutable triggers exist
select has_trigger('skill_package_revisions', 'skill_package_revisions_immutable');
select has_trigger('skill_package_files', 'skill_package_files_immutable');

-- RPCs exist
select has_function('commit_skill_revision', array[
  'uuid', 'uuid', 'uuid', 'uuid', 'integer',
  'text', 'text', 'text', 'text', 'text', 'jsonb',
  'text', 'text', 'jsonb', 'text'
]);
select has_function('save_live_agent_config', array['uuid', 'uuid', 'uuid', 'integer', 'text', 'text', 'text', 'text', 'jsonb']);
select has_function('set_skill_publication', array['uuid', 'uuid', 'uuid', 'integer', 'public.skill_publication_status']);
select has_function('archive_skill', array['uuid', 'uuid', 'uuid', 'integer']);
select has_function('restore_skill', array['uuid', 'uuid', 'uuid', 'integer']);
select has_function('hard_delete_skill', array['uuid', 'uuid', 'uuid', 'integer']);

select * from finish();
rollback;
