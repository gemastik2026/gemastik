-- public.skills has never carried an updated_by column (its audit trail lives in
-- public.audit_events), but archive_skill/restore_skill still assigned it. Every
-- archive or restore therefore failed with "column updated_by does not exist"
-- and surfaced as SKILL_OPERATION_FAILED. Recreate both functions without the
-- nonexistent column so lifecycle transitions match the table contract.
create or replace function public.archive_skill(
  p_actor_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
) returns jsonb
language plpgsql security definer
set search_path to ''
as $function$
declare
  skill_row public.skills%rowtype;
  new_lock integer;
  archived_at_value timestamptz;
begin
  select * into skill_row from public.skills where id = p_skill_id for update;
  if skill_row.id is null then raise exception 'SKILL_NOT_FOUND'; end if;
  perform private.assert_management_target(p_actor_id, skill_row.owner_scope, skill_row.institution_id);
  update public.skills
  set publication_status = 'unpublished', archived_at = now(),
      lock_version = lock_version + 1
  where id = p_skill_id and lock_version = p_expected_lock_version
  returning lock_version, archived_at into new_lock, archived_at_value;
  if not found then raise exception 'EDIT_CONFLICT'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, skill_row.owner_scope),
    'skill.archived', skill_row.owner_scope, skill_row.institution_id, null,
    skill_row.owner_scope = 'institution', 'skill', p_skill_id::text, 'success',
    jsonb_build_object('lock_version', new_lock)
  );
  return jsonb_build_object(
    'skill_id', p_skill_id,
    'active_package_revision_id', skill_row.package_revision_id,
    'publication_status', 'unpublished',
    'archived_at', archived_at_value,
    'lock_version', new_lock
  );
end;
$function$;

create or replace function public.restore_skill(
  p_actor_id uuid,
  p_skill_id uuid,
  p_expected_lock_version integer
) returns jsonb
language plpgsql security definer
set search_path to ''
as $function$
declare
  skill_row public.skills%rowtype;
  new_lock integer;
begin
  select * into skill_row from public.skills
  where id = p_skill_id and archived_at is not null for update;
  if skill_row.id is null then raise exception 'SKILL_NOT_FOUND_OR_NOT_ARCHIVED'; end if;
  perform private.assert_management_target(p_actor_id, skill_row.owner_scope, skill_row.institution_id);
  update public.skills
  set archived_at = null, lock_version = lock_version + 1
  where id = p_skill_id and lock_version = p_expected_lock_version
  returning lock_version into new_lock;
  if not found then raise exception 'EDIT_CONFLICT'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, skill_row.owner_scope),
    'skill.restored', skill_row.owner_scope, skill_row.institution_id, null,
    skill_row.owner_scope = 'institution', 'skill', p_skill_id::text, 'success',
    jsonb_build_object('lock_version', new_lock)
  );
  return jsonb_build_object(
    'skill_id', p_skill_id,
    'active_package_revision_id', skill_row.package_revision_id,
    'publication_status', skill_row.publication_status,
    'archived_at', null,
    'lock_version', new_lock
  );
end;
$function$;
