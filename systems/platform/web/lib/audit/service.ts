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

export {
  appendAuditEvent,
  resolveResourceAuditOwner,
  type AuditEventInput,
  type ResourceAuditOwner,
} from "./writer";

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
