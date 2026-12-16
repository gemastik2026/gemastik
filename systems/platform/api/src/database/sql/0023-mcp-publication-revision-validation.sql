-- ---------------------------------------------------------------------------
-- Publication must retire services that disappeared from the new revision.
--
-- A new publication keeps sessions for skills whose published identity and
-- digest are unchanged, while sessions and pending offers tied to removed or
-- changed skills are closed immediately. Removed skill rows are deactivated
-- without turning them into an explicit admin choice.
-- ---------------------------------------------------------------------------

create or replace function public.set_mcp_connection_publication(
  p_actor_id uuid,
  p_connection_id uuid,
  p_published boolean,
  p_expected_discovery_revision integer
) returns public.mcp_connections
language plpgsql
security definer
set search_path to ''
as $$
declare
  connection_row public.mcp_connections%rowtype;
  v_has_active_tool boolean;
  v_invalid_tool text;
  v_conversation record;
begin
  if p_published is null then
    raise exception 'MCP_PUBLICATION_STATE_INVALID';
  end if;
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );

  if p_published then
    if p_expected_discovery_revision is null
       or p_expected_discovery_revision <> connection_row.discovery_revision then
      raise exception using
        errcode = '40001',
        message = 'MCP_PUBLICATION_REVISION_CONFLICT';
    end if;
    select exists (
      select 1 from public.mcp_tools t
      where t.connection_id = p_connection_id
        and t.discovery_revision = connection_row.discovery_revision
        and t.is_active
    ) into v_has_active_tool;
    if connection_row.discovery_revision <= 0 or not v_has_active_tool then
      raise exception using
        errcode = '55000',
        message = 'MCP_PUBLICATION_DISCOVERY_REQUIRED';
    end if;
    select t.name into v_invalid_tool
      from public.mcp_tools t
     where t.connection_id = p_connection_id
       and t.discovery_revision = connection_row.discovery_revision
       and t.is_active
       and (
         t.operation_class not in ('read', 'draft', 'transaction')
         or t.capability_metadata->>'gov.gemastik/operationClass' is distinct from t.operation_class
         or t.capability_metadata->>'gov.gemastik/operationRole' is null
         or (
           t.operation_class = 'read'
           and t.capability_metadata->>'gov.gemastik/operationRole' not in ('read', 'status', 'reconciliation')
         )
         or (
           t.operation_class = 'draft'
           and t.capability_metadata->>'gov.gemastik/operationRole' not in ('validation', 'draft')
         )
         or (
           t.operation_class = 'transaction'
           and t.capability_metadata->>'gov.gemastik/operationRole' <> 'submission'
         )
       )
     limit 1;
    if v_invalid_tool is not null then
      raise exception using
        errcode = '23514',
        message = 'MCP_PUBLICATION_CONTRACT_INVALID';
    end if;
    if connection_row.published_revision is not distinct from connection_row.discovery_revision then
      return connection_row;
    end if;
    update public.mcp_connections
    set published_revision = discovery_revision,
        published_at = now(),
        published_by = p_actor_id,
        updated_at = now()
    where id = p_connection_id
    returning * into connection_row;

    -- Pending offers were issued against the previous published revision and
    -- must not be approved after the published revision changes.
    update public.agent_service_offers
    set state = 'unavailable', decided_at = now()
    where state = 'pending'
      and (
        connection_id = p_connection_id
        or skill_id in (
          select id from public.mcp_skills where connection_id = p_connection_id
        )
      );

    -- Skills absent from the newly published revision leave the live catalog.
    update public.mcp_skills s
    set is_active = false,
        updated_at = now()
    where s.connection_id = p_connection_id
      and not exists (
        select 1
        from public.mcp_skill_revisions sr
        where sr.skill_id = s.id
          and sr.revision = connection_row.discovery_revision
      );

    -- Keep valid sessions on the new revision pointer. End sessions whose
    -- skill disappeared, was disabled, or changed digest in this publication.
    for v_conversation in
      select conversation_id, active_skill_id, active_digest
      from public.agent_service_sessions
      where active_connection_id = p_connection_id
    loop
      if exists (
        select 1
        from public.mcp_skills s
        join public.mcp_skill_revisions sr
          on sr.skill_id = s.id
         and sr.revision = connection_row.discovery_revision
        join public.institutions i on i.id = connection_row.institution_id
        where s.id = v_conversation.active_skill_id
          and s.connection_id = p_connection_id
          and s.is_active
          and not s.admin_disabled
          and i.status = 'active'
          and (
            v_conversation.active_digest is null
            or v_conversation.active_digest = ''
            or sr.digest = v_conversation.active_digest
          )
      ) then
        update public.agent_service_sessions
        set active_skill_revision = connection_row.discovery_revision,
            updated_at = now()
        where conversation_id = v_conversation.conversation_id;
      else
        perform public.end_agent_service_with_reason(
          v_conversation.conversation_id, 'revoked'
        );
      end if;
    end loop;

    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
      'mcp.connection_published', connection_row.owner_scope, connection_row.institution_id,
      null, connection_row.owner_scope = 'institution', 'mcp_connection',
      p_connection_id::text, 'success',
      jsonb_build_object('publishedRevision', connection_row.published_revision)
    );
    return connection_row;
  end if;

  if connection_row.published_revision is null then
    return connection_row;
  end if;

  if p_expected_discovery_revision is null
     or p_expected_discovery_revision <> connection_row.published_revision then
    raise exception using
      errcode = '40001',
      message = 'MCP_PUBLICATION_REVISION_CONFLICT';
  end if;

  update public.mcp_connections
  set published_revision = null,
      published_at = null,
      published_by = null,
      updated_at = now()
  where id = p_connection_id
  returning * into connection_row;

  update public.agent_service_offers
  set state = 'unavailable', decided_at = now()
  where state = 'pending' and connection_id = p_connection_id;

  for v_conversation in
    select conversation_id
    from public.agent_service_sessions
    where active_connection_id = p_connection_id
  loop
    perform public.end_agent_service_with_reason(v_conversation.conversation_id, 'revoked');
  end loop;

  update public.agent_service_offers
  set state = 'unavailable', decided_at = now()
  where state = 'pending'
    and skill_id in (
      select id from public.mcp_skills where connection_id = p_connection_id
    );

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.connection_unpublished', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object('publishedRevision', null)
  );
  return connection_row;
end;
$$;
