-- Persist the position and immutable presentation details of every service
-- offer so the conversation view can rebuild historical cards without relying
-- on the current connection or publication. Also record whether an activation
-- failed so the UI can show the safe label without exposing technical detail.

alter table public.agent_service_offers
  add column if not exists turn_id uuid
    references public.agent_turns(id) on delete set null,
  add column if not exists after_ordinal integer,
  add column if not exists connection_name text,
  add column if not exists previous_service_name text,
  add column if not exists activation_failed boolean not null default false,
  add column if not exists position_estimated boolean not null default false;

alter table public.agent_service_offers
  add constraint agent_service_offers_after_ordinal_check
    check (after_ordinal is null or after_ordinal >= -1),
  add constraint agent_service_offers_connection_name_check
    check (connection_name is null or char_length(connection_name) between 1 and 200),
  add constraint agent_service_offers_previous_service_name_check
    check (previous_service_name is null or char_length(previous_service_name) between 1 and 200);

create index if not exists agent_service_offers_position_idx
  on public.agent_service_offers (conversation_id, after_ordinal, created_at, id);

alter table public.agent_messages
  add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table public.agent_messages
  add constraint agent_messages_metadata_object_check
    check (jsonb_typeof(metadata) = 'object');

create table if not exists public.agent_service_offer_migration_stats (
  migration text primary key,
  total_offers integer not null,
  estimated_positions integer not null,
  recorded_at timestamp with time zone not null default now()
);

-- Backfill legacy offers once. A creator turn is matched by creation time in
-- the same conversation, and its committed messages by the time range until
-- the next turn. If that cannot be established, use the closest stable
-- position before any decision response and mark it as estimated. Never infer
-- decisions from chat text and never copy the current connection name into a
-- historical offer.
do $$
declare
  v_offer record;
  v_turn_id uuid;
  v_turn_created timestamptz;
  v_next_turn_created timestamptz;
  v_ordinal integer;
  v_estimated boolean;
  v_total integer;
  v_estimated_total integer;
begin
  for v_offer in
    select o.id, o.conversation_id, o.created_at, o.decided_at
    from public.agent_service_offers o
    where o.after_ordinal is null
    order by o.created_at, o.id
  loop
    v_turn_id := null;
    v_turn_created := null;
    v_next_turn_created := null;
    v_ordinal := null;
    v_estimated := false;

    select t.id, t.created_at
      into v_turn_id, v_turn_created
      from public.agent_turns t
     where t.conversation_id = v_offer.conversation_id
       and t.created_at <= v_offer.created_at
     order by t.created_at desc, t.id desc
     limit 1;

    if v_turn_id is not null then
      select min(t.created_at)
        into v_next_turn_created
        from public.agent_turns t
       where t.conversation_id = v_offer.conversation_id
         and t.created_at > v_turn_created;

      select max(m.ordinal)
        into v_ordinal
        from public.agent_messages m
       where m.conversation_id = v_offer.conversation_id
         and m.created_at >= v_turn_created
         and (v_next_turn_created is null or m.created_at < v_next_turn_created);
    end if;

    if v_ordinal is null then
      v_estimated := true;
      select max(m.ordinal)
        into v_ordinal
        from public.agent_messages m
       where m.conversation_id = v_offer.conversation_id
         and m.created_at <= v_offer.created_at
         and (v_offer.decided_at is null or m.created_at <= v_offer.decided_at);
    end if;

    update public.agent_service_offers
       set turn_id = v_turn_id,
           after_ordinal = coalesce(v_ordinal, -1),
           position_estimated = v_estimated
     where id = v_offer.id;
  end loop;

  select count(*)::integer,
         count(*) filter (where position_estimated)::integer
    into v_total, v_estimated_total
    from public.agent_service_offers;

  insert into public.agent_service_offer_migration_stats (
    migration, total_offers, estimated_positions
  ) values (
    '0024-service-offer-history', v_total, v_estimated_total
  )
  on conflict (migration) do update set
    total_offers = excluded.total_offers,
    estimated_positions = excluded.estimated_positions,
    recorded_at = now();

  raise notice 'agent_service_offers migrated: total=%, estimated_positions=%',
    v_total, v_estimated_total;
end;
$$;

