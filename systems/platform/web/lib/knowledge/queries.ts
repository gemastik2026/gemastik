import "server-only";

import { z } from "zod";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  cursorPage,
  escapePostgrestLike,
  parseCursor,
  quotePostgrestValue,
  readSearchParam,
  validateCursor,
  type CursorPage,
  type SearchParamValue,
  type StableCursor,
} from "@/lib/management/query";
import {
  isTrustedManagementActorContext,
  type ManagementActorContext,
  type ResourceOwnerFilter,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import type {
  KnowledgeItemListItem,
  KnowledgePublicationAction,
  KnowledgePublicationState,
  KnowledgeProcessingStatus,
  KnowledgeSourceKind,
  KnowledgeSourceListItem,
} from "./types";

export const KNOWLEDGE_ITEM_PAGE_SIZE = 25;

export const SAFE_KNOWLEDGE_ITEM_COLUMNS = [
  "id", "title", "kind", "indexed_revision_id", "active_revision_id",
  "publication_action", "publication_failure_code", "updated_at",
].join(",");

const itemCursorSchema = {
  value: z.iso.datetime({ offset: true }),
  id: z.uuid(),
};

export type KnowledgeItemsQuery = {
  status: KnowledgePublicationState | null;
  cursor: string | null;
};

export type KnowledgeItemCounts = {
  published: number;
  unpublished: number;
};

/** Compatibility contract for the original source intake collection. */
export type KnowledgeCollectionQuery = {
  search?: string;
  type?: KnowledgeSourceKind;
  status?: KnowledgeProcessingStatus;
  cursor: StableCursor | null;
  limit: 25;
};

export type KnowledgeCollectionItem = KnowledgeSourceListItem & {
  owner: ResourceOwnerSummary;
};

export type KnowledgeCollectionPage = CursorPage<KnowledgeCollectionItem> & {
  hasActiveJobs: boolean;
  filtered: boolean;
  statusCounts: Record<KnowledgeProcessingStatus, number>;
  totalCount: number;
};

export type KnowledgeCollectionPort = {
  list(input: {
    ownerFilter: ResourceOwnerFilter;
    search?: string;
    type?: KnowledgeSourceKind;
    status?: KnowledgeProcessingStatus;
    cursor: StableCursor | null;
    limit: number;
    order: Array<{ column: string; ascending: boolean }>;
  }): Promise<{ items: KnowledgeCollectionItem[]; totalCount: number }>;
  statusCounts(input: {
    ownerFilter: ResourceOwnerFilter;
  }): Promise<Record<KnowledgeProcessingStatus, number>>;
};

export type KnowledgeItemQueryChain = {
  select(columns: string): KnowledgeItemQueryChain;
  eq(column: string, value: unknown): KnowledgeItemQueryChain;
  not(column: string, op: string, value: unknown): KnowledgeItemQueryChain;
  is(column: string, value: null): KnowledgeItemQueryChain;
  order(column: string, options: { ascending: boolean }): KnowledgeItemQueryChain;
  limit(count: number): KnowledgeItemQueryChain;
  or(expression: string): KnowledgeItemQueryChain;
  then<T>(
    onfulfilled: (value: { data: Array<Record<string, unknown>> | null; error: { message: string } | null }) => T | PromiseLike<T>,
  ): Promise<T>;
};

export type KnowledgeItemQueryDb = {
  from(table: string): KnowledgeItemQueryChain;
};

export function parseKnowledgeItemsQuery(input: Record<string, SearchParamValue>): KnowledgeItemsQuery {
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "published" || statusValue === "unpublished" ? statusValue : null;
  return { status, cursor: readSearchParam(input.cursor) ?? null };
}

export function parseKnowledgeCollectionQuery(input: Record<string, SearchParamValue>): KnowledgeCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const typeValue = readSearchParam(input.type);
  const type = typeValue === "file" || typeValue === "text" || typeValue === "url" || typeValue === "web"
    ? typeValue
    : undefined;
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "uploaded" || statusValue === "parsing"
    || statusValue === "awaiting_review" || statusValue === "rejected"
    || statusValue === "approved" || statusValue === "indexing"
    || statusValue === "ready" || statusValue === "parse_failed"
    || statusValue === "index_failed" || statusValue === "pending"
    || statusValue === "processing" || statusValue === "failed"
    || statusValue === "superseded"
    ? statusValue
    : undefined;
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input.cursor)), {
      value: z.iso.datetime({ offset: true }),
      id: z.uuid(),
    });
  } catch {
    cursor = null;
  }
  return { search, type, status, cursor, limit: 25 };
}

