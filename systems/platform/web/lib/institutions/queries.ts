import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";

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

type InstitutionApiRow = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  deactivated_at: string | null;
  created_by: string | null;
};

function encodeCursor(name: string, id: string): string {
  return Buffer.from(`${name}\x00${id}`).toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  const decoded = Buffer.from(cursor, "base64url").toString("utf-8");
  const sepIndex = decoded.indexOf("\x00");
  if (sepIndex < 0) return ["", ""];
  return [decoded.slice(0, sepIndex), decoded.slice(sepIndex + 1)];
}

export async function queryInstitutions(query: InstitutionQuery): Promise<CursorPage<CursorPageItem>> {
  const result = await apiServerRequest<{ institutions: InstitutionApiRow[] }>(
    "/api/platform/institutions",
  );
  if (!result.ok || !result.data) throw new Error("Daftar instansi tidak dapat dimuat.");

  const search = query.search?.trim().toLowerCase() ?? "";
  let rows = result.data.institutions
    .filter((item) => !query.status || item.status === query.status)
    .filter((item) => !search
      || item.name.toLowerCase().includes(search)
      || item.slug.toLowerCase().includes(search))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const totalCount = rows.length;
  if (query.cursor) {
    const [cursorName, cursorId] = decodeCursor(query.cursor);
    rows = rows.filter((item) => (
      item.name > cursorName || (item.name === cursorName && item.id > cursorId)
    ));
  }

  const limit = query.limit ?? 25;
  const page = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const items = page.map((item) => ({
    id: item.id,
    name: item.name,
    slug: item.slug,
    status: item.status,
    deactivatedAt: item.deactivated_at,
    createdBy: item.created_by ?? "",
  }));

  return {
    items,
    nextCursor: hasMore && items.length > 0
      ? encodeCursor(items[items.length - 1].name, items[items.length - 1].id)
      : null,
    previousCursor: query.cursor ?? null,
    totalCount,
  };
}
