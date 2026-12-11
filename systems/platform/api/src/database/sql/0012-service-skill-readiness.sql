-- Service skill readiness: retire the combined `layanan-warga` selection and
-- preserve its drafts across per-service skills.
--
-- The previous Dukcapil and DPMPTSP servers published one skill that covered
-- three services. The new catalog publishes one skill per service. A draft
-- recorded against the old skill must stay available, but its old consent,
-- confirmation, and review card must never dispatch again.
--
-- This migration is idempotent:
--   1. closes pending offers that target a `layanan-warga` skill,
--   2. clears active sessions that selected one and bumps their activation
--      version so every old card fails the version check,
--   3. invalidates draft reviews tied to the old skill, and
--   4. installs a remap function that runs after discovery has inserted the
--      new per-service skills.

update public.agent_service_offers o
set state = 'unavailable',
    decided_at = coalesce(decided_at, now())
where o.state = 'pending'
  and exists (
    select 1
      from public.mcp_skills s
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
      from public.mcp_skills s
     where s.id = ss.active_skill_id
       and s.uri like '%/layanan-warga/SKILL.md'
  );

update public.agent_operations ao
set activation_version = coalesce(
      (
        select ss.activation_version
          from public.agent_service_sessions ss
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
      from public.mcp_skills s
     where s.id = ao.skill_id
       and s.uri like '%/layanan-warga/SKILL.md'
  );

-- Run after `replace_mcp_discovery_v2` has inserted the per-service skills.
-- A draft is remapped only when exactly one active tool on the same
-- connection names the same operation and one active skill owns that tool.
-- Ambiguous drafts keep their old identity; the migration above has already
-- invalidated their consent and review card, so the citizen must select a
-- service again.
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
      join public.mcp_skills legacy on legacy.id = ao.skill_id
      join public.mcp_tools t
        on t.connection_id = legacy.connection_id
       and t.name = ao.operation
       and t.is_active
      join public.mcp_connections c on c.id = t.connection_id
      join public.mcp_skills s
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
            from public.agent_service_sessions ss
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

-- Run the map once for connections that already discovered the new catalog
-- before this migration was applied.
do $$
declare
  v_connection record;
begin
  for v_connection in select id from public.mcp_connections loop
    perform public.remap_legacy_service_drafts(v_connection.id);
  end loop;
end;
$$;
