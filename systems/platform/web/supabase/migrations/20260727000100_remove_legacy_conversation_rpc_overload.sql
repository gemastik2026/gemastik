-- The live-agent cutover reordered the optional agent_version_id argument.
-- CREATE OR REPLACE therefore left the legacy signature behind, making
-- PostgREST unable to resolve calls that supply all named parameters.
drop function if exists public.resume_or_create_agent_conversation(
  text,
  uuid,
  uuid,
  uuid,
  timestamptz
);