-- A pending offer is only real once its creator turn committed. Legacy offers
-- have no turn reference and remain valid.
create or replace function public.agent_service_offer_creator_committed(
  p_turn_id uuid
) returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select p_turn_id is null
    or exists (
      select 1
        from public.agent_turns t
       where t.id = p_turn_id
         and t.status = 'completed'
    );
$$;

-- Shared validity rule for loading cards, restoring prompts, and deciding an
-- offer. Keep this in sync with decide_agent_service_offer.
create or replace function public.agent_service_offer_activation_available(
  p_offer_id uuid
) returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1
      from public.agent_service_offers o
      join public.agent_conversations ac on ac.id = o.conversation_id
      join public.mcp_skills s
        on s.id = o.skill_id
       and s.connection_id = o.connection_id
      join public.mcp_connections c on c.id = s.connection_id
      join public.mcp_skill_revisions sr
        on sr.skill_id = s.id
       and sr.revision = coalesce(o.skill_revision, c.published_revision)
      join public.institutions i on i.id = c.institution_id
      join public.agent_service_candidates cand
        on cand.conversation_id = ac.id
       and cand.skill_id = o.skill_id
       and cand.connection_id = o.connection_id
     where o.id = p_offer_id
       and o.connection_id is not null
       and s.is_active
       and not s.admin_disabled
       and c.published_revision is not null
       and sr.revision = c.published_revision
       and (o.digest is null or o.digest = '' or sr.digest = o.digest)
       and i.status = 'active'
       and (
         (ac.institution_id is not null and c.institution_id = ac.institution_id)
         or ac.institution_id is null
       )
  );
$$;

-- Close offers whose state can no longer be pending even when the citizen has
-- not clicked a button yet: expired, abandoned by a failed creator turn,
-- superseded by an activation change, or withdrawn from the published
-- catalogue. Existing decisions are never overwritten.
create or replace function public.reconcile_agent_service_offers(
  p_conversation_id uuid
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_count integer := 0;
  v_delta integer;
  v_session public.agent_service_sessions%rowtype;
begin
  update public.agent_service_offers
     set state = 'expired',
         decided_at = coalesce(decided_at, expires_at)
   where conversation_id = p_conversation_id
     and state = 'pending'
     and expires_at <= now();
  get diagnostics v_delta = row_count;
  v_count := v_count + v_delta;

  update public.agent_service_offers o
     set state = 'unavailable',
         decided_at = coalesce(decided_at, now())
   where o.conversation_id = p_conversation_id
     and o.state = 'pending'
     and o.turn_id is not null
     and exists (
       select 1
         from public.agent_turns t
        where t.id = o.turn_id
          and t.status in ('failed', 'unknown')
     );
  get diagnostics v_delta = row_count;
  v_count := v_count + v_delta;

  select * into v_session
    from public.agent_service_sessions
   where conversation_id = p_conversation_id;

  if v_session.conversation_id is not null then
    update public.agent_service_offers
       set state = 'superseded',
           decided_at = coalesce(decided_at, now())
     where conversation_id = p_conversation_id
       and state = 'pending'
       and activation_version <> v_session.activation_version;
    get diagnostics v_delta = row_count;
    v_count := v_count + v_delta;
  end if;

  update public.agent_service_offers o
     set state = 'unavailable',
         decided_at = coalesce(decided_at, now())
   where o.conversation_id = p_conversation_id
     and o.state = 'pending'
     and not public.agent_service_offer_activation_available(o.id);
  get diagnostics v_delta = row_count;
  v_count := v_count + v_delta;

  return v_count;
end;
$$;

-- Create an offer bound to the creator turn and snapshot its presentation
-- details. The initial position is after the last stored message (or -1 for
-- the start of a conversation); the workflow boundary commits the final
-- position once the creator turn's messages are stored.
drop function if exists public.create_agent_service_offer(
  uuid, uuid, uuid, uuid, integer, text, text, text, text, integer, integer
);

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
  p_ttl_seconds integer default 900,
  p_turn_id uuid default null
) returns public.agent_service_offers
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
  v_offer public.agent_service_offers%rowtype;
  v_connection_name text;
  v_after_ordinal integer;
