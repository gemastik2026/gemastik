-- Knowledge generations, read leases, publication candidates and durable
-- citizen-service operations. Everything in this migration is additive so an
-- existing platform database keeps serving its current LightRAG workspace
-- until the knowledge worker publishes a verified successor.

CREATE TABLE public.knowledge_generations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    knowledge_space_id uuid NOT NULL,
    workspace_key text NOT NULL,
    base_generation_id uuid,
    state text DEFAULT 'building'::text NOT NULL,
    manifest_checksum text,
    verification jsonb,
    cleanup_lease_owner text,
    cleanup_lease_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    activated_at timestamp with time zone,
    superseded_at timestamp with time zone,
    cleaned_at timestamp with time zone,
    CONSTRAINT knowledge_generations_workspace_key_check CHECK (workspace_key ~ '^[a-f0-9]{64}$'::text),
    CONSTRAINT knowledge_generations_manifest_checksum_check CHECK ((manifest_checksum IS NULL) OR (manifest_checksum ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT knowledge_generations_state_check CHECK ((state = ANY (ARRAY[
      'building'::text, 'verifying'::text, 'active'::text, 'superseded'::text,
      'cleanup_pending'::text, 'cleaned'::text, 'failed'::text
    ]))),
    CONSTRAINT knowledge_generations_verification_check CHECK ((verification IS NULL) OR (jsonb_typeof(verification) = 'object'::text))
);

ALTER TABLE ONLY public.knowledge_generations
    ADD CONSTRAINT knowledge_generations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.knowledge_generations
    ADD CONSTRAINT knowledge_generations_workspace_key_key UNIQUE (workspace_key);

ALTER TABLE ONLY public.knowledge_generations
    ADD CONSTRAINT knowledge_generations_space_fkey FOREIGN KEY (knowledge_space_id)
    REFERENCES public.knowledge_spaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.knowledge_generations
    ADD CONSTRAINT knowledge_generations_base_fkey FOREIGN KEY (base_generation_id)
    REFERENCES public.knowledge_generations(id);

CREATE UNIQUE INDEX knowledge_generations_one_active
    ON public.knowledge_generations (knowledge_space_id)
    WHERE state = 'active';

CREATE INDEX knowledge_generations_cleanup_idx
    ON public.knowledge_generations (state, superseded_at, created_at);

CREATE TABLE public.knowledge_generation_documents (
    generation_id uuid NOT NULL,
    knowledge_space_id uuid NOT NULL,
    source_id uuid NOT NULL,
    revision_id uuid NOT NULL,
    document_key text NOT NULL,
    content_checksum text NOT NULL,
    artifact_bucket text NOT NULL,
    artifact_storage_key text NOT NULL,
    artifact_media_type text NOT NULL,
    artifact_checksum text NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    adapter_status jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_error jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT knowledge_generation_documents_document_key_check CHECK (document_key ~ '^[a-f0-9]{64}$'::text),
    CONSTRAINT knowledge_generation_documents_content_checksum_check CHECK (content_checksum ~ '^[a-f0-9]{64}$'::text),
    CONSTRAINT knowledge_generation_documents_artifact_checksum_check CHECK (artifact_checksum ~ '^[a-f0-9]{64}$'::text),
    CONSTRAINT knowledge_generation_documents_artifact_bucket_check CHECK ((artifact_bucket = ANY (ARRAY['knowledge-files'::text, 'web-scrape-files'::text]))),
    CONSTRAINT knowledge_generation_documents_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'uploading'::text, 'processing'::text, 'processed'::text, 'failed'::text]))),
    CONSTRAINT knowledge_generation_documents_adapter_status_check CHECK ((jsonb_typeof(adapter_status) = 'object'::text))
);

ALTER TABLE ONLY public.knowledge_generation_documents
    ADD CONSTRAINT knowledge_generation_documents_pkey PRIMARY KEY (generation_id, source_id);

