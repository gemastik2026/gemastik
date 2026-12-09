import "server-only";

import { z } from "zod";
import { apiServerRequest } from "@/lib/api/server-request";
import { createAdminSupabase } from "@/lib/supabase/admin";
import {
  cursorPage,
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
import { DEFAULT_PAGE_SIZE, pageMeta, parsePageParam } from "@/lib/management/pagination";

export const KNOWLEDGE_ITEM_PAGE_SIZE = 25;

export const SAFE_KNOWLEDGE_ITEM_COLUMNS = [
  "id",
  "title",
  "kind",
  "indexed_revision_id",
  "active_revision_id",
  "publication_action",
  "publication_failure_code",
  "updated_at",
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
  page?: number;
  pageSize?: number;
  limit: number;
};

export type KnowledgeCollectionItem = KnowledgeSourceListItem & {
  owner: ResourceOwnerSummary;
};

export type KnowledgeCollectionPage = CursorPage<KnowledgeCollectionItem> & {
  hasActiveJobs: boolean;
  filtered: boolean;
  statusCounts: Record<KnowledgeProcessingStatus, number>;
  totalCount: number;
  page?: number;
  pageSize?: number;
  totalItems?: number;
  totalPages?: number;
};

export type KnowledgeCollectionPort = {
  list(input: {
    ownerFilter: ResourceOwnerFilter;
    search?: string;
    type?: KnowledgeSourceKind;
    status?: KnowledgeProcessingStatus;
    cursor: StableCursor | null;
    limit: number;
    page?: number;
    pageSize?: number;
    order: Array<{ column: string; ascending: boolean }>;
  }): Promise<{
    items: KnowledgeCollectionItem[];
    totalCount: number;
    page?: number;
    pageSize?: number;
    totalItems?: number;
    totalPages?: number;
  }>;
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
    onfulfilled: (value: {
      data: Array<Record<string, unknown>> | null;
      error: { message: string } | null;
    }) => T | PromiseLike<T>,
  ): Promise<T>;
};

export type KnowledgeItemQueryDb = {
  from(table: string): KnowledgeItemQueryChain;
};

export function parseKnowledgeItemsQuery(
  input: Record<string, SearchParamValue>,
): KnowledgeItemsQuery {
  const statusValue = readSearchParam(input.status);
  const status = statusValue === "published" || statusValue === "unpublished" ? statusValue : null;
  return { status, cursor: readSearchParam(input.cursor) ?? null };
}

export function parseKnowledgeCollectionQuery(
  input: Record<string, SearchParamValue>,
): KnowledgeCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const typeValue = readSearchParam(input.type);
  const type =
    typeValue === "file" || typeValue === "text" || typeValue === "url" || typeValue === "web"
      ? typeValue
      : undefined;
  const statusValue = readSearchParam(input.status);
  const status =
    statusValue === "uploaded" ||
    statusValue === "parsing" ||
    statusValue === "awaiting_review" ||
    statusValue === "rejected" ||
    statusValue === "approved" ||
    statusValue === "indexing" ||
    statusValue === "ready" ||
    statusValue === "parse_failed" ||
    statusValue === "index_failed" ||
    statusValue === "pending" ||
    statusValue === "processing" ||
    statusValue === "failed" ||
    statusValue === "superseded"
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
  return {
    search,
    type,
    status,
    cursor,
    page: readSearchParam(input.page) ? parsePageParam(input.page) : undefined,
    pageSize: DEFAULT_PAGE_SIZE,
    limit: 25,
  };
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
    query = query.or(
      `updated_at.${operator}.${value},and(updated_at.eq.${value},id.${operator}.${input.cursor.id})`,
    );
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
  const parsed = parseKnowledgeItemsQuery({
    status: input.status ?? undefined,
    cursor: input.cursor ?? undefined,
  });
  let stable: StableCursor | null = null;
  try {
    stable = validateCursor(parseCursor(parsed.cursor ?? undefined), itemCursorSchema);
  } catch {
    stable = null;
  }
  const supabase = createAdminSupabase();
  const query = getKnowledgeItemsQuery(supabase as unknown as KnowledgeItemQueryDb, {
    spaceId: input.spaceId,
    status: parsed.status,
    cursor: stable,
  });
  const { data, error } = await query;
  if (error) throw new Error("Item pengetahuan tidak dapat dimuat.");
  const items = (data ?? []).map(mapKnowledgeItemRow);
  return cursorPage({
    rows: items,
    limit: KNOWLEDGE_ITEM_PAGE_SIZE,
    incoming: stable,
    cursorFor: (item) => ({ value: item.updatedAt, id: item.id }),
  });
}

