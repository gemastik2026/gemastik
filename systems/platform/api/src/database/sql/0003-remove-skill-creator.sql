
drop trigger if exists profiles_seed_skill_creator_workflow on public.profiles;
drop function if exists private.seed_skill_creator_workflow_after_profile();
drop function if exists private.seed_skill_creator_workflow();

delete from public.skill_package_cleanup_jobs
where skill_id in (
  select id from public.skills where system_role = 'skill_creator_workflow'
);

delete from public.skills where system_role = 'skill_creator_workflow';

drop index if exists public.skills_system_role_key;
alter table public.skills drop constraint if exists skills_system_role_value_check;
alter table public.skills drop constraint if exists skills_system_role_owner_check;
alter table public.skills drop column if exists system_role;
