-- The flat global-agent cutover recreated the legacy argument order after
-- 20260727000100 removed it. Keep one unambiguous named-argument RPC for
-- PostgREST and the Gov-Agent service.
drop function if exists public.resume_or_create_agent_conversation(
  text,
  uuid,
  uuid,
  timestamptz,
  uuid
);
