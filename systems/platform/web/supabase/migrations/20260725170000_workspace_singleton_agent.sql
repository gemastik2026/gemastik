alter table public.agents
  drop constraint agents_name_check;

alter table public.agents
  add constraint agents_name_check
  check (char_length(trim(name)) between 2 and 160);

create temporary table workspace_agent_replacements (
  institution_id uuid primary key,
  replacement_agent_id uuid not null unique
) on commit drop;

insert into workspace_agent_replacements (institution_id, replacement_agent_id)
select
  institution.id,
  (
    substr(digest.hex, 1, 8) || '-' ||
    substr(digest.hex, 9, 4) || '-5' ||
    substr(digest.hex, 14, 3) || '-a' ||
    substr(digest.hex, 18, 3) || '-' ||
    substr(digest.hex, 21, 12)
  )::uuid
from public.institutions institution
cross join lateral (
  select md5('workspace-agent:' || institution.id::text) as hex
) digest
order by institution.id;

insert into public.agents (
  id,
  institution_id,
  name,
  description,
  instructions,
  fallback_message,
  status,
  active_version_id,
  lock_version,
  created_by,
  updated_by
)
select
  replacement.replacement_agent_id,
  institution.id,
  institution.name,
  '',
  '',
  'Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.',
  'draft',
  null,
  1,
  institution.created_by,
  institution.created_by
from public.institutions institution
join workspace_agent_replacements replacement
  on replacement.institution_id = institution.id
order by institution.id;

update public.web_scrape_configs config
set target_agent_id = replacement.replacement_agent_id,
    updated_at = now()
from workspace_agent_replacements replacement
where replacement.institution_id = config.institution_id;

delete from public.agents agent
where not exists (
  select 1
  from workspace_agent_replacements replacement
  where replacement.replacement_agent_id = agent.id
);

alter table public.agents
  add constraint agents_one_per_institution_key
  unique (institution_id);

create or replace function private.create_default_workspace_agent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.agents (
    institution_id,
    name,
    created_by,
    updated_by
  )
  values (new.id, new.name, new.created_by, new.created_by);
  return new;
end;
$$;

revoke all on function private.create_default_workspace_agent() from public, anon, authenticated;

create trigger institutions_create_default_agent
after insert on public.institutions
for each row
execute function private.create_default_workspace_agent();
