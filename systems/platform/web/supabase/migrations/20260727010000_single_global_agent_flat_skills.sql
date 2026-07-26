-- Single global Agent and flat Skill registry.
--
-- Skill Creator is the architectural contract:
-- * every Skill is an independent package rooted at SKILL.md;
-- * discovery uses frontmatter metadata;
-- * detailed files are loaded only after a Skill is selected;
-- * Skills may reference sibling Skills, but packages are never
--   nested and the database has no parent/child Skill hierarchy.

create type public.skill_owner_scope as enum ('platform', 'institution');

alter function public.reject_skill_package_update() set search_path = '';

-- Preserve storage cleanup visibility before resetting the old agent-owned
-- package records. The cleanup worker can remove these objects after cutover.
insert into public.skill_package_cleanup_jobs (
  institution_id,
  actor_id,
  reason,
  object_keys
)
select
  package.institution_id,
  package.created_by,
  'single_global_agent_cutover',
  jsonb_agg(file.storage_key order by file.storage_key)
from public.skill_packages package
join public.skill_package_revisions revision
  on revision.package_id = package.id
join public.skill_package_files file
  on file.revision_id = revision.id
group by package.institution_id, package.created_by
having count(file.id) > 0;

-- The product decision for this cutover is to reset all agent-owned state.
-- Institution-owned Knowledge and MCP records are deliberately not touched.
truncate table public.agents cascade;

drop trigger if exists institutions_create_default_agent on public.institutions;
drop function if exists private.create_default_workspace_agent();

alter table public.agents
  drop constraint if exists agents_one_per_institution_key,
  alter column institution_id drop not null,
  alter column created_by drop not null,
  alter column updated_by drop not null;

alter table public.agents
  add constraint agents_global_id_check
    check (id = '00000000-0000-4000-8000-000000000001'::uuid),
  add constraint agents_global_scope_check
    check (institution_id is null);

insert into public.agents (
  id,
  institution_id,
  name,
  description,
  instructions,
  fallback_message,
  lock_version,
  created_by,
  updated_by
)
values (
  '00000000-0000-4000-8000-000000000001'::uuid,
  null,
  'Gemastik',
  '',
  '',
  'Informasi ini belum dapat diverifikasi dari skill dan sumber yang tersedia.',
  1,
  null,
  null
);

-- Existing Knowledge content is retained, but every document must be indexed
-- again into the one global LightRAG workspace.
delete from public.knowledge_jobs;

update public.knowledge_sources
set
  status = case
    when active_revision_id is null then status
    else 'pending'::public.processing_status
  end,
  serving_state = 'not_serving'::public.knowledge_serving_state,
  updated_at = now();

update public.knowledge_source_revisions
set
  status = case
    when id in (
      select active_revision_id
      from public.knowledge_sources
      where active_revision_id is not null
    ) then 'pending'::public.processing_status
    else status
  end,
  serving_state = 'not_serving'::public.knowledge_serving_state;

insert into public.knowledge_jobs (
  institution_id,
  source_id,
  revision_id,
  status,
  progress,
  operation,
  available_at
)
select
  source.institution_id,
  source.id,
  source.active_revision_id,
  'pending'::public.job_status,
  0,
  'index_revision'::public.knowledge_job_operation,
  now()
from public.knowledge_sources source
where source.is_active
  and source.active_revision_id is not null;

-- Drop every legacy composite foreign key that treats the Agent as a tenant
-- resource. Re-add simple references to the one global Agent below.
do $$
declare
  dependency record;
begin
  for dependency in
    select
      constraint_record.conrelid::regclass as table_name,
      constraint_record.conname as constraint_name
    from pg_constraint constraint_record
    where constraint_record.contype = 'f'
      and constraint_record.confrelid = 'public.agents'::regclass
  loop
    execute format(
      'alter table %s drop constraint %I',
      dependency.table_name,
      dependency.constraint_name
    );
  end loop;
end;
$$;

alter table public.skills
  alter column institution_id drop not null,
  add column owner_scope public.skill_owner_scope not null default 'institution',
  add constraint skills_owner_shape_check check (
    (owner_scope = 'platform' and institution_id is null)
    or
    (owner_scope = 'institution' and institution_id is not null)
  ),
  add constraint skills_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.skill_packages
  alter column institution_id drop not null,
  add constraint skill_packages_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.skill_package_revisions
  alter column institution_id drop not null;

alter table public.skill_package_files
  alter column institution_id drop not null;

alter table public.skill_package_cleanup_jobs
  alter column institution_id drop not null;

-- Platform-owned packages have no institution_id, so package integrity uses
-- stable object IDs instead of nullable composite tenant keys.
alter table public.skill_packages
  drop constraint if exists skill_packages_skill_id_institution_id_fkey,
  add constraint skill_packages_skill_id_fkey
    foreign key (skill_id) references public.skills(id)
    on delete cascade deferrable initially deferred;

alter table public.skill_package_revisions
  drop constraint if exists skill_package_revisions_package_id_institution_id_fkey,
  add constraint skill_package_revisions_package_id_fkey
    foreign key (package_id) references public.skill_packages(id)
    on delete cascade;

