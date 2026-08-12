import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";
import { authorizePlatform, authorizeWorkspace } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/database.types";
import { parseResourceOwnerFilter, type ResourceOwnerFilter } from "@/lib/resources/management-context";
import { z } from "zod";
import { sanitizeAuditMetadata } from "./sanitize";
import { cursorPage, parseCursor, quotePostgrestValue, validateCursor, type CursorPage, type StableCursor } from "@/lib/management/query";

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

/** Owner-aware resource audit. actorKind is the verified management actor
 * kind; ownerScope/institutionId describe the TARGET resource owner (a Platform
 * admin may operate cross-owner). portal and crossOwner are derived to mirror
 * private.append_resource_audit. */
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
  /** Cache tags invalidated by the mutation, recorded for observability. */
  cacheTags?: string[];
};

export type AuditEventInput = TenantAuditEvent | PlatformInstitutionCreationFailureAuditEvent | OwnerAuditEvent;

export type ResourceAuditOwner = {
  actorKind: "platform_admin" | "institution_admin";
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  portal: "platform" | "workspace";
  crossOwner: boolean;
};

/** Resolves the owner fields of an audit row, mirroring
 * private.append_resource_audit: a Platform actor gets portal 'platform' and
 * crossOwner true when it targets an institution resource; an institution actor
 * gets portal 'workspace' with crossOwner false. Owner scope/id mismatches
 * (RESOURCE_AUDIT_OWNER_INVALID) and missing actor-kind derivation fail closed
 * before any write. */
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
  const { cacheTags, metadata, ...event } = eventInput as AuditEventInput & { cacheTags?: string[] };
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
  const { error } = await createAdminSupabase().from("audit_events").insert({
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

const optionalText = z.preprocess((value) => value === "" ? undefined : value, z.string().trim().max(100).optional());
const optionalIso = z.preprocess((value) => value === "" ? undefined : value, z.string().datetime({ offset: true }).optional());
const auditFilters = z.object({
  actor: z.preprocess((value) => value === "" ? undefined : value, z.string().uuid().optional()),
  action: optionalText,
  object: optionalText,
  result: optionalText,
  start: optionalIso,
  end: optionalIso,
  limit: z.coerce.number().int().positive().max(100).catch(50),
});

export type ParsedFilters = z.infer<typeof auditFilters> & { cursor: StableCursor | null };

export function parseAuditFilters(input: Record<string, string | string[] | undefined>): ParsedFilters {
  const normalized = Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]),
  );
  if (normalized.limit && Number(normalized.limit) > 100) normalized.limit = "100";
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(normalized.cursor), {
      value: z.iso.datetime({ offset: true }),
      id: z.string().min(1).max(50),
    });
  } catch { cursor = null; }
  const filters = auditFilters.parse(normalized);
  return { ...filters, cursor };
}

export type AuditListItem = {
  id: number; actorId: string; actorName: string | null; actorEmail: string;
  action: string; objectType: string; objectId: string; result: string;
  createdAt: string; metadata: Record<string, Json>; ownerLabel?: string;
};

export type AuditOwnerOption = { value: string; label: string };

export type PlatformAuditData = {
  page: CursorPage<AuditListItem>;
  ownerFilter: ResourceOwnerFilter;
  ownerOptions: AuditOwnerOption[];
};

type ReaderDependencies = {
  query: (filters: ParsedFilters & { institutionId: string }) => Promise<CursorPage<AuditListItem>>;
};

export function createTenantAuditReader(dependencies: ReaderDependencies) {
  return async (actor: VerifiedActor, slug: string, input: Record<string, string | string[] | undefined>) => {
    const membership = authorizeTenantAudit(actor, slug);
    return dependencies.query({ ...parseAuditFilters(input), institutionId: membership.institutionId });
  };
}

export type PlatformAuditReaderDependencies = {
  authorize: (actor: VerifiedActor) => void;
  loadOwnerOptions: () => Promise<AuditOwnerOption[]>;
  query: (filters: ParsedFilters & { ownerFilter: ResourceOwnerFilter }) => Promise<CursorPage<AuditListItem>>;
};

export function normalizePlatformAuditOwnerFilter(
  filter: ResourceOwnerFilter,
  options: AuditOwnerOption[],
): ResourceOwnerFilter {
  if (filter.kind !== "institution") return filter;
  return options.some((option) => option.value === filter.institutionId)
    ? filter
    : { kind: "all" };
}

export function createPlatformAuditReader(
  dependencies: PlatformAuditReaderDependencies,
) {
  return async (
    actor: VerifiedActor,
    input: Record<string, string | string[] | undefined>,
  ): Promise<PlatformAuditData> => {
    dependencies.authorize(actor);
    const filters = parseAuditFilters(input);
    const ownerOptions = await dependencies.loadOwnerOptions();
    const ownerFilter = normalizePlatformAuditOwnerFilter(
      parseResourceOwnerFilter(input.owner),
      ownerOptions,
    );
    const page = await dependencies.query({ ...filters, ownerFilter });
    return { page, ownerFilter, ownerOptions };
  };
}

export function authorizeTenantAudit(actor: VerifiedActor, slug: string) {
  if (actor.globalRole === "platform_admin") throw new Error("institution_admin required");
  const membership = authorizeWorkspace(actor, slug);
  if (membership.role !== "institution_admin") throw new Error("institution_admin required");
  return membership;
}

