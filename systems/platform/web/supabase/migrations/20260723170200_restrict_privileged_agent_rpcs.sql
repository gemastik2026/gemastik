revoke execute on function public.activate_knowledge_ingestion_batches(uuid, uuid[])
  from public, anon, authenticated;
revoke execute on function public.delete_agent_conversation(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, jsonb, jsonb, text, text, jsonb, uuid
) from public, anon, authenticated;

grant execute on function public.activate_knowledge_ingestion_batches(uuid, uuid[])
  to service_role;
grant execute on function public.delete_agent_conversation(uuid, text)
  to service_role;
grant execute on function public.commit_agent_workflow_boundary(
  uuid, uuid, integer, text, jsonb, jsonb, jsonb, text, text, jsonb, uuid
) to service_role;
