alter table public.skills drop constraint if exists skills_name_check;
alter table public.skills add constraint skills_name_check check (char_length(trim(name)) between 1 and 120);

alter table public.skills add column package_id uuid;
alter table public.skills add column package_revision_id uuid;
alter table public.skills add column package_root_checksum text;

create table public.skill_packages (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  skill_id uuid not null,
  active_revision_id uuid,
  created_by uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (skill_id, institution_id),
  foreign key (agent_id, institution_id) references public.agents(id, institution_id) on delete cascade,
  foreign key (skill_id, institution_id) references public.skills(id, institution_id) on delete cascade
);

create table public.skill_package_revisions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  package_id uuid not null,
  source text not null check (source in ('upload', 'api', 'migration')),
  root_checksum text not null,
  entrypoint text not null check (entrypoint = 'SKILL.md'),
  spec_flavor text check (spec_flavor in ('agent-skills-kit', 'gemini-cli', 'claude-code') or spec_flavor is null),
  validation_status text not null default 'pending' check (validation_status in ('pending', 'valid', 'invalid')),
  warnings jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  model_name text,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (package_id, root_checksum),
  foreign key (package_id, institution_id) references public.skill_packages(id, institution_id) on delete cascade
);

create table public.skill_package_files (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  revision_id uuid not null,
  path text not null,
  storage_key text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  checksum text not null,
  is_text boolean not null default false,
  created_at timestamptz not null default now(),
  unique (id, institution_id),
  unique (revision_id, path),
  foreign key (revision_id, institution_id) references public.skill_package_revisions(id, institution_id) on delete cascade
);