export function getKnowledgeItemsQuery(
  db: KnowledgeItemQueryDb,
  input: { spaceId: string; status: KnowledgePublicationState | null; cursor: StableCursor | null },
): KnowledgeItemQueryChain {
  const backwards = input.cursor?.direction === "previous";
  let query = db
    .from("knowledge_sources")
    .select(SAFE_KNOWLEDGE_ITEM_COLUMNS)
    .eq("knowledge_space_id", input.spaceId)
    .eq("is_active", true)
    .not("indexed_revision_id", "is", null)
    .order("updated_at", { ascending: backwards })
    .order("id", { ascending: backwards })
    .limit(KNOWLEDGE_ITEM_PAGE_SIZE + 1);
  if (input.status === "published") query = query.not("active_revision_id", "is", null);
  if (input.status === "unpublished") query = query.is("active_revision_id", null);
  if (input.cursor) {
    const operator = backwards ? "gt" : "lt";
    const value = quotePostgrestValue(input.cursor.value);
    query = query.or(`updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${input.cursor.id})`);
  }
  return query;
}

function mapKnowledgeItemRow(row: Record<string, unknown>): KnowledgeItemListItem {
  const activeRevisionId = (row.active_revision_id as string | null) ?? null;
  return {
    id: row.id as string,
    title: row.title as string,
    kind: row.kind as KnowledgeItemListItem["kind"],
    publicationState: activeRevisionId ? "published" : "unpublished",
    pendingAction: (row.publication_action as KnowledgePublicationAction | null) ?? null,
    indexedRevisionId: row.indexed_revision_id as string,
    activeRevisionId,
    updatedAt: row.updated_at as string,
  };
}

export async function getKnowledgeItems(input: {
  spaceId: string;
  status: KnowledgePublicationState | null;
  cursor: string | null;
}): Promise<CursorPage<KnowledgeItemListItem>> {
  const parsed = parseKnowledgeItemsQuery({ status: input.status ?? undefined, cursor: input.cursor ?? undefined });
  let stable: StableCursor | null = null;
  try { stable = validateCursor(parseCursor(parsed.cursor ?? undefined), itemCursorSchema); } catch { stable = null; }
  const supabase = createAdminSupabase();
  const query = getKnowledgeItemsQuery(supabase as unknown as KnowledgeItemQueryDb, {
    spaceId: input.spaceId,
    status: parsed.status,
    cursor: stable,
  });
  const { data, error } = await query;
  if (error) throw new Error("Item pengetahuan tidak dapat dimuat.");
  const items = ((data ?? []) as Array<Record<string, unknown>>).map(mapKnowledgeItemRow);
  return cursorPage({
    rows: items,
    limit: KNOWLEDGE_ITEM_PAGE_SIZE,
    incoming: stable,
    cursorFor: (item) => ({ value: item.updatedAt, id: item.id }),
  });
}

export async function getKnowledgeItemCounts(spaceId: string): Promise<KnowledgeItemCounts> {
  const [{ count: published }, { count: unpublished }] = await Promise.all([
    createAdminSupabase().from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .not("active_revision_id", "is", null),
    createAdminSupabase().from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .is("active_revision_id", null),
  ]);
  return { published: published ?? 0, unpublished: unpublished ?? 0 };
}

