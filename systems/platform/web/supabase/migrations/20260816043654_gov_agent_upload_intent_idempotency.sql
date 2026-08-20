alter table public.agent_attachments
  add column if not exists upload_intent_key text,
  add column if not exists upload_intent_request_hash text;

create unique index if not exists agent_attachments_upload_intent_key_idx
  on public.agent_attachments (conversation_id, upload_intent_key)
  where upload_intent_key is not null;

create index if not exists agent_attachments_uploading_intent_idx
  on public.agent_attachments (conversation_id, state, upload_intent_key)
  where state = 'uploading' and upload_intent_key is not null;;
