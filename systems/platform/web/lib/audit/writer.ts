import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/database.types";
import { sanitizeAuditMetadata } from "./sanitize";

type TenantAuditEvent = {
  institutionId: string;
  actorId: string;
  action: string;
  objectType: string;
  objectId: string;
  result: "success" | "failure";
  metadata: Record<string, Json>;
};

type PlatformInstitutionCreationFailureAuditEvent = {
  institutionId: null;
  actorId: string;
  action: "institution.created";
  objectType: "institution";
  objectId: string;
  result: "failure";
  metadata: Record<string, Json>;
};

type OwnerAuditEvent = {
  actorId: string;
  actorKind: "platform_admin" | "institution_admin";
  action: string;
  objectType: "knowledge_source" | "web_scrape_job" | "institution";
  objectId: string;
  result: "success" | "failure";
  metadata: Record<string, Json>;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  cacheTags?: string[];
};

export type AuditEventInput =
  TenantAuditEvent | PlatformInstitutionCreationFailureAuditEvent | OwnerAuditEvent;

export type ResourceAuditOwner = {
  actorKind: "platform_admin" | "institution_admin";
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  portal: "platform" | "workspace";
  crossOwner: boolean;
};

export function resolveResourceAuditOwner(event: AuditEventInput): ResourceAuditOwner {
  if ("ownerScope" in event) {
    if (event.ownerScope === "platform" && event.institutionId !== null) {
      throw new Error("RESOURCE_AUDIT_OWNER_INVALID");
    }
    if (event.ownerScope === "institution" && event.institutionId === null) {
      throw new Error("RESOURCE_AUDIT_OWNER_INVALID");
    }
    const portal = event.actorKind === "platform_admin" ? "platform" : "workspace";
    const crossOwner = event.actorKind === "platform_admin" && event.ownerScope === "institution";
    return {
      actorKind: event.actorKind,
      ownerScope: event.ownerScope,
      institutionId: event.institutionId,
      portal,
      crossOwner,
    };
  }
  if (event.institutionId !== null) {
    return {
      actorKind: "institution_admin",
      ownerScope: "institution",
      institutionId: event.institutionId,
      portal: "workspace",
      crossOwner: false,
    };
  }
  return {
    actorKind: "platform_admin",
    ownerScope: "platform",
    institutionId: null,
    portal: "platform",
    crossOwner: false,
  };
}

export async function appendAuditEvent(eventInput: AuditEventInput) {
  const { cacheTags, metadata, ...event } = eventInput as AuditEventInput & {
    cacheTags?: string[];
  };
  const owner = resolveResourceAuditOwner(eventInput);
  const ownerMetadata = {
    ...metadata,
    ...(cacheTags ? { cache_tags: cacheTags } : {}),
    actor_kind: owner.actorKind,
    owner_scope: owner.ownerScope,
    institution_id: owner.institutionId,
    portal: owner.portal,
    crossOwner: owner.crossOwner,
    object: event.objectType,
    lifecycle_result: event.result,
  };
  const { error } = await createAdminSupabase()
    .from("audit_events")
    .insert({
      institution_id: owner.institutionId,
      actor_id: event.actorId,
      action: event.action,
      object_type: event.objectType,
      object_id: event.objectId,
      result: event.result,
      metadata: sanitizeAuditMetadata(ownerMetadata) as Json,
    });
  if (error) throw new Error("Unable to append audit event.");
}
