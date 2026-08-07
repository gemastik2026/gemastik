-- The owner-scoped create RPC briefly retained the full request envelope in
-- web_scrape_jobs.request_options. The worker contract stores only options.
update public.web_scrape_jobs
set request_options = request_options -> 'options',
    updated_at = now()
where jsonb_typeof(request_options) = 'object'
  and request_options ? 'operation'
  and request_options ? 'sourceUrl'
  and request_options ? 'options'
  and jsonb_typeof(request_options -> 'options') = 'object';

create or replace function public.create_web_scrape_job(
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
$body$;
