create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, nullif(new.raw_user_meta_data ->> 'display_name', ''))
  on conflict (id) do update set email = excluded.email, updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert or update of email on auth.users
  for each row execute function private.handle_new_auth_user();

create or replace function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.global_role = 'platform_admin'
      and p.disabled_at is null
  );
$$;

create or replace function private.is_active_institution_member(target_institution_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.institution_members m
    join public.institutions i on i.id = m.institution_id
    join public.profiles p on p.id = m.user_id
    where m.institution_id = target_institution_id
      and m.user_id = (select auth.uid())
      and m.role = 'institution_admin'
      and m.status = 'active'
      and i.status = 'active'
      and p.disabled_at is null
  );
$$;

revoke execute on function private.handle_new_auth_user() from public, anon, authenticated;
revoke execute on function private.is_platform_admin() from public, anon, authenticated;
revoke execute on function private.is_active_institution_member(uuid) from public, anon, authenticated;

create or replace function private.enforce_exclusive_admin_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'institution_members' then
    if exists (select 1 from public.profiles where id = new.user_id and global_role = 'platform_admin') then
      raise exception 'ADMIN_ROLE_MUST_BE_EXCLUSIVE';
    end if;
  elsif new.global_role = 'platform_admin' and exists (
    select 1 from public.institution_members where user_id = new.id
  ) then
    raise exception 'ADMIN_ROLE_MUST_BE_EXCLUSIVE';
  end if;
  return new;
end;
$$;

create trigger institution_members_exclusive_role
  before insert or update of user_id on public.institution_members
  for each row execute function private.enforce_exclusive_admin_role();
create trigger profiles_exclusive_role
  before update of global_role on public.profiles
  for each row execute function private.enforce_exclusive_admin_role();
revoke execute on function private.enforce_exclusive_admin_role() from public, anon, authenticated;

alter table public.profiles enable row level security;
alter table public.institutions enable row level security;
alter table public.institution_members enable row level security;
alter table public.invitations enable row level security;
alter table public.agents enable row level security;
alter table public.skills enable row level security;
alter table public.skill_fields enable row level security;
alter table public.agent_knowledge_scopes enable row level security;
alter table public.skill_mcp_tools enable row level security;
alter table public.agent_test_scenarios enable row level security;
alter table public.agent_versions enable row level security;
alter table public.knowledge_sources enable row level security;
alter table public.knowledge_source_revisions enable row level security;
alter table public.knowledge_chunks enable row level security;
alter table public.knowledge_jobs enable row level security;
alter table public.mcp_connections enable row level security;
alter table public.mcp_tools enable row level security;
alter table public.sandbox_runs enable row level security;
alter table public.audit_events enable row level security;

grant select on public.profiles, public.institutions, public.institution_members, public.invitations to authenticated;
grant update (display_name) on public.profiles to authenticated;
grant select on public.agents, public.skills, public.skill_fields,
  public.agent_knowledge_scopes, public.skill_mcp_tools, public.agent_test_scenarios,
  public.knowledge_sources, public.agent_versions, public.knowledge_source_revisions,
  public.knowledge_chunks, public.knowledge_jobs, public.mcp_tools,
  public.sandbox_runs, public.audit_events to authenticated;
grant select (
  id, institution_id, name, endpoint, reference_adapter, auth_type, status, health_metadata,
  discovery_revision, last_checked_at, created_by, created_at, updated_at
) on public.mcp_connections to authenticated;

create policy profiles_select_self_or_platform on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or (select private.is_platform_admin()));
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create policy institutions_select_authorized on public.institutions
  for select to authenticated
  using ((select private.is_platform_admin()) or (select private.is_active_institution_member(id)));
create policy members_select_authorized on public.institution_members
  for select to authenticated
  using ((select private.is_platform_admin()) or (select private.is_active_institution_member(institution_id)));
create policy invitations_select_platform on public.invitations
  for select to authenticated
  using ((select private.is_platform_admin()));