create table public.skill_package_uploads (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  agent_id uuid not null,
  skill_id uuid,
  revision_id uuid,
  actor_id uuid not null references public.profiles(id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (id, institution_id),
  foreign key (agent_id, institution_id) references public.agents(id, institution_id) on delete cascade
);

create table public.skill_package_upload_files (
  id uuid primary key default gen_random_uuid(),
  upload_id uuid not null,
  path text not null,
  storage_key text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  checksum text not null,
  is_text boolean not null default false,
  created_at timestamptz not null default now(),
  unique (upload_id, path),
  foreign key (upload_id) references public.skill_package_uploads(id) on delete cascade
);

create table public.skill_package_cleanup_jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references public.institutions(id) on delete cascade,
  actor_id uuid not null references public.profiles(id),
  reason text not null,
  object_keys jsonb not null default '[]'::jsonb check (jsonb_typeof(object_keys) = 'array'),
  available_at timestamptz not null default now(),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_error text,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

create index skill_packages_agent_idx on public.skill_packages (agent_id, institution_id);
create index skill_packages_skill_idx on public.skill_packages (skill_id, institution_id);
create index skill_package_revisions_package_idx on public.skill_package_revisions (package_id, created_at desc);
create index skill_package_files_revision_idx on public.skill_package_files (revision_id, path);
create index skill_package_uploads_actor_idx on public.skill_package_uploads (actor_id, expires_at);
create index skill_package_upload_files_upload_idx on public.skill_package_upload_files (upload_id);
create index skill_package_cleanup_jobs_claim_idx on public.skill_package_cleanup_jobs (available_at, completed_at)
  where completed_at is null;

alter table public.skill_packages enable row level security;
alter table public.skill_package_revisions enable row level security;
alter table public.skill_package_files enable row level security;
alter table public.skill_package_uploads enable row level security;
alter table public.skill_package_upload_files enable row level security;
alter table public.skill_package_cleanup_jobs enable row level security;

revoke all on all tables in schema public from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('skill-packages', 'skill-packages', false, 52428800, null)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.commit_skill_package_revision(
  actor_id uuid,
  target_institution_id uuid,
  expected_lock_version integer,
  target_agent_id uuid,
  upload_id uuid,
  skill_name text,
  skill_description text default ''
)
returns table (skill_id uuid, package_id uuid, revision_id uuid, lock_version integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_lock_version integer;
  result_skill_id uuid;
  result_package_id uuid;
  result_revision_id uuid;
  upload_record public.skill_package_uploads%rowtype;
  existing_skill_id uuid;
  existing_package_id uuid;
  root_checksum_val text;
  file_count integer;
begin
  if not exists (
    select 1 from public.institution_members membership
    join public.institutions institution on institution.id = membership.institution_id
    join public.profiles actor on actor.id = membership.user_id
    where membership.institution_id = target_institution_id
      and membership.user_id = actor_id
      and membership.role = 'institution_admin'
      and membership.status = 'active'
      and institution.status = 'active'
      and actor.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  update public.agents agent
  set updated_by = actor_id,
      updated_at = now(),
      lock_version = agent.lock_version + 1
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
    and agent.lock_version = expected_lock_version
  returning agent.lock_version into updated_lock_version;

  if updated_lock_version is null then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  select * into upload_record
  from public.skill_package_uploads
  where id = upload_id and institution_id = target_institution_id and agent_id = target_agent_id;

  if upload_record.id is null then
    raise exception using errcode = '42501', message = 'UPLOAD_NOT_FOUND';
  end if;

  if upload_record.expires_at < now() then
    raise exception using errcode = '42501', message = 'UPLOAD_EXPIRED';
  end if;

  if upload_record.skill_id is not null then
    existing_skill_id := upload_record.skill_id;
    select sp.id into existing_package_id
    from public.skill_packages sp
    where sp.skill_id = existing_skill_id and sp.institution_id = target_institution_id;
  end if;

  select count(*)
  into file_count
  from public.skill_package_upload_files
  where upload_id = upload_id;

  if file_count = 0 then
    raise exception using errcode = '42501', message = 'UPLOAD_EMPTY';
  end if;

  select checksum into root_checksum_val
  from public.skill_package_upload_files
  where upload_id = upload_id and path = 'SKILL.md'
  limit 1;

  if root_checksum_val is null then
    raise exception using errcode = '42501', message = 'SKILL_MD_REQUIRED';
  end if;

  if coalesce(existing_skill_id, gen_random_uuid()) is not null then
    insert into public.skills (id, institution_id, agent_id, name, description, instructions, is_active, sort_order, package_root_checksum)
    values (
      coalesce(existing_skill_id, gen_random_uuid()),
      target_institution_id,
      target_agent_id,
      skill_name,
      skill_description,
      '',
      true,
      0,
      root_checksum_val
    )
    on conflict (id) do update set
      name = excluded.name,
      description = excluded.description,
      updated_at = now(),
      package_root_checksum = coalesce(excluded.package_root_checksum, skills.package_root_checksum)
    returning id into result_skill_id;
  end if;

  if existing_package_id is not null then
    result_package_id := existing_package_id;
    update public.skill_packages set
      agent_id = target_agent_id,
      skill_id = result_skill_id,
      updated_by = actor_id,
      updated_at = now()
    where id = existing_package_id and institution_id = target_institution_id;
  else
    insert into public.skill_packages (institution_id, agent_id, skill_id, created_by, updated_by)
    values (target_institution_id, target_agent_id, result_skill_id, actor_id, actor_id)
    returning id into result_package_id;
  end if;

  insert into public.skill_package_revisions (
    institution_id, package_id, source, root_checksum, entrypoint, validation_status, created_by
  ) values (
    target_institution_id, result_package_id, 'upload', root_checksum_val, 'SKILL.md', 'pending', actor_id
  ) returning id into result_revision_id;

  insert into public.skill_package_files (institution_id, revision_id, path, storage_key, mime_type, byte_size, checksum, is_text)
  select
    target_institution_id,
    result_revision_id,
    uf.path,
    uf.storage_key,
    uf.mime_type,
    uf.byte_size,
    uf.checksum,
    uf.is_text
  from public.skill_package_upload_files uf
  where uf.upload_id = upload_id;

  update public.skill_packages
  set active_revision_id = result_revision_id,
      updated_by = actor_id,
      updated_at = now()
  where id = result_package_id and institution_id = target_institution_id;

  update public.skills
  set package_id = result_package_id,
      package_revision_id = result_revision_id,
      updated_at = now()
  where id = result_skill_id and institution_id = target_institution_id;

  delete from public.skill_package_upload_files where upload_id = upload_id;
  delete from public.skill_package_uploads where id = upload_id;

  insert into public.audit_events (institution_id, actor_id, action, object_type, object_id, result, metadata)
  values (
    target_institution_id, actor_id, 'skill_package.committed', 'skill_package',
    result_package_id::text, 'success',
    jsonb_build_object(
      'skillId', result_skill_id,
      'revisionId', result_revision_id,
      'lockVersion', updated_lock_version,
      'fileCount', file_count
    )
  );

  return query select result_skill_id, result_package_id, result_revision_id, updated_lock_version;
end;
$$;

revoke all on function public.commit_skill_package_revision(uuid, uuid, integer, uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.commit_skill_package_revision(uuid, uuid, integer, uuid, uuid, text, text)
  to service_role;

create or replace function public.save_agent_draft(
  actor_id uuid,
  target_institution_id uuid,
  expected_lock_version integer,
  draft jsonb
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_agent_id uuid := (draft ->> 'id')::uuid;
  updated_lock_version integer;
  skill_draft jsonb;
  field_draft jsonb;
  scope_draft jsonb;
  tool_draft jsonb;
  scenario_draft jsonb;
  inserted_skill_id uuid;
  draft_skill_ids uuid[];
begin
  if not exists (
    select 1
    from public.institution_members membership
    join public.institutions institution on institution.id = membership.institution_id
    join public.profiles actor on actor.id = membership.user_id
    where membership.institution_id = target_institution_id
      and membership.user_id = actor_id
      and membership.role = 'institution_admin'
      and membership.status = 'active'
      and institution.status = 'active'
      and actor.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  update public.agents agent
  set name = draft ->> 'name',
      description = draft ->> 'description',
      instructions = draft ->> 'instructions',
      fallback_message = draft ->> 'fallbackMessage',
      status = 'draft'::public.agent_status,
      updated_by = actor_id,
      updated_at = now(),
      lock_version = agent.lock_version + 1
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
    and agent.lock_version = expected_lock_version
  returning agent.lock_version into updated_lock_version;

  if updated_lock_version is null then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  select array_agg((value ->> 'id')::uuid)
  into draft_skill_ids
  from jsonb_array_elements(draft -> 'skills');

  insert into public.skill_package_cleanup_jobs (institution_id, actor_id, reason, object_keys)
  select target_institution_id, actor_id, 'skill_removed_from_draft',
    jsonb_build_array(coalesce(s.package_root_checksum, s.id::text))
  from public.skills s
  where s.agent_id = target_agent_id
    and s.institution_id = target_institution_id
    and s.id not in (select unnest(draft_skill_ids))
    and s.package_id is not null;

  delete from public.agent_knowledge_scopes
  where agent_id = target_agent_id and institution_id = target_institution_id;

  delete from public.agent_test_scenarios
  where agent_id = target_agent_id and institution_id = target_institution_id;

  for skill_draft in select value from jsonb_array_elements(draft -> 'skills') loop
    inserted_skill_id := (skill_draft ->> 'id')::uuid;

    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions, is_active, sort_order,
      package_id, package_revision_id, package_root_checksum
    ) values (
      inserted_skill_id,
      target_institution_id,
      target_agent_id,
      skill_draft ->> 'name',
      skill_draft ->> 'description',
      skill_draft ->> 'instructions',
      coalesce((skill_draft ->> 'active')::boolean, true),
      coalesce((skill_draft ->> 'sortOrder')::integer, 0),
      (skill_draft ->> 'packageId')::uuid,
      (skill_draft ->> 'packageRevisionId')::uuid,
      skill_draft ->> 'packageRootChecksum'
    )
    on conflict (id) do update set
      name = excluded.name,
      description = excluded.description,
      instructions = excluded.instructions,
      is_active = excluded.is_active,
      sort_order = excluded.sort_order,
      updated_at = now(),
      package_id = coalesce(excluded.package_id, skills.package_id),
      package_revision_id = coalesce(excluded.package_revision_id, skills.package_revision_id),
      package_root_checksum = coalesce(excluded.package_root_checksum, skills.package_root_checksum);

    delete from public.skill_fields
    where skill_id = inserted_skill_id and institution_id = target_institution_id;

    for field_draft in select value from jsonb_array_elements(skill_draft -> 'fields') loop
      insert into public.skill_fields (
        id, institution_id, skill_id, field_key, label, field_type, is_required, sort_order, validation
      ) values (
        (field_draft ->> 'id')::uuid,
        target_institution_id,
        inserted_skill_id,
        field_draft ->> 'fieldKey',
        field_draft ->> 'label',
        field_draft ->> 'fieldType',
        (field_draft ->> 'required')::boolean,
        (field_draft ->> 'sortOrder')::integer,
        coalesce(field_draft -> 'validation', '{}'::jsonb)
      );
    end loop;

    for scope_draft in select value from jsonb_array_elements(skill_draft -> 'knowledge') loop
      insert into public.agent_knowledge_scopes (
        institution_id, agent_id, skill_id, source_id, is_required
      ) values (
        target_institution_id,
        target_agent_id,
        inserted_skill_id,
        (scope_draft ->> 'sourceId')::uuid,
        (scope_draft ->> 'required')::boolean
      );
    end loop;

    delete from public.skill_mcp_tools
    where skill_id = inserted_skill_id and institution_id = target_institution_id;

    for tool_draft in select value from jsonb_array_elements(skill_draft -> 'tools') loop
      insert into public.skill_mcp_tools (
        institution_id, skill_id, tool_id, is_required, is_mutation, requires_confirmation
      ) values (
        target_institution_id,
        inserted_skill_id,
        (tool_draft ->> 'toolId')::uuid,
        (tool_draft ->> 'required')::boolean,
        (tool_draft ->> 'mutation')::boolean,
        (tool_draft ->> 'requiresConfirmation')::boolean
      );
    end loop;
  end loop;

  delete from public.skills
  where agent_id = target_agent_id and institution_id = target_institution_id
    and id not in (select unnest(draft_skill_ids));

  for scope_draft in select value from jsonb_array_elements(draft -> 'agentKnowledge') loop
    insert into public.agent_knowledge_scopes (
      institution_id, agent_id, skill_id, source_id, is_required
    ) values (
      target_institution_id,
      target_agent_id,
      null,
      (scope_draft ->> 'sourceId')::uuid,
      (scope_draft ->> 'required')::boolean
    );
  end loop;

  for scenario_draft in select value from jsonb_array_elements(draft -> 'scenarios') loop
    insert into public.agent_test_scenarios (
      id, institution_id, agent_id, name, input, is_required, assertions
    ) values (
      (scenario_draft ->> 'id')::uuid,
      target_institution_id,
      target_agent_id,
      scenario_draft ->> 'name',
      scenario_draft ->> 'input',
      (scenario_draft ->> 'required')::boolean,
      scenario_draft -> 'assertions'
    );
  end loop;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id,
    actor_id,
    'agent.draft_saved',
    'agent',
    target_agent_id::text,
    'success',
    jsonb_build_object('lockVersion', updated_lock_version)
  );

  return updated_lock_version;
end;
$$;

revoke all on function public.save_agent_draft(uuid, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_agent_draft(uuid, uuid, integer, jsonb)
  to service_role;

create or replace function public.duplicate_skill_with_package(
  actor_id uuid,
  target_institution_id uuid,
  expected_lock_version integer,
  target_agent_id uuid,
  source_skill_id uuid,
  new_skill_name text
)
returns table (skill_id uuid, package_id uuid, revision_id uuid, lock_version integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_lock_version integer;
  source_skill public.skills%rowtype;
  source_package public.skill_packages%rowtype;
  source_revision public.skill_package_revisions%rowtype;
  new_skill_id uuid;
  new_package_id uuid;
  new_revision_id uuid;
begin
  if not exists (
    select 1 from public.institution_members membership
    join public.institutions institution on institution.id = membership.institution_id
    join public.profiles actor on actor.id = membership.user_id
    where membership.institution_id = target_institution_id
      and membership.user_id = actor_id
      and membership.role = 'institution_admin'
      and membership.status = 'active'
      and institution.status = 'active'
      and actor.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  update public.agents agent
  set updated_by = actor_id,
      updated_at = now(),
      lock_version = agent.lock_version + 1
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
    and agent.lock_version = expected_lock_version
  returning agent.lock_version into updated_lock_version;

  if updated_lock_version is null then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  select * into source_skill
  from public.skills
  where id = source_skill_id and institution_id = target_institution_id;

  if source_skill.id is null then
    raise exception using errcode = '42501', message = 'SKILL_NOT_FOUND';
  end if;

  if source_skill.package_id is null then
    raise exception using errcode = '42501', message = 'SKILL_HAS_NO_PACKAGE';
  end if;

  select * into source_package
  from public.skill_packages
  where id = source_skill.package_id and institution_id = target_institution_id;

  if source_package.id is null then
    raise exception using errcode = '42501', message = 'PACKAGE_NOT_FOUND';
  end if;

  select * into source_revision
  from public.skill_package_revisions
  where id = source_package.active_revision_id and institution_id = target_institution_id;

  if source_revision.id is null then
    raise exception using errcode = '42501', message = 'REVISION_NOT_FOUND';
  end if;

  new_skill_id := gen_random_uuid();
  new_package_id := gen_random_uuid();
  new_revision_id := gen_random_uuid();

  insert into public.skills (id, institution_id, agent_id, name, description, instructions, is_active, sort_order, package_root_checksum)
  values (
    new_skill_id, target_institution_id, target_agent_id,
    new_skill_name, source_skill.description, source_skill.instructions,
    true, 0, source_revision.root_checksum
  );

  insert into public.skill_packages (id, institution_id, agent_id, skill_id, active_revision_id, created_by, updated_by)
  values (new_package_id, target_institution_id, target_agent_id, new_skill_id, new_revision_id, actor_id, actor_id);

  insert into public.skill_package_revisions (id, institution_id, package_id, source, root_checksum, entrypoint, validation_status, created_by)
  values (
    new_revision_id, target_institution_id, new_package_id,
    source_revision.source, source_revision.root_checksum, source_revision.entrypoint,
    source_revision.validation_status, actor_id
  );

  insert into public.skill_package_files (institution_id, revision_id, path, storage_key, mime_type, byte_size, checksum, is_text)
  select target_institution_id, new_revision_id, path, storage_key, mime_type, byte_size, checksum, is_text
  from public.skill_package_files
  where revision_id = source_revision.id and institution_id = target_institution_id;

  update public.skills
  set package_id = new_package_id,
      package_revision_id = new_revision_id,
      updated_at = now()
  where id = new_skill_id and institution_id = target_institution_id;

  insert into public.audit_events (institution_id, actor_id, action, object_type, object_id, result, metadata)
  values (
    target_institution_id, actor_id, 'skill_package.duplicated', 'skill_package',
    new_package_id::text, 'success',
    jsonb_build_object('sourceSkillId', source_skill_id, 'sourcePackageId', source_package.id, 'lockVersion', updated_lock_version)
  );

  return query select new_skill_id, new_package_id, new_revision_id, updated_lock_version;
end;
$$;

revoke all on function public.duplicate_skill_with_package(uuid, uuid, integer, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.duplicate_skill_with_package(uuid, uuid, integer, uuid, uuid, text)
  to service_role;

create or replace function public.replace_skill_package_upload_files(
  target_upload_id uuid,
  files jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  file_item jsonb;
begin
  if jsonb_typeof(files) <> 'array' then
    raise exception using errcode = '42501', message = 'FILES_MUST_BE_ARRAY';
  end if;

  if not exists (select 1 from public.skill_package_uploads where id = target_upload_id) then
    raise exception using errcode = '42501', message = 'UPLOAD_NOT_FOUND';
  end if;

  delete from public.skill_package_upload_files where upload_id = target_upload_id;

  for file_item in select value from jsonb_array_elements(files) loop
    if jsonb_typeof(file_item) <> 'object' then
      continue;
    end if;
    insert into public.skill_package_upload_files (
      upload_id, path, storage_key, mime_type, byte_size, checksum, is_text
    ) values (
      target_upload_id,
      file_item ->> 'path',
      file_item ->> 'storageKey',
      file_item ->> 'mimeType',
      (file_item ->> 'byteSize')::bigint,
      file_item ->> 'checksum',
      coalesce((file_item ->> 'isText')::boolean, false)
    );
  end loop;
end;
$$;

revoke all on function public.replace_skill_package_upload_files(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.replace_skill_package_upload_files(uuid, jsonb)
  to service_role;

create or replace function public.claim_skill_package_cleanup_jobs(max_count integer default 10)
returns setof public.skill_package_cleanup_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_job public.skill_package_cleanup_jobs%rowtype;
begin
  for claimed_job in
    select *
    from public.skill_package_cleanup_jobs
    where completed_at is null
      and available_at <= now()
      and attempt_count < 5
    order by available_at
    limit max_count
    for update skip locked
  loop
    update public.skill_package_cleanup_jobs
    set attempt_count = claimed_job.attempt_count + 1,
        last_error = null
    where id = claimed_job.id;
    return next claimed_job;
  end loop;
end;
$$;

revoke all on function public.claim_skill_package_cleanup_jobs(integer)
  from public, anon, authenticated;
grant execute on function public.claim_skill_package_cleanup_jobs(integer)
  to service_role;

create or replace function public.cleanup_expired_skill_package_uploads()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  cleaned_count integer;
begin
  with expired as (
    delete from public.skill_package_uploads
    where expires_at < now()
    returning id
  )
  select count(*) into cleaned_count from expired;

  return cleaned_count;
end;
$$;

revoke all on function public.cleanup_expired_skill_package_uploads()
  from public, anon, authenticated;
grant execute on function public.cleanup_expired_skill_package_uploads()
  to service_role;
