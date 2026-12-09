-- GovAgent baseline: final platform schema reconstructed from the historical
-- Supabase migrations. No Supabase runtime is required; the auth/storage
-- objects below are local compatibility shims for the historical SQL.
create schema if not exists extensions;
create schema if not exists auth;
create schema if not exists storage;
create schema if not exists private;

do $roles$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_admin') then
    create role supabase_admin nologin;
  end if;
end $roles$;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;
create extension if not exists vector with schema extensions;

-- Local account table. Despite the historical name, this is owned by the
-- GovAgent API and is the only identity store. Passwords are Argon2id hashes.
create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email extensions.citext not null unique,
  password_hash text,
  email_confirmed_at timestamptz,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function auth.uid() returns uuid
language sql stable as $fn$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$fn$;

create or replace function auth.role() returns text
language sql stable as $fn$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon');
$fn$;

create or replace function auth.jwt() returns jsonb
language sql stable as $fn$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$fn$;

-- Historical storage objects are never used at runtime. They only satisfy the
-- old policy/function definitions in the baseline.
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function storage.foldername(name text) returns text[]
language sql immutable as $fn$
  select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)];
$fn$;
--
-- PostgreSQL database dump
--


-- Dumped from database version 17.12 (Debian 17.12-1.pgdg13+1)
-- Dumped by pg_dump version 17.12 (Debian 17.12-1.pgdg13+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: agent_attachment_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.agent_attachment_state AS ENUM (
    'uploading',
    'validating',
    'processing',
    'ready',
    'attached_to_form',
    'submitted',
    'rejected',
    'failed',
    'expired',
    'deleted'
);


--
-- Name: agent_message_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.agent_message_role AS ENUM (
    'user',
    'assistant'
);


--
-- Name: agent_message_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.agent_message_status AS ENUM (
    'committed',
    'failed'
);


--
-- Name: agent_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.agent_status AS ENUM (
    'draft',
    'published'
);


--
-- Name: agent_turn_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.agent_turn_status AS ENUM (
    'running',
    'completed',
    'failed',
    'unknown'
);


--
-- Name: connection_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.connection_status AS ENUM (
    'unknown',
    'healthy',
    'unhealthy'
);


--
-- Name: institution_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.institution_status AS ENUM (
    'active',
    'inactive'
);


--
-- Name: invitation_delivery_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.invitation_delivery_status AS ENUM (
    'sending',
    'sent'
);


--
-- Name: invitation_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.invitation_status AS ENUM (
    'pending',
    'accepted',
    'expired',
    'revoked'
);


--
-- Name: job_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.job_status AS ENUM (
    'pending',
    'processing',
    'ready',
    'completed',
    'failed',
    'superseded'
);


--
-- Name: knowledge_batch_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.knowledge_batch_status AS ENUM (
    'uploading',
    'parsing',
    'review',
    'indexing',
    'completed',
    'partial_failure',
    'failed'
);


--
-- Name: knowledge_job_operation; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.knowledge_job_operation AS ENUM (
    'index_revision',
    'parse_document',
    'delete_document'
);


--
-- Name: knowledge_publication_action; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.knowledge_publication_action AS ENUM (
    'publish',
    'unpublish'
);


--
-- Name: knowledge_publication_job_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.knowledge_publication_job_state AS ENUM (
    'pending',
    'processing',
    'completed',
    'failed'
);


--
-- Name: knowledge_review_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.knowledge_review_status AS ENUM (
    'parsing',
    'awaiting_review',
    'rejected',
    'approved',
    'parse_failed'
);


--
-- Name: knowledge_serving_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.knowledge_serving_state AS ENUM (
    'not_serving',
    'serving',
    'pending_deactivation',
    'deactivated'
);


--
-- Name: lightrag_document_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.lightrag_document_state AS ENUM (
    'pending',
    'processing',
    'processed',
    'serving',
    'deleting',
    'deleted',
    'failed'
);


--
-- Name: mcp_auth_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.mcp_auth_type AS ENUM (
    'none',
    'bearer_token'
);


--
-- Name: membership_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.membership_status AS ENUM (
    'active',
    'inactive'
);


--
-- Name: platform_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.platform_role AS ENUM (
    'platform_admin'
);


--
-- Name: processing_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.processing_status AS ENUM (
    'pending',
    'uploaded',
    'parsing',
    'awaiting_review',
    'rejected',
    'approved',
    'indexing',
    'parse_failed',
    'index_failed',
    'processing',
    'ready',
    'failed',
    'superseded'
);


--
-- Name: skill_owner_scope; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.skill_owner_scope AS ENUM (
    'platform',
    'institution'
);


--
-- Name: skill_publication_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.skill_publication_status AS ENUM (
    'published',
    'unpublished'
);


--
-- Name: source_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.source_kind AS ENUM (
    'file',
    'text',
    'url',
    'web'
);


--
-- Name: web_scrape_bulk_action; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_bulk_action AS ENUM (
    'keep',
    'discard',
    'reprocess',
    'retry'
);


--
-- Name: web_scrape_bulk_item_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_bulk_item_state AS ENUM (
    'pending',
    'processing',
    'succeeded',
    'failed'
);


--
-- Name: web_scrape_bulk_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_bulk_state AS ENUM (
    'pending',
    'processing',
    'completed',
    'completed_with_errors',
    'failed'
);


--
-- Name: web_scrape_config_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_config_state AS ENUM (
    'active',
    'paused',
    'disabled'
);


--
-- Name: web_scrape_job_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_job_state AS ENUM (
    'queued',
    'scraping',
    'needs_review',
    'failed',
    'cancelled',
    'retrying',
    'indexing',
    'purging',
    'completed'
);


--
-- Name: web_scrape_operation; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_operation AS ENUM (
    'scrape',
    'batch_scrape',
    'map',
    'crawl'
);


--
-- Name: web_scrape_result_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_result_kind AS ENUM (
    'content',
    'discovery'
);


--
-- Name: web_scrape_result_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_result_state AS ENUM (
    'discovered',
    'processing',
    'needs_review',
    'failed',
    'retrying',
    'indexing',
    'indexed',
    'rejected'
);


--
-- Name: web_scrape_run_item_outcome; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_run_item_outcome AS ENUM (
    'discovered',
    'skipped',
    'processed',
    'failed'
);


--
-- Name: web_scrape_run_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_run_state AS ENUM (
    'queued',
    'claiming',
    'submitted',
    'acquiring',
    'processing',
    'cancelling',
    'completed',
    'completed_with_errors',
    'failed',
    'cancelled'
);


--
-- Name: web_scrape_trigger; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.web_scrape_trigger AS ENUM (
    'manual',
    'schedule',
    'map_selection',
    'rescrape'
);


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: knowledge_spaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_spaces (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    owner_scope public.skill_owner_scope NOT NULL,
    institution_id uuid,
    CONSTRAINT knowledge_spaces_owner_shape CHECK ((((owner_scope = 'platform'::public.skill_owner_scope) AND (institution_id IS NULL)) OR ((owner_scope = 'institution'::public.skill_owner_scope) AND (institution_id IS NOT NULL))))
);


--
-- Name: accept_invitation(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.accept_invitation(invitation_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  invitation public.invitations%rowtype;
  caller_email extensions.citext;
begin
  if (select auth.uid()) is null then raise exception 'authentication required'; end if;

  select email::extensions.citext into caller_email
  from auth.users
  where id = (select auth.uid());

  select * into invitation
  from public.invitations
  where id = invitation_id
  for update;

  if invitation.id is null
    or invitation.status <> 'pending'
    or invitation.delivery_status <> 'sent' then
    raise exception 'invitation unavailable';
  end if;

  if invitation.expires_at <= now() then
    update public.invitations
    set status = 'expired', updated_at = now()
    where id = invitation.id;
    return null;
  end if;

  if invitation.email <> caller_email then raise exception 'invitation email mismatch'; end if;

  if exists (
    select 1
    from public.institution_members membership
    where membership.user_id = (select auth.uid())
      and membership.status = 'active'::public.membership_status
      and membership.institution_id <> invitation.institution_id
  ) then
    raise exception 'account already assigned to an active institution'
      using errcode = '23514';
  end if;

  insert into public.institution_members (institution_id, user_id)
  values (invitation.institution_id, (select auth.uid()))
  on conflict (institution_id, user_id) do update
  set status = 'active', updated_at = now();

  update public.invitations
  set status = 'accepted', accepted_by = (select auth.uid()), accepted_at = now(), updated_at = now()
  where id = invitation.id;

  return invitation.institution_id;
end;
$$;


--
-- Name: accept_lightrag_reindex_campaign(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.accept_lightrag_reindex_campaign(campaign_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not exists (
    select 1 from public.lightrag_reindex_campaigns
    where id = campaign_id and knowledge_space_id = private.platform_knowledge_space_id() and status in ('running', 'ready')
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INVALID_STATE'; end if;
  if exists (
    select 1 from public.lightrag_reindex_campaign_items
    where campaign_id = accept_lightrag_reindex_campaign.campaign_id
      and knowledge_space_id = private.platform_knowledge_space_id() and status <> 'completed'
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INCOMPLETE'; end if;
  update public.lightrag_reindex_campaigns
  set status = 'accepted', updated_at = now()
  where id = campaign_id and knowledge_space_id = private.platform_knowledge_space_id();
end;
$$;


--
-- Name: activate_lightrag_revision(uuid, text, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.activate_lightrag_revision(job_id uuid, worker_id text, expected_mapping_ids uuid[]) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.lightrag_document_mappings set state = 'serving', serving_at = now(), updated_at = now() where id = any(expected_mapping_ids) and knowledge_space_id = private.platform_knowledge_space_id();
  update public.knowledge_jobs set status = 'completed', completed_at = now(), lease_owner = null, lease_expires_at = null where id = job_id and knowledge_space_id = private.platform_knowledge_space_id() and lease_owner = worker_id;
  return found;
end;
$$;


--
-- Name: approve_knowledge_parse_draft(uuid, text, uuid, text, uuid, uuid, integer, uuid, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.approve_knowledge_parse_draft(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_draft_id uuid, p_expected_version integer, p_revision_id uuid, p_title text, p_bucket text, p_path text, p_checksum text) RETURNS TABLE(revision_id uuid, edit_version integer, job_id uuid, status text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_job uuid;
  next_revision_number integer;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id and source_id = p_source_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  if draft_row.version <> p_expected_version then raise exception 'REVISION_ID_CONFLICT'; end if;
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id and knowledge_space_id = draft_row.knowledge_space_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  if p_title is null or p_bucket <> 'knowledge-files' or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '23514', message = 'Invalid complete revision payload';
  end if;
  perform private.assert_owner_storage_path(p_path, space_row.id, source_row.id);

  if draft_row.review_status = 'approved'
     and draft_row.revision_id = p_revision_id
     and draft_row.final_markdown_checksum = p_checksum then
    return query
      select p_revision_id, source_row.edit_version, existing_job.id, existing_job.status::text
      from public.knowledge_jobs existing_job
      where existing_job.source_id = p_source_id
        and existing_job.revision_id = p_revision_id
        and existing_job.draft_id = p_draft_id
        and existing_job.operation = 'index_revision'
        and existing_job.knowledge_space_id = space_row.id
      order by existing_job.created_at, existing_job.id
      limit 1;
    if found then return; end if;
  end if;

  if draft_row.revision_id is null then
    select coalesce(max(revision_number), 0) + 1
      into next_revision_number
    from public.knowledge_source_revisions
    where source_id = p_source_id
      and knowledge_space_id = space_row.id;

    insert into public.knowledge_source_revisions(
      id, source_id, revision_number, status, content_checksum, created_by, knowledge_space_id
    ) values (p_revision_id, p_source_id, next_revision_number, 'indexing', p_checksum, p_actor_id, space_row.id);
    update public.knowledge_parse_drafts set revision_id = p_revision_id where id = draft_row.id;
  elsif draft_row.revision_id is distinct from p_revision_id then
    raise exception 'REVISION_ID_CONFLICT';
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'approved', approved_by = p_actor_id, approved_at = now(),
      final_markdown_path = p_path, final_markdown_checksum = p_checksum, updated_at = now()
  where id = draft_row.id;
  update public.knowledge_source_revisions
  set status = 'indexing', title_snapshot = p_title,
      content_storage_bucket = p_bucket, content_storage_path = p_path, content_checksum = p_checksum
  where id = p_revision_id;
  insert into public.knowledge_jobs(
    source_id, revision_id, draft_id, operation, status, max_attempts, knowledge_space_id
  ) values (p_source_id, p_revision_id, p_draft_id, 'index_revision', 'pending', 3, space_row.id)
  returning id into new_job;
  update public.knowledge_sources
  set title = p_title, latest_revision_id = p_revision_id, status = 'indexing',
      edit_version = public.knowledge_sources.edit_version + 1, updated_at = now()
  where id = p_source_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.approved', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success',
    jsonb_build_object('revision_id', p_revision_id, 'job_id', new_job,
                       'content_checksum', p_checksum)
  );
  return query select p_revision_id, source_row.edit_version + 1, new_job, 'indexing';
end;
$_$;


--
-- Name: archive_skill(uuid, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.archive_skill(p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: begin_agent_turn(uuid, integer, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.begin_agent_turn(conversation_id uuid, expected_version integer, idempotency_key text, request_hash text) RETURNS TABLE(kind text, turn_id uuid, actual_version integer)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_version integer;
  v_existing_id uuid;
  v_existing_request_hash text;
  v_existing_status text;
begin
  select c.version into v_version
  from public.agent_conversations c
  where c.id = begin_agent_turn.conversation_id
  for update;

  if not found then
    raise exception 'CONVERSATION_NOT_FOUND';
  end if;

  if v_version != begin_agent_turn.expected_version then
    return query select 'conflict'::text, null::uuid, v_version;
    return;
  end if;

  select t.id, t.request_hash, t.status
  into v_existing_id, v_existing_request_hash, v_existing_status
  from public.agent_turns t
  where t.conversation_id = begin_agent_turn.conversation_id
    and t.idempotency_key = begin_agent_turn.idempotency_key
  order by t.created_at desc
  limit 1;

  if v_existing_id is not null then
    if v_existing_request_hash = begin_agent_turn.request_hash then
      return query select 'existing'::text, v_existing_id, v_version;
    else
      return query select 'idempotency_conflict'::text, null::uuid, v_version;
    end if;
    return;
  end if;

  insert into public.agent_turns (
    conversation_id, idempotency_key, request_hash,
    expected_version, status
  ) values (
    begin_agent_turn.conversation_id,
    begin_agent_turn.idempotency_key,
    begin_agent_turn.request_hash,
    begin_agent_turn.expected_version,
    'running'
  )
  returning id into v_existing_id;

  return query select 'started'::text, v_existing_id, v_version;
end;
$$;


--
-- Name: agent_attachment_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_attachment_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    attachment_id uuid NOT NULL,
    job_kind text NOT NULL,
    idempotency_key text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    safe_failure_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_attachment_jobs_safe_failure_code_check CHECK (((safe_failure_code IS NULL) OR (char_length(safe_failure_code) <= 100)))
);


--
-- Name: claim_attachment_job(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_attachment_job(worker_id text, lease_seconds integer DEFAULT 90) RETURNS SETOF public.agent_attachment_jobs
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  claimed public.agent_attachment_jobs;
begin
  if worker_id is null or char_length(worker_id) not between 1 and 200 then
    raise exception 'invalid attachment worker id';
  end if;
  if lease_seconds not between 30 and 300 then
    raise exception 'invalid attachment lease duration';
  end if;

  select jobs.*
  into claimed
  from public.agent_attachment_jobs as jobs
  where (
    jobs.status = 'pending'
    or (
      jobs.status = 'processing'
      and jobs.lease_expires_at < statement_timestamp()
    )
  )
  and jobs.attempt < 5
  order by jobs.created_at, jobs.id
  for update skip locked
  limit 1;

  if not found then
    return;
  end if;

  update public.agent_attachment_jobs as jobs
  set
    status = 'processing',
    attempt = jobs.attempt + 1,
    lease_owner = worker_id,
    lease_expires_at = statement_timestamp() + make_interval(secs => lease_seconds),
    safe_failure_code = null
  where jobs.id = claimed.id
  returning jobs.* into claimed;

  return next claimed;
end;
$$;


--
-- Name: knowledge_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid,
    status public.job_status DEFAULT 'pending'::public.job_status NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    error jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    operation public.knowledge_job_operation DEFAULT 'index_revision'::public.knowledge_job_operation NOT NULL,
    mapping_id uuid,
    idempotency_key uuid DEFAULT gen_random_uuid() NOT NULL,
    max_attempts integer DEFAULT 3,
    draft_id uuid,
    superseded_at timestamp with time zone,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_jobs_attempt_check CHECK ((attempt >= 0)),
    CONSTRAINT knowledge_jobs_max_attempts_check CHECK (((max_attempts IS NULL) OR (max_attempts > 0))),
    CONSTRAINT knowledge_jobs_operation_shape_check CHECK ((((operation = 'parse_document'::public.knowledge_job_operation) AND (draft_id IS NOT NULL) AND (max_attempts IS NOT NULL)) OR ((operation = 'index_revision'::public.knowledge_job_operation) AND (revision_id IS NOT NULL) AND (mapping_id IS NULL) AND (max_attempts IS NOT NULL)) OR ((operation = 'delete_document'::public.knowledge_job_operation) AND (revision_id IS NOT NULL) AND (mapping_id IS NOT NULL) AND (max_attempts IS NULL)))),
    CONSTRAINT knowledge_jobs_progress_check CHECK (((progress >= 0) AND (progress <= 100))),
    CONSTRAINT knowledge_jobs_superseded_state_check CHECK ((((status)::text <> 'superseded'::text) OR ((lease_owner IS NULL) AND (lease_expires_at IS NULL) AND (superseded_at IS NOT NULL) AND (completed_at IS NOT NULL))))
);


--
-- Name: claim_knowledge_job(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_knowledge_job(worker_id text, lease_seconds integer DEFAULT 90) RETURNS SETOF public.knowledge_jobs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  candidate public.knowledge_jobs%rowtype;
  locked_source public.knowledge_sources%rowtype;
  stale_job record;
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'KNOWLEDGE_LEASE_INVALID';
  end if;

  -- A deactivation can make an in-flight indexing job permanently ineligible.
  -- Retire that orphaned lease so it cannot keep the worker health check stale.
  for stale_job in
    select job.id, job.revision_id, job.knowledge_space_id
    from public.knowledge_jobs job
    join public.knowledge_sources source
      on source.id = job.source_id
     and source.knowledge_space_id = job.knowledge_space_id
    join public.knowledge_spaces space
      on space.id = job.knowledge_space_id
    left join public.institutions institution
      on institution.id = space.institution_id
    where job.status = 'processing'
      and (job.lease_expires_at is null or job.lease_expires_at <= now())
      and job.operation in ('index_revision', 'parse_document')
      and (source.is_active = false or source.serving_state = 'pending_deactivation')
      and (
        space.owner_scope = 'platform'
        or (space.owner_scope = 'institution' and institution.status = 'active')
      )
    order by job.available_at, job.created_at, job.id
    for update of job, source skip locked
  loop
    update public.knowledge_jobs
    set status = 'superseded',
        superseded_at = coalesce(superseded_at, now()),
        completed_at = coalesce(completed_at, now()),
        lease_owner = null,
        lease_expires_at = null,
        error = jsonb_build_object('code', 'JOB_SUPERSEDED')
    where id = stale_job.id
      and status = 'processing';

    if stale_job.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'superseded'::public.processing_status,
          superseded_at = coalesce(superseded_at, now())
      where id = stale_job.revision_id
        and knowledge_space_id = stale_job.knowledge_space_id
        and status = 'processing';
    end if;
  end loop;

  select job.* into candidate
  from public.knowledge_jobs job
  join public.knowledge_sources source
    on source.id = job.source_id
   and source.knowledge_space_id = job.knowledge_space_id
  join public.knowledge_spaces space
    on space.id = job.knowledge_space_id
  left join public.institutions institution
    on institution.id = space.institution_id
  where job.available_at <= now()
    and (
      job.status = 'pending'
      or (
        job.status = 'processing'
        and (job.lease_expires_at is null or job.lease_expires_at <= now())
      )
    )
    and job.attempt < coalesce(job.max_attempts, 3)
    and (
      space.owner_scope = 'platform'
      or (space.owner_scope = 'institution' and institution.status = 'active')
    )
    and (
      (
        job.operation in ('index_revision', 'parse_document')
        and source.is_active
        and source.serving_state <> 'pending_deactivation'
      )
      or (
        job.operation = 'delete_document'
        and source.serving_state in ('serving', 'pending_deactivation', 'deactivated')
      )
    )
  order by
    case when job.operation = 'delete_document' then 1 else 0 end,
    job.available_at,
    job.created_at,
    job.id
  for update of source skip locked
  limit 1;

  if candidate.id is null then
    return;
  end if;

  select * into locked_source
  from public.knowledge_sources
  where id = candidate.source_id
    and knowledge_space_id = candidate.knowledge_space_id
  for update;

  select * into candidate
  from public.knowledge_jobs
  where id = candidate.id
    and knowledge_space_id = candidate.knowledge_space_id
  for update;

  if candidate.status not in ('pending', 'processing')
     or candidate.available_at > now()
     or candidate.attempt >= coalesce(candidate.max_attempts, 3)
     or (
       candidate.status = 'processing'
       and candidate.lease_expires_at is not null
       and candidate.lease_expires_at > now()
     )
  then
    return;
  end if;

  update public.knowledge_jobs
  set status = 'processing',
      attempt = candidate.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      started_at = coalesce(candidate.started_at, now()),
      error = null
  where id = candidate.id
    and knowledge_space_id = candidate.knowledge_space_id
  returning * into candidate;

  if candidate.operation = 'delete_document' then
    update public.lightrag_document_mappings
    set state = 'deleting', updated_at = now()
    where id = candidate.mapping_id
      and knowledge_space_id = candidate.knowledge_space_id;
  else
    if candidate.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'processing', error = null
      where id = candidate.revision_id
        and source_id = candidate.source_id
        and knowledge_space_id = candidate.knowledge_space_id;
    end if;
    if candidate.operation = 'parse_document'
       or locked_source.latest_revision_id is not distinct from candidate.revision_id
    then
      update public.knowledge_sources
      set status = case
          when active_revision_id is null then 'processing'::public.processing_status
          else 'ready'::public.processing_status
        end,
        last_error = null,
        updated_at = now()
      where id = candidate.source_id
        and knowledge_space_id = candidate.knowledge_space_id;
    end if;
  end if;

  return next candidate;
end;
$$;


--
-- Name: claim_knowledge_publication_job(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_knowledge_publication_job(worker_id text, lease_seconds integer) RETURNS TABLE(id uuid, source_id uuid, revision_id uuid, action public.knowledge_publication_action, status public.knowledge_publication_job_state, artifact_bucket text, artifact_storage_key text, artifact_media_type text, artifact_checksum text, expected_mapping_ids uuid[], attempt integer, max_attempts integer, lease_owner text, remote_mutation_started_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.knowledge_publication_jobs%rowtype;
  expected uuid[];
begin
  if lease_seconds not between 30 and 300 then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  select publication_job.* into job
  from public.knowledge_publication_jobs as publication_job
  where publication_job.available_at <= now()
    and (
      publication_job.status = 'pending'
      or (
        publication_job.status = 'processing'
        and (
          publication_job.lease_expires_at is null
          or publication_job.lease_expires_at < now()
        )
      )
    )
  order by publication_job.available_at, publication_job.created_at, publication_job.id
  for update of publication_job skip locked
  limit 1;
  if job.id is null then
    return;
  end if;

  update public.knowledge_publication_jobs as publication_job
  set status = 'processing',
      attempt = job.attempt + 1,
      lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds)
  where publication_job.id = job.id
  returning publication_job.* into job;

  select coalesce(array_agg(mapping.id order by mapping.id), '{}'::uuid[])
  into expected
  from public.lightrag_document_mappings mapping
  where mapping.source_id = job.source_id
    and mapping.revision_id = job.revision_id
    and mapping.state = 'serving'
    and mapping.knowledge_space_id = job.knowledge_space_id;

  return query
  select
    job.id,
    job.source_id,
    job.revision_id,
    job.action,
    job.status,
    document.artifact_bucket,
    document.artifact_storage_key,
    document.artifact_media_type,
    document.artifact_checksum,
    expected,
    job.attempt,
    job.max_attempts,
    job.lease_owner,
    job.remote_mutation_started_at
  from public.knowledge_indexed_documents document
  where document.source_id = job.source_id
    and document.revision_id = job.revision_id
    and document.knowledge_space_id = job.knowledge_space_id;
end;
$$;


--
-- Name: claim_mcp_mutation_idempotency(uuid, text, uuid, text, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_mcp_mutation_idempotency(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_target_tool_id uuid, p_idempotency_key uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  connection_row public.mcp_connections%rowtype;
begin
  select c.* into connection_row
  from public.mcp_connections c
  join public.mcp_tools t on t.connection_id = c.id
  where t.id = p_target_tool_id;
  if connection_row.id is null then
    raise exception 'MCP_TOOL_NOT_FOUND';
  end if;
  perform private.assert_management_target(
    p_actor_id, connection_row.owner_scope, connection_row.institution_id
  );
  insert into public.mcp_mutation_idempotency (institution_id, tool_id, idempotency_key)
  values (connection_row.institution_id, p_target_tool_id, p_idempotency_key)
  on conflict do nothing;
  return found;
end;
$$;


--
-- Name: claim_skill_package_cleanup_jobs(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_skill_package_cleanup_jobs(p_max_jobs integer DEFAULT 10) RETURNS TABLE(id uuid, institution_id uuid, actor_id uuid, reason text, object_keys jsonb)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  return query
  update public.skill_package_cleanup_jobs job
  set lease_owner = coalesce(pg_backend_pid()::text, 'unknown'),
      lease_expires_at = now() + interval '5 minutes'
  where job.id = (
    select job2.id
    from public.skill_package_cleanup_jobs job2
    where job2.lease_expires_at is null
       or job2.lease_expires_at <= now()
    order by job2.created_at
    limit 1
    for update skip locked
  )
  returning
    job.id,
    job.institution_id,
    job.actor_id,
    job.reason,
    job.object_keys;
end;
$$;


--
-- Name: web_scrape_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    operation public.web_scrape_operation NOT NULL,
    trigger public.web_scrape_trigger NOT NULL,
    trigger_actor_id uuid,
    parent_run_id uuid,
    firecrawl_job_id text,
    state public.web_scrape_run_state DEFAULT 'queued'::public.web_scrape_run_state NOT NULL,
    cancel_requested_at timestamp with time zone,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    heartbeat_at timestamp with time zone,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    counts jsonb DEFAULT '{"kept": 0, "failed": 0, "fetched": 0, "discarded": 0, "processed": 0, "unchanged": 0, "discovered": 0}'::jsonb NOT NULL,
    failure_code text,
    failure_summary text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    job_id uuid NOT NULL,
    automatic_retry_count integer DEFAULT 0 NOT NULL,
    max_automatic_retries integer DEFAULT 5 NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT web_scrape_runs_attempt_check CHECK ((attempt >= 0)),
    CONSTRAINT web_scrape_runs_automatic_retry_count_check CHECK ((automatic_retry_count >= 0)),
    CONSTRAINT web_scrape_runs_counts_check CHECK ((jsonb_typeof(counts) = 'object'::text)),
    CONSTRAINT web_scrape_runs_failure_summary_check CHECK (((failure_summary IS NULL) OR (char_length(failure_summary) <= 500))),
    CONSTRAINT web_scrape_runs_max_attempts_check CHECK (((max_attempts >= 1) AND (max_attempts <= 20))),
    CONSTRAINT web_scrape_runs_max_automatic_retries_check CHECK (((max_automatic_retries >= 1) AND (max_automatic_retries <= 20)))
);


--
-- Name: claim_web_scrape_attempt(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_web_scrape_attempt(worker_id text, lease_seconds integer) RETURNS SETOF public.web_scrape_runs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  run public.web_scrape_runs%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select * into run
  from public.web_scrape_runs
  where state in ('queued','claiming','submitted','acquiring','processing','cancelling')
    and (lease_expires_at is null or lease_expires_at < now())
  order by available_at, created_at, id
  for update skip locked
  limit 1;
  if run.id is null then return; end if;
  update public.web_scrape_runs
  set state = 'claiming', lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(), started_at = coalesce(started_at, now()), updated_at = now()
  where id = run.id
  returning * into run;
  return next run;
end;
$$;


--
-- Name: claim_web_scrape_index_result(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_web_scrape_index_result(worker_id text, lease_seconds integer) RETURNS TABLE(result_id uuid, job_id uuid, knowledge_space_id uuid, canonical_url text, normalized_checksum text, artifact_bucket text, artifact_storage_key text, artifact_media_type text, lease_owner text, lease_expires_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  result public.web_scrape_item_revisions%rowtype;
  artifact public.web_scrape_result_artifacts%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select rev.* into result
  from public.web_scrape_item_revisions rev
  where rev.state = 'indexing'
  order by rev.created_at, rev.id
  for update skip locked
  limit 1;
  if result.id is null then return; end if;
  select * into artifact
  from public.web_scrape_result_artifacts a
  where a.result_id = result.id and a.knowledge_space_id = result.knowledge_space_id
  order by a.created_at, a.id
  limit 1;
  update public.web_scrape_item_revisions
  set index_lease_owner = worker_id,
      index_lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = result.id;
  return query
    select result.id, result.job_id, result.knowledge_space_id, result.canonical_url,
           result.normalized_checksum, 'web-scrape-files', artifact.storage_key,
           artifact.media_type, worker_id, now() + make_interval(secs => lease_seconds);
end;
$$;


--
-- Name: web_scrape_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_by uuid NOT NULL,
    operation public.web_scrape_operation NOT NULL,
    source_url text NOT NULL,
    state public.web_scrape_job_state DEFAULT 'queued'::public.web_scrape_job_state NOT NULL,
    request_options jsonb,
    attempt_count integer DEFAULT 0 NOT NULL,
    counts jsonb DEFAULT '{"failed": 0, "indexed": 0, "acquired": 0, "indexing": 0, "rejected": 0, "discovered": 0, "needsReview": 0}'::jsonb NOT NULL,
    last_error_code text,
    last_error_summary text,
    state_changed_at timestamp with time zone DEFAULT now() NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    cancel_requested_at timestamp with time zone,
    options_purged_at timestamp with time zone,
    terminal_at timestamp with time zone,
    deleted_at timestamp with time zone,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT web_scrape_jobs_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT web_scrape_jobs_check CHECK (((state <> 'completed'::public.web_scrape_job_state) OR ((request_options IS NULL) AND (options_purged_at IS NOT NULL)))),
    CONSTRAINT web_scrape_jobs_check1 CHECK (((request_options IS NOT NULL) OR (state = 'completed'::public.web_scrape_job_state) OR (deleted_at IS NOT NULL))),
    CONSTRAINT web_scrape_jobs_counts_check CHECK ((jsonb_typeof(counts) = 'object'::text)),
    CONSTRAINT web_scrape_jobs_last_error_code_check CHECK (((last_error_code IS NULL) OR ((char_length(last_error_code) >= 1) AND (char_length(last_error_code) <= 100)))),
    CONSTRAINT web_scrape_jobs_last_error_summary_check CHECK (((last_error_summary IS NULL) OR ((char_length(last_error_summary) >= 1) AND (char_length(last_error_summary) <= 500)))),
    CONSTRAINT web_scrape_jobs_operation_check CHECK ((operation = ANY (ARRAY['scrape'::public.web_scrape_operation, 'crawl'::public.web_scrape_operation, 'map'::public.web_scrape_operation]))),
    CONSTRAINT web_scrape_jobs_request_options_check CHECK (((request_options IS NULL) OR (jsonb_typeof(request_options) = 'object'::text))),
    CONSTRAINT web_scrape_jobs_source_url_check CHECK (((char_length(source_url) >= 8) AND (char_length(source_url) <= 4096)))
);


--
-- Name: claim_web_scrape_options_purge(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_web_scrape_options_purge(worker_id text, lease_seconds integer) RETURNS SETOF public.web_scrape_jobs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.web_scrape_jobs%rowtype;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  select * into job
  from public.web_scrape_jobs
  where state = 'purging'
    and (lease_expires_at is null or lease_expires_at < now())
  order by state_changed_at, id
  for update skip locked
  limit 1;
  if job.id is null then return; end if;
  update public.web_scrape_jobs
  set lease_owner = worker_id,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      updated_at = now()
  where id = job.id
  returning * into job;
  return next job;
end;
$$;


--
-- Name: cleanup_expired_skill_package_uploads(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_expired_skill_package_uploads() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  delete from public.skill_package_upload_files
  where upload_id in (
    select id
    from public.skill_package_uploads
    where created_at < now() - interval '24 hours'
      and completed_at is null
  );

  delete from public.skill_package_uploads
  where created_at < now() - interval '24 hours'
    and completed_at is null;
end;
$$;


--
-- Name: commit_agent_workflow_boundary(uuid, uuid, integer, text, jsonb, text, jsonb, jsonb, text, text, jsonb, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.commit_agent_workflow_boundary(p_conversation_id uuid, p_turn_id uuid, p_expected_version integer, p_state text, p_gate_state jsonb, p_run_state text, p_skill_state jsonb, p_messages jsonb, p_event_type text, p_event_outcome text, p_event_metadata jsonb, p_correlation_id uuid) RETURNS TABLE(new_version integer, message_ids uuid[])
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_conversation record;
  v_new_version integer;
  v_message_ids uuid[];
  v_message_record record;
  v_ordinal integer;
  v_event_type text;
  v_event_outcome text;
begin
  if p_messages is null or pg_catalog.jsonb_typeof(p_messages) <> 'array' then
    raise exception using errcode = '22023', message = 'MESSAGES_INVALID';
  end if;
  if p_skill_state is null
    or pg_catalog.jsonb_typeof(p_skill_state) <> 'object'
    or pg_catalog.jsonb_typeof(p_skill_state->'activations') <> 'array'
    or pg_catalog.jsonb_array_length(p_skill_state->'activations') > 32 then
    raise exception using errcode = '22023', message = 'SKILL_STATE_INVALID';
  end if;

  select version, public_state into v_conversation
  from public.agent_conversations
  where id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND';
  end if;
  if v_conversation.version != p_expected_version then
    raise exception using errcode = '23514', message = 'VERSION_CONFLICT';
  end if;

  if not exists (
    select 1 from public.agent_turns
    where id = p_turn_id and conversation_id = p_conversation_id and status = 'running'
  ) then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND_OR_NOT_RUNNING';
  end if;

  v_new_version := v_conversation.version + 1;

  select coalesce(pg_catalog.max(ordinal) + 1, 0) into v_ordinal
  from public.agent_messages where conversation_id = p_conversation_id;

  for v_message_record in select * from pg_catalog.jsonb_to_recordset(p_messages) as x(
    id uuid, role text, content text, citations jsonb, attachment_ids uuid[]
  )
  loop
    if exists (
      select 1
      from pg_catalog.unnest(coalesce(v_message_record.attachment_ids, '{}'::uuid[])) as attachment_id
      where not exists (
        select 1
        from public.agent_attachments attachment
        where attachment.id = attachment_id
          and attachment.conversation_id = p_conversation_id
      )
    ) then
      raise exception using errcode = '42501', message = 'ATTACHMENT_SCOPE_VIOLATION';
    end if;
    insert into public.agent_messages (
      id, conversation_id, ordinal, role, content, status, citations, attachment_ids
    )
    values (
      v_message_record.id, p_conversation_id, v_ordinal,
      v_message_record.role::public.agent_message_role, v_message_record.content,
      'committed', v_message_record.citations,
      coalesce(v_message_record.attachment_ids, '{}'::uuid[])
    );
    v_message_ids := pg_catalog.array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  insert into public.agent_workflow_snapshots (
    conversation_id, gate_state, run_state, skill_state,
    schema_version, conversation_version
  )
  values (
    p_conversation_id, p_gate_state, p_run_state, p_skill_state,
    1, v_new_version
  )
  on conflict (conversation_id) do update set
    gate_state = excluded.gate_state,
    run_state = excluded.run_state,
    skill_state = excluded.skill_state,
    conversation_version = excluded.conversation_version,
    updated_at = pg_catalog.now();

  update public.agent_conversations
  set version = v_new_version, public_state = p_state, updated_at = pg_catalog.now()
  where id = p_conversation_id;

  v_event_type := case
    when p_event_type in (
      'routing', 'retrieval', 'consent', 'confirmation',
      'tool_execution', 'fallback', 'error', 'unknown', 'handoff'
    ) then p_event_type
    when p_event_type = 'turn_terminal' and p_event_outcome = 'failed' then 'error'
    when p_event_outcome = 'failed' then 'error'
    when p_event_outcome = 'handoff' then 'handoff'
    else 'unknown'
  end;
  v_event_outcome := case
    when p_event_outcome in ('success', 'failure', 'retryable', 'unknown', 'handoff')
      then p_event_outcome
    when p_event_outcome = 'completed' then 'success'
    when p_event_outcome = 'failed' then 'failure'
    else 'unknown'
  end;

  insert into public.agent_events (
    conversation_id, correlation_id, event_type, public_state, outcome, metadata, expires_at
  )
  values (
    p_conversation_id, p_correlation_id, v_event_type, p_state, v_event_outcome,
    p_event_metadata, pg_catalog.now() + interval '30 days'
  );

  return query select v_new_version, v_message_ids;
end;
$$;


--
-- Name: commit_agent_workflow_boundary_v2(uuid, uuid, integer, text, jsonb, text, jsonb, text, text, jsonb, uuid, text, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.commit_agent_workflow_boundary_v2(p_conversation_id uuid, p_turn_id uuid, p_expected_version integer, p_state text, p_gate_state jsonb, p_run_state text, p_messages jsonb, p_event_type text, p_event_outcome text, p_event_metadata jsonb, p_correlation_id uuid, p_turn_status text, p_final_state text, p_message_id uuid, p_safe_error_code text) RETURNS TABLE(new_version integer, message_ids uuid[])
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_conversation record;
  v_turn record;
  v_new_version integer;
  v_message_ids uuid[] := '{}'::uuid[];
  v_message_record record;
  v_ordinal integer;
  v_event_type text;
  v_event_outcome text;
  v_attachment_ids uuid[];
begin
  if p_turn_status not in ('completed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_TURN_FINAL_STATUS';
  end if;

  select c.version, c.public_state
  into v_conversation
  from public.agent_conversations c
  where c.id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND';
  end if;

  select t.status::text, t.final_version, t.message_id, t.safe_error_code
  into v_turn
  from public.agent_turns t
  where t.id = p_turn_id
    and t.conversation_id = p_conversation_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND';
  end if;

  -- A repeated request after a lost response is read-only once the turn is
  -- terminal. This is the database-side idempotency guard.
  if v_turn.status <> 'running' then
    return query select coalesce(v_turn.final_version, v_conversation.version),
      case when v_turn.message_id is null
        then '{}'::uuid[]
        else array[v_turn.message_id]
      end;
    return;
  end if;

  if v_conversation.version <> p_expected_version then
    raise exception using errcode = '23514', message = 'VERSION_CONFLICT';
  end if;

  if jsonb_typeof(p_messages) <> 'array' then
    raise exception using errcode = '22023', message = 'INVALID_MESSAGES';
  end if;

  -- Attachment ownership is checked inside the same transaction as the
  -- message insert, so a partial boundary cannot escape the conversation.
  if exists (
    select 1
    from jsonb_to_recordset(p_messages) as x(attachment_ids jsonb)
    cross join lateral jsonb_array_elements_text(coalesce(x.attachment_ids, '[]'::jsonb)) as a(id)
    where not exists (
      select 1
      from public.agent_attachments a2
      where a2.id = a.id::uuid
        and a2.conversation_id = p_conversation_id
    )
  ) then
    raise exception using errcode = '42501', message = 'ATTACHMENT_SCOPE_VIOLATION';
  end if;

  v_new_version := v_conversation.version + 1;

  select coalesce(max(m.ordinal) + 1, 0)
  into v_ordinal
  from public.agent_messages m
  where m.conversation_id = p_conversation_id;

  for v_message_record in
    select * from jsonb_to_recordset(p_messages) as x(
      id uuid,
      role text,
      content text,
      citations jsonb,
      attachment_ids jsonb
    )
  loop
    if v_message_record.role not in ('user', 'assistant')
      or v_message_record.content is null then
      raise exception using errcode = '22023', message = 'INVALID_MESSAGE';
    end if;

    v_attachment_ids := case
      when jsonb_typeof(v_message_record.attachment_ids) = 'array' then
        array(
          select value::uuid
          from jsonb_array_elements_text(v_message_record.attachment_ids) as ids(value)
        )
      else '{}'::uuid[]
    end;

    insert into public.agent_messages (
      id, conversation_id, ordinal, role, content, status, citations, attachment_ids
    ) values (
      v_message_record.id,
      p_conversation_id,
      v_ordinal,
      v_message_record.role::public.agent_message_role,
      v_message_record.content,
      'committed'::public.agent_message_status,
      case when jsonb_typeof(v_message_record.citations) = 'array'
        then v_message_record.citations else '[]'::jsonb end,
      v_attachment_ids
    );
    v_message_ids := array_append(v_message_ids, v_message_record.id);
    v_ordinal := v_ordinal + 1;
  end loop;

  insert into public.agent_workflow_snapshots (
    conversation_id, gate_state, run_state, schema_version, conversation_version
  ) values (
    p_conversation_id, p_gate_state, p_run_state, 1, v_new_version
  )
  on conflict (conversation_id) do update set
    gate_state = excluded.gate_state,
    run_state = excluded.run_state,
    schema_version = excluded.schema_version,
    conversation_version = excluded.conversation_version,
    updated_at = now();

  update public.agent_conversations
  set version = v_new_version,
      public_state = p_state,
      updated_at = now()
  where id = p_conversation_id;

  v_event_type := case
    when p_event_type in (
      'routing', 'retrieval', 'consent', 'confirmation', 'tool_execution',
      'fallback', 'error', 'unknown', 'handoff'
    ) then p_event_type
    else 'error'
  end;
  v_event_outcome := case
    when p_event_outcome in ('success', 'failure', 'retryable', 'unknown', 'handoff')
      then p_event_outcome
    else 'success'
  end;

  insert into public.agent_events (
    conversation_id, correlation_id, event_type, public_state, outcome,
    metadata, expires_at
  ) values (
    p_conversation_id,
    p_correlation_id,
    v_event_type,
    p_state,
    v_event_outcome,
    case when jsonb_typeof(p_event_metadata) = 'object'
      then p_event_metadata else '{}'::jsonb end,
    now() + interval '30 days'
  );

  update public.agent_turns
  set status = p_turn_status::public.agent_turn_status,
      final_state = p_final_state,
      final_version = v_new_version,
      message_id = p_message_id,
      safe_error_code = p_safe_error_code,
      updated_at = now()
  where id = p_turn_id;

  return query select v_new_version, v_message_ids;
end;
$$;


--
-- Name: commit_skill_revision(uuid, text, uuid, text, uuid, uuid, integer, text, text, text, text, text, jsonb, text, text, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.commit_skill_revision(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_agent_id uuid, p_skill_id uuid DEFAULT NULL::uuid, p_expected_lock_version integer DEFAULT 0, p_name text DEFAULT ''::text, p_description text DEFAULT ''::text, p_instructions text DEFAULT ''::text, p_source text DEFAULT 'manual'::text, p_root_checksum text DEFAULT ''::text, p_file_manifest jsonb DEFAULT '[]'::jsonb, p_spec_flavor text DEFAULT 'generic'::text, p_validation_status text DEFAULT 'valid'::text, p_warnings jsonb DEFAULT '[]'::jsonb, p_model_name text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
$_$;


--
-- Name: complete_attachment_job(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_attachment_job(job_id uuid, worker_id text) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  completed_attachment_id uuid;
begin
  update public.agent_attachment_jobs as jobs
  set
    status = 'completed',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = null
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
  returning jobs.attachment_id into completed_attachment_id;

  if completed_attachment_id is null then
    return false;
  end if;

  update public.agent_attachment_artifacts as artifacts
  set
    processing_state = 'ready',
    safe_failure_code = null
  where artifacts.attachment_id = completed_attachment_id
    and artifacts.parser_version is not null
    and artifacts.encrypted_artifact_ref is not null
    and artifacts.artifact_iv is not null
    and artifacts.artifact_authentication_tag is not null;

  return true;
end;
$$;


--
-- Name: complete_knowledge_isolated_index(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_knowledge_isolated_index(job_id uuid, worker_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_job public.knowledge_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
begin
  select * into v_job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if v_job.id is null
     or v_job.operation <> 'index_revision'
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_source.id is null then
    raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND';
  end if;
  if v_source.indexed_revision_id is distinct from v_job.revision_id then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;
  if not exists (
    select 1
    from public.knowledge_indexed_documents document
    where document.source_id = v_job.source_id
      and document.revision_id = v_job.revision_id
      and document.knowledge_space_id = v_job.knowledge_space_id
  ) then
    raise exception 'KNOWLEDGE_INDEX_NOT_MATERIALIZED';
  end if;

  update public.knowledge_source_revisions
  set status = 'ready', error = null
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_sources
  set status = 'ready', last_error = null, updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$$;


--
-- Name: complete_knowledge_job(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_knowledge_job(job_id uuid, worker_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.knowledge_jobs%rowtype;
  chunks integer;
begin
  select * into job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if job.id is null
     or job.status <> 'processing'
     or job.lease_owner <> worker_id
     or job.lease_expires_at <= now()
  then
    raise exception 'invalid or expired lease';
  end if;
  select count(*) into chunks
  from public.knowledge_chunks
  where source_id = job.source_id
    and revision_id = job.revision_id
    and knowledge_space_id = job.knowledge_space_id;
  if chunks = 0 then
    raise exception 'revision has no chunks';
  end if;
  update public.knowledge_source_revisions
  set status = 'ready', chunk_count = chunks, activated_at = now(), error = null
  where id = job.revision_id
    and knowledge_space_id = job.knowledge_space_id;
  update public.knowledge_sources
  set status = 'ready',
      active_revision_id = job.revision_id,
      indexed_revision_id = job.revision_id,
      updated_at = now()
  where id = job.source_id
    and knowledge_space_id = job.knowledge_space_id;
  update public.knowledge_jobs
  set status = 'completed', progress = 100, completed_at = now(),
      lease_owner = null, lease_expires_at = null
  where id = job.id
    and knowledge_space_id = job.knowledge_space_id;
end;
$$;


--
-- Name: complete_knowledge_parse(uuid, uuid, text, text, text, text, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_knowledge_parse(p_job_id uuid, p_draft_id uuid, p_parser_version text, p_pipeline_version text, p_parser_markdown_path text, p_derivative_path text, p_parse_metadata jsonb, p_parse_statistics jsonb, p_warnings jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  select * into space_row
  from public.knowledge_spaces
  where id = draft_row.knowledge_space_id;
  if space_row.id is null then raise exception 'KNOWLEDGE_SPACE_NOT_FOUND'; end if;
  perform private.assert_owner_storage_path(p_parser_markdown_path, space_row.id, draft_row.source_id);
  if p_derivative_path is not null and p_derivative_path <> '' then
    perform private.assert_owner_storage_path(p_derivative_path, space_row.id, draft_row.source_id);
  end if;

  update public.knowledge_parse_drafts
  set review_status = 'awaiting_review', parser_version = p_parser_version,
      pipeline_version = p_pipeline_version, parser_markdown_path = p_parser_markdown_path,
      derivative_path = nullif(p_derivative_path, ''),
      parse_metadata = coalesce(p_parse_metadata, '{}'::jsonb),
      parse_statistics = coalesce(p_parse_statistics, '{}'::jsonb),
      warnings = coalesce(p_warnings, '[]'::jsonb), updated_at = now()
  where id = p_draft_id and review_status = 'parsing';
  if not found then raise exception 'DRAFT_NOT_PARSING'; end if;

  update public.knowledge_jobs
  set status = 'ready', progress = 100, completed_at = coalesce(completed_at, now()),
      lease_owner = null, lease_expires_at = null
  where id = p_job_id and draft_id = p_draft_id and knowledge_space_id = draft_row.knowledge_space_id;
  if not found then raise exception 'KNOWLEDGE_JOB_NOT_FOUND'; end if;

  update public.knowledge_sources
  set status = 'awaiting_review', updated_at = now()
  where id = draft_row.source_id and knowledge_space_id = draft_row.knowledge_space_id;
end;
$$;


--
-- Name: complete_knowledge_publish(uuid, text, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_knowledge_publish(job_id uuid, worker_id text, expected_mapping_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
  for update;
  if v_job.id is null
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
     or v_job.action <> 'publish'
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_source.id is null then
    raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND';
  end if;
  if v_source.indexed_revision_id is distinct from v_job.revision_id then
    raise exception 'KNOWLEDGE_PUBLICATION_REVISION_MISMATCH';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_REVISION_NOT_FOUND';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and mapping.source_id = v_job.source_id
    and mapping.revision_id = v_job.revision_id
    and mapping.knowledge_space_id = v_job.knowledge_space_id
    and mapping.state = 'processed';
  if v_mapping_count <> cardinality(coalesce(expected_mapping_ids, '{}'::uuid[])) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_SET_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'serving',
      serving_at = now(),
      last_error = null,
      updated_at = now()
  where id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_source_revisions
  set serving_state = 'serving'::public.knowledge_serving_state,
      activated_at = now(),
      status = 'ready',
      error = null
  where id = v_revision.id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_sources
  set active_revision_id = v_job.revision_id,
      serving_state = 'serving'::public.knowledge_serving_state,
      status = 'ready',
      publication_action = null,
      publication_failure_code = null,
      last_error = null,
      updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$$;


--
-- Name: complete_knowledge_publish_rollback(uuid, text, uuid[], jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_knowledge_publish_rollback(job_id uuid, worker_id text, expected_mapping_ids uuid[], failure jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.knowledge_publication_jobs
  set status = 'pending',
      failure_code = coalesce(failure->>'code', 'ROLLBACK_REQUIRED'),
      failure_summary = left(failure->>'message', 500),
      lease_owner = null,
      lease_expires_at = null,
      available_at = now()
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id;
  if not found then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
end;
$$;


--
-- Name: complete_knowledge_unpublish(uuid, text, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_knowledge_unpublish(job_id uuid, worker_id text, expected_mapping_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_revision public.knowledge_source_revisions%rowtype;
  v_mapping_count integer;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
  for update;
  if v_job.id is null
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
     or v_job.action <> 'unpublish'
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  select count(*) into v_mapping_count
  from public.lightrag_document_mappings mapping
  where mapping.id = any(coalesce(expected_mapping_ids, '{}'::uuid[]))
    and mapping.source_id = v_job.source_id
    and mapping.revision_id = v_job.revision_id
    and mapping.knowledge_space_id = v_job.knowledge_space_id
    and mapping.state = 'deleted';
  if v_mapping_count <> cardinality(coalesce(expected_mapping_ids, '{}'::uuid[])) then
    raise exception 'KNOWLEDGE_PUBLICATION_MAPPING_NOT_DELETED';
  end if;

  select * into v_revision
  from public.knowledge_source_revisions
  where id = v_job.revision_id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;
  if v_revision.id is null then
    raise exception 'KNOWLEDGE_SOURCE_REVISION_NOT_FOUND';
  end if;

  update public.knowledge_source_revisions
  set serving_state = 'not_serving'::public.knowledge_serving_state
  where id = v_revision.id
    and source_id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_sources
  set active_revision_id = null,
      serving_state = 'not_serving'::public.knowledge_serving_state,
      publication_action = null,
      publication_failure_code = null,
      updated_at = now()
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_publication_jobs
  set status = 'completed',
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      failure_code = null,
      failure_summary = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$$;


--
-- Name: complete_lightrag_document_delete(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_lightrag_document_delete(job_id uuid, worker_id text, mapping_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  target_job public.knowledge_jobs%rowtype;
  target_mapping public.lightrag_document_mappings%rowtype;
begin
  select * into target_job
  from public.knowledge_jobs
  where id = job_id
  for update;

  if target_job.id is null
     or target_job.mapping_id is distinct from mapping_id
  then
    raise exception 'DELETE_JOB_NOT_FOUND';
  end if;

  select * into target_mapping
  from public.lightrag_document_mappings
  where id = mapping_id
    and knowledge_space_id = target_job.knowledge_space_id
  for update;

  if target_mapping.id is null then
    raise exception 'DELETE_MAPPING_NOT_FOUND';
  end if;

  if target_job.status <> 'processing'
     or target_job.operation <> 'delete_document'
     or target_job.lease_owner <> worker_id
     or target_job.lease_expires_at is null
     or target_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  update public.lightrag_document_mappings
  set state = 'deleted',
      deleted_at = now(),
      last_error = null,
      updated_at = now()
  where id = target_mapping.id
    and knowledge_space_id = target_job.knowledge_space_id;

  update public.knowledge_jobs
  set status = 'completed',
      progress = 100,
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null,
      error = null
  where id = target_job.id
    and knowledge_space_id = target_job.knowledge_space_id;
end;
$$;


--
-- Name: complete_lightrag_reindex_item(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_lightrag_reindex_item(campaign_id uuid, item_id uuid, observed_pipeline_hash text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not exists (
    select 1 from public.lightrag_reindex_campaigns
    where id = campaign_id and knowledge_space_id = private.platform_knowledge_space_id() and status = 'running'
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_RUNNING'; end if;
  update public.lightrag_reindex_campaign_items
  set status = 'completed', new_pipeline_hash = observed_pipeline_hash, updated_at = now()
  where id = item_id and campaign_id = complete_lightrag_reindex_item.campaign_id
    and knowledge_space_id = private.platform_knowledge_space_id() and status in ('queued', 'running');
  if not found then raise exception 'LIGHTRAG_REINDEX_ITEM_NOT_ACTIVE'; end if;
end;
$$;


--
-- Name: complete_web_scrape_result_index(uuid, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.complete_web_scrape_result_index(result_id uuid, worker_id text, p_workspace_key text, p_document_key text, p_content_checksum text, p_pipeline_hash text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_result public.web_scrape_item_revisions%rowtype;
  v_job public.web_scrape_jobs%rowtype;
  v_artifact public.web_scrape_result_artifacts%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_promoted_revision_id uuid;
  v_revision_number integer;
  v_title text;
begin
  if p_workspace_key is null or p_workspace_key !~ '^[a-f0-9]{64}$'
     or p_document_key is null or p_document_key !~ '^[a-f0-9]{64}$'
     or p_content_checksum is null or p_content_checksum !~ '^[a-f0-9]{64}$'
     or p_pipeline_hash is null or p_pipeline_hash !~ '^[a-f0-9]{64}$'
  then
    raise exception 'WEB_SCRAPE_INDEX_PAYLOAD_INVALID';
  end if;

  select revision.* into v_result
  from public.web_scrape_item_revisions revision
  where revision.id = result_id
    and revision.index_lease_owner = worker_id
    and revision.index_lease_expires_at > now()
  for update of revision;
  if v_result.id is null then raise exception 'WEB_SCRAPE_INDEX_LEASE_INVALID'; end if;
  if v_result.state <> 'indexing' then raise exception 'WEB_SCRAPE_INDEX_STATE_INVALID'; end if;
  if v_result.normalized_checksum <> p_content_checksum then
    raise exception 'WEB_SCRAPE_INDEX_CHECKSUM_INVALID';
  end if;

  select * into v_job
  from public.web_scrape_jobs
  where id = v_result.job_id
    and knowledge_space_id = v_result.knowledge_space_id
  for update;
  if v_job.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;

  select artifact.* into v_artifact
  from public.web_scrape_result_artifacts artifact
  where artifact.result_id = v_result.id
    and artifact.knowledge_space_id = v_result.knowledge_space_id
    and artifact.format = 'markdown'
  order by artifact.created_at, artifact.id
  limit 1;
  if v_artifact.id is null then raise exception 'WEB_SCRAPE_INDEX_ARTIFACT_MISSING'; end if;
  if v_artifact.checksum <> p_content_checksum then
    raise exception 'WEB_SCRAPE_INDEX_CHECKSUM_INVALID';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    v_result.knowledge_space_id::text || ':' || v_result.canonical_url, 0
  ));

  select source.* into v_source
  from public.knowledge_sources source
  where source.knowledge_space_id = v_result.knowledge_space_id
    and source.kind = 'web'
    and source.source_url = v_result.canonical_url
    and source.is_active
  order by source.updated_at desc, source.id
  limit 1
  for update;

  v_title := left(
    coalesce(nullif(btrim(v_result.title), ''), v_result.canonical_url),
    200
  );
  if char_length(btrim(v_title)) < 2 then
    v_title := left(format('Dokumen %s', v_title), 200);
  end if;

  if v_source.id is null then
    insert into public.knowledge_sources (
      knowledge_space_id, kind, title, source_url, status,
      mime_type, byte_size, created_by
    ) values (
      v_result.knowledge_space_id, 'web', v_title, v_result.canonical_url, 'ready',
      v_artifact.media_type, v_artifact.byte_size, v_job.created_by
    )
    returning * into v_source;
  else
    update public.knowledge_sources
    set title = v_title,
        status = 'ready',
        mime_type = v_artifact.media_type,
        byte_size = v_artifact.byte_size,
        last_error = null,
        edit_version = edit_version + 1,
        updated_at = now()
    where id = v_source.id and knowledge_space_id = v_result.knowledge_space_id
    returning * into v_source;
  end if;

  select coalesce(max(revision.revision_number), 0) + 1
  into v_revision_number
  from public.knowledge_source_revisions revision
  where revision.source_id = v_source.id
    and revision.knowledge_space_id = v_result.knowledge_space_id;

  insert into public.knowledge_source_revisions (
    source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum,
    created_by, knowledge_space_id
  ) values (
    v_source.id, v_revision_number, 'ready', v_title,
    'web-scrape-files', v_artifact.storage_key, p_content_checksum,
    v_job.created_by, v_result.knowledge_space_id
  )
  returning id into v_promoted_revision_id;

  insert into public.knowledge_indexed_documents (
    source_id, revision_id, workspace_key, document_key,
    content_checksum, pipeline_hash, artifact_bucket, artifact_storage_key,
    artifact_media_type, artifact_checksum, knowledge_space_id
  ) values (
    v_source.id, v_promoted_revision_id, p_workspace_key, p_document_key,
    p_content_checksum, p_pipeline_hash, 'web-scrape-files', v_artifact.storage_key,
    v_artifact.media_type, v_artifact.checksum, v_result.knowledge_space_id
  ) on conflict (workspace_key, document_key) do update
  set source_id = excluded.source_id,
      revision_id = excluded.revision_id,
      content_checksum = excluded.content_checksum,
      pipeline_hash = excluded.pipeline_hash,
      artifact_bucket = excluded.artifact_bucket,
      artifact_storage_key = excluded.artifact_storage_key,
      artifact_media_type = excluded.artifact_media_type,
      artifact_checksum = excluded.artifact_checksum,
      knowledge_space_id = excluded.knowledge_space_id;

  update public.knowledge_sources
  set indexed_revision_id = v_promoted_revision_id,
      latest_revision_id = v_promoted_revision_id,
      status = 'ready',
      updated_at = now()
  where id = v_source.id and knowledge_space_id = v_result.knowledge_space_id;

  update public.web_scrape_item_revisions
  set state = 'indexed',
      knowledge_source_id = v_source.id,
      promoted_revision_id = v_promoted_revision_id,
      pipeline_hash = p_pipeline_hash,
      index_lease_owner = null,
      index_lease_expires_at = null,
      updated_at = now()
  where id = v_result.id and knowledge_space_id = v_result.knowledge_space_id;

  perform private.recompute_web_scrape_job(v_job.id);
end;
$_$;


--
-- Name: consume_agent_rate_limit(text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.consume_agent_rate_limit(bucket_key text, maximum integer, window_seconds integer) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  current_count integer;
  v_window_start timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(bucket_key, 0));

  v_window_start := date_trunc('second', now()) -
    (extract(epoch from now())::bigint % window_seconds) * interval '1 second';

  insert into public.agent_rate_limits (bucket_key, window_started_at, request_count)
  values (bucket_key, v_window_start, 1)
  on conflict (bucket_key, window_started_at) do update set
    request_count = agent_rate_limits.request_count + 1;

  select request_count into current_count
  from public.agent_rate_limits
  where bucket_key = consume_agent_rate_limit.bucket_key
    and window_started_at = v_window_start;

  return current_count <= maximum;
end;
$$;


--
-- Name: create_knowledge_file_draft(uuid, text, uuid, text, uuid, uuid, text, text, bigint, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_knowledge_file_draft(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_batch_id uuid, p_created_by uuid, p_title text, p_mime text, p_size bigint, p_checksum text, p_path text, p_kind text DEFAULT 'file'::text) RETURNS TABLE(source_id uuid, revision_id uuid, draft_id uuid, job_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  batch_row public.knowledge_upload_batches%rowtype;
  space_row public.knowledge_spaces%rowtype;
  source_id uuid := split_part(p_path, '/', 2)::uuid;
  draft_id uuid := gen_random_uuid();
  job_id uuid;
begin
  if p_created_by is distinct from p_actor_id
     or p_checksum !~ '^[0-9a-f]{64}$'
     or p_size < 1 then
    raise exception 'KNOWLEDGE_FILE_DRAFT_PAYLOAD_INVALID';
  end if;
  if p_batch_id is null then
    space_row := private.resolve_management_owner(
      p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug
    );
  else
    select * into batch_row from public.knowledge_upload_batches
    where id = p_batch_id for update;
    if batch_row.id is null then raise exception 'KNOWLEDGE_BATCH_NOT_FOUND'; end if;
    space_row := private.assert_context_target(
      p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
      batch_row.knowledge_space_id
    );
  end if;
  perform private.assert_owner_storage_path(p_path, space_row.id, source_id);
  insert into public.knowledge_sources (
    id, kind, title, storage_path, mime_type, byte_size, status,
    created_by, knowledge_space_id
  ) values (
    source_id, p_kind::public.source_kind, p_title, p_path, p_mime, p_size,
    'uploaded', p_actor_id, space_row.id
  );
  insert into public.knowledge_parse_drafts (
    id, source_id, revision_id, batch_id, original_checksum, knowledge_space_id
  ) values (draft_id, source_id, null, p_batch_id, p_checksum, space_row.id);
  insert into public.knowledge_jobs (
    source_id, revision_id, draft_id, operation, status, max_attempts,
    idempotency_key, knowledge_space_id
  ) values (
    source_id, null, draft_id, 'parse_document', 'pending', 3,
    gen_random_uuid(), space_row.id
  ) returning id into job_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.created', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    draft_id::text, 'success', jsonb_build_object('source_id', source_id, 'job_id', job_id)
  );
  return query select source_id, null::uuid, draft_id, job_id;
end;
$_$;


--
-- Name: create_knowledge_text_source_with_snapshot(uuid, text, uuid, text, uuid, uuid, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_knowledge_text_source_with_snapshot(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_revision_id uuid, p_title text, p_original_text text, p_bucket text, p_path text, p_checksum text) RETURNS TABLE(source_id uuid, revision_id uuid, job_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
$_$;


--
-- Name: create_knowledge_upload_batch(uuid, text, uuid, text, integer, bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_knowledge_upload_batch(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_file_count integer, p_total_bytes bigint) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: create_knowledge_url_source_with_snapshot(uuid, text, uuid, text, uuid, uuid, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_knowledge_url_source_with_snapshot(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_revision_id uuid, p_title text, p_source_url text, p_bucket text, p_path text, p_checksum text) RETURNS TABLE(source_id uuid, revision_id uuid, job_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
$_$;


--
-- Name: create_mcp_connection(uuid, text, uuid, text, text, text, boolean, public.mcp_auth_type, bytea, bytea, bytea); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_mcp_connection(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_name text, p_endpoint text, p_reference_adapter boolean DEFAULT false, p_auth_type public.mcp_auth_type DEFAULT 'none'::public.mcp_auth_type, p_encrypted_credential bytea DEFAULT NULL::bytea, p_credential_iv bytea DEFAULT NULL::bytea, p_credential_tag bytea DEFAULT NULL::bytea) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
    (case when space_row.owner_scope = 'platform' then 'platform' else 'institution' end)::public.skill_owner_scope,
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
$$;


--
-- Name: create_pending_invitation(uuid, text, uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_pending_invitation(p_institution_id uuid, p_email text, p_invited_by uuid, p_expires_at timestamp with time zone) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
declare
  new_invitation_id uuid;
begin
  perform pg_advisory_xact_lock(
    hashtextextended(p_institution_id::text || ':' || lower(p_email), 0)
  );

  if exists (
    select 1
    from public.profiles profile
    join public.institution_members membership
      on membership.user_id = profile.id
     and membership.status = 'active'::public.membership_status
    where profile.email = p_email::extensions.citext
  ) then
    raise exception 'account already assigned to an active institution'
      using errcode = '23514';
  end if;

  update public.invitations
    set status = case
          when expires_at <= now() then 'expired'::public.invitation_status
          else 'revoked'::public.invitation_status
        end,
        updated_at = now()
    where institution_id = p_institution_id
      and email = p_email
      and status = 'pending'
      and (expires_at <= now() or delivery_status = 'sending');

  if exists (
    select 1
    from public.invitations
    where institution_id = p_institution_id
      and email = p_email
      and status = 'pending'
      and delivery_status = 'sent'
  ) then
    raise exception 'a delivered pending invitation already exists'
      using errcode = 'unique_violation';
  end if;

  insert into public.invitations (
    institution_id, email, invited_by, expires_at, delivery_status
  )
  values (p_institution_id, p_email, p_invited_by, p_expires_at, 'sending')
  returning id into new_invitation_id;

  return new_invitation_id;
end;
$$;


--
-- Name: create_web_scrape_job(uuid, text, uuid, text, jsonb, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_web_scrape_job(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_payload jsonb, p_key uuid, p_checksum text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
    job_id, p_actor_id, op, source_url, 'queued', p_payload -> 'options', space_row.id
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
$_$;


--
-- Name: create_web_scrape_jobs_from_map_selections(uuid, text, uuid, text, uuid, text[], uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_web_scrape_jobs_from_map_selections(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_parent_job_id uuid, p_targets text[], p_key uuid, p_checksum text) RETURNS TABLE(job_id uuid, source_url text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  space_row public.knowledge_spaces%rowtype;
  v_target text;
  v_existing_resource uuid;
  v_existing_checksum text;
  v_existing_purged_at timestamptz;
  v_parent_result_id uuid;
  v_existing_job_id uuid;
  v_job_id uuid;
  v_selected_job_id uuid;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    p_parent_job_id
  );
  if p_targets is null
     or cardinality(p_targets) = 0
     or cardinality(p_targets) > 100
  then raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID'; end if;

  select idk.resource_id, idk.request_checksum, idk.checksum_purged_at
  into v_existing_resource, v_existing_checksum, v_existing_purged_at
  from public.web_scrape_idempotency_keys idk
  where idk.knowledge_space_id = space_row.id
    and idk.actor_id = p_actor_id
    and idk.operation = 'map_selection'
    and idk.idempotency_key = p_key
  for update;

  if v_existing_resource is not null then
    if v_existing_purged_at is null and v_existing_checksum <> p_checksum then
      raise exception 'WEB_SCRAPE_IDEMPOTENCY_CONFLICT';
    end if;
    for v_target in select unnest(p_targets) loop
      select ms.created_job_id into v_existing_job_id
      from public.web_scrape_map_selections ms
      join public.web_scrape_item_revisions revision
        on revision.id = ms.parent_result_id
       and revision.knowledge_space_id = ms.knowledge_space_id
      where ms.knowledge_space_id = space_row.id
        and ms.target_canonical_url = v_target
        and revision.job_id = p_parent_job_id
        and revision.result_kind = 'discovery'
      order by ms.id
      limit 1;
      if found then
        return query select v_existing_job_id, v_target;
      end if;
    end loop;
    return;
  end if;

  for v_target in select unnest(p_targets) loop
    if char_length(v_target) not between 8 and 4096 then
      raise exception 'WEB_SCRAPE_URL_INVALID';
    end if;

    select revision.id into v_parent_result_id
    from public.web_scrape_item_revisions revision
    where revision.knowledge_space_id = space_row.id
      and revision.job_id = p_parent_job_id
      and revision.result_kind = 'discovery'
      and revision.canonical_url = v_target;
    if v_parent_result_id is null then
      raise exception 'WEB_SCRAPE_MAP_SELECTION_INVALID';
    end if;

    select ms.created_job_id into v_existing_job_id
    from public.web_scrape_map_selections ms
    where ms.knowledge_space_id = space_row.id
      and ms.parent_result_id = v_parent_result_id
      and ms.target_canonical_url = v_target;
    if found then
      return query select v_existing_job_id, v_target;
      continue;
    end if;

    insert into public.web_scrape_jobs (
      created_by, operation, source_url, state, request_options,
      attempt_count, knowledge_space_id
    ) values (
      p_actor_id, 'scrape', v_target, 'queued',
      '{"additionalFormats":[],"onlyMainContent":true,"includeSelectors":[],"excludeSelectors":[],"waitMs":0,"timeoutMs":30000,"mobile":false,"blockAds":true,"parsePdf":true,"attributes":[]}'::jsonb,
      1, space_row.id
    ) returning id into v_job_id;

    insert into public.web_scrape_runs (
      job_id, operation, trigger, trigger_actor_id, state, attempt,
      max_attempts, automatic_retry_count, max_automatic_retries, knowledge_space_id
    ) values (
      v_job_id, 'scrape', 'map_selection', p_actor_id, 'queued', 1, 5, 0, 5,
      space_row.id
    );

    insert into public.web_scrape_map_selections (
      parent_result_id, target_canonical_url, created_job_id, knowledge_space_id
    ) values (
      v_parent_result_id, v_target, v_job_id, space_row.id
    )
    on conflict (parent_result_id, target_canonical_url) do nothing
    returning created_job_id into v_selected_job_id;

    if v_selected_job_id is null then
      select ms.created_job_id into v_selected_job_id
      from public.web_scrape_map_selections ms
      where ms.knowledge_space_id = space_row.id
        and ms.parent_result_id = v_parent_result_id
        and ms.target_canonical_url = v_target;
      delete from public.web_scrape_jobs
      where id = v_job_id and knowledge_space_id = space_row.id;
      v_job_id := v_selected_job_id;
    end if;

    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
      'web_scrape.job_created', space_row.owner_scope, space_row.institution_id,
      p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
      v_job_id::text, 'success', jsonb_build_object('operation', 'scrape')
    );

    return query select v_job_id, v_target;
  end loop;

  insert into public.web_scrape_idempotency_keys (
    actor_id, operation, idempotency_key, request_checksum, resource_id, knowledge_space_id
  ) values (
    p_actor_id, 'map_selection', p_key, p_checksum, p_parent_job_id, space_row.id
  );
end;
$$;


--
-- Name: deactivate_knowledge_source(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.deactivate_knowledge_source(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: delete_agent_conversation(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_agent_conversation(target_conversation_id uuid, target_binding_hash text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  delete from public.agent_conversations
  where id = target_conversation_id and binding_hash = target_binding_hash;
  if not found then
    raise exception using errcode = '02000', message = 'CONVERSATION_NOT_FOUND_OR_OWNED';
  end if;
end;
$$;


--
-- Name: delete_mcp_connection(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_mcp_connection(p_actor_id uuid, p_connection_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: delete_web_scrape_job(uuid, text, uuid, text, uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_web_scrape_job(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: fail_attachment_job(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_attachment_job(job_id uuid, worker_id text, failure_code text) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  failed_attachment_id uuid;
begin
  if failure_code is null or char_length(failure_code) not between 1 and 100 then
    return false;
  end if;

  update public.agent_attachment_jobs as jobs
  set
    status = 'failed',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = failure_code
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
  returning jobs.attachment_id into failed_attachment_id;

  if failed_attachment_id is null then
    return false;
  end if;

  update public.agent_attachment_artifacts as artifacts
  set
    processing_state = 'failed',
    safe_failure_code = failure_code
  where artifacts.attachment_id = failed_attachment_id;

  return true;
end;
$$;


--
-- Name: fail_knowledge_job(uuid, text, jsonb, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_knowledge_job(job_id uuid, worker_id text, failure jsonb, retryable boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  job public.knowledge_jobs%rowtype;
begin
  select * into job
  from public.knowledge_jobs
  where id = job_id
  for update;
  if job.id is null then
    raise exception 'KNOWLEDGE_JOB_NOT_FOUND';
  end if;
  if job.status <> 'processing'
     or job.lease_owner <> worker_id
     or job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;

  if retryable and job.attempt < coalesce(job.max_attempts, 3) then
    update public.knowledge_jobs
    set status = 'pending',
        available_at = now() + interval '10 seconds',
        lease_owner = null,
        lease_expires_at = null,
        error = failure
    where id = job.id;
  else
    update public.knowledge_jobs
    set status = 'failed',
        completed_at = now(),
        lease_owner = null,
        lease_expires_at = null,
        error = failure
    where id = job.id;
    if job.revision_id is not null then
      update public.knowledge_source_revisions
      set status = 'failed', error = failure
      where id = job.revision_id
        and knowledge_space_id = job.knowledge_space_id;
    end if;
    update public.knowledge_sources
    set status = 'index_failed', last_error = failure, updated_at = now()
    where id = job.source_id
      and knowledge_space_id = job.knowledge_space_id;
  end if;
end;
$$;


--
-- Name: fail_knowledge_publication(uuid, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_knowledge_publication(job_id uuid, worker_id text, failure jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_job public.knowledge_publication_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
  v_code text;
begin
  select * into v_job
  from public.knowledge_publication_jobs
  where id = job_id
  for update;

  if v_job.id is null
     or v_job.status <> 'processing'
     or v_job.lease_owner <> worker_id
     or v_job.lease_expires_at <= now()
  then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;

  v_code := coalesce(failure ->> 'code', 'KNOWLEDGE_PUBLICATION_FAILED');

  if v_job.remote_mutation_started_at is not null then
    -- Remote state may be partially changed. Keep the action pending so a
    -- later worker can reconcile the serving side before changing the source.
    update public.knowledge_publication_jobs
    set status = 'pending'::public.knowledge_publication_job_state,
        failure_code = v_code,
        failure_summary = left(coalesce(failure ->> 'message', ''), 500),
        available_at = now(),
        lease_owner = null,
        lease_expires_at = null
    where id = v_job.id
      and knowledge_space_id = v_job.knowledge_space_id;
    return;
  end if;

  if v_job.attempt < v_job.max_attempts then
    update public.knowledge_publication_jobs
    set status = 'pending'::public.knowledge_publication_job_state,
        failure_code = null,
        failure_summary = null,
        completed_at = null,
        available_at = now(),
        lease_owner = null,
        lease_expires_at = null
    where id = v_job.id
      and knowledge_space_id = v_job.knowledge_space_id;
    return;
  end if;

  select * into v_source
  from public.knowledge_sources
  where id = v_job.source_id
    and knowledge_space_id = v_job.knowledge_space_id
  for update;

  if v_source.id is null then
    raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND';
  end if;

  update public.knowledge_sources
  set publication_action = null,
      publication_failure_code = v_code,
      updated_at = now()
  where id = v_source.id
    and knowledge_space_id = v_job.knowledge_space_id;

  update public.knowledge_publication_jobs
  set status = 'failed'::public.knowledge_publication_job_state,
      failure_code = v_code,
      failure_summary = left(coalesce(failure ->> 'message', ''), 500),
      completed_at = now(),
      lease_owner = null,
      lease_expires_at = null
  where id = v_job.id
    and knowledge_space_id = v_job.knowledge_space_id;
end;
$$;


--
-- Name: fail_lightrag_reindex_item(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_lightrag_reindex_item(campaign_id uuid, item_id uuid, failure_code text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not exists (
    select 1 from public.lightrag_reindex_campaigns
    where id = campaign_id and knowledge_space_id = private.platform_knowledge_space_id()
  ) then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_NOT_FOUND'; end if;
  update public.lightrag_reindex_campaign_items
  set status = 'failed', failure_code = left(failure_code, 100), updated_at = now()
  where id = item_id and campaign_id = fail_lightrag_reindex_item.campaign_id
    and knowledge_space_id = private.platform_knowledge_space_id();
end;
$$;


--
-- Name: fail_web_scrape_job(uuid, text, uuid, text, uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fail_web_scrape_job(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: finalize_superseded_knowledge_job(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finalize_superseded_knowledge_job(job_id uuid, expected_mapping_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.knowledge_jobs set status = 'superseded', superseded_at = coalesce(superseded_at, now()), completed_at = coalesce(completed_at, now()), lease_owner = null, lease_expires_at = null
  where id = job_id and knowledge_space_id = private.platform_knowledge_space_id();
end;
$$;


--
-- Name: find_or_create_web_scrape_source(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.find_or_create_web_scrape_source(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_candidate_revision_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  candidate_item public.web_scrape_items%rowtype;
  space_row public.knowledge_spaces%rowtype;
  target_source public.knowledge_sources%rowtype;
  source_id uuid;
begin
  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = p_candidate_revision_id
    and revision.state = 'needs_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select * into space_row
  from public.knowledge_spaces
  where id = candidate.knowledge_space_id;
  if space_row.id is null then raise exception 'KNOWLEDGE_SPACE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    candidate.knowledge_space_id
  );

  select item.* into candidate_item
  from public.web_scrape_items item
  where item.id = candidate.item_id
    and item.knowledge_space_id = candidate.knowledge_space_id
  for update;
  if candidate_item.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select source.* into target_source
  from public.knowledge_sources source
  where source.knowledge_space_id = space_row.id
    and source.kind = 'web'
    and source.source_url = candidate_item.canonical_url
    and source.is_active
  for update;
  if target_source.id is null then
    insert into public.knowledge_sources (
      knowledge_space_id, kind, title, source_url, status, created_by
    ) values (
      space_row.id, 'web',
      coalesce(nullif(btrim(candidate_item.canonical_url), ''), candidate_item.canonical_url),
      candidate_item.canonical_url, 'pending', p_actor_id
    )
    returning * into target_source;
  end if;

  update public.web_scrape_item_revisions
  set knowledge_source_id = target_source.id, updated_at = now()
  where id = p_candidate_revision_id;
  update public.web_scrape_items
  set knowledge_source_id = target_source.id, updated_at = now()
  where id = candidate_item.id;

  source_id := target_source.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.source_resolved', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_item_revision',
    p_candidate_revision_id::text, 'success',
    jsonb_build_object('source_id', source_id)
  );
  return source_id;
end;
$$;


--
-- Name: finish_agent_turn_v2(uuid, text, text, integer, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finish_agent_turn_v2(p_turn_id uuid, p_status text, p_final_state text, p_final_version integer, p_message_id uuid, p_safe_error_code text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_turn record;
begin
  if p_status not in ('completed', 'failed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_TURN_STATUS';
  end if;

  select t.status::text, t.final_state, t.final_version, t.message_id, t.safe_error_code
  into v_turn
  from public.agent_turns t
  where t.id = p_turn_id
  for update;

  if not found then
    raise exception using errcode = '02000', message = 'TURN_NOT_FOUND';
  end if;

  if v_turn.status <> 'running' then
    if v_turn.status = p_status
      and v_turn.final_state is not distinct from p_final_state
      and v_turn.final_version is not distinct from p_final_version
      and v_turn.message_id is not distinct from p_message_id
      and v_turn.safe_error_code is not distinct from p_safe_error_code then
      return true;
    end if;
    raise exception using errcode = '40001', message = 'TURN_ALREADY_FINALIZED';
  end if;

  update public.agent_turns
  set status = p_status::public.agent_turn_status,
      final_state = p_final_state,
      final_version = p_final_version,
      message_id = p_message_id,
      safe_error_code = p_safe_error_code,
      updated_at = now()
  where id = p_turn_id;

  return true;
end;
$$;


--
-- Name: hard_delete_skill(uuid, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.hard_delete_skill(p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: insert_skill_audit(uuid, text, uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.insert_skill_audit(p_institution_id uuid, p_action text, p_actor_id uuid, p_skill_id uuid, p_metadata jsonb DEFAULT '{}'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, p_action, 'skill', p_skill_id::text, 'success',
    p_metadata
  );
end;
$$;


--
-- Name: is_knowledge_job_latest(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_knowledge_job_latest(job_id uuid, worker_id text) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (
    select 1
    from public.knowledge_jobs job
    join public.knowledge_sources source
      on source.id = job.source_id
     and source.knowledge_space_id = job.knowledge_space_id
    join public.knowledge_source_revisions revision
      on revision.id = job.revision_id
     and revision.knowledge_space_id = job.knowledge_space_id
    where job.id = job_id
      and job.status = 'processing'
      and job.lease_owner = worker_id
      and job.lease_expires_at > now()
      and source.is_active
      and source.latest_revision_id = job.revision_id
      and revision.superseded_at is null
  );
$$;


--
-- Name: lock_attachment_review(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.lock_attachment_review(p_conversation_id uuid, p_operation text, p_review_version integer) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
declare
  locked_count integer;
begin
  perform pg_advisory_xact_lock(
    hashtextextended(p_conversation_id::text || ':' || p_operation, 0)
  );

  select count(*)
  into locked_count
  from public.agent_attachment_links as links
  join public.agent_attachments as attachments
    on attachments.id = links.attachment_id
  where links.conversation_id = p_conversation_id
    and links.operation = p_operation
    and links.review_version = p_review_version
    and links.invalidated_at is null
    and attachments.conversation_id = p_conversation_id;

  if locked_count = 0 then
    raise exception 'ATTACHMENT_REVIEW_NOT_FOUND';
  end if;

  if exists (
    select 1
    from public.agent_attachment_links as links
    join public.agent_attachments as attachments
      on attachments.id = links.attachment_id
    where links.conversation_id = p_conversation_id
      and links.operation = p_operation
      and links.review_version = p_review_version
      and links.invalidated_at is null
      and (
        attachments.state <> 'ready'
        or attachments.checksum !~ '^[a-f0-9]{64}$'
        or (
          links.locked_checksum is not null
          and links.locked_checksum is distinct from attachments.checksum
        )
      )
  ) then
    raise exception 'ATTACHMENT_REVIEW_CHANGED';
  end if;

  update public.agent_attachment_links as links
  set
    locked_at = coalesce(links.locked_at, statement_timestamp()),
    locked_checksum = attachments.checksum
  from public.agent_attachments as attachments
  where links.attachment_id = attachments.id
    and links.conversation_id = p_conversation_id
    and links.operation = p_operation
    and links.review_version = p_review_version
    and links.invalidated_at is null
    and attachments.conversation_id = p_conversation_id
    and attachments.state = 'ready'
    and attachments.checksum ~ '^[a-f0-9]{64}$';

  if exists (
    select 1
    from public.agent_attachment_links as links
    join public.agent_attachments as attachments
      on attachments.id = links.attachment_id
    where links.conversation_id = p_conversation_id
      and links.operation = p_operation
      and links.review_version = p_review_version
      and links.invalidated_at is null
      and (
        links.locked_at is null
        or links.locked_checksum is distinct from attachments.checksum
      )
  ) then
    raise exception 'ATTACHMENT_REVIEW_CHANGED';
  end if;

  return true;
end;
$_$;


--
-- Name: mark_invitation_email_sent(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_invitation_email_sent(p_invitation_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  update public.invitations
    set delivery_status = 'sent', updated_at = now()
    where id = p_invitation_id
      and status = 'pending'
      and delivery_status = 'sending';

  if not found then
    raise exception 'invitation is no longer awaiting email delivery';
  end if;
end;
$$;


--
-- Name: mark_knowledge_publication_remote_started(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_knowledge_publication_remote_started(job_id uuid, worker_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.knowledge_publication_jobs
  set remote_mutation_started_at = now()
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id;
  if not found then
    raise exception 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  end if;
end;
$$;


--
-- Name: match_knowledge_chunks_for_sources(uuid[], extensions.vector, double precision, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.match_knowledge_chunks_for_sources(p_source_ids uuid[], p_query_embedding extensions.vector, p_similarity_threshold double precision DEFAULT 0.55, p_result_limit integer DEFAULT 6) RETURNS TABLE(chunk_id uuid, source_id uuid, source_title text, content text, location jsonb, similarity double precision)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select c.id, c.source_id, s.title, c.content, c.location,
    (1 - (c.embedding operator(extensions.<=>) p_query_embedding))::double precision
  from public.knowledge_chunks c join public.knowledge_sources s on s.id = c.source_id and s.knowledge_space_id = private.platform_knowledge_space_id()
  where c.knowledge_space_id = private.platform_knowledge_space_id() and c.source_id = any(coalesce(p_source_ids, array[]::uuid[]))
    and s.is_active and s.indexed_revision_id = c.revision_id
    and 1 - (c.embedding operator(extensions.<=>) p_query_embedding) >= p_similarity_threshold
  order by c.embedding operator(extensions.<=>) p_query_embedding
  limit least(greatest(p_result_limit, 1), 6);
$$;


--
-- Name: prepare_web_scrape_promotion(uuid, text, uuid, text, uuid, text, uuid, text, text, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prepare_web_scrape_promotion(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_candidate_revision_id uuid, p_worker_id text, p_revision_id uuid, p_title_snapshot text, p_content_storage_bucket text, p_content_storage_path text, p_content_checksum text, p_lease_seconds integer DEFAULT 90) RETURNS TABLE(source_id uuid, revision_id uuid, job_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  candidate public.web_scrape_item_revisions%rowtype;
  space_row public.knowledge_spaces%rowtype;
  target_source public.knowledge_sources%rowtype;
  source_key uuid;
  next_revision_number integer;
  inserted_job_id uuid;
  promotion_key uuid := md5('web-promotion:v2:' || p_revision_id::text)::uuid;
begin
  if p_lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;

  select revision.* into candidate
  from public.web_scrape_item_revisions revision
  where revision.id = p_candidate_revision_id
    and revision.state = 'needs_review'
  for update;
  if candidate.id is null then raise exception 'web_scrape_candidate_not_ready'; end if;

  select * into space_row
  from public.knowledge_spaces
  where id = candidate.knowledge_space_id;
  if space_row.id is null then raise exception 'KNOWLEDGE_SPACE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    candidate.knowledge_space_id
  );

  if char_length(btrim(p_title_snapshot)) not between 2 and 200
     or p_content_storage_bucket <> 'knowledge-files'
     or p_content_checksum !~ '^[0-9a-f]{64}$'
  then raise exception using errcode = '22023', message = 'Invalid complete revision payload'; end if;

  source_key := public.find_or_create_web_scrape_source(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    p_candidate_revision_id
  );

  select * into target_source
  from public.knowledge_sources
  where id = source_key and knowledge_space_id = space_row.id;

  if p_content_storage_path <> concat(
       private.owner_storage_prefix(space_row.id), '/',
       source_key::text, '/revisions/',
       p_revision_id::text, '/', p_content_checksum, '.md'
     ) then
    raise exception using errcode = '22023', message = 'Invalid complete revision payload';
  end if;

  select coalesce(max(revision.revision_number), 0) + 1 into next_revision_number
  from public.knowledge_source_revisions revision
  where revision.source_id = source_key
    and revision.knowledge_space_id = space_row.id;

  update public.knowledge_source_revisions r
  set status = case
        when r.id = target_source.active_revision_id then r.status
        else 'superseded'
      end,
      superseded_at = coalesce(r.superseded_at, now())
  where r.id = target_source.latest_revision_id
    and r.knowledge_space_id = space_row.id
    and r.source_id = target_source.id;

  update public.knowledge_jobs j
  set status = 'superseded',
      superseded_at = coalesce(j.superseded_at, now()),
      lease_owner = null,
      lease_expires_at = null,
      completed_at = coalesce(j.completed_at, now())
  where j.knowledge_space_id = space_row.id
    and j.source_id = target_source.id
    and j.operation = 'index_revision'
    and j.status in ('pending', 'processing')
    and j.revision_id is distinct from p_revision_id;

  insert into public.knowledge_source_revisions (
    id, source_id, revision_number, status, title_snapshot,
    content_storage_bucket, content_storage_path, content_checksum,
    created_by, knowledge_space_id
  ) values (
    p_revision_id, source_key, next_revision_number, 'indexing',
    btrim(p_title_snapshot), p_content_storage_bucket, p_content_storage_path,
    p_content_checksum, p_actor_id, space_row.id
  );

  insert into public.knowledge_jobs (
    source_id, revision_id, status, operation, max_attempts,
    idempotency_key, lease_owner, lease_expires_at, started_at, knowledge_space_id
  ) values (
    source_key, p_revision_id, 'processing', 'index_revision', 1,
    promotion_key, p_worker_id,
    now() + make_interval(secs => p_lease_seconds), now(), space_row.id
  )
  on conflict (idempotency_key, knowledge_space_id) do nothing;

  select j.id into inserted_job_id
  from public.knowledge_jobs j
  where j.idempotency_key = promotion_key
    and j.knowledge_space_id = space_row.id
  order by j.created_at
  limit 1;

  update public.knowledge_sources s
  set title = btrim(p_title_snapshot),
      latest_revision_id = p_revision_id,
      edit_version = s.edit_version + 1,
      status = 'indexing',
      last_error = null,
      updated_at = now()
  where s.id = target_source.id
    and s.knowledge_space_id = space_row.id;

  update public.web_scrape_item_revisions
  set state = 'indexing', promoted_revision_id = p_revision_id, updated_at = now()
  where id = p_candidate_revision_id;

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.promotion_prepared', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_item_revision',
    p_candidate_revision_id::text, 'success',
    jsonb_build_object('source_id', source_key, 'revision_id', p_revision_id,
                       'job_id', inserted_job_id, 'content_checksum', p_content_checksum)
  );

  return query select source_key, p_revision_id, inserted_job_id;
end;
$_$;


--
-- Name: purge_expired_agent_data(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_expired_agent_data(now_at timestamp with time zone DEFAULT now()) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  delete from public.agent_conversations where expires_at < now_at;
  delete from public.agent_events where expires_at < now_at;
  delete from public.agent_rate_limits where window_started_at < now_at - interval '1 hour';
end;
$$;


--
-- Name: purge_owner_scoped_resource_audit_events(text[], text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_owner_scoped_resource_audit_events(p_object_types text[], p_object_ids text[] DEFAULT NULL::text[]) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  deleted_count bigint;
  allowed_types constant text[] := array[
    'knowledge_source',
    'knowledge_revision',
    'knowledge_job',
    'web_scrape_job',
    'web_scrape_result'
  ]::text[];
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'OWNER_SCOPED_AUDIT_PURGE_SERVICE_ROLE_REQUIRED';
  end if;

  if p_object_types is null
     or cardinality(p_object_types) = 0
     or not (p_object_types <@ allowed_types) then
    raise exception 'AUDIT_PURGE_OBJECT_TYPE_INVALID';
  end if;

  delete from public.audit_events
  where object_type = any (p_object_types)
    and (p_object_ids is null or object_id = any (p_object_ids));

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;


--
-- Name: purge_web_scrape_job_options(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_web_scrape_job_options(job_id uuid, worker_id text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.web_scrape_jobs
  set request_options = null, options_purged_at = now(), terminal_at = now(),
      state = 'completed', lease_owner = null, lease_expires_at = null, updated_at = now()
  where id = job_id and state = 'purging'
    and (lease_owner is null or lease_owner = worker_id);
  if not found then raise exception 'WEB_SCRAPE_PURGE_STATE_INVALID'; end if;
end;
$$;


--
-- Name: recompute_mcp_tool_qualified_names(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recompute_mcp_tool_qualified_names() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if old.slug::text is distinct from new.slug::text then
    update public.mcp_tools tool
    set qualified_name = new.slug::text || '/' || tool.name
    from public.mcp_connections connection
    where connection.id = tool.connection_id
      and connection.institution_id = new.id;
  end if;
  return new;
end;
$$;


--
-- Name: record_mcp_health(uuid, uuid, public.connection_status, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_mcp_health(p_actor_id uuid, p_connection_id uuid, p_status public.connection_status, p_health_metadata jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: refresh_knowledge_batch_status(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refresh_knowledge_batch_status(p_batch_id uuid) RETURNS public.knowledge_batch_status
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare result public.knowledge_batch_status;
begin
  select case when count(*) filter (where review_status in ('parsing','awaiting_review')) > 0 then 'processing'
    when count(*) filter (where review_status = 'parse_failed') > 0 then 'failed' else 'completed' end::public.knowledge_batch_status
  into result from public.knowledge_parse_drafts where batch_id = p_batch_id and knowledge_space_id = private.platform_knowledge_space_id();
  update public.knowledge_upload_batches set aggregate_status = result, updated_at = now() where id = p_batch_id;
  return result;
end;
$$;


--
-- Name: reject_knowledge_draft(uuid, text, uuid, text, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_knowledge_draft(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_draft_id uuid, p_error_code text, p_error_message text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  update public.knowledge_parse_drafts
  set review_status = 'rejected', error_code = p_error_code,
      error_message = p_error_message, updated_at = now()
  where id = p_draft_id and review_status = 'awaiting_review';
  if not found then raise exception 'DRAFT_NOT_REVIEWABLE'; end if;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.rejected', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success', '{}'::jsonb
  );
end;
$$;


--
-- Name: reject_mcp_tool_connection_move(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_mcp_tool_connection_move() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if old.connection_id is distinct from new.connection_id then
    raise exception using errcode = 'P0001', message = 'MCP_TOOL_CONNECTION_IMMUTABLE';
  end if;
  return new;
end;
$$;


--
-- Name: reject_skill_package_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_skill_package_update() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  raise exception 'skill package revisions and files are immutable';
end;
$$;


--
-- Name: renew_attachment_job_lease(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.renew_attachment_job_lease(job_id uuid, worker_id text, lease_seconds integer DEFAULT 90) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if worker_id is null or char_length(worker_id) not between 1 and 200 then
    return false;
  end if;
  if lease_seconds not between 30 and 300 then
    return false;
  end if;

  update public.agent_attachment_jobs as jobs
  set lease_expires_at =
    statement_timestamp() + make_interval(secs => lease_seconds)
  where jobs.id = job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = worker_id
    and jobs.lease_expires_at >= statement_timestamp();

  return found;
end;
$$;


--
-- Name: renew_knowledge_job_lease(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.renew_knowledge_job_lease(job_id uuid, worker_id text, lease_seconds integer) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update public.knowledge_jobs
  set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id
    and lease_expires_at > now()
  returning true;
$$;


--
-- Name: renew_knowledge_publication_lease(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.renew_knowledge_publication_lease(job_id uuid, worker_id text, lease_seconds integer) RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update public.knowledge_publication_jobs
  set lease_expires_at = now() + make_interval(secs => lease_seconds)
  where id = job_id
    and status = 'processing'
    and lease_owner = worker_id
    and lease_expires_at > now()
  returning true;
$$;


--
-- Name: renew_web_scrape_attempt_lease(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.renew_web_scrape_attempt_lease(attempt_id uuid, worker_id text, lease_seconds integer) RETURNS timestamp with time zone
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  cancel_at timestamptz;
begin
  if lease_seconds not between 30 and 300 then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  update public.web_scrape_runs
  set lease_expires_at = now() + make_interval(secs => lease_seconds),
      heartbeat_at = now(), updated_at = now()
  where id = attempt_id and lease_owner = worker_id and lease_expires_at > now();
  if not found then return null; end if;
  select j.cancel_requested_at into cancel_at
  from public.web_scrape_jobs j
  join public.web_scrape_runs r on r.job_id = j.id
  where r.id = attempt_id;
  return cancel_at;
end;
$$;


--
-- Name: reparse_knowledge_source(uuid, text, uuid, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reparse_knowledge_source(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_checksum text) RETURNS TABLE(draft_id uuid, job_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_draft uuid;
  new_job uuid;
begin
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if p_checksum is null or p_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'KNOWLEDGE_SOURCE_PAYLOAD_INVALID';
  end if;
  new_draft := gen_random_uuid();
  insert into public.knowledge_parse_drafts(
    id, source_id, revision_id, original_checksum, knowledge_space_id
  ) values (new_draft, p_source_id, null, p_checksum, space_row.id);
  insert into public.knowledge_jobs(
    source_id, revision_id, draft_id, operation, max_attempts, knowledge_space_id
  ) values (p_source_id, null, new_draft, 'parse_document', 3, space_row.id)
  returning id into new_job;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.reparse_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
    p_source_id::text, 'success', jsonb_build_object('job_id', new_job)
  );
  return query select new_draft, new_job;
end;
$_$;


--
-- Name: replace_attachment_review(uuid, text, integer, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_attachment_review(p_conversation_id uuid, p_operation text, p_expected_review_version integer, p_assignments jsonb) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  current_version integer;
  new_version integer;
  assignment_count integer;
  inserted_count integer;
begin
  if p_operation is null or char_length(p_operation) not between 1 and 200 then
    raise exception 'invalid attachment operation';
  end if;
  if p_expected_review_version < 0
     or jsonb_typeof(p_assignments) <> 'array'
     or jsonb_array_length(p_assignments) = 0
     or jsonb_array_length(p_assignments) > 10 then
    raise exception 'invalid attachment assignments';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_conversation_id::text || ':' || p_operation, 0)
  );

  select coalesce(max(links.review_version), 0)
  into current_version
  from public.agent_attachment_links as links
  where links.conversation_id = p_conversation_id
    and links.operation = p_operation;

  if current_version <> p_expected_review_version then
    raise exception 'VERSION_CONFLICT';
  end if;

  select count(*), count(distinct item->>'attachmentId')
  into assignment_count, inserted_count
  from jsonb_array_elements(p_assignments) as item;

  if assignment_count <> inserted_count then
    raise exception 'DUPLICATE_ATTACHMENT_ASSIGNMENT';
  end if;

  new_version := current_version + 1;

  insert into public.agent_attachment_links (
    conversation_id,
    attachment_id,
    operation,
    field_key,
    review_version
  )
  select
    p_conversation_id,
    attachments.id,
    p_operation,
    item->>'fieldKey',
    new_version
  from jsonb_array_elements(p_assignments) as item
  join public.agent_attachments as attachments
    on attachments.id = (item->>'attachmentId')::uuid
   and attachments.conversation_id = p_conversation_id
   and attachments.state = 'ready'
  where char_length(item->>'fieldKey') between 1 and 200;

  get diagnostics inserted_count = row_count;
  if inserted_count <> assignment_count then
    raise exception 'ATTACHMENT_SCOPE_OR_READINESS_VIOLATION';
  end if;

  return new_version;
end;
$$;


--
-- Name: replace_mcp_discovery(uuid, uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_mcp_discovery(p_actor_id uuid, p_connection_id uuid, p_tools jsonb, p_health jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
$_$;


--
-- Name: request_agent_conversation_cleanup(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_agent_conversation_cleanup(conversation_id uuid, binding_hash text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.agent_conversations conversation
  set session_status = 'cleanup_pending',
      updated_at = now()
  where conversation.id = request_agent_conversation_cleanup.conversation_id
    and conversation.binding_hash =
      request_agent_conversation_cleanup.binding_hash
    and conversation.session_status = 'active';

  if not found then
    raise exception using errcode = '02000',
      message = 'CONVERSATION_NOT_FOUND_OR_ALREADY_CLEANING';
  end if;
end;
$$;


--
-- Name: request_knowledge_publication(uuid, text, uuid, text, uuid, integer, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_knowledge_publication(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_expected_version integer, p_idempotency_key uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  existing_job public.knowledge_publication_jobs%rowtype;
  active_job public.knowledge_publication_jobs%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  if p_idempotency_key is null then
    raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_KEY_INVALID';
  end if;

  select * into source_row
  from public.knowledge_sources
  where id = p_source_id;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );

  -- Idempotent replays must be resolved before checking whether the source is
  -- currently publishable. This also makes a completed request replayable
  -- after a later edit changed the source state.
  select * into existing_job
  from public.knowledge_publication_jobs job
  where job.idempotency_key = p_idempotency_key
    and job.knowledge_space_id = space_row.id
  for update;
  if existing_job.id is not null then
    if existing_job.source_id <> source_row.id
       or existing_job.action <> 'publish'
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.indexed_revision_id is not null
       and existing_job.revision_id is distinct from source_row.indexed_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.indexed_revision_id is not null then
      request_checksum := encode(sha256(convert_to(
        source_row.id::text || ':publish:' || source_row.indexed_revision_id::text,
        'UTF8'
      )), 'hex');
      if existing_job.request_checksum <> request_checksum then
        raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
      end if;
    end if;
    return existing_job.id;
  end if;

  -- Lock an active job before the source. The completion RPCs use this same
  -- job-before-source order.
  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1
  for update;
  if active_job.id is not null then
    if active_job.action <> 'publish'
       or (source_row.indexed_revision_id is not null
           and active_job.revision_id is distinct from source_row.indexed_revision_id)
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  -- Re-read under the source lock before inserting a new job. No second job
  -- lock is taken after this point, avoiding a source-before-job inversion.
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id
  for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  if source_row.indexed_revision_id is null or not exists (
    select 1 from public.knowledge_indexed_documents document
    where document.source_id = source_row.id
      and document.revision_id = source_row.indexed_revision_id
      and document.knowledge_space_id = space_row.id
  ) then
    raise exception 'KNOWLEDGE_PUBLICATION_INDEX_MISSING';
  end if;

  -- A request could have been waiting on the source while another request
  -- inserted its job. Read the committed active row without taking a second
  -- job lock; all request writers serialize on the source lock above.
  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1;
  if active_job.id is not null then
    if active_job.action <> 'publish'
       or active_job.revision_id is distinct from source_row.indexed_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  if source_row.active_revision_id is not null
     and source_row.active_revision_id = source_row.indexed_revision_id
     and source_row.publication_action is null
  then
    select job.id into publication_id
    from public.knowledge_publication_jobs job
    where job.source_id = source_row.id
      and job.knowledge_space_id = space_row.id
      and job.revision_id = source_row.indexed_revision_id
      and job.action = 'publish'
      and job.status = 'completed'
    order by job.completed_at desc nulls last, job.created_at desc
    limit 1;
    if publication_id is not null then return publication_id; end if;
    raise exception 'KNOWLEDGE_PUBLICATION_ALREADY_SERVING';
  end if;

  request_checksum := encode(sha256(convert_to(
    source_row.id::text || ':publish:' || source_row.indexed_revision_id::text,
    'UTF8'
  )), 'hex');
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.indexed_revision_id, 'publish',
    p_idempotency_key, request_checksum, space_row.id
  ) returning id into publication_id;

  update public.knowledge_sources
  set publication_action = 'publish', publication_failure_code = null, updated_at = now()
  where id = source_row.id and knowledge_space_id = space_row.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.publication_requested', space_row.owner_scope,
    space_row.institution_id, p_portal, space_row.owner_scope = 'institution',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object('job_id', publication_id, 'revision_id', source_row.indexed_revision_id)
  );
  return publication_id;
end;
$$;


--
-- Name: request_knowledge_unpublication(uuid, text, uuid, text, uuid, integer, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_knowledge_unpublication(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_expected_version integer, p_idempotency_key uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  existing_job public.knowledge_publication_jobs%rowtype;
  active_job public.knowledge_publication_jobs%rowtype;
  publication_id uuid;
  request_checksum text;
begin
  if p_idempotency_key is null then
    raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_KEY_INVALID';
  end if;

  select * into source_row
  from public.knowledge_sources
  where id = p_source_id;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );

  -- Check the key before the active-state guard so a completed unpublish can
  -- be replayed after active_revision_id has been cleared.
  select * into existing_job
  from public.knowledge_publication_jobs job
  where job.idempotency_key = p_idempotency_key
    and job.knowledge_space_id = space_row.id
  for update;
  if existing_job.id is not null then
    if existing_job.source_id <> source_row.id
       or existing_job.action <> 'unpublish'
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.active_revision_id is not null
       and existing_job.revision_id is distinct from source_row.active_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
    end if;
    if source_row.active_revision_id is not null then
      request_checksum := encode(sha256(convert_to(
        source_row.id::text || ':unpublish:' || source_row.active_revision_id::text,
        'UTF8'
      )), 'hex');
      if existing_job.request_checksum <> request_checksum then
        raise exception 'KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT';
      end if;
    end if;
    return existing_job.id;
  end if;

  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1
  for update;
  if active_job.id is not null then
    if active_job.action <> 'unpublish'
       or (source_row.active_revision_id is not null
           and active_job.revision_id is distinct from source_row.active_revision_id)
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  select * into source_row
  from public.knowledge_sources
  where id = p_source_id
  for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_version then
    raise exception using errcode = '40001', message = 'KNOWLEDGE_EDIT_CONFLICT';
  end if;
  if source_row.active_revision_id is null then
    raise exception 'KNOWLEDGE_PUBLICATION_NOT_SERVING';
  end if;

  select * into active_job
  from public.knowledge_publication_jobs job
  where job.source_id = source_row.id
    and job.knowledge_space_id = space_row.id
    and job.status in ('pending', 'processing')
  order by job.created_at desc
  limit 1;
  if active_job.id is not null then
    if active_job.action <> 'unpublish'
       or active_job.revision_id is distinct from source_row.active_revision_id
    then
      raise exception 'KNOWLEDGE_PUBLICATION_IN_PROGRESS';
    end if;
    return active_job.id;
  end if;

  request_checksum := encode(sha256(convert_to(
    source_row.id::text || ':unpublish:' || source_row.active_revision_id::text,
    'UTF8'
  )), 'hex');
  insert into public.knowledge_publication_jobs (
    source_id, revision_id, action, idempotency_key, request_checksum,
    knowledge_space_id
  ) values (
    source_row.id, source_row.active_revision_id, 'unpublish',
    p_idempotency_key, request_checksum, space_row.id
  ) returning id into publication_id;

  update public.knowledge_sources
  set publication_action = 'unpublish', publication_failure_code = null, updated_at = now()
  where id = source_row.id and knowledge_space_id = space_row.id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.source.unpublication_requested', space_row.owner_scope,
    space_row.institution_id, p_portal, space_row.owner_scope = 'institution',
    'knowledge_source', p_source_id::text, 'success',
    jsonb_build_object('job_id', publication_id, 'revision_id', source_row.active_revision_id)
  );
  return publication_id;
end;
$$;


--
-- Name: request_lightrag_source_deactivation(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_lightrag_source_deactivation(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform public.deactivate_knowledge_source(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_source_id
  );
end;
$$;


--
-- Name: request_web_scrape_cancel(uuid, text, uuid, text, uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_web_scrape_cancel(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: request_web_scrape_retry(uuid, text, uuid, text, uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_web_scrape_retry(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_job_id uuid, p_key uuid, p_checksum text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  space_row public.knowledge_spaces%rowtype;
  job_row public.web_scrape_jobs%rowtype;
  next_attempt integer;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );
  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'retry', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;

  select * into job_row
  from public.web_scrape_jobs
  where id = p_job_id and knowledge_space_id = space_row.id
  for update;
  if job_row.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if job_row.state not in ('failed', 'cancelled')
     or job_row.deleted_at is not null
     or job_row.request_options is null
  then
    raise exception 'WEB_SCRAPE_RETRY_STATE_INVALID';
  end if;

  update public.web_scrape_runs
  set state = 'cancelled', lease_owner = null, lease_expires_at = null, updated_at = now()
  where job_id = p_job_id
    and knowledge_space_id = space_row.id
    and state in ('queued', 'claiming', 'submitted', 'acquiring', 'processing', 'cancelling');

  -- Keep only the newest retryable failure per URL before reopening it. This
  -- preserves the worker repository's single-row lookup invariant.
  with ranked as (
    select revision.id,
           row_number() over (
             partition by revision.canonical_url
             order by run.attempt desc, revision.created_at desc, revision.id desc
           ) as row_number
    from public.web_scrape_item_revisions revision
    join public.web_scrape_runs run
      on run.id = revision.attempt_id
     and run.knowledge_space_id = revision.knowledge_space_id
    where revision.job_id = p_job_id
      and revision.knowledge_space_id = space_row.id
      and revision.result_kind = 'content'
      and revision.state = 'failed'
      and revision.retryable
  )
  delete from public.web_scrape_result_artifacts artifact
  using ranked
  where artifact.result_id = ranked.id
    and artifact.knowledge_space_id = space_row.id
    and ranked.row_number > 1;

  with ranked as (
    select revision.id,
           row_number() over (
             partition by revision.canonical_url
             order by run.attempt desc, revision.created_at desc, revision.id desc
           ) as row_number
    from public.web_scrape_item_revisions revision
    join public.web_scrape_runs run
      on run.id = revision.attempt_id
     and run.knowledge_space_id = revision.knowledge_space_id
    where revision.job_id = p_job_id
      and revision.knowledge_space_id = space_row.id
      and revision.result_kind = 'content'
      and revision.state = 'failed'
      and revision.retryable
  )
  delete from public.web_scrape_item_revisions revision
  using ranked
  where revision.id = ranked.id and ranked.row_number > 1;

  update public.web_scrape_item_revisions
  set state = 'retrying', updated_at = now()
  where job_id = p_job_id
    and knowledge_space_id = space_row.id
    and result_kind = 'content'
    and state = 'failed'
    and retryable;

  select coalesce(max(run.attempt), 0) + 1
  into next_attempt
  from public.web_scrape_runs run
  where run.job_id = p_job_id and run.knowledge_space_id = space_row.id;

  insert into public.web_scrape_runs (
    job_id, operation, trigger, trigger_actor_id, state, attempt,
    max_attempts, automatic_retry_count, max_automatic_retries, knowledge_space_id
  ) values (
    p_job_id, job_row.operation, 'manual', p_actor_id, 'queued', next_attempt,
    5, 0, 5, space_row.id
  );

  update public.web_scrape_jobs
  set state = 'retrying', attempt_count = next_attempt, terminal_at = null,
      state_changed_at = now(), updated_at = now()
  where id = p_job_id and knowledge_space_id = space_row.id;

  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_retry_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success', jsonb_build_object('attempt', next_attempt)
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'retry', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$$;


--
-- Name: request_web_scrape_review(uuid, text, uuid, text, uuid, jsonb, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_web_scrape_review(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_job_id uuid, p_decisions jsonb, p_key uuid, p_checksum text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  space_row public.knowledge_spaces%rowtype;
  job_row public.web_scrape_jobs%rowtype;
  result_row public.web_scrape_item_revisions%rowtype;
  decision record;
begin
  space_row := private.authorize_web_scrape_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug, p_job_id
  );

  if p_decisions is null
     or jsonb_typeof(p_decisions) <> 'array'
     or jsonb_array_length(p_decisions) < 1
     or jsonb_array_length(p_decisions) > 100
  then
    raise exception 'WEB_SCRAPE_REVIEW_BATCH_INVALID';
  end if;

  if not private.claim_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  ) then
    return p_job_id;
  end if;

  select * into job_row
  from public.web_scrape_jobs
  where id = p_job_id and knowledge_space_id = space_row.id
  for update;
  if job_row.id is null then raise exception 'WEB_SCRAPE_JOB_NOT_FOUND'; end if;
  if job_row.state <> 'needs_review' then raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID'; end if;

  for decision in
    select value ->> 'result_id' as result_id,
           value ->> 'next_state' as next_state
    from jsonb_array_elements(p_decisions)
  loop
    if decision.next_state is null
       or decision.next_state not in ('indexing', 'rejected')
    then
      raise exception 'WEB_SCRAPE_REVIEW_DECISION_INVALID';
    end if;

    result_row := null;
    select revision.* into result_row
    from public.web_scrape_item_revisions revision
    where revision.id = (decision.result_id)::uuid
      and revision.knowledge_space_id = space_row.id
      and revision.job_id = p_job_id
    for update;
    if result_row.id is null then raise exception 'WEB_SCRAPE_REVIEW_SELECTION_INVALID'; end if;
    if result_row.state <> 'needs_review' then
      raise exception 'WEB_SCRAPE_REVIEW_STATE_INVALID';
    end if;

    update public.web_scrape_item_revisions
    set state = decision.next_state::public.web_scrape_result_state,
        reviewed_by = p_actor_id,
        reviewed_at = now(),
        updated_at = now()
    where id = result_row.id and knowledge_space_id = space_row.id;
  end loop;

  update public.web_scrape_jobs
  set reviewed_by = p_actor_id, reviewed_at = now(), updated_at = now()
  where id = job_row.id and knowledge_space_id = space_row.id;

  perform private.recompute_web_scrape_job(job_row.id);
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'web_scrape.job_review_requested', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'web_scrape_job',
    p_job_id::text, 'success',
    jsonb_build_object('decision_count', jsonb_array_length(p_decisions))
  );
  perform private.record_web_scrape_mutation_request(
    p_actor_id, space_row.id, 'review', p_job_id, p_key, p_checksum
  );
  return p_job_id;
end;
$$;


--
-- Name: reset_knowledge_draft(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reset_knowledge_draft(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_draft_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  space_row public.knowledge_spaces%rowtype;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  update public.knowledge_parse_drafts
  set edited_markdown_path = null, version = version + 1, updated_at = now()
  where id = p_draft_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.reset', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success', '{}'::jsonb
  );
end;
$$;


--
-- Name: restore_skill(uuid, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.restore_skill(p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: resume_or_create_agent_conversation(text, uuid, uuid, uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.resume_or_create_agent_conversation(binding_hash text, institution_id uuid, agent_id uuid, agent_version_id uuid, expires_at timestamp with time zone) RETURNS TABLE(id uuid, version integer, session_status text, created_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_id uuid;
  v_version integer;
  v_session_status text;
  v_created_at timestamptz;
  v_lock_key bigint;
begin
  v_lock_key := hashtextextended(
    resume_or_create_agent_conversation.binding_hash,
    0
  );
  perform pg_advisory_xact_lock(v_lock_key);

  select
    conversation.id,
    conversation.version,
    conversation.session_status,
    conversation.created_at
  into v_id, v_version, v_session_status, v_created_at
  from public.agent_conversations conversation
  where conversation.binding_hash =
      resume_or_create_agent_conversation.binding_hash
    and conversation.session_status = 'active'
    and conversation.expires_at > now();

  if v_id is not null then
    return query select v_id, v_version, v_session_status, v_created_at;
    return;
  end if;

  update public.agent_conversations conversation
  set session_status = 'cleanup_pending',
      updated_at = now()
  where conversation.binding_hash =
      resume_or_create_agent_conversation.binding_hash
    and conversation.session_status = 'active'
    and conversation.expires_at <= now();

  insert into public.agent_conversations (
    binding_hash,
    institution_id,
    agent_id,
    agent_version_id,
    public_state,
    expires_at,
    session_status
  ) values (
    resume_or_create_agent_conversation.binding_hash,
    resume_or_create_agent_conversation.institution_id,
    resume_or_create_agent_conversation.agent_id,
    resume_or_create_agent_conversation.agent_version_id,
    'active',
    resume_or_create_agent_conversation.expires_at,
    'active'
  )
  returning
    agent_conversations.id,
    agent_conversations.version,
    agent_conversations.session_status,
    agent_conversations.created_at
  into v_id, v_version, v_session_status, v_created_at;

  return query select v_id, v_version, v_session_status, v_created_at;
end;
$$;


--
-- Name: retry_attachment_job(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.retry_attachment_job(job_id uuid, worker_id text, failure_code text) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if failure_code is null or char_length(failure_code) not between 1 and 100 then
    return false;
  end if;

  update public.agent_attachment_jobs as jobs
  set
    status = 'pending',
    lease_owner = null,
    lease_expires_at = null,
    safe_failure_code = null
  where jobs.id = retry_attachment_job.job_id
    and jobs.status = 'processing'
    and jobs.lease_owner = retry_attachment_job.worker_id
    and jobs.attempt < 5;

  return found;
end;
$$;


--
-- Name: retry_knowledge_parse(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.retry_knowledge_parse(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  job_id uuid;
begin
  select * into source_row
  from public.knowledge_sources
  where id = p_source_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  select id into job_id
  from public.knowledge_jobs
  where source_id = p_source_id and operation = 'parse_document' and status = 'failed'
    and knowledge_space_id = space_row.id
  order by created_at desc limit 1;
  if job_id is null then raise exception 'KNOWLEDGE_PARSE_JOB_NOT_FOUND'; end if;
  update public.knowledge_jobs
  set status = 'pending', error = null, available_at = now(),
      lease_owner = null, lease_expires_at = null
  where id = job_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.parse.retried', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_job',
    job_id::text, 'success', '{}'::jsonb
  );
  return job_id;
end;
$$;


--
-- Name: revoke_undelivered_invitation(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.revoke_undelivered_invitation(p_invitation_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
begin
  update public.invitations
    set status = 'revoked', updated_at = now()
    where id = p_invitation_id
      and status = 'pending'
      and delivery_status = 'sending';

  if not found then
    raise exception 'invitation is no longer awaiting email delivery';
  end if;
end;
$$;


--
-- Name: rollback_lightrag_reindex_campaign(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rollback_lightrag_reindex_campaign(campaign_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.lightrag_reindex_campaigns
  set status = 'rolled_back', updated_at = now()
  where id = campaign_id and knowledge_space_id = private.platform_knowledge_space_id() and status in ('running', 'ready');
  if not found then raise exception 'LIGHTRAG_REINDEX_CAMPAIGN_INVALID_STATE'; end if;
end;
$$;


--
-- Name: save_agent_draft(uuid, uuid, integer, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_agent_draft(actor_id uuid, target_institution_id uuid, expected_lock_version integer, draft jsonb) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  target_agent_id uuid := (draft ->> 'id')::uuid;
  updated_lock_version integer;
  skill_draft jsonb;
  field_draft jsonb;
  scope_draft jsonb;
  inserted_skill_id uuid;
  draft_skill_ids uuid[];
begin
  if not exists (
    select 1
    from public.institution_members membership
    join public.institutions institution on institution.id = membership.institution_id
    join public.profiles actor on actor.id = membership.user_id
    where membership.institution_id = target_institution_id
      and membership.user_id = actor_id
      and membership.role = 'institution_admin'
      and membership.status = 'active'
      and institution.status = 'active'
      and actor.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'INSTITUTION_ADMIN_REQUIRED';
  end if;

  update public.agents agent
  set name = draft ->> 'name',
      description = draft ->> 'description',
      instructions = draft ->> 'instructions',
      fallback_message = draft ->> 'fallbackMessage',
      status = 'draft'::public.agent_status,
      updated_by = actor_id,
      updated_at = now(),
      lock_version = agent.lock_version + 1
  where agent.id = target_agent_id
    and agent.institution_id = target_institution_id
    and agent.lock_version = expected_lock_version
  returning agent.lock_version into updated_lock_version;

  if updated_lock_version is null then
    raise exception using errcode = '40001', message = 'EDIT_CONFLICT';
  end if;

  select array_agg((value ->> 'id')::uuid)
  into draft_skill_ids
  from jsonb_array_elements(draft -> 'skills');

  insert into public.skill_package_cleanup_jobs (institution_id, actor_id, reason, object_keys)
  select target_institution_id, actor_id, 'skill_removed_from_draft',
    jsonb_build_array(coalesce(s.package_root_checksum, s.id::text))
  from public.skills s
  where s.agent_id = target_agent_id
    and s.institution_id = target_institution_id
    and s.id not in (select unnest(draft_skill_ids))
    and s.package_id is not null;

  delete from public.agent_knowledge_scopes
  where agent_id = target_agent_id and institution_id = target_institution_id;

  for skill_draft in select value from jsonb_array_elements(draft -> 'skills') loop
    inserted_skill_id := (skill_draft ->> 'id')::uuid;

    insert into public.skills (
      id, institution_id, agent_id, name, description, instructions, is_active, sort_order,
      package_id, package_revision_id, package_root_checksum
    ) values (
      inserted_skill_id,
      target_institution_id,
      target_agent_id,
      skill_draft ->> 'name',
      skill_draft ->> 'description',
      skill_draft ->> 'instructions',
      coalesce((skill_draft ->> 'active')::boolean, true),
      coalesce((skill_draft ->> 'sortOrder')::integer, 0),
      (skill_draft ->> 'packageId')::uuid,
      (skill_draft ->> 'packageRevisionId')::uuid,
      skill_draft ->> 'packageRootChecksum'
    )
    on conflict (id) do update set
      name = excluded.name,
      description = excluded.description,
      instructions = excluded.instructions,
      is_active = excluded.is_active,
      sort_order = excluded.sort_order,
      updated_at = now(),
      package_id = coalesce(excluded.package_id, skills.package_id),
      package_revision_id = coalesce(excluded.package_revision_id, skills.package_revision_id),
      package_root_checksum = coalesce(excluded.package_root_checksum, skills.package_root_checksum);

    delete from public.skill_fields
    where skill_id = inserted_skill_id and institution_id = target_institution_id;

    for field_draft in select value from jsonb_array_elements(skill_draft -> 'fields') loop
      insert into public.skill_fields (
        id, institution_id, skill_id, field_key, label, field_type, is_required, sort_order, validation
      ) values (
        (field_draft ->> 'id')::uuid,
        target_institution_id,
        inserted_skill_id,
        field_draft ->> 'fieldKey',
        field_draft ->> 'label',
        field_draft ->> 'fieldType',
        (field_draft ->> 'required')::boolean,
        (field_draft ->> 'sortOrder')::integer,
        coalesce(field_draft -> 'validation', '{}'::jsonb)
      );
    end loop;

    for scope_draft in select value from jsonb_array_elements(skill_draft -> 'knowledge') loop
      insert into public.agent_knowledge_scopes (
        institution_id, agent_id, skill_id, source_id, is_required
      ) values (
        target_institution_id,
        target_agent_id,
        inserted_skill_id,
        (scope_draft ->> 'sourceId')::uuid,
        (scope_draft ->> 'required')::boolean
      );
    end loop;

  end loop;

  delete from public.skills
  where agent_id = target_agent_id and institution_id = target_institution_id
    and id not in (select unnest(draft_skill_ids));

  for scope_draft in select value from jsonb_array_elements(draft -> 'agentKnowledge') loop
    insert into public.agent_knowledge_scopes (
      institution_id, agent_id, skill_id, source_id, is_required
    ) values (
      target_institution_id,
      target_agent_id,
      null,
      (scope_draft ->> 'sourceId')::uuid,
      (scope_draft ->> 'required')::boolean
    );
  end loop;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    target_institution_id,
    actor_id,
    'agent.draft_saved',
    'agent',
    target_agent_id::text,
    'success',
    jsonb_build_object('lockVersion', updated_lock_version)
  );

  return updated_lock_version;
end;
$$;


--
-- Name: save_knowledge_draft(uuid, text, uuid, text, uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_knowledge_draft(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_draft_id uuid, p_edited_markdown_path text, p_expected_version integer) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  draft_row public.knowledge_parse_drafts%rowtype;
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  new_version integer;
begin
  select * into draft_row
  from public.knowledge_parse_drafts
  where id = p_draft_id for update;
  if draft_row.id is null then raise exception 'DRAFT_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    draft_row.knowledge_space_id
  );
  select * into source_row
  from public.knowledge_sources
  where id = draft_row.source_id and knowledge_space_id = draft_row.knowledge_space_id for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  perform private.assert_owner_storage_path(p_edited_markdown_path, space_row.id, source_row.id);
  if draft_row.version <> p_expected_version then raise exception 'DRAFT_VERSION_CONFLICT'; end if;
  new_version := draft_row.version + 1;
  update public.knowledge_parse_drafts
  set edited_markdown_path = p_edited_markdown_path, version = new_version,
      review_status = case when review_status = 'rejected' then 'awaiting_review' else review_status end,
      error_code = null, error_message = null, updated_at = now()
  where id = p_draft_id;
  perform private.append_resource_audit(
    p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
    'knowledge.draft.edited', space_row.owner_scope, space_row.institution_id,
    p_portal, space_row.owner_scope = 'institution', 'knowledge_parse_draft',
    p_draft_id::text, 'success', jsonb_build_object('revision_number', new_version)
  );
  return new_version;
end;
$$;


--
-- Name: save_knowledge_source_revision(uuid, text, uuid, text, uuid, uuid, integer, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_knowledge_source_revision(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_source_id uuid, p_revision_id uuid, p_expected_edit_version integer, p_title_snapshot text, p_content_storage_bucket text, p_content_storage_path text, p_content_checksum text) RETURNS TABLE(revision_id uuid, revision_number integer, edit_version integer, job_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  source_row public.knowledge_sources%rowtype;
  space_row public.knowledge_spaces%rowtype;
  next_revision integer;
  new_job uuid;
  superseded_job record;
begin
  select * into source_row
  from public.knowledge_sources s
  where s.id = p_source_id
  for update;
  if source_row.id is null then raise exception 'KNOWLEDGE_SOURCE_NOT_FOUND'; end if;
  space_row := private.assert_context_target(
    p_actor_id, p_portal, p_context_institution_id, p_context_institution_slug,
    source_row.knowledge_space_id
  );
  if source_row.edit_version <> p_expected_edit_version then
    raise exception using errcode = '40001', message = 'VERSION_CONFLICT:' || source_row.edit_version::text;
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

  -- latest-wins: supersede the old latest-ready revision unless it is the
  -- active serving revision, and supersede pending/processing index jobs.
  if source_row.latest_revision_id is not null then
    update public.knowledge_source_revisions r
    set status = case when r.id = source_row.active_revision_id then r.status else 'superseded' end,
        superseded_at = coalesce(r.superseded_at, now())
    where r.id = source_row.latest_revision_id
      and r.source_id = source_row.id
      and r.knowledge_space_id = space_row.id;
  end if;
  for superseded_job in
    update public.knowledge_jobs j
    set status = 'superseded',
        superseded_at = coalesce(j.superseded_at, now()),
        lease_owner = null,
        lease_expires_at = null,
        completed_at = coalesce(j.completed_at, now())
    where j.knowledge_space_id = space_row.id
      and j.source_id = source_row.id
      and j.operation = 'index_revision'
      and j.status in ('pending', 'processing')
      and j.id <> new_job
    returning j.id, j.revision_id
  loop
    perform private.append_resource_audit(
      p_actor_id, private.owner_actor_kind(p_actor_id, space_row.owner_scope),
      'knowledge.source.edit_superseded', space_row.owner_scope, space_row.institution_id,
      p_portal, space_row.owner_scope = 'institution', 'knowledge_source',
      source_row.id::text, 'success',
      jsonb_build_object('revision_id', superseded_job.revision_id, 'job_id', superseded_job.id)
    );
  end loop;

  update public.knowledge_sources
  set title = coalesce(p_title_snapshot, title),
      latest_revision_id = p_revision_id,
      status = 'indexing',
      edit_version = public.knowledge_sources.edit_version + 1,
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
$_$;


--
-- Name: save_live_agent_config(uuid, uuid, integer, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_live_agent_config(p_actor_id uuid, p_agent_id uuid, p_expected_lock_version integer, p_name text, p_description text, p_instructions text, p_fallback_message text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  agent_row public.agents%rowtype;
  v_new_lock integer;
  v_owner_scope public.skill_owner_scope;
begin
  select * into agent_row
  from public.agents
  where id = p_agent_id
  for update;

  if agent_row.id is null then
    raise exception 'AGENT_NOT_FOUND';
  end if;

  v_owner_scope := case
    when agent_row.institution_id is null then 'platform'
    else 'institution'
  end;
  perform private.assert_management_target(
    p_actor_id, v_owner_scope, agent_row.institution_id
  );

  update public.agents
  set name = p_name,
      description = p_description,
      instructions = p_instructions,
      fallback_message = p_fallback_message,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'EDIT_CONFLICT';
  end if;

  perform private.append_resource_audit(
    p_actor_id,
    private.owner_actor_kind(p_actor_id, v_owner_scope),
    'agent.saved',
    v_owner_scope,
    agent_row.institution_id,
    null,
    v_owner_scope = 'institution',
    'agent',
    p_agent_id::text,
    'success',
    jsonb_build_object('lock_version', v_new_lock)
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$$;


--
-- Name: save_live_agent_config(uuid, uuid, uuid, integer, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_live_agent_config(p_actor_id uuid, p_institution_id uuid, p_agent_id uuid, p_expected_lock_version integer, p_name text, p_description text, p_instructions text, p_fallback_message text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_new_lock integer;
begin
  perform private.assert_management_target(
    p_actor_id,
    'institution'::public.skill_owner_scope,
    p_institution_id
  );

  perform id from public.agents
  where id = p_agent_id and institution_id = p_institution_id
  for update;

  if not found then
    raise exception 'agent not found in this institution';
  end if;

  update public.agents
  set name = p_name,
      description = p_description,
      instructions = p_instructions,
      fallback_message = p_fallback_message,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id
    and institution_id = p_institution_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale agent lock version or agent not found';
  end if;

  insert into public.audit_events (
    institution_id, action, actor_id, metadata, result, object_type, object_id
  ) values (
    p_institution_id, 'agent.saved', p_actor_id,
    jsonb_build_object('agent_id', p_agent_id, 'lock_version', v_new_lock),
    'success', 'agent', p_agent_id::text
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$$;


--
-- Name: save_live_agent_config(uuid, public.skill_owner_scope, uuid, uuid, integer, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_live_agent_config(p_actor_id uuid, p_owner_scope public.skill_owner_scope, p_institution_id uuid, p_agent_id uuid, p_expected_lock_version integer, p_name text, p_description text, p_instructions text, p_fallback_message text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_new_lock integer;
begin
  perform private.assert_resource_admin(p_actor_id, p_owner_scope, p_institution_id);

  perform id from public.agents
  where id = p_agent_id
    and id = '00000000-0000-4000-8000-000000000001'::uuid
  for update;

  if not found then
    raise exception 'agent not found';
  end if;

  update public.agents
  set name = p_name,
      description = p_description,
      instructions = p_instructions,
      fallback_message = p_fallback_message,
      lock_version = lock_version + 1,
      updated_by = p_actor_id
  where id = p_agent_id
    and lock_version = p_expected_lock_version
  returning lock_version into v_new_lock;

  if not found then
    raise exception 'stale agent lock version or agent not found';
  end if;

  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    p_institution_id, p_actor_id, 'agent.saved', 'agent', p_agent_id::text,
    'success', jsonb_build_object(
      'owner_scope', p_owner_scope::text,
      'lock_version', v_new_lock
    )
  );

  return jsonb_build_object('lock_version', v_new_lock);
end;
$$;


--
-- Name: set_knowledge_cutover_state(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_knowledge_cutover_state(p_mode text, p_checkpoint text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.set_knowledge_cutover_state(p_mode, p_checkpoint);
end;
$$;


--
-- Name: set_mcp_tool_active(uuid, uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_mcp_tool_active(p_actor_id uuid, p_connection_id uuid, p_tool_id uuid, p_is_active boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: set_skill_publication(uuid, uuid, integer, public.skill_publication_status); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_skill_publication(p_actor_id uuid, p_skill_id uuid, p_expected_lock_version integer, p_target_status public.skill_publication_status) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: touch_agent_session(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.touch_agent_session(conversation_id uuid, binding_hash text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.agent_conversations conversation
  set updated_at = now(),
      expires_at = now() + interval '24 hours'
  where conversation.id = touch_agent_session.conversation_id
    and conversation.binding_hash = touch_agent_session.binding_hash
    and conversation.session_status = 'active';

  if not found then
    raise exception using errcode = '02000', message = 'SESSION_NOT_FOUND_OR_EXPIRED';
  end if;
end;
$$;


--
-- Name: web_scrape_item_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_item_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    item_id uuid NOT NULL,
    run_id uuid NOT NULL,
    canonical_url text NOT NULL,
    final_url text,
    media_type text,
    byte_size bigint,
    raw_checksum text,
    normalized_checksum text,
    original_storage_key text,
    normalized_storage_key text,
    derivative_storage_key text,
    candidate_workspace_key text,
    candidate_document_key text,
    pipeline_hash text,
    firecrawl_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    failed_phase text,
    failure_code text,
    retryable boolean DEFAULT false NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    promoted_revision_id uuid,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    job_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    result_kind public.web_scrape_result_kind NOT NULL,
    state public.web_scrape_result_state NOT NULL,
    knowledge_source_id uuid,
    title text,
    description text,
    links text[] DEFAULT '{}'::text[] NOT NULL,
    images text[] DEFAULT '{}'::text[] NOT NULL,
    attributes jsonb DEFAULT '[]'::jsonb NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    markdown_excerpt text,
    available_artifacts text[] DEFAULT '{}'::text[] NOT NULL,
    index_lease_owner text,
    index_lease_expires_at timestamp with time zone,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT web_scrape_item_revisions_attempt_check CHECK ((attempt >= 0)),
    CONSTRAINT web_scrape_item_revisions_attributes_check CHECK ((jsonb_typeof(attributes) = 'array'::text)),
    CONSTRAINT web_scrape_item_revisions_byte_size_check CHECK ((byte_size >= 0)),
    CONSTRAINT web_scrape_item_revisions_candidate_document_key_check CHECK ((candidate_document_key ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT web_scrape_item_revisions_candidate_workspace_key_check CHECK ((candidate_workspace_key ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT web_scrape_item_revisions_firecrawl_metadata_check CHECK ((jsonb_typeof(firecrawl_metadata) = 'object'::text)),
    CONSTRAINT web_scrape_item_revisions_metadata_check CHECK ((jsonb_typeof(metadata) = 'object'::text)),
    CONSTRAINT web_scrape_item_revisions_normalized_checksum_check CHECK ((normalized_checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT web_scrape_item_revisions_pipeline_hash_check CHECK (((pipeline_hash IS NULL) OR (pipeline_hash ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT web_scrape_item_revisions_raw_checksum_check CHECK ((raw_checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT web_scrape_item_revisions_result_shape_check CHECK (((result_kind IS NULL) OR (result_kind <> 'content'::public.web_scrape_result_kind) OR (state <> ALL (ARRAY['needs_review'::public.web_scrape_result_state, 'indexing'::public.web_scrape_result_state, 'indexed'::public.web_scrape_result_state, 'rejected'::public.web_scrape_result_state])) OR ((final_url IS NOT NULL) AND (media_type IS NOT NULL) AND (byte_size IS NOT NULL) AND (raw_checksum IS NOT NULL) AND (normalized_checksum IS NOT NULL) AND (original_storage_key IS NOT NULL) AND (candidate_workspace_key IS NOT NULL) AND (candidate_document_key IS NOT NULL))))
);


--
-- Name: transition_web_scrape_result(uuid, public.web_scrape_result_state, public.web_scrape_result_state, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.transition_web_scrape_result(result_id uuid, expected_state public.web_scrape_result_state, next_state public.web_scrape_result_state, worker_id text) RETURNS public.web_scrape_item_revisions
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  target public.web_scrape_item_revisions%rowtype;
begin
  select revision.* into target
  from public.web_scrape_item_revisions revision
  join public.web_scrape_runs run
    on run.id = revision.attempt_id and run.knowledge_space_id = revision.knowledge_space_id
  where revision.id = result_id
    and run.lease_owner = worker_id
    and run.lease_expires_at > now()
    and run.state in ('claiming', 'submitted', 'acquiring', 'processing', 'cancelling')
  for update of revision;
  if target.id is null then raise exception 'WEB_SCRAPE_LEASE_INVALID'; end if;
  if target.state <> expected_state then
    raise exception 'WEB_SCRAPE_TRANSITION_INVALID';
  end if;

  update public.web_scrape_item_revisions
  set state = next_state, updated_at = now()
  where id = target.id and knowledge_space_id = target.knowledge_space_id;

  perform private.recompute_web_scrape_job(target.job_id);

  select * into target
  from public.web_scrape_item_revisions
  where id = result_id;
  return target;
end;
$$;


--
-- Name: update_knowledge_job_progress(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_knowledge_job_progress(p_job_id uuid, p_worker_id text, p_progress integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_progress not between 0 and 100 then
    raise exception 'KNOWLEDGE_PROGRESS_INVALID';
  end if;
  update public.knowledge_jobs
  set progress = p_progress
  where id = p_job_id
    and lease_owner = p_worker_id
    and lease_expires_at > now()
    and status = 'processing'
    and progress < p_progress;
  if not found then
    raise exception 'KNOWLEDGE_JOB_LEASE_INVALID';
  end if;
end;
$$;


--
-- Name: update_mcp_connection(uuid, uuid, text, text, boolean, public.mcp_auth_type, boolean, bytea, bytea, bytea); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_mcp_connection(p_actor_id uuid, p_connection_id uuid, p_new_name text, p_new_endpoint text, p_new_reference_adapter boolean, p_new_auth_type public.mcp_auth_type, p_replace_credential boolean, p_new_encrypted_credential bytea, p_new_credential_iv bytea, p_new_credential_tag bytea) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: web_scrape_cutover_try_lock(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.web_scrape_cutover_try_lock() RETURNS boolean
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select pg_try_advisory_lock(hashtext('web_scrape_jobs_cutover_global'));
$$;


--
-- Name: web_scrape_cutover_unlock(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.web_scrape_cutover_unlock() RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select pg_advisory_unlock(hashtext('web_scrape_jobs_cutover_global'));
$$;


--
-- Name: agent_attachment_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_attachment_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    attachment_id uuid NOT NULL,
    action text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    result_state text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: agent_attachment_artifacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_attachment_artifacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    attachment_id uuid NOT NULL,
    parser_version text,
    encrypted_artifact_ref text,
    artifact_iv text,
    artifact_authentication_tag text,
    retrieval_namespace text,
    processing_state text DEFAULT 'pending'::text NOT NULL,
    location_summary text DEFAULT ''::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    parse_job_key text,
    safe_failure_code text,
    CONSTRAINT agent_attachment_artifacts_artifact_authentication_tag_check CHECK ((char_length(artifact_authentication_tag) = 32)),
    CONSTRAINT agent_attachment_artifacts_artifact_iv_check CHECK ((char_length(artifact_iv) = 24)),
    CONSTRAINT agent_attachment_artifacts_encrypted_artifact_ref_check CHECK (((char_length(encrypted_artifact_ref) >= 1) AND (char_length(encrypted_artifact_ref) <= 512))),
    CONSTRAINT agent_attachment_artifacts_parser_version_check CHECK (((char_length(parser_version) >= 1) AND (char_length(parser_version) <= 100))),
    CONSTRAINT agent_attachment_artifacts_processing_state_check CHECK ((processing_state = ANY (ARRAY['pending'::text, 'processing'::text, 'ready'::text, 'failed'::text]))),
    CONSTRAINT agent_attachment_artifacts_ready_payload_check CHECK (((processing_state <> 'ready'::text) OR ((parser_version IS NOT NULL) AND (encrypted_artifact_ref IS NOT NULL) AND (artifact_iv IS NOT NULL) AND (artifact_authentication_tag IS NOT NULL)))),
    CONSTRAINT agent_attachment_artifacts_retrieval_namespace_check CHECK (((char_length(retrieval_namespace) >= 1) AND (char_length(retrieval_namespace) <= 200))),
    CONSTRAINT agent_attachment_artifacts_safe_failure_code_check CHECK (((safe_failure_code IS NULL) OR ((char_length(safe_failure_code) >= 1) AND (char_length(safe_failure_code) <= 100))))
);


--
-- Name: agent_attachment_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_attachment_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    attachment_id uuid NOT NULL,
    operation text NOT NULL,
    published_version_id text NOT NULL,
    idempotency_key text NOT NULL,
    transfer_mode text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    opaque_external_reference text,
    safe_failure_code text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_attachment_deliveries_safe_failure_code_check CHECK (((safe_failure_code IS NULL) OR (char_length(safe_failure_code) <= 100)))
);


--
-- Name: agent_attachment_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_attachment_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    attachment_id uuid NOT NULL,
    message_id uuid,
    operation text NOT NULL,
    field_key text NOT NULL,
    review_version integer DEFAULT 0 NOT NULL,
    delivery_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    conversation_id uuid NOT NULL,
    locked_at timestamp with time zone,
    locked_checksum text,
    invalidated_at timestamp with time zone,
    CONSTRAINT agent_attachment_links_locked_checksum_check CHECK (((locked_checksum IS NULL) OR (locked_checksum ~ '^[a-f0-9]{64}$'::text)))
);


--
-- Name: agent_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    display_name text NOT NULL,
    declared_mime text NOT NULL,
    detected_mime text,
    byte_size bigint NOT NULL,
    checksum text NOT NULL,
    state public.agent_attachment_state DEFAULT 'uploading'::public.agent_attachment_state NOT NULL,
    object_ref text NOT NULL,
    object_iv text NOT NULL,
    object_authentication_tag text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    safe_failure_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    upload_intent_key text,
    upload_intent_request_hash text,
    CONSTRAINT agent_attachments_byte_size_check CHECK ((byte_size >= 0)),
    CONSTRAINT agent_attachments_checksum_check CHECK ((char_length(checksum) = 64)),
    CONSTRAINT agent_attachments_declared_mime_check CHECK (((char_length(declared_mime) >= 1) AND (char_length(declared_mime) <= 127))),
    CONSTRAINT agent_attachments_detected_mime_check CHECK (((char_length(detected_mime) >= 1) AND (char_length(detected_mime) <= 127))),
    CONSTRAINT agent_attachments_display_name_check CHECK (((char_length(display_name) >= 1) AND (char_length(display_name) <= 260))),
    CONSTRAINT agent_attachments_object_authentication_tag_check CHECK ((char_length(object_authentication_tag) = 32)),
    CONSTRAINT agent_attachments_object_iv_check CHECK ((char_length(object_iv) = 24)),
    CONSTRAINT agent_attachments_object_ref_check CHECK (((char_length(object_ref) >= 1) AND (char_length(object_ref) <= 512))),
    CONSTRAINT agent_attachments_safe_failure_code_check CHECK (((safe_failure_code IS NULL) OR (char_length(safe_failure_code) <= 100)))
);


--
-- Name: agent_conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    binding_hash text NOT NULL,
    institution_id uuid,
    agent_id uuid NOT NULL,
    agent_version_id uuid,
    public_state text NOT NULL,
    version integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    session_status text DEFAULT 'active'::text NOT NULL,
    CONSTRAINT agent_conversations_binding_hash_check CHECK ((binding_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT agent_conversations_public_state_check CHECK ((public_state = ANY (ARRAY['active'::text, 'awaiting_consent'::text, 'awaiting_review'::text, 'awaiting_confirmation'::text, 'executing_tool'::text, 'completed'::text, 'handoff'::text, 'failed'::text]))),
    CONSTRAINT agent_conversations_session_status_check CHECK ((session_status = ANY (ARRAY['active'::text, 'cleanup_pending'::text, 'cleanup_failed'::text]))),
    CONSTRAINT agent_conversations_version_check CHECK ((version >= 0))
);


--
-- Name: agent_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_events (
    id bigint NOT NULL,
    conversation_id uuid NOT NULL,
    correlation_id uuid NOT NULL,
    event_type text NOT NULL,
    public_state text NOT NULL,
    outcome text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_events_event_type_check CHECK ((event_type = ANY (ARRAY['routing'::text, 'retrieval'::text, 'consent'::text, 'confirmation'::text, 'tool_execution'::text, 'fallback'::text, 'error'::text, 'unknown'::text, 'handoff'::text]))),
    CONSTRAINT agent_events_metadata_check CHECK ((jsonb_typeof(metadata) = 'object'::text)),
    CONSTRAINT agent_events_outcome_check CHECK ((outcome = ANY (ARRAY['success'::text, 'failure'::text, 'retryable'::text, 'unknown'::text, 'handoff'::text])))
);


--
-- Name: agent_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.agent_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.agent_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: agent_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    ordinal integer NOT NULL,
    role public.agent_message_role NOT NULL,
    content text NOT NULL,
    status public.agent_message_status NOT NULL,
    citations jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    attachment_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    CONSTRAINT agent_messages_attachment_ids_array_check CHECK ((attachment_ids IS NOT NULL)),
    CONSTRAINT agent_messages_citations_check CHECK ((jsonb_typeof(citations) = 'array'::text)),
    CONSTRAINT agent_messages_ordinal_check CHECK ((ordinal >= 0))
);


--
-- Name: agent_rate_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_rate_limits (
    bucket_key text NOT NULL,
    window_started_at timestamp with time zone NOT NULL,
    request_count integer NOT NULL,
    CONSTRAINT agent_rate_limits_request_count_check CHECK ((request_count > 0))
);


--
-- Name: agent_turns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_turns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    expected_version integer NOT NULL,
    status public.agent_turn_status NOT NULL,
    final_state text,
    final_version integer,
    message_id uuid,
    safe_error_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_turns_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: agent_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    version_number integer NOT NULL,
    snapshot jsonb NOT NULL,
    published_by uuid NOT NULL,
    published_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_versions_snapshot_check CHECK ((jsonb_typeof(snapshot) = 'object'::text)),
    CONSTRAINT agent_versions_version_number_check CHECK ((version_number > 0))
);


--
-- Name: agent_workflow_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agent_workflow_snapshots (
    conversation_id uuid NOT NULL,
    schema_version integer NOT NULL,
    conversation_version integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    gate_state jsonb NOT NULL,
    run_state text,
    skill_state jsonb DEFAULT '{"activations": [], "schemaVersion": 1}'::jsonb NOT NULL,
    CONSTRAINT agent_workflow_snapshots_conversation_version_check CHECK ((conversation_version >= 0)),
    CONSTRAINT agent_workflow_snapshots_gate_state_check CHECK ((jsonb_typeof(gate_state) = 'object'::text)),
    CONSTRAINT agent_workflow_snapshots_schema_version_check CHECK ((schema_version = 1)),
    CONSTRAINT agent_workflow_snapshots_skill_state_object CHECK (((jsonb_typeof(skill_state) = 'object'::text) AND ((skill_state ->> 'schemaVersion'::text) = '1'::text) AND (jsonb_typeof((skill_state -> 'activations'::text)) = 'array'::text) AND (jsonb_array_length((skill_state -> 'activations'::text)) <= 32)))
);


--
-- Name: agents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.agents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    fallback_message text DEFAULT 'Informasi ini belum dapat diverifikasi dari sumber resmi yang tersedia.'::text NOT NULL,
    lock_version integer DEFAULT 1 NOT NULL,
    created_by uuid,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agents_description_check CHECK ((char_length(description) <= 1000)),
    CONSTRAINT agents_global_id_check CHECK ((id = '00000000-0000-4000-8000-000000000001'::uuid)),
    CONSTRAINT agents_global_scope_check CHECK ((institution_id IS NULL)),
    CONSTRAINT agents_instructions_check CHECK ((char_length(instructions) <= 8000)),
    CONSTRAINT agents_lock_version_check CHECK ((lock_version > 0)),
    CONSTRAINT agents_name_check CHECK (((char_length(TRIM(BOTH FROM name)) >= 2) AND (char_length(TRIM(BOTH FROM name)) <= 160)))
);


--
-- Name: audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_events (
    id bigint NOT NULL,
    institution_id uuid,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    object_type text NOT NULL,
    object_id text NOT NULL,
    result text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT audit_events_metadata_check CHECK ((jsonb_typeof(metadata) = 'object'::text)),
    CONSTRAINT audit_events_owner_metadata_safe_check CHECK ((NOT (metadata ?| ARRAY['password'::text, 'secret'::text, 'access_token'::text, 'authorization'::text, 'signed_url'::text, 'raw_content'::text, 'document_content'::text, 'external_error'::text, 'tool_payload'::text, 'credential'::text, 'file_payload'::text, 'prompt'::text, 'transcript'::text]))),
    CONSTRAINT audit_events_owner_scope_check CHECK (((institution_id IS NOT NULL) OR ((metadata ->> 'owner_scope'::text) = 'platform'::text) OR ((action = 'institution.created'::text) AND (object_type = 'institution'::text) AND (result = 'failure'::text)))),
    CONSTRAINT audit_events_result_check CHECK ((result = ANY (ARRAY['success'::text, 'failure'::text, 'unknown'::text])))
);


--
-- Name: audit_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.audit_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.audit_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: institution_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institution_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text DEFAULT 'institution_admin'::text NOT NULL,
    status public.membership_status DEFAULT 'active'::public.membership_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT institution_members_role_check CHECK ((role = 'institution_admin'::text))
);


--
-- Name: institutions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    slug extensions.citext NOT NULL,
    status public.institution_status DEFAULT 'active'::public.institution_status NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deactivated_at timestamp with time zone,
    logo_path text,
    CONSTRAINT institutions_name_check CHECK (((char_length(TRIM(BOTH FROM name)) >= 2) AND (char_length(TRIM(BOTH FROM name)) <= 160))),
    CONSTRAINT institutions_slug_check CHECK (((slug)::text ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'::text)),
    CONSTRAINT institutions_slug_platform_reserved CHECK (((slug)::text <> 'platform'::text))
);


--
-- Name: invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid NOT NULL,
    email extensions.citext NOT NULL,
    invited_by uuid NOT NULL,
    status public.invitation_status DEFAULT 'pending'::public.invitation_status NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    delivery_status public.invitation_delivery_status DEFAULT 'sent'::public.invitation_delivery_status NOT NULL
);


--
-- Name: knowledge_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_chunks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    chunk_index integer NOT NULL,
    content text NOT NULL,
    location jsonb DEFAULT '{}'::jsonb NOT NULL,
    checksum text NOT NULL,
    embedding extensions.vector(1024) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_chunks_chunk_index_check CHECK ((chunk_index >= 0)),
    CONSTRAINT knowledge_chunks_location_check CHECK ((jsonb_typeof(location) = 'object'::text))
);


--
-- Name: knowledge_cutover_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_cutover_state (
    id text NOT NULL,
    mode text NOT NULL,
    checkpoint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT knowledge_cutover_state_checkpoint_check CHECK (((char_length(TRIM(BOTH FROM checkpoint)) >= 1) AND (char_length(TRIM(BOTH FROM checkpoint)) <= 120))),
    CONSTRAINT knowledge_cutover_state_id_check CHECK ((id = 'global'::text)),
    CONSTRAINT knowledge_cutover_state_mode_check CHECK ((mode = ANY (ARRAY['active'::text, 'maintenance'::text])))
);


--
-- Name: knowledge_indexed_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_indexed_documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    workspace_key text NOT NULL,
    document_key text NOT NULL,
    content_checksum text NOT NULL,
    pipeline_hash text NOT NULL,
    artifact_bucket text NOT NULL,
    artifact_storage_key text NOT NULL,
    artifact_media_type text NOT NULL,
    artifact_checksum text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_indexed_documents_artifact_bucket_check CHECK (((artifact_bucket IS NULL) OR (artifact_bucket = ANY (ARRAY['knowledge-files'::text, 'web-scrape-files'::text])))),
    CONSTRAINT knowledge_indexed_documents_artifact_checksum_check CHECK (((artifact_checksum IS NULL) OR (artifact_checksum ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT knowledge_indexed_documents_artifact_mandatory_check CHECK (((artifact_bucket = ANY (ARRAY['knowledge-files'::text, 'web-scrape-files'::text])) AND (artifact_storage_key IS NOT NULL) AND (artifact_media_type IS NOT NULL) AND (artifact_checksum ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT knowledge_indexed_documents_content_checksum_check CHECK ((content_checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT knowledge_indexed_documents_document_key_check CHECK ((document_key ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT knowledge_indexed_documents_pipeline_hash_check CHECK ((pipeline_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT knowledge_indexed_documents_workspace_key_check CHECK ((workspace_key ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: knowledge_parse_drafts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_parse_drafts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid,
    batch_id uuid,
    review_status public.knowledge_review_status DEFAULT 'parsing'::public.knowledge_review_status NOT NULL,
    parser_version text,
    pipeline_version text,
    original_checksum text NOT NULL,
    parser_markdown_path text,
    edited_markdown_path text,
    derivative_path text,
    parse_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    parse_statistics jsonb DEFAULT '{}'::jsonb NOT NULL,
    warnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    error_code text,
    error_message text,
    approved_by uuid,
    approved_at timestamp with time zone,
    final_markdown_path text,
    final_markdown_checksum text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_parse_drafts_final_markdown_checksum_check CHECK (((final_markdown_checksum IS NULL) OR (final_markdown_checksum ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT knowledge_parse_drafts_original_checksum_check CHECK ((original_checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT knowledge_parse_drafts_parse_metadata_check CHECK ((jsonb_typeof(parse_metadata) = 'object'::text)),
    CONSTRAINT knowledge_parse_drafts_parse_statistics_check CHECK ((jsonb_typeof(parse_statistics) = 'object'::text)),
    CONSTRAINT knowledge_parse_drafts_version_check CHECK ((version > 0)),
    CONSTRAINT knowledge_parse_drafts_warnings_check CHECK ((jsonb_typeof(warnings) = 'array'::text))
);


--
-- Name: knowledge_publication_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_publication_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    action public.knowledge_publication_action NOT NULL,
    status public.knowledge_publication_job_state DEFAULT 'pending'::public.knowledge_publication_job_state NOT NULL,
    idempotency_key uuid NOT NULL,
    request_checksum text NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    remote_mutation_started_at timestamp with time zone,
    failure_code text,
    failure_summary text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_publication_jobs_attempt_check CHECK ((attempt >= 0)),
    CONSTRAINT knowledge_publication_jobs_failure_summary_check CHECK (((failure_summary IS NULL) OR (char_length(failure_summary) <= 500))),
    CONSTRAINT knowledge_publication_jobs_max_attempts_check CHECK (((max_attempts >= 1) AND (max_attempts <= 20))),
    CONSTRAINT knowledge_publication_jobs_request_checksum_check CHECK ((request_checksum ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: knowledge_source_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_source_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source_id uuid NOT NULL,
    revision_number integer NOT NULL,
    status public.processing_status DEFAULT 'pending'::public.processing_status NOT NULL,
    content_checksum text,
    chunk_count integer DEFAULT 0 NOT NULL,
    error jsonb,
    activated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    serving_state public.knowledge_serving_state DEFAULT 'not_serving'::public.knowledge_serving_state NOT NULL,
    title_snapshot text,
    content_storage_bucket text DEFAULT 'knowledge-files'::text,
    content_storage_path text,
    superseded_at timestamp with time zone,
    created_by uuid,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_revisions_complete_payload_check CHECK ((((title_snapshot IS NULL) AND (content_storage_path IS NULL)) OR ((title_snapshot IS NOT NULL) AND (content_storage_bucket IS NOT NULL) AND (content_storage_path IS NOT NULL) AND (content_checksum ~ '^[0-9a-f]{64}$'::text)))),
    CONSTRAINT knowledge_revisions_title_snapshot_check CHECK (((title_snapshot IS NULL) OR ((char_length(btrim(title_snapshot)) >= 2) AND (char_length(btrim(title_snapshot)) <= 200)))),
    CONSTRAINT knowledge_source_revisions_chunk_count_check CHECK ((chunk_count >= 0)),
    CONSTRAINT knowledge_source_revisions_revision_number_check CHECK ((revision_number > 0))
);


--
-- Name: knowledge_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind public.source_kind NOT NULL,
    title text NOT NULL,
    storage_path text,
    content_text text,
    source_url text,
    mime_type text,
    byte_size bigint,
    status public.processing_status DEFAULT 'pending'::public.processing_status NOT NULL,
    active_revision_id uuid,
    is_active boolean DEFAULT true NOT NULL,
    last_error jsonb,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    serving_state public.knowledge_serving_state DEFAULT 'not_serving'::public.knowledge_serving_state NOT NULL,
    indexed_revision_id uuid,
    publication_action public.knowledge_publication_action,
    publication_failure_code text,
    latest_revision_id uuid,
    edit_version integer DEFAULT 0 NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_sources_byte_size_check CHECK (((byte_size IS NULL) OR ((byte_size >= 0) AND (byte_size <= 104857600)))),
    CONSTRAINT knowledge_sources_edit_version_check CHECK ((edit_version >= 0)),
    CONSTRAINT knowledge_sources_kind_check CHECK ((((kind = 'file'::public.source_kind) AND (storage_path IS NOT NULL) AND (content_text IS NULL) AND (source_url IS NULL)) OR ((kind = 'text'::public.source_kind) AND (content_text IS NOT NULL) AND (storage_path IS NULL) AND (source_url IS NULL)) OR ((kind = 'url'::public.source_kind) AND (source_url IS NOT NULL) AND (storage_path IS NULL) AND (content_text IS NULL)) OR ((kind = 'web'::public.source_kind) AND (source_url IS NOT NULL) AND (storage_path IS NULL) AND (content_text IS NULL)))),
    CONSTRAINT knowledge_sources_title_check CHECK (((char_length(TRIM(BOTH FROM title)) >= 2) AND (char_length(TRIM(BOTH FROM title)) <= 200)))
);


--
-- Name: knowledge_upload_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.knowledge_upload_batches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_by uuid NOT NULL,
    file_count integer NOT NULL,
    total_bytes bigint NOT NULL,
    aggregate_status public.knowledge_batch_status DEFAULT 'uploading'::public.knowledge_batch_status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT knowledge_upload_batches_file_count_check CHECK (((file_count >= 1) AND (file_count <= 20))),
    CONSTRAINT knowledge_upload_batches_total_bytes_check CHECK (((total_bytes >= 1) AND (total_bytes <= 104857600)))
);


--
-- Name: lightrag_document_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lightrag_document_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    agent_id uuid NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    workspace_key text NOT NULL,
    document_key text NOT NULL,
    content_checksum text NOT NULL,
    pipeline_hash text NOT NULL,
    state public.lightrag_document_state DEFAULT 'pending'::public.lightrag_document_state NOT NULL,
    adapter_status jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_error jsonb,
    serving_at timestamp with time zone,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT lightrag_document_mappings_adapter_status_check CHECK ((jsonb_typeof(adapter_status) = 'object'::text)),
    CONSTRAINT lightrag_document_mappings_content_checksum_check CHECK ((content_checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT lightrag_document_mappings_document_key_check CHECK ((document_key ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT lightrag_document_mappings_last_error_check CHECK (((last_error IS NULL) OR (jsonb_typeof(last_error) = 'object'::text))),
    CONSTRAINT lightrag_document_mappings_pipeline_hash_check CHECK ((pipeline_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT lightrag_document_mappings_workspace_key_check CHECK ((workspace_key ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: lightrag_reindex_campaign_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lightrag_reindex_campaign_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campaign_id uuid NOT NULL,
    item_kind text NOT NULL,
    source_ref uuid NOT NULL,
    content_checksum text,
    old_pipeline_hash text,
    new_pipeline_hash text,
    status text DEFAULT 'queued'::text NOT NULL,
    failure_code text,
    old_active_revision_id uuid,
    new_revision_id uuid,
    old_mapping_ids uuid[],
    new_job_id uuid,
    scrape_revision_id uuid,
    attachment_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT lightrag_reindex_campaign_items_content_checksum_check CHECK (((content_checksum IS NULL) OR (content_checksum ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT lightrag_reindex_campaign_items_item_kind_check CHECK ((item_kind = ANY (ARRAY['knowledge'::text, 'web_candidate'::text, 'attachment'::text]))),
    CONSTRAINT lightrag_reindex_campaign_items_new_pipeline_hash_check CHECK (((new_pipeline_hash IS NULL) OR (new_pipeline_hash ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT lightrag_reindex_campaign_items_old_pipeline_hash_check CHECK (((old_pipeline_hash IS NULL) OR (old_pipeline_hash ~ '^[a-f0-9]{64}$'::text))),
    CONSTRAINT lightrag_reindex_campaign_items_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'completed'::text, 'failed'::text])))
);


--
-- Name: lightrag_reindex_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lightrag_reindex_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    old_pipeline_hash text NOT NULL,
    new_pipeline_hash text NOT NULL,
    status text DEFAULT 'preparing'::text NOT NULL,
    expected_knowledge_count integer DEFAULT 0 NOT NULL,
    expected_candidate_count integer DEFAULT 0 NOT NULL,
    expected_attachment_count integer DEFAULT 0 NOT NULL,
    failure_summary jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT lightrag_reindex_campaigns_expected_attachment_count_check CHECK ((expected_attachment_count >= 0)),
    CONSTRAINT lightrag_reindex_campaigns_expected_candidate_count_check CHECK ((expected_candidate_count >= 0)),
    CONSTRAINT lightrag_reindex_campaigns_expected_knowledge_count_check CHECK ((expected_knowledge_count >= 0)),
    CONSTRAINT lightrag_reindex_campaigns_failure_summary_check CHECK (((failure_summary IS NULL) OR (jsonb_typeof(failure_summary) = 'object'::text))),
    CONSTRAINT lightrag_reindex_campaigns_new_pipeline_hash_check CHECK ((new_pipeline_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT lightrag_reindex_campaigns_old_pipeline_hash_check CHECK ((old_pipeline_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT lightrag_reindex_campaigns_status_check CHECK ((status = ANY (ARRAY['preparing'::text, 'running'::text, 'ready'::text, 'accepted'::text, 'rolled_back'::text, 'failed'::text])))
);


--
-- Name: mcp_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    name text NOT NULL,
    endpoint text NOT NULL,
    reference_adapter boolean DEFAULT false NOT NULL,
    auth_type public.mcp_auth_type DEFAULT 'none'::public.mcp_auth_type NOT NULL,
    encrypted_credential bytea,
    credential_iv bytea,
    credential_tag bytea,
    status public.connection_status DEFAULT 'unknown'::public.connection_status NOT NULL,
    health_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    discovery_revision integer DEFAULT 0 NOT NULL,
    last_checked_at timestamp with time zone,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    owner_scope public.skill_owner_scope NOT NULL,
    CONSTRAINT mcp_connections_check CHECK ((((auth_type = 'none'::public.mcp_auth_type) AND (encrypted_credential IS NULL) AND (credential_iv IS NULL) AND (credential_tag IS NULL)) OR ((auth_type = 'bearer_token'::public.mcp_auth_type) AND (encrypted_credential IS NOT NULL) AND (credential_iv IS NOT NULL) AND (credential_tag IS NOT NULL)))),
    CONSTRAINT mcp_connections_discovery_revision_check CHECK ((discovery_revision >= 0)),
    CONSTRAINT mcp_connections_health_metadata_check CHECK ((jsonb_typeof(health_metadata) = 'object'::text)),
    CONSTRAINT mcp_connections_name_check CHECK (((char_length(TRIM(BOTH FROM name)) >= 2) AND (char_length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT mcp_connections_owner_shape_check CHECK ((((owner_scope = 'platform'::public.skill_owner_scope) AND (institution_id IS NULL)) OR ((owner_scope = 'institution'::public.skill_owner_scope) AND (institution_id IS NOT NULL))))
);


--
-- Name: mcp_document_policy_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_document_policy_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid NOT NULL,
    tool_id uuid NOT NULL,
    operation text NOT NULL,
    document_policy jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_document_policy_mappings_operation_check CHECK (((char_length(operation) >= 1) AND (char_length(operation) <= 120)))
);


--
-- Name: mcp_mutation_idempotency; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_mutation_idempotency (
    institution_id uuid,
    tool_id uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: mcp_tool_access_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_tool_access_policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid NOT NULL,
    tool_id uuid NOT NULL,
    access_policy jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_tool_access_policies_access_policy_check CHECK ((jsonb_typeof(access_policy) = 'object'::text))
);


--
-- Name: mcp_tools; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_tools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    connection_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    input_schema jsonb NOT NULL,
    capability_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    discovery_revision integer NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    qualified_name text NOT NULL,
    CONSTRAINT mcp_tools_capability_metadata_check CHECK ((jsonb_typeof(capability_metadata) = 'object'::text)),
    CONSTRAINT mcp_tools_discovery_revision_check CHECK ((discovery_revision > 0)),
    CONSTRAINT mcp_tools_input_schema_check CHECK ((jsonb_typeof(input_schema) = 'object'::text))
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email extensions.citext NOT NULL,
    display_name text,
    global_role public.platform_role,
    disabled_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: skill_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_fields (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid NOT NULL,
    skill_id uuid NOT NULL,
    field_key text NOT NULL,
    label text NOT NULL,
    field_type text NOT NULL,
    is_required boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    validation jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT skill_fields_field_key_check CHECK ((field_key ~ '^[a-z][a-z0-9_]*$'::text)),
    CONSTRAINT skill_fields_field_type_check CHECK ((field_type = ANY (ARRAY['text'::text, 'textarea'::text, 'email'::text, 'phone'::text, 'date'::text, 'number'::text, 'select'::text, 'boolean'::text]))),
    CONSTRAINT skill_fields_validation_check CHECK ((jsonb_typeof(validation) = 'object'::text))
);


--
-- Name: skill_package_cleanup_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_package_cleanup_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    actor_id uuid NOT NULL,
    reason text NOT NULL,
    object_keys jsonb DEFAULT '[]'::jsonb NOT NULL,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    last_error text,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    skill_id uuid,
    CONSTRAINT skill_package_cleanup_jobs_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT skill_package_cleanup_jobs_object_keys_check CHECK ((jsonb_typeof(object_keys) = 'array'::text))
);


--
-- Name: skill_package_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_package_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    revision_id uuid NOT NULL,
    path text NOT NULL,
    storage_key text NOT NULL,
    mime_type text NOT NULL,
    byte_size bigint NOT NULL,
    checksum text NOT NULL,
    is_text boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT skill_package_files_byte_size_check CHECK ((byte_size >= 0))
);


--
-- Name: skill_package_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_package_revisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    package_id uuid NOT NULL,
    source text NOT NULL,
    root_checksum text NOT NULL,
    entrypoint text NOT NULL,
    spec_flavor text,
    validation_status text DEFAULT 'pending'::text NOT NULL,
    warnings jsonb DEFAULT '[]'::jsonb NOT NULL,
    model_name text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT skill_package_revisions_entrypoint_check CHECK ((entrypoint = 'SKILL.md'::text)),
    CONSTRAINT skill_package_revisions_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'ai'::text, 'import'::text, 'duplicate'::text, 'evaluation'::text, 'migration'::text]))),
    CONSTRAINT skill_package_revisions_spec_flavor_check CHECK (((spec_flavor IS NULL) OR (spec_flavor = ANY (ARRAY['openai'::text, 'anthropic'::text, 'generic'::text, 'agent-skills-kit'::text, 'gemini-cli'::text, 'claude-code'::text])))),
    CONSTRAINT skill_package_revisions_validation_status_check CHECK ((validation_status = ANY (ARRAY['pending'::text, 'valid'::text, 'warning'::text, 'invalid'::text]))),
    CONSTRAINT skill_package_revisions_warnings_check CHECK ((jsonb_typeof(warnings) = 'array'::text))
);


--
-- Name: skill_packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skill_packages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    agent_id uuid NOT NULL,
    skill_id uuid NOT NULL,
    active_revision_id uuid,
    created_by uuid NOT NULL,
    updated_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: skills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.skills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    institution_id uuid,
    agent_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    package_id uuid,
    package_revision_id uuid NOT NULL,
    package_root_checksum text,
    publication_status public.skill_publication_status NOT NULL,
    archived_at timestamp with time zone,
    lock_version integer DEFAULT 1 NOT NULL,
    owner_scope public.skill_owner_scope DEFAULT 'institution'::public.skill_owner_scope NOT NULL,
    system_role text,
    runtime_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT skills_description_check CHECK ((char_length(description) <= 1024)),
    CONSTRAINT skills_instructions_check CHECK ((char_length(instructions) <= 26214400)),
    CONSTRAINT skills_lock_version_check CHECK ((lock_version > 0)),
    CONSTRAINT skills_name_check CHECK (((char_length(TRIM(BOTH FROM name)) >= 1) AND (char_length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT skills_owner_shape_check CHECK ((((owner_scope = 'platform'::public.skill_owner_scope) AND (institution_id IS NULL)) OR ((owner_scope = 'institution'::public.skill_owner_scope) AND (institution_id IS NOT NULL)))),
    CONSTRAINT skills_runtime_metadata_object CHECK ((jsonb_typeof(runtime_metadata) = 'object'::text)),
    CONSTRAINT skills_system_role_owner_check CHECK (((system_role IS NULL) OR ((owner_scope = 'platform'::public.skill_owner_scope) AND (institution_id IS NULL)))),
    CONSTRAINT skills_system_role_value_check CHECK (((system_role IS NULL) OR (system_role = 'skill_creator_workflow'::text)))
);


--
-- Name: web_scrape_idempotency_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_idempotency_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    operation text NOT NULL,
    idempotency_key uuid NOT NULL,
    request_checksum text,
    resource_id uuid,
    checksum_purged_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT web_scrape_idempotency_keys_check CHECK ((((request_checksum IS NOT NULL) AND (checksum_purged_at IS NULL)) OR ((request_checksum IS NULL) AND (checksum_purged_at IS NOT NULL)))),
    CONSTRAINT web_scrape_idempotency_keys_request_checksum_check CHECK (((request_checksum IS NULL) OR (request_checksum ~ '^[a-f0-9]{64}$'::text)))
);


--
-- Name: web_scrape_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    canonical_url text NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    active_scrape_revision_id uuid,
    knowledge_source_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL
);


--
-- Name: web_scrape_map_selections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_map_selections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    parent_result_id uuid NOT NULL,
    target_canonical_url text NOT NULL,
    created_job_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL
);


--
-- Name: web_scrape_result_artifacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_result_artifacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    result_id uuid NOT NULL,
    format text NOT NULL,
    storage_key text NOT NULL,
    media_type text NOT NULL,
    checksum text NOT NULL,
    byte_size bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT web_scrape_result_artifacts_byte_size_check CHECK ((byte_size >= 0)),
    CONSTRAINT web_scrape_result_artifacts_checksum_check CHECK ((checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT web_scrape_result_artifacts_format_check CHECK ((format = ANY (ARRAY['markdown'::text, 'html'::text, 'raw_html'::text, 'screenshot'::text])))
);


--
-- Name: web_scrape_workers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.web_scrape_workers (
    worker_id text NOT NULL,
    last_heartbeat_at timestamp with time zone DEFAULT now() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    CONSTRAINT web_scrape_workers_worker_id_check CHECK (((char_length(worker_id) >= 1) AND (char_length(worker_id) <= 256)))
);


--
-- Name: agent_attachment_actions agent_attachment_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_actions
    ADD CONSTRAINT agent_attachment_actions_pkey PRIMARY KEY (id);


--
-- Name: agent_attachment_artifacts agent_attachment_artifacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_artifacts
    ADD CONSTRAINT agent_attachment_artifacts_pkey PRIMARY KEY (id);


--
-- Name: agent_attachment_deliveries agent_attachment_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_deliveries
    ADD CONSTRAINT agent_attachment_deliveries_pkey PRIMARY KEY (id);


--
-- Name: agent_attachment_jobs agent_attachment_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_jobs
    ADD CONSTRAINT agent_attachment_jobs_pkey PRIMARY KEY (id);


--
-- Name: agent_attachment_links agent_attachment_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_links
    ADD CONSTRAINT agent_attachment_links_pkey PRIMARY KEY (id);


--
-- Name: agent_attachments agent_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachments
    ADD CONSTRAINT agent_attachments_pkey PRIMARY KEY (id);


--
-- Name: agent_conversations agent_conversations_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_conversations
    ADD CONSTRAINT agent_conversations_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: agent_conversations agent_conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_conversations
    ADD CONSTRAINT agent_conversations_pkey PRIMARY KEY (id);


--
-- Name: agent_events agent_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_events
    ADD CONSTRAINT agent_events_pkey PRIMARY KEY (id);


--
-- Name: agent_messages agent_messages_conversation_id_ordinal_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_messages
    ADD CONSTRAINT agent_messages_conversation_id_ordinal_key UNIQUE (conversation_id, ordinal);


--
-- Name: agent_messages agent_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_messages
    ADD CONSTRAINT agent_messages_pkey PRIMARY KEY (id);


--
-- Name: agent_rate_limits agent_rate_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_rate_limits
    ADD CONSTRAINT agent_rate_limits_pkey PRIMARY KEY (bucket_key, window_started_at);


--
-- Name: agent_turns agent_turns_conversation_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_turns
    ADD CONSTRAINT agent_turns_conversation_id_idempotency_key_key UNIQUE (conversation_id, idempotency_key);


--
-- Name: agent_turns agent_turns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_turns
    ADD CONSTRAINT agent_turns_pkey PRIMARY KEY (id);


--
-- Name: agent_versions agent_versions_agent_id_version_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_agent_id_version_number_key UNIQUE (agent_id, version_number);


--
-- Name: agent_versions agent_versions_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: agent_versions agent_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_pkey PRIMARY KEY (id);


--
-- Name: agent_workflow_snapshots agent_workflow_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_workflow_snapshots
    ADD CONSTRAINT agent_workflow_snapshots_pkey PRIMARY KEY (conversation_id);


--
-- Name: agents agents_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: agents agents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_pkey PRIMARY KEY (id);


--
-- Name: audit_events audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);


--
-- Name: institution_members institution_members_institution_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institution_members
    ADD CONSTRAINT institution_members_institution_id_user_id_key UNIQUE (institution_id, user_id);


--
-- Name: institution_members institution_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institution_members
    ADD CONSTRAINT institution_members_pkey PRIMARY KEY (id);


--
-- Name: institutions institutions_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutions
    ADD CONSTRAINT institutions_id_slug_key UNIQUE (id, slug);


--
-- Name: institutions institutions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutions
    ADD CONSTRAINT institutions_pkey PRIMARY KEY (id);


--
-- Name: institutions institutions_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutions
    ADD CONSTRAINT institutions_slug_key UNIQUE (slug);


--
-- Name: invitations invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_pkey PRIMARY KEY (id);


--
-- Name: knowledge_chunks knowledge_chunks_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_chunks
    ADD CONSTRAINT knowledge_chunks_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_chunks knowledge_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_chunks
    ADD CONSTRAINT knowledge_chunks_pkey PRIMARY KEY (id);


--
-- Name: knowledge_chunks knowledge_chunks_revision_id_checksum_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_chunks
    ADD CONSTRAINT knowledge_chunks_revision_id_checksum_key UNIQUE (revision_id, checksum);


--
-- Name: knowledge_cutover_state knowledge_cutover_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_cutover_state
    ADD CONSTRAINT knowledge_cutover_state_pkey PRIMARY KEY (id);


--
-- Name: knowledge_indexed_documents knowledge_indexed_documents_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_documents_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_indexed_documents knowledge_indexed_documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_documents_pkey PRIMARY KEY (id);


--
-- Name: knowledge_indexed_documents knowledge_indexed_documents_revision_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_documents_revision_id_key UNIQUE (revision_id);


--
-- Name: knowledge_indexed_documents knowledge_indexed_documents_workspace_key_document_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_documents_workspace_key_document_key_key UNIQUE (workspace_key, document_key);


--
-- Name: knowledge_jobs knowledge_jobs_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_jobs knowledge_jobs_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: knowledge_jobs knowledge_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_pkey PRIMARY KEY (id);


--
-- Name: knowledge_parse_drafts knowledge_parse_drafts_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_parse_drafts_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_parse_drafts knowledge_parse_drafts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_parse_drafts_pkey PRIMARY KEY (id);


--
-- Name: knowledge_parse_drafts knowledge_parse_drafts_revision_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_parse_drafts_revision_id_key UNIQUE (revision_id);


--
-- Name: knowledge_publication_jobs knowledge_publication_jobs_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_publication_jobs
    ADD CONSTRAINT knowledge_publication_jobs_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_publication_jobs knowledge_publication_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_publication_jobs
    ADD CONSTRAINT knowledge_publication_jobs_pkey PRIMARY KEY (id);


--
-- Name: knowledge_source_revisions knowledge_revisions_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_revisions_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_source_revisions knowledge_source_revisions_id_source_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_source_revisions_id_source_key UNIQUE (id, source_id);


--
-- Name: knowledge_source_revisions knowledge_source_revisions_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_source_revisions_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_source_revisions knowledge_source_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_source_revisions_pkey PRIMARY KEY (id);


--
-- Name: knowledge_source_revisions knowledge_source_revisions_source_id_revision_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_source_revisions_source_id_revision_number_key UNIQUE (source_id, revision_number);


--
-- Name: knowledge_sources knowledge_sources_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_sources
    ADD CONSTRAINT knowledge_sources_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_sources knowledge_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_sources
    ADD CONSTRAINT knowledge_sources_pkey PRIMARY KEY (id);


--
-- Name: knowledge_spaces knowledge_spaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_spaces
    ADD CONSTRAINT knowledge_spaces_pkey PRIMARY KEY (id);


--
-- Name: knowledge_upload_batches knowledge_upload_batches_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_upload_batches
    ADD CONSTRAINT knowledge_upload_batches_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_upload_batches knowledge_upload_batches_owner_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_upload_batches
    ADD CONSTRAINT knowledge_upload_batches_owner_key UNIQUE (id, knowledge_space_id);


--
-- Name: knowledge_upload_batches knowledge_upload_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_upload_batches
    ADD CONSTRAINT knowledge_upload_batches_pkey PRIMARY KEY (id);


--
-- Name: lightrag_reindex_campaigns lightrag_campaigns_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaigns
    ADD CONSTRAINT lightrag_campaigns_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: lightrag_document_mappings lightrag_document_mappings_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_document_mappings
    ADD CONSTRAINT lightrag_document_mappings_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: lightrag_document_mappings lightrag_document_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_document_mappings
    ADD CONSTRAINT lightrag_document_mappings_pkey PRIMARY KEY (id);


--
-- Name: lightrag_document_mappings lightrag_document_mappings_workspace_key_document_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_document_mappings
    ADD CONSTRAINT lightrag_document_mappings_workspace_key_document_key_key UNIQUE (workspace_key, document_key);


--
-- Name: lightrag_reindex_campaign_items lightrag_reindex_campaign_ite_campaign_id_item_kind_source__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaign_items
    ADD CONSTRAINT lightrag_reindex_campaign_ite_campaign_id_item_kind_source__key UNIQUE (campaign_id, item_kind, source_ref);


--
-- Name: lightrag_reindex_campaign_items lightrag_reindex_campaign_items_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaign_items
    ADD CONSTRAINT lightrag_reindex_campaign_items_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: lightrag_reindex_campaign_items lightrag_reindex_campaign_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaign_items
    ADD CONSTRAINT lightrag_reindex_campaign_items_pkey PRIMARY KEY (id);


--
-- Name: lightrag_reindex_campaigns lightrag_reindex_campaigns_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaigns
    ADD CONSTRAINT lightrag_reindex_campaigns_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: lightrag_reindex_campaigns lightrag_reindex_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaigns
    ADD CONSTRAINT lightrag_reindex_campaigns_pkey PRIMARY KEY (id);


--
-- Name: mcp_connections mcp_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_connections
    ADD CONSTRAINT mcp_connections_pkey PRIMARY KEY (id);


--
-- Name: mcp_document_policy_mappings mcp_document_policy_mappings_institution_id_tool_id_operati_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_document_policy_mappings
    ADD CONSTRAINT mcp_document_policy_mappings_institution_id_tool_id_operati_key UNIQUE (institution_id, tool_id, operation);


--
-- Name: mcp_document_policy_mappings mcp_document_policy_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_document_policy_mappings
    ADD CONSTRAINT mcp_document_policy_mappings_pkey PRIMARY KEY (id);


--
-- Name: mcp_tool_access_policies mcp_tool_access_policies_institution_id_tool_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_access_policies
    ADD CONSTRAINT mcp_tool_access_policies_institution_id_tool_id_key UNIQUE (institution_id, tool_id);


--
-- Name: mcp_tool_access_policies mcp_tool_access_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_access_policies
    ADD CONSTRAINT mcp_tool_access_policies_pkey PRIMARY KEY (id);


--
-- Name: mcp_tools mcp_tools_connection_id_discovery_revision_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tools
    ADD CONSTRAINT mcp_tools_connection_id_discovery_revision_name_key UNIQUE (connection_id, discovery_revision, name);


--
-- Name: mcp_tools mcp_tools_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tools
    ADD CONSTRAINT mcp_tools_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: skill_fields skill_fields_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_fields
    ADD CONSTRAINT skill_fields_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: skill_fields skill_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_fields
    ADD CONSTRAINT skill_fields_pkey PRIMARY KEY (id);


--
-- Name: skill_fields skill_fields_skill_id_field_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_fields
    ADD CONSTRAINT skill_fields_skill_id_field_key_key UNIQUE (skill_id, field_key);


--
-- Name: skill_package_cleanup_jobs skill_package_cleanup_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_cleanup_jobs
    ADD CONSTRAINT skill_package_cleanup_jobs_pkey PRIMARY KEY (id);


--
-- Name: skill_package_files skill_package_files_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_files
    ADD CONSTRAINT skill_package_files_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: skill_package_files skill_package_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_files
    ADD CONSTRAINT skill_package_files_pkey PRIMARY KEY (id);


--
-- Name: skill_package_files skill_package_files_revision_id_path_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_files
    ADD CONSTRAINT skill_package_files_revision_id_path_key UNIQUE (revision_id, path);


--
-- Name: skill_package_revisions skill_package_revisions_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_revisions
    ADD CONSTRAINT skill_package_revisions_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: skill_package_revisions skill_package_revisions_id_package_institution_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_revisions
    ADD CONSTRAINT skill_package_revisions_id_package_institution_key UNIQUE (id, package_id, institution_id);


--
-- Name: skill_package_revisions skill_package_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_revisions
    ADD CONSTRAINT skill_package_revisions_pkey PRIMARY KEY (id);


--
-- Name: skill_packages skill_packages_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: skill_packages skill_packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_pkey PRIMARY KEY (id);


--
-- Name: skill_packages skill_packages_skill_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_skill_id_institution_id_key UNIQUE (skill_id, institution_id);


--
-- Name: skills skills_agent_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_agent_id_name_key UNIQUE (agent_id, name);


--
-- Name: skills skills_id_institution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_id_institution_id_key UNIQUE (id, institution_id);


--
-- Name: skills skills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_idempotency_keys web_scrape_idempotency_keys_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_idempotency_keys
    ADD CONSTRAINT web_scrape_idempotency_keys_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_idempotency_keys web_scrape_idempotency_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_idempotency_keys
    ADD CONSTRAINT web_scrape_idempotency_keys_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_item_revisions web_scrape_item_revisions_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_item_revisions_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_item_revisions web_scrape_item_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_item_revisions_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_items web_scrape_items_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_items
    ADD CONSTRAINT web_scrape_items_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_items web_scrape_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_items
    ADD CONSTRAINT web_scrape_items_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_jobs web_scrape_jobs_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_jobs
    ADD CONSTRAINT web_scrape_jobs_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_jobs web_scrape_jobs_owner_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_jobs
    ADD CONSTRAINT web_scrape_jobs_owner_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_jobs web_scrape_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_jobs
    ADD CONSTRAINT web_scrape_jobs_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_map_selections web_scrape_map_selections_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_map_selections
    ADD CONSTRAINT web_scrape_map_selections_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_map_selections web_scrape_map_selections_parent_result_id_target_canonical_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_map_selections
    ADD CONSTRAINT web_scrape_map_selections_parent_result_id_target_canonical_key UNIQUE (parent_result_id, target_canonical_url);


--
-- Name: web_scrape_map_selections web_scrape_map_selections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_map_selections
    ADD CONSTRAINT web_scrape_map_selections_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_result_artifacts web_scrape_result_artifacts_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_result_artifacts
    ADD CONSTRAINT web_scrape_result_artifacts_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_result_artifacts web_scrape_result_artifacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_result_artifacts
    ADD CONSTRAINT web_scrape_result_artifacts_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_result_artifacts web_scrape_result_artifacts_result_id_format_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_result_artifacts
    ADD CONSTRAINT web_scrape_result_artifacts_result_id_format_key UNIQUE (result_id, format);


--
-- Name: web_scrape_runs web_scrape_runs_id_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_runs
    ADD CONSTRAINT web_scrape_runs_id_space_key UNIQUE (id, knowledge_space_id);


--
-- Name: web_scrape_runs web_scrape_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_runs
    ADD CONSTRAINT web_scrape_runs_pkey PRIMARY KEY (id);


--
-- Name: web_scrape_workers web_scrape_workers_owner_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_workers
    ADD CONSTRAINT web_scrape_workers_owner_key UNIQUE (worker_id, knowledge_space_id);


--
-- Name: web_scrape_workers web_scrape_workers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_workers
    ADD CONSTRAINT web_scrape_workers_pkey PRIMARY KEY (worker_id);


--
-- Name: web_scrape_workers web_scrape_workers_worker_space_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_workers
    ADD CONSTRAINT web_scrape_workers_worker_space_key UNIQUE (worker_id, knowledge_space_id);


--
-- Name: agent_attachment_actions_attachment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_actions_attachment_id_idx ON public.agent_attachment_actions USING btree (attachment_id);


--
-- Name: agent_attachment_actions_idempotency_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_attachment_actions_idempotency_key_idx ON public.agent_attachment_actions USING btree (idempotency_key);


--
-- Name: agent_attachment_artifacts_attachment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_artifacts_attachment_id_idx ON public.agent_attachment_artifacts USING btree (attachment_id);


--
-- Name: agent_attachment_artifacts_attachment_id_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_attachment_artifacts_attachment_id_key ON public.agent_attachment_artifacts USING btree (attachment_id);


--
-- Name: agent_attachment_deliveries_attachment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_deliveries_attachment_id_idx ON public.agent_attachment_deliveries USING btree (attachment_id);


--
-- Name: agent_attachment_deliveries_idempotency_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_attachment_deliveries_idempotency_key_idx ON public.agent_attachment_deliveries USING btree (idempotency_key);


--
-- Name: agent_attachment_jobs_attachment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_jobs_attachment_id_idx ON public.agent_attachment_jobs USING btree (attachment_id);


--
-- Name: agent_attachment_jobs_idempotency_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_attachment_jobs_idempotency_key_idx ON public.agent_attachment_jobs USING btree (idempotency_key);


--
-- Name: agent_attachment_links_attachment_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_links_attachment_id_idx ON public.agent_attachment_links USING btree (attachment_id);


--
-- Name: agent_attachment_links_message_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_links_message_id_idx ON public.agent_attachment_links USING btree (message_id);


--
-- Name: agent_attachment_links_review_assignment_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_attachment_links_review_assignment_key ON public.agent_attachment_links USING btree (conversation_id, operation, review_version, attachment_id);


--
-- Name: agent_attachment_links_review_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachment_links_review_lookup_idx ON public.agent_attachment_links USING btree (conversation_id, operation, review_version);


--
-- Name: agent_attachments_conversation_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachments_conversation_id_idx ON public.agent_attachments USING btree (conversation_id);


--
-- Name: agent_attachments_upload_intent_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_attachments_upload_intent_key_idx ON public.agent_attachments USING btree (conversation_id, upload_intent_key) WHERE (upload_intent_key IS NOT NULL);


--
-- Name: agent_attachments_uploading_intent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_attachments_uploading_intent_idx ON public.agent_attachments USING btree (conversation_id, state, upload_intent_key) WHERE ((state = 'uploading'::public.agent_attachment_state) AND (upload_intent_key IS NOT NULL));


--
-- Name: agent_conversations_binding_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_conversations_binding_expiry_idx ON public.agent_conversations USING btree (binding_hash, expires_at);


--
-- Name: agent_conversations_one_active_binding_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX agent_conversations_one_active_binding_idx ON public.agent_conversations USING btree (binding_hash) WHERE (session_status = 'active'::text);


--
-- Name: agent_events_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_events_expiry_idx ON public.agent_events USING btree (expires_at);


--
-- Name: agent_messages_conversation_ordinal_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_messages_conversation_ordinal_idx ON public.agent_messages USING btree (conversation_id, ordinal);


--
-- Name: agent_versions_agent_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_versions_agent_institution_idx ON public.agent_versions USING btree (agent_id, institution_id);


--
-- Name: agent_versions_agent_number_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_versions_agent_number_idx ON public.agent_versions USING btree (agent_id, version_number DESC);


--
-- Name: agent_versions_published_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agent_versions_published_by_idx ON public.agent_versions USING btree (published_by);


--
-- Name: agents_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agents_created_by_idx ON public.agents USING btree (created_by);


--
-- Name: agents_institution_updated_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agents_institution_updated_idx ON public.agents USING btree (institution_id, updated_at DESC);


--
-- Name: agents_updated_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX agents_updated_by_idx ON public.agents USING btree (updated_by);


--
-- Name: audit_events_actor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_actor_idx ON public.audit_events USING btree (actor_id, created_at DESC);


--
-- Name: audit_events_institution_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_institution_created_idx ON public.audit_events USING btree (institution_id, created_at DESC);


--
-- Name: idx_knowledge_jobs_draft_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_knowledge_jobs_draft_id ON public.knowledge_jobs USING btree (draft_id) WHERE (draft_id IS NOT NULL);


--
-- Name: idx_knowledge_parse_drafts_batch; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_knowledge_parse_drafts_batch ON public.knowledge_parse_drafts USING btree (batch_id);


--
-- Name: idx_knowledge_parse_drafts_review_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_knowledge_parse_drafts_review_status ON public.knowledge_parse_drafts USING btree (review_status);


--
-- Name: institution_members_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX institution_members_institution_idx ON public.institution_members USING btree (institution_id);


--
-- Name: institution_members_one_active_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX institution_members_one_active_user_idx ON public.institution_members USING btree (user_id) WHERE (status = 'active'::public.membership_status);


--
-- Name: institution_members_user_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX institution_members_user_status_idx ON public.institution_members USING btree (user_id, status, institution_id);


--
-- Name: institutions_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX institutions_created_by_idx ON public.institutions USING btree (created_by);


--
-- Name: invitations_accepted_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_accepted_by_idx ON public.invitations USING btree (accepted_by);


--
-- Name: invitations_institution_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_institution_status_idx ON public.invitations USING btree (institution_id, status, expires_at);


--
-- Name: invitations_invited_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitations_invited_by_idx ON public.invitations USING btree (invited_by);


--
-- Name: invitations_one_delivered_pending_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invitations_one_delivered_pending_idx ON public.invitations USING btree (institution_id, email) WHERE ((status = 'pending'::public.invitation_status) AND (delivery_status = 'sent'::public.invitation_delivery_status));


--
-- Name: knowledge_chunks_embedding_hnsw_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_chunks_embedding_hnsw_idx ON public.knowledge_chunks USING hnsw (embedding extensions.vector_cosine_ops);


--
-- Name: knowledge_chunks_revision_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_chunks_revision_idx ON public.knowledge_chunks USING btree (revision_id, chunk_index);


--
-- Name: knowledge_chunks_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_chunks_source_idx ON public.knowledge_chunks USING btree (source_id);


--
-- Name: knowledge_indexed_documents_source_revision_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_indexed_documents_source_revision_idx ON public.knowledge_indexed_documents USING btree (source_id, revision_id);


--
-- Name: knowledge_jobs_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_jobs_claim_idx ON public.knowledge_jobs USING btree (available_at, created_at) WHERE (status = ANY (ARRAY['pending'::public.job_status, 'processing'::public.job_status]));


--
-- Name: knowledge_jobs_claim_lightrag_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_jobs_claim_lightrag_idx ON public.knowledge_jobs USING btree (available_at, created_at, id) WHERE (status = ANY (ARRAY['pending'::public.job_status, 'processing'::public.job_status]));


--
-- Name: knowledge_jobs_claimable_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_jobs_claimable_idx ON public.knowledge_jobs USING btree (available_at, created_at, id) WHERE (status = 'pending'::public.job_status);


--
-- Name: knowledge_jobs_space_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_jobs_space_claim_idx ON public.knowledge_jobs USING btree (knowledge_space_id, available_at, created_at, id) WHERE (status = ANY (ARRAY['pending'::public.job_status, 'processing'::public.job_status]));


--
-- Name: knowledge_publication_idempotency_space_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX knowledge_publication_idempotency_space_key ON public.knowledge_publication_jobs USING btree (idempotency_key, knowledge_space_id);


--
-- Name: knowledge_publication_jobs_one_active_per_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX knowledge_publication_jobs_one_active_per_source_idx ON public.knowledge_publication_jobs USING btree (source_id) WHERE (status = ANY (ARRAY['pending'::public.knowledge_publication_job_state, 'processing'::public.knowledge_publication_job_state]));


--
-- Name: knowledge_revisions_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_revisions_created_by_idx ON public.knowledge_source_revisions USING btree (created_by) WHERE (created_by IS NOT NULL);


--
-- Name: knowledge_revisions_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_revisions_source_idx ON public.knowledge_source_revisions USING btree (source_id, revision_number DESC);


--
-- Name: knowledge_revisions_space_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_revisions_space_lookup_idx ON public.knowledge_source_revisions USING btree (knowledge_space_id, source_id, revision_number DESC);


--
-- Name: knowledge_sources_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_sources_created_by_idx ON public.knowledge_sources USING btree (created_by);


--
-- Name: knowledge_sources_space_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX knowledge_sources_space_lookup_idx ON public.knowledge_sources USING btree (knowledge_space_id, id);


--
-- Name: knowledge_spaces_one_institution; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX knowledge_spaces_one_institution ON public.knowledge_spaces USING btree (institution_id) WHERE (owner_scope = 'institution'::public.skill_owner_scope);


--
-- Name: knowledge_spaces_one_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX knowledge_spaces_one_platform ON public.knowledge_spaces USING btree (owner_scope) WHERE (owner_scope = 'platform'::public.skill_owner_scope);


--
-- Name: lightrag_mappings_live_revision_pipeline_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX lightrag_mappings_live_revision_pipeline_key ON public.lightrag_document_mappings USING btree (agent_id, revision_id, pipeline_hash) WHERE (state <> 'deleted'::public.lightrag_document_state);


--
-- Name: lightrag_mappings_pending_delete_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX lightrag_mappings_pending_delete_idx ON public.lightrag_document_mappings USING btree (updated_at, id) WHERE (state = 'deleting'::public.lightrag_document_state);


--
-- Name: mcp_connections_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_connections_created_by_idx ON public.mcp_connections USING btree (created_by);


--
-- Name: mcp_connections_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_connections_institution_idx ON public.mcp_connections USING btree (institution_id);


--
-- Name: mcp_connections_institution_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mcp_connections_institution_name_key ON public.mcp_connections USING btree (institution_id, lower(name)) WHERE (owner_scope = 'institution'::public.skill_owner_scope);


--
-- Name: mcp_connections_owner_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_connections_owner_scope_idx ON public.mcp_connections USING btree (owner_scope);


--
-- Name: mcp_connections_platform_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mcp_connections_platform_name_key ON public.mcp_connections USING btree (lower(name)) WHERE (owner_scope = 'platform'::public.skill_owner_scope);


--
-- Name: mcp_document_policy_mappings_institution_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_document_policy_mappings_institution_id_idx ON public.mcp_document_policy_mappings USING btree (institution_id);


--
-- Name: mcp_document_policy_mappings_tool_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_document_policy_mappings_tool_id_idx ON public.mcp_document_policy_mappings USING btree (tool_id);


--
-- Name: mcp_mutation_idempotency_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_mutation_idempotency_institution_idx ON public.mcp_mutation_idempotency USING btree (institution_id);


--
-- Name: mcp_mutation_idempotency_tool_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_mutation_idempotency_tool_institution_idx ON public.mcp_mutation_idempotency USING btree (tool_id, institution_id);


--
-- Name: mcp_mutation_idempotency_tool_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mcp_mutation_idempotency_tool_key ON public.mcp_mutation_idempotency USING btree (tool_id, idempotency_key);


--
-- Name: mcp_tool_access_policies_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tool_access_policies_institution_idx ON public.mcp_tool_access_policies USING btree (institution_id);


--
-- Name: mcp_tool_access_policies_tool_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tool_access_policies_tool_idx ON public.mcp_tool_access_policies USING btree (tool_id);


--
-- Name: mcp_tools_active_qualified_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX mcp_tools_active_qualified_name_key ON public.mcp_tools USING btree (qualified_name) WHERE is_active;


--
-- Name: mcp_tools_connection_revision_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX mcp_tools_connection_revision_idx ON public.mcp_tools USING btree (connection_id, discovery_revision DESC);


--
-- Name: skill_fields_skill_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_fields_skill_institution_idx ON public.skill_fields USING btree (skill_id, institution_id);


--
-- Name: skill_fields_skill_sort_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_fields_skill_sort_idx ON public.skill_fields USING btree (skill_id, sort_order);


--
-- Name: skill_package_cleanup_jobs_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_package_cleanup_jobs_claim_idx ON public.skill_package_cleanup_jobs USING btree (available_at, completed_at) WHERE (completed_at IS NULL);


--
-- Name: skill_package_files_revision_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_package_files_revision_idx ON public.skill_package_files USING btree (revision_id, path);


--
-- Name: skill_package_revisions_package_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_package_revisions_package_idx ON public.skill_package_revisions USING btree (package_id, created_at DESC);


--
-- Name: skill_packages_agent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_packages_agent_idx ON public.skill_packages USING btree (agent_id, institution_id);


--
-- Name: skill_packages_skill_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skill_packages_skill_idx ON public.skill_packages USING btree (skill_id, institution_id);


--
-- Name: skills_agent_institution_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skills_agent_institution_idx ON public.skills USING btree (agent_id, institution_id);


--
-- Name: skills_agent_runtime_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skills_agent_runtime_idx ON public.skills USING btree (agent_id, publication_status) INCLUDE (package_revision_id) WHERE (archived_at IS NULL);


--
-- Name: skills_agent_sort_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skills_agent_sort_idx ON public.skills USING btree (agent_id, sort_order);


--
-- Name: skills_institution_lifecycle_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skills_institution_lifecycle_idx ON public.skills USING btree (institution_id, publication_status, archived_at) INCLUDE (agent_id, package_revision_id);


--
-- Name: skills_institution_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skills_institution_live_idx ON public.skills USING btree (institution_id, publication_status, archived_at, sort_order, id) WHERE (owner_scope = 'institution'::public.skill_owner_scope);


--
-- Name: skills_platform_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX skills_platform_live_idx ON public.skills USING btree (publication_status, archived_at, sort_order, id) WHERE (owner_scope = 'platform'::public.skill_owner_scope);


--
-- Name: skills_system_role_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX skills_system_role_key ON public.skills USING btree (system_role) WHERE (system_role IS NOT NULL);


--
-- Name: web_scrape_idempotency_space_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_idempotency_space_key ON public.web_scrape_idempotency_keys USING btree (knowledge_space_id, actor_id, operation, idempotency_key);


--
-- Name: web_scrape_item_revisions_normalized_checksum_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_scrape_item_revisions_normalized_checksum_idx ON public.web_scrape_item_revisions USING btree (normalized_checksum);


--
-- Name: web_scrape_items_space_canonical_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_items_space_canonical_key ON public.web_scrape_items USING btree (knowledge_space_id, canonical_url);


--
-- Name: web_scrape_jobs_space_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_scrape_jobs_space_lookup_idx ON public.web_scrape_jobs USING btree (knowledge_space_id, state, updated_at, id);


--
-- Name: web_scrape_results_attempt_failure_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_results_attempt_failure_key ON public.web_scrape_item_revisions USING btree (attempt_id, canonical_url) WHERE ((attempt_id IS NOT NULL) AND (result_kind = 'content'::public.web_scrape_result_kind) AND (normalized_checksum IS NULL));


--
-- Name: web_scrape_results_content_checksum_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_results_content_checksum_key ON public.web_scrape_item_revisions USING btree (job_id, canonical_url, normalized_checksum) WHERE ((job_id IS NOT NULL) AND (result_kind = 'content'::public.web_scrape_result_kind) AND (normalized_checksum IS NOT NULL));


--
-- Name: web_scrape_results_discovery_url_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_results_discovery_url_key ON public.web_scrape_item_revisions USING btree (job_id, canonical_url) WHERE ((job_id IS NOT NULL) AND (result_kind = 'discovery'::public.web_scrape_result_kind));


--
-- Name: web_scrape_results_review_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_scrape_results_review_idx ON public.web_scrape_item_revisions USING btree (job_id, state, created_at, id) WHERE (job_id IS NOT NULL);


--
-- Name: web_scrape_runs_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_scrape_runs_claim_idx ON public.web_scrape_runs USING btree (available_at, created_at, id) WHERE (state = ANY (ARRAY['queued'::public.web_scrape_run_state, 'claiming'::public.web_scrape_run_state, 'submitted'::public.web_scrape_run_state, 'acquiring'::public.web_scrape_run_state, 'processing'::public.web_scrape_run_state, 'cancelling'::public.web_scrape_run_state]));


--
-- Name: web_scrape_runs_job_attempt_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_runs_job_attempt_key ON public.web_scrape_runs USING btree (job_id, attempt) WHERE (job_id IS NOT NULL);


--
-- Name: web_scrape_runs_one_active_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX web_scrape_runs_one_active_job_idx ON public.web_scrape_runs USING btree (job_id) WHERE ((job_id IS NOT NULL) AND (state = ANY (ARRAY['queued'::public.web_scrape_run_state, 'claiming'::public.web_scrape_run_state, 'submitted'::public.web_scrape_run_state, 'acquiring'::public.web_scrape_run_state, 'processing'::public.web_scrape_run_state, 'cancelling'::public.web_scrape_run_state])));


--
-- Name: web_scrape_runs_space_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_scrape_runs_space_claim_idx ON public.web_scrape_runs USING btree (knowledge_space_id, available_at, created_at, id) WHERE (state = ANY (ARRAY['queued'::public.web_scrape_run_state, 'claiming'::public.web_scrape_run_state, 'submitted'::public.web_scrape_run_state, 'acquiring'::public.web_scrape_run_state, 'processing'::public.web_scrape_run_state]));


--
-- Name: web_scrape_workers_latest_heartbeat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX web_scrape_workers_latest_heartbeat_idx ON public.web_scrape_workers USING btree (last_heartbeat_at DESC);


--
-- Name: agent_versions agent_versions_reject_mutation; Type: TRIGGER; Schema: public; Owner: -
--

-- Private-schema functions (required by public triggers and RPCs).
-- Reconstructed from the final platform schema.

--
-- PostgreSQL database dump
--


-- Dumped from database version 17.12 (Debian 17.12-1.pgdg13+1)
-- Dumped by pg_dump version 17.12 (Debian 17.12-1.pgdg13+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: private; Type: SCHEMA; Schema: -; Owner: -
--



--
-- Name: append_resource_audit(uuid, text, text, public.skill_owner_scope, uuid, text, boolean, text, text, text, jsonb); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.append_resource_audit(p_actor_id uuid, p_actor_kind text, p_action text, p_owner_scope public.skill_owner_scope, p_institution_id uuid, p_portal text, p_cross_owner boolean, p_object_type text, p_object_id text, p_result text, p_metadata jsonb DEFAULT '{}'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: assert_context_target(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_context_target(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_space_id uuid) RETURNS public.knowledge_spaces
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: assert_global_knowledge_actor(uuid, text, uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_global_knowledge_actor(actor_id uuid, portal text, context_institution_id uuid, context_institution_slug text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  valid_actor boolean := false;
begin
  if actor_id is null or portal is null then
    raise exception using errcode = '42501', message = 'GLOBAL_KNOWLEDGE_ACTOR_UNAUTHORIZED';
  end if;

  if portal = 'platform' then
    select exists (
      select 1 from public.profiles p
      where p.id = actor_id
        and p.global_role = 'platform_admin'::public.platform_role
        and p.disabled_at is null
    ) and context_institution_id is null and context_institution_slug is null
    into valid_actor;
  elsif portal = 'workspace' then
    select exists (
      select 1
      from public.profiles p
      join public.institution_members m on m.user_id = p.id
      join public.institutions i on i.id = m.institution_id
      where p.id = actor_id
        and p.disabled_at is null
        and m.institution_id = context_institution_id
        and m.role = 'institution_admin'
        and m.status = 'active'::public.membership_status
        and i.status = 'active'::public.institution_status
        and i.slug::text = context_institution_slug
    ) and context_institution_id is not null and context_institution_slug is not null
    into valid_actor;
  end if;

  if not valid_actor then
    raise exception using errcode = '42501', message = 'GLOBAL_KNOWLEDGE_ACTOR_UNAUTHORIZED';
  end if;
end;
$$;


--
-- Name: assert_global_knowledge_management_active(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_global_knowledge_management_active() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not exists (
    select 1 from public.knowledge_cutover_state
    where id = 'global' and mode = 'active'
  ) then
    raise exception using errcode = '55000', message = 'KNOWLEDGE_MAINTENANCE_MODE';
  end if;
end;
$$;


--
-- Name: assert_global_space(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_global_space(space_id text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if space_id <> 'global' then
    raise exception using errcode = '23514', message = 'GLOBAL_KNOWLEDGE_SPACE_REQUIRED';
  end if;
end;
$$;


--
-- Name: assert_management_target(uuid, public.skill_owner_scope, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_management_target(p_actor_id uuid, p_owner_scope public.skill_owner_scope, p_institution_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: assert_mcp_resource_admin(uuid, public.skill_owner_scope, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_mcp_resource_admin(p_actor_id uuid, p_owner_scope public.skill_owner_scope, p_institution_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1
      from public.profiles profile
      where profile.id = p_actor_id
        and profile.global_role = 'platform_admin'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'MCP_SCOPE_FORBIDDEN';
    end if;
  elsif p_institution_id is null or not exists (
    select 1
    from public.institution_members member
    join public.institutions institution
      on institution.id = member.institution_id
    join public.profiles profile
      on profile.id = member.user_id
    where member.user_id = p_actor_id
      and member.institution_id = p_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'MCP_SCOPE_FORBIDDEN';
  end if;
end;
$$;


--
-- Name: assert_owner_storage_path(text, uuid, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_owner_storage_path(p_path text, p_space_id uuid, p_object_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  prefix text;
begin
  prefix := concat(private.owner_storage_prefix(p_space_id), '/', p_object_id::text, '/');
  if p_path is null or left(p_path, char_length(prefix)) <> prefix then
    raise exception using errcode = '22023', message = 'OWNER_STORAGE_PATH_INVALID';
  end if;
end;
$$;


--
-- Name: assert_resource_admin(uuid, public.skill_owner_scope, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.assert_resource_admin(p_actor_id uuid, p_owner_scope public.skill_owner_scope, p_institution_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role'
    and (select auth.uid()) is distinct from p_actor_id
  then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;

  if p_owner_scope = 'platform' then
    if p_institution_id is not null or not exists (
      select 1
      from public.profiles profile
      where profile.id = p_actor_id
        and profile.global_role = 'platform_admin'
        and profile.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
    end if;
  elsif p_institution_id is null or not exists (
    select 1
    from public.institution_members member
    join public.institutions institution on institution.id = member.institution_id
    join public.profiles profile on profile.id = member.user_id
    where member.user_id = p_actor_id
      and member.institution_id = p_institution_id
      and member.role = 'institution_admin'
      and member.status = 'active'
      and institution.status = 'active'
      and profile.disabled_at is null
  ) then
    raise exception using errcode = '42501', message = 'RESOURCE_SCOPE_FORBIDDEN';
  end if;
end;
$$;


--
-- Name: authorize_web_scrape_target(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.authorize_web_scrape_target(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_job_id uuid) RETURNS public.knowledge_spaces
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: claim_web_scrape_mutation_request(uuid, uuid, text, uuid, uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.claim_web_scrape_mutation_request(p_actor_id uuid, p_space_id uuid, p_operation text, p_job_id uuid, p_key uuid, p_checksum text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
$_$;


--
-- Name: derive_skill_child_owner(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.derive_skill_child_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: enforce_exclusive_admin_role(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.enforce_exclusive_admin_role() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_table_name = 'institution_members' then
    if exists (select 1 from public.profiles where id = new.user_id and global_role = 'platform_admin') then
      raise exception 'ADMIN_ROLE_MUST_BE_EXCLUSIVE';
    end if;
  elsif new.global_role = 'platform_admin' and exists (
    select 1 from public.institution_members where user_id = new.id
  ) then
    raise exception 'ADMIN_ROLE_MUST_BE_EXCLUSIVE';
  end if;
  return new;
end;
$$;


--
-- Name: enqueue_web_scrape_auto_publication(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.enqueue_web_scrape_auto_publication() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: handle_new_auth_user(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.handle_new_auth_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, nullif(new.raw_user_meta_data ->> 'display_name', ''))
  on conflict (id) do update set email = excluded.email, updated_at = now();
  return new;
end;
$$;


--
-- Name: is_active_institution_member(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_active_institution_member(target_institution_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (
    select 1
    from public.institution_members m
    join public.institutions i on i.id = m.institution_id
    join public.profiles p on p.id = m.user_id
    where m.institution_id = target_institution_id
      and m.user_id = (select auth.uid())
      and m.role = 'institution_admin'
      and m.status = 'active'
      and i.status = 'active'
      and p.disabled_at is null
  );
$$;


--
-- Name: is_platform_admin(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_platform_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.global_role = 'platform_admin'
      and p.disabled_at is null
  );
$$;


--
-- Name: is_valid_regex(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_valid_regex(candidate text) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
begin
  perform '' ~ candidate;
  return true;
exception
  when invalid_regular_expression then return false;
end;
$$;


--
-- Name: owner_actor_kind(uuid, public.skill_owner_scope); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.owner_actor_kind(p_actor_id uuid, p_owner_scope public.skill_owner_scope) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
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


--
-- Name: owner_storage_prefix(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.owner_storage_prefix(p_space_id uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select case when owner_scope = 'platform' then 'platform' else institution_id::text end
  from public.knowledge_spaces where id = p_space_id;
$$;


--
-- Name: platform_knowledge_space_id(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.platform_knowledge_space_id() RETURNS uuid
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select id from public.knowledge_spaces
  where owner_scope = 'platform' and institution_id is null;
$$;


--
-- Name: prevent_audit_event_mutation(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.prevent_audit_event_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if current_user not in ('postgres', 'service_role') then
    raise exception using errcode = '42501', message = 'AUDIT_EVENTS_IMMUTABLE';
  end if;
  return coalesce(new, old);
end;
$$;


--
-- Name: prevent_resource_owner_change(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.prevent_resource_owner_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if new.owner_scope is distinct from old.owner_scope
     or new.institution_id is distinct from old.institution_id then
    raise exception using errcode = 'P0001', message = 'RESOURCE_OWNER_IMMUTABLE';
  end if;
  return new;
end;
$$;


--
-- Name: recompute_web_scrape_job(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.recompute_web_scrape_job(p_job_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_job public.web_scrape_jobs%rowtype;
  v_discovered bigint;
  v_acquired bigint;
  v_failed bigint;
  v_needs_review bigint;
  v_indexing bigint;
  v_indexed bigint;
  v_rejected bigint;
  v_unreviewed bigint;
  v_new_state public.web_scrape_job_state;
begin
  select * into v_job
  from public.web_scrape_jobs
  where id = p_job_id
  for update;
  if v_job.id is null then return; end if;

  select
    count(*) filter (where result_kind = 'discovery'),
    count(*) filter (where result_kind = 'content'),
    count(*) filter (where state = 'failed'),
    count(*) filter (where state = 'needs_review'),
    count(*) filter (where state = 'indexing'),
    count(*) filter (where state = 'indexed'),
    count(*) filter (where state = 'rejected'),
    count(*) filter (
      where result_kind = 'content'
        and state not in ('indexed', 'rejected', 'failed')
    )
  into v_discovered, v_acquired, v_failed, v_needs_review,
       v_indexing, v_indexed, v_rejected, v_unreviewed
  from public.web_scrape_item_revisions
  where job_id = p_job_id;

  if v_job.state in ('cancelled', 'completed') then
    v_new_state := v_job.state;
  elsif v_needs_review > 0 then
    v_new_state := 'needs_review';
  elsif v_indexing > 0 then
    v_new_state := 'indexing';
  elsif v_indexed > 0 and v_unreviewed = 0 then
    v_new_state := 'purging';
  elsif v_failed > 0 and v_unreviewed = 0 then
    v_new_state := 'failed';
  else
    v_new_state := case when v_job.state = 'retrying' then 'retrying' else 'queued' end;
  end if;

  update public.web_scrape_jobs
  set counts = jsonb_build_object(
        'discovered', v_discovered,
        'acquired', v_acquired,
        'failed', v_failed,
        'needsReview', v_needs_review,
        'indexing', v_indexing,
        'indexed', v_indexed,
        'rejected', v_rejected
      ),
      state = v_new_state,
      state_changed_at = case when state <> v_new_state then now() else state_changed_at end,
      terminal_at = case
        when v_new_state = 'failed' then coalesce(v_job.terminal_at, now())
        when v_new_state in ('queued', 'retrying', 'needs_review', 'indexing', 'purging') then null
        else v_job.terminal_at
      end,
      updated_at = now()
  where id = p_job_id;
end;
$$;


--
-- Name: record_global_knowledge_audit(uuid, text, text, text, text, text, uuid, text, jsonb); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.record_global_knowledge_audit(p_actor_id uuid, p_action text, p_object_type text, p_object_id text, p_result text, p_portal text, p_context_institution_id uuid, p_context_institution_slug text, p_safe_metadata jsonb DEFAULT '{}'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  safe_metadata jsonb := jsonb_build_object(
    'owner_scope', 'platform',
    'portal', p_portal
  );
begin
  if p_portal = 'workspace' then
    safe_metadata := safe_metadata || jsonb_build_object(
      'context_institution_id', p_context_institution_id,
      'context_institution_slug', p_context_institution_slug
    );
  end if;
  if jsonb_typeof(p_safe_metadata) = 'object' then
    safe_metadata := safe_metadata || (
      select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
      from jsonb_each(p_safe_metadata)
      where key in ('status', 'revision_id', 'job_id', 'source_id', 'operation', 'state', 'revision_number', 'content_checksum')
    );
  end if;
  insert into public.audit_events (
    institution_id, actor_id, action, object_type, object_id, result, metadata
  ) values (
    null, p_actor_id, p_action, p_object_type, p_object_id, p_result, safe_metadata
  );
end;
$$;


--
-- Name: record_web_scrape_mutation_request(uuid, uuid, text, uuid, uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.record_web_scrape_mutation_request(p_actor_id uuid, p_space_id uuid, p_operation text, p_job_id uuid, p_key uuid, p_checksum text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into public.web_scrape_idempotency_keys (
    actor_id, operation, idempotency_key, request_checksum,
    resource_id, knowledge_space_id
  ) values (
    p_actor_id, p_operation, p_key, p_checksum, p_job_id, p_space_id
  );
$$;


--
-- Name: reject_agent_version_mutation(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.reject_agent_version_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'DELETE' and not exists (
    select 1
    from public.agents agent
    where agent.id = old.agent_id
      and agent.institution_id = old.institution_id
  ) then
    return old;
  end if;

  raise exception using errcode = '55000', message = 'IMMUTABLE_ROW';
end;
$$;


--
-- Name: reject_mutation(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.reject_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  raise exception using errcode = '55000', message = 'IMMUTABLE_ROW';
end;
$$;


--
-- Name: resolve_management_owner(uuid, text, uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.resolve_management_owner(p_actor_id uuid, p_portal text, p_context_institution_id uuid, p_context_institution_slug text) RETURNS public.knowledge_spaces
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_space public.knowledge_spaces%rowtype;
begin
  if p_actor_id is null or p_portal is null then
    raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
  end if;

  if p_portal = 'platform' then
    if not exists (
      select 1
      from public.profiles p
      where p.id = p_actor_id
        and p.global_role = 'platform_admin'::public.platform_role
        and p.disabled_at is null
    ) then
      raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
    end if;

    -- A null target means the seeded Platform owner. A non-null target is a
    -- cross-owner create and must identify the same active institution by both
    -- id and slug.
    if p_context_institution_id is null and p_context_institution_slug is null then
      select * into v_space
      from public.knowledge_spaces
      where owner_scope = 'platform' and institution_id is null
      for update;
      if v_space.id is null then
        raise exception 'PLATFORM_KNOWLEDGE_SPACE_NOT_FOUND';
      end if;
      return v_space;
    end if;

    if p_context_institution_id is null
       or p_context_institution_slug is null
       or not exists (
         select 1
         from public.institutions i
         where i.id = p_context_institution_id
           and i.status = 'active'::public.institution_status
           and i.slug::text = p_context_institution_slug
       ) then
      raise exception using errcode = '42501', message = 'MANAGEMENT_OWNER_UNAUTHORIZED';
    end if;

    select * into v_space
    from public.knowledge_spaces
    where owner_scope = 'institution'
      and institution_id = p_context_institution_id
    for update;

    if v_space.id is null then
      insert into public.knowledge_spaces (owner_scope, institution_id)
      values ('institution', p_context_institution_id)
      returning * into v_space;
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

  select * into v_space
  from public.knowledge_spaces
  where owner_scope = 'institution'
    and institution_id = p_context_institution_id
  for update;

  if v_space.id is null then
    insert into public.knowledge_spaces (owner_scope, institution_id)
    values ('institution', p_context_institution_id)
    returning * into v_space;
  end if;
  return v_space;
exception
  when unique_violation then
    select * into v_space
    from public.knowledge_spaces
    where owner_scope = 'institution'
      and institution_id = p_context_institution_id;
    if v_space.id is null then raise; end if;
    return v_space;
end;
$$;


--
-- Name: rls_is_platform_admin(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.rls_is_platform_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (
    select 1
    from public.profiles profile
    where profile.id = (select auth.uid())
      and profile.global_role = 'platform_admin'
      and profile.disabled_at is null
  );
$$;


--
-- Name: sanitize_resource_metadata(jsonb); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.sanitize_resource_metadata(p_metadata jsonb) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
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
$$;


--
-- Name: seed_skill_creator_workflow(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.seed_skill_creator_workflow() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_actor_id uuid;
  v_skill_id uuid;
  v_package_id uuid;
  v_revision_id constant uuid := '00000000-0000-4000-8000-0000000000d5';
  v_file_id constant uuid := '00000000-0000-4000-8000-0000000000d6';
  v_name constant text := 'system-internal-skill-creator-workflow-20260816';
  v_description constant text := 'Controls the Skill Creator quality loop and admin-friendly handoff.';
  v_instructions constant text := $workflow$
You coordinate creation and revision of one Agent Skill package for the admin.

Use only the fixed tools exposed by the application: ask_admin, exec_shell,
search_knowledge, call_read_only_mcp, define_test_cases, run_validation,
run_behavioral_evaluation, and report_ready. Never save, publish, archive,
restore, duplicate, or delete a Skill, and never request credentials or hidden
reasoning.

Work in an unbounded quality loop. After each promoted edit, define the current
behavioral cases, run validation, and run isolated behavioral evaluation against
the baseline. If validation or a case fails, repair the package with exec_shell
and repeat. Keep going across automatic continuation boundaries until every
current case passes and the server has fresh evidence. Call report_ready only
after the server gates pass; its summary is for a nontechnical admin and must
not include tool JSON.
$workflow$;
  v_markdown text;
  v_bytes bytea;
  v_file_checksum text;
  v_root_checksum text;
  v_exists boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('skill_creator_workflow', 0));

  select skill.id, skill.package_id
    into v_skill_id, v_package_id
  from public.skills skill
  where skill.system_role = 'skill_creator_workflow'
    and skill.owner_scope = 'platform'
    and skill.institution_id is null
  for update;

  select profile.id into v_actor_id
  from public.profiles profile
  where profile.global_role = 'platform_admin'
    and profile.disabled_at is null
  order by profile.created_at, profile.id
  limit 1;

  if v_actor_id is null or v_package_id is null then
    return;
  end if;

  v_markdown := format(E'---\nname: %s\ndescription: %s\n---\n%s\n', v_name, v_description, v_instructions);
  v_bytes := pg_catalog.convert_to(v_markdown, 'UTF8');
  v_file_checksum := encode(extensions.digest(v_bytes, 'sha256'), 'hex');
  v_root_checksum := encode(extensions.digest(
    pg_catalog.convert_to('SKILL.md', 'UTF8') || decode('00', 'hex')
      || pg_catalog.convert_to(v_file_checksum, 'UTF8') || decode('00', 'hex')
      || pg_catalog.convert_to(octet_length(v_bytes)::text, 'UTF8')
      || pg_catalog.convert_to(E'\n', 'UTF8'), 'sha256'), 'hex');

  select exists (
    select 1 from public.skill_package_revisions revision
    where revision.id = v_revision_id and revision.package_id = v_package_id
  ) into v_exists;

  if not v_exists then
    insert into public.skill_package_revisions (
      id, institution_id, package_id, source, root_checksum, entrypoint,
      spec_flavor, validation_status, warnings, model_name, created_by
    ) values (
      v_revision_id, null, v_package_id, 'migration', v_root_checksum,
      'SKILL.md', 'generic', 'valid', '[]'::jsonb, null, v_actor_id
    );

    insert into public.skill_package_files (
      id, institution_id, revision_id, path, storage_key, mime_type,
      byte_size, checksum, is_text
    ) values (
      v_file_id, null, v_revision_id, 'SKILL.md',
      'inline+base64:' || replace(encode(v_bytes, 'base64'), E'\n', ''),
      'text/markdown', octet_length(v_bytes), v_file_checksum, true
    );
  end if;

  update public.skill_packages
    set active_revision_id = v_revision_id, updated_by = v_actor_id, updated_at = now()
  where id = v_package_id;

  update public.skills
    set package_revision_id = v_revision_id,
        package_root_checksum = v_root_checksum,
        name = v_name,
        description = v_description,
        instructions = v_instructions,
        publication_status = 'published',
        archived_at = null,
        updated_at = now()
  where id = v_skill_id;

  if not v_exists then
    insert into public.audit_events (
      institution_id, actor_id, action, object_type, object_id, result, metadata
    ) values (
      null, v_actor_id, 'skill.creator_quality_loop_revision_forced', 'skill',
      v_skill_id::text, 'success',
      jsonb_build_object('system_role', 'skill_creator_workflow', 'revision_id', v_revision_id)
    );
  end if;
end;
$_$;


--
-- Name: seed_skill_creator_workflow_after_profile(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.seed_skill_creator_workflow_after_profile() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.global_role = 'platform_admin' and new.disabled_at is null then
    perform private.seed_skill_creator_workflow();
  end if;
  return new;
end;
$$;


--
-- Name: set_knowledge_cutover_state(text, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.set_knowledge_cutover_state(p_mode text, p_checkpoint text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'KNOWLEDGE_CUTOVER_SERVICE_ROLE_REQUIRED';
  end if;
  if p_mode not in ('active', 'maintenance')
     or p_checkpoint is null
     or char_length(trim(p_checkpoint)) not between 1 and 120 then
    raise exception 'KNOWLEDGE_CUTOVER_STATE_INVALID';
  end if;

  update public.knowledge_cutover_state
  set mode = p_mode, checkpoint = p_checkpoint, updated_at = now()
  where id = 'global';
end;
$$;


--
-- Name: storage_object_belongs_to_owner(text, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.storage_object_belongs_to_owner(p_bucket text, p_name text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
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


--
-- PostgreSQL database dump complete
--


CREATE TRIGGER agent_versions_reject_mutation BEFORE DELETE OR UPDATE ON public.agent_versions FOR EACH ROW EXECUTE FUNCTION private.reject_agent_version_mutation();


--
-- Name: audit_events audit_events_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_events_immutable BEFORE DELETE OR UPDATE ON public.audit_events FOR EACH ROW EXECUTE FUNCTION private.prevent_audit_event_mutation();


--
-- Name: institution_members institution_members_exclusive_role; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER institution_members_exclusive_role BEFORE INSERT OR UPDATE OF user_id ON public.institution_members FOR EACH ROW EXECUTE FUNCTION private.enforce_exclusive_admin_role();


--
-- Name: institutions institutions_slug_update_mcp_tools; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER institutions_slug_update_mcp_tools AFTER UPDATE OF slug ON public.institutions FOR EACH ROW EXECUTE FUNCTION public.recompute_mcp_tool_qualified_names();


--
-- Name: knowledge_spaces knowledge_spaces_owner_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER knowledge_spaces_owner_immutable BEFORE UPDATE OF owner_scope, institution_id ON public.knowledge_spaces FOR EACH ROW EXECUTE FUNCTION private.prevent_resource_owner_change();


--
-- Name: mcp_connections mcp_connections_owner_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mcp_connections_owner_immutable BEFORE UPDATE OF owner_scope, institution_id ON public.mcp_connections FOR EACH ROW EXECUTE FUNCTION private.prevent_resource_owner_change();


--
-- Name: mcp_tools mcp_tools_connection_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER mcp_tools_connection_immutable BEFORE UPDATE ON public.mcp_tools FOR EACH ROW EXECUTE FUNCTION public.reject_mcp_tool_connection_move();


--
-- Name: profiles profiles_exclusive_role; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER profiles_exclusive_role BEFORE UPDATE OF global_role ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.enforce_exclusive_admin_role();


--
-- Name: profiles profiles_seed_skill_creator_workflow; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER profiles_seed_skill_creator_workflow AFTER INSERT OR UPDATE OF global_role, disabled_at ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.seed_skill_creator_workflow_after_profile();


--
-- Name: skill_package_cleanup_jobs skill_package_cleanup_jobs_owner_derived; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skill_package_cleanup_jobs_owner_derived BEFORE INSERT OR UPDATE OF skill_id, institution_id ON public.skill_package_cleanup_jobs FOR EACH ROW EXECUTE FUNCTION private.derive_skill_child_owner();


--
-- Name: skill_package_files skill_package_files_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skill_package_files_immutable BEFORE UPDATE ON public.skill_package_files FOR EACH ROW EXECUTE FUNCTION public.reject_skill_package_update();


--
-- Name: skill_package_files skill_package_files_owner_derived; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skill_package_files_owner_derived BEFORE INSERT OR UPDATE OF revision_id, institution_id ON public.skill_package_files FOR EACH ROW EXECUTE FUNCTION private.derive_skill_child_owner();


--
-- Name: skill_package_revisions skill_package_revisions_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skill_package_revisions_immutable BEFORE UPDATE ON public.skill_package_revisions FOR EACH ROW EXECUTE FUNCTION public.reject_skill_package_update();


--
-- Name: skill_package_revisions skill_package_revisions_owner_derived; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skill_package_revisions_owner_derived BEFORE INSERT OR UPDATE OF package_id, institution_id ON public.skill_package_revisions FOR EACH ROW EXECUTE FUNCTION private.derive_skill_child_owner();


--
-- Name: skill_packages skill_packages_owner_derived; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skill_packages_owner_derived BEFORE INSERT OR UPDATE OF skill_id, institution_id ON public.skill_packages FOR EACH ROW EXECUTE FUNCTION private.derive_skill_child_owner();


--
-- Name: skills skills_owner_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER skills_owner_immutable BEFORE UPDATE OF owner_scope, institution_id ON public.skills FOR EACH ROW EXECUTE FUNCTION private.prevent_resource_owner_change();


--
-- Name: web_scrape_item_revisions web_scrape_auto_publish_after_index; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER web_scrape_auto_publish_after_index AFTER UPDATE OF state ON public.web_scrape_item_revisions FOR EACH ROW EXECUTE FUNCTION private.enqueue_web_scrape_auto_publication();


--
-- Name: agent_attachment_actions agent_attachment_actions_attachment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_actions
    ADD CONSTRAINT agent_attachment_actions_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES public.agent_attachments(id) ON DELETE CASCADE;


--
-- Name: agent_attachment_artifacts agent_attachment_artifacts_attachment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_artifacts
    ADD CONSTRAINT agent_attachment_artifacts_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES public.agent_attachments(id) ON DELETE CASCADE;


--
-- Name: agent_attachment_deliveries agent_attachment_deliveries_attachment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_deliveries
    ADD CONSTRAINT agent_attachment_deliveries_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES public.agent_attachments(id) ON DELETE CASCADE;


--
-- Name: agent_attachment_jobs agent_attachment_jobs_attachment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_jobs
    ADD CONSTRAINT agent_attachment_jobs_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES public.agent_attachments(id) ON DELETE CASCADE;


--
-- Name: agent_attachment_links agent_attachment_links_attachment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_links
    ADD CONSTRAINT agent_attachment_links_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES public.agent_attachments(id) ON DELETE CASCADE;


--
-- Name: agent_attachment_links agent_attachment_links_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_links
    ADD CONSTRAINT agent_attachment_links_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.agent_conversations(id) ON DELETE CASCADE;


--
-- Name: agent_attachment_links agent_attachment_links_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachment_links
    ADD CONSTRAINT agent_attachment_links_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.agent_messages(id);


--
-- Name: agent_attachments agent_attachments_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_attachments
    ADD CONSTRAINT agent_attachments_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.agent_conversations(id) ON DELETE CASCADE;


--
-- Name: agent_conversations agent_conversations_agent_version_id_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_conversations
    ADD CONSTRAINT agent_conversations_agent_version_id_institution_id_fkey FOREIGN KEY (agent_version_id, institution_id) REFERENCES public.agent_versions(id, institution_id);


--
-- Name: agent_conversations agent_conversations_global_agent_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_conversations
    ADD CONSTRAINT agent_conversations_global_agent_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: agent_conversations agent_conversations_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_conversations
    ADD CONSTRAINT agent_conversations_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: agent_events agent_events_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_events
    ADD CONSTRAINT agent_events_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.agent_conversations(id) ON DELETE CASCADE;


--
-- Name: agent_messages agent_messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_messages
    ADD CONSTRAINT agent_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.agent_conversations(id) ON DELETE CASCADE;


--
-- Name: agent_turns agent_turns_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_turns
    ADD CONSTRAINT agent_turns_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.agent_conversations(id) ON DELETE CASCADE;


--
-- Name: agent_turns agent_turns_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_turns
    ADD CONSTRAINT agent_turns_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.agent_messages(id);


--
-- Name: agent_versions agent_versions_global_agent_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_global_agent_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: agent_versions agent_versions_published_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_versions
    ADD CONSTRAINT agent_versions_published_by_fkey FOREIGN KEY (published_by) REFERENCES public.profiles(id);


--
-- Name: agent_workflow_snapshots agent_workflow_snapshots_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agent_workflow_snapshots
    ADD CONSTRAINT agent_workflow_snapshots_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.agent_conversations(id) ON DELETE CASCADE;


--
-- Name: agents agents_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: agents agents_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: agents agents_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.agents
    ADD CONSTRAINT agents_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id);


--
-- Name: audit_events audit_events_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id);


--
-- Name: audit_events audit_events_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE RESTRICT;


--
-- Name: institution_members institution_members_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institution_members
    ADD CONSTRAINT institution_members_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: institution_members institution_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institution_members
    ADD CONSTRAINT institution_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: institutions institutions_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutions
    ADD CONSTRAINT institutions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: invitations invitations_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES public.profiles(id);


--
-- Name: invitations invitations_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: invitations invitations_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES public.profiles(id);


--
-- Name: knowledge_chunks knowledge_chunks_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_chunks
    ADD CONSTRAINT knowledge_chunks_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_chunks knowledge_chunks_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_chunks
    ADD CONSTRAINT knowledge_chunks_revision_space_fkey FOREIGN KEY (revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_chunks knowledge_chunks_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_chunks
    ADD CONSTRAINT knowledge_chunks_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_parse_drafts knowledge_drafts_batch_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_drafts_batch_space_fkey FOREIGN KEY (batch_id, knowledge_space_id) REFERENCES public.knowledge_upload_batches(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_parse_drafts knowledge_drafts_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_drafts_revision_space_fkey FOREIGN KEY (revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_parse_drafts knowledge_drafts_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_drafts_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_indexed_documents knowledge_indexed_documents_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_documents_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_indexed_documents knowledge_indexed_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_revision_space_fkey FOREIGN KEY (revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_indexed_documents knowledge_indexed_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_indexed_documents
    ADD CONSTRAINT knowledge_indexed_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_jobs knowledge_jobs_draft_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_draft_space_fkey FOREIGN KEY (draft_id, knowledge_space_id) REFERENCES public.knowledge_parse_drafts(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_jobs knowledge_jobs_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_jobs knowledge_jobs_mapping_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_mapping_space_fkey FOREIGN KEY (mapping_id, knowledge_space_id) REFERENCES public.lightrag_document_mappings(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_jobs knowledge_jobs_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_revision_space_fkey FOREIGN KEY (revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_jobs knowledge_jobs_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_jobs
    ADD CONSTRAINT knowledge_jobs_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_parse_drafts knowledge_parse_drafts_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_parse_drafts
    ADD CONSTRAINT knowledge_parse_drafts_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_publication_jobs knowledge_publication_jobs_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_publication_jobs
    ADD CONSTRAINT knowledge_publication_jobs_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_publication_jobs knowledge_publication_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_publication_jobs
    ADD CONSTRAINT knowledge_publication_revision_space_fkey FOREIGN KEY (revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: knowledge_publication_jobs knowledge_publication_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_publication_jobs
    ADD CONSTRAINT knowledge_publication_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_source_revisions knowledge_revisions_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_revisions_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: knowledge_source_revisions knowledge_source_revisions_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_source_revisions
    ADD CONSTRAINT knowledge_source_revisions_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_sources knowledge_sources_active_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_sources
    ADD CONSTRAINT knowledge_sources_active_revision_space_fkey FOREIGN KEY (active_revision_id, id) REFERENCES public.knowledge_source_revisions(id, source_id);


--
-- Name: knowledge_sources knowledge_sources_indexed_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_sources
    ADD CONSTRAINT knowledge_sources_indexed_revision_space_fkey FOREIGN KEY (indexed_revision_id, id) REFERENCES public.knowledge_source_revisions(id, source_id);


--
-- Name: knowledge_sources knowledge_sources_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_sources
    ADD CONSTRAINT knowledge_sources_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: knowledge_sources knowledge_sources_latest_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_sources
    ADD CONSTRAINT knowledge_sources_latest_revision_space_fkey FOREIGN KEY (latest_revision_id, id) REFERENCES public.knowledge_source_revisions(id, source_id);


--
-- Name: knowledge_spaces knowledge_spaces_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_spaces
    ADD CONSTRAINT knowledge_spaces_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE RESTRICT;


--
-- Name: knowledge_upload_batches knowledge_upload_batches_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.knowledge_upload_batches
    ADD CONSTRAINT knowledge_upload_batches_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: lightrag_document_mappings lightrag_document_mappings_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_document_mappings
    ADD CONSTRAINT lightrag_document_mappings_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: lightrag_document_mappings lightrag_mappings_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_document_mappings
    ADD CONSTRAINT lightrag_mappings_revision_space_fkey FOREIGN KEY (revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: lightrag_document_mappings lightrag_mappings_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_document_mappings
    ADD CONSTRAINT lightrag_mappings_source_space_fkey FOREIGN KEY (source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: lightrag_reindex_campaign_items lightrag_reindex_campaign_items_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaign_items
    ADD CONSTRAINT lightrag_reindex_campaign_items_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: lightrag_reindex_campaigns lightrag_reindex_campaigns_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaigns
    ADD CONSTRAINT lightrag_reindex_campaigns_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: lightrag_reindex_campaign_items lightrag_reindex_items_campaign_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lightrag_reindex_campaign_items
    ADD CONSTRAINT lightrag_reindex_items_campaign_space_fkey FOREIGN KEY (campaign_id, knowledge_space_id) REFERENCES public.lightrag_reindex_campaigns(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: mcp_connections mcp_connections_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_connections
    ADD CONSTRAINT mcp_connections_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: mcp_connections mcp_connections_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_connections
    ADD CONSTRAINT mcp_connections_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: mcp_document_policy_mappings mcp_document_policy_mappings_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_document_policy_mappings
    ADD CONSTRAINT mcp_document_policy_mappings_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: mcp_document_policy_mappings mcp_document_policy_mappings_tool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_document_policy_mappings
    ADD CONSTRAINT mcp_document_policy_mappings_tool_id_fkey FOREIGN KEY (tool_id) REFERENCES public.mcp_tools(id) ON DELETE CASCADE;


--
-- Name: mcp_mutation_idempotency mcp_mutation_idempotency_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_mutation_idempotency
    ADD CONSTRAINT mcp_mutation_idempotency_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: mcp_mutation_idempotency mcp_mutation_idempotency_tool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_mutation_idempotency
    ADD CONSTRAINT mcp_mutation_idempotency_tool_id_fkey FOREIGN KEY (tool_id) REFERENCES public.mcp_tools(id) ON DELETE CASCADE;


--
-- Name: mcp_tool_access_policies mcp_tool_access_policies_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_access_policies
    ADD CONSTRAINT mcp_tool_access_policies_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: mcp_tool_access_policies mcp_tool_access_policies_tool_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tool_access_policies
    ADD CONSTRAINT mcp_tool_access_policies_tool_id_fkey FOREIGN KEY (tool_id) REFERENCES public.mcp_tools(id) ON DELETE CASCADE;


--
-- Name: mcp_tools mcp_tools_connection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_tools
    ADD CONSTRAINT mcp_tools_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.mcp_connections(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: skill_fields skill_fields_skill_id_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_fields
    ADD CONSTRAINT skill_fields_skill_id_institution_id_fkey FOREIGN KEY (skill_id, institution_id) REFERENCES public.skills(id, institution_id) ON DELETE CASCADE;


--
-- Name: skill_package_cleanup_jobs skill_package_cleanup_jobs_actor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_cleanup_jobs
    ADD CONSTRAINT skill_package_cleanup_jobs_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id);


--
-- Name: skill_package_cleanup_jobs skill_package_cleanup_jobs_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_cleanup_jobs
    ADD CONSTRAINT skill_package_cleanup_jobs_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: skill_package_files skill_package_files_revision_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_files
    ADD CONSTRAINT skill_package_files_revision_id_fkey FOREIGN KEY (revision_id) REFERENCES public.skill_package_revisions(id) ON DELETE CASCADE;


--
-- Name: skill_package_revisions skill_package_revisions_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_revisions
    ADD CONSTRAINT skill_package_revisions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: skill_package_revisions skill_package_revisions_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_package_revisions
    ADD CONSTRAINT skill_package_revisions_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.skill_packages(id) ON DELETE CASCADE;


--
-- Name: skill_packages skill_packages_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);


--
-- Name: skill_packages skill_packages_global_agent_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_global_agent_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: skill_packages skill_packages_institution_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_institution_id_fkey FOREIGN KEY (institution_id) REFERENCES public.institutions(id) ON DELETE CASCADE;


--
-- Name: skill_packages skill_packages_skill_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_skill_id_fkey FOREIGN KEY (skill_id) REFERENCES public.skills(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;


--
-- Name: skill_packages skill_packages_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skill_packages
    ADD CONSTRAINT skill_packages_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id);


--
-- Name: skills skills_global_agent_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_global_agent_fkey FOREIGN KEY (agent_id) REFERENCES public.agents(id) ON DELETE CASCADE;


--
-- Name: skills skills_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.skill_packages(id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: skills skills_package_revision_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_package_revision_id_fkey FOREIGN KEY (package_revision_id) REFERENCES public.skill_package_revisions(id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: web_scrape_result_artifacts web_scrape_artifacts_result_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_result_artifacts
    ADD CONSTRAINT web_scrape_artifacts_result_space_fkey FOREIGN KEY (result_id, knowledge_space_id) REFERENCES public.web_scrape_item_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: web_scrape_idempotency_keys web_scrape_idempotency_keys_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_idempotency_keys
    ADD CONSTRAINT web_scrape_idempotency_keys_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_item_revisions web_scrape_item_revisions_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_item_revisions_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_items web_scrape_items_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_items
    ADD CONSTRAINT web_scrape_items_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_items web_scrape_items_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_items
    ADD CONSTRAINT web_scrape_items_revision_space_fkey FOREIGN KEY (active_scrape_revision_id, knowledge_space_id) REFERENCES public.web_scrape_item_revisions(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_items web_scrape_items_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_items
    ADD CONSTRAINT web_scrape_items_source_space_fkey FOREIGN KEY (knowledge_source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_jobs web_scrape_jobs_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_jobs
    ADD CONSTRAINT web_scrape_jobs_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_map_selections web_scrape_map_selections_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_map_selections
    ADD CONSTRAINT web_scrape_map_selections_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_result_artifacts web_scrape_result_artifacts_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_result_artifacts
    ADD CONSTRAINT web_scrape_result_artifacts_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_item_revisions web_scrape_revisions_attempt_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_revisions_attempt_space_fkey FOREIGN KEY (attempt_id, knowledge_space_id) REFERENCES public.web_scrape_runs(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: web_scrape_item_revisions web_scrape_revisions_item_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_revisions_item_space_fkey FOREIGN KEY (item_id, knowledge_space_id) REFERENCES public.web_scrape_items(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: web_scrape_item_revisions web_scrape_revisions_job_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_revisions_job_space_fkey FOREIGN KEY (job_id, knowledge_space_id) REFERENCES public.web_scrape_jobs(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: web_scrape_item_revisions web_scrape_revisions_promoted_revision_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_revisions_promoted_revision_space_fkey FOREIGN KEY (promoted_revision_id, knowledge_space_id) REFERENCES public.knowledge_source_revisions(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_item_revisions web_scrape_revisions_run_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_revisions_run_space_fkey FOREIGN KEY (run_id, knowledge_space_id) REFERENCES public.web_scrape_runs(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_item_revisions web_scrape_revisions_source_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_item_revisions
    ADD CONSTRAINT web_scrape_revisions_source_space_fkey FOREIGN KEY (knowledge_source_id, knowledge_space_id) REFERENCES public.knowledge_sources(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_runs web_scrape_runs_job_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_runs
    ADD CONSTRAINT web_scrape_runs_job_space_fkey FOREIGN KEY (job_id, knowledge_space_id) REFERENCES public.web_scrape_jobs(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: web_scrape_runs web_scrape_runs_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_runs
    ADD CONSTRAINT web_scrape_runs_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: web_scrape_runs web_scrape_runs_parent_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_runs
    ADD CONSTRAINT web_scrape_runs_parent_space_fkey FOREIGN KEY (parent_run_id, knowledge_space_id) REFERENCES public.web_scrape_runs(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_map_selections web_scrape_selections_job_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_map_selections
    ADD CONSTRAINT web_scrape_selections_job_space_fkey FOREIGN KEY (created_job_id, knowledge_space_id) REFERENCES public.web_scrape_jobs(id, knowledge_space_id) ON DELETE RESTRICT;


--
-- Name: web_scrape_map_selections web_scrape_selections_parent_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_map_selections
    ADD CONSTRAINT web_scrape_selections_parent_space_fkey FOREIGN KEY (parent_result_id, knowledge_space_id) REFERENCES public.web_scrape_item_revisions(id, knowledge_space_id) ON DELETE CASCADE;


--
-- Name: web_scrape_workers web_scrape_workers_knowledge_space_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.web_scrape_workers
    ADD CONSTRAINT web_scrape_workers_knowledge_space_fkey FOREIGN KEY (knowledge_space_id) REFERENCES public.knowledge_spaces(id) ON DELETE RESTRICT;


--
-- Name: agent_attachment_actions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_attachment_actions ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_attachment_artifacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_attachment_artifacts ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_attachment_deliveries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_attachment_deliveries ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_attachment_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_attachment_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_attachment_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_attachment_links ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_attachments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_attachments ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_events ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_rate_limits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_rate_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_turns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_turns ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_versions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_versions ENABLE ROW LEVEL SECURITY;

--
-- Name: agent_versions agent_versions_tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY agent_versions_tenant_select ON public.agent_versions FOR SELECT TO authenticated USING (( SELECT private.is_active_institution_member(agent_versions.institution_id) AS is_active_institution_member));


--
-- Name: agent_workflow_snapshots; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agent_workflow_snapshots ENABLE ROW LEVEL SECURITY;

--
-- Name: agents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;

--
-- Name: agents agents_tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY agents_tenant_select ON public.agents FOR SELECT TO authenticated USING (( SELECT private.is_active_institution_member(agents.institution_id) AS is_active_institution_member));


--
-- Name: audit_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_events audit_events_tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY audit_events_tenant_select ON public.audit_events FOR SELECT TO authenticated USING (( SELECT private.is_active_institution_member(audit_events.institution_id) AS is_active_institution_member));


--
-- Name: institution_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.institution_members ENABLE ROW LEVEL SECURITY;

--
-- Name: institutions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.institutions ENABLE ROW LEVEL SECURITY;

--
-- Name: institutions institutions_select_authorized; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY institutions_select_authorized ON public.institutions FOR SELECT TO authenticated USING ((( SELECT private.is_platform_admin() AS is_platform_admin) OR ( SELECT private.is_active_institution_member(institutions.id) AS is_active_institution_member)));


--
-- Name: invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: invitations invitations_select_platform; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitations_select_platform ON public.invitations FOR SELECT TO authenticated USING (( SELECT private.is_platform_admin() AS is_platform_admin));


--
-- Name: knowledge_chunks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_chunks ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_cutover_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_cutover_state ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_indexed_documents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_indexed_documents ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_parse_drafts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_parse_drafts ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_publication_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_publication_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_source_revisions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_source_revisions ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_sources; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_sources ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_spaces; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_spaces ENABLE ROW LEVEL SECURITY;

--
-- Name: knowledge_upload_batches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.knowledge_upload_batches ENABLE ROW LEVEL SECURITY;

--
-- Name: lightrag_document_mappings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lightrag_document_mappings ENABLE ROW LEVEL SECURITY;

--
-- Name: lightrag_reindex_campaign_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lightrag_reindex_campaign_items ENABLE ROW LEVEL SECURITY;

--
-- Name: lightrag_reindex_campaigns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lightrag_reindex_campaigns ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_connections; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mcp_connections ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_connections mcp_connections_institution_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mcp_connections_institution_select ON public.mcp_connections FOR SELECT TO authenticated USING (((owner_scope = 'institution'::public.skill_owner_scope) AND (institution_id IS NOT NULL) AND private.is_active_institution_member(institution_id)));


--
-- Name: mcp_connections mcp_connections_platform_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mcp_connections_platform_select ON public.mcp_connections FOR SELECT TO authenticated USING (((owner_scope = 'platform'::public.skill_owner_scope) AND private.rls_is_platform_admin()));


--
-- Name: mcp_document_policy_mappings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mcp_document_policy_mappings ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_mutation_idempotency; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mcp_mutation_idempotency ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_tool_access_policies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mcp_tool_access_policies ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_tools; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.mcp_tools ENABLE ROW LEVEL SECURITY;

--
-- Name: mcp_tools mcp_tools_institution_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mcp_tools_institution_select ON public.mcp_tools FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.mcp_connections connection
  WHERE ((connection.id = mcp_tools.connection_id) AND (connection.owner_scope = 'institution'::public.skill_owner_scope) AND (connection.institution_id IS NOT NULL) AND private.is_active_institution_member(connection.institution_id)))));


--
-- Name: mcp_tools mcp_tools_platform_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY mcp_tools_platform_select ON public.mcp_tools FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.mcp_connections connection
  WHERE ((connection.id = mcp_tools.connection_id) AND (connection.owner_scope = 'platform'::public.skill_owner_scope) AND private.rls_is_platform_admin()))));


--
-- Name: institution_members members_select_authorized; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY members_select_authorized ON public.institution_members FOR SELECT TO authenticated USING ((( SELECT private.is_platform_admin() AS is_platform_admin) OR ( SELECT private.is_active_institution_member(institution_members.institution_id) AS is_active_institution_member)));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_select_self_or_platform; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_select_self_or_platform ON public.profiles FOR SELECT TO authenticated USING (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_platform_admin() AS is_platform_admin)));


--
-- Name: profiles profiles_update_self; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE TO authenticated USING ((id = ( SELECT auth.uid() AS uid))) WITH CHECK ((id = ( SELECT auth.uid() AS uid)));


--
-- Name: skill_fields; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.skill_fields ENABLE ROW LEVEL SECURITY;

--
-- Name: skill_fields skill_fields_tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY skill_fields_tenant_select ON public.skill_fields FOR SELECT TO authenticated USING (( SELECT private.is_active_institution_member(skill_fields.institution_id) AS is_active_institution_member));


--
-- Name: skill_package_cleanup_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.skill_package_cleanup_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: skill_package_files; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.skill_package_files ENABLE ROW LEVEL SECURITY;

--
-- Name: skill_package_revisions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.skill_package_revisions ENABLE ROW LEVEL SECURITY;

--
-- Name: skill_packages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.skill_packages ENABLE ROW LEVEL SECURITY;

--
-- Name: skills; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;

--
-- Name: skills skills_tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY skills_tenant_select ON public.skills FOR SELECT TO authenticated USING (( SELECT private.is_active_institution_member(skills.institution_id) AS is_active_institution_member));


--
-- Name: web_scrape_idempotency_keys; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_idempotency_keys ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_item_revisions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_item_revisions ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_items ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_map_selections; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_map_selections ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_result_artifacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_result_artifacts ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: web_scrape_workers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.web_scrape_workers ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--



-- Restore the session search path for the migration runner.
select pg_catalog.set_config('search_path', 'public', false);
