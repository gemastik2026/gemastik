alter table public.skills
  add column if not exists runtime_metadata jsonb not null default '{}'::jsonb;

alter table public.skills
  drop constraint if exists skills_runtime_metadata_object;

alter table public.skills
  add constraint skills_runtime_metadata_object
  check (jsonb_typeof(runtime_metadata) = 'object');
