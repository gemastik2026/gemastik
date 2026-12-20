import "server-only";

import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { auditEventsResponseSchema, institutionRefSchema } from "@/lib/api/schemas";
import { authorizePlatform, authorizeWorkspace } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
import {
  parseResourceOwnerFilter,
  type ResourceOwnerFilter,
} from "@/lib/resources/management-context";
import { sanitizeAuditMetadata } from "./sanitize";
import { isRecord } from "@/lib/validation";
import {
  cursorPage,
  parseCursor,
  validateCursor,
  type CursorPage,
  type StableCursor,
} from "@/lib/management/query";
import {
  AUDIT_PAGE_SIZE,
  pageMeta,
  parsePageParam,
  type PageMeta,
} from "@/lib/management/pagination";

const optionalText = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().trim().max(100).optional(),
);
const optionalIso = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.iso.datetime({ offset: true }).optional(),
);
const auditFilters = z.object({
  actor: z.preprocess((value) => (value === "" ? undefined : value), z.uuid().optional()),
  action: optionalText,
  object: optionalText,
  result: optionalText,
  start: optionalIso,
  end: optionalIso,
  limit: z.coerce.number().int().positive().max(100).catch(50),
});

export type ParsedFilters = z.infer<typeof auditFilters> & {
  cursor: StableCursor | null;
  page: number;
  numbered?: boolean | undefined;
};

export function parseAuditFilters(
  input: Record<string, string | string[] | undefined>,
): ParsedFilters {
  const normalized = Object.fromEntries(
    Object.entries(input).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]),
  );
  if (normalized["limit"] && Number(normalized["limit"]) > 100) normalized["limit"] = "100";
  const page = parsePageParam(input["page"]);
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(normalized["cursor"]), {
      value: z.iso.datetime({ offset: true }),
      id: z.string().min(1).max(50),
    });
  } catch {
    cursor = null;
  }
  const filters = auditFilters.parse(normalized);
  return { ...filters, cursor, page };
}

export type AuditListItem = {
  id: number;
  actorId: string;
  actorName: string | null;
  actorEmail: string;
  action: string;
  objectType: string;
  objectId: string;
  result: string;
  createdAt: string;
  metadata: Record<string, unknown>;
  ownerLabel?: string | undefined;
};

export type AuditOwnerOption = { value: string; label: string };

export type PlatformAuditData = {
  page: CursorPage<AuditListItem> & PageMeta;
  ownerFilter: ResourceOwnerFilter;
  ownerOptions: AuditOwnerOption[];
};

type ReaderDependencies = {
  query: (
    filters: ParsedFilters & {
      institutionId: string;
      institutionSlug?: string | undefined;
    },
  ) => Promise<CursorPage<AuditListItem>>;
};

export function createTenantAuditReader(dependencies: ReaderDependencies) {
  return async (
    actor: VerifiedActor,
    slug: string,
    input: Record<string, string | string[] | undefined>,
  ) => {
    const membership = authorizeTenantAudit(actor, slug);
    return dependencies.query({
      ...parseAuditFilters(input),
      institutionId: membership.institutionId,
      institutionSlug: slug,
    });
  };
}

export type PlatformAuditReaderDependencies = {
  authorize: (actor: VerifiedActor) => void;
  loadOwnerOptions: () => Promise<AuditOwnerOption[]>;
  query: (
    filters: ParsedFilters & { ownerFilter: ResourceOwnerFilter },
  ) => Promise<CursorPage<AuditListItem> & PageMeta>;
};

export function normalizePlatformAuditOwnerFilter(
  filter: ResourceOwnerFilter,
  options: AuditOwnerOption[],
): ResourceOwnerFilter {
  if (filter.kind !== "institution") return filter;
  return options.some((option) => option.value === filter.institutionId) ? filter : { kind: "all" };
}

export function createPlatformAuditReader(dependencies: PlatformAuditReaderDependencies) {
  return async (
    actor: VerifiedActor,
    input: Record<string, string | string[] | undefined>,
  ): Promise<PlatformAuditData> => {
    dependencies.authorize(actor);
    const filters = { ...parseAuditFilters(input), numbered: true };
    const ownerOptions = await dependencies.loadOwnerOptions();
    const ownerFilter = normalizePlatformAuditOwnerFilter(
      parseResourceOwnerFilter(input["owner"]),
      ownerOptions,
    );
    const page = await dependencies.query({ ...filters, ownerFilter });
    return { page, ownerFilter, ownerOptions };
  };
}