ALTER TABLE ONLY public.knowledge_generation_documents
    ADD CONSTRAINT knowledge_generation_documents_generation_fkey FOREIGN KEY (generation_id)
    REFERENCES public.knowledge_generations(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX knowledge_generation_documents_key
    ON public.knowledge_generation_documents (generation_id, document_key);

CREATE INDEX knowledge_generation_documents_source
    ON public.knowledge_generation_documents (knowledge_space_id, source_id, revision_id);

CREATE TABLE public.knowledge_space_generation_pointers (
    knowledge_space_id uuid NOT NULL,
    generation_id uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT knowledge_space_generation_pointers_pkey PRIMARY KEY (knowledge_space_id),
    CONSTRAINT knowledge_space_generation_pointers_space_fkey FOREIGN KEY (knowledge_space_id)
        REFERENCES public.knowledge_spaces(id) ON DELETE CASCADE,
    CONSTRAINT knowledge_space_generation_pointers_generation_fkey FOREIGN KEY (generation_id)
        REFERENCES public.knowledge_generations(id)
);

CREATE TABLE public.knowledge_generation_read_leases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    generation_id uuid NOT NULL,
    correlation_id uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    released_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT knowledge_generation_read_leases_pkey PRIMARY KEY (id),
    CONSTRAINT knowledge_generation_read_leases_generation_fkey FOREIGN KEY (generation_id)
        REFERENCES public.knowledge_generations(id) ON DELETE CASCADE
);

CREATE INDEX knowledge_generation_read_leases_live
    ON public.knowledge_generation_read_leases (generation_id, expires_at)
    WHERE released_at IS NULL;

ALTER TABLE public.knowledge_publication_jobs
    ADD COLUMN job_sequence bigint GENERATED ALWAYS AS IDENTITY,
    ADD COLUMN base_generation_id uuid,
    ADD COLUMN candidate_generation_id uuid,
    ADD COLUMN target_manifest jsonb,
    ADD COLUMN target_manifest_checksum text,
    ADD COLUMN document_progress jsonb DEFAULT '{}'::jsonb NOT NULL,
    ADD COLUMN verification jsonb;

ALTER TABLE public.knowledge_publication_jobs
    ADD CONSTRAINT knowledge_publication_jobs_base_generation_fkey FOREIGN KEY (base_generation_id)
        REFERENCES public.knowledge_generations(id),
    ADD CONSTRAINT knowledge_publication_jobs_candidate_generation_fkey FOREIGN KEY (candidate_generation_id)
        REFERENCES public.knowledge_generations(id),
    ADD CONSTRAINT knowledge_publication_jobs_target_manifest_check CHECK ((target_manifest IS NULL) OR (jsonb_typeof(target_manifest) = 'array'::text)),
    ADD CONSTRAINT knowledge_publication_jobs_target_checksum_check CHECK ((target_manifest_checksum IS NULL) OR (target_manifest_checksum ~ '^[a-f0-9]{64}$'::text)),
    ADD CONSTRAINT knowledge_publication_jobs_document_progress_check CHECK (jsonb_typeof(document_progress) = 'object'::text),
    ADD CONSTRAINT knowledge_publication_jobs_verification_check CHECK ((verification IS NULL) OR (jsonb_typeof(verification) = 'object'::text));

CREATE INDEX knowledge_publication_jobs_space_sequence
    ON public.knowledge_publication_jobs (knowledge_space_id, job_sequence);

-- Durable citizen-service operation. The row is created before the model is
-- allowed to ask for consent and remains the only source of the submission
-- idempotency key until the remote institution confirms it.
CREATE TABLE public.agent_operations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    turn_id uuid,
    operation text NOT NULL,
    review_version integer DEFAULT 0 NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    state text DEFAULT 'drafting'::text NOT NULL,
    validation jsonb,
    validation_fingerprint text,
    review_checksum text,
    consent_id uuid,
    consent_accepted_at timestamp with time zone,
    confirmation_id uuid,
    idempotency_key uuid DEFAULT gen_random_uuid() NOT NULL,
    dispatch_attempted_at timestamp with time zone,
    confirmed_at timestamp with time zone,
    result jsonb,
    safe_failure_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT agent_operations_conversation_fkey FOREIGN KEY (conversation_id)
        REFERENCES public.agent_conversations(id) ON DELETE CASCADE,
    CONSTRAINT agent_operations_state_check CHECK ((state = ANY (ARRAY[
      'drafting'::text, 'awaiting_consent'::text, 'awaiting_review'::text,
      'awaiting_confirmation'::text, 'submitting'::text, 'submitted'::text,
      'unknown'::text, 'failed'::text, 'cancelled'::text
    ]))),
    CONSTRAINT agent_operations_payload_check CHECK (jsonb_typeof(payload) = 'object'::text),
    CONSTRAINT agent_operations_attachments_check CHECK (jsonb_typeof(attachments) = 'array'::text),
    CONSTRAINT agent_operations_validation_check CHECK ((validation IS NULL) OR (jsonb_typeof(validation) = 'object'::text)),
    CONSTRAINT agent_operations_result_check CHECK ((result IS NULL) OR (jsonb_typeof(result) = 'object'::text)),
    CONSTRAINT agent_operations_review_version_check CHECK (review_version >= 0)
);