create policy agents_tenant_select on public.agents for select to authenticated
  using ((select private.is_active_institution_member(institution_id)));

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'skills', 'skill_fields', 'agent_knowledge_scopes', 'skill_mcp_tools',
    'agent_test_scenarios', 'knowledge_sources', 'agent_versions',
    'knowledge_source_revisions', 'knowledge_chunks', 'knowledge_jobs',
    'mcp_connections', 'mcp_tools', 'sandbox_runs', 'audit_events'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select private.is_active_institution_member(institution_id)))',
      table_name || '_tenant_select',
      table_name
    );
  end loop;
end;
$$;

create policy knowledge_files_tenant_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'knowledge-files'
    and (select private.is_active_institution_member((storage.foldername(name))[1]::uuid))
  );

create policy knowledge_files_tenant_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'knowledge-files'
    and array_length(storage.foldername(name), 1) >= 2
    and (select private.is_active_institution_member((storage.foldername(name))[1]::uuid))
  );

create policy knowledge_files_tenant_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'knowledge-files'
    and (select private.is_active_institution_member((storage.foldername(name))[1]::uuid))
  )
  with check (
    bucket_id = 'knowledge-files'
    and (select private.is_active_institution_member((storage.foldername(name))[1]::uuid))
  );

create policy knowledge_files_tenant_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'knowledge-files'
    and (select private.is_active_institution_member((storage.foldername(name))[1]::uuid))
  );