function authorizeTenantAudit(actor: VerifiedActor, slug: string) {
  if (actor.globalRole === "platform_admin") throw new Error("institution_admin required");
  const membership = authorizeWorkspace(actor, slug);
  if (membership.role !== "institution_admin") throw new Error("institution_admin required");
  return membership;
}

type AuditQueryRow = {
  id: number;
  institution_id?: string | null | undefined;
  actor_id: string;
  action: string;
  object_type: string;
  object_id: string;
  result: string;
  created_at: string;
  metadata: Json;
  profiles: { display_name: string | null; email: string } | null;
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
    metadata: sanitizeAuditMetadata(isRecord(event.metadata) ? event.metadata : {}),
    ...(ownerLabel ? { ownerLabel } : {}),
  };
}

type AuditApiEvent = {
  id: number;
  institution_id?: string | null | undefined;
  institution_name?: string | null | undefined;
  actor_id: string;
  actor_name?: string | null | undefined;
  actor_email?: string | null | undefined;
  action: string;
  object_type?: string | null | undefined;
  object_id?: string | null | undefined;
  target_type?: string | null | undefined;
  target_id?: string | null | undefined;
  result: string;
  created_at: string;
  metadata?: unknown;
};

function apiEventToAuditItem(event: AuditApiEvent, ownerLabel?: string): AuditListItem {
  const actorFallback = event.actor_id;
  return {
    id: event.id,
    actorId: event.actor_id,
    actorName: event.actor_name ?? event.actor_email ?? actorFallback,
    actorEmail: event.actor_email ?? actorFallback,
    action: event.action,
    objectType: event.object_type ?? event.target_type ?? "unknown",
    objectId: event.object_id ?? event.target_id ?? "",
    result: event.result,
    createdAt: event.created_at,
    metadata: sanitizeAuditMetadata(isRecord(event.metadata) ? event.metadata : {}),
    ...(ownerLabel ? { ownerLabel } : {}),
  };
}

function filterApiEvents(events: AuditApiEvent[], filters: ParsedFilters): AuditApiEvent[] {
  return events.filter((event) => {
    if (filters.actor && event.actor_id !== filters.actor) return false;
    if (filters.action && event.action !== filters.action) return false;
    if (filters.object && (event.object_type ?? event.target_type) !== filters.object) return false;
    if (filters.result && event.result !== filters.result) return false;
    if (filters.start && event.created_at < filters.start) return false;
    if (filters.end && event.created_at > filters.end) return false;
    return true;
  });
}

function pageFromApiEvents(
  events: AuditApiEvent[],
  filters: ParsedFilters,
  labelFor?: (event: AuditApiEvent) => string | undefined,
): CursorPage<AuditListItem> {
  const filtered = filterApiEvents(events, filters).sort((left, right) => {
    const compared = left.created_at.localeCompare(right.created_at) || left.id - right.id;
    return filters.cursor?.direction === "previous" ? compared : -compared;
  });
  let rows = filtered;
  if (filters.cursor) {
    const { value, id } = filters.cursor;
    const cursorId = Number(id);
    rows = rows.filter((event) =>
      filters.cursor?.direction === "previous"
        ? event.created_at > value || (event.created_at === value && event.id > cursorId)
        : event.created_at < value || (event.created_at === value && event.id < cursorId),
    );
  }
  return cursorPage({
    rows: rows
      .slice(0, filters.limit + 1)
      .map((event) => apiEventToAuditItem(event, labelFor?.(event))),
    limit: filters.limit,
    incoming: filters.cursor,
    cursorFor: (row) => ({ value: row.createdAt, id: String(row.id) }),
  });
}

