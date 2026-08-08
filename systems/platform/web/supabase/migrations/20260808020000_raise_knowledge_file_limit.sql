-- Keep the database and Storage bucket aligned with the 100 MiB knowledge
-- upload policy. The hosted Supabase plan may still impose a lower global
-- limit; this migration only removes the application-level 20 MiB ceiling.

alter table public.knowledge_sources
  drop constraint if exists knowledge_sources_byte_size_check,
  add constraint knowledge_sources_byte_size_check
    check (byte_size is null or byte_size between 0 and 104857600);

update storage.buckets
set file_size_limit = 104857600
where id = 'knowledge-files';
