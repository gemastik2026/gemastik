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
import type { McpConnectionListItem } from "./types";

export type McpCollectionHealth = "unknown" | "healthy" | "unhealthy";

export type McpCollectionQuery = {
  search?: string;
  health?: McpCollectionHealth;
  cursor: StableCursor | null;
  limit: 25;
};

export type McpCollectionPage = CursorPage<McpConnectionListItem> & {
  totalCount: number;
  filtered: boolean;
};

export type McpConnectionQueryPort = {
  list(input: {
    ownerFilter: ResourceOwnerFilter;
    search?: string;
    health?: McpCollectionHealth;
    cursor: StableCursor | null;
    limit: number;
    order: Array<{ column: string; ascending: boolean }>;
  }): Promise<{ items: McpConnectionListItem[]; totalCount: number }>;
};

export type McpConnectionListPort = McpConnectionQueryPort;

export type McpOwnerFilterOption = {
  filter: Extract<ResourceOwnerFilter, { kind: "institution" }>;
  owner: ResourceOwnerSummary;
};

const healthValues = new Set<McpCollectionHealth>(["unknown", "healthy", "unhealthy"]);

type ConnectionRow = {
  id: string;
  name: string;
  endpoint: string;
  auth_type: "none" | "bearer_token";
  status: McpCollectionHealth;
  discovery_revision: number;
  last_checked_at: string | null;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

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

function ownerSummary(
  row: Pick<ConnectionRow, "owner_scope" | "institution_id">,
  institutions: Map<string, InstitutionRow>,
): ResourceOwnerSummary {
  if (row.owner_scope === "platform" && row.institution_id === null) {
    return {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  const institution = row.institution_id
    ? institutions.get(row.institution_id)
    : undefined;
  if (row.owner_scope !== "institution" || !row.institution_id || !institution) {
    throw new Error("RESOURCE_OWNER_INVALID");
  }
  return {
    ownerScope: "institution",
    institutionId: row.institution_id,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  };
}

async function loadInstitutions(
  supabase: ReturnType<typeof createAdminSupabase>,
  institutionIds: string[],
): Promise<Map<string, InstitutionRow>> {
  if (institutionIds.length === 0) return new Map();
  const { data, error } = await looseFrom(supabase, "institutions")
    .select("id,slug,name,status")
    .in("id", [...new Set(institutionIds)])
    .order("name", { ascending: true });
  if (error) throw new Error("Label pemilik MCP tidak dapat dimuat.");
  return new Map(((data ?? []) as InstitutionRow[]).map((row) => [row.id, row]));
}

function createSupabaseMcpConnectionQueryPort(): McpConnectionQueryPort {
  const supabase = createAdminSupabase();
  return {
    async list(input) {
      let request = looseFrom(supabase, "mcp_connections")
        .select(
          "id,name,endpoint,auth_type,status,discovery_revision,last_checked_at,owner_scope,institution_id",
          { count: "exact" },
        );
      if (input.ownerFilter.kind === "platform") {
        request = request.eq("owner_scope", "platform").is("institution_id", null);
      } else if (input.ownerFilter.kind === "institution") {
        request = request
          .eq("owner_scope", "institution")
          .eq("institution_id", input.ownerFilter.institutionId);
      }
      if (input.search) {
        request = request.ilike("name", `%${escapePostgrestLike(input.search)}%`);
      }
      if (input.health) request = request.eq("status", input.health);
      if (input.cursor) {
        const backwards = input.cursor.direction === "previous";
        const operator = backwards ? "lt" : "gt";
        const value = quotePostgrestValue(input.cursor.value);
        request = request.or(
          `name.${operator}.${value},and(name.eq.${value},id.${operator}.${input.cursor.id})`,
        );
      }
      for (const order of input.order) {
        request = request.order(order.column, { ascending: order.ascending });
      }
      const { data, error, count } = await request.limit(input.limit);
      if (error) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
      const rows = (data ?? []) as ConnectionRow[];
      const institutions = await loadInstitutions(
        supabase,
        rows.flatMap((row) => row.institution_id ? [row.institution_id] : []),
      );
      return {
        items: rows.map((row) => ({
          id: row.id,
          name: row.name,
          endpoint: row.endpoint,
          authType: row.auth_type,
          status: row.status,
          discoveryRevision: row.discovery_revision,
          lastCheckedAt: row.last_checked_at,
          owner: ownerSummary(row, institutions),
        })),
        totalCount: typeof count === "number" ? count : rows.length,
      };
    },
  };
}

export function parseMcpCollectionQuery(input: Record<string, SearchParamValue>): McpCollectionQuery {
  const search = readSearchParam(input.search)?.slice(0, 120);
  const healthValue = readSearchParam(input.health);
  const health = healthValues.has(healthValue as McpCollectionHealth)
    ? (healthValue as McpCollectionHealth)
    : undefined;
  let cursor: StableCursor | null = null;
  try {
    cursor = validateCursor(parseCursor(readSearchParam(input.cursor)), {
      value: z.string().min(1).max(300),
      id: z.uuid(),
    });
  } catch {
    cursor = null;
  }
  return { search, health, cursor, limit: 25 };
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
    totalCount: allowedRows.length === result.items.length
      ? result.totalCount
      : allowedRows.length,
    filtered: Boolean(
      query.search
      || query.health
      || (management.kind === "platform_admin" && ownerFilter.kind !== "all"),
    ),
  };
}

export async function getMcpConnectionPage(input: {
  management: ManagementActorContext;
  ownerFilter: ResourceOwnerFilter;
  query: McpCollectionQuery;
}): Promise<McpCollectionPage> {
  return queryMcpConnectionPage({
    ...input,
    port: createSupabaseMcpConnectionQueryPort(),
  });
}

export async function getMcpOwnerFilterOptions(
  management: ManagementActorContext,
): Promise<McpOwnerFilterOption[]> {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("MANAGEMENT_CONTEXT_INVALID");
  }
  if (management.kind !== "platform_admin") return [];
  const { data, error } = await looseFrom(createAdminSupabase(), "institutions")
    .select("id,slug,name,status")
    .order("name", { ascending: true });
  if (error) throw new Error("Daftar pemilik MCP tidak dapat dimuat.");
  return ((data ?? []) as InstitutionRow[]).map((institution) => ({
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
