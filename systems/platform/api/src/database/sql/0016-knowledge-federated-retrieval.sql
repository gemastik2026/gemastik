-- Federated citizen retrieval across knowledge spaces.
--
-- Access is decided before source selection. A platform-owned space keeps the
-- existing citizen visibility. An institution-owned space becomes visible only
-- when its institution is active and an auditable public-read policy row was
-- approved explicitly. The policy starts empty: enabling an institution for
-- cross-institution citizen search is a deliberate administrative act.
--
-- Source relevance is a separate decision. `topic`/`display_name` let the
-- runtime describe what a space covers without loading a skill or exposing
-- source text.

ALTER TABLE public.knowledge_spaces
    ADD COLUMN display_name text,
    ADD COLUMN topic text;

CREATE TABLE public.knowledge_space_access_policies (
    knowledge_space_id uuid NOT NULL,
    public_read boolean DEFAULT false NOT NULL,
    approved_by uuid,
    approved_at timestamp with time zone,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT knowledge_space_access_policies_pkey PRIMARY KEY (knowledge_space_id),
    CONSTRAINT knowledge_space_access_policies_space_fkey FOREIGN KEY (knowledge_space_id)
        REFERENCES public.knowledge_spaces(id) ON DELETE CASCADE,
    CONSTRAINT knowledge_space_access_policies_approver_fkey FOREIGN KEY (approved_by)
        REFERENCES auth.users(id),
    CONSTRAINT knowledge_space_access_policies_note_check CHECK (
        note IS NULL OR (length(note) BETWEEN 1 AND 500)
    ),
    CONSTRAINT knowledge_space_access_policies_approval_check CHECK (
        NOT public_read OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
    )
);

-- Spaces that a conversation may read. Platform spaces are the baseline. An
-- institution space is readable by its own institution or, for the global
-- agent and other conversations, only when an approved public-read policy is
-- enabled and the owning institution is still active.
CREATE FUNCTION public.knowledge_authorized_spaces(p_institution_id uuid)
RETURNS TABLE(
    id uuid,
    owner_scope text,
    institution_id uuid,
    display_name text,
    topic text
)
LANGUAGE sql STABLE
SET search_path TO ''
AS $$
  SELECT s.id, s.owner_scope::text, s.institution_id,
         coalesce(
           s.display_name,
           case
             when s.owner_scope = 'platform' then 'Platform'
             else coalesce(i.name, 'Instansi')
           end
         ),
         s.topic
  FROM public.knowledge_spaces s
  LEFT JOIN public.institutions i ON i.id = s.institution_id
  LEFT JOIN public.knowledge_space_access_policies policy
    ON policy.knowledge_space_id = s.id
  WHERE s.owner_scope = 'platform'
     OR (
       s.owner_scope = 'institution'
       AND (
         (p_institution_id IS NOT NULL AND s.institution_id = p_institution_id)
         OR (
           policy.public_read
           AND i.status = 'active'
         )
       )
     );
$$;

-- Explicitly enable or disable an institution space for cross-institution
-- citizen retrieval. Platform spaces ignore this policy because they are part
-- of the baseline surface.
CREATE FUNCTION public.set_knowledge_space_public_read(
    p_knowledge_space_id uuid,
    p_public_read boolean,
    p_actor_id uuid,
    p_note text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_space public.knowledge_spaces%rowtype;
BEGIN
  SELECT * INTO v_space FROM public.knowledge_spaces
  WHERE id = p_knowledge_space_id FOR UPDATE;
  IF v_space.id IS NULL THEN
    RAISE EXCEPTION 'KNOWLEDGE_SPACE_NOT_FOUND';
  END IF;
  IF v_space.owner_scope = 'platform' THEN
    RAISE EXCEPTION 'KNOWLEDGE_PLATFORM_SPACE_ALWAYS_PUBLIC';
  END IF;
  IF p_actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_actor_id AND global_role = 'platform_admin'
  ) THEN
    RAISE EXCEPTION 'KNOWLEDGE_POLICY_APPROVER_REQUIRED';
  END IF;

  INSERT INTO public.knowledge_space_access_policies (
    knowledge_space_id, public_read, approved_by, approved_at, note
  ) VALUES (
    p_knowledge_space_id, p_public_read,
    case when p_public_read then p_actor_id else NULL end,
    case when p_public_read then now() else NULL end,
    p_note
  )
  ON CONFLICT (knowledge_space_id) DO UPDATE
  SET public_read = excluded.public_read,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at,
      note = excluded.note,
      updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.set_knowledge_space_public_read(uuid, boolean, uuid, text)
    FROM PUBLIC;
