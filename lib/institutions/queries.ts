import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";

export type InstitutionQuery = {
  search?: string;
  status?: "active" | "inactive";
  cursor?: string;
  limit?: number;
};

export type CursorPageItem = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  deactivatedAt: string | null;
  createdBy: string;
};

export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
  previousCursor: string | null;
  totalCount: number;
};

function encodeCursor(name: string, id: string): string {
  return Buffer.from(`${name}\x00${id}`).toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  const decoded = Buffer.from(cursor, "base64url").toString("utf-8");
  const sepIndex = decoded.indexOf("\x00");
  return [decoded.slice(0, sepIndex), decoded.slice(sepIndex + 1)];
}

export async function queryInstitutions(query: InstitutionQuery): Promise<CursorPage<CursorPageItem>> {
  const supabase = createAdminSupabase();
  const limit = query.limit ?? 25;
  const plusOne = limit + 1;

  function applyFilters(b: ReturnType<ReturnType<typeof createAdminSupabase>["from"]>) {
    if (query.search) {
      b = b.or(`name.ilike.%${query.search}%,slug.ilike.%${query.search}%`);
    }
    if (query.status) {
      b = b.eq("status", query.status);
    }
    return b;
  }

  const baseQuery = applyFilters(supabase.from("institutions"));

  const countRequest = baseQuery.select("id", { count: "estimated", head: true });

  let listQuery = baseQuery.select("id,name,slug,status,deactivated_at,created_by");

  if (query.cursor) {
    const [cursorName, cursorId] = decodeCursor(query.cursor);
    listQuery = listQuery.or(`name.gt.${cursorName},and(name.eq.${cursorName},id.gt.${cursorId})`);
  }

  const [{ count }, dataResult] = await Promise.all([
    countRequest,
    listQuery
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .limit(plusOne),
  ]);

  if (dataResult.error) throw new Error("Daftar instansi tidak dapat dimuat.");

  const items = (dataResult.data ?? []).slice(0, limit).map((item: Record<string, unknown>) => ({
    id: item.id as string,
    name: item.name as string,
    slug: item.slug as string,
    status: item.status as "active" | "inactive",
    deactivatedAt: item.deactivated_at as string | null,
    createdBy: item.created_by as string,
  }));

  const hasMore = (dataResult.data?.length ?? 0) > limit;

  return {
    items,
    nextCursor: hasMore && items.length > 0
      ? encodeCursor(items[items.length - 1].name, items[items.length - 1].id)
      : null,
    previousCursor: query.cursor ?? null,
    totalCount: count ?? 0,
  };
}
