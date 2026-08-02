create or replace function public.match_knowledge_chunks_for_sources(
  target_institution_id uuid,
  allowed_source_ids uuid[],
  query_embedding extensions.vector(768),
  similarity_threshold double precision default 0.55,
  result_limit integer default 6
)
returns table (
  chunk_id uuid,
  source_id uuid,
  source_title text,
  content text,
  location jsonb,
  similarity double precision
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    chunk.id,
    chunk.source_id,
    source.title,
    chunk.content,
    chunk.location,
    (1 - (chunk.embedding OPERATOR(extensions.<=>) query_embedding))::double precision
  from public.knowledge_chunks chunk
  join public.knowledge_sources source
    on source.id = chunk.source_id
   and source.institution_id = chunk.institution_id
  where chunk.institution_id = target_institution_id
    and chunk.source_id = any(coalesce(allowed_source_ids, array[]::uuid[]))
    and source.is_active
    and source.status = 'ready'
    and chunk.revision_id = source.active_revision_id
    and 1 - (chunk.embedding OPERATOR(extensions.<=>) query_embedding) >= similarity_threshold
  order by chunk.embedding OPERATOR(extensions.<=>) query_embedding
  limit least(greatest(result_limit, 1), 6);
$$;

revoke all on function public.match_knowledge_chunks_for_sources(
  uuid, uuid[], extensions.vector, double precision, integer
) from public, anon, authenticated;

grant execute on function public.match_knowledge_chunks_for_sources(
  uuid, uuid[], extensions.vector, double precision, integer
) to service_role;