export async function getKnowledgeItemCounts(spaceId: string): Promise<KnowledgeItemCounts> {
  const [{ count: published }, { count: unpublished }] = await Promise.all([
    createAdminSupabase()
      .from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .not("active_revision_id", "is", null),
    createAdminSupabase()
      .from("knowledge_sources")
      .select("id", { head: true, count: "exact" })
      .eq("knowledge_space_id", spaceId)
      .eq("is_active", true)
      .not("indexed_revision_id", "is", null)
      .is("active_revision_id", null),
  ]);
  return { published: published ?? 0, unpublished: unpublished ?? 0 };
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

function ownerMatches(owner: ResourceOwnerSummary, filter: ResourceOwnerFilter): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "platform") {
    return owner.ownerScope === "platform" && owner.institutionId === null;
  }
  return owner.ownerScope === "institution" && owner.institutionId === filter.institutionId;
}

type KnowledgeCollectionApiRow = {
  id: string;
  title: string;
  kind: KnowledgeSourceKind;
  status: KnowledgeProcessingStatus;
  updated_at: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
  institution_slug: string | null;
  institution_name: string | null;
  institution_status: "active" | "inactive" | null;
};

type InstitutionApiRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

function knowledgeApiBasePath(management: ManagementActorContext): string {
  if (management.kind === "platform_admin") return "/api/platform/knowledge";
  return `/api/workspaces/${encodeURIComponent(management.scope.institutionSlug)}/knowledge`;
}

function ownerQueryValue(filter: ResourceOwnerFilter): string {
  if (filter.kind === "platform") return "platform";
  if (filter.kind === "institution") return filter.institutionId;
  return "all";
}

