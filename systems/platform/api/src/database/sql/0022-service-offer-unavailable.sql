-- Close only a still-valid pending offer when the second connection probe
-- fails. This never records a citizen rejection, never changes the active
-- service, and never bumps the activation version.

create or replace function public.close_agent_service_offer_unavailable(
  p_conversation_id uuid,
  p_offer_id uuid,
  p_expected_activation_version integer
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
begin
  select * into v_session
  from public.agent_service_sessions
  where conversation_id = p_conversation_id
  for update;

  select * into v_offer
  from public.agent_service_offers
  where id = p_offer_id
    and conversation_id = p_conversation_id
  for update;

  if v_offer.id is null or v_offer.state <> 'pending' then
    return query select 'stale'::text,
      coalesce(v_session.activation_version, 0),
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if v_offer.expires_at <= now() then
    update public.agent_service_offers
    set state = 'expired', decided_at = now()
    where id = v_offer.id
      and conversation_id = p_conversation_id
      and state = 'pending';
    return query select 'expired'::text,
      coalesce(v_session.activation_version, 0),
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if v_session.conversation_id is null
     or v_session.activation_version is distinct from p_expected_activation_version
     or v_offer.activation_version is distinct from p_expected_activation_version then
    return query select 'stale'::text,
      coalesce(v_session.activation_version, 0),
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  update public.agent_service_offers as offer
  set state = 'unavailable', decided_at = now()
  where offer.id = v_offer.id
    and offer.conversation_id = p_conversation_id
    and offer.state = 'pending'
    and offer.expires_at > now()
    and offer.activation_version = p_expected_activation_version;

  return query select 'unavailable'::text, v_session.activation_version,
    v_session.active_skill_id, v_session.active_skill_name,
    v_session.active_institution_name;
end;
$$;
