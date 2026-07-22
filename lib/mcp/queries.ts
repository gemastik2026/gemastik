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
import type { McpConnectionListItem } from "./service";

export type McpCollectionHealth = "unknown" | "healthy" | "unhealthy";

export type McpCollectionQuery = {
  search?: string;
  health?: McpCollectionHealth;
  cursor: StableCursor | null;
  limit: 25;
};

export type McpCollectionPage = CursorPage<McpConnectionListItem> & {
  filtered: boolean;
};

export type McpConnectionListPort = {
  list: (input: {
    institutionId: string;
    search?: string;
    health?: McpCollectionHealth;
    cursor: StableCursor | null;
    limit: number;
    order: Array<{ column: string; ascending: boolean }>;
  }) => Promise<McpConnectionListItem[]>;
};

const healthValues = new Set<McpCollectionHealth>(["unknown", "healthy", "unhealthy"]);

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
  } catch { cursor = null; }
  return { search, health, cursor, limit: 25 };
}

export async function queryMcpConnectionPage({
  institutionId,
  query,
  port,
}: {
  institutionId: string;
  query: McpCollectionQuery;
  port: McpConnectionListPort;
}): Promise<McpCollectionPage> {
  const backwards = query.cursor?.direction === "previous";
  const order = [
    { column: "name", ascending: backwards ? false : true },
    { column: "id", ascending: backwards ? false : true },
  ];
  const rows = await port.list({
    institutionId,
    search: query.search,
    health: query.health,
    cursor: query.cursor,
    limit: query.limit + 1,
    order,
  });
  const page = cursorPage({
    rows,
    limit: query.limit,
    incoming: query.cursor,
    cursorFor: (row) => ({ value: row.name, id: row.id }),
  });
  return {
    ...page,
    filtered: Boolean(query.search || query.health),
  };
}

export async function getMcpConnectionPage(
  institutionId: string,
  query: McpCollectionQuery,
): Promise<McpCollectionPage> {
  const supabase = createAdminSupabase();
  const parsedInstitutionId = z.uuid().parse(institutionId);
  const backwards = query.cursor?.direction === "previous";
  let request = supabase
    .from("mcp_connections")
    .select("id,name,endpoint,auth_type,status,discovery_revision,last_checked_at")
    .eq("institution_id", parsedInstitutionId)
    .order("name", { ascending: backwards ? false : true })
    .order("id", { ascending: backwards ? false : true })
    .limit(query.limit + 1);
  if (query.search) {
    const pattern = quotePostgrestValue(`%${escapePostgrestLike(query.search)}%`);
    request = request.ilike("name", pattern);
  }
  if (query.health) {
    request = request.eq("status", query.health);
  }
  if (query.cursor) {
    const operator = backwards ? "gt" : "lt";
    const value = quotePostgrestValue(query.cursor.value);
    request = request.or(
      `name.${operator}.${value},and(name.eq.${value},id.${operator}.${query.cursor.id})`,
    );
  }
  const { data, error } = await request;
  if (error) throw new Error("Daftar koneksi MCP tidak dapat dimuat.");
  const items: McpConnectionListItem[] = data.map((row) => ({
    id: row.id,
    name: row.name,
    endpoint: row.endpoint,
    authType: row.auth_type,
    status: row.status,
    discoveryRevision: row.discovery_revision,
    lastCheckedAt: row.last_checked_at,
  }));
  const page = cursorPage({
    rows: items,
    limit: query.limit,
    incoming: query.cursor,
    cursorFor: (row) => ({ value: row.name, id: row.id }),
  });
  return {
    ...page,
    filtered: Boolean(query.search || query.health),
  };
}