begin
  if p_ttl_seconds not between 30 and 3600 then
    raise exception 'SERVICE_OFFER_TTL_INVALID';
  end if;
  if p_connection_id is null then
    raise exception 'SERVICE_OFFER_UNAVAILABLE';
  end if;
  if p_turn_id is not null and not exists (
    select 1
      from public.agent_turns t
     where t.id = p_turn_id
       and t.conversation_id = p_conversation_id
  ) then
    raise exception 'SERVICE_OFFER_TURN_INVALID';
  end if;
  if not exists (
    select 1
    from public.agent_conversations ac
    join public.mcp_skills s on s.id = p_skill_id
    join public.mcp_connections c on c.id = s.connection_id
    join public.mcp_skill_revisions sr
      on sr.skill_id = s.id
     and sr.revision = coalesce(p_skill_revision, c.published_revision)
    join public.institutions i on i.id = c.institution_id
    join public.agent_service_candidates cand
      on cand.conversation_id = ac.id
     and cand.skill_id = p_skill_id
     and cand.connection_id = p_connection_id
    where ac.id = p_conversation_id
      and s.connection_id = p_connection_id
      and s.is_active
      and not s.admin_disabled
      and c.published_revision is not null
      and sr.revision = c.published_revision
      and (p_digest is null or p_digest = '' or sr.digest = p_digest)
      and i.status = 'active'
      and (
        (ac.institution_id is not null and c.institution_id = ac.institution_id)
        or ac.institution_id is null
      )
  ) then
    raise exception 'SERVICE_OFFER_UNAVAILABLE';
  end if;

  select c.name into v_connection_name
    from public.mcp_connections c
   where c.id = p_connection_id;

  select coalesce(max(m.ordinal), -1)
    into v_after_ordinal
    from public.agent_messages m
   where m.conversation_id = p_conversation_id;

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
    expires_at, turn_id, after_ordinal, connection_name, previous_service_name
  ) values (
    p_conversation_id, p_skill_id, p_revision_id, p_connection_id, p_skill_revision,
    p_digest, p_service_name, p_institution_name, coalesce(p_summary, ''),
    p_activation_version, now() + make_interval(secs => p_ttl_seconds),
    p_turn_id, v_after_ordinal, v_connection_name,
    case when v_session.active_skill_id is not null
      then v_session.active_skill_name else null end
  )
  returning * into v_offer;

  return v_offer;
end;
$$;

-- Decide a pending offer atomically. Ownership, creator commit, expiry,
-- activation version, state, and current publication are all validated on
-- the server. A stored decision is never overwritten by a repeated request.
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
  v_previous_skill uuid;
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
    set state = 'expired',
        decided_at = coalesce(decided_at, expires_at)
    where id = v_offer.id
      and state = 'pending';
    return query select 'expired'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if not public.agent_service_offer_creator_committed(v_offer.turn_id) then
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where id = v_offer.id
      and state = 'pending';
    return query select 'unavailable'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if v_offer.activation_version <> v_session.activation_version then
    update public.agent_service_offers
    set state = 'superseded', decided_at = now()
    where id = v_offer.id
      and state = 'pending';
    return query select 'stale'::text, v_session.activation_version,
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

  -- mcp_skills, published_revision, and digest validity are shared with the
  -- load/reconcile path via agent_service_offer_activation_available.
  if not public.agent_service_offer_activation_available(v_offer.id) then
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where id = v_offer.id;
    return query select 'unavailable'::text, v_session.activation_version,
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  v_previous_skill := v_session.active_skill_id;
  v_next_version := v_session.activation_version + 1;

  perform public.close_agent_form_drafts_for_service(p_conversation_id, v_offer.skill_id);

  update public.agent_service_sessions
  set active_skill_id = v_offer.skill_id,
      active_revision_id = v_offer.revision_id,
      active_connection_id = v_offer.connection_id,
      active_skill_name = v_offer.service_name,
      active_institution_name = v_offer.institution_name,
      active_skill_revision = v_offer.skill_revision,
      active_digest = v_offer.digest,
      activation_version = v_next_version,
      end_reason = null,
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

  update public.agent_operations ao
  set activation_version = v_next_version,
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
  where ao.conversation_id = p_conversation_id
    and ao.state not in ('submitted', 'cancelled', 'failed', 'unknown', 'submitting');

  return query select 'accepted'::text, v_next_version, v_offer.skill_id,
    v_offer.service_name, v_offer.institution_name;
end;
$$;

