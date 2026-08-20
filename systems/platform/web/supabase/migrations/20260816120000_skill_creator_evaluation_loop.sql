-- Publish the quality-loop workflow used by Skill Creator.
-- The loop is logically unbounded; each browser boundary remains cancellable
-- and bounded by the Agents SDK operation turn budget.

create or replace function private.seed_skill_creator_workflow()
returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_actor_id uuid;
  v_skill_id uuid;
  v_package_id uuid;
  v_revision_id constant uuid := '00000000-0000-4000-8000-0000000000d5';
  v_file_id constant uuid := '00000000-0000-4000-8000-0000000000d6';
  v_name constant text := 'system-internal-skill-creator-workflow-20260816';
  v_description constant text := 'Controls the Skill Creator quality loop and admin-friendly handoff.';
  v_instructions constant text := $workflow$
You coordinate creation and revision of one Agent Skill package for the admin.

Use only the fixed tools exposed by the application: ask_admin, exec_shell,
search_knowledge, call_read_only_mcp, define_test_cases, run_validation,
run_behavioral_evaluation, and report_ready. Never save, publish, archive,
restore, duplicate, or delete a Skill, and never request credentials or hidden
reasoning.

Work in an unbounded quality loop. After each promoted edit, define the current
behavioral cases, run validation, and run isolated behavioral evaluation against
the baseline. If validation or a case fails, repair the package with exec_shell
and repeat. Keep going across automatic continuation boundaries until every
current case passes and the server has fresh evidence. Call report_ready only
after the server gates pass; its summary is for a nontechnical admin and must
not include tool JSON.
$workflow$;
  v_markdown text;
  v_bytes bytea;
  v_file_checksum text;
  v_root_checksum text;
  v_exists boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('skill_creator_workflow', 0));

  select skill.id, skill.package_id
    into v_skill_id, v_package_id
  from public.skills skill
  where skill.system_role = 'skill_creator_workflow'
    and skill.owner_scope = 'platform'
    and skill.institution_id is null
  for update;

  select profile.id into v_actor_id
  from public.profiles profile
  where profile.global_role = 'platform_admin'
    and profile.disabled_at is null
  order by profile.created_at, profile.id
  limit 1;

  if v_actor_id is null or v_package_id is null then
    return;
  end if;

  v_markdown := format(E'---\nname: %s\ndescription: %s\n---\n%s\n', v_name, v_description, v_instructions);
  v_bytes := pg_catalog.convert_to(v_markdown, 'UTF8');
  v_file_checksum := encode(extensions.digest(v_bytes, 'sha256'), 'hex');
  v_root_checksum := encode(extensions.digest(
    pg_catalog.convert_to('SKILL.md', 'UTF8') || decode('00', 'hex')
      || pg_catalog.convert_to(v_file_checksum, 'UTF8') || decode('00', 'hex')
      || pg_catalog.convert_to(octet_length(v_bytes)::text, 'UTF8')
      || pg_catalog.convert_to(E'\n', 'UTF8'), 'sha256'), 'hex');

  select exists (
    select 1 from public.skill_package_revisions revision
    where revision.id = v_revision_id and revision.package_id = v_package_id
  ) into v_exists;

  if not v_exists then
    insert into public.skill_package_revisions (
      id, institution_id, package_id, source, root_checksum, entrypoint,
      spec_flavor, validation_status, warnings, model_name, created_by
    ) values (
      v_revision_id, null, v_package_id, 'migration', v_root_checksum,
      'SKILL.md', 'generic', 'valid', '[]'::jsonb, null, v_actor_id
    );

    insert into public.skill_package_files (
      id, institution_id, revision_id, path, storage_key, mime_type,
      byte_size, checksum, is_text
    ) values (
      v_file_id, null, v_revision_id, 'SKILL.md',
      'inline+base64:' || replace(encode(v_bytes, 'base64'), E'\n', ''),
      'text/markdown', octet_length(v_bytes), v_file_checksum, true
    );
  end if;

  update public.skill_packages
    set active_revision_id = v_revision_id, updated_by = v_actor_id, updated_at = now()
  where id = v_package_id;

  update public.skills
    set package_revision_id = v_revision_id,
        package_root_checksum = v_root_checksum,
        name = v_name,
        description = v_description,
        instructions = v_instructions,
        publication_status = 'published',
        archived_at = null,
        updated_at = now()
  where id = v_skill_id;

  if not v_exists then
    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      null, v_actor_id, 'skill.creator_quality_loop_revision_forced', 'skill',
      v_skill_id::text, 'success',
      jsonb_build_object('system_role', 'skill_creator_workflow', 'revision_id', v_revision_id)
    );
  end if;
end;
$body$;

revoke all on function private.seed_skill_creator_workflow() from public, anon, authenticated;

select private.seed_skill_creator_workflow();
