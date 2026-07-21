import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { authorizeWorkspace } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import { z } from "zod";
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

export type AuditEventInput = TenantAuditEvent | PlatformInstitutionCreationFailureAuditEvent;

export async function appendAuditEvent({ metadata, ...event }: AuditEventInput) {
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

const optionalText = z.preprocess((value) => value === "" ? undefined : value, z.string().trim().max(100).optional());
const optionalIso = z.preprocess((value) => value === "" ? undefined : value, z.string().datetime({ offset: true }).optional());
const cursorInput = z.string().max(140).refine((value) => {
  const [timestamp, id, extra] = value.split("|");
  return extra === undefined && /^\d+$/.test(id ?? "") && z.iso.datetime({ offset: true }).safeParse(timestamp).success;
}, "Cursor audit tidak valid.");
const auditFilters = z.object({
  actor: z.preprocess((value) => value === "" ? undefined : value, z.string().uuid().optional()),
  action: optionalText,
  object: optionalText,
  result: optionalText,
  start: optionalIso,
  end: optionalIso,
  cursor: z.preprocess((value) => value === "" ? undefined : value, cursorInput.optional()),
  limit: z.coerce.number().int().positive().max(100).catch(50),
});

export type AuditFilters = z.infer<typeof auditFilters>;
export function parseAuditFilters(input: Record<string, string | string[] | undefined>): AuditFilters {
  const normalized = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]));
  if (normalized.limit && Number(normalized.limit) > 100) normalized.limit = "100";
  return auditFilters.parse(normalized);
}

export type AuditListItem = {
  id: number; actorId: string; actorName: string | null; actorEmail: string;
  action: string; objectType: string; objectId: string; result: string;
  createdAt: string; metadata: Record<string, Json>;
};

type ReaderDependencies = {
  query: (filters: AuditFilters & { institutionId: string }) => Promise<{ rows: AuditListItem[]; nextCursor: string | null }>;
};

export function createTenantAuditReader(dependencies: ReaderDependencies) {
  return async (actor: VerifiedActor, slug: string, input: Record<string, string | string[] | undefined>) => {
    const membership = authorizeTenantAudit(actor, slug);
    return dependencies.query({ ...parseAuditFilters(input), institutionId: membership.institutionId });
  };
}

export function authorizeTenantAudit(actor: VerifiedActor, slug: string) {
  if (actor.globalRole === "platform_admin") throw new Error("institution_admin required");
  const membership = authorizeWorkspace(actor, slug);
  if (membership.role !== "institution_admin") throw new Error("institution_admin required");
  return membership;
}

type AuditQueryRow = {
  id: number; actor_id: string; action: string; object_type: string; object_id: string;
  result: string; created_at: string; metadata: Json; profiles: { display_name: string | null; email: string } | null;
};

export function toAuditListItem(event: AuditQueryRow): AuditListItem {
  const actorFallback = event.actor_id;
  return {
    id: event.id,
    actorId: event.actor_id,
    actorName: event.profiles?.display_name ?? event.profiles?.email ?? actorFallback,
    actorEmail: event.profiles?.email ?? actorFallback,
    action: event.action,
    objectType: event.object_type,
    objectId: event.object_id,
    result: event.result,
    createdAt: event.created_at,
    metadata: sanitizeAuditMetadata((event.metadata ?? {}) as Record<string, unknown>) as Record<string, Json>,
  };
}

async function queryTenantAudit(filters: AuditFilters & { institutionId: string }) {
  const supabase = await createServerSupabase();
  let query = supabase.from("audit_events")
    .select("id,actor_id,action,object_type,object_id,result,created_at,metadata,profiles(display_name,email)")
    .eq("institution_id", filters.institutionId)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(filters.limit + 1);
  if (filters.actor) query = query.eq("actor_id", filters.actor);
  if (filters.action) query = query.eq("action", filters.action);
  if (filters.object) query = query.eq("object_type", filters.object);
  if (filters.result) query = query.eq("result", filters.result);
  if (filters.start) query = query.gte("created_at", filters.start);
  if (filters.end) query = query.lte("created_at", filters.end);
  if (filters.cursor) {
    const [createdAt, id] = filters.cursor.split("|");
    if (createdAt && id && /^\d+$/.test(id)) query = query.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`);
  }
  const { data, error } = await query;
  if (error) throw new Error("Audit tidak dapat dimuat.");
  const page = data.slice(0, filters.limit);
  const last = page.at(-1);
  return {
    rows: page.map(toAuditListItem),
    nextCursor: data.length > filters.limit && last ? `${last.created_at}|${last.id}` : null,
  };
}

export const listTenantAuditEvents = createTenantAuditReader({ query: queryTenantAudit });