-- Close only a still-valid pending offer when the activation probe fails.
-- Mark the safe activation-failure flag so the UI can show "Aktivasi gagal"
-- without exposing technical details, and never record a citizen rejection.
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
    set state = 'expired',
        decided_at = coalesce(decided_at, expires_at)
    where id = v_offer.id
      and conversation_id = p_conversation_id
      and state = 'pending';
    return query select 'expired'::text,
      coalesce(v_session.activation_version, 0),
      v_session.active_skill_id, v_session.active_skill_name,
      v_session.active_institution_name;
    return;
  end if;

  if not public.agent_service_offer_creator_committed(v_offer.turn_id) then
    return query select 'stale'::text,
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
  set state = 'unavailable',
      decided_at = now(),
      activation_failed = true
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

-- Extend the workflow boundary transaction to store message provenance, set
-- the final card position from the creator turn, and retire pending offers of
-- a failed turn. Rows are only updated for the turn that created them.
create or replace function public.commit_agent_workflow_boundary_v2(p_conversation_id uuid, p_turn_id uuid, p_expected_version integer, p_state text, p_gate_state jsonb, p_run_state text, p_messages jsonb, p_event_type text, p_event_outcome text, p_event_metadata jsonb, p_correlation_id uuid, p_turn_status text, p_final_state text, p_message_id uuid, p_safe_error_code text) RETURNS TABLE(new_version integer, message_ids uuid[])
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_conversation record;
  v_turn record;
  v_new_version integer;
  v_message_ids uuid[] := '{}'::uuid[];
  v_message_record record;
  v_ordinal integer;
  v_event_type text;
  v_event_outcome text;
  v_attachment_ids uuid[];