ALTER TABLE ONLY public.agent_operations
    ADD CONSTRAINT agent_operations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.agent_operations
    ADD CONSTRAINT agent_operations_idempotency_key_key UNIQUE (idempotency_key);

CREATE INDEX agent_operations_conversation_idx
    ON public.agent_operations (conversation_id, created_at DESC);

-- Canonical manifest projection. Keys are sorted by source so the same content
-- always yields the same checksum regardless of insertion order.
CREATE FUNCTION public.knowledge_generation_manifest(p_generation_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path TO ''
AS $$
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'sourceId', d.source_id,
        'revisionId', d.revision_id,
        'documentKey', d.document_key,
        'contentChecksum', d.content_checksum,
        'artifactBucket', d.artifact_bucket,
        'artifactStorageKey', d.artifact_storage_key,
        'artifactMediaType', d.artifact_media_type,
        'artifactChecksum', d.artifact_checksum
      )
      ORDER BY d.source_id, d.revision_id
    ),
    '[]'::jsonb
  )
  FROM public.knowledge_generation_documents d
  WHERE d.generation_id = p_generation_id;
$$;

CREATE FUNCTION public.knowledge_manifest_checksum(p_manifest jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $$
  SELECT encode(sha256(convert_to(coalesce(p_manifest, '[]'::jsonb)::text, 'UTF8')), 'hex');
$$;

-- Creates the first (empty) active generation for a Knowledge space. The
-- workspace key is derived by the caller from the returned generation id and
-- the deployment signing secret.
CREATE FUNCTION public.ensure_knowledge_space_generation(
    p_space_id uuid,
    p_generation_id uuid,
    p_workspace_key text
) RETURNS TABLE(generation_id uuid, workspace_key text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pointer public.knowledge_space_generation_pointers%rowtype;
  v_generation public.knowledge_generations%rowtype;
BEGIN
  IF p_workspace_key !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'KNOWLEDGE_WORKSPACE_KEY_INVALID';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_space_id::text, 0));

  SELECT * INTO v_pointer
  FROM public.knowledge_space_generation_pointers
  WHERE knowledge_space_id = p_space_id;

  IF v_pointer.generation_id IS NOT NULL THEN
    SELECT * INTO v_generation
    FROM public.knowledge_generations
    WHERE id = v_pointer.generation_id;
    RETURN QUERY SELECT v_generation.id, v_generation.workspace_key;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.knowledge_spaces WHERE id = p_space_id) THEN
    RAISE EXCEPTION 'KNOWLEDGE_SPACE_NOT_FOUND';
  END IF;

  INSERT INTO public.knowledge_generations (
    id, knowledge_space_id, workspace_key, state, manifest_checksum, activated_at
  ) VALUES (
    p_generation_id, p_space_id, p_workspace_key, 'active',
    public.knowledge_manifest_checksum('[]'::jsonb), now()
  ) RETURNING * INTO v_generation;

  INSERT INTO public.knowledge_space_generation_pointers (
    knowledge_space_id, generation_id
  ) VALUES (p_space_id, v_generation.id);

  RETURN QUERY SELECT v_generation.id, v_generation.workspace_key;
END;
$$;

