import "server-only";

import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { institutionOwnerSchema, paginationFields } from "@/lib/api/schemas";
import { mcpConnectionListItemSchema } from "./api-schemas";
import {
  cursorPage,
  parseCursor,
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
import type { McpConnectionListItem } from "./types";
import { DEFAULT_PAGE_SIZE, pageMeta, parsePageParam } from "@/lib/management/pagination";

export type McpCollectionHealth = "unknown" | "healthy" | "unhealthy";

export type McpCollectionQuery = {
  search?: string | undefined;
  health?: McpCollectionHealth | undefined;
  cursor: StableCursor | null;
  page?: number | undefined;
  pageSize?: number | undefined;
  limit: 25;
};

export type McpCollectionPage = CursorPage<McpConnectionListItem> & {
  totalCount: number;
  filtered: boolean;
  page?: number | undefined;
  pageSize?: number | undefined;
  totalItems?: number | undefined;
  totalPages?: number | undefined;
};

export type McpConnectionQueryPort = {
  list(input: {
    ownerFilter: ResourceOwnerFilter;
    search?: string | undefined;
    health?: McpCollectionHealth | undefined;
    cursor: StableCursor | null;
    limit: number;
    page?: number | undefined;
    pageSize?: number | undefined;
    order: Array<{ column: string; ascending: boolean }>;
  }): Promise<{
    items: McpConnectionListItem[];
    totalCount: number;
    page?: number | undefined;
    pageSize?: number | undefined;
    totalItems?: number | undefined;
    totalPages?: number | undefined;
  }>;
};

export type McpConnectionListPort = McpConnectionQueryPort;

export type McpOwnerFilterOption = {
  filter: Extract<ResourceOwnerFilter, { kind: "institution" }>;
  owner: ResourceOwnerSummary;
};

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

export function mcpApiPath(management: ManagementActorContext): string {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  return management.kind === "platform_admin"
    ? "/api/platform/mcp"
    : `/api/workspaces/${encodeURIComponent(management.scope.institutionSlug)}/mcp`;
}

function isMcpCollectionHealth(value: string | undefined): value is McpCollectionHealth {
  return value === "unknown" || value === "healthy" || value === "unhealthy";
}

export function parseMcpCollectionQuery(
  input: Record<string, SearchParamValue>,
): McpCollectionQuery {
  const search = readSearchParam(input["search"])?.slice(0, 120);
  const healthValue = readSearchParam(input["health"]);
  const health = isMcpCollectionHealth(healthValue) ? healthValue : undefined;
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input["cursor"])), {
      value: z.string().min(1).max(300),
      id: z.uuid(),
    });
  } catch {
    cursor = null;
  }
  const requestedPage = readSearchParam(input["page"]);
  return {
    search,
    health,
    cursor,
    ...(requestedPage ? { page: parsePageParam(requestedPage), pageSize: DEFAULT_PAGE_SIZE } : {}),
    limit: 25,
  };
}

export function parseMcpOwnerFilter(value: SearchParamValue): ResourceOwnerFilter {
  const normalized = readSearchParam(value);
  if (!normalized || normalized === "all") return { kind: "all" };
  if (normalized === "platform") return { kind: "platform" };
  return z.uuid().safeParse(normalized).success
    ? { kind: "institution", institutionId: normalized }
    : { kind: "all" };
}

