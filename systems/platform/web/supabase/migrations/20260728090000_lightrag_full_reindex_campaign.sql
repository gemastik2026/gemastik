create table public.lightrag_reindex_campaigns (
  id uuid primary key default gen_random_uuid(),
  old_pipeline_hash text not null check (old_pipeline_hash ~ '^[a-f0-9]{64}$'),
  new_pipeline_hash text not null check (new_pipeline_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'preparing'
    check (status in ('preparing','running','ready','accepted','rolled_back','failed')),
  expected_knowledge_count int not null default 0 check (expected_knowledge_count >= 0),
  expected_candidate_count int not null default 0 check (expected_candidate_count >= 0),
  expected_attachment_count int not null default 0 check (expected_attachment_count >= 0),
  failure_summary jsonb check (failure_summary is null or jsonb_typeof(failure_summary) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.lightrag_reindex_campaign_items (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.lightrag_reindex_campaigns(id) on delete cascade,
  item_kind text not null check (item_kind in ('knowledge','web_candidate','attachment')),
  institution_id uuid not null,
  source_ref uuid not null,
  content_checksum text check (content_checksum is null or content_checksum ~ '^[a-f0-9]{64}$'),
  old_pipeline_hash text check (old_pipeline_hash is null or old_pipeline_hash ~ '^[a-f0-9]{64}$'),
  new_pipeline_hash text check (new_pipeline_hash is null or new_pipeline_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'queued' check (status in ('queued','running','completed','failed')),
  failure_code text,
  old_active_revision_id uuid,
  new_revision_id uuid,
  old_mapping_ids uuid[],
  new_job_id uuid,
  scrape_revision_id uuid,
  attachment_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, item_kind, source_ref)
);

alter table public.lightrag_reindex_campaigns enable row level security;
alter table public.lightrag_reindex_campaign_items enable row level security;
revoke all on public.lightrag_reindex_campaigns, public.lightrag_reindex_campaign_items from public, anon, authenticated;
grant all on public.lightrag_reindex_campaigns, public.lightrag_reindex_campaign_items to service_role;

create or replace function public.begin_lightrag_reindex_campaign(
  expected_pipeline_hash text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  campaign_id uuid;
  existing_id uuid;
  item_count int;
begin
  if expected_pipeline_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'LIGHTRAG_PIPELINE_HASH_INVALID';
  end if;

  select id into existing_id
  from public.lightrag_reindex_campaigns
  where status not in ('accepted', 'rolled_back', 'failed')
  limit 1;
  if found then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_ALREADY_ACTIVE';
  end if;

  perform pg_advisory_xact_lock(hashtext('lightrag_reindex_campaign'));

  insert into public.lightrag_reindex_campaigns (old_pipeline_hash, new_pipeline_hash)
  values (expected_pipeline_hash, expected_pipeline_hash)
  returning id into campaign_id;

  insert into public.lightrag_reindex_campaign_items (
    campaign_id, item_kind, institution_id, source_ref,
    content_checksum, old_pipeline_hash, old_active_revision_id
  )
  select
    campaign_id,
    'knowledge',
    ks.institution_id,
    ks.id,
    kr.content_checksum,
    expected_pipeline_hash,
    ks.active_revision_id
  from public.knowledge_sources ks
  join public.institutions i on i.id = ks.institution_id and i.status = 'active'
  left join public.knowledge_source_revisions kr
    on kr.id = ks.active_revision_id and kr.institution_id = ks.institution_id
  where ks.is_active;

  select count(*) into item_count
  from public.lightrag_reindex_campaign_items
  where campaign_id = campaign_id and item_kind = 'knowledge';
  update public.lightrag_reindex_campaigns
  set expected_knowledge_count = item_count
  where id = campaign_id;

  insert into public.lightrag_reindex_campaign_items (
    campaign_id, item_kind, institution_id, source_ref,
    old_pipeline_hash, scrape_revision_id
  )
  select
    campaign_id,
    'web_candidate',
    wir.institution_id,
    wir.id,
    wir.pipeline_hash,
    wir.id
  from public.web_scrape_item_revisions wir
  where wir.state = 'ready_for_review'
    and (wir.expires_at is null or wir.expires_at > now());

  select count(*) into item_count
  from public.lightrag_reindex_campaign_items
  where campaign_id = campaign_id and item_kind = 'web_candidate';
  update public.lightrag_reindex_campaigns
  set expected_candidate_count = item_count
  where id = campaign_id;

  insert into public.lightrag_reindex_campaign_items (
    campaign_id, item_kind, institution_id, source_ref, attachment_id
  )
  select
    campaign_id,
    'attachment',
    c.institution_id,
    a.id,
    a.id
  from public.agent_attachments a
  join public.agent_conversations c on c.id = a.conversation_id
  where a.state in ('ready', 'attached_to_form')
    and a.expires_at > now()
    and c.expires_at > now();

  select count(*) into item_count
  from public.lightrag_reindex_campaign_items
  where campaign_id = campaign_id and item_kind = 'attachment';
  update public.lightrag_reindex_campaigns
  set expected_attachment_count = item_count
  where id = campaign_id;

  update public.lightrag_reindex_campaigns
  set status = 'running', updated_at = now()
  where id = campaign_id;

  return campaign_id;
end;
$$;

create or replace function public.complete_lightrag_reindex_item(
  campaign_id uuid,
  item_id uuid,
  observed_pipeline_hash text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  campaign_status text;
  item_status text;
begin
  select status into campaign_status
  from public.lightrag_reindex_campaigns
  where id = campaign_id
  for update;
  if not found then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_FOUND';
  end if;
  if campaign_status <> 'running' then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_RUNNING';
  end if;

  select status into item_status
  from public.lightrag_reindex_campaign_items
  where id = item_id and campaign_id = campaign_id;
  if not found then
    raise exception 'LIGHTRAG_REINDEX_ITEM_NOT_FOUND';
  end if;
  if item_status not in ('queued', 'running') then
    raise exception 'LIGHTRAG_REINDEX_ITEM_NOT_ACTIVE';
  end if;

  update public.lightrag_reindex_campaign_items
  set status = 'completed',
      new_pipeline_hash = observed_pipeline_hash,
      updated_at = now()
  where id = item_id;
end;
$$;

create or replace function public.fail_lightrag_reindex_item(
  campaign_id uuid,
  item_id uuid,
  failure_code text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  campaign_status text;
begin
  select status into campaign_status
  from public.lightrag_reindex_campaigns
  where id = campaign_id;
  if not found then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_FOUND';
  end if;

  update public.lightrag_reindex_campaign_items
  set status = 'failed',
      failure_code = failure_code,
      updated_at = now()
  where id = item_id and campaign_id = campaign_id;
end;
$$;

create or replace function public.accept_lightrag_reindex_campaign(
  campaign_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  campaign_status text;
  incomplete_count int;
  knowledge_count int;
  candidate_count int;
  attachment_count int;
begin
  select status into campaign_status
  from public.lightrag_reindex_campaigns
  where id = campaign_id
  for update;
  if not found then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_FOUND';
  end if;
  if campaign_status not in ('running', 'ready') then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INVALID_STATE';
  end if;

  select count(*) into incomplete_count
  from public.lightrag_reindex_campaign_items
  where campaign_id = campaign_id
    and status <> 'completed';

  if incomplete_count > 0 then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INCOMPLETE';
  end if;

  update public.lightrag_reindex_campaigns
  set status = 'accepted',
      updated_at = now()
  where id = campaign_id;
end;
$$;

create or replace function public.rollback_lightrag_reindex_campaign(
  campaign_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  campaign_status text;
begin
  select status into campaign_status
  from public.lightrag_reindex_campaigns
  where id = campaign_id;
  if not found then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_FOUND';
  end if;
  if campaign_status not in ('running', 'ready') then
    raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INVALID_STATE';
  end if;

  update public.lightrag_reindex_campaigns
  set status = 'rolled_back',
      updated_at = now()
  where id = campaign_id;
end;
$$;

revoke all on function public.begin_lightrag_reindex_campaign(text) from public, anon, authenticated;
revoke all on function public.complete_lightrag_reindex_item(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.fail_lightrag_reindex_item(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.accept_lightrag_reindex_campaign(uuid) from public, anon, authenticated;
revoke all on function public.rollback_lightrag_reindex_campaign(uuid) from public, anon, authenticated;

grant execute on function public.begin_lightrag_reindex_campaign(text) to service_role;
grant execute on function public.complete_lightrag_reindex_item(uuid, uuid, text) to service_role;
grant execute on function public.fail_lightrag_reindex_item(uuid, uuid, text) to service_role;
grant execute on function public.accept_lightrag_reindex_campaign(uuid) to service_role;
grant execute on function public.rollback_lightrag_reindex_campaign(uuid) to service_role;
