-- Queue publication only after the indexed-result RPC has promoted a verified
-- Knowledge source revision. The trigger keeps auto-publish atomic with the
-- indexing boundary while leaving serving publication to knowledge-worker.

create or replace function private.enqueue_web_scrape_auto_publication()
returns trigger
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
begin
  if new.state::text <> 'indexed'
     or old.state::text = 'indexed'
     or new.knowledge_source_id is null
     or new.promoted_revision_id is null
  then
    return new;
  end if;

  select job.* into v_job
  from public.web_scrape_jobs job
  where job.id = new.job_id
    and job.knowledge_space_id = new.knowledge_space_id
  for share;
  if v_job.id is null or v_job.request_options ->> 'autoPublish' <> 'true' then
    return new;
  end if;

  select source.* into v_source
  from public.knowledge_sources source
  where source.id = new.knowledge_source_id
    and source.knowledge_space_id = new.knowledge_space_id
    and source.is_active
  for update;
  if v_source.id is null
     or v_source.indexed_revision_id is distinct from new.promoted_revision_id
     or v_source.active_revision_id is not distinct from new.promoted_revision_id
  then
    return new;
  end if;

  if exists (
    select 1
    from public.knowledge_publication_jobs publication
    where publication.source_id = v_source.id
      and publication.knowledge_space_id = v_source.knowledge_space_id
      and publication.status in ('pending', 'processing')
  ) then
    return new;
  end if;

  insert into public.knowledge_publication_jobs (
    source_id,
    revision_id,
    action,
    idempotency_key,
    request_checksum,
    knowledge_space_id
  ) values (
    v_source.id,
    new.promoted_revision_id,
    'publish',
    md5(
      v_source.knowledge_space_id::text || ':publish:' ||
      v_source.id::text || ':' || new.promoted_revision_id::text
    )::uuid,
    encode(
      sha256(convert_to(v_source.id::text || ':' || new.promoted_revision_id::text, 'UTF8')),
      'hex'
    ),
    v_source.knowledge_space_id
  )
  on conflict (idempotency_key, knowledge_space_id) do update
    set revision_id = excluded.revision_id,
        request_checksum = excluded.request_checksum;

  update public.knowledge_sources
  set publication_action = 'publish',
      publication_failure_code = null,
      updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_source.knowledge_space_id;

  return new;
end;
$body$;

drop trigger if exists web_scrape_auto_publish_after_index
  on public.web_scrape_item_revisions;

create trigger web_scrape_auto_publish_after_index
after update of state on public.web_scrape_item_revisions
for each row
execute function private.enqueue_web_scrape_auto_publication();
