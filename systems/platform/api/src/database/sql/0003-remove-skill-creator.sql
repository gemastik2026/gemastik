-- Remove the AI Skill Creator bootstrap workflow.
--
-- The Creator feature is retired. Its workflow Skill was a platform-owned
-- system row that was re-seeded by a profile trigger. Drop the trigger and both
-- seed functions first, then delete only the system workflow and its package
-- graph. User skills, revisions, packages and audit history are untouched.

drop trigger if exists profiles_seed_skill_creator_workflow on public.profiles;
drop function if exists private.seed_skill_creator_workflow_after_profile();
drop function if exists private.seed_skill_creator_workflow();

-- Cleanup jobs are only job bookkeeping for deleted package objects; they are
-- not part of the audit history.
delete from public.skill_package_cleanup_jobs
where skill_id in (
  select id from public.skills where system_role = 'skill_creator_workflow'
);

-- Deleting the Skill cascades through skill_packages -> revisions -> files.
delete from public.skills where system_role = 'skill_creator_workflow';

-- The retired identity marker and its Creator-only constraints are no longer
-- used by the application or database functions.
drop index if exists public.skills_system_role_key;
alter table public.skills drop constraint if exists skills_system_role_value_check;
alter table public.skills drop constraint if exists skills_system_role_owner_check;
alter table public.skills drop column if exists system_role;
