-- MCP-only skill catalogue cutover.
--
-- MCP is the only source of service skills for the agent runtime. This
-- migration:
--   1. refuses to create or accept an offer that is not backed by the current
--      active MCP skill revision and digest,
--   2. closes pending offers that still point at a local skill package, and
--   3. clears active local package selections while bumping the activation
--      version so old review cards cannot dispatch a transaction.
--
-- Every statement is guarded so running the migration again leaves already
-- handled conversations untouched.

create or replace function public.create_agent_service_offer(
  p_conversation_id uuid,
  p_skill_id uuid,
  p_revision_id uuid,
  p_connection_id uuid,
  p_skill_revision integer,
  p_digest text,
  p_service_name text,
  p_institution_name text,
  p_summary text,
  p_activation_version integer,
  p_ttl_seconds integer default 900
) returns public.agent_service_offers
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
  v_offer public.agent_service_offers%rowtype;
begin
  if p_ttl_seconds not between 30 and 3600 then
    raise exception 'SERVICE_OFFER_TTL_INVALID';
  end if;
  if p_connection_id is null then
    raise exception 'SERVICE_OFFER_UNAVAILABLE';
  end if;
  if not exists (
    select 1
    from public.agent_conversations ac
    join public.mcp_skills s on s.id = p_skill_id
    join public.mcp_connections c on c.id = s.connection_id
    left join public.institutions i on i.id = c.institution_id
    where ac.id = p_conversation_id
      and s.connection_id = p_connection_id
      and s.is_active
      and s.revision = c.discovery_revision
      and (p_skill_revision is null or s.revision = p_skill_revision)
      and (p_digest is null or p_digest = '' or s.digest = p_digest)
      and (
        c.owner_scope = 'platform'
        or (
          ac.institution_id is not null
          and c.owner_scope = 'institution'
          and c.institution_id = ac.institution_id
          and (i.status is null or i.status = 'active')
        )
        or (
          ac.institution_id is null
          and c.owner_scope = 'institution'
          and (i.status is null or i.status = 'active')
        )
      )
  ) then
    raise exception 'SERVICE_OFFER_UNAVAILABLE';
  end if;

  insert into public.agent_service_sessions (conversation_id)
  values (p_conversation_id)
  on conflict (conversation_id) do nothing;

  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  if v_session.activation_version <> p_activation_version then
    raise exception using errcode = '40001', message = 'SERVICE_ACTIVATION_CHANGED';
  end if;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id and state = 'pending';

  insert into public.agent_service_offers (
    conversation_id, skill_id, revision_id, connection_id, skill_revision,
    digest, service_name, institution_name, summary, activation_version,
    expires_at
  ) values (
    p_conversation_id, p_skill_id, p_revision_id, p_connection_id, p_skill_revision,
    p_digest, p_service_name, p_institution_name, coalesce(p_summary, ''),
    p_activation_version, now() + make_interval(secs => p_ttl_seconds)
  )
  returning * into v_offer;

  return v_offer;
end;
$$;

create or replace function public.decide_agent_service_offer(
  p_conversation_id uuid,
  p_offer_id uuid,
  p_accepted boolean
) returns table(
  outcome text,
  activation_version integer,
  skill_id uuid,
  service_name text,
  institution_name text
)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
  v_offer public.agent_service_offers%rowtype;
  v_next_version integer;
begin
  insert into public.agent_service_sessions (conversation_id)
  values (p_conversation_id)
  on conflict (conversation_id) do nothing;

  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  select * into v_offer
  from public.agent_service_offers
  where id = p_offer_id and conversation_id = p_conversation_id
  for update;

  if v_offer.id is null or v_offer.state <> 'pending' then
    return query select 'stale'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if v_offer.expires_at <= now() then
    update public.agent_service_offers
    set state = 'expired', decided_at = now()
    where id = v_offer.id;
    return query select 'expired'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if not p_accepted then
    update public.agent_service_offers
    set state = 'rejected', decided_at = now()
    where id = v_offer.id;
    return query select 'rejected'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  -- An offer without a connection is a retired local package offer. Direct
  -- approval must reject it even if a stale card is still rendered.
  if v_offer.connection_id is null then
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where id = v_offer.id;
    return query select 'unavailable'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  -- The offered revision must still be the current discovery revision, the
  -- same connection, and the same digest the citizen saw. The connection must
  -- also belong to the platform or to the conversation's institution.
  if not exists (
    select 1
    from public.agent_service_offers o
    join public.agent_conversations ac on ac.id = o.conversation_id
    join public.mcp_skills s
      on s.id = o.skill_id
     and s.connection_id = o.connection_id
    join public.mcp_connections c on c.id = s.connection_id
    left join public.institutions i on i.id = c.institution_id
    where o.id = v_offer.id
      and s.is_active
      and s.revision = c.discovery_revision
      and (o.skill_revision is null or s.revision = o.skill_revision)
      and (o.digest is null or o.digest = '' or s.digest = o.digest)
      and (
        c.owner_scope = 'platform'
        or (
          ac.institution_id is not null
          and c.owner_scope = 'institution'
          and c.institution_id = ac.institution_id
          and (i.status is null or i.status = 'active')
        )
        or (
          ac.institution_id is null
          and c.owner_scope = 'institution'
          and (i.status is null or i.status = 'active')
        )
      )
  ) then
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where id = v_offer.id;
    return query select 'unavailable'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  v_next_version := v_session.activation_version + 1;

  update public.agent_service_sessions
  set active_skill_id = v_offer.skill_id,
      active_revision_id = v_offer.revision_id,
      active_connection_id = v_offer.connection_id,
      active_skill_name = v_offer.service_name,
      active_institution_name = v_offer.institution_name,
      active_skill_revision = v_offer.skill_revision,
      active_digest = v_offer.digest,
      activation_version = v_next_version,
      updated_at = now()
  where conversation_id = p_conversation_id;

  update public.agent_service_offers
  set state = 'accepted', decided_at = now()
  where id = v_offer.id;

  update public.agent_service_offers
  set state = 'superseded', decided_at = coalesce(decided_at, now())
  where conversation_id = p_conversation_id
    and state = 'pending'
    and id <> v_offer.id;

  -- A draft from an earlier activation may be resumed, but its old consent,
  -- confirmation, and review card are invalidated. The next model turn must
  -- revalidate and display a fresh review card.
  update public.agent_operations ao
  set activation_version = v_next_version,
      state = 'drafting',
      consent_id = null,
      consent_accepted_at = null,
      confirmation_id = null,
      review_version = ao.review_version + 1,
      updated_at = now()
  where ao.conversation_id = p_conversation_id
    and ao.skill_id = v_offer.skill_id
    and ao.state not in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting');

  return query select 'accepted'::text, v_next_version, v_offer.skill_id,
    v_offer.service_name, v_offer.institution_name;
end;
$$;

-- Retire pending offers that still target a local skill package.
update public.agent_service_offers
set state = 'unavailable',
    decided_at = coalesce(decided_at, now())
where state = 'pending'
  and connection_id is null;

-- A local package selection has no MCP connection. Clear it and bump the
-- activation version so every old review/consent card fails its version check.
update public.agent_service_sessions
set active_skill_id = null,
    active_revision_id = null,
    active_connection_id = null,
    active_skill_name = null,
    active_institution_name = null,
    active_skill_revision = null,
    active_digest = null,
    activation_version = activation_version + 1,
    updated_at = now()
where active_skill_id is not null
  and active_connection_id is null;