type LooseQueryResult<T> = {
  data: T;
  error: { message: string } | null;
  count?: number | null;
};
type LooseQuery = {
  select(columns: string, options?: { count?: "exact"; head?: boolean }): LooseQuery;
  eq(column: string, value: unknown): LooseQuery;
  is(column: string, value: null): LooseQuery;
  in(column: string, values: string[]): LooseQuery;
  ilike(column: string, value: string): LooseQuery;
  or(expression: string): LooseQuery;
  order(column: string, options?: { ascending?: boolean }): LooseQuery;
  limit(count: number): LooseQuery;
  then<TResult1 = LooseQueryResult<unknown>, TResult2 = never>(
    onfulfilled?: ((value: LooseQueryResult<unknown>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2>;
};

function looseFrom(
  client: ReturnType<typeof createAdminSupabase>,
  table: string,
): LooseQuery {
  return client.from(table as never) as unknown as LooseQuery;
}

function effectiveOwnerFilter(
  management: ManagementActorContext,
  requested: ResourceOwnerFilter,
): ResourceOwnerFilter {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  return management.kind === "platform_admin"
    ? requested
    : { kind: "institution", institutionId: management.scope.institutionId };
}

function ownerMatches(
  owner: ResourceOwnerSummary,
  filter: ResourceOwnerFilter,
): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "platform") {
    return owner.ownerScope === "platform" && owner.institutionId === null;
  }
  return owner.ownerScope === "institution"
    && owner.institutionId === filter.institutionId;
}

type SpaceRow = {
  id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

function ownerSummary(
  space: Pick<SpaceRow, "owner_scope" | "institution_id">,
  institutions: Map<string, InstitutionRow>,
): ResourceOwnerSummary {
  if (space.owner_scope === "platform" && space.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  const institution = space.institution_id
    ? institutions.get(space.institution_id)
    : undefined;
  if (space.owner_scope !== "institution" || !space.institution_id || !institution) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  return {
    ownerScope: "institution",
    institutionId: space.institution_id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  };
}

async function loadSpaces(
  supabase: ReturnType<typeof createAdminSupabase>,
  spaceIds: string[],
): Promise<Map<string, SpaceRow>> {
  const ids = [...new Set(spaceIds)];
  if (ids.length === 0) return new Map();
  const { data, error } = await looseFrom(supabase, "knowledge_spaces")
    .select("id,owner_scope,institution_id")
    .in("id", ids);
  if (error) throw new Error("Label pemilik Knowledge tidak dapat dimuat.");
  return new Map(((data ?? []) as SpaceRow[]).map((row) => [row.id, row]));
}

async function loadInstitutions(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionIds: string[],
): Promise<Map<string, InstitutionRow>> {
  const ids = [...new Set(institutionIds)];
  if (ids.length === 0) return new Map();
  const { data, error } = await looseFrom(supabase, "institutions")
    .select("id,slug,name,status")
    .in("id", ids);
  if (error) throw new Error("Label pemilik Knowledge tidak dapat dimuat.");
  return new Map(((data ?? []) as InstitutionRow[]).map((row) => [row.id, row]));
}

const KNOWLEDGE_STATUSES: KnowledgeProcessingStatus[] = [
  "uploaded", "parsing", "awaiting_review", "rejected", "approved", "indexing",
  "ready", "parse_failed", "index_failed", "pending", "processing", "failed", "superseded",
];

function hasActiveJobs(statusCounts: Record<KnowledgeProcessingStatus, number>): boolean {
  return statusCounts.uploaded + statusCounts.parsing + statusCounts.indexing
    + statusCounts.pending + statusCounts.processing > 0;
}

function createSupabaseKnowledgeCollectionPort(): KnowledgeCollectionPort {
  const supabase = createAdminSupabase();

  async function resolveSpaceIds(ownerFilter: ResourceOwnerFilter): Promise<string[]> {
    let request = looseFrom(supabase, "knowledge_spaces").select("id");
    if (ownerFilter.kind === "platform") {
      request = request.eq("owner_scope", "platform").is("institution_id", null);
    } else if (ownerFilter.kind === "institution") {
      request = request
        .eq("owner_scope", "institution")
        .eq("institution_id", ownerFilter.institutionId);
    }
    const { data, error } = await request;
    if (error) throw new Error("Koleksi sumber pengetahuan tidak dapat dimuat.");
    return ((data ?? []) as Array<{ id: string }>).map((row) => row.id);
  }

  return {
    async list(input) {
      const spaceIds = await resolveSpaceIds(input.ownerFilter);
      if (spaceIds.length === 0) return { items: [], totalCount: 0 };

      let request = looseFrom(supabase, "knowledge_sources")
        .select(
          "id,title,kind,status,updated_at,knowledge_space_id",
          { count: "exact" },
        )
        .in("knowledge_space_id", spaceIds)
        .eq("is_active", true);
      if (input.search) {
        request = request.ilike("title", `%${escapePostgrestLike(input.search)}%`);
      }
      if (input.type) request = request.eq("kind", input.type as never);
      if (input.status) request = request.eq("status", input.status as never);
      if (input.cursor) {
        const backwards = input.cursor.direction === "previous";
        const operator = backwards ? "lt" : "gt";
        const value = quotePostgrestValue(input.cursor.value);
        request = request.or(
          `updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${input.cursor.id})`,
        );
      }
      for (const order of input.order) {
        request = request.order(order.column, { ascending: order.ascending });
      }
      const { data, error, count } = await request.limit(input.limit);
      if (error) throw new Error("Daftar sumber pengetahuan tidak dapat dimuat.");
      const rows = (data ?? []) as Array<Record<string, unknown>>;
      const spaceRows = await loadSpaces(
        supabase,
        rows.flatMap((row) => typeof row.knowledge_space_id === "string" ? [row.knowledge_space_id] : []),
      );
      const institutions = await loadInstitutions(
        supabase,
        [...spaceRows.values()].flatMap((row) => row.institution_id ? [row.institution_id] : []),
      );
      return {
        items: rows.map((row) => {
          const space = spaceRows.get(row.knowledge_space_id as string);
          if (!space) throw new Error("RESOURCE_OWNER_INVALID");
          return {
            id: row.id as string,
            title: row.title as string,
            kind: row.kind as KnowledgeSourceKind,
            status: row.status as KnowledgeProcessingStatus,
            updatedAt: row.updated_at as string,
            owner: ownerSummary(space, institutions),
          };
        }),
        totalCount: typeof count === "number" ? count : rows.length,
      };
    },

    async statusCounts(input) {
      const spaceIds = await resolveSpaceIds(input.ownerFilter);
      if (spaceIds.length === 0) {
        return Object.fromEntries(KNOWLEDGE_STATUSES.map((status) => [status, 0])) as Record<KnowledgeProcessingStatus, number>;
      }
      const counts = await Promise.all(KNOWLEDGE_STATUSES.map(async (status) => {
        const { count } = await looseFrom(supabase, "knowledge_sources")
          .select("id", { head: true, count: "exact" })
          .in("knowledge_space_id", spaceIds)
          .eq("is_active", true)
          .eq("status", status as never);
        return [status, count ?? 0] as const;
      }));
      return Object.fromEntries(counts) as Record<KnowledgeProcessingStatus, number>;
    },
  };
}

export function parseKnowledgeOwnerFilter(value: SearchParamValue): ResourceOwnerFilter {
  const normalized = readSearchParam(value);
  if (!normalized || normalized === "all") return { kind: "all" };
  if (normalized === "platform") return { kind: "platform" };
  return z.uuid().safeParse(normalized).success
    ? { kind: "institution", institutionId: normalized }
    : { kind: "all" };
}

export async function queryKnowledgeCollection(input: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  query: KnowledgeCollectionQuery;
  port: KnowledgeCollectionPort;
}): Promise<KnowledgeCollectionPage> {
  const effectiveFilter = effectiveOwnerFilter(input.management, input.ownerFilter);
  const backwards = input.query.cursor?.direction === "previous";
  const result = await input.port.list({
    ownerFilter: effectiveFilter,
    search: input.query.search,
    type: input.query.type,
    status: input.query.status,
    cursor: input.query.cursor,
    limit: input.query.limit + 1,
    order: [
      { column: "updated_at", ascending: backwards },
      { column: "id", ascending: backwards },
    ],
  });
  const allowedRows = result.items.filter((item) => ownerMatches(item.owner, effectiveFilter));
  const page = cursorPage({
    rows: allowedRows,
    limit: input.query.limit,
    incoming: input.query.cursor,
    cursorFor: (item) => ({ value: item.updatedAt, id: item.id }),
  });
  const statusCounts = await input.port.statusCounts({ ownerFilter: effectiveFilter });
  return {
    ...page,
    hasActiveJobs: hasActiveJobs(statusCounts),
    filtered: Boolean(
      input.query.search
      || input.query.type
      || input.query.status
      || (input.management.kind === "platform_admin" && input.ownerFilter.kind !== "all"),
    ),
    statusCounts,
    totalCount: allowedRows.length === result.items.length
      ? result.totalCount
      : allowedRows.length,
  };
}

export async function getKnowledgeCollection(input: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  query: KnowledgeCollectionQuery;
}): Promise<KnowledgeCollectionPage> {
  return queryKnowledgeCollection({
    ...input,
    port: createSupabaseKnowledgeCollectionPort(),
  });
}

export async function getKnowledgeOwnerFilterOptions(
  management: ManagementActorContext,
): Promise<ResourceOwnerSummary[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  if (management.kind !== "platform_admin") return [];
  const { data, error } = await looseFrom(createAdminSupabase(), "institutions")
    .select("id,slug,name,status")
    .order("name", { ascending: true });
  if (error) throw new Error("Daftar pemilik Knowledge tidak dapat dimuat.");
  return ((data ?? []) as InstitutionRow[]).map((institution) => ({
    ownerScope: "institution" as const,
    institutionId: institution.id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  }));
}
