-- Upgrades embedding dimensions from nomic-embed-text (768) to bge-m3 (1024).
-- Existing vectors are truncated/lost — data must be re-embedded after migration.

begin;

drop index if exists public.knowledge_chunks_embedding_hnsw_idx;
drop index if exists public.llamaindex_nodes_embedding_hnsw_idx;

alter table public.knowledge_chunks
  alter column embedding type extensions.vector(1024) using embedding::text::extensions.vector(1024);

do $$
begin
  if to_regclass('public.llamaindex_nodes') is not null then
    alter table public.llamaindex_nodes
      alter column embedding type extensions.vector(1024) using embedding::text::extensions.vector(1024);
  end if;
end;
$$;

do $$
begin
  if to_regclass('public.knowledge_ingestion_batches') is not null then
    alter table public.knowledge_ingestion_batches
      alter column embedding_dimensions set default 1024,
      drop constraint if exists knowledge_ingestion_batches_embedding_dimensions_check,
      add constraint knowledge_ingestion_batches_embedding_dimensions_check check (embedding_dimensions = 1024);
  end if;
end;
$$;

create or replace function public.match_knowledge_chunks_for_sources(
  target_institution_id uuid,
  allowed_source_ids uuid[],
  query_embedding extensions.vector(1024),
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

create index knowledge_chunks_embedding_hnsw_idx
  on public.knowledge_chunks using hnsw (embedding extensions.vector_cosine_ops);
do $$
begin
  if to_regclass('public.llamaindex_nodes') is not null then
    create index llamaindex_nodes_embedding_hnsw_idx
      on public.llamaindex_nodes using hnsw (embedding extensions.vector_cosine_ops);
  end if;
end;
$$;

commit;
