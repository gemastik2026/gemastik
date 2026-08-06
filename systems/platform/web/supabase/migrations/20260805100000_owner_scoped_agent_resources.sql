-- Task 2: replace the text global Knowledge Space with an immutable owner
-- boundary shared by Knowledge, Web Scraping, Skills, and MCP resources.

do $owner_scoped_cutover_precondition$
declare
  table_name text;
  row_count bigint;
begin
  -- The state setter is private/service-role-only, so the migration itself is
  -- the only actor that can enter maintenance during this atomic cutover.
  update public.knowledge_cutover_state
  set mode = 'maintenance', checkpoint = 'owner-scoped-resource-cutover', updated_at = now()
  where id = 'global';

  if not exists (
    select 1 from public.knowledge_cutover_state
    where id = 'global' and mode = 'maintenance'
  ) then
    raise exception 'OWNER_SCOPED_CUTOVER_REQUIRES_EMPTY: knowledge_cutover_state is not maintenance';
  end if;

  foreach table_name in array array[
    'knowledge_sources', 'knowledge_source_revisions',
    'knowledge_chunks', 'knowledge_jobs', 'knowledge_upload_batches',
    'knowledge_parse_drafts', 'knowledge_indexed_documents',
    'knowledge_publication_jobs', 'lightrag_document_mappings',
    'lightrag_reindex_campaigns', 'lightrag_reindex_campaign_items',
    'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
    'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys',
    'web_scrape_workers'
  ] loop
    execute format('select count(*) from public.%I', table_name)
      into row_count;
    if row_count <> 0 then
      raise exception 'OWNER_SCOPED_CUTOVER_REQUIRES_EMPTY: % has % rows',
        table_name, row_count;
    end if;
  end loop;

  -- The legacy singleton is consumed below; any shape other than the one
  -- migration-owned row is treated as an unsafe cutover.
  select count(*) into row_count
  from public.knowledge_spaces
  where id = 'global';
  if row_count <> 1 then
    raise exception 'OWNER_SCOPED_CUTOVER_REQUIRES_EMPTY: knowledge_spaces has % legacy global rows', row_count;
  end if;

  if exists (
    select 1 from public.knowledge_jobs
    where lease_owner is not null or lease_expires_at is not null
  ) or exists (
    select 1 from public.knowledge_publication_jobs
    where lease_owner is not null or lease_expires_at is not null
  ) or exists (
    select 1 from public.web_scrape_runs
    where lease_owner is not null or lease_expires_at is not null
  ) then
    raise exception 'OWNER_SCOPED_CUTOVER_REQUIRES_EMPTY: active_leases has rows';
  end if;
end
$owner_scoped_cutover_precondition$;

do $drop_owner_dependent_objects$
declare
  affected constant text[] := array[
    'knowledge_sources', 'knowledge_source_revisions',
    'knowledge_chunks', 'knowledge_jobs', 'knowledge_upload_batches',
    'knowledge_parse_drafts', 'knowledge_indexed_documents',
    'knowledge_publication_jobs', 'lightrag_document_mappings',
    'lightrag_reindex_campaigns', 'lightrag_reindex_campaign_items',
    'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
    'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys',
    'web_scrape_workers'
  ];
  item record;
begin
  for item in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public' and tablename = any(affected)
  loop
    execute format('drop policy if exists %I on %I.%I', item.policyname, item.schemaname, item.tablename);
  end loop;

  -- Drop all FKs touching the cutover graph. They are reinstalled below with
  -- the Space key included, which prevents cross-Space parent/child joins.
  for item in
    select c.conrelid::regclass as relation_name, c.conname
    from pg_constraint c
    join pg_class rel on rel.oid = c.conrelid
    join pg_namespace rel_ns on rel_ns.oid = rel.relnamespace
    where c.contype = 'f'
      and (
        (rel_ns.nspname = 'public' and rel.relname = any(affected))
        or exists (
          select 1
          from pg_class ref_rel
          join pg_namespace ref_ns on ref_ns.oid = ref_rel.relnamespace
          where ref_rel.oid = c.confrelid
            and ref_ns.nspname = 'public'
            and ref_rel.relname = any(affected)
        )
      )
  loop
    execute format('alter table %s drop constraint if exists %I', item.relation_name, item.conname);
  end loop;

  -- Remove the old singleton/global checks and indexes before changing the
  -- column type. Primary keys remain in place.
  for item in
    select c.conrelid::regclass as relation_name, c.conname
    from pg_constraint c
    join pg_class rel on rel.oid = c.conrelid
    join pg_namespace rel_ns on rel_ns.oid = rel.relnamespace
    where c.contype = 'c'
      and rel_ns.nspname = 'public'
      and (rel.relname = any(affected) or rel.relname = 'knowledge_spaces')
      and (pg_get_constraintdef(c.oid) ilike '%knowledge_space_id%'
        or pg_get_constraintdef(c.oid) ilike '%global%')
  loop
    execute format('alter table %s drop constraint if exists %I', item.relation_name, item.conname);
  end loop;

  for item in
    select i.indexrelid::regclass as index_name
    from pg_index i
    join pg_class rel on rel.oid = i.indrelid
    join pg_namespace rel_ns on rel_ns.oid = rel.relnamespace
    where rel_ns.nspname = 'public'
      and (rel.relname = any(affected) or rel.relname = 'knowledge_spaces')
      and not i.indisprimary
      and not exists (select 1 from pg_constraint c where c.conindid = i.indexrelid)
      and (pg_get_indexdef(i.indexrelid) ilike '%knowledge_space_id%'
        or pg_get_indexdef(i.indexrelid) ilike '%global%')
  loop
    execute format('drop index if exists %s', item.index_name);
  end loop;
end
$drop_owner_dependent_objects$;

-- Replace the old text singleton without dropping the relation that historical
-- function bodies reference. The expected legacy row is removed only after
-- the emptiness guard above has passed.
delete from public.knowledge_spaces where id = 'global';
alter table public.knowledge_spaces
  drop constraint if exists knowledge_spaces_id_check,
  alter column id drop default,
  alter column id type uuid using null::uuid,
  alter column id set default gen_random_uuid();
alter table public.knowledge_spaces
  add column owner_scope public.skill_owner_scope not null default 'platform',
  add column institution_id uuid references public.institutions(id) on delete restrict,
  add constraint knowledge_spaces_owner_shape check (
    (owner_scope = 'platform' and institution_id is null)
    or
    (owner_scope = 'institution' and institution_id is not null)
  );
alter table public.knowledge_spaces alter column owner_scope drop default;

create unique index knowledge_spaces_one_platform
  on public.knowledge_spaces (owner_scope)
  where owner_scope = 'platform';
create unique index knowledge_spaces_one_institution
  on public.knowledge_spaces (institution_id)
  where owner_scope = 'institution';

insert into public.knowledge_spaces (owner_scope, institution_id)
values ('platform', null);

do $convert_owner_columns$
declare
  table_name text;
begin
  foreach table_name in array array[
    'knowledge_sources', 'knowledge_source_revisions',
    'knowledge_chunks', 'knowledge_jobs', 'knowledge_upload_batches',
    'knowledge_parse_drafts', 'knowledge_indexed_documents',
    'knowledge_publication_jobs', 'lightrag_document_mappings',
    'lightrag_reindex_campaigns', 'lightrag_reindex_campaign_items',
    'web_scrape_jobs', 'web_scrape_runs', 'web_scrape_items',
    'web_scrape_item_revisions', 'web_scrape_result_artifacts',
    'web_scrape_map_selections', 'web_scrape_idempotency_keys',
    'web_scrape_workers'
  ] loop
    execute format(
      'alter table public.%I alter column knowledge_space_id type uuid using null::uuid',
      table_name
    );
    execute format(
      'alter table public.%I alter column knowledge_space_id set not null',
      table_name
    );
    execute format(
      'alter table public.%I add constraint %I foreign key (knowledge_space_id) references public.knowledge_spaces(id) on delete restrict',
      table_name, table_name || '_knowledge_space_fkey'
    );
    if table_name = 'web_scrape_workers' then
      execute 'alter table public.web_scrape_workers add constraint web_scrape_workers_owner_key unique (worker_id, knowledge_space_id)';
    else
      execute format(
        'alter table public.%I add constraint %I unique (id, knowledge_space_id)',
        table_name, table_name || '_id_space_key'
      );
    end if;
  end loop;
end
$convert_owner_columns$;

-- Same-Space referential integrity for the complete resource graph.
alter table public.knowledge_sources
  add constraint knowledge_sources_active_revision_space_fkey
    foreign key (active_revision_id, id)
    references public.knowledge_source_revisions(id, source_id),
  add constraint knowledge_sources_latest_revision_space_fkey
    foreign key (latest_revision_id, id)
    references public.knowledge_source_revisions(id, source_id),
  add constraint knowledge_sources_indexed_revision_space_fkey
    foreign key (indexed_revision_id, id)
    references public.knowledge_source_revisions(id, source_id);

alter table public.knowledge_source_revisions
  add constraint knowledge_revisions_id_space_key unique (id, knowledge_space_id),
  add constraint knowledge_revisions_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade;

