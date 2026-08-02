-- Knowledge snapshot ingestion enforcement (Release C).
--
-- Removes the four legacy snapshot-ingestion entry points after the Release A
-- observation window. Since Task 7 introduced complete-payload creation,
-- approval, and promotion functions, and the table check constraint
-- knowledge_revisions_complete_payload_check already rejects any incomplete
-- INSERT/UPDATE on knowledge_source_revisions (verified in Task 10 pgTAP),
-- the completeness guarantee for every remaining write path is enforced at the
-- table, not per function. No remaining function writes a knowledge_source_revisions
-- row without going through that constraint, so no additional P0001
-- KNOWLEDGE_REVISION_INCOMPLETE guard is needed: audit-traced ingestion,
-- approval, promotion, save, and backfill all insert via INSERT/UPDATE on the
-- constrained table.

-- reindex_knowledge_source depends on create_knowledge_revision, so the drop
-- order is reindex first, then create_knowledge_revision.
drop function public.reindex_knowledge_source(uuid, uuid, uuid);
drop function public.create_knowledge_revision(uuid, uuid, uuid);

-- Legacy retry entry points. No CASCADE anywhere: the functions have no owned
-- dependent objects, and a cascade could silently remove unrelated objects.
drop function public.retry_knowledge_source(uuid, uuid, uuid);
drop function public.retry_knowledge_index(uuid, uuid);

-- Re-affirm the complete-payload functions are service-role only. The functions
-- still exist and are NOT recreated here, but restating the grants keeps the
-- enforcement migration self-documenting and review-friendly for the Release C
-- gate. Incomplete legacy entry points are gone, so no compatibility grants
-- remain.
revoke all on function public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.approve_knowledge_parse_draft(uuid, uuid, uuid, uuid, integer, uuid, text, text, text, text) to service_role;

revoke all on function public.create_knowledge_text_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_knowledge_text_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) to service_role;

revoke all on function public.create_knowledge_url_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_knowledge_url_source_with_snapshot(uuid, uuid, uuid, uuid, text, text, text, text, text) to service_role;

revoke all on function public.find_or_create_web_scrape_source(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.find_or_create_web_scrape_source(uuid, uuid, uuid) to service_role;

revoke all on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, uuid, text, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.prepare_web_scrape_promotion(uuid, uuid, uuid, text, uuid, text, text, text, text, integer) to service_role;

-- NO column drops, NO row deletes, NO enum changes. Nullable snapshot payload
-- columns and historical content_unavailable rows are preserved unchanged.
-- The worker's legacy ingestion fallback (application code) is intentionally
-- untouched and removed in a follow-up change after incomplete compatibility
-- jobs drain.