create or replace function public.accept_invitation(invitation_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  invitation public.invitations%rowtype;
  caller_email extensions.citext;
begin
  if (select auth.uid()) is null then raise exception 'authentication required'; end if;
  select email::extensions.citext into caller_email from auth.users where id = (select auth.uid());
  select * into invitation from public.invitations where id = invitation_id for update;
  if invitation.id is null or invitation.status <> 'pending' then raise exception 'invitation unavailable'; end if;
  if invitation.expires_at <= now() then
    update public.invitations set status = 'expired', updated_at = now() where id = invitation.id;
    raise exception 'invitation expired';
  end if;
  if invitation.email <> caller_email then raise exception 'invitation email mismatch'; end if;
  insert into public.institution_members (institution_id, user_id)
  values (invitation.institution_id, (select auth.uid()))
  on conflict (institution_id, user_id) do update set status = 'active', updated_at = now();
  update public.invitations
    set status = 'accepted', accepted_by = (select auth.uid()), accepted_at = now(), updated_at = now()
    where id = invitation.id;
  return invitation.institution_id;
end;
$$;

create or replace function public.claim_knowledge_job(worker_id text, lease_seconds integer default 60)
returns setof public.knowledge_jobs
language sql
security definer
set search_path = ''
as $$
  with claimed as (
  update public.knowledge_jobs j
  set status = 'processing',
      attempt = j.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      started_at = coalesce(j.started_at, now()),
      error = null
  where j.id = (
    select candidate.id
    from public.knowledge_jobs candidate
    join public.institutions i on i.id = candidate.institution_id
    where candidate.attempt < 3
      and candidate.available_at <= now()
      and i.status = 'active'
      and (
        candidate.status = 'pending'
        or (candidate.status = 'processing' and candidate.lease_expires_at < now())
      )
    order by candidate.created_at
    for update of candidate skip locked
    limit 1
  )
  returning j.*
  ), marked_revision as (
    update public.knowledge_source_revisions r
      set status = 'processing', error = null
      from claimed c
      where r.id = c.revision_id and r.institution_id = c.institution_id
      returning r.id
  ), marked_source as (
    update public.knowledge_sources s
      set status = 'processing', last_error = null, updated_at = now()
      from claimed c
      where s.id = c.source_id and s.institution_id = c.institution_id
      returning s.id
  )
  select * from claimed;
$$;

create or replace function public.complete_knowledge_job(job_id uuid, worker_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.knowledge_jobs%rowtype;
  count_chunks integer;
begin
  select * into job from public.knowledge_jobs where id = job_id for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id
    or job.lease_expires_at <= now() then raise exception 'invalid or expired lease'; end if;
  select count(*) into count_chunks from public.knowledge_chunks
    where institution_id = job.institution_id and source_id = job.source_id and revision_id = job.revision_id;
  if count_chunks = 0 then raise exception 'revision has no chunks'; end if;
  update public.knowledge_source_revisions
    set status = 'ready', chunk_count = count_chunks, activated_at = now(), error = null
    where id = job.revision_id and source_id = job.source_id and institution_id = job.institution_id;
  update public.knowledge_sources
    set status = 'ready', active_revision_id = job.revision_id, last_error = null, updated_at = now()
    where id = job.source_id and institution_id = job.institution_id;
  update public.knowledge_jobs
    set status = 'completed', progress = 100, completed_at = now(), lease_owner = null, lease_expires_at = null
    where id = job.id;
end;
$$;

create or replace function public.fail_knowledge_job(
  job_id uuid,
  worker_id text,
  failure jsonb,
  retryable boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare job public.knowledge_jobs%rowtype;
begin
  select * into job from public.knowledge_jobs where id = job_id for update;
  if job.id is null or job.status <> 'processing' or job.lease_owner <> worker_id
    then raise exception 'invalid lease'; end if;
  if retryable and job.attempt < 3 then
    update public.knowledge_jobs set status = 'pending', progress = 0,
      available_at = now() + make_interval(secs => (2 ^ job.attempt)::integer * 10),
      lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
  else
    update public.knowledge_jobs set status = 'failed', completed_at = now(),
      lease_owner = null, lease_expires_at = null, error = failure where id = job.id;
    update public.knowledge_source_revisions set status = 'failed', error = failure where id = job.revision_id;
    update public.knowledge_sources set
      status = case when active_revision_id is null then 'failed'::public.processing_status else 'ready'::public.processing_status end,
      last_error = failure, updated_at = now() where id = job.source_id;
  end if;
end;
$$;

revoke all on function public.accept_invitation(uuid) from public, anon;
grant execute on function public.accept_invitation(uuid) to authenticated;
revoke all on function public.claim_knowledge_job(text, integer) from public, anon, authenticated;
revoke all on function public.complete_knowledge_job(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_knowledge_job(uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.claim_knowledge_job(text, integer) to service_role;
grant execute on function public.complete_knowledge_job(uuid, text) to service_role;
grant execute on function public.fail_knowledge_job(uuid, text, jsonb, boolean) to service_role;

create or replace function public.match_knowledge_chunks(
  target_institution_id uuid,
  target_agent_id uuid,
  target_skill_id uuid,
  query_embedding extensions.vector(768),
  similarity_threshold double precision default 0.55,
  result_limit integer default 6
)
returns table (
  chunk_id uuid,
  source_id uuid,
  source_title text,
  content text,
  location jsonb,
  similarity double precision
)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.source_id, s.title, c.content, c.location,
    (1 - (c.embedding OPERATOR(extensions.<=>) query_embedding))::double precision as similarity
  from public.knowledge_chunks c
  join public.knowledge_sources s
    on s.id = c.source_id and s.institution_id = c.institution_id
  join public.agent_knowledge_scopes scope
    on scope.source_id = s.id and scope.institution_id = s.institution_id
  where c.institution_id = target_institution_id
    and scope.agent_id = target_agent_id
    and (scope.skill_id is null or scope.skill_id = target_skill_id)
    and s.is_active
    and s.status = 'ready'
    and c.revision_id = s.active_revision_id
    and 1 - (c.embedding OPERATOR(extensions.<=>) query_embedding) >= similarity_threshold
  order by c.embedding OPERATOR(extensions.<=>) query_embedding
  limit least(greatest(result_limit, 1), 6);
$$;

revoke all on function public.match_knowledge_chunks(uuid, uuid, uuid, extensions.vector, double precision, integer)
  from public, anon, authenticated;
grant execute on function public.match_knowledge_chunks(uuid, uuid, uuid, extensions.vector, double precision, integer)
  to service_role;
