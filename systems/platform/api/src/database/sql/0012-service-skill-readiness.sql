
update public.agent_service_offers o
set state = 'unavailable',
    decided_at = coalesce(decided_at, now())
where o.state = 'pending'
  and exists (
    select 1
      from public.mcp_skills as s
     where s.id = o.skill_id
       and s.uri like '%/layanan-warga/SKILL.md'
  );

update public.agent_service_sessions ss
set active_skill_id = null,
    active_revision_id = null,
    active_connection_id = null,
    active_skill_name = null,
    active_institution_name = null,
    active_skill_revision = null,
    active_digest = null,
    activation_version = ss.activation_version + 1,
    updated_at = now()
where ss.active_skill_id is not null
  and exists (
    select 1
      from public.mcp_skills as s
     where s.id = ss.active_skill_id
       and s.uri like '%/layanan-warga/SKILL.md'
  );

update public.agent_operations ao
set activation_version = coalesce(
      (
        select ss.activation_version
          from public.agent_service_sessions as ss
         where ss.conversation_id = ao.conversation_id
      ),
      ao.activation_version
    ),
    state = case
      when ao.state in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting')
        then ao.state
      else 'drafting'
    end,
    consent_id = null,
    consent_accepted_at = null,
    confirmation_id = null,
    review_version = ao.review_version + 1,
    updated_at = now()
where ao.skill_id is not null
  and exists (
    select 1
      from public.mcp_skills as s
     where s.id = ao.skill_id
       and s.uri like '%/layanan-warga/SKILL.md'
  );

create or replace function public.remap_legacy_service_drafts(
  p_connection_id uuid
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_count integer;
begin
  with candidates as (
    select ao.id as operation_id,
           (array_agg(distinct s.id))[1] as target_skill_id,
           count(distinct s.id) as matches
      from public.agent_operations ao
      join public.mcp_skills as legacy on legacy.id = ao.skill_id
      join public.mcp_tools as t
        on t.connection_id = legacy.connection_id
       and t.name = ao.operation
       and t.is_active
      join public.mcp_connections as c on c.id = t.connection_id
      join public.mcp_skills as s
        on s.connection_id = t.connection_id
       and s.is_active
       and s.uri = t.capability_metadata->>'gov.gemastik/skillUri'
     where legacy.connection_id = p_connection_id
       and legacy.uri like '%/layanan-warga/SKILL.md'
       and t.discovery_revision = c.discovery_revision
       and s.uri <> legacy.uri
     group by ao.id
  )
  update public.agent_operations ao
  set skill_id = candidates.target_skill_id,
      skill_revision_id = candidates.target_skill_id,
      connection_id = p_connection_id,
      activation_version = coalesce(
        (
          select ss.activation_version
            from public.agent_service_sessions as ss
           where ss.conversation_id = ao.conversation_id
        ),
        ao.activation_version
      ),
      state = case
        when ao.state in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting')
          then ao.state
        else 'drafting'
      end,
      consent_id = null,
      consent_accepted_at = null,
      confirmation_id = null,
      review_version = ao.review_version + 1,
      updated_at = now()
  from candidates
  where ao.id = candidates.operation_id
    and candidates.matches = 1;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

do $$
declare
  v_connection record;
begin
  for v_connection in select id from public.mcp_connections as loop
    perform public.remap_legacy_service_drafts(v_connection.id);
  end loop;
end;
$$;
