-- A LightRAG document is terminally deleted and cannot be resurrected under
-- the same document key. Keep deleted mapping history, but allow a later
-- publication of the same revision to create a fresh remote document key.
alter table public.lightrag_document_mappings
  drop constraint if exists lightrag_document_mappings_agent_id_revision_id_pipeline_ha_key;

create unique index if not exists lightrag_mappings_live_revision_pipeline_key
  on public.lightrag_document_mappings (agent_id, revision_id, pipeline_hash)
  where state <> 'deleted'::public.lightrag_document_state;
