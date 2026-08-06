begin;
select plan(9);

-- agent_knowledge_scopes does not exist
select hasnt_table('agent_knowledge_scopes');

-- skill_package_uploads and upload_files absent
select hasnt_table('skill_package_uploads');
select hasnt_table('skill_package_upload_files');

-- skills.is_active dropped
select hasnt_column('skills', 'is_active');

-- agents.status and active_version_id dropped
select hasnt_column('agents', 'status');
select hasnt_column('agents', 'active_version_id');

-- OLD agent_versions preserved
select has_table('agent_versions');

-- OLD RPCs absent
select hasnt_function('commit_skill_package_revision');
select hasnt_function('replace_skill_package_upload_files');

select * from finish();
rollback;
