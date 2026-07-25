create table if not exists public.skill_evaluation_sessions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  skill_revision_id uuid not null,
  state text not null default 'created',
  callback_token text not null,
  callback_secret text not null,
  mcp_confirmation_secret text not null,
  classification_revision integer not null default 0,
  workspace_key text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists idx_sessions_institution on public.skill_evaluation_sessions(institution_id);
create index if not exists idx_sessions_state on public.skill_evaluation_sessions(state);
create index if not exists idx_sessions_expires on public.skill_evaluation_sessions(expires_at);

alter table public.skill_evaluation_sessions enable row level security;

create policy "institution_admin_select"
  on public.skill_evaluation_sessions for select
  using (
    institution_id = (select (auth.jwt() ->> 'institution_id')::uuid)
    and auth.has_institution_role('institution_admin')
  );

create policy "service_role_all"
  on public.skill_evaluation_sessions for all
  to service_role
  using (true)
  with check (true);

grant select on public.skill_evaluation_sessions to authenticated;
grant all on public.skill_evaluation_sessions to service_role;