type AuditQueryRow = {
  id: number; institution_id?: string | null; actor_id: string; action: string; object_type: string; object_id: string;
  result: string; created_at: string; metadata: Json; profiles: { display_name: string | null; email: string } | null;
};

export function toAuditListItem(event: AuditQueryRow, ownerLabel?: string): AuditListItem {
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
    ...(ownerLabel ? { ownerLabel } : {}),
  };
}

async function queryTenantAudit(filters: ParsedFilters & { institutionId: string }) {
  const supabase = await createServerSupabase();
  const backwards = filters.cursor?.direction === "previous";

  let query = supabase.from("audit_events")
    .select("id,actor_id,action,object_type,object_id,result,created_at,metadata,profiles(display_name,email)")
    .eq("institution_id", filters.institutionId)
    .order("created_at", { ascending: backwards })
    .order("id", { ascending: backwards })
    .limit(filters.limit + 1);

  if (filters.actor) query = query.eq("actor_id", filters.actor);
  if (filters.action) query = query.eq("action", filters.action);
  if (filters.object) query = query.eq("object_type", filters.object);
  if (filters.result) query = query.eq("result", filters.result);
  if (filters.start) query = query.gte("created_at", filters.start);
  if (filters.end) query = query.lte("created_at", filters.end);
  if (filters.cursor) {
    const operator = backwards ? "gt" : "lt";
    const value = quotePostgrestValue(filters.cursor.value);
    query = query.or(`created_at.${operator}.${value},and(created_at.eq.${value},id.${operator}.${filters.cursor.id})`);
  }

  const { data, error } = await query;
  if (error) throw new Error("Audit tidak dapat dimuat.");

  return cursorPage({
    rows: data.map((event) => toAuditListItem(event)),
    limit: filters.limit,
    incoming: filters.cursor,
    cursorFor: (row) => ({ value: row.createdAt, id: String(row.id) }),
  });
}

export const listTenantAuditEvents = createTenantAuditReader({ query: queryTenantAudit });

export async function loadPlatformAuditOwnerOptions(): Promise<AuditOwnerOption[]> {
  try {
    const { data, error } = await createAdminSupabase()
      .from("institutions")
      .select("id,name");
    if (error) throw error;
    return (data ?? [])
      .map((institution) => ({ value: institution.id, label: institution.name }))
      .sort((left, right) => new Intl.Collator("id").compare(left.label, right.label));
  } catch {
    throw new Error("Audit tidak dapat dimuat.");
  }
}

type PlatformAuditQueryFilters = ParsedFilters & { ownerFilter: ResourceOwnerFilter };

export async function queryPlatformAudit(filters: PlatformAuditQueryFilters): Promise<CursorPage<AuditListItem>> {
  try {
    const supabase = createAdminSupabase();
    const backwards = filters.cursor?.direction === "previous";
    let query = supabase.from("audit_events")
      .select("id,institution_id,actor_id,action,object_type,object_id,result,created_at,metadata,profiles(display_name,email)")
      .order("created_at", { ascending: backwards })
      .order("id", { ascending: backwards })
      .limit(filters.limit + 1);

    if (filters.ownerFilter.kind === "platform") query = query.is("institution_id", null);
    if (filters.ownerFilter.kind === "institution") query = query.eq("institution_id", filters.ownerFilter.institutionId);
    if (filters.actor) query = query.eq("actor_id", filters.actor);
    if (filters.action) query = query.eq("action", filters.action);
    if (filters.object) query = query.eq("object_type", filters.object);
    if (filters.result) query = query.eq("result", filters.result);
    if (filters.start) query = query.gte("created_at", filters.start);
    if (filters.end) query = query.lte("created_at", filters.end);
    if (filters.cursor) {
      const operator = backwards ? "gt" : "lt";
      const value = quotePostgrestValue(filters.cursor.value);
      query = query.or(`created_at.${operator}.${value},and(created_at.eq.${value},id.${operator}.${filters.cursor.id})`);
    }

    const { data, error } = await query;
    if (error) throw error;
    const rows = data ?? [];
    const institutionIds = [...new Set(rows
      .map((event) => event.institution_id)
      .filter((institutionId): institutionId is string => institutionId !== null))];
    const institutionNames = new Map<string, string>();
    if (institutionIds.length > 0) {
      const { data: institutions, error: institutionsError } = await supabase
        .from("institutions")
        .select("id,name")
        .in("id", institutionIds);
      if (institutionsError) throw institutionsError;
      for (const institution of institutions ?? []) institutionNames.set(institution.id, institution.name);
    }

    return cursorPage({
      rows: rows.map((event) => toAuditListItem(
        event,
        event.institution_id === null
          ? "Platform"
          : institutionNames.get(event.institution_id) ?? "Instansi tidak tersedia",
      )),
      limit: filters.limit,
      incoming: filters.cursor,
      cursorFor: (row) => ({ value: row.createdAt, id: String(row.id) }),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Audit tidak dapat dimuat.") throw error;
    throw new Error("Audit tidak dapat dimuat.");
  }
}

export const listPlatformAuditEvents = createPlatformAuditReader({
  authorize: (actor) => { authorizePlatform(actor); },
  loadOwnerOptions: loadPlatformAuditOwnerOptions,
  query: queryPlatformAudit,
});
