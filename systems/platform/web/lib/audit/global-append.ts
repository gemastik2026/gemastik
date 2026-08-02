import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { sanitizeAuditMetadata } from "./sanitize";

type GlobalKnowledgeAuditEvent = {
  institutionId: null;
  actorId: string;
  action: string;
  objectType: "knowledge_source" | "web_scrape_job";
  objectId: string;
  result: "success" | "failure";
  metadata: Record<string, Json>;
};

export async function appendGlobalKnowledgeAuditEvent({ metadata, ...event }: GlobalKnowledgeAuditEvent) {
  const { error } = await createAdminSupabase().from("audit_events").insert({
    institution_id: event.institutionId,
    actor_id: event.actorId,
    action: event.action,
    object_type: event.objectType,
    object_id: event.objectId,
    result: event.result,
    metadata: sanitizeAuditMetadata(metadata) as Json,
  });
  if (error) throw new Error("Unable to append audit event.");
}