begin
  if p_turn_status not in ('completed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_TURN_FINAL_STATUS';
  end if;

  select c.version, c.public_state
  into v_conversation
  from public.agent_conversations c
  where c.id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND';
  end if;

  select t.status::text, t.final_version, t.message_id, t.safe_error_code
  into v_turn
  from public.agent_turns t
  where t.id = p_turn_id
    and t.conversation_id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND';
  end if;

  -- A repeated request after a lost response is read-only once the turn is
  -- terminal. This is the database-side idempotency guard.
  if v_turn.status <> 'running' then
    return query select coalesce(v_turn.final_version, v_conversation.version),
      case when v_turn.message_id is null
        then '{}'::uuid[]
        else array[v_turn.message_id]
      end;
    return;
  end if;

  if v_conversation.version <> p_expected_version then
    raise exception using errcode = '23514', message = 'VERSION_CONFLICT';
  end if;

  if jsonb_typeof(p_messages) <> 'array' then
    raise exception using errcode = '22023', message = 'INVALID_MESSAGES';
  end if;

  -- Attachment ownership is checked inside the same transaction as the
  -- message insert, so a partial boundary cannot escape the conversation.
  if exists (
    select 1
    from jsonb_to_recordset(p_messages) as x(attachment_ids jsonb)
    cross join lateral jsonb_array_elements_text(coalesce(x.attachment_ids, '[]'::jsonb)) as a(id)
    where not exists (
      select 1
      from public.agent_attachments a2
      where a2.id = a.id::uuid
        and a2.conversation_id = p_conversation_id
    )
  ) then
    raise exception using errcode = '42501', message = 'ATTACHMENT_SCOPE_VIOLATION';
  end if;

  v_new_version := v_conversation.version + 1;

  select coalesce(max(m.ordinal) + 1, 0)
  into v_ordinal
  from public.agent_messages m
  where m.conversation_id = p_conversation_id;

  for v_message_record in
    select * from jsonb_to_recordset(p_messages) as x(
      id uuid,
      role text,
      content text,
      citations jsonb,
      attachment_ids jsonb,
      metadata jsonb
    )
  loop
    if v_message_record.role not in ('user', 'assistant')
      or v_message_record.content is null then
      raise exception using errcode = '22023', message = 'INVALID_MESSAGE';
    end if;

    v_attachment_ids := case
      when jsonb_typeof(v_message_record.attachment_ids) = 'array' then
        array(
          select value::uuid
          from jsonb_array_elements_text(v_message_record.attachment_ids) as ids(value)
        )
      else '{}'::uuid[]
    end;

    insert into public.agent_messages (
      id, conversation_id, ordinal, role, content, status, citations, attachment_ids, metadata
    ) values (
      v_message_record.id,
      p_conversation_id,
      v_ordinal,
      v_message_record.role::public.agent_message_role,
      v_message_record.content,
      'committed'::public.agent_message_status,
      case when jsonb_typeof(v_message_record.citations) = 'array'
        then v_message_record.citations else '[]'::jsonb end,
      v_attachment_ids,
      case when jsonb_typeof(v_message_record.metadata) = 'object'
        then v_message_record.metadata else '{}'::jsonb end
    );
    v_message_ids := array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  update public.agent_service_offers
  set after_ordinal = v_ordinal - 1
  where conversation_id = p_conversation_id
    and turn_id = p_turn_id;

  if p_turn_status = 'unknown' then
    update public.agent_service_offers
    set state = 'unavailable',
        decided_at = coalesce(decided_at, now())
    where conversation_id = p_conversation_id
      and turn_id = p_turn_id
      and state = 'pending';
  end if;

  insert into public.agent_workflow_snapshots (
    conversation_id, gate_state, run_state, schema_version, conversation_version
  ) values (
    p_conversation_id, p_gate_state, p_run_state, 1, v_new_version
  )
  on conflict (conversation_id) do update set
    gate_state = excluded.gate_state,
    run_state = excluded.run_state,
    schema_version = excluded.schema_version,
    conversation_version = excluded.conversation_version,
    updated_at = now();

  update public.agent_conversations
  set version = v_new_version,
      public_state = p_state,
      updated_at = now()
  where id = p_conversation_id;

  v_event_type := case
    when p_event_type in (
      'routing', 'retrieval', 'consent', 'confirmation', 'tool_execution',
      'fallback', 'error', 'unknown', 'handoff'
    ) then p_event_type
    else 'error'
  end;
  v_event_outcome := case
    when p_event_outcome in ('success', 'failure', 'retryable', 'unknown', 'handoff')
      then p_event_outcome
    else 'success'
  end;

  insert into public.agent_events (
    conversation_id, correlation_id, event_type, public_state, outcome,
    metadata, expires_at
  ) values (
    p_conversation_id,
    p_correlation_id,
    v_event_type,
    p_state,
    v_event_outcome,
    case when jsonb_typeof(p_event_metadata) = 'object'
      then p_event_metadata else '{}'::jsonb end,
    now() + interval '30 days'
  );

  update public.agent_turns
  set status = p_turn_status::public.agent_turn_status,
      final_state = p_final_state,
      final_version = v_new_version,
      message_id = p_message_id,
      safe_error_code = p_safe_error_code,
      updated_at = now()
  where id = p_turn_id;

  return query select v_new_version, v_message_ids;
end;
$$;

-- If a creator turn ends without committing its boundary, its pending offer
-- must never become activatable. Decisions already stored on another offer
-- (accepted/rejected/...) are untouched because only pending rows change.
create or replace function public.finish_agent_turn_v2(p_turn_id uuid, p_status text, p_final_state text, p_final_version integer, p_message_id uuid, p_safe_error_code text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_turn record;
begin
  if p_status not in ('completed', 'failed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_TURN_STATUS';
  end if;

  select t.status::text, t.final_state, t.final_version, t.message_id, t.safe_error_code
  into v_turn
  from public.agent_turns t
  where t.id = p_turn_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND';
  end if;

  if v_turn.status <> 'running' then
    if v_turn.status = p_status
      and v_turn.final_state is not distinct from p_final_state
      and v_turn.final_version is not distinct from p_final_version
      and v_turn.message_id is not distinct from p_message_id
      and v_turn.safe_error_code is not distinct from p_safe_error_code then
      return true;
    end if;
    raise exception using errcode = '40001', message = 'TURN_ALREADY_FINALIZED';
  end if;

  if p_status in ('failed', 'unknown') then
    update public.agent_service_offers
    set state = 'unavailable',
        decided_at = coalesce(decided_at, now())
    where turn_id = p_turn_id
      and state = 'pending';
  end if;

  update public.agent_turns
  set status = p_status::public.agent_turn_status,
      final_state = p_final_state,
      final_version = p_final_version,
      message_id = p_message_id,
      safe_error_code = p_safe_error_code,
      updated_at = now()
  where id = p_turn_id;

  return true;
end;
$$;
