-- ---------------------------------------------------------------------------
-- Consolidate the duplicate Dukcapil/Antrean connection and enforce one
-- registration per canonical MCP endpoint globally.
--
-- 1. Align endpoint canonicalization with scripts/lib/mcp-endpoint-identity.mjs.
-- 2. In one transaction, lock related tables, verify and merge the known
--    Dukcapil/Antrean duplicate pair, and abort on any unhandled reference.
-- 3. Require a non-empty endpoint identity and enforce it with a global unique
--    index. The trigger recomputes the identity whenever endpoint or identity
--    is written.
--
-- The migration is executed by TypeORM inside a transaction. Every failure
-- raises an exception so the whole transaction rolls back.
-- ---------------------------------------------------------------------------

create or replace function private.canonical_mcp_endpoint(p_endpoint text)
returns text
language plpgsql
stable
set search_path to ''
as $$
declare
  v_match text[];
  v_scheme text;
  v_host text;
  v_port_text text;
  v_port integer;
  v_path text;
begin
  if p_endpoint is null or btrim(p_endpoint) = '' then
    return null;
  end if;
  v_match := regexp_match(
    btrim(p_endpoint),
    '^([A-Za-z][A-Za-z0-9+.-]*)://(\[[^\]]+\]|[^/:?#]+)(?::([0-9]+))?([^?#]*)(?:[?#].*)?$'
  );
  if v_match is null then
    return lower(rtrim(btrim(p_endpoint), '/'));
  end if;
  v_scheme := lower(v_match[1]);
  v_host := lower(v_match[2]);
  v_port_text := v_match[3];
  if v_port_text is not null then
    if length(ltrim(v_port_text, '0')) <= 5 then
      v_port := v_port_text::integer;
      if (v_scheme = 'http' and v_port = 80)
         or (v_scheme = 'https' and v_port = 443)
         or (v_scheme = 'ws' and v_port = 80)
         or (v_scheme = 'wss' and v_port = 443)
         or (v_scheme = 'ftp' and v_port = 21) then
        v_port_text := null;
      else
        v_port_text := v_port::text;
      end if;
    end if;
  end if;
  v_path := coalesce(nullif(v_match[4], ''), '/');
  v_path := rtrim(v_path, '/');
  if v_path = '' then
    v_path := '/';
  end if;
  v_host := coalesce(
    (select a.canonical from public.mcp_endpoint_aliases a where a.alias = v_host),
    v_host
  );
  return v_scheme || '://' || v_host || coalesce(':' || v_port_text, '') || v_path;
end;
$$;

-- Stop writers and wait for active requests before taking the snapshot used
-- by the consolidation checks. Tables are locked in a fixed alphabetical order.
lock table
  public.agent_form_drafts,
  public.agent_operations,
  public.agent_service_candidates,
  public.agent_service_offers,
  public.agent_service_form_settings,
  public.agent_service_plan_items,
  public.agent_service_sessions,
  public.agent_workflow_snapshots,
  public.audit_events,
  public.mcp_connections,
  public.mcp_document_policy_mappings,
  public.mcp_mutation_idempotency,
  public.mcp_skill_revisions,
  public.mcp_skills,
  public.mcp_tool_access_policies,
  public.mcp_tools,
  public.skill_tool_permissions
in exclusive mode;

do $$
declare
  v_group record;
  v_target public.mcp_connections%rowtype;
  v_source public.mcp_connections%rowtype;
  v_target_after public.mcp_connections%rowtype;
  v_target_id uuid;
  v_source_id uuid;
  v_pair_found boolean := false;
  v_count integer;
  v_bad_count integer;
  v_label text;
  v_source_skill_count integer;
  v_target_skill_count integer;
  v_mapping_count integer;
  v_source_sessions integer;
  v_updated_sessions integer;
  v_source_candidates integer;
  v_deleted_candidates integer;
  v_target_candidates_before integer;
  v_target_candidates_after integer;
  v_new_candidate_rows integer;
  v_removed_skills integer;
  v_removed_tools integer;
  v_deleted_connections integer;
  v_source_skill_ids uuid[];
  v_skill_map jsonb;