alter table public.knowledge_chunks
  add constraint knowledge_chunks_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_chunks_revision_space_fkey
    foreign key (revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete cascade;

alter table public.knowledge_jobs
  add constraint knowledge_jobs_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_jobs_revision_space_fkey
    foreign key (revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_jobs_draft_space_fkey
    foreign key (draft_id, knowledge_space_id)
    references public.knowledge_parse_drafts(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_jobs_mapping_space_fkey
    foreign key (mapping_id, knowledge_space_id)
    references public.lightrag_document_mappings(id, knowledge_space_id) on delete cascade;

alter table public.knowledge_upload_batches
  add constraint knowledge_upload_batches_owner_key unique (id, knowledge_space_id);

alter table public.knowledge_parse_drafts
  add constraint knowledge_drafts_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_drafts_revision_space_fkey
    foreign key (revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_drafts_batch_space_fkey
    foreign key (batch_id, knowledge_space_id)
    references public.knowledge_upload_batches(id, knowledge_space_id) on delete cascade;

alter table public.knowledge_indexed_documents
  add constraint knowledge_indexed_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_indexed_revision_space_fkey
    foreign key (revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete cascade;

alter table public.knowledge_publication_jobs
  add constraint knowledge_publication_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade,
  add constraint knowledge_publication_revision_space_fkey
    foreign key (revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete restrict;

alter table public.lightrag_document_mappings
  add constraint lightrag_mappings_source_space_fkey
    foreign key (source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete cascade,
  add constraint lightrag_mappings_revision_space_fkey
    foreign key (revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete cascade;

alter table public.lightrag_reindex_campaigns
  add constraint lightrag_campaigns_id_space_key unique (id, knowledge_space_id);
alter table public.lightrag_reindex_campaign_items
  add constraint lightrag_reindex_items_campaign_space_fkey
    foreign key (campaign_id, knowledge_space_id)
    references public.lightrag_reindex_campaigns(id, knowledge_space_id) on delete cascade;

alter table public.web_scrape_jobs
  add constraint web_scrape_jobs_owner_key unique (id, knowledge_space_id);
alter table public.web_scrape_runs
  add constraint web_scrape_runs_job_space_fkey
    foreign key (job_id, knowledge_space_id)
    references public.web_scrape_jobs(id, knowledge_space_id) on delete cascade,
  add constraint web_scrape_runs_parent_space_fkey
    foreign key (parent_run_id, knowledge_space_id)
    references public.web_scrape_runs(id, knowledge_space_id) on delete restrict;
alter table public.web_scrape_items
  add constraint web_scrape_items_revision_space_fkey
    foreign key (active_scrape_revision_id, knowledge_space_id)
    references public.web_scrape_item_revisions(id, knowledge_space_id) on delete restrict,
  add constraint web_scrape_items_source_space_fkey
    foreign key (knowledge_source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete restrict;
alter table public.web_scrape_item_revisions
  add constraint web_scrape_revisions_item_space_fkey
    foreign key (item_id, knowledge_space_id)
    references public.web_scrape_items(id, knowledge_space_id) on delete cascade,
  add constraint web_scrape_revisions_attempt_space_fkey
    foreign key (attempt_id, knowledge_space_id)
    references public.web_scrape_runs(id, knowledge_space_id) on delete cascade,
  add constraint web_scrape_revisions_run_space_fkey
    foreign key (run_id, knowledge_space_id)
    references public.web_scrape_runs(id, knowledge_space_id) on delete restrict,
  add constraint web_scrape_revisions_job_space_fkey
    foreign key (job_id, knowledge_space_id)
    references public.web_scrape_jobs(id, knowledge_space_id) on delete cascade,
  add constraint web_scrape_revisions_source_space_fkey
    foreign key (knowledge_source_id, knowledge_space_id)
    references public.knowledge_sources(id, knowledge_space_id) on delete restrict,
  add constraint web_scrape_revisions_promoted_revision_space_fkey
    foreign key (promoted_revision_id, knowledge_space_id)
    references public.knowledge_source_revisions(id, knowledge_space_id) on delete restrict;
alter table public.web_scrape_result_artifacts
  add constraint web_scrape_artifacts_result_space_fkey
    foreign key (result_id, knowledge_space_id)
    references public.web_scrape_item_revisions(id, knowledge_space_id) on delete cascade;
alter table public.web_scrape_map_selections
  add constraint web_scrape_selections_parent_space_fkey
    foreign key (parent_result_id, knowledge_space_id)
    references public.web_scrape_item_revisions(id, knowledge_space_id) on delete cascade,
  add constraint web_scrape_selections_job_space_fkey
    foreign key (created_job_id, knowledge_space_id)
    references public.web_scrape_jobs(id, knowledge_space_id) on delete restrict;
alter table public.web_scrape_workers
  add constraint web_scrape_workers_worker_space_key unique (worker_id, knowledge_space_id);

create index knowledge_sources_space_lookup_idx on public.knowledge_sources (knowledge_space_id, id);
create index knowledge_revisions_space_lookup_idx on public.knowledge_source_revisions (knowledge_space_id, source_id, revision_number desc);
create index knowledge_jobs_space_claim_idx on public.knowledge_jobs (knowledge_space_id, available_at, created_at, id) where status in ('pending', 'processing');
create unique index knowledge_publication_idempotency_space_key on public.knowledge_publication_jobs (idempotency_key, knowledge_space_id);
create index web_scrape_jobs_space_lookup_idx on public.web_scrape_jobs (knowledge_space_id, state, updated_at, id);
create index web_scrape_runs_space_claim_idx on public.web_scrape_runs (knowledge_space_id, available_at, created_at, id) where state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing');
create unique index web_scrape_items_space_canonical_key on public.web_scrape_items (knowledge_space_id, canonical_url);
create unique index web_scrape_idempotency_space_key on public.web_scrape_idempotency_keys (knowledge_space_id, actor_id, operation, idempotency_key);

do $lock_owner_resource_tables$
declare
  table_name text;
begin
  foreach table_name in array array[
    'knowledge_sources', 'knowledge_source_revisions', 'knowledge_chunks',
    'knowledge_jobs', 'knowledge_upload_batches', 'knowledge_parse_drafts',
    'knowledge_indexed_documents', 'knowledge_publication_jobs',
    'lightrag_document_mappings', 'lightrag_reindex_campaigns',
    'lightrag_reindex_campaign_items', 'web_scrape_jobs', 'web_scrape_runs',
    'web_scrape_items', 'web_scrape_item_revisions',
    'web_scrape_result_artifacts', 'web_scrape_map_selections',
    'web_scrape_idempotency_keys', 'web_scrape_workers'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant all on public.%I to service_role', table_name);
  end loop;
end
$lock_owner_resource_tables$;

-- Platform-owned Skill packages have no institution duplicate. Legacy child
-- rows keep the column for institution-owned packages, but the value is
-- nullable so the parent-derived trigger can write NULL for Platform rows.
alter table public.skill_packages alter column institution_id drop not null;
alter table public.skill_package_revisions alter column institution_id drop not null;
alter table public.skill_package_files alter column institution_id drop not null;
alter table public.skill_package_cleanup_jobs
  alter column institution_id drop not null,
  add column if not exists skill_id uuid;

-- Owner resolution is intentionally independent of browser JWT claims. The
-- actor and workspace context are supplied by the server-only management
-- context and are checked again against the authoritative profile/member rows.
create or replace function private.resolve_management_owner(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text
) returns public.knowledge_spaces
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_space public.knowledge_spaces%rowtype;
  v_institution_id uuid;
begin
  if p_actor_id is null or p_portal is null then
    raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
  end if;

  if p_portal = 'platform' then
    if p_context_institution_id is not null or p_context_institution_slug is not null
       or not exists (
         select 1 from public.profiles p
         where p.id = p_actor_id
           and p.global_role = 'platform_admin'::public.platform_role
           and p.disabled_at is null
       ) then
      raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
    end if;

    select * into v_space
    from public.knowledge_spaces
    where owner_scope = 'platform' and institution_id is null
    for update;
    if v_space.id is null then
      raise exception 'PLATFORM_KNOWLEDGE_SPACE_NOT_FOUND';
    end if;
    return v_space;
  end if;

  if p_portal <> 'workspace'
     or p_context_institution_id is null
     or p_context_institution_slug is null
     or not exists (
       select 1
       from public.profiles p
       join public.institution_members m on m.user_id = p.id
       join public.institutions i on i.id = m.institution_id
       where p.id = p_actor_id
         and p.disabled_at is null
         and m.institution_id = p_context_institution_id
         and m.role = 'institution_admin'
         and m.status = 'active'::public.membership_status
         and i.status = 'active'::public.institution_status
         and i.slug::text = p_context_institution_slug
     ) then
    raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
  end if;

  select i.id into v_institution_id
  from public.institutions i
  where i.id = p_context_institution_id
    and i.status = 'active'::public.institution_status
    and i.slug::text = p_context_institution_slug;

  select * into v_space
  from public.knowledge_spaces
  where owner_scope = 'institution' and institution_id = v_institution_id
  for update;

  if v_space.id is null then
    insert into public.knowledge_spaces (owner_scope, institution_id)
    values ('institution', v_institution_id)
    returning * into v_space;
  end if;
  return v_space;
exception
  when unique_violation then
    select * into v_space
    from public.knowledge_spaces
    where owner_scope = 'institution' and institution_id = p_context_institution_id;
    if v_space.id is null then raise; end if;
    return v_space;
end;
$body$;

create or replace function private.assert_management_target(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
begin
  if p_actor_id is null then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1 from public.profiles p
      where p.id = p_actor_id
        and p.global_role = 'platform_admin'::public.platform_role
        and p.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  elsif p_owner_scope = 'institution' then
    if p_institution_id is null or not exists (
      select 1
      from public.institutions i
      join public.profiles p on p.id = p_actor_id
      where i.id = p_institution_id
        and i.status = 'active'::public.institution_status
        and p.disabled_at is null
        and (
          p.global_role = 'platform_admin'::public.platform_role
          or exists (
            select 1
            from public.institution_members m
            where m.user_id = p_actor_id
              and m.institution_id = p_institution_id
              and m.role = 'institution_admin'
              and m.status = 'active'::public.membership_status
          )
        )
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  else
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
end;
$body$;

create or replace function private.owner_actor_kind(
  p_actor_id uuid,
  p_owner_scope public.skill_owner_scope
) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when exists (
      select 1
      from public.profiles p
      where p.id = p_actor_id
        and p.global_role = 'platform_admin'::public.platform_role
        and p.disabled_at is null
    ) then 'platform_admin'
    when exists (
      select 1
      from public.institution_members m
      join public.institutions i on i.id = m.institution_id
      join public.profiles p on p.id = m.user_id
      where m.user_id = p_actor_id
        and m.role = 'institution_admin'
        and m.status = 'active'::public.membership_status
        and i.status = 'active'::public.institution_status
        and p.disabled_at is null
    ) then 'institution_admin'
    else 'institution_member'
  end;
$$;

create or replace function private.sanitize_resource_metadata(p_metadata jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $body$
declare
  item record;
  result jsonb := '{}'::jsonb;
begin
  if p_metadata is null then return result; end if;
  if jsonb_typeof(p_metadata) <> 'object' then
    raise exception using errcode = '22023', message = 'RESOURCE_AUDIT_METADATA_INVALID';
  end if;
  for item in
    select key, value from jsonb_each(p_metadata)
    where key !~* '(password|secret|token|authorization|credential|signed.?url|raw|document|file|binary|base64|payload|content|prompt|transcript|evaluation)'
      and key in (
        'status', 'revision_id', 'revision_number', 'job_id', 'source_id',
        'operation', 'state', 'content_checksum', 'lock_version',
        'publication_status', 'toolCount', 'revision', 'name',
        'object_key_count', 'cleanup_job_id', 'crossOwner'
      )
  loop
    if jsonb_typeof(item.value) = 'string' then
      result := result || jsonb_build_object(item.key, left(item.value #>> '{}', 300));
    else
      result := result || jsonb_build_object(item.key, item.value);
    end if;
  end loop;
  return result;
end;
$body$;

create or replace function private.append_resource_audit(
  p_actor_id uuid,
  p_actor_kind text,
  p_action text,
  p_owner_scope public.skill_owner_scope,
  p_institution_id uuid,
  p_portal text,
  p_cross_owner boolean,
  p_object_type text,
  p_object_id text,
  p_result text,
  p_metadata jsonb default '{}'::jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $body$
declare
  v_metadata jsonb;
  v_actor_kind text;
  v_portal text;
  v_cross_owner boolean;
begin
  if p_owner_scope = 'platform' and p_institution_id is not null then
    raise exception 'RESOURCE_AUDIT_OWNER_INVALID';
  elsif p_owner_scope = 'institution' and p_institution_id is null then
    raise exception 'RESOURCE_AUDIT_OWNER_INVALID';
  end if;
  v_actor_kind := private.owner_actor_kind(p_actor_id, p_owner_scope);
  if v_actor_kind = 'platform_admin' then
    v_portal := 'platform';
    v_cross_owner := p_owner_scope = 'institution';
  elsif v_actor_kind = 'institution_admin'
        and p_owner_scope = 'institution'
        and exists (
          select 1
          from public.institution_members m
          join public.institutions i on i.id = m.institution_id
          join public.profiles p on p.id = m.user_id
          where m.user_id = p_actor_id
            and m.institution_id = p_institution_id
            and m.role = 'institution_admin'
            and m.status = 'active'::public.membership_status
            and i.status = 'active'::public.institution_status
            and p.disabled_at is null
        ) then
    v_portal := 'workspace';
    v_cross_owner := false;
  else
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
  v_metadata := jsonb_build_object(
    'actor_kind', v_actor_kind,
    'owner_scope', p_owner_scope::text,
    'institution_id', p_institution_id,
    'portal', v_portal,
    'crossOwner', v_cross_owner,
    'object', p_object_type,
    'lifecycle_result', p_result
  ) || private.sanitize_resource_metadata(p_metadata);

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, p_action, p_object_type, p_object_id,
    p_result, v_metadata
  );
end;
$body$;

revoke all on function private.resolve_management_owner(uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function private.assert_management_target(uuid, public.skill_owner_scope, uuid) from public, anon, authenticated;
revoke all on function private.append_resource_audit(uuid, text, text, public.skill_owner_scope, uuid, text, boolean, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function private.resolve_management_owner(uuid, text, uuid, text) to service_role;
grant execute on function private.assert_management_target(uuid, public.skill_owner_scope, uuid) to service_role;
grant execute on function private.append_resource_audit(uuid, text, text, public.skill_owner_scope, uuid, text, boolean, text, text, text, jsonb) to service_role;

create or replace function private.assert_context_target(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_space_id uuid
) returns public.knowledge_spaces
language plpgsql
security definer
set search_path = ''
as $body$
declare
  context_space public.knowledge_spaces%rowtype;
  target_space public.knowledge_spaces%rowtype;
begin
  context_space := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  select * into target_space
  from public.knowledge_spaces
  where id = p_space_id;
  if target_space.id is null then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
  if context_space.owner_scope = 'institution'
     and (target_space.owner_scope <> 'institution'
       or target_space.institution_id is distinct from context_space.institution_id) then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
  return target_space;
end;
$body$;

create or replace function private.owner_storage_prefix(p_space_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case when owner_scope = 'platform' then 'platform' else institution_id::text end
  from public.knowledge_spaces where id = p_space_id;
$$;

create or replace function private.storage_object_belongs_to_owner(
  p_bucket text,
  p_name text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_name is not null
    and split_part(p_name, '/', 1) <> 'global'
    and case p_bucket
      when 'knowledge-files' then exists (
        select 1
        from public.knowledge_sources s
        where s.storage_path = p_name
          and split_part(p_name, '/', 1) = private.owner_storage_prefix(s.knowledge_space_id)
      ) or exists (
        select 1
        from public.knowledge_source_revisions r
        where r.content_storage_path = p_name
          and split_part(p_name, '/', 1) = private.owner_storage_prefix(r.knowledge_space_id)
      ) or exists (
        select 1
        from public.knowledge_indexed_documents d
        where d.artifact_storage_key = p_name
          and split_part(p_name, '/', 1) = private.owner_storage_prefix(d.knowledge_space_id)
      ) or exists (
        select 1
        from public.knowledge_parse_drafts d
        where p_name in (d.parser_markdown_path, d.edited_markdown_path, d.derivative_path, d.final_markdown_path)
          and split_part(p_name, '/', 1) = private.owner_storage_prefix(d.knowledge_space_id)
      )
      when 'web-scrape-files' then exists (
        select 1
        from public.web_scrape_item_revisions r
        where p_name in (r.original_storage_key, r.normalized_storage_key, r.derivative_storage_key)
          and split_part(p_name, '/', 1) = private.owner_storage_prefix(r.knowledge_space_id)
      ) or exists (
        select 1
        from public.web_scrape_result_artifacts a
        where a.storage_key = p_name
          and split_part(p_name, '/', 1) = private.owner_storage_prefix(a.knowledge_space_id)
      )
      when 'skill-packages' then exists (
        select 1
        from public.skill_package_files f
        join public.skill_package_revisions r on r.id = f.revision_id
        join public.skill_packages p on p.id = r.package_id
        join public.skills s on s.id = p.skill_id
        where f.storage_key = p_name
          and split_part(p_name, '/', 1) = case
            when s.owner_scope = 'platform' then 'platform'
            else s.institution_id::text
          end
      )
      else false
    end;
$$;

create or replace function private.assert_owner_storage_path(
  p_path text,
  p_space_id uuid,
  p_object_id uuid
) returns void
language plpgsql
set search_path = ''
as $body$
declare
  prefix text;
begin
  prefix := concat(private.owner_storage_prefix(p_space_id), '/', p_object_id::text, '/');
  if p_path is null or left(p_path, char_length(prefix)) <> prefix then
    raise exception using errcode = '22023', message = 'OWNER_STORAGE_PATH_INVALID';
  end if;
end;
$body$;

revoke all on function private.assert_context_target(uuid, text, uuid, text, uuid) from public, anon, authenticated;
revoke all on function private.owner_storage_prefix(uuid) from public, anon, authenticated;
revoke all on function private.storage_object_belongs_to_owner(text, text) from public, anon, authenticated;
revoke all on function private.assert_owner_storage_path(text, uuid, uuid) from public, anon, authenticated;
revoke all on function private.owner_actor_kind(uuid, public.skill_owner_scope) from public, anon, authenticated;
grant execute on function private.assert_context_target(uuid, text, uuid, text, uuid) to service_role;
grant execute on function private.owner_storage_prefix(uuid) to service_role;
grant execute on function private.storage_object_belongs_to_owner(text, text) to service_role;
grant execute on function private.assert_owner_storage_path(text, uuid, uuid) to service_role;
grant execute on function private.owner_actor_kind(uuid, public.skill_owner_scope) to service_role;

-- These lifecycle entry points replace every historical caller-selected-owner
-- overload. Drop them before defining the new signatures so PostgreSQL cannot
-- retain a browser-spoofable compatibility path or reject a same-signature
-- replacement.
do $drop_owner_rpc_overloads_before_replacement$
declare
  item record;
begin
  for item in
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any(array[
        'approve_knowledge_draft', 'approve_knowledge_parse_draft',
        'create_knowledge_file_draft', 'create_knowledge_text_source_with_snapshot',
        'create_knowledge_upload_batch', 'create_knowledge_url_source_with_snapshot',
        'create_web_scrape_job', 'create_web_scrape_jobs_from_map_selections',
        'deactivate_knowledge_source', 'delete_web_scrape_job',
        'fail_web_scrape_job', 'find_or_create_web_scrape_source',
        'prepare_web_scrape_promotion', 'reject_knowledge_draft',
        'reparse_knowledge_source', 'request_knowledge_publication',
        'request_lightrag_source_deactivation', 'request_web_scrape_cancel',
        'request_web_scrape_retry', 'request_web_scrape_review',
        'reset_knowledge_draft', 'retry_knowledge_parse',
        'save_knowledge_draft', 'save_knowledge_source_revision',
        'archive_skill', 'commit_skill_revision', 'hard_delete_skill',
        'restore_skill', 'save_live_agent_config', 'set_skill_publication',
        'create_mcp_connection', 'delete_mcp_connection', 'record_mcp_health',
        'replace_mcp_discovery', 'set_mcp_tool_active', 'update_mcp_connection'
      ])
  loop
    execute format('drop function %I.%I(%s)', item.nspname, item.proname, item.args);
  end loop;
end
$drop_owner_rpc_overloads_before_replacement$;

create function public.save_knowledge_source_revision(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_revision_id uuid,
  p_expected_edit_version integer,
  p_title_snapshot text,
  p_content_storage_bucket text,
  p_content_storage_path text,
  p_content_checksum text
) returns table(revision_id uuid, revision_number integer, edit_version integer, job_id uuid)
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  next_revision integer;
  new_job uuid;
begin
  select * into source_row
  from public.knowledge_sources s
  where s.id = p_source_id
  for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  select * into space_row
  from public.knowledge_spaces k
  where k.id = source_row.knowledge_space_id;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_edit_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  perform private.assert_owner_storage_path(
    p_content_storage_path, space_row.id, source_row.id
  );
  if p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_REVISION_PAYLOAD_INVALID';
  end if;

  select coalesce(max(r.revision_number), 0) + 1 into next_revision
  from public.knowledge_source_revisions r
  where r.source_id = source_row.id and r.knowledge_space_id = space_row.id;
  insert into public.knowledge_source_revisions (
    id, source_id, revision_number, status, content_checksum,
    title_snapshot, content_storage_bucket, content_storage_path,
    created_by, knowledge_space_id
  ) values (
    p_revision_id, source_row.id, next_revision, 'indexing',
    p_content_checksum, p_title_snapshot, p_content_storage_bucket,
    p_content_storage_path, p_actor_id, space_row.id
  );
  insert into public.knowledge_jobs (
    source_id, revision_id, operation, status, progress, max_attempts,
    idempotency_key, created_at, knowledge_space_id
  ) values (
    source_row.id, p_revision_id, 'index_revision', 'pending', 0, 3,
    md5(space_row.id::text || ':index:' || p_revision_id::text)::uuid,
    now(), space_row.id
  ) returning id into new_job;
  update public.knowledge_sources
  set title = coalesce(p_title_snapshot, title),
      latest_revision_id = p_revision_id,
      status = 'indexing',
      edit_version = edit_version + 1,
      updated_at = now()
  where id = source_row.id;
  edit_version := source_row.edit_version + 1;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.edit_started', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    source_row.id::text, 'success',
    jsonb_build_object('revision_id', p_revision_id, 'revision_number', next_revision,
                       'job_id', new_job, 'content_checksum', p_content_checksum)
  );
  return query select p_revision_id, next_revision, edit_version, new_job;
end;
$body$;

create function public.create_knowledge_text_source_with_snapshot(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_source_id uuid, p_revision_id uuid,
  p_title text, p_original_text text, p_bucket text, p_path text, p_checksum text
) returns table(source_id uuid, revision_id uuid, job_id uuid)
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  created public.knowledge_sources%rowtype;
begin
  space_row := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  if p_original_text is null or p_bucket <> 'knowledge-files'
     or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_SOURCE_PAYLOAD_INVALID';
  end if;
  perform private.assert_owner_storage_path(p_path, space_row.id, p_source_id);
  insert into public.knowledge_sources(
    id, kind, title, content_text, created_by, knowledge_space_id
  ) values (p_source_id, 'text', p_title, p_original_text, p_actor_id, space_row.id)
  returning * into created;
  return query
  select created.id, r.revision_id, r.job_id
  from public.save_knowledge_source_revision(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    p_source_id, p_revision_id, 0, p_title, p_bucket, p_path, p_checksum
  ) r;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    p_source_id::text, 'success', '{}'::jsonb
  );
end;
$body$;

create function public.create_knowledge_url_source_with_snapshot(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_source_id uuid, p_revision_id uuid,
  p_title text, p_source_url text, p_bucket text, p_path text, p_checksum text
) returns table(source_id uuid, revision_id uuid, job_id uuid)
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  created public.knowledge_sources%rowtype;
begin
  space_row := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  if p_source_url is null or p_bucket <> 'knowledge-files'
     or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_SOURCE_PAYLOAD_INVALID';
  end if;
  perform private.assert_owner_storage_path(p_path, space_row.id, p_source_id);
  insert into public.knowledge_sources(
    id, kind, title, source_url, created_by, knowledge_space_id
  ) values (p_source_id, 'url', p_title, p_source_url, p_actor_id, space_row.id)
  returning * into created;
  return query
  select created.id, r.revision_id, r.job_id
  from public.save_knowledge_source_revision(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    p_source_id, p_revision_id, 0, p_title, p_bucket, p_path, p_checksum
  ) r;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    p_source_id::text, 'success', '{}'::jsonb
  );
end;
$body$;

create function public.deactivate_knowledge_source(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_source_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into source_row from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  update public.knowledge_sources
  set is_active = false, serving_state = 'pending_deactivation', updated_at = now()
  where id = p_source_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.deactivated', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    p_source_id::text, 'success', '{}'::jsonb
  );
end;
$body$;

create function public.request_lightrag_source_deactivation(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_source_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $body$
begin
  perform public.deactivate_knowledge_source(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_source_id
  );
end;
$body$;

create function public.request_knowledge_publication(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_source_id uuid,
  p_expected_version integer
) returns uuid
language plpgsql
security definer
set search_path = ''
as $body$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  select * into source_row from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  if source_row.indexed_revision_id is null or not exists (
    select 1 from public.knowledge_indexed_documents d
    where d.source_id = source_row.id
      and d.revision_id = source_row.indexed_revision_id
      and d.knowledge_space_id = space_row.id
  ) then
    raise exception 'KNOWLEDGE_PUBLICATION_INDEX_MISSING';
  end if;

  request_checksum := md5(source_row.id::text || ':' || p_expected_version::text);
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.indexed_revision_id, 'publish',
    md5(space_row.id::text || ':publish:' || source_row.id::text)::uuid,
    request_checksum, space_row.id
  )
  on conflict (idempotency_key, knowledge_space_id) do update
    set request_checksum = excluded.request_checksum
  returning id into publication_id;
  update public.knowledge_sources
  set publication_action = 'publish', publication_failure_code = null, updated_at = now()
  where id = source_row.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.publication_requested', space_row.owner_scope,
    space_row.institution_id, p_portal, space_row.owner_scope = 'institution',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object('job_id', publication_id, 'revision_id', source_row.indexed_revision_id)
  );
  return publication_id;
end;
$body$;

create function public.create_web_scrape_job(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_payload jsonb, p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  job_id uuid := gen_random_uuid();
  op public.web_scrape_operation;
  source_url text;
  existing_id uuid;
  existing_checksum text;
begin
  space_row := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'WEB_SCRAPE_PAYLOAD_INVALID';
  end if;
  op := coalesce(p_payload->>'operation', 'scrape')::public.web_scrape_operation;
  source_url := p_payload->>'sourceUrl';
  if source_url is null or char_length(source_url) not between 8 and 4096 then
    raise exception 'WEB_SCRAPE_PAYLOAD_INVALID';
  end if;
  select resource_id, request_checksum into existing_id, existing_checksum
  from public.web_scrape_idempotency_keys
  where actor_id = p_actor_id and operation = 'create'
    and idempotency_key = p_key and knowledge_space_id = space_row.id
  for update;
  if found then
    if existing_checksum is distinct from p_checksum then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    return existing_id;
  end if;
  insert into public.web_scrape_jobs (
    id, created_by, operation, source_url, state, request_options, knowledge_space_id
  ) values (
    job_id, p_actor_id, op, source_url, 'queued', p_payload, space_row.id
  );
  insert into public.web_scrape_runs (
    job_id, operation, trigger, trigger_actor_id, state, knowledge_space_id
  ) values (
    job_id, op, 'manual', p_actor_id, 'queued', space_row.id
  );
  insert into public.web_scrape_idempotency_keys (
    actor_id, operation, idempotency_key, request_checksum, resource_id, knowledge_space_id
  ) values (p_actor_id, 'create', p_key, p_checksum, job_id, space_row.id);
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    job_id::text, 'success', jsonb_build_object('operation', op::text)
  );
  return job_id;
end;
$body$;

create function private.authorize_web_scrape_target(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid
) returns public.knowledge_spaces
language plpgsql security definer set search_path = ''
as $body$
declare
  target_space_id uuid;
begin
  select knowledge_space_id into target_space_id
  from public.web_scrape_jobs where id = p_job_id;
  if target_space_id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  return private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    target_space_id
  );
end;
$body$;

create function public.request_web_scrape_retry(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare space_row public.knowledge_spaces%rowtype;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'retry', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;
  update public.web_scrape_jobs
  set state = 'retrying', attempt_count = attempt_count + 1, updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id and state = 'failed';
  if not found then raise exception 'WEB_SCRAPE_RETRY_STATE_INVALID'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_retry_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', '{}'::jsonb
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'retry', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;

create function private.claim_web_scrape_mutation_request(
  p_actor_id uuid,
  p_space_id uuid,
  p_operation text,
  p_job_id uuid,
  p_key uuid,
  p_checksum text
) returns boolean
language plpgsql security definer set search_path = ''
as $body$
declare
  existing_resource uuid;
  existing_checksum text;
begin
  if p_key is null or p_checksum is null or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'WEB_SCRAPE_REQUEST_INVALID';
  end if;
  select resource_id, request_checksum
    into existing_resource, existing_checksum
  from public.web_scrape_idempotency_keys
  where actor_id = p_actor_id
    and operation = p_operation
    and idempotency_key = p_key
    and knowledge_space_id = p_space_id
  for update;
  if found then
    if existing_resource is distinct from p_job_id
       or existing_checksum is distinct from p_checksum then
      raise exception using errcode = '23505', message = 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    return false;
  end if;
  return true;
end;
$body$;

create function private.record_web_scrape_mutation_request(
  p_actor_id uuid,
  p_space_id uuid,
  p_operation text,
  p_job_id uuid,
  p_key uuid,
  p_checksum text
) returns void
language sql security definer set search_path = ''
as $$
  insert into public.web_scrape_idempotency_keys (
    actor_id, operation, idempotency_key, request_checksum,
    resource_id, knowledge_space_id
  ) values (
    p_actor_id, p_operation, p_key, p_checksum, p_job_id, p_space_id
  );
$$;

revoke all on function private.claim_web_scrape_mutation_request(uuid, uuid, text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.record_web_scrape_mutation_request(uuid, uuid, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.claim_web_scrape_mutation_request(uuid, uuid, text, uuid, uuid, text) to service_role;
grant execute on function private.record_web_scrape_mutation_request(uuid, uuid, text, uuid, uuid, text) to service_role;

create function public.request_web_scrape_cancel(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare space_row public.knowledge_spaces%rowtype;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'cancel', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;
  update public.web_scrape_jobs
  set cancel_requested_at = now(), state = 'cancelled', terminal_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id
    and state not in ('completed', 'failed', 'cancelled');
  if not found then raise exception 'WEB_SCRAPE_CANCEL_STATE_INVALID'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_cancel_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', '{}'::jsonb
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'cancel', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;

create function public.request_web_scrape_review(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_decisions jsonb,
  p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare space_row public.knowledge_spaces%rowtype;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;
  update public.web_scrape_jobs
  set state = 'needs_review', reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id;
  if not found then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_review_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', '{}'::jsonb
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;

create function public.fail_web_scrape_job(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare space_row public.knowledge_spaces%rowtype;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'fail', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;
  update public.web_scrape_jobs
  set state = 'failed', last_error_code = 'ADMIN_FAILED_REVIEW',
      terminal_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id and state = 'needs_review';
  if not found then raise exception 'WEB_SCRAPE_FAIL_STATE_INVALID'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_failed', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', '{}'::jsonb
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'fail', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;

create function public.delete_web_scrape_job(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare space_row public.knowledge_spaces%rowtype;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'delete', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;
  update public.web_scrape_jobs
  set deleted_at = now(), state = 'cancelled', updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id
    and state in ('failed', 'cancelled', 'completed');
  if not found then raise exception 'WEB_SCRAPE_DELETE_STATE_INVALID'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_deleted', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', '{}'::jsonb
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'delete', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$body$;

create function public.create_knowledge_upload_batch(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_file_count integer, p_total_bytes bigint
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  batch_id uuid;
begin
  space_row := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  if p_file_count not between 1 and 20 then raise exception 'BATCH_FILE_COUNT_INVALID'; end if;
  if p_total_bytes not between 1 and 104857600 then raise exception 'BATCH_BYTES_INVALID'; end if;
  insert into public.knowledge_upload_batches (
    created_by, file_count, total_bytes, knowledge_space_id
  ) values (p_actor_id, p_file_count, p_total_bytes, space_row.id)
  returning id into batch_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.batch.created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_upload_batch',
    batch_id::text, 'success', jsonb_build_object('status', 'uploading')
  );
  return batch_id;
end;
$body$;

create function public.create_knowledge_file_draft(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_batch_id uuid, p_created_by uuid,
  p_title text, p_mime text, p_size bigint, p_checksum text, p_path text,
  p_kind text default 'file'
) returns table(source_id uuid, revision_id uuid, draft_id uuid, job_id uuid)
language plpgsql security definer set search_path = ''
as $body$
declare
  batch_row public.knowledge_upload_batches%rowtype;
  space_row public.knowledge_spaces%rowtype;
  source_id uuid := gen_random_uuid();
  revision_id uuid := gen_random_uuid();
  draft_id uuid := gen_random_uuid();
  job_id uuid;
begin
  if p_created_by is distinct from p_actor_id
     or p_checksum !~ '^[0-9a-f]{64}$'
     or p_size < 1 then
    raise exception 'KNOWLEDGE_FILE_DRAFT_PAYLOAD_INVALID';
  end if;
  select * into batch_row from public.knowledge_upload_batches
  where id = p_batch_id for update;
  if batch_row.id is null then raise exception 'KNOWLEDGE_BATCH_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    batch_row.knowledge_space_id
  );
  perform private.assert_owner_storage_path(p_path, space_row.id, source_id);
  insert into public.knowledge_sources (
    id, kind, title, storage_path, mime_type, byte_size, status,
    created_by, knowledge_space_id
  ) values (
    source_id, p_kind::public.source_kind, p_title, p_path, p_mime, p_size,
    'uploaded', p_actor_id, space_row.id
  );
  insert into public.knowledge_source_revisions (
    id, source_id, revision_number, content_checksum, status,
    content_storage_bucket, content_storage_path, created_by, knowledge_space_id
  ) values (
    revision_id, source_id, 1, p_checksum, 'uploaded',
    'knowledge-files', p_path, p_actor_id, space_row.id
  );
  insert into public.knowledge_parse_drafts (
    id, source_id, revision_id, batch_id, original_checksum, knowledge_space_id
  ) values (draft_id, source_id, revision_id, p_batch_id, p_checksum, space_row.id);
  insert into public.knowledge_jobs (
    source_id, revision_id, draft_id, operation, status, max_attempts,
    idempotency_key, knowledge_space_id
  ) values (
    source_id, revision_id, draft_id, 'parse_document', 'pending', 3,
    gen_random_uuid(), space_row.id
  ) returning id into job_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    draft_id::text, 'success', jsonb_build_object('source_id', source_id, 'job_id', job_id)
  );
  return query select source_id, revision_id, draft_id, job_id;
end;
$body$;

create function public.commit_skill_revision(
  p_actor_id uuid,
  p_portal text,
  p_context_institution_id uuid,
  p_context_institution_slug text,
  p_agent_id uuid,
  p_skill_id uuid default null,
  p_expected_lock_version integer default 0,
  p_name text default '',
  p_description text default '',
  p_instructions text default '',
  p_source text default 'manual',
  p_root_checksum text default '',
  p_file_manifest jsonb default '[]'::jsonb,
  p_spec_flavor text default 'generic',
  p_validation_status text default 'valid',
  p_warnings jsonb default '[]'::jsonb,
  p_model_name text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  context_space public.knowledge_spaces%rowtype;
  target_skill public.skills%rowtype;
  target_owner public.skill_owner_scope;
  target_institution uuid;
  skill_id uuid := coalesce(p_skill_id, gen_random_uuid());
  package_id uuid;
  revision_id uuid := gen_random_uuid();
  new_lock integer;
  created boolean := false;
  item jsonb;
begin
  context_space := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  target_owner := case when context_space.owner_scope = 'platform' then 'platform' else 'institution' end;
  target_institution := context_space.institution_id;
  if p_file_manifest is null or jsonb_typeof(p_file_manifest) <> 'array'
     or jsonb_array_length(p_file_manifest) < 1
     or jsonb_array_length(p_file_manifest) > 128
     or p_root_checksum !~ '^[a-f0-9]{64}$'
     or p_warnings is null or jsonb_typeof(p_warnings) <> 'array' then
    raise exception 'SKILL_REVISION_PAYLOAD_INVALID';
  end if;
  if p_skill_id is not null then
    select * into target_skill from public.skills
    where id = p_skill_id for update;
  end if;
  if target_skill.id is not null then
    perform private.assert_management_target(
      p_actor_id, target_skill.owner_scope, target_skill.institution_id
    );
    if target_skill.agent_id is distinct from p_agent_id then
      raise exception 'SKILL_SCOPE_MISMATCH';
    end if;
    target_owner := target_skill.owner_scope;
    target_institution := target_skill.institution_id;
    if target_skill.lock_version <> p_expected_lock_version then
      raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
    end if;
    package_id := target_skill.package_id;
  else
    if p_expected_lock_version <> 0 then raise exception 'SKILL_NOT_FOUND'; end if;
    created := true;
    package_id := gen_random_uuid();
    if not exists (
      select 1 from public.agents a
      where a.id = p_agent_id
        and a.id = '00000000-0000-4000-8000-000000000001'::uuid
        and a.institution_id is null
    ) then
      raise exception 'SKILL_AGENT_NOT_FOUND';
    end if;
    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions,
      publication_status, lock_version, package_id, package_revision_id,
      package_root_checksum, owner_scope
    ) values (
      skill_id, target_institution, p_agent_id, trim(p_name), trim(p_description),
      trim(p_instructions), 'unpublished', 1, package_id, revision_id,
      p_root_checksum, target_owner
    );
  end if;

  insert into public.skill_packages (
    id, institution_id, agent_id, skill_id, created_by, updated_by
  ) values (
    package_id, target_institution, p_agent_id, skill_id, p_actor_id, p_actor_id
  )
  on conflict (id) do update set updated_by = excluded.updated_by, updated_at = now();

  insert into public.skill_package_revisions (
    id, package_id, institution_id, source, root_checksum, entrypoint,
    spec_flavor, validation_status, warnings, model_name, created_by
  ) values (
    revision_id, package_id, target_institution, p_source, p_root_checksum,
    'SKILL.md', p_spec_flavor, p_validation_status, p_warnings, p_model_name, p_actor_id
  );
  for item in select * from jsonb_array_elements(p_file_manifest)
  loop
    insert into public.skill_package_files (
      revision_id, institution_id, path, storage_key, mime_type,
      byte_size, checksum, is_text
    ) values (
      revision_id, target_institution, item->>'path', item->>'storage_key',
      coalesce(item->>'mime_type', 'text/plain'),
      coalesce((item->>'byte_size')::bigint, 0),
      item->>'checksum', coalesce((item->>'is_text')::boolean, true)
    );
  end loop;

  update public.skills
  set name = trim(p_name), description = trim(p_description),
      instructions = trim(p_instructions), package_revision_id = revision_id,
      package_root_checksum = p_root_checksum,
      lock_version = case when created then lock_version else lock_version + 1 end,
      updated_at = now()
  where id = skill_id
  returning lock_version into new_lock;

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, target_owner),
    case when created then 'skill.created' else 'skill.revision_committed' end,
    target_owner, target_institution, p_portal,
    target_owner = 'institution', 'skill', skill_id::text, 'success',
    jsonb_build_object('revision_id', revision_id, 'lock_version', new_lock)
  );
  return jsonb_build_object(
    'skill_id', skill_id, 'created', created, 'package_id', package_id,
    'package_revision_id', revision_id, 'active_package_revision_id', revision_id,
    'publication_status', 'unpublished', 'archived_at', null, 'lock_version', new_lock
  );
end;
$body$;

create function public.save_live_agent_config(
  p_actor_id uuid, p_agent_id uuid, p_expected_lock_version integer,
  p_name text, p_description text, p_instructions text,
  p_fallback_message text, p_scenarios jsonb default '[]'::jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  agent_row public.agents%rowtype;
  new_lock integer;
  scenario jsonb;
  owner_scope public.skill_owner_scope;
begin
  select * into agent_row from public.agents where id = p_agent_id for update;
  if agent_row.id is null then raise exception 'AGENT_NOT_FOUND'; end if;
  owner_scope := case when agent_row.institution_id is null then 'platform' else 'institution' end;
  perform private.assert_management_target(p_actor_id, owner_scope, agent_row.institution_id);
  update public.agents
  set name = p_name, description = p_description, instructions = p_instructions,
      fallback_message = p_fallback_message, lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id and lock_version = p_expected_lock_version
  returning lock_version into new_lock;
  if not found then raise exception 'EDIT_CONFLICT'; end if;
  delete from public.agent_test_scenarios where agent_id = p_agent_id;
  for scenario in select * from jsonb_array_elements(coalesce(p_scenarios, '[]'::jsonb))
  loop
    insert into public.agent_test_scenarios (
      agent_id, institution_id, name, input, is_required, sort_order, assertions
    ) values (
      p_agent_id, agent_row.institution_id, scenario->>'name', scenario->>'input',
      coalesce((scenario->>'required')::boolean, false),
      coalesce((scenario->>'sort_order')::integer, 0),
      coalesce(scenario->'assertions', '{}'::jsonb)
    );
  end loop;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, owner_scope),
    'agent.saved', owner_scope, agent_row.institution_id, null,
    owner_scope = 'institution', 'agent', p_agent_id::text, 'success',
    jsonb_build_object('lock_version', new_lock)
  );
  return jsonb_build_object('lock_version', new_lock);
end;
$body$;

create function public.set_skill_publication(
  p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer,
  p_target_status public.skill_publication_status
) returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  skill_row public.skills%rowtype;
  owner_scope public.skill_owner_scope;
  new_lock integer;
begin
  select * into skill_row from public.skills where id = p_skill_id for update;
  if skill_row.id is null then raise exception 'SKILL_NOT_FOUND'; end if;
  perform private.assert_management_target(p_actor_id, skill_row.owner_scope, skill_row.institution_id);
  update public.skills
  set publication_status = p_target_status, lock_version = lock_version + 1,
      updated_at = now()
  where id = p_skill_id and lock_version = p_expected_lock_version and archived_at is null
  returning lock_version into new_lock;
  if not found then raise exception using errcode = '40001', message = 'EDIT_CONFLICT'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, skill_row.owner_scope),
    case when p_target_status = 'published' then 'skill.published' else 'skill.unpublished' end,
    skill_row.owner_scope, skill_row.institution_id, null,
    skill_row.owner_scope = 'institution', 'skill', p_skill_id::text, 'success',
    jsonb_build_object('publication_status', p_target_status, 'lock_version', new_lock)
  );
  return jsonb_build_object(
    'skill_id', p_skill_id, 'active_package_revision_id', skill_row.package_revision_id,
    'publication_status', p_target_status, 'archived_at', skill_row.archived_at,
    'lock_version', new_lock
  );
end;
$body$;

create function public.archive_skill(
  p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  skill_row public.skills%rowtype;
  new_lock integer;
  archived_at_value timestamptz;
begin
  select * into skill_row from public.skills where id = p_skill_id for update;
  if skill_row.id is null then raise exception 'SKILL_NOT_FOUND'; end if;
  perform private.assert_management_target(p_actor_id, skill_row.owner_scope, skill_row.institution_id);
  update public.skills
  set publication_status = 'unpublished', archived_at = now(),
      lock_version = lock_version + 1, updated_by = p_actor_id
  where id = p_skill_id and lock_version = p_expected_lock_version
  returning lock_version, archived_at into new_lock, archived_at_value;
  if not found then raise exception 'EDIT_CONFLICT'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, skill_row.owner_scope),
    'skill.archived', skill_row.owner_scope, skill_row.institution_id, null,
    skill_row.owner_scope = 'institution', 'skill', p_skill_id::text, 'success',
    jsonb_build_object('lock_version', new_lock)
  );
  return jsonb_build_object(
    'skill_id', p_skill_id,
    'active_package_revision_id', skill_row.package_revision_id,
    'publication_status', 'unpublished',
    'archived_at', archived_at_value,
    'lock_version', new_lock
  );
end;
$body$;

create function public.restore_skill(
  p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  skill_row public.skills%rowtype;
  new_lock integer;
begin
  select * into skill_row from public.skills
  where id = p_skill_id and archived_at is not null for update;
  if skill_row.id is null then raise exception 'SKILL_NOT_FOUND_OR_NOT_ARCHIVED'; end if;
  perform private.assert_management_target(p_actor_id, skill_row.owner_scope, skill_row.institution_id);
  update public.skills
  set archived_at = null, lock_version = lock_version + 1, updated_by = p_actor_id
  where id = p_skill_id and lock_version = p_expected_lock_version
  returning lock_version into new_lock;
  if not found then raise exception 'EDIT_CONFLICT'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, skill_row.owner_scope),
    'skill.restored', skill_row.owner_scope, skill_row.institution_id, null,
    skill_row.owner_scope = 'institution', 'skill', p_skill_id::text, 'success',
    jsonb_build_object('lock_version', new_lock)
  );
  return jsonb_build_object(
    'skill_id', p_skill_id,
    'active_package_revision_id', skill_row.package_revision_id,
    'publication_status', skill_row.publication_status,
    'archived_at', null,
    'lock_version', new_lock
  );
end;
$body$;

create function public.hard_delete_skill(
  p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $body$
declare
  skill_row public.skills%rowtype;
  cleanup_id uuid := gen_random_uuid();
  object_keys jsonb;
begin
  select * into skill_row from public.skills where id = p_skill_id for update;
  if skill_row.id is null then raise exception 'SKILL_NOT_FOUND'; end if;
  perform private.assert_management_target(p_actor_id, skill_row.owner_scope, skill_row.institution_id);
  if skill_row.lock_version <> p_expected_lock_version then raise exception 'EDIT_CONFLICT'; end if;
  select coalesce(jsonb_agg(f.storage_key), '[]'::jsonb) into object_keys
  from public.skill_package_files f
  join public.skill_package_revisions r on r.id = f.revision_id
  where r.package_id = skill_row.package_id;
  insert into public.skill_package_cleanup_jobs (
    id, skill_id, actor_id, reason, object_keys
  ) values (
    cleanup_id, p_skill_id, p_actor_id, 'skill_hard_deleted', object_keys
  );
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, skill_row.owner_scope),
    'skill.hard_deleted', skill_row.owner_scope, skill_row.institution_id, null,
    skill_row.owner_scope = 'institution', 'skill', p_skill_id::text, 'success',
    jsonb_build_object('cleanup_job_id', cleanup_id,
                       'object_key_count', jsonb_array_length(object_keys))
  );
  delete from public.skill_packages where id = skill_row.package_id;
  delete from public.skills where id = p_skill_id;
  return jsonb_build_object('skill_id', p_skill_id, 'cleanup_job_id', cleanup_id,
                            'object_keys', object_keys);
end;
$body$;

create function public.create_mcp_connection(
  p_actor_id uuid, p_portal text, p_context_institution_id uuid,
  p_context_institution_slug text, p_name text, p_endpoint text,
  p_reference_adapter boolean default false,
  p_auth_type public.mcp_auth_type default 'none',
  p_encrypted_credential bytea default null,
  p_credential_iv bytea default null,
  p_credential_tag bytea default null
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  space_row public.knowledge_spaces%rowtype;
  connection_id uuid := gen_random_uuid();
begin
  space_row := private.resolve_management_owner(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
  );
  insert into public.mcp_connections (
    id, owner_scope, institution_id, name, endpoint, reference_adapter,
    auth_type, encrypted_credential, credential_iv, credential_tag, created_by
  ) values (
    connection_id,
    case when space_row.owner_scope = 'platform' then 'platform' else 'institution' end,
    space_row.institution_id, btrim(p_name), p_endpoint,
    coalesce(p_reference_adapter, false), p_auth_type, p_encrypted_credential,
    p_credential_iv, p_credential_tag, p_actor_id
  );
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'mcp.connection_created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'mcp_connection',
    connection_id::text, 'success', jsonb_build_object('name', btrim(p_name))
  );
  return connection_id;
end;
$body$;

create function public.update_mcp_connection(
  p_actor_id uuid, p_connection_id uuid, p_new_name text, p_new_endpoint text,
  p_new_reference_adapter boolean, p_new_auth_type public.mcp_auth_type,
  p_replace_credential boolean, p_new_encrypted_credential bytea,
  p_new_credential_iv bytea, p_new_credential_tag bytea
) returns uuid
language plpgsql security definer set search_path = ''
as $body$
declare
  connection_row public.mcp_connections%rowtype;
  owner_scope public.skill_owner_scope;
begin
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  update public.mcp_connections
  set name = btrim(p_new_name), endpoint = p_new_endpoint,
      reference_adapter = p_new_reference_adapter, auth_type = p_new_auth_type,
      encrypted_credential = case when p_replace_credential then p_new_encrypted_credential else encrypted_credential end,
      credential_iv = case when p_replace_credential then p_new_credential_iv else credential_iv end,
      credential_tag = case when p_replace_credential then p_new_credential_tag else credential_tag end,
      updated_at = now(),
      status = case when p_replace_credential then 'unknown' else status end
  where id = p_connection_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.connection_updated', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success', jsonb_build_object('name', btrim(p_new_name))
  );
  return p_connection_id;
end;
$body$;

create function public.delete_mcp_connection(
  p_actor_id uuid, p_connection_id uuid
) returns void
language plpgsql security definer set search_path = ''
as $body$
declare
  connection_row public.mcp_connections%rowtype;
begin
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  delete from public.mcp_connections where id = p_connection_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.connection_deleted', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success', '{}'::jsonb
  );
end;
$body$;

create function public.replace_mcp_discovery(
  p_actor_id uuid, p_connection_id uuid, p_tools jsonb, p_health jsonb
) returns integer
language plpgsql security definer set search_path = ''
as $body$
declare
  connection_row public.mcp_connections%rowtype;
  next_revision integer;
  inserted_count integer;
  prefix text;
begin
  if p_tools is null or jsonb_typeof(p_tools) <> 'array'
     or p_health is null or jsonb_typeof(p_health) <> 'object'
     or jsonb_array_length(p_tools) > 100 then
    raise exception 'MCP_DISCOVERY_PAYLOAD_INVALID';
  end if;
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  prefix := case when connection_row.owner_scope = 'platform' then 'platform'
    else (select i.slug::text from public.institutions i where i.id = connection_row.institution_id) end;
  next_revision := connection_row.discovery_revision + 1;
  update public.mcp_tools set is_active = false where connection_id = p_connection_id;
  insert into public.mcp_tools (
    connection_id, name, qualified_name, description, input_schema,
    capability_metadata, discovery_revision, is_active
  )
  select p_connection_id, x.item->>'name',
    prefix || '/' || (x.item->>'name'),
    coalesce(x.item->>'description', ''), coalesce(x.item->'inputSchema', '{}'::jsonb),
    coalesce(x.item->'capabilityMetadata', '{}'::jsonb), next_revision, true
  from jsonb_array_elements(p_tools) x(item)
  where jsonb_typeof(x.item) = 'object'
    and coalesce(x.item->>'name', '') ~ '^[A-Za-z0-9_.:-]{1,120}$'
    and jsonb_typeof(coalesce(x.item->'inputSchema', '{}'::jsonb)) = 'object';
  get diagnostics inserted_count = row_count;
  if inserted_count <> jsonb_array_length(p_tools) then
    raise exception 'MCP_DISCOVERY_PAYLOAD_INVALID';
  end if;
  update public.mcp_connections
  set discovery_revision = next_revision, status = 'healthy',
      health_metadata = p_health, last_checked_at = now(), updated_at = now()
  where id = p_connection_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.tools_discovered', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success',
    jsonb_build_object('revision', next_revision, 'toolCount', inserted_count)
  );
  return next_revision;
end;
$body$;

create function public.set_mcp_tool_active(
  p_actor_id uuid, p_connection_id uuid, p_tool_id uuid, p_is_active boolean
) returns void
language plpgsql security definer set search_path = ''
as $body$
declare
  connection_row public.mcp_connections%rowtype;
begin
  select c.* into connection_row
  from public.mcp_connections c
  join public.mcp_tools t on t.connection_id = c.id
  where c.id = p_connection_id and t.id = p_tool_id for update of c;
  if connection_row.id is null then raise exception 'MCP_TOOL_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  update public.mcp_tools set is_active = p_is_active
  where id = p_tool_id and connection_id = p_connection_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.tool_activation_changed', connection_row.owner_scope,
    connection_row.institution_id, null, connection_row.owner_scope = 'institution',
    'mcp_tool', p_tool_id::text, 'success',
    jsonb_build_object('status', case when p_is_active then 'active' else 'inactive' end)
  );
end;
$body$;

create function public.record_mcp_health(
  p_actor_id uuid, p_connection_id uuid, p_status public.connection_status,
  p_health_metadata jsonb
) returns void
language plpgsql security definer set search_path = ''
as $body$
declare
  connection_row public.mcp_connections%rowtype;
begin
  select * into connection_row from public.mcp_connections
  where id = p_connection_id for update;
  if connection_row.id is null then raise exception 'MCP_CONNECTION_NOT_FOUND'; end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  update public.mcp_connections
  set status = p_status, health_metadata = coalesce(p_health_metadata, '{}'::jsonb),
      last_checked_at = now(), updated_at = now()
  where id = p_connection_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, connection_row.owner_scope),
    'mcp.health_recorded', connection_row.owner_scope, connection_row.institution_id,
    null, connection_row.owner_scope = 'institution', 'mcp_connection',
    p_connection_id::text, 'success', jsonb_build_object('status', p_status::text)
  );
end;
$body$;

-- All three resource buckets are private. A browser role never authorizes a
-- path; server-side RPCs validate the target row's derived owner prefix.
do $drop_owner_storage_policies$
declare
  item record;
begin
  for item in
    select policyname
    from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (qual ilike '%knowledge-files%' or with_check ilike '%knowledge-files%'
        or qual ilike '%web-scrape-files%' or with_check ilike '%web-scrape-files%'
        or qual ilike '%skill-packages%' or with_check ilike '%skill-packages%')
  loop
    execute format('drop policy if exists %I on storage.objects', item.policyname);
  end loop;
end
$drop_owner_storage_policies$;

insert into storage.buckets (id, name, public)
values
  ('knowledge-files', 'knowledge-files', false),
  ('web-scrape-files', 'web-scrape-files', false),
  ('skill-packages', 'skill-packages', false)
on conflict (id) do update set public = false;

create policy owner_skill_files_service_select on storage.objects
for select to service_role
using (
  bucket_id = 'skill-packages'
  and (storage.foldername(name))[1] <> 'global'
  and (
    (storage.foldername(name))[1] = 'platform'
    or exists (
      select 1 from public.institutions i
      where i.id::text = (storage.foldername(name))[1]
    )
  )
);
create policy owner_skill_files_service_insert on storage.objects
for insert to service_role
with check (
  bucket_id = 'skill-packages'
  and (storage.foldername(name))[1] <> 'global'
  and (
    (storage.foldername(name))[1] = 'platform'
    or exists (
      select 1 from public.institutions i
      where i.id::text = (storage.foldername(name))[1]
    )
  )
);
create policy owner_skill_files_service_update on storage.objects
for update to service_role
using (
  bucket_id = 'skill-packages'
  and (storage.foldername(name))[1] <> 'global'
)
with check (
  bucket_id = 'skill-packages'
  and (storage.foldername(name))[1] <> 'global'
);
create policy owner_skill_files_service_delete on storage.objects
for delete to service_role
using (
  bucket_id = 'skill-packages'
  and (storage.foldername(name))[1] <> 'global'
);

create policy owner_knowledge_files_service_select on storage.objects
for select to service_role
using (
  bucket_id = 'knowledge-files'
  and (storage.foldername(name))[1] <> 'global'
  and (
    (storage.foldername(name))[1] = 'platform'
    or exists (select 1 from public.institutions i where i.id::text = (storage.foldername(name))[1])
  )
);
create policy owner_knowledge_files_service_insert on storage.objects
for insert to service_role
with check (
  bucket_id = 'knowledge-files'
  and (storage.foldername(name))[1] <> 'global'
  and (
    (storage.foldername(name))[1] = 'platform'
    or exists (select 1 from public.institutions i where i.id::text = (storage.foldername(name))[1])
  )
);
create policy owner_knowledge_files_service_update on storage.objects
for update to service_role
using (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] <> 'global')
with check (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] <> 'global');
create policy owner_knowledge_files_service_delete on storage.objects
for delete to service_role
using (bucket_id = 'knowledge-files' and (storage.foldername(name))[1] <> 'global');

create policy owner_web_scrape_files_service_select on storage.objects
for select to service_role
using (
  bucket_id = 'web-scrape-files'
  and (storage.foldername(name))[1] <> 'global'
  and (
    (storage.foldername(name))[1] = 'platform'
    or exists (select 1 from public.institutions i where i.id::text = (storage.foldername(name))[1])
  )
);
create policy owner_web_scrape_files_service_insert on storage.objects
for insert to service_role
with check (
  bucket_id = 'web-scrape-files'
  and (storage.foldername(name))[1] <> 'global'
  and (
    (storage.foldername(name))[1] = 'platform'
    or exists (select 1 from public.institutions i where i.id::text = (storage.foldername(name))[1])
  )
);
create policy owner_web_scrape_files_service_update on storage.objects
for update to service_role
using (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] <> 'global')
with check (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] <> 'global');
create policy owner_web_scrape_files_service_delete on storage.objects
for delete to service_role
using (bucket_id = 'web-scrape-files' and (storage.foldername(name))[1] <> 'global');

-- Rebind every Storage policy to a target-row manifest. Prefix-only checks
-- would let an internal caller mint arbitrary first segments; the helper
-- requires the object key to be present on the corresponding resource row.
do $replace_owner_storage_policies$
declare
  item record;
begin
  for item in
    select policyname
    from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname in (
        'owner_skill_files_service_select', 'owner_skill_files_service_insert',
        'owner_skill_files_service_update', 'owner_skill_files_service_delete',
        'owner_knowledge_files_service_select', 'owner_knowledge_files_service_insert',
        'owner_knowledge_files_service_update', 'owner_knowledge_files_service_delete',
        'owner_web_scrape_files_service_select', 'owner_web_scrape_files_service_insert',
        'owner_web_scrape_files_service_update', 'owner_web_scrape_files_service_delete'
      )
  loop
    execute format('drop policy if exists %I on storage.objects', item.policyname);
  end loop;
end
$replace_owner_storage_policies$;

create policy owner_skill_files_service_select on storage.objects
for select to service_role
using (private.storage_object_belongs_to_owner('skill-packages', name));
create policy owner_skill_files_service_insert on storage.objects
for insert to service_role
with check (private.storage_object_belongs_to_owner('skill-packages', name));
create policy owner_skill_files_service_update on storage.objects
for update to service_role
using (private.storage_object_belongs_to_owner('skill-packages', name))
with check (private.storage_object_belongs_to_owner('skill-packages', name));
create policy owner_skill_files_service_delete on storage.objects
for delete to service_role
using (private.storage_object_belongs_to_owner('skill-packages', name));

create policy owner_knowledge_files_service_select on storage.objects
for select to service_role
using (private.storage_object_belongs_to_owner('knowledge-files', name));
create policy owner_knowledge_files_service_insert on storage.objects
for insert to service_role
with check (private.storage_object_belongs_to_owner('knowledge-files', name));
create policy owner_knowledge_files_service_update on storage.objects
for update to service_role
using (private.storage_object_belongs_to_owner('knowledge-files', name))
with check (private.storage_object_belongs_to_owner('knowledge-files', name));
create policy owner_knowledge_files_service_delete on storage.objects
for delete to service_role
using (private.storage_object_belongs_to_owner('knowledge-files', name));

create policy owner_web_scrape_files_service_select on storage.objects
for select to service_role
using (private.storage_object_belongs_to_owner('web-scrape-files', name));
create policy owner_web_scrape_files_service_insert on storage.objects
for insert to service_role
with check (private.storage_object_belongs_to_owner('web-scrape-files', name));
create policy owner_web_scrape_files_service_update on storage.objects
for update to service_role
using (private.storage_object_belongs_to_owner('web-scrape-files', name))
with check (private.storage_object_belongs_to_owner('web-scrape-files', name));
create policy owner_web_scrape_files_service_delete on storage.objects
for delete to service_role
using (private.storage_object_belongs_to_owner('web-scrape-files', name));

-- Internal RPCs and resource tables are unavailable to browser roles. The
-- dynamic grant covers both the new target functions and historical worker
-- functions that survived the global cutover.
do $owner_rpc_grants$
declare
  item record;
begin
  for item in
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any(array[
        'approve_knowledge_draft', 'approve_knowledge_parse_draft',
        'claim_knowledge_job', 'claim_knowledge_publication_job',
        'claim_web_scrape_attempt', 'claim_web_scrape_index_result',
        'claim_web_scrape_options_purge', 'complete_knowledge_isolated_index',
        'complete_knowledge_job', 'complete_knowledge_parse',
        'complete_knowledge_publish', 'complete_knowledge_publish_rollback',
        'complete_knowledge_unpublish', 'complete_lightrag_document_delete',
        'complete_lightrag_reindex_item', 'complete_web_scrape_result_index',
        'create_knowledge_file_draft', 'create_knowledge_text_source_with_snapshot',
        'create_knowledge_upload_batch', 'create_knowledge_url_source_with_snapshot',
        'create_mcp_connection', 'create_web_scrape_job',
        'create_web_scrape_jobs_from_map_selections', 'deactivate_knowledge_source',
        'delete_mcp_connection', 'delete_web_scrape_job', 'fail_knowledge_job',
        'fail_knowledge_publication', 'fail_web_scrape_job',
        'find_or_create_web_scrape_source', 'hard_delete_skill',
        'mark_knowledge_publication_remote_started', 'match_knowledge_chunks_for_sources',
        'prepare_web_scrape_promotion', 'purge_web_scrape_job_options',
        'record_mcp_health', 'refresh_knowledge_batch_status',
        'reject_knowledge_draft', 'renew_knowledge_job_lease',
        'renew_knowledge_publication_lease', 'renew_web_scrape_attempt_lease',
        'replace_mcp_discovery', 'request_knowledge_publication',
        'request_lightrag_source_deactivation', 'request_web_scrape_cancel',
        'request_web_scrape_retry', 'request_web_scrape_review', 'reset_knowledge_draft',
        'restore_skill', 'reparse_knowledge_source', 'retry_knowledge_parse',
        'save_knowledge_draft', 'save_knowledge_source_revision',
        'save_live_agent_config', 'set_mcp_tool_active', 'set_skill_publication',
        'archive_skill', 'commit_skill_revision', 'transition_web_scrape_result',
        'update_mcp_connection', 'update_knowledge_job_progress',
        'activate_lightrag_revision', 'accept_lightrag_reindex_campaign',
        'fail_lightrag_reindex_item', 'finalize_superseded_knowledge_job',
        'is_knowledge_job_latest', 'rollback_lightrag_reindex_campaign'
      ])
  loop
    execute format('revoke all on function %I.%I(%s) from public, anon, authenticated', item.nspname, item.proname, item.args);
    execute format('grant execute on function %I.%I(%s) to service_role', item.nspname, item.proname, item.args);
  end loop;
end
$owner_rpc_grants$;

revoke all on function public.insert_skill_audit(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.insert_skill_audit(uuid, text, uuid, uuid, jsonb) to service_role;

update public.knowledge_cutover_state
set mode = 'active', checkpoint = 'owner-scoped-resource-cutover-complete', updated_at = now()
where id = 'global';

alter table public.audit_events drop constraint if exists audit_events_global_knowledge_scope_check;
alter table public.audit_events drop constraint if exists audit_events_global_metadata_safe_check;
alter table public.audit_events
  add constraint audit_events_owner_scope_check check (
    institution_id is not null
    or metadata ->> 'owner_scope' = 'platform'
    or (action = 'institution.created' and object_type = 'institution' and result = 'failure')
  ),
  add constraint audit_events_owner_metadata_safe_check check (
    not (metadata ?| array[
      'password', 'secret', 'access_token', 'authorization', 'signed_url',
      'raw_content', 'document_content', 'external_error', 'tool_payload',
      'credential', 'file_payload', 'prompt', 'transcript'
    ])
  );
alter table public.audit_events enable row level security;
revoke all on public.audit_events from public, anon, authenticated;
grant select, insert on public.audit_events to service_role;

create or replace function private.prevent_resource_owner_change()
returns trigger
language plpgsql
set search_path = ''
as $body$
begin
  if new.owner_scope is distinct from old.owner_scope
     or new.institution_id is distinct from old.institution_id then
    raise exception using errcode = 'P0001', message = 'RESOURCE_OWNER_IMMUTABLE';
  end if;
  return new;
end;
$body$;

drop trigger if exists skills_owner_immutable on public.skills;
create trigger skills_owner_immutable
before update of owner_scope, institution_id on public.skills
for each row execute function private.prevent_resource_owner_change();
drop trigger if exists mcp_connections_owner_immutable on public.mcp_connections;
create trigger mcp_connections_owner_immutable
before update of owner_scope, institution_id on public.mcp_connections
for each row execute function private.prevent_resource_owner_change();
drop trigger if exists knowledge_spaces_owner_immutable on public.knowledge_spaces;
create trigger knowledge_spaces_owner_immutable
before update of owner_scope, institution_id on public.knowledge_spaces
for each row execute function private.prevent_resource_owner_change();

create or replace function private.derive_skill_child_owner()
returns trigger
language plpgsql
set search_path = ''
as $body$
declare
  expected uuid;
begin
  if tg_table_name = 'skill_packages' then
    select s.institution_id into expected
    from public.skills s where s.id = new.skill_id;
  elsif tg_table_name = 'skill_package_revisions' then
    select p.institution_id into expected
    from public.skill_packages p where p.id = new.package_id;
  elsif tg_table_name = 'skill_package_cleanup_jobs' then
    if new.skill_id is null then
      raise exception using errcode = '23514', message = 'SKILL_CLEANUP_OWNER_REQUIRED';
    end if;
    select s.institution_id into expected
    from public.skills s where s.id = new.skill_id;
  else
    select r.institution_id into expected
    from public.skill_package_revisions r where r.id = new.revision_id;
  end if;
  if not found then raise exception 'SKILL_CHILD_PARENT_NOT_FOUND'; end if;
  if new.institution_id is not null and new.institution_id is distinct from expected then
    raise exception using errcode = '23514', message = 'SKILL_CHILD_OWNER_MISMATCH';
  end if;
  new.institution_id := expected;
  return new;
end;
$body$;

drop trigger if exists skill_packages_owner_derived on public.skill_packages;
create trigger skill_packages_owner_derived
before insert or update of skill_id, institution_id on public.skill_packages
for each row execute function private.derive_skill_child_owner();
drop trigger if exists skill_package_revisions_owner_derived on public.skill_package_revisions;
create trigger skill_package_revisions_owner_derived
before insert or update of package_id, institution_id on public.skill_package_revisions
for each row execute function private.derive_skill_child_owner();
drop trigger if exists skill_package_files_owner_derived on public.skill_package_files;
create trigger skill_package_files_owner_derived
before insert or update of revision_id, institution_id on public.skill_package_files
for each row execute function private.derive_skill_child_owner();
drop trigger if exists skill_package_cleanup_jobs_owner_derived on public.skill_package_cleanup_jobs;
create trigger skill_package_cleanup_jobs_owner_derived
before insert or update of skill_id, institution_id on public.skill_package_cleanup_jobs
for each row execute function private.derive_skill_child_owner();

create or replace function private.platform_knowledge_space_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select id from public.knowledge_spaces
  where owner_scope = 'platform' and institution_id is null;
$$;

-- Existing worker APIs remain service-role-only. Rewrite their global filter
-- to the seeded Platform Space while later worker work can introduce explicit
-- Space-aware claims without re-opening browser access.
do $rewrite_platform_worker_filters$
declare
  item record;
  definition text;
begin
  for item in
    select p.oid, n.nspname
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.prosrc ilike '%knowledge_space_id%'
      and p.proname = any(array[
        'recompute_web_scrape_job', 'accept_lightrag_reindex_campaign',
        'activate_lightrag_revision', 'claim_knowledge_job',
        'claim_knowledge_publication_job', 'claim_web_scrape_attempt',
        'claim_web_scrape_index_result', 'claim_web_scrape_options_purge',
        'complete_knowledge_isolated_index', 'complete_knowledge_job',
        'complete_knowledge_parse', 'complete_knowledge_publish',
        'complete_knowledge_publish_rollback', 'complete_knowledge_unpublish',
        'complete_lightrag_document_delete', 'complete_lightrag_reindex_item',
        'complete_web_scrape_result_index', 'fail_knowledge_job',
        'fail_knowledge_publication', 'fail_lightrag_reindex_item',
        'finalize_superseded_knowledge_job', 'is_knowledge_job_latest',
        'mark_knowledge_publication_remote_started', 'match_knowledge_chunks_for_sources',
        'purge_web_scrape_job_options', 'refresh_knowledge_batch_status',
        'renew_knowledge_job_lease', 'renew_knowledge_publication_lease',
        'renew_web_scrape_attempt_lease', 'rollback_lightrag_reindex_campaign',
        'transition_web_scrape_result', 'update_knowledge_job_progress'
      ])
  loop
    definition := pg_get_functiondef(item.oid);
    definition := replace(definition, 'knowledge_space_id = ''global''::text', 'knowledge_space_id = private.platform_knowledge_space_id()');
    definition := replace(definition, 'knowledge_space_id = ''global''', 'knowledge_space_id = private.platform_knowledge_space_id()');
    definition := replace(definition, 'knowledge_space_id <> ''global''::text', 'knowledge_space_id <> private.platform_knowledge_space_id()');
    definition := replace(definition, 'knowledge_space_id <> ''global''', 'knowledge_space_id <> private.platform_knowledge_space_id()');
    definition := replace(definition, 'split_part(p_parser_markdown_path, ''/'', 1) <> ''global''', 'split_part(p_parser_markdown_path, ''/'', 1) <> ''platform''');
    definition := replace(definition, 'split_part(p_derivative_path, ''/'', 1) <> ''global''', 'split_part(p_derivative_path, ''/'', 1) <> ''platform''');
    execute definition;
  end loop;
end
$rewrite_platform_worker_filters$;
