-- The global-agent cutover intentionally leaves agents.institution_id NULL.
-- The legacy lifecycle RPC was installed before that cutover and still
-- required an institution-owned Agent, making every package creation fail.
-- Reuse the deployed function body so the repair preserves its validation and
-- auditing behavior, changing only those two obsolete ownership assumptions.
do $repair_global_skill_lifecycle$
declare
  definition text;
  old_agent_guard constant text := $old$where agent.id = p_agent_id
    and agent.institution_id = p_institution_id
  for update;$old$;
  new_agent_guard constant text := $new$where agent.id = p_agent_id
    and agent.id = '00000000-0000-4000-8000-000000000001'::uuid
  for update;$new$;
  old_storage_guard constant text := $old$      or v_file.storage_key not like (
        'skill-packages/'
        || p_institution_id::text
        || '/'
        || p_agent_id::text
        || '/'
        || v_skill_id::text
        || '/%'
      )$old$;
  new_storage_guard constant text := $new$      or v_file.storage_key not like (
        p_institution_id::text
        || '/'
        || v_skill_id::text
        || '/%'
      )$new$;
begin
  select pg_get_functiondef(
    'public.commit_skill_revision(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,jsonb,text,text,jsonb,text)'::regprocedure
  ) into definition;

  if definition is null then
    raise exception 'GLOBAL_SKILL_LIFECYCLE_BASELINE_MISMATCH';
  end if;

  if position(old_agent_guard in definition) > 0 then
    definition := replace(definition, old_agent_guard, new_agent_guard);
  elsif position(new_agent_guard in definition) = 0 then
    raise exception 'GLOBAL_SKILL_LIFECYCLE_BASELINE_MISMATCH';
  end if;

  if position(old_storage_guard in definition) > 0 then
    definition := replace(definition, old_storage_guard, new_storage_guard);
  elsif position(new_storage_guard in definition) = 0 then
    raise exception 'GLOBAL_SKILL_LIFECYCLE_BASELINE_MISMATCH';
  end if;

  execute definition;
end;
$repair_global_skill_lifecycle$;
