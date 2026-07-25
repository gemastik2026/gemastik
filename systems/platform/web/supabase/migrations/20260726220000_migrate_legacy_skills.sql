-- 1. Enable pgcrypto for SHA-256 digest
create extension if not exists pgcrypto with schema extensions;

-- 2. Generate SKILL.md content, create packages, revisions, files for legacy skills
do $$
declare
  skill_rec record;
  skill_md text;
  skill_checksum text;
  new_package_id uuid;
  new_revision_id uuid;
  new_file_id uuid;
  storage_prefix text;
begin
  for skill_rec in
    select s.*, a.institution_id, a.id as agent_id, a.updated_by
    from public.skills s
    join public.agents a on a.id = s.agent_id
    where s.package_revision_id is null
  loop
    -- Build SKILL.md frontmatter + body
    skill_md := '---' || E'\n'
      || 'name: ' || coalesce(trim(skill_rec.name), 'skill-legacy') || E'\n'
      || 'description: ' || coalesce(trim(skill_rec.description), '') || E'\n'
      || '---' || E'\n'
      || coalesce(skill_rec.instructions, '');

    skill_checksum := encode(digest(skill_md, 'sha256'), 'hex');

    new_package_id := gen_random_uuid();
    new_revision_id := gen_random_uuid();
    new_file_id := gen_random_uuid();

    -- Insert skill_packages row
    insert into public.skill_packages
      (id, institution_id, agent_id, skill_id, active_revision_id, created_by, updated_by)
    values
      (new_package_id, skill_rec.institution_id, skill_rec.agent_id, skill_rec.id,
       new_revision_id, skill_rec.updated_by, skill_rec.updated_by);

    -- Insert skill_package_revisions row
    insert into public.skill_package_revisions
      (id, institution_id, package_id, source, root_checksum, entrypoint,
       spec_flavor, validation_status, warnings, model_name, created_by)
    values
      (new_revision_id, skill_rec.institution_id, new_package_id, 'migration',
       skill_checksum, 'SKILL.md', null, 'valid', '[]'::jsonb, null,
       skill_rec.updated_by);

    -- Insert skill_package_files row
    -- storage_key follows the standard pattern: skill-packages/{inst}/{agent}/{skill}/{revision}/{file_id}
    storage_prefix := 'skill-packages/'
      || skill_rec.institution_id || '/'
      || skill_rec.agent_id || '/'
      || skill_rec.id || '/'
      || new_revision_id || '/'
      || new_file_id;

    insert into public.skill_package_files
      (id, institution_id, revision_id, path, storage_key, mime_type, byte_size, checksum, is_text)
    values
      (new_file_id, skill_rec.institution_id, new_revision_id, 'SKILL.md',
       storage_prefix, 'text/markdown',
       octet_length(skill_md), skill_checksum, true);

    -- Update skills table with package references
    update public.skills
    set package_id = new_package_id,
        package_revision_id = new_revision_id,
        package_root_checksum = skill_checksum
    where id = skill_rec.id;
  end loop;
end $$;

-- 3. Assert no skills with null package_revision_id remain
do $$
declare
  null_count integer;
begin
  select count(*) into null_count
  from public.skills
  where package_revision_id is null;

  if null_count > 0 then
    raise exception 'Migration incomplete: % skill(s) still have null package_revision_id', null_count;
  end if;
end $$;

-- 4. Enforce NOT NULL constraint
alter table public.skills alter column package_revision_id set not null;