function ownerFromApiRow(row: KnowledgeCollectionApiRow): ResourceOwnerSummary {
  if (row.owner_scope === "platform" && row.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  if (row.owner_scope !== "institution" || !row.institution_id) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  return {
    ownerScope: "institution",
    institutionId: row.institution_id,
    institutionSlug: row.institution_slug,
    institutionName: row.institution_name,
    institutionStatus: row.institution_status,
  };
}

function hasActiveJobs(statusCounts: Record<KnowledgeProcessingStatus, number>): boolean {
  return (
    statusCounts.uploaded +
      statusCounts.parsing +
      statusCounts.indexing +
      statusCounts.pending +
      statusCounts.processing >
    0
  );
}

function createApiKnowledgeCollectionPort(
  management: ManagementActorContext,
): KnowledgeCollectionPort {
  const basePath = knowledgeApiBasePath(management);

  async function list(input: Parameters<KnowledgeCollectionPort["list"]>[0]) {
    const params = new URLSearchParams();
    params.set("owner", ownerQueryValue(input.ownerFilter));
    if (input.search) params.set("search", input.search);
    if (input.type) params.set("type", input.type);
    if (input.status) params.set("status", input.status);
    if (input.cursor) {
      params.set("cursorValue", input.cursor.value);
      params.set("cursorId", input.cursor.id);
      params.set("cursorDirection", input.cursor.direction);
    }
    if (input.page !== undefined) {
      params.set("mode", "numbered");
      params.set("page", String(input.page));
      params.set("pageSize", String(input.pageSize ?? input.limit));
    } else {
      params.set("limit", String(input.limit));
    }

    const result = await apiServerRequest<{
      items: KnowledgeCollectionApiRow[];
      totalCount: number;
      page?: number;
      pageSize?: number;
      totalItems?: number;
      totalPages?: number;
    }>(`${basePath}/collection?${params.toString()}`);
    if (!result.ok || !result.data) {
      throw new Error("Daftar sumber pengetahuan tidak dapat dimuat.");
    }
    return {
      items: result.data.items.map((row) => ({
        id: row.id,
        title: row.title,
        kind: row.kind,
        status: row.status,
        updatedAt: row.updated_at,
        owner: ownerFromApiRow(row),
      })),
      totalCount: result.data.totalCount,
      page: result.data.page,
      pageSize: result.data.pageSize,
      totalItems: result.data.totalItems,
      totalPages: result.data.totalPages,
    };
  }

  async function statusCounts(input: { ownerFilter: ResourceOwnerFilter }) {
    const params = new URLSearchParams({
      owner: ownerQueryValue(input.ownerFilter),
    });
    const result = await apiServerRequest<{
      counts: Record<KnowledgeProcessingStatus, number>;
    }>(`${basePath}/status-counts?${params.toString()}`);
    if (!result.ok || !result.data) {
      throw new Error("Status sumber pengetahuan tidak dapat dimuat.");
    }
    return result.data.counts;
  }

  return { list, statusCounts };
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
  const pageSize = input.query.pageSize ?? input.query.limit;
  if (input.query.page !== undefined && !input.query.cursor) {
    const result = await input.port.list({
      ownerFilter: effectiveFilter,
      search: input.query.search,
      type: input.query.type,
      status: input.query.status,
      cursor: null,
      limit: pageSize,
      page: input.query.page,
      pageSize,
      order: [
        { column: "updated_at", ascending: false },
        { column: "id", ascending: false },
      ],
    });
    const allowedRows = result.items.filter((item) => ownerMatches(item.owner, effectiveFilter));
    const meta = pageMeta(
      result.page ?? input.query.page,
      result.pageSize ?? pageSize,
      result.totalItems ?? result.totalCount,
    );
    const statusCounts = await input.port.statusCounts({ ownerFilter: effectiveFilter });
    return {
      items: allowedRows,
      nextCursor: null,
      previousCursor: null,
      hasActiveJobs: hasActiveJobs(statusCounts),
      filtered: Boolean(
        input.query.search ||
        input.query.type ||
        input.query.status ||
        (input.management.kind === "platform_admin" && input.ownerFilter.kind !== "all"),
      ),
      statusCounts,
      totalCount: meta.totalItems,
      ...meta,
    };
  }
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
      input.query.search ||
      input.query.type ||
      input.query.status ||
      (input.management.kind === "platform_admin" && input.ownerFilter.kind !== "all"),
    ),
    statusCounts,
    totalCount: allowedRows.length === result.items.length ? result.totalCount : allowedRows.length,
  };
}

export async function getKnowledgeCollection(input: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  query: KnowledgeCollectionQuery;
}): Promise<KnowledgeCollectionPage> {
  return queryKnowledgeCollection({
    ...input,
    port: createApiKnowledgeCollectionPort(input.management),
  });
}

export async function getKnowledgeOwnerFilterOptions(
  management: ManagementActorContext,
): Promise<ResourceOwnerSummary[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  if (management.kind !== "platform_admin") return [];
  const result = await apiServerRequest<{ institutions: InstitutionApiRow[] }>(
    "/api/platform/institutions",
  );
  if (!result.ok || !result.data) {
    throw new Error("Daftar pemilik Knowledge tidak dapat dimuat.");
  }
  return result.data.institutions
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((institution) => ({
      ownerScope: "institution" as const,
      institutionId: institution.id,
      institutionSlug: institution.slug,
      institutionName: institution.name,
      institutionStatus: institution.status,
    }));
}
