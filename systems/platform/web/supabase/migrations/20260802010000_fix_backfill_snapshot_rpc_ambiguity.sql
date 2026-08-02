-- Fix ambiguous parameter/column references in the Task 6 backfill RPCs.
-- Both functions had `source_id = source_id`-style comparisons plus unqualified
-- payload references whose names collide with knowledge_source_revisions
-- columns, raising SQLSTATE 42702 as soon as a matching source existed. The
-- parameter is referenced through the function name (plpgsql supports
-- function_name.parameter_name) so the public signature and grants stay the
-- same.

create or replace function public.backfill_knowledge_revision_snapshot(
  target_institution_id uuid,
  source_id uuid,
  revision_id uuid,
  title_snapshot text,
  content_storage_bucket text,
  content_storage_path text,
  content_checksum text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  target_revision public.knowledge_source_revisions%rowtype;
  existing_revision_count integer;
begin
  select * into locked_source
  from public.knowledge_sources s
  where s.id = backfill_knowledge_revision_snapshot.source_id
    and s.institution_id = target_institution_id
  for update;
  if locked_source.id is null then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;

  select * into target_revision
  from public.knowledge_source_revisions r
  where r.id = revision_id
    and r.institution_id = target_institution_id
    and r.source_id = backfill_knowledge_revision_snapshot.source_id
  for update;

  if target_revision.id is null then
    select count(*) into existing_revision_count
    from public.knowledge_source_revisions
    where institution_id = target_institution_id
      and knowledge_source_revisions.source_id = backfill_knowledge_revision_snapshot.source_id;
    if existing_revision_count > 0 then
      raise exception 'KNOWLEDGE_REVISION_NOT_FOUND';
    end if;
    insert into public.knowledge_source_revisions (
      id, institution_id, source_id, revision_number, status, content_checksum,
      title_snapshot, content_storage_bucket, content_storage_path
    ) values (
      revision_id, target_institution_id, backfill_knowledge_revision_snapshot.source_id,
      1, 'pending', backfill_knowledge_revision_snapshot.content_checksum,
      btrim(backfill_knowledge_revision_snapshot.title_snapshot),
      backfill_knowledge_revision_snapshot.content_storage_bucket,
      backfill_knowledge_revision_snapshot.content_storage_path
    );
    return true;
  end if;

  if target_revision.title_snapshot is null
     or target_revision.content_storage_path is null
  then
    update public.knowledge_source_revisions
    set title_snapshot = btrim(backfill_knowledge_revision_snapshot.title_snapshot),
        content_storage_bucket = backfill_knowledge_revision_snapshot.content_storage_bucket,
        content_storage_path = backfill_knowledge_revision_snapshot.content_storage_path,
        content_checksum = backfill_knowledge_revision_snapshot.content_checksum
    where id = target_revision.id and institution_id = target_institution_id;
    return true;
  end if;

  if target_revision.title_snapshot = btrim(backfill_knowledge_revision_snapshot.title_snapshot)
     and target_revision.content_storage_bucket = backfill_knowledge_revision_snapshot.content_storage_bucket
     and target_revision.content_storage_path = backfill_knowledge_revision_snapshot.content_storage_path
     and target_revision.content_checksum = backfill_knowledge_revision_snapshot.content_checksum
  then
    return false;
  end if;

  raise exception 'SNAPSHOT_CHECKSUM_CONFLICT';
end;
$$;

create or replace function public.finalize_knowledge_snapshot_backfill(
  target_institution_id uuid,
  source_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  locked_source public.knowledge_sources%rowtype;
  latest_complete public.knowledge_source_revisions%rowtype;
begin
  select * into locked_source
  from public.knowledge_sources s
  where s.id = finalize_knowledge_snapshot_backfill.source_id
    and s.institution_id = target_institution_id
  for update;
  if locked_source.id is null then
    raise exception using errcode = 'P0002', message = 'Knowledge source not found';
  end if;

  select * into latest_complete
  from public.knowledge_source_revisions r
  where r.institution_id = target_institution_id
    and r.source_id = finalize_knowledge_snapshot_backfill.source_id
    and r.title_snapshot is not null
    and r.content_storage_path is not null
  order by r.revision_number desc
  limit 1
  for update;

  if latest_complete.id is null then
    return;
  end if;

  update public.knowledge_sources
  set latest_revision_id = latest_complete.id,
      edit_version = greatest(edit_version, 1),
      updated_at = now()
  where id = source_id and institution_id = target_institution_id;
end;
$$;

revoke all on function public.backfill_knowledge_revision_snapshot(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.backfill_knowledge_revision_snapshot(uuid, uuid, uuid, text, text, text, text) to service_role;

revoke all on function public.finalize_knowledge_snapshot_backfill(uuid, uuid) from public, anon, authenticated;
grant execute on function public.finalize_knowledge_snapshot_backfill(uuid, uuid) to service_role;