async function queryTenantAudit(
  filters: ParsedFilters & {
    institutionId: string;
    institutionSlug?: string | undefined;
  },
) {
  if (!filters.institutionSlug) throw new Error("Audit tidak dapat dimuat.");
  const result = await apiServerRequestData(
    `/api/workspaces/${filters.institutionSlug}/audit?limit=200`,
    auditEventsResponseSchema,
  );
  if (!result.ok || !result.data) throw new Error("Audit tidak dapat dimuat.");
  return pageFromApiEvents(result.data.events, filters);
}

export const listTenantAuditEvents = createTenantAuditReader({
  query: queryTenantAudit,
});

export async function loadPlatformAuditOwnerOptions(): Promise<AuditOwnerOption[]> {
  try {
    const result = await apiServerRequestData(
      "/api/platform/institutions",
      z.object({ institutions: z.array(institutionRefSchema) }),
    );
    if (!result.ok || !result.data) throw new Error("Audit tidak dapat dimuat.");
    return result.data.institutions
      .map((institution) => ({
        value: institution.id,
        label: institution.name,
      }))
      .sort((left, right) => new Intl.Collator("id").compare(left.label, right.label));
  } catch {
    throw new Error("Audit tidak dapat dimuat.");
  }
}

type PlatformAuditQueryFilters = ParsedFilters & {
  ownerFilter: ResourceOwnerFilter;
};

export async function queryPlatformAudit(
  filters: PlatformAuditQueryFilters,
): Promise<CursorPage<AuditListItem> & PageMeta> {
  try {
    if (!filters.numbered) {
      const legacy = await apiServerRequestData(
        "/api/platform/audit?limit=200",
        auditEventsResponseSchema,
      );
      if (!legacy.ok || !legacy.data) throw new Error("Audit tidak dapat dimuat.");
      const events = legacy.data.events.filter((event) => {
        if (filters.ownerFilter.kind === "platform") return event.institution_id === null;
        if (filters.ownerFilter.kind === "institution") {
          return event.institution_id === filters.ownerFilter.institutionId;
        }
        return true;
      });
      const page = pageFromApiEvents(events, filters, (event) =>
        event.institution_id === null
          ? "Platform"
          : (event.institution_name ?? "Instansi tidak tersedia"),
      );
      return {
        ...page,
        ...pageMeta(filters.page, AUDIT_PAGE_SIZE, events.length),
      };
    }
    const params = new URLSearchParams({
      mode: "numbered",
      page: String(filters.page),
      pageSize: String(AUDIT_PAGE_SIZE),
    });
    if (filters.actor) params.set("actor", filters.actor);
    if (filters.action) params.set("action", filters.action);
    if (filters.object) params.set("object", filters.object);
    if (filters.result) params.set("result", filters.result);
    if (filters.start) params.set("start", filters.start);
    if (filters.end) params.set("end", filters.end);
    if (filters.ownerFilter.kind === "platform") params.set("owner", "platform");
    if (filters.ownerFilter.kind === "institution") {
      params.set("owner", filters.ownerFilter.institutionId);
    }
    const result = await apiServerRequestData(
      `/api/platform/audit?${params.toString()}`,
      auditEventsResponseSchema,
    );
    if (!result.ok || !result.data) throw new Error("Audit tidak dapat dimuat.");
    const items = result.data.events
      .filter((event) => {
        if (filters.ownerFilter.kind === "platform") return event.institution_id === null;
        if (filters.ownerFilter.kind === "institution") {
          return event.institution_id === filters.ownerFilter.institutionId;
        }
        return true;
      })
      .map((event) =>
        apiEventToAuditItem(
          event,
          event.institution_id === null
            ? "Platform"
            : (event.institution_name ?? "Instansi tidak tersedia"),
        ),
      );
    const meta = pageMeta(
      result.data.page ?? filters.page,
      result.data.pageSize ?? AUDIT_PAGE_SIZE,
      result.data.totalItems ?? items.length,
    );
    return {
      items,
      nextCursor: null,
      previousCursor: null,
      ...meta,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "Audit tidak dapat dimuat.") throw error;
    throw new Error("Audit tidak dapat dimuat.");
  }
}

export const listPlatformAuditEvents = createPlatformAuditReader({
  authorize: (actor) => {
    authorizePlatform(actor);
  },
  loadOwnerOptions: loadPlatformAuditOwnerOptions,
  query: queryPlatformAudit,
});