-- Selects and leases the active generation for every requested space in one
-- short transaction. Missing pointers are simply omitted; callers then treat
-- the space as having no evidence instead of blocking a citizen answer.
CREATE FUNCTION public.acquire_knowledge_read_leases(
    p_space_ids uuid[],
    p_correlation_id uuid,
    p_ttl_seconds integer
) RETURNS TABLE(
    lease_id uuid,
    knowledge_space_id uuid,
    generation_id uuid,
    workspace_key text
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF p_ttl_seconds NOT BETWEEN 5 AND 900 THEN
    RAISE EXCEPTION 'KNOWLEDGE_LEASE_TTL_INVALID';
  END IF;
  IF p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_LEASE_CORRELATION_REQUIRED';
  END IF;

  RETURN QUERY
  WITH selected AS (
    SELECT p.knowledge_space_id, p.generation_id, g.workspace_key
    FROM public.knowledge_space_generation_pointers p
    JOIN public.knowledge_generations g ON g.id = p.generation_id
    WHERE p.knowledge_space_id = ANY (coalesce(p_space_ids, '{}'::uuid[]))
      AND g.state = 'active'
  ), inserted AS (
    INSERT INTO public.knowledge_generation_read_leases AS lease (
      generation_id, correlation_id, expires_at
    )
    SELECT selected.generation_id, p_correlation_id,
           now() + make_interval(secs => p_ttl_seconds)
    FROM selected
    RETURNING lease.id, lease.generation_id
  )
  SELECT inserted.id, selected.knowledge_space_id, selected.generation_id, selected.workspace_key
  FROM inserted
  JOIN selected ON selected.generation_id = inserted.generation_id;
END;
$$;

CREATE FUNCTION public.renew_knowledge_read_leases(
    p_lease_ids uuid[],
    p_ttl_seconds integer
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_ttl_seconds NOT BETWEEN 5 AND 900 THEN
    RAISE EXCEPTION 'KNOWLEDGE_LEASE_TTL_INVALID';
  END IF;
  UPDATE public.knowledge_generation_read_leases
  SET expires_at = now() + make_interval(secs => p_ttl_seconds)
  WHERE id = ANY (coalesce(p_lease_ids, '{}'::uuid[]))
    AND released_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE FUNCTION public.release_knowledge_read_leases(p_lease_ids uuid[])
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.knowledge_generation_read_leases
  SET released_at = coalesce(released_at, now())
  WHERE id = ANY (coalesce(p_lease_ids, '{}'::uuid[]));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Claims one publication job while preserving per-space job order. A job is
-- eligible only when no older pending/processing job exists in its space.
CREATE FUNCTION public.claim_knowledge_publication_job_v2(
    p_worker_id text,
    p_lease_seconds integer
) RETURNS TABLE(
    id uuid,
    source_id uuid,
    revision_id uuid,
    action public.knowledge_publication_action,
    status public.knowledge_publication_job_state,
    attempt integer,
    max_attempts integer,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    base_generation_id uuid,
    candidate_generation_id uuid,
    target_manifest jsonb,
    target_manifest_checksum text,
    document_progress jsonb,
    knowledge_space_id uuid
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_job public.knowledge_publication_jobs%rowtype;
BEGIN
  IF p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  END IF;

  SELECT j.* INTO v_job
  FROM public.knowledge_publication_jobs j
  WHERE j.available_at <= now()
    AND (
      j.status = 'pending'
      OR (j.status = 'processing' AND (j.lease_expires_at IS NULL OR j.lease_expires_at < now()))
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.knowledge_publication_jobs earlier
      WHERE earlier.knowledge_space_id = j.knowledge_space_id
        AND earlier.job_sequence < j.job_sequence
        AND earlier.status IN ('pending', 'processing')
    )
  ORDER BY j.available_at, j.job_sequence
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_job.id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.knowledge_publication_jobs j
  SET status = 'processing',
      attempt = j.attempt + 1,
      lease_owner = p_worker_id,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds)
  WHERE j.id = v_job.id
  RETURNING j.* INTO v_job;

  RETURN QUERY
  SELECT v_job.id, v_job.source_id, v_job.revision_id, v_job.action, v_job.status,
         v_job.attempt, v_job.max_attempts, v_job.lease_owner, v_job.lease_expires_at,
         v_job.base_generation_id, v_job.candidate_generation_id,
         v_job.target_manifest, v_job.target_manifest_checksum,
         v_job.document_progress, v_job.knowledge_space_id;
END;
$$;

CREATE FUNCTION public.attach_knowledge_publication_candidate(
    p_job_id uuid,
    p_worker_id text,
    p_base_generation_id uuid,
    p_candidate_generation_id uuid,
    p_candidate_workspace_key text,
    p_target_manifest jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_job public.knowledge_publication_jobs%rowtype;
  v_checksum text;
BEGIN
  IF p_candidate_workspace_key !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'KNOWLEDGE_WORKSPACE_KEY_INVALID';
  END IF;

  SELECT * INTO v_job FROM public.knowledge_publication_jobs
  WHERE id = p_job_id FOR UPDATE;
  IF v_job.id IS NULL OR v_job.status <> 'processing' OR v_job.lease_owner <> p_worker_id
     OR v_job.lease_expires_at <= now() THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  END IF;

  v_checksum := public.knowledge_manifest_checksum(p_target_manifest);

  IF v_job.candidate_generation_id IS NOT NULL THEN
    IF v_job.base_generation_id = p_base_generation_id
       AND v_job.target_manifest_checksum = v_checksum THEN
      RETURN v_job.candidate_generation_id::text;
    END IF;
    UPDATE public.knowledge_generations
    SET state = 'cleanup_pending', superseded_at = now()
    WHERE id = v_job.candidate_generation_id
      AND state NOT IN ('active', 'cleaned');
  END IF;

  INSERT INTO public.knowledge_generations (
    id, knowledge_space_id, workspace_key, base_generation_id, state, manifest_checksum
  ) VALUES (
    p_candidate_generation_id, v_job.knowledge_space_id, p_candidate_workspace_key,
    p_base_generation_id, 'building', v_checksum
  );

  INSERT INTO public.knowledge_generation_documents (
    generation_id, knowledge_space_id, source_id, revision_id, document_key,
    content_checksum, artifact_bucket, artifact_storage_key, artifact_media_type,
    artifact_checksum
  )
  SELECT p_candidate_generation_id, v_job.knowledge_space_id,
         (entry->>'sourceId')::uuid, (entry->>'revisionId')::uuid,
         entry->>'documentKey', entry->>'contentChecksum',
         entry->>'artifactBucket', entry->>'artifactStorageKey',
         entry->>'artifactMediaType', entry->>'artifactChecksum'
  FROM jsonb_array_elements(p_target_manifest) entry;

  UPDATE public.knowledge_publication_jobs
  SET base_generation_id = p_base_generation_id,
      candidate_generation_id = p_candidate_generation_id,
      target_manifest = p_target_manifest,
      target_manifest_checksum = v_checksum,
      document_progress = '{}'::jsonb,
      verification = NULL
  WHERE id = p_job_id;

  RETURN p_candidate_generation_id::text;
END;
$$;

CREATE FUNCTION public.mark_knowledge_generation_document(
    p_candidate_generation_id uuid,
    p_source_id uuid,
    p_state text,
    p_adapter_status jsonb,
    p_failure jsonb DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF p_state NOT IN ('pending', 'uploading', 'processing', 'processed', 'failed') THEN
    RAISE EXCEPTION 'KNOWLEDGE_GENERATION_DOCUMENT_STATE_INVALID';
  END IF;
  UPDATE public.knowledge_generation_documents
  SET state = p_state,
      adapter_status = coalesce(p_adapter_status, '{}'::jsonb),
      last_error = p_failure,
      updated_at = now()
  WHERE generation_id = p_candidate_generation_id
    AND source_id = p_source_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KNOWLEDGE_GENERATION_DOCUMENT_NOT_FOUND';
  END IF;
END;
$$;

-- Switches the active pointer and finishes the job atomically. The transaction
-- refuses a candidate whose base is no longer active; the worker then rebuilds
-- from the latest manifest.
CREATE FUNCTION public.complete_knowledge_publication_switch(
    p_job_id uuid,
    p_worker_id text,
    p_verification jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_job public.knowledge_publication_jobs%rowtype;
  v_candidate public.knowledge_generations%rowtype;
  v_pointer public.knowledge_space_generation_pointers%rowtype;
  v_manifest jsonb;
  v_checksum text;
  v_document_count integer;
  v_target_count integer;
BEGIN
  SELECT * INTO v_job FROM public.knowledge_publication_jobs
  WHERE id = p_job_id FOR UPDATE;
  IF v_job.id IS NULL OR v_job.status <> 'processing' OR v_job.lease_owner <> p_worker_id
     OR v_job.lease_expires_at <= now() THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_LEASE_INVALID';
  END IF;
  IF p_verification IS NULL OR p_verification->>'status' <> 'passed' THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_VERIFICATION_REQUIRED';
  END IF;
  IF v_job.candidate_generation_id IS NULL OR v_job.target_manifest IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_CANDIDATE_MISSING';
  END IF;

  SELECT * INTO v_candidate FROM public.knowledge_generations
  WHERE id = v_job.candidate_generation_id FOR UPDATE;
  IF v_candidate.id IS NULL OR v_candidate.state NOT IN ('building', 'verifying') THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_CANDIDATE_INVALID';
  END IF;

  SELECT * INTO v_pointer FROM public.knowledge_space_generation_pointers
  WHERE knowledge_space_id = v_job.knowledge_space_id FOR UPDATE;
  IF v_pointer.generation_id IS NULL
     OR v_pointer.generation_id IS DISTINCT FROM v_job.base_generation_id THEN
    RAISE EXCEPTION USING errcode = '40001', message = 'KNOWLEDGE_GENERATION_BASE_CHANGED';
  END IF;

  v_manifest := public.knowledge_generation_manifest(v_job.candidate_generation_id);
  v_checksum := public.knowledge_manifest_checksum(v_manifest);
  IF v_checksum IS DISTINCT FROM v_job.target_manifest_checksum THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_MANIFEST_MISMATCH';
  END IF;

  SELECT count(*) INTO v_document_count
  FROM public.knowledge_generation_documents
  WHERE generation_id = v_job.candidate_generation_id;
  SELECT jsonb_array_length(v_job.target_manifest) INTO v_target_count;
  IF v_document_count <> v_target_count THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_DOCUMENT_SET_INVALID';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.knowledge_generation_documents
    WHERE generation_id = v_job.candidate_generation_id AND state <> 'processed'
  ) THEN
    RAISE EXCEPTION 'KNOWLEDGE_PUBLICATION_DOCUMENT_UNPROCESSED';
  END IF;

  UPDATE public.knowledge_space_generation_pointers
  SET generation_id = v_job.candidate_generation_id, updated_at = now()
  WHERE knowledge_space_id = v_job.knowledge_space_id;

  UPDATE public.knowledge_generations
  SET state = 'cleanup_pending', superseded_at = now()
  WHERE id = v_job.base_generation_id
    AND state = 'active';

  UPDATE public.knowledge_generations
  SET state = 'active', activated_at = now(), verification = p_verification
  WHERE id = v_job.candidate_generation_id;

  IF v_job.action = 'publish' THEN
    UPDATE public.knowledge_source_revisions
    SET serving_state = 'serving', activated_at = now(), status = 'ready', error = NULL
    WHERE id = v_job.revision_id
      AND source_id = v_job.source_id
      AND knowledge_space_id = v_job.knowledge_space_id;

    UPDATE public.knowledge_sources
    SET active_revision_id = v_job.revision_id,
        indexed_revision_id = v_job.revision_id,
        serving_state = 'serving',
        status = 'ready',
        publication_action = NULL,
        publication_failure_code = NULL,
        last_error = NULL,
        updated_at = now()
    WHERE id = v_job.source_id
      AND knowledge_space_id = v_job.knowledge_space_id;
  ELSE
    UPDATE public.knowledge_source_revisions
    SET serving_state = 'not_serving'
    WHERE id = v_job.revision_id
      AND source_id = v_job.source_id
      AND knowledge_space_id = v_job.knowledge_space_id;

    UPDATE public.knowledge_sources
    SET active_revision_id = NULL,
        serving_state = 'not_serving',
        publication_action = NULL,
        publication_failure_code = NULL,
        updated_at = now()
    WHERE id = v_job.source_id
      AND knowledge_space_id = v_job.knowledge_space_id;
  END IF;

  UPDATE public.knowledge_publication_jobs
  SET status = 'completed',
      completed_at = now(),
      lease_owner = NULL,
      lease_expires_at = NULL,
      failure_code = NULL,
      failure_summary = NULL,
      verification = p_verification
  WHERE id = v_job.id;

  RETURN v_job.base_generation_id;
END;
$$;

CREATE FUNCTION public.abandon_knowledge_generation(p_generation_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.knowledge_generations
  SET state = 'cleanup_pending',
      superseded_at = coalesce(superseded_at, now())
  WHERE id = p_generation_id
    AND state NOT IN ('active', 'cleaned');
END;
$$;

CREATE FUNCTION public.claim_knowledge_generation_cleanup(
    p_worker_id text,
    p_lease_seconds integer
) RETURNS TABLE(generation_id uuid, workspace_key text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_generation public.knowledge_generations%rowtype;
BEGIN
  IF p_lease_seconds NOT BETWEEN 30 AND 900 THEN
    RAISE EXCEPTION 'KNOWLEDGE_GENERATION_CLEANUP_LEASE_INVALID';
  END IF;

  SELECT g.* INTO v_generation
  FROM public.knowledge_generations g
  WHERE g.state IN ('superseded', 'cleanup_pending', 'failed')
    AND g.superseded_at IS NOT NULL
    AND (g.cleanup_lease_expires_at IS NULL OR g.cleanup_lease_expires_at < now())
    AND NOT EXISTS (
      SELECT 1 FROM public.knowledge_generation_read_leases lease
      WHERE lease.generation_id = g.id
        AND lease.released_at IS NULL
        AND lease.expires_at > now()
    )
  ORDER BY g.superseded_at, g.created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF v_generation.id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.knowledge_generations
  SET state = 'cleanup_pending',
      cleanup_lease_owner = p_worker_id,
      cleanup_lease_expires_at = now() + make_interval(secs => p_lease_seconds)
  WHERE id = v_generation.id;

  RETURN QUERY SELECT v_generation.id, v_generation.workspace_key;
END;
$$;

CREATE FUNCTION public.complete_knowledge_generation_cleanup(
    p_generation_id uuid,
    p_worker_id text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.knowledge_generation_read_leases lease
    WHERE lease.generation_id = p_generation_id
      AND lease.released_at IS NULL
      AND lease.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'KNOWLEDGE_GENERATION_READERS_ACTIVE';
  END IF;
  UPDATE public.knowledge_generations
  SET state = 'cleaned', cleaned_at = now(),
      cleanup_lease_owner = NULL, cleanup_lease_expires_at = NULL
  WHERE id = p_generation_id
    AND cleanup_lease_owner = p_worker_id
    AND state = 'cleanup_pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KNOWLEDGE_GENERATION_CLEANUP_LEASE_INVALID';
  END IF;
END;
$$;

CREATE FUNCTION public.fail_knowledge_generation_cleanup(
    p_generation_id uuid,
    p_worker_id text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.knowledge_generations
  SET cleanup_lease_owner = NULL, cleanup_lease_expires_at = now()
  WHERE id = p_generation_id AND cleanup_lease_owner = p_worker_id;
END;
$$;

-- Index completion now records the immutable artifact and the indexed revision
-- in one transaction. It deliberately writes no local embeddings.
CREATE FUNCTION public.complete_knowledge_revision_index(
    p_job_id uuid,
    p_worker_id text,
    p_revision_id uuid,
    p_workspace_key text,
    p_document_key text,
    p_content_checksum text,
    p_pipeline_hash text,
    p_artifact_bucket text,
    p_artifact_storage_key text,
    p_artifact_media_type text,
    p_artifact_checksum text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_job public.knowledge_jobs%rowtype;
  v_source public.knowledge_sources%rowtype;
BEGIN
  IF p_workspace_key !~ '^[a-f0-9]{64}$' OR p_document_key !~ '^[a-f0-9]{64}$'
     OR p_content_checksum !~ '^[a-f0-9]{64}$' OR p_pipeline_hash !~ '^[a-f0-9]{64}$'
     OR p_artifact_checksum !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'KNOWLEDGE_INDEX_PAYLOAD_INVALID';
  END IF;

  SELECT * INTO v_job FROM public.knowledge_jobs
  WHERE id = p_job_id AND lease_owner = p_worker_id FOR UPDATE;
  IF v_job.id IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_JOB_LEASE_INVALID';
  END IF;
  IF v_job.revision_id IS DISTINCT FROM p_revision_id THEN
    RAISE EXCEPTION 'KNOWLEDGE_REVISION_MISMATCH';
  END IF;

  SELECT * INTO v_source FROM public.knowledge_sources
  WHERE id = v_job.source_id AND knowledge_space_id = v_job.knowledge_space_id
  FOR UPDATE;
  IF v_source.id IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_SOURCE_NOT_FOUND';
  END IF;

  INSERT INTO public.knowledge_indexed_documents (
    source_id, revision_id, workspace_key, document_key, content_checksum,
    pipeline_hash, artifact_bucket, artifact_storage_key, artifact_media_type,
    artifact_checksum, knowledge_space_id
  ) VALUES (
    v_job.source_id, p_revision_id, p_workspace_key, p_document_key,
    p_content_checksum, p_pipeline_hash, p_artifact_bucket,
    p_artifact_storage_key, p_artifact_media_type, p_artifact_checksum,
    v_job.knowledge_space_id
  )
  ON CONFLICT (workspace_key, document_key) DO UPDATE
  SET source_id = excluded.source_id,
      revision_id = excluded.revision_id,
      content_checksum = excluded.content_checksum,
      pipeline_hash = excluded.pipeline_hash,
      artifact_bucket = excluded.artifact_bucket,
      artifact_storage_key = excluded.artifact_storage_key,
      artifact_media_type = excluded.artifact_media_type,
      artifact_checksum = excluded.artifact_checksum,
      knowledge_space_id = excluded.knowledge_space_id;

  UPDATE public.knowledge_source_revisions
  SET status = 'ready', activated_at = now(), error = NULL
  WHERE id = p_revision_id
    AND source_id = v_job.source_id
    AND knowledge_space_id = v_job.knowledge_space_id;

  UPDATE public.knowledge_sources
  SET status = 'ready',
      indexed_revision_id = p_revision_id,
      latest_revision_id = p_revision_id,
      last_error = NULL,
      updated_at = now()
  WHERE id = v_job.source_id AND knowledge_space_id = v_job.knowledge_space_id;

  UPDATE public.knowledge_jobs
  SET status = 'completed', progress = 100, completed_at = now(),
      lease_owner = NULL, lease_expires_at = NULL
  WHERE id = v_job.id;

  UPDATE public.knowledge_parse_drafts
  SET final_markdown_path = (SELECT content_storage_path FROM public.knowledge_source_revisions WHERE id = p_revision_id),
      final_markdown_checksum = p_content_checksum,
      updated_at = now()
  WHERE source_id = v_job.source_id
    AND knowledge_space_id = v_job.knowledge_space_id
    AND revision_id = p_revision_id;
END;
$$;

-- The active generation manifest is the only visibility boundary for citizen
-- retrieval. A source is served only while its exact revision is present.
CREATE FUNCTION public.knowledge_active_generation_sources(p_space_ids uuid[])
RETURNS TABLE(
    knowledge_space_id uuid,
    generation_id uuid,
    source_id uuid,
    revision_id uuid,
    document_key text,
    title text,
    kind text,
    source_url text
)
LANGUAGE sql STABLE
SET search_path TO ''
AS $$
  SELECT d.knowledge_space_id, d.generation_id, d.source_id, d.revision_id,
         d.document_key, s.title, s.kind::text, s.source_url
  FROM public.knowledge_space_generation_pointers p
  JOIN public.knowledge_generations g ON g.id = p.generation_id AND g.state = 'active'
  JOIN public.knowledge_generation_documents d ON d.generation_id = g.id
  JOIN public.knowledge_sources s ON s.id = d.source_id
  WHERE p.knowledge_space_id = ANY (coalesce(p_space_ids, '{}'::uuid[]));
$$;

CREATE FUNCTION public.touch_agent_operation(
    p_operation_id uuid,
    p_state text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.agent_operations
  SET state = p_state, updated_at = now()
  WHERE id = p_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AGENT_OPERATION_NOT_FOUND';
  END IF;
END;
$$;