begin
  -- An empty canonical identity can never be registered safely.
  select count(*)::integer,
         string_agg(
           c.id::text || ':' || coalesce(i.slug::text, 'platform') || ':' || c.name,
           ', ' order by c.name
         )
    into v_count, v_label
    from public.mcp_connections c
    left join public.institutions i on i.id = c.institution_id
   where private.canonical_mcp_endpoint(c.endpoint) is null
      or btrim(private.canonical_mcp_endpoint(c.endpoint)) = '';
  if v_count > 0 then
    raise exception 'MCP_CONSOLIDATION_ABORTED: empty endpoint identity (%)', v_label;
  end if;

  -- Inspect every duplicate endpoint group. Only the exact Dukcapil/Antrean
  -- pair owned by the dukcapil institution is eligible for consolidation.
  for v_group in
    with members as (
      select c.id,
             c.name,
             c.owner_scope::text as owner_scope,
             c.institution_id,
             coalesce(i.slug::text, 'platform') as institution_slug,
             private.canonical_mcp_endpoint(c.endpoint) as identity
        from public.mcp_connections c
        left join public.institutions i on i.id = c.institution_id
    )
    select identity,
           count(*)::integer as member_count,
           string_agg(
             id::text || ':' || institution_slug || ':' || name,
             ', ' order by name
           ) as label
      from members
     group by identity
    having count(*) > 1
  loop
    if v_group.member_count <> 2 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: duplicate endpoint group is not a pair (%)',
        v_group.label;
    end if;
    select count(*)::integer
      into v_count
      from public.mcp_connections c
      join public.institutions i on i.id = c.institution_id
     where private.canonical_mcp_endpoint(c.endpoint) = v_group.identity
       and c.owner_scope = 'institution'
       and i.slug = 'dukcapil'
       and lower(btrim(c.name)) in ('dukcapil', 'antrean');
    if v_count <> 2 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: duplicate endpoint pair is ambiguous (%)',
        v_group.label;
    end if;

    select c.*
      into v_target
      from public.mcp_connections c
      join public.institutions i on i.id = c.institution_id
     where private.canonical_mcp_endpoint(c.endpoint) = v_group.identity
       and c.owner_scope = 'institution'
       and i.slug = 'dukcapil'
       and lower(btrim(c.name)) = 'dukcapil'
     limit 1;
    select c.*
      into v_source
      from public.mcp_connections c
      join public.institutions i on i.id = c.institution_id
     where private.canonical_mcp_endpoint(c.endpoint) = v_group.identity
       and c.owner_scope = 'institution'
       and i.slug = 'dukcapil'
       and lower(btrim(c.name)) = 'antrean'
     limit 1;
    if v_target.id is null
       or v_source.id is null
       or v_target.id = v_source.id
       or v_target.institution_id is distinct from v_source.institution_id
       or v_target.owner_scope <> 'institution'
       or v_source.owner_scope <> 'institution' then
      raise exception 'MCP_CONSOLIDATION_ABORTED: duplicate endpoint pair is ambiguous (%)',
        v_group.label;
    end if;
    if v_pair_found then
      raise exception 'MCP_CONSOLIDATION_ABORTED: multiple duplicate endpoint groups (%)',
        v_group.label;
    end if;
    v_pair_found := true;
    v_target_id := v_target.id;
    v_source_id := v_source.id;
  end loop;

  if v_pair_found then
    select * into v_target
      from public.mcp_connections
     where id = v_target_id;
    select * into v_source
      from public.mcp_connections
     where id = v_source_id;

    if v_target.status <> 'healthy' then
      raise exception 'MCP_CONSOLIDATION_ABORTED: target Dukcapil connection is not healthy';
    end if;
    if v_target.published_revision is null or v_target.published_revision <= 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: target Dukcapil connection is not published';
    end if;
    if v_source.published_revision is null or v_source.published_revision <= 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: source connection is not published';
    end if;

    select coalesce(array_agg(s.id), '{}'::uuid[])
      into v_source_skill_ids
      from public.mcp_skills s
     where s.connection_id = v_source_id;

    select count(*)::integer
      into v_source_skill_count
      from public.mcp_skill_revisions sr
      join public.mcp_skills ss on ss.id = sr.skill_id
     where sr.connection_id = v_source_id
       and sr.revision = v_source.published_revision
       and ss.is_active
       and not ss.admin_disabled;
    select count(*)::integer
      into v_target_skill_count
      from public.mcp_skill_revisions sr
      join public.mcp_skills ts on ts.id = sr.skill_id
     where sr.connection_id = v_target_id
       and sr.revision = v_target.published_revision
       and ts.is_active
       and not ts.admin_disabled;
    if v_source_skill_count = 0 or v_source_skill_count <> v_target_skill_count then
      raise exception
        'MCP_CONSOLIDATION_ABORTED: published skill sets differ (source=%, target=%)',
        v_source_skill_count, v_target_skill_count;
    end if;

    select count(*)::integer
      into v_bad_count
      from (
        select ss.id,
               sr.uri,
               sr.digest,
               (
                 select count(*)
                   from public.mcp_skill_revisions tr
                   join public.mcp_skills ts on ts.id = tr.skill_id
                  where tr.connection_id = v_target_id
                    and tr.revision = v_target.published_revision
                    and ts.connection_id = v_target_id
                    and ts.uri = sr.uri
                    and tr.uri = sr.uri
                    and tr.digest = sr.digest
                    and ts.is_active
                    and not ts.admin_disabled
               ) as matches
          from public.mcp_skill_revisions sr
          join public.mcp_skills ss on ss.id = sr.skill_id
         where sr.connection_id = v_source_id
           and sr.revision = v_source.published_revision
           and ss.is_active
           and not ss.admin_disabled
      ) source_skills
     where matches <> 1;
    if v_bad_count > 0 then
      raise exception
        'MCP_CONSOLIDATION_ABORTED: published skill URI/digest mapping is not unique (source=%, target=%)',
        v_source_id, v_target_id;
    end if;

    -- Compare the complete published tool contracts and effective toggles.
    select count(*)::integer
      into v_bad_count
      from (
        (
          select name, description, input_schema, capability_metadata,
                 operation_class, is_active, admin_disabled
            from public.mcp_tools
           where connection_id = v_source_id
             and discovery_revision = v_source.published_revision
          except
          select name, description, input_schema, capability_metadata,
                 operation_class, is_active, admin_disabled
            from public.mcp_tools
           where connection_id = v_target_id
             and discovery_revision = v_target.published_revision
        )
        union all
        (
          select name, description, input_schema, capability_metadata,
                 operation_class, is_active, admin_disabled
            from public.mcp_tools
           where connection_id = v_target_id
             and discovery_revision = v_target.published_revision
          except
          select name, description, input_schema, capability_metadata,
                 operation_class, is_active, admin_disabled
            from public.mcp_tools
           where connection_id = v_source_id
             and discovery_revision = v_source.published_revision
        )
      ) tool_diff;
    if v_bad_count > 0 then
      raise exception
        'MCP_CONSOLIDATION_ABORTED: published tool contracts differ (source=%, target=%)',
        v_source_id, v_target_id;
    end if;

    -- Compare effective tool permissions for the mapped published skills.
    select count(*)::integer
      into v_bad_count
      from (
        (
          select ps.uri, p.tool_name, p.is_shared
            from public.skill_tool_permissions p
            join public.mcp_skills ps on ps.id = p.skill_id
           where p.connection_id = v_source_id
          except
          select ts.uri, t.tool_name, t.is_shared
            from public.skill_tool_permissions t
            join public.mcp_skills ts on ts.id = t.skill_id
           where t.connection_id = v_target_id
             and ts.uri in (
               select uri from public.mcp_skills where connection_id = v_source_id
             )
        )
        union all
        (
          select ts.uri, t.tool_name, t.is_shared
            from public.skill_tool_permissions t
            join public.mcp_skills ts on ts.id = t.skill_id
           where t.connection_id = v_target_id
             and ts.uri in (
               select uri from public.mcp_skills where connection_id = v_source_id
             )
          except
          select ps.uri, p.tool_name, p.is_shared
            from public.skill_tool_permissions p
            join public.mcp_skills ps on ps.id = p.skill_id
           where p.connection_id = v_source_id
        )
      ) permission_diff;
    if v_bad_count > 0 then
      raise exception
        'MCP_CONSOLIDATION_ABORTED: effective skill tool permissions differ (source=%, target=%)',
        v_source_id, v_target_id;
    end if;

    -- These rows would be cascade-deleted through mcp_tools and must not be
    -- silently lost.
    if exists (
      select 1
        from public.mcp_document_policy_mappings p
        join public.mcp_tools t on t.id = p.tool_id
       where t.connection_id = v_source_id
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled document policy on source connection %',
        v_source_id;
    end if;
    if exists (
      select 1
        from public.mcp_tool_access_policies p
        join public.mcp_tools t on t.id = p.tool_id
       where t.connection_id = v_source_id
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled tool access policy on source connection %',
        v_source_id;
    end if;
    if exists (
      select 1
        from public.mcp_mutation_idempotency p
        join public.mcp_tools t on t.id = p.tool_id
       where t.connection_id = v_source_id
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled mutation idempotency on source connection %',
        v_source_id;
    end if;

    -- Offers, drafts, operations, plans, settings, and workflow snapshots that
    -- still point at the source are not migrated automatically.
    select count(*)::integer
      into v_bad_count
      from public.agent_service_offers o
     where o.connection_id = v_source_id
        or o.skill_id = any(v_source_skill_ids)
        or o.revision_id = any(v_source_skill_ids)
        or o.conversation_id in (
          select conversation_id
            from public.agent_service_sessions
           where active_connection_id = v_source_id
        );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source offers (%)', v_bad_count;
    end if;

    select count(*)::integer
      into v_bad_count
      from public.agent_form_drafts d
     where d.connection_id = v_source_id
        or d.skill_id = any(v_source_skill_ids)
        or d.skill_revision_id = any(v_source_skill_ids)
        or d.conversation_id in (
          select conversation_id
            from public.agent_service_sessions
           where active_connection_id = v_source_id
        );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source drafts (%)', v_bad_count;
    end if;

    select count(*)::integer
      into v_bad_count
      from public.agent_operations o
     where o.connection_id = v_source_id
        or o.skill_id = any(v_source_skill_ids)
        or o.skill_revision_id = any(v_source_skill_ids)
        or o.conversation_id in (
          select conversation_id
            from public.agent_service_sessions
           where active_connection_id = v_source_id
        );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source operations (%)', v_bad_count;
    end if;

    select count(*)::integer
      into v_bad_count
      from public.agent_service_plan_items p
     where p.skill_id = any(v_source_skill_ids)
        or p.conversation_id in (
          select conversation_id
            from public.agent_service_sessions
           where active_connection_id = v_source_id
        );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source service plan items (%)',
        v_bad_count;
    end if;

    select count(*)::integer
      into v_bad_count
      from public.agent_service_form_settings p
     where p.skill_id = any(v_source_skill_ids);
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source form settings (%)', v_bad_count;
    end if;

    select count(*)::integer
      into v_bad_count
      from public.agent_workflow_snapshots ws
     where ws.conversation_id in (
             select conversation_id
               from public.agent_service_sessions
              where active_connection_id = v_source_id
           )
       and (
         ws.skill_state::text like '%' || v_source_id::text || '%'
         or exists (
           select 1
             from public.mcp_skills s
            where s.connection_id = v_source_id
              and ws.skill_state::text like '%' || s.id::text || '%'
         )
       );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled workflow snapshot references (%)',
        v_bad_count;
    end if;

    -- Map every active published source skill to exactly one target skill by
    -- URI and published digest.
    create temporary table mcp_skill_mapping_0025 (
      source_skill_id uuid primary key,
      target_skill_id uuid not null,
      uri text not null,
      digest text not null
    ) on commit drop;

    insert into mcp_skill_mapping_0025 (
      source_skill_id, target_skill_id, uri, digest
    )
    select ss.id,
           ts.id,
           sr.uri,
           tr.digest
      from public.mcp_skill_revisions sr
      join public.mcp_skills ss
        on ss.id = sr.skill_id
       and ss.connection_id = v_source_id
       and ss.is_active
       and not ss.admin_disabled
      join public.mcp_skills ts
        on ts.connection_id = v_target_id
       and ts.uri = sr.uri
       and ts.is_active
       and not ts.admin_disabled
      join public.mcp_skill_revisions tr
        on tr.skill_id = ts.id
       and tr.connection_id = v_target_id
       and tr.revision = v_target.published_revision
       and tr.uri = sr.uri
       and tr.digest = sr.digest
     where sr.connection_id = v_source_id
       and sr.revision = v_source.published_revision;
    get diagnostics v_mapping_count = row_count;
    if v_mapping_count <> v_source_skill_count then
      raise exception 'MCP_CONSOLIDATION_ABORTED: temporary skill mapping is incomplete (%)',
        v_mapping_count;
    end if;

    select count(*)::integer
      into v_source_sessions
      from public.agent_service_sessions
     where active_connection_id = v_source_id;

    select count(*)::integer
      into v_bad_count
      from public.agent_service_sessions ss
      left join mcp_skill_mapping_0025 m
        on m.source_skill_id = ss.active_skill_id
     where ss.active_connection_id = v_source_id
       and (
         m.source_skill_id is null
         or ss.active_skill_id is null
         or ss.active_digest is distinct from m.digest
       );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled or digest-mismatched source sessions (%)',
        v_bad_count;
    end if;

    if exists (
      select 1
        from public.agent_service_sessions ss
       where ss.active_connection_id is distinct from v_source_id
         and (
           ss.active_skill_id = any(v_source_skill_ids)
           or ss.active_revision_id = any(v_source_skill_ids)
         )
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source skill reference in session';
    end if;

    select count(*)::integer
      into v_source_candidates
      from public.agent_service_candidates
     where connection_id = v_source_id;

    select count(*)::integer
      into v_bad_count
      from public.agent_service_candidates c
      left join mcp_skill_mapping_0025 m on m.source_skill_id = c.skill_id
     where c.connection_id = v_source_id
       and m.source_skill_id is null;
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unmapped source service candidates (%)',
        v_bad_count;
    end if;

    if exists (
      select 1
        from public.agent_service_candidates c
       where c.connection_id is distinct from v_source_id
         and c.skill_id = any(v_source_skill_ids)
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: unhandled source skill reference in candidate';
    end if;

    select count(*)::integer
      into v_target_candidates_before
      from public.agent_service_candidates
     where connection_id = v_target_id;

    select count(*)::integer
      into v_new_candidate_rows
      from (
        select distinct c.conversation_id, m.target_skill_id
          from public.agent_service_candidates c
          join mcp_skill_mapping_0025 m on m.source_skill_id = c.skill_id
         where c.connection_id = v_source_id
           and not exists (
             select 1
               from public.agent_service_candidates d
              where d.conversation_id = c.conversation_id
                and d.skill_id = m.target_skill_id
                and d.connection_id = v_target_id
           )
      ) new_rows;

    insert into public.agent_service_candidates (
      conversation_id, skill_id, connection_id, first_served_at, last_served_at
    )
    select c.conversation_id,
           m.target_skill_id,
           v_target_id,
           min(c.first_served_at),
           max(c.last_served_at)
      from public.agent_service_candidates c
      join mcp_skill_mapping_0025 m on m.source_skill_id = c.skill_id
     where c.connection_id = v_source_id
     group by c.conversation_id, m.target_skill_id
    on conflict (conversation_id, skill_id, connection_id) do update
    set first_served_at = least(
      public.agent_service_candidates.first_served_at,
      excluded.first_served_at
    ),
    last_served_at = greatest(
      public.agent_service_candidates.last_served_at,
      excluded.last_served_at
    );

    select count(*)::integer
      into v_bad_count
      from public.agent_service_candidates c
      join mcp_skill_mapping_0025 m on m.source_skill_id = c.skill_id
      left join public.agent_service_candidates d
        on d.conversation_id = c.conversation_id
       and d.skill_id = m.target_skill_id
       and d.connection_id = v_target_id
     where c.connection_id = v_source_id
       and (
         d.conversation_id is null
         or d.first_served_at > c.first_served_at
         or d.last_served_at < c.last_served_at
       );
    if v_bad_count > 0 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: candidate timestamps were not merged (%)',
        v_bad_count;
    end if;

    delete from public.agent_service_candidates
     where connection_id = v_source_id;
    get diagnostics v_deleted_candidates = row_count;
    if v_deleted_candidates <> v_source_candidates then
      raise exception 'MCP_CONSOLIDATION_ABORTED: candidate delete count mismatch';
    end if;

    select count(*)::integer
      into v_target_candidates_after
      from public.agent_service_candidates
     where connection_id = v_target_id;
    if v_target_candidates_after <> v_target_candidates_before + v_new_candidate_rows then
      raise exception 'MCP_CONSOLIDATION_ABORTED: candidate total mismatch after merge';
    end if;
    if exists (
      select 1
        from public.agent_service_candidates
       where connection_id = v_source_id
          or skill_id = any(v_source_skill_ids)
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: source candidate references remain';
    end if;

    update public.agent_service_sessions ss
       set active_connection_id = v_target_id,
           active_skill_id = m.target_skill_id,
           active_revision_id = m.target_skill_id,
           active_skill_name = coalesce(
             (
               select tr.name
                 from public.mcp_skill_revisions tr
                where tr.skill_id = m.target_skill_id
                  and tr.revision = v_target.published_revision
             ),
             ss.active_skill_name
           ),
           active_institution_name = coalesce(
             (
               select i.name
                 from public.institutions i
                where i.id = v_target.institution_id
             ),
             v_target.name
           ),
           active_skill_revision = v_target.published_revision,
           active_digest = m.digest,
           updated_at = now()
      from mcp_skill_mapping_0025 m
     where ss.active_connection_id = v_source_id
       and ss.active_skill_id = m.source_skill_id;
    get diagnostics v_updated_sessions = row_count;
    if v_updated_sessions <> v_source_sessions then
      raise exception 'MCP_CONSOLIDATION_ABORTED: session update count mismatch (%)',
        v_updated_sessions;
    end if;

    if exists (
      select 1
        from public.agent_service_sessions
       where active_connection_id = v_source_id
          or active_skill_id = any(v_source_skill_ids)
          or active_revision_id = any(v_source_skill_ids)
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: source session references remain';
    end if;

    if exists (
      select 1
        from public.agent_service_offers o
       where o.connection_id = v_source_id
          or o.skill_id = any(v_source_skill_ids)
          or o.revision_id = any(v_source_skill_ids)
    ) or exists (
      select 1
        from public.agent_form_drafts d
       where d.connection_id = v_source_id
          or d.skill_id = any(v_source_skill_ids)
          or d.skill_revision_id = any(v_source_skill_ids)
    ) or exists (
      select 1
        from public.agent_operations o
       where o.connection_id = v_source_id
          or o.skill_id = any(v_source_skill_ids)
          or o.skill_revision_id = any(v_source_skill_ids)
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: operational source references remain';
    end if;

    select jsonb_agg(
      jsonb_build_object(
        'sourceSkillId', source_skill_id,
        'targetSkillId', target_skill_id,
        'uri', uri,
        'digest', digest
      )
      order by uri
    )
      into v_skill_map
      from mcp_skill_mapping_0025;

    select count(*)::integer
      into v_removed_skills
      from public.mcp_skills
     where connection_id = v_source_id;
    select count(*)::integer
      into v_removed_tools
      from public.mcp_tools
     where connection_id = v_source_id;

    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      v_target.institution_id,
      v_target.created_by,
      'mcp.connection_merged',
      'mcp_connection',
      v_target_id::text,
      'success',
      jsonb_build_object(
        'owner_scope', 'institution',
        'portal', 'migration',
        'object', 'mcp_connection',
        'sourceConnectionId', v_source_id,
        'targetConnectionId', v_target_id,
        'sessionsMoved', v_updated_sessions,
        'candidatesMoved', v_deleted_candidates,
        'candidatesMerged', v_deleted_candidates - v_new_candidate_rows,
        'candidatesAdded', v_new_candidate_rows,
        'offersMoved', 0,
        'draftsMoved', 0,
        'operationsMoved', 0,
        'removedSkills', v_removed_skills,
        'removedTools', v_removed_tools,
        'skills', coalesce(v_skill_map, '[]'::jsonb)
      )
    );

    delete from public.mcp_connections
     where id = v_source_id;
    get diagnostics v_deleted_connections = row_count;
    if v_deleted_connections <> 1 then
      raise exception 'MCP_CONSOLIDATION_ABORTED: source connection delete failed';
    end if;

    if exists (
      select 1 from public.mcp_skills where connection_id = v_source_id
    ) or exists (
      select 1 from public.mcp_tools where connection_id = v_source_id
    ) or exists (
      select 1 from public.mcp_skill_revisions where connection_id = v_source_id
    ) or exists (
      select 1 from public.skill_tool_permissions where connection_id = v_source_id
    ) then
      raise exception 'MCP_CONSOLIDATION_ABORTED: source catalogue rows remain after delete';
    end if;

    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      v_target.institution_id,
      v_target.created_by,
      'mcp.connection_deleted',
      'mcp_connection',
      v_source_id::text,
      'success',
      jsonb_build_object(
        'owner_scope', 'institution',
        'portal', 'migration',
        'object', 'mcp_connection',
        'sourceConnectionId', v_source_id,
        'targetConnectionId', v_target_id,
        'sourceName', v_source.name,
        'reason', 'consolidated_duplicate_endpoint',
        'sessionsMoved', v_updated_sessions,
        'candidatesMoved', v_deleted_candidates,
        'candidatesMerged', v_deleted_candidates - v_new_candidate_rows,
        'candidatesAdded', v_new_candidate_rows,
        'offersMoved', 0,
        'draftsMoved', 0,
        'operationsMoved', 0
      )
    );

    select * into v_target_after
      from public.mcp_connections
     where id = v_target_id;
    if v_target_after.id is null
       or v_target_after.published_revision is distinct from v_target.published_revision
       or v_target_after.discovery_revision is distinct from v_target.discovery_revision then
      raise exception 'MCP_CONSOLIDATION_ABORTED: target Dukcapil publication changed';
    end if;
    if (
      select count(*)::integer
        from public.mcp_skill_revisions sr
        join public.mcp_skills ts on ts.id = sr.skill_id
       where sr.connection_id = v_target_id
         and sr.revision = v_target.published_revision
         and ts.is_active
         and not ts.admin_disabled
    ) <> v_target_skill_count then
      raise exception 'MCP_CONSOLIDATION_ABORTED: target published skill set changed';
    end if;

    drop table mcp_skill_mapping_0025;
  end if;
end;
$$;

-- Report collisions produced by the aligned canonicalization before rewriting
-- stored identities. The report contains identifiers, slugs, and names only.
do $$
declare
  v_label text;
begin
  select string_agg(g.label, '; ' order by g.label)
    into v_label
    from (
      select string_agg(
               c.id::text || ':' || coalesce(i.slug::text, 'platform') || ':' || c.name,
               ', ' order by c.name
             ) as label
        from public.mcp_connections c
        left join public.institutions i on i.id = c.institution_id
       where private.canonical_mcp_endpoint(c.endpoint) is null
          or btrim(private.canonical_mcp_endpoint(c.endpoint)) = ''
       group by private.canonical_mcp_endpoint(c.endpoint)
    ) g;
  if v_label is not null then
    raise exception 'MCP_ENDPOINT_IDENTITY_REQUIRED: %', v_label;
  end if;

  select string_agg(g.label, '; ' order by g.label)
    into v_label
    from (
      select string_agg(
               c.id::text || ':' || coalesce(i.slug::text, 'platform') || ':' || c.name,
               ', ' order by c.name
             ) as label
        from public.mcp_connections c
        left join public.institutions i on i.id = c.institution_id
       group by private.canonical_mcp_endpoint(c.endpoint)
      having count(*) > 1
    ) g;
  if v_label is not null then
    raise exception 'MCP_ENDPOINT_IDENTITY_COLLISION: %', v_label;
  end if;
end;
$$;

update public.mcp_connections
   set endpoint_identity = private.canonical_mcp_endpoint(endpoint)
 where endpoint_identity is distinct from private.canonical_mcp_endpoint(endpoint);

alter table public.mcp_connections
  alter column endpoint_identity set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.mcp_connections'::regclass
      and conname = 'mcp_connections_endpoint_identity_check'
  ) then
    alter table public.mcp_connections
      add constraint mcp_connections_endpoint_identity_check
      check (char_length(btrim(endpoint_identity)) > 0);
  end if;
end;
$$;

create or replace function private.set_mcp_endpoint_identity()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  new.endpoint_identity := private.canonical_mcp_endpoint(new.endpoint);
  if new.endpoint_identity is null or btrim(new.endpoint_identity) = '' then
    raise exception using
      errcode = '23514',
      message = 'MCP_ENDPOINT_IDENTITY_REQUIRED';
  end if;
  return new;
end;
$$;

drop trigger if exists mcp_connections_endpoint_identity on public.mcp_connections;
create trigger mcp_connections_endpoint_identity
  before insert or update of endpoint, endpoint_identity on public.mcp_connections
  for each row execute function private.set_mcp_endpoint_identity();

create or replace function private.assert_mcp_endpoint_owner_unique()
returns trigger
language plpgsql
set search_path to ''
as $$
declare
  v_conflict uuid;
begin
  if new.endpoint_identity is null then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.endpoint_identity, 0));
  select c.id into v_conflict
  from public.mcp_connections c
  where c.endpoint_identity = new.endpoint_identity
    and c.id <> new.id
  limit 1;
  if v_conflict is not null then
    raise exception using
      errcode = '23505',
      message = 'MCP_ENDPOINT_ALREADY_REGISTERED';
  end if;
  return new;
end;
$$;

drop trigger if exists mcp_connections_endpoint_owner_unique on public.mcp_connections;
create trigger mcp_connections_endpoint_owner_unique
  before insert or update of endpoint, endpoint_identity on public.mcp_connections
  for each row execute function private.assert_mcp_endpoint_owner_unique();

drop index if exists public.mcp_connections_endpoint_identity_idx;
drop index if exists public.mcp_connections_endpoint_identity_key;
create unique index mcp_connections_endpoint_identity_key
  on public.mcp_connections (endpoint_identity);
