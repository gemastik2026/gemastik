-- Interactive service forms and partial drafts.
--
-- A draft is owned by the conversation binding, tied to one active service
-- revision and one platform operation. Column values live in their own table so
-- an autosave is a per-field change, while document references live in a
-- separate table keyed by `fieldKey`. The draft revision is independent from
-- the chat turn version and from the operation review version: autosave never
-- creates a message, calls the model, or starts a new turn.

alter table public.agent_attachments
  add column if not exists upload_purpose text not null default 'chat',
  add column if not exists form_field_key text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_attachments'::regclass
      and conname = 'agent_attachments_upload_purpose_check'
  ) then
    alter table public.agent_attachments
      add constraint agent_attachments_upload_purpose_check
      check (upload_purpose in ('chat', 'form_requirement'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agent_attachments'::regclass
      and conname = 'agent_attachments_form_field_key_check'
  ) then
    alter table public.agent_attachments
      add constraint agent_attachments_form_field_key_check
      check (form_field_key is null or char_length(form_field_key) between 1 and 80);
  end if;
end;
$$;

create index if not exists agent_attachments_form_purpose_idx
  on public.agent_attachments (conversation_id, upload_purpose, state);

create table if not exists public.agent_form_drafts (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null
    references public.agent_conversations(id) on delete cascade,
  binding_hash text not null,
  skill_id uuid not null,
  skill_revision_id uuid not null,
  connection_id uuid
    references public.mcp_connections(id) on delete set null,
  activation_version integer not null default 0,
  operation text not null,
  form_metadata jsonb not null default '{}'::jsonb,
  definition jsonb not null default '{}'::jsonb,
  status text not null default 'active',
  revision integer not null default 1,
  last_change_key text,
  last_change_hash text,
  operation_id uuid
    references public.agent_operations(id) on delete set null,
  frozen_at timestamp with time zone,
  expires_at timestamp with time zone not null,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint agent_form_drafts_binding_hash_check
    check (binding_hash ~ '^[a-f0-9]{64}$'),
  constraint agent_form_drafts_status_check
    check (status in ('active', 'submitted', 'closed', 'expired')),
  constraint agent_form_drafts_revision_check check (revision >= 1),
  constraint agent_form_drafts_activation_version_check check (activation_version >= 0),
  constraint agent_form_drafts_operation_check
    check (char_length(operation) between 1 and 120),
  constraint agent_form_drafts_metadata_check
    check (jsonb_typeof(form_metadata) = 'object' and jsonb_typeof(definition) = 'object'),
  constraint agent_form_drafts_change_key_check
    check (last_change_key is null or char_length(last_change_key) between 1 and 120)
);

create unique index if not exists agent_form_drafts_one_active
  on public.agent_form_drafts (conversation_id, skill_id)
  where status = 'active';

create index if not exists agent_form_drafts_conversation_idx
  on public.agent_form_drafts (conversation_id, updated_at desc);

create index if not exists agent_form_drafts_expiry_idx
  on public.agent_form_drafts (status, expires_at);

create table if not exists public.agent_form_draft_fields (
  draft_id uuid not null
    references public.agent_form_drafts(id) on delete cascade,
  field_key text not null,
  value jsonb,
  updated_at timestamp with time zone not null default now(),
  primary key (draft_id, field_key),
  constraint agent_form_draft_fields_key_check
    check (char_length(field_key) between 1 and 200)
);

create table if not exists public.agent_form_draft_documents (
  draft_id uuid not null
    references public.agent_form_drafts(id) on delete cascade,
  field_key text not null,
  attachment_id uuid not null
    references public.agent_attachments(id) on delete cascade,
  checksum text not null,
  display_name text not null,
  detected_mime text,
  byte_size bigint not null default 0,
  updated_at timestamp with time zone not null default now(),
  primary key (draft_id, field_key),
  constraint agent_form_draft_documents_key_check
    check (char_length(field_key) between 1 and 80),
  constraint agent_form_draft_documents_checksum_check
    check (checksum ~ '^[a-f0-9]{64}$'),
  constraint agent_form_draft_documents_byte_size_check check (byte_size >= 0)
);

create table if not exists public.agent_form_proposals (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null
    references public.agent_form_drafts(id) on delete cascade,
  base_revision integer not null,
  changes jsonb not null default '[]'::jsonb,
  reason text,
  source text not null default 'ai',
  status text not null default 'pending',
  verified boolean not null default false,
  created_by_turn uuid,
  expires_at timestamp with time zone not null,
  created_at timestamp with time zone not null default now(),
  constraint agent_form_proposals_base_revision_check check (base_revision >= 0),
  constraint agent_form_proposals_source_check
    check (source in ('ai', 'chat', 'identity_extraction')),
  constraint agent_form_proposals_status_check
    check (status in ('pending', 'applied', 'rejected', 'superseded')),
  constraint agent_form_proposals_changes_check
    check (jsonb_typeof(changes) = 'array' and jsonb_array_length(changes) between 1 and 20)
);

create index if not exists agent_form_proposals_pending_idx
  on public.agent_form_proposals (draft_id, created_at desc)
  where status = 'pending';

create table if not exists public.agent_form_document_consents (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null
    references public.agent_form_drafts(id) on delete cascade,
  field_key text not null,
  attachment_id uuid not null
    references public.agent_attachments(id) on delete cascade,
  purpose text not null,
  granted_at timestamp with time zone not null default now(),
  revoked_at timestamp with time zone,
  constraint agent_form_document_consents_key_check
    check (char_length(field_key) between 1 and 80),
  constraint agent_form_document_consents_purpose_check
    check (char_length(purpose) between 5 and 500),
  unique (draft_id, field_key, attachment_id)
);

create index if not exists agent_form_document_consents_live_idx
  on public.agent_form_document_consents (draft_id, field_key)
  where revoked_at is null;

-- Per-service pilot switches. A missing row falls back to the metadata default.
create table if not exists public.agent_service_form_settings (
  skill_id uuid primary key,
  forms_enabled boolean not null default true,
  ai_enabled boolean not null default true,
  mcp_apps_enabled boolean not null default true,
  updated_at timestamp with time zone not null default now()
);

create or replace function public.expire_agent_form_drafts()
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_count integer;
begin
  update public.agent_form_drafts
     set status = 'expired', updated_at = now()
   where status = 'active' and expires_at <= now();
  get diagnostics v_count = row_count;
  delete from public.agent_form_drafts
   where status in ('closed', 'expired')
     and updated_at < now() - interval '30 days';
  return v_count;
end;
$$;

create or replace function public.close_agent_form_drafts_for_service(
  p_conversation_id uuid,
  p_keep_skill_id uuid
) returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_count integer;
begin
  update public.agent_form_drafts
     set status = 'closed', updated_at = now()
   where conversation_id = p_conversation_id
     and status = 'active'
     and (p_keep_skill_id is null or skill_id <> p_keep_skill_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.open_agent_form_draft(
  p_conversation_id uuid,
  p_binding_hash text,
  p_definition jsonb,
  p_form_metadata jsonb,
  p_operation text,
  p_expires_in integer
) returns setof public.agent_form_drafts
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.agent_service_sessions%rowtype;
  v_conversation public.agent_conversations%rowtype;
  v_draft public.agent_form_drafts%rowtype;
  v_expires timestamp with time zone;
begin
  if p_definition is null or jsonb_typeof(p_definition) <> 'object'
     or p_form_metadata is null or jsonb_typeof(p_form_metadata) <> 'object'
     or p_operation is null or char_length(p_operation) < 1 or char_length(p_operation) > 120
     or p_expires_in is null or p_expires_in < 60 or p_expires_in > 86400 then
    raise exception 'FORM_DRAFT_INPUT_INVALID';
  end if;

  select * into v_conversation
    from public.agent_conversations
   where id = p_conversation_id and binding_hash = p_binding_hash
   for update;
  if v_conversation.id is null or v_conversation.session_status <> 'active'
     or v_conversation.expires_at <= now() then
    raise exception 'FORM_DRAFT_NOT_FOUND';
  end if;

  select * into v_session
    from public.agent_service_sessions
   where conversation_id = p_conversation_id
   for update;
  if v_session.active_skill_id is null or v_session.active_revision_id is null then
    raise exception 'FORM_SERVICE_NOT_ACTIVE';
  end if;

  perform public.expire_agent_form_drafts();

  select * into v_draft
    from public.agent_form_drafts
   where conversation_id = p_conversation_id
     and skill_id = v_session.active_skill_id
     and status = 'active'
   for update;

  v_expires := now() + make_interval(secs => p_expires_in);
  if v_draft.id is null then
    insert into public.agent_form_drafts (
      conversation_id, binding_hash, skill_id, skill_revision_id, connection_id,
      activation_version, operation, form_metadata, definition, expires_at
    )
    select p_conversation_id, p_binding_hash, v_session.active_skill_id,
           v_session.active_revision_id, v_session.active_connection_id,
           v_session.activation_version, p_operation,
           p_form_metadata, p_definition, v_expires
    returning * into v_draft;
  elsif v_draft.skill_revision_id <> v_session.active_revision_id
     or v_draft.activation_version <> v_session.activation_version
     or v_draft.connection_id is distinct from v_session.active_connection_id then
    update public.agent_form_drafts
       set status = 'closed', updated_at = now()
     where id = v_draft.id;
    insert into public.agent_form_drafts (
      conversation_id, binding_hash, skill_id, skill_revision_id, connection_id,
      activation_version, operation, form_metadata, definition, expires_at
    )
    select p_conversation_id, p_binding_hash, v_session.active_skill_id,
           v_session.active_revision_id, v_session.active_connection_id,
           v_session.activation_version, p_operation,
           p_form_metadata, p_definition, v_expires
    returning * into v_draft;
  else
    update public.agent_form_drafts
       set binding_hash = p_binding_hash,
           definition = p_definition,
           form_metadata = p_form_metadata,
           expires_at = v_expires,
           updated_at = now()
     where id = v_draft.id
     returning * into v_draft;
  end if;

  return next v_draft;
end;
$$;

create or replace function public.form_draft_definition_field(
  p_definition jsonb,
  p_field_key text
) returns jsonb
language sql
immutable
set search_path to ''
as $$
  select field
    from jsonb_array_elements(coalesce(p_definition->'fields', '[]'::jsonb)) field
   where field->>'path' = p_field_key
   limit 1;
$$;

create or replace function public.save_agent_form_draft(
  p_draft_id uuid,
  p_binding_hash text,
  p_base_revision integer,
  p_change_key text,
  p_change_hash text,
  p_changes jsonb,
  p_documents jsonb
) returns setof public.agent_form_drafts
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_draft public.agent_form_drafts%rowtype;
  v_session public.agent_service_sessions%rowtype;
  v_change jsonb;
  v_document jsonb;
  v_field_key text;
  v_attachment public.agent_attachments%rowtype;
begin
  if p_changes is null or jsonb_typeof(p_changes) <> 'array'
     or jsonb_array_length(p_changes) > 50
     or p_documents is null or jsonb_typeof(p_documents) <> 'array'
     or jsonb_array_length(p_documents) > 20 then
    raise exception 'FORM_DRAFT_INPUT_INVALID';
  end if;

  select * into v_draft
    from public.agent_form_drafts
   where id = p_draft_id and binding_hash = p_binding_hash
   for update;
  if v_draft.id is null then
    raise exception 'FORM_DRAFT_NOT_FOUND';
  end if;
  if v_draft.status <> 'active' or v_draft.expires_at <= now() then
    raise exception 'FORM_DRAFT_CLOSED';
  end if;
  if v_draft.frozen_at is not null then
    raise exception 'FORM_DRAFT_FROZEN';
  end if;

  select * into v_session
    from public.agent_service_sessions
   where conversation_id = v_draft.conversation_id;
  if v_session.active_skill_id is null
     or v_session.active_skill_id <> v_draft.skill_id
     or v_session.active_revision_id <> v_draft.skill_revision_id
     or v_session.activation_version <> v_draft.activation_version
     or v_session.active_connection_id is distinct from v_draft.connection_id then
    update public.agent_form_drafts
       set status = 'closed', updated_at = now()
     where id = v_draft.id;
    raise exception 'FORM_DRAFT_SERVICE_CHANGED';
  end if;

  -- Repeating the exact same save returns the same revision. Reusing a change
  -- key with different content is a conflict so a retry cannot silently apply
  -- different data.
  if p_change_key is not null and v_draft.last_change_key = p_change_key then
    if v_draft.last_change_hash is distinct from p_change_hash then
      raise exception 'FORM_DRAFT_IDEMPOTENCY_CONFLICT';
    end if;
    return next v_draft;
    return;
  end if;

  if p_base_revision is null or p_base_revision <> v_draft.revision then
    raise exception 'FORM_DRAFT_REVISION_CONFLICT';
  end if;

  for v_change in select value from jsonb_array_elements(p_changes) loop
    if jsonb_typeof(v_change) <> 'object' then
      raise exception 'FORM_DRAFT_INPUT_INVALID';
    end if;
    v_field_key := v_change->>'fieldKey';
    if v_field_key is null or char_length(v_field_key) < 1 or char_length(v_field_key) > 200 then
      raise exception 'FORM_DRAFT_INPUT_INVALID';
    end if;
    if public.form_draft_definition_field(v_draft.definition, v_field_key) is null then
      raise exception 'FORM_DRAFT_FIELD_UNKNOWN';
    end if;
    if v_change ? 'value' and v_change->'value' <> 'null'::jsonb then
      insert into public.agent_form_draft_fields (draft_id, field_key, value, updated_at)
      values (v_draft.id, v_field_key, v_change->'value', now())
      on conflict (draft_id, field_key) do update
        set value = excluded.value, updated_at = now();
    else
      delete from public.agent_form_draft_fields
       where draft_id = v_draft.id and field_key = v_field_key;
    end if;
  end loop;

  for v_document in select value from jsonb_array_elements(p_documents) loop
    if jsonb_typeof(v_document) <> 'object' then
      raise exception 'FORM_DRAFT_INPUT_INVALID';
    end if;
    v_field_key := v_document->>'fieldKey';
    if v_field_key is null or char_length(v_field_key) < 1 or char_length(v_field_key) > 80 then
      raise exception 'FORM_DRAFT_INPUT_INVALID';
    end if;
    if v_document->>'attachmentId' is null then
      delete from public.agent_form_draft_documents
       where draft_id = v_draft.id and field_key = v_field_key;
    else
      select * into v_attachment
        from public.agent_attachments
       where id = (v_document->>'attachmentId')::uuid
         and conversation_id = v_draft.conversation_id;
      if v_attachment.id is null
         or v_attachment.upload_purpose <> 'form_requirement'
         or v_attachment.form_field_key is distinct from v_field_key
         or v_attachment.state not in ('ready', 'attached_to_form')
         or v_attachment.expires_at <= now() then
        raise exception 'FORM_DOCUMENT_NOT_READY';
      end if;
      insert into public.agent_form_draft_documents (
        draft_id, field_key, attachment_id, checksum, display_name,
        detected_mime, byte_size, updated_at
      ) values (
        v_draft.id, v_field_key, v_attachment.id, v_attachment.checksum,
        v_attachment.display_name,
        coalesce(v_attachment.detected_mime, v_attachment.declared_mime),
        v_attachment.byte_size, now()
      )
      on conflict (draft_id, field_key) do update
        set attachment_id = excluded.attachment_id,
            checksum = excluded.checksum,
            display_name = excluded.display_name,
            detected_mime = excluded.detected_mime,
            byte_size = excluded.byte_size,
            updated_at = now();
    end if;
  end loop;

  -- Any change invalidates the previous review and confirmation. The next
  -- submission must use a fresh review bound to the new revision.
  update public.agent_operations
     set state = 'drafting',
         consent_id = null,
         consent_accepted_at = null,
         confirmation_id = null,
         review_version = review_version + 1,
         updated_at = now()
   where conversation_id = v_draft.conversation_id
     and (
       (v_draft.operation_id is not null and agent_operations.id = v_draft.operation_id)
       or agent_operations.operation = v_draft.operation
     )
     and state in ('drafting', 'awaiting_consent', 'awaiting_review', 'awaiting_confirmation');
  update public.agent_form_proposals
     set status = 'superseded'
   where draft_id = v_draft.id and status = 'pending';

  -- A pending review card belongs to the previous revision. Hide it from the
  -- conversation snapshot so a citizen cannot confirm a stale card after
  -- autosave.
  update public.agent_workflow_snapshots s
     set gate_state = jsonb_set(
           jsonb_set(
             jsonb_set(
               jsonb_set(s.gate_state, '{pendingPrompt}', 'null'::jsonb),
               '{consentId}', 'null'::jsonb
             ),
             '{confirmationId}', 'null'::jsonb
           ),
           '{operationId}', 'null'::jsonb
         ),
         updated_at = now()
   where s.conversation_id = v_draft.conversation_id
     and s.gate_state->'pendingPrompt' is not null
     and (
       (v_draft.operation_id is not null and s.gate_state->>'operationId' = v_draft.operation_id::text)
       or s.gate_state->>'operation' = v_draft.operation
     );

  update public.agent_form_drafts
     set revision = revision + 1,
         last_change_key = p_change_key,
         last_change_hash = p_change_hash,
         updated_at = now()
   where id = v_draft.id
   returning * into v_draft;

  return next v_draft;
end;
$$;

create or replace function public.attach_agent_form_draft_operation(
  p_draft_id uuid,
  p_binding_hash text,
  p_operation_id uuid,
  p_expected_revision integer
) returns public.agent_form_drafts
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_draft public.agent_form_drafts%rowtype;
begin
  select * into v_draft
    from public.agent_form_drafts
   where id = p_draft_id and binding_hash = p_binding_hash
   for update;
  if v_draft.id is null then raise exception 'FORM_DRAFT_NOT_FOUND'; end if;
  if v_draft.status <> 'active' or v_draft.frozen_at is not null then
    raise exception 'FORM_DRAFT_CLOSED';
  end if;
  if p_expected_revision <> v_draft.revision then
    raise exception 'FORM_DRAFT_REVISION_CONFLICT';
  end if;
  update public.agent_form_drafts
     set operation_id = p_operation_id, updated_at = now()
   where id = v_draft.id
   returning * into v_draft;
  return v_draft;
end;
$$;

-- Freeze the bound draft while the platform is dispatching the transaction,
-- and unfreeze only when the platform can safely allow another attempt.
create or replace function public.sync_agent_form_draft_submission()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.state = 'submitting' then
    update public.agent_form_drafts
       set frozen_at = coalesce(frozen_at, now()), updated_at = now()
     where operation_id = new.id and status = 'active';
  elsif new.state in ('failed', 'cancelled', 'drafting') then
    update public.agent_form_drafts
       set frozen_at = null, updated_at = now()
     where operation_id = new.id and status = 'active';
  elsif new.state = 'submitted' then
    update public.agent_form_drafts
       set status = 'submitted', updated_at = now()
     where operation_id = new.id and status = 'active';
  end if;
  return new;
end;
$$;

drop trigger if exists agent_operations_form_draft_submission on public.agent_operations;
create trigger agent_operations_form_draft_submission
after update of state on public.agent_operations
for each row execute function public.sync_agent_form_draft_submission();

-- Close drafts whose service revision or activation is no longer current.
create or replace function public.sync_agent_form_draft_service()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.agent_form_drafts
     set status = 'closed', updated_at = now()
   where conversation_id = new.conversation_id
     and status = 'active'
     and (
       new.active_skill_id is null
       or skill_id <> new.active_skill_id
       or skill_revision_id <> new.active_revision_id
       or activation_version <> new.activation_version
       or connection_id is distinct from new.active_connection_id
     );
  return new;
end;
$$;

drop trigger if exists agent_service_sessions_form_draft_sync on public.agent_service_sessions;
create trigger agent_service_sessions_form_draft_sync
after update of active_skill_id, active_revision_id, activation_version, active_connection_id
on public.agent_service_sessions
for each row execute function public.sync_agent_form_draft_service();