alter table public.skill_package_files
  drop constraint if exists skill_package_files_revision_id_institution_id_fkey,
  add constraint skill_package_files_revision_id_fkey
    foreign key (revision_id) references public.skill_package_revisions(id)
    on delete cascade;

alter table public.skills
  drop constraint if exists skills_package_id_institution_id_fkey,
  drop constraint if exists skills_package_revision_id_package_institution_fkey,
  add constraint skills_package_id_fkey
    foreign key (package_id) references public.skill_packages(id)
    on delete no action deferrable initially deferred,
  add constraint skills_package_revision_id_fkey
    foreign key (package_revision_id) references public.skill_package_revisions(id)
    on delete no action deferrable initially deferred;

alter table public.agent_test_scenarios
  add constraint agent_test_scenarios_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.agent_versions
  add constraint agent_versions_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.sandbox_runs
  add constraint sandbox_runs_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.agent_conversations
  alter column institution_id drop not null,
  add constraint agent_conversations_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.lightrag_document_mappings
  add constraint lightrag_document_mappings_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.web_scrape_configs
  add constraint web_scrape_configs_global_agent_fkey
    foreign key (target_agent_id) references public.agents(id) on delete restrict;

alter table public.skill_evaluation_sessions
  alter column institution_id drop not null,
  add constraint skill_evaluation_sessions_global_agent_fkey
    foreign key (agent_id) references public.agents(id) on delete cascade;

alter table public.audit_events
  alter column institution_id drop not null;

create index skills_platform_live_idx
  on public.skills (publication_status, archived_at, sort_order, id)
  where owner_scope = 'platform';

create index skills_institution_live_idx
  on public.skills (institution_id, publication_status, archived_at, sort_order, id)
  where owner_scope = 'institution';

comment on table public.agents is
  'Exactly one global Agent. Skills provide editable behavior and procedural context.';
comment on column public.skills.owner_scope is
  'Flat registry ownership. Platform and institution Skills are independent packages.';
comment on column public.skills.agent_id is
  'Compatibility pointer to the single global Agent; never a tenant boundary.';

-- The latest commit RPC validates membership correctly, but its historical
-- Agent lookup still compares institution_id. Rewrite only that obsolete
-- predicate so institution admins can commit their flat Skills against the
-- global Agent.
do $$
declare
  commit_definition text;
begin
  select pg_get_functiondef(
    'public.commit_skill_revision(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,jsonb,text,text,jsonb,text)'::regprocedure
  )
  into commit_definition;

  commit_definition := regexp_replace(
    commit_definition,
    'and agent\.institution_id = p_institution_id',
    'and agent.id = ''00000000-0000-4000-8000-000000000001''::uuid',
    'g'
  );
  execute commit_definition;
end;
$$;

create or replace function public.resume_or_create_agent_conversation(
  binding_hash text,
  institution_id uuid,
  agent_id uuid,
  expires_at timestamptz,
  agent_version_id uuid default null
) returns table (
  id uuid,
  version integer,
  session_status text,
  created_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
  v_version integer;
  v_session_status text;
  v_created_at timestamptz;
  v_lock_key bigint;
begin
  if agent_id <> '00000000-0000-4000-8000-000000000001'::uuid then
    raise exception using errcode = '22023', message = 'GLOBAL_AGENT_REQUIRED';
  end if;

  v_lock_key := hashtextextended(binding_hash, 0);
  perform pg_advisory_xact_lock(v_lock_key);

  select c.id, c.version, c.session_status, c.created_at
  into v_id, v_version, v_session_status, v_created_at
  from public.agent_conversations c
  where c.binding_hash = resume_or_create_agent_conversation.binding_hash
    and c.session_status = 'active'
    and c.expires_at > now();

  if v_id is not null then
    return query select v_id, v_version, v_session_status, v_created_at;
    return;
  end if;

  update public.agent_conversations conversation
  set session_status = 'cleanup_pending', updated_at = now()
  where conversation.binding_hash = resume_or_create_agent_conversation.binding_hash
    and conversation.session_status = 'active'
    and conversation.expires_at <= now();

  insert into public.agent_conversations (
    binding_hash,
    institution_id,
    agent_id,
    agent_version_id,
    public_state,
    expires_at,
    session_status
  )
  values (
    resume_or_create_agent_conversation.binding_hash,
    null,
    resume_or_create_agent_conversation.agent_id,
    null,
    'routing',
    resume_or_create_agent_conversation.expires_at,
    'active'
  )
  returning
    agent_conversations.id,
    agent_conversations.version,
    agent_conversations.session_status,
    agent_conversations.created_at
  into v_id, v_version, v_session_status, v_created_at;

  return query select v_id, v_version, v_session_status, v_created_at;
end;
$$;

revoke execute on function public.resume_or_create_agent_conversation(
  text,
  uuid,
  uuid,
  timestamptz,
  uuid
) from public, anon, authenticated;
grant execute on function public.resume_or_create_agent_conversation(
  text,
  uuid,
  uuid,
  timestamptz,
  uuid
) to service_role;