export async function queryMcpConnectionPage({
  management,
  ownerFilter,
  query,
  port,
}: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  query: McpCollectionQuery;
  port: McpConnectionQueryPort;
}): Promise<McpCollectionPage> {
  const effectiveFilter = effectiveOwnerFilter(management, ownerFilter);
  const pageSize = query.pageSize ?? query.limit;
  if (query.page !== undefined && !query.cursor) {
    const result = await port.list({
      ownerFilter: effectiveFilter,
      search: query.search,
      health: query.health,
      cursor: null,
      limit: pageSize,
      page: query.page,
      pageSize,
      order: [
        { column: "name", ascending: true },
        { column: "id", ascending: true },
      ],
    });
    const allowedRows = result.items.filter((row) => ownerMatches(row.owner, effectiveFilter));
    const meta = pageMeta(
      result.page ?? query.page,
      result.pageSize ?? pageSize,
      result.totalItems ?? result.totalCount,
    );
    return {
      items: allowedRows,
      previousCursor: null,
      nextCursor: null,
      totalCount: meta.totalItems,
      filtered: Boolean(
        query.search ||
        query.health ||
        (management.kind === "platform_admin" && ownerFilter.kind !== "all"),
      ),
      ...meta,
    };
  }
  const backwards = query.cursor?.direction === "previous";
  const result = await port.list({
    ownerFilter: effectiveFilter,
    search: query.search,
    health: query.health,
    cursor: query.cursor,
    limit: query.limit + 1,
    order: [
      { column: "name", ascending: !backwards },
      { column: "id", ascending: !backwards },
    ],
  });
  const allowedRows = result.items.filter((row) => ownerMatches(row.owner, effectiveFilter));
  const page = cursorPage({
    rows: allowedRows,
    limit: query.limit,
    incoming: query.cursor,
    cursorFor: (row) => ({ value: row.name, id: row.id }),
  });
  return {
    ...page,
    totalCount: allowedRows.length === result.items.length ? result.totalCount : allowedRows.length,
    filtered: Boolean(
      query.search ||
      query.health ||
      (management.kind === "platform_admin" && ownerFilter.kind !== "all"),
    ),
  };
}

const mcpCollectionResponseSchema = z.object({
  items: z.array(mcpConnectionListItemSchema),
  totalCount: z.number().optional(),
  ...paginationFields,
});

const mcpOwnerOptionsSchema = z.object({
  institutions: z.array(institutionOwnerSchema),
});

export async function getMcpConnectionPage(input: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  query: McpCollectionQuery;
}): Promise<McpCollectionPage> {
  return queryMcpConnectionPage({
    ...input,
    port: {
      async list({ ownerFilter, search, health, cursor, limit, page, pageSize }) {
        const params = new URLSearchParams();
        if (page !== undefined) {
          params.set("mode", "numbered");
          params.set("page", String(page));
          params.set("pageSize", String(pageSize ?? limit));
        } else {
          params.set("limit", String(limit));
        }
        if (ownerFilter.kind === "institution") params.set("owner", ownerFilter.institutionId);
        if (ownerFilter.kind === "platform") params.set("owner", "platform");
        if (search) params.set("search", search);
        if (health) params.set("health", health);
        if (cursor) {
          params.set("cursorValue", cursor.value);
          params.set("cursorId", cursor.id);
          params.set("cursorDirection", cursor.direction);
        }
        const response = await apiServerRequestData(
          `${mcpApiPath(input.management)}/collection?${params}`,
          mcpCollectionResponseSchema,
        );
        if (!response.ok || !response.data)
          throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
        return {
          items: response.data.items,
          totalCount: response.data.totalCount ?? response.data.totalItems ?? 0,
          page: response.data.page,
          pageSize: response.data.pageSize,
          totalItems: response.data.totalItems,
          totalPages: response.data.totalPages,
        };
      },
    },
  });
}

export async function getMcpOwnerFilterOptions(
  management: ManagementActorContext,
): Promise<McpOwnerFilterOption[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  if (management.kind !== "platform_admin") return [];
  const response = await apiServerRequestData("/api/platform/institutions", mcpOwnerOptionsSchema);
  if (!response.ok || !response.data) throw new Error("Daftar pemilik MCP tidak dapat dimuat.");
  return response.data.institutions.map((institution) => ({
    filter: { kind: "institution", institutionId: institution.id },
    owner: {
      ownerScope: "institution",
      institutionId: institution.id,
      institutionSlug: institution.slug,
      institutionName: institution.name,
      institutionStatus: institution.status,
    },
  }));
}
