do $$
declare
  missing_count bigint;
begin
  select count(*) into missing_count
  from (
    select distinct
      source.institution_id,
      source.id as source_id,
      source.active_revision_id,
      scope.agent_id
    from public.knowledge_sources source
    join public.agent_knowledge_scopes scope
      on scope.institution_id = source.institution_id
     and scope.source_id = source.id
    join public.agents agent
      on agent.id = scope.agent_id
     and agent.institution_id = scope.institution_id
    where source.is_active
      and source.serving_state in ('serving', 'pending_deactivation')
      and agent.active_version_id is not null
      and agent.status = 'published'
  ) target
  where not exists (
      select 1
      from public.lightrag_document_mappings mapping
      where mapping.institution_id = target.institution_id
        and mapping.agent_id = target.agent_id
        and mapping.source_id = target.source_id
        and mapping.revision_id = target.active_revision_id
        and mapping.state in ('serving', 'deleting')
    );
  if missing_count <> 0 then
    raise exception 'LIGHTRAG_CUTOVER_ACTIVE_MAPPING_GAP:%', missing_count;
  end if;
  if exists (
    select 1
    from public.knowledge_jobs
    where status in ('pending', 'processing')
  ) then
    raise exception 'LIGHTRAG_CUTOVER_JOBS_NOT_DRAINED';
  end if;
end;
$$;

drop function if exists public.match_documents(extensions.vector, integer, jsonb);
drop function if exists public.activate_knowledge_ingestion_batches(uuid, uuid[]);
drop table public.llamaindex_nodes;
drop function if exists public.set_llamaindex_node_batch();
drop table public.knowledge_ingestion_batches;
drop type public.knowledge_batch_status;
