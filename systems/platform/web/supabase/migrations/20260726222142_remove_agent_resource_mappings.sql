-- Remove agent resource mappings
-- Drops mapping tables, deprecated columns, and legacy RPCs
-- after the application has been fully cut over to use
-- publication_status, live agent config, and skill packages.

-- 1. Drop functions that reference mapping tables or deprecated columns
drop function if exists public.activate_lightrag_revision(uuid, text, uuid[]) cascade;
drop function if exists public.match_knowledge_chunks cascade;
drop function if exists public.publish_agent(uuid, uuid, uuid, integer, jsonb) cascade;
drop function if exists public.rollback_agent(uuid, uuid, uuid, uuid) cascade;
drop function if exists public.save_agent_draft(uuid, uuid, integer, jsonb) cascade;
drop function if exists public.publish_agent_revision(uuid, uuid, uuid, integer) cascade;

-- 2. Drop deprecated skill-package RPCs
drop function if exists public.commit_skill_package_revision(uuid, uuid, integer, uuid, uuid, text, text) cascade;
drop function if exists public.duplicate_skill_with_package(uuid, uuid, integer, uuid, uuid, text) cascade;
drop function if exists public.replace_skill_package_upload_files(uuid, jsonb) cascade;
drop function if exists public.cleanup_expired_skill_package_uploads() cascade;

-- 3. Clean up old policies on tables about to be dropped
drop policy if exists agent_knowledge_scopes_tenant_select on public.agent_knowledge_scopes;
drop policy if exists skill_package_uploads_tenant_select on public.skill_package_uploads;
drop policy if exists skill_package_upload_files_tenant_select on public.skill_package_upload_files;

-- 4. Group legacy upload Storage keys into cleanup jobs
insert into public.skill_package_cleanup_jobs (institution_id, actor_id, reason, object_keys)
select u.institution_id, u.actor_id, 'legacy_upload_cutover',
  coalesce(
    jsonb_agg(uf.storage_key) filter (where uf.storage_key is not null),
    '[]'::jsonb
  )
from public.skill_package_uploads u
left join public.skill_package_upload_files uf on uf.upload_id = u.id
group by u.institution_id, u.actor_id
on conflict do nothing;

-- 5. Drop upload tables
drop table if exists public.skill_package_upload_files cascade;
drop table if exists public.skill_package_uploads cascade;

-- 6. Drop agent_knowledge_scopes table
drop table if exists public.agent_knowledge_scopes cascade;

-- 7. Drop skills.is_active column (app now uses publication_status)
alter table public.skills drop column if exists is_active;

-- 8. Drop agents.status and agents.active_version_id columns
drop index if exists public.agents_active_version_institution_idx;
alter table public.agents drop constraint if exists agents_active_version_fk;
alter table public.agents drop column if exists status;
alter table public.agents drop column if exists active_version_id;

-- 9. Keep agent_versions and version history tables (read-only legacy)
comment on table public.agent_versions is 'read-only legacy: version snapshots retained for audit';
comment on column public.agent_versions.version_number is 'legacy: use snapshot created_at for ordering';
