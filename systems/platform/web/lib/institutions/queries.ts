import "server-only";

import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { institutionApiRowSchema, paginationFields } from "@/lib/api/schemas";
import {
  DEFAULT_PAGE_SIZE,
  pageMeta,
  parsePageParam,
  slicePage,
} from "@/lib/management/pagination";

export type InstitutionQuery = {
  search?: string | undefined;
  status?: "active" | "inactive" | undefined;
  cursor?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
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
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
};

type InstitutionApiRow = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  deactivated_at: string | null;
  created_by: string | null;
  logo_path?: string | null | undefined;
};

const institutionResponseSchema = z.object({
  institutions: z.array(institutionApiRowSchema).optional(),
  items: z.array(institutionApiRowSchema).optional(),
  ...paginationFields,
});

function encodeCursor(name: string, id: string): string {
  return Buffer.from(`${name}\x00${id}`).toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  const decoded = Buffer.from(cursor, "base64url").toString("utf-8");
  const sepIndex = decoded.indexOf("\x00");
  if (sepIndex < 0) return ["", ""];
  return [decoded.slice(0, sepIndex), decoded.slice(sepIndex + 1)];
}

function mapItem(item: InstitutionApiRow): CursorPageItem {
  return {
    id: item.id,
    name: item.name,
    slug: item.slug,
    status: item.status,
    deactivatedAt: item.deactivated_at,
    createdBy: item.created_by ?? "",
  };
}

export async function queryInstitutions(
  query: InstitutionQuery,
): Promise<CursorPage<CursorPageItem>> {
  const pageSize = query.limit ?? DEFAULT_PAGE_SIZE;
  const requestedPage = parsePageParam(query.page ?? 1);
  const params = new URLSearchParams();
  params.set("mode", "numbered");
  params.set("page", String(requestedPage));
  params.set("pageSize", String(pageSize));
  if (query.search) params.set("search", query.search);
  if (query.status) params.set("status", query.status);

  const result = await apiServerRequestData(
    `/api/platform/institutions?${params.toString()}`,
    institutionResponseSchema,
  );
  if (!result.ok || !result.data) throw new Error("Daftar instansi tidak dapat dimuat.");

  if (query.cursor) {
    const rows = (result.data.institutions ?? result.data.items ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const [cursorName, cursorId] = decodeCursor(query.cursor);
    const filtered = rows.filter(
      (item) => item.name > cursorName || (item.name === cursorName && item.id > cursorId),
    );
    const pageRows = filtered.slice(0, pageSize);
    const items = pageRows.map(mapItem);
    const hasMore = filtered.length > pageSize;
    const meta = pageMeta(1, pageSize, rows.length);
    return {
      items,
      nextCursor:
        hasMore && items.length > 0
          ? encodeCursor(
              requiredValue(items[items.length - 1]).name,
              requiredValue(items[items.length - 1]).id,
            )
          : null,
      previousCursor: query.cursor,
      totalCount: rows.length,
      ...meta,
    };
  }

  const serverPage = result.data.page;
  const serverTotal = result.data.totalItems;
  if (typeof serverPage === "number" && typeof serverTotal === "number") {
    const items = (result.data.items ?? result.data.institutions ?? []).map(mapItem);
    const meta = pageMeta(serverPage, result.data.pageSize ?? pageSize, serverTotal);
    return {
      items,
      nextCursor: null,
      previousCursor: null,
      totalCount: meta.totalItems,
      ...meta,
    };
  }

  const search = query.search?.trim().toLowerCase() ?? "";
  const rows = (result.data.institutions ?? result.data.items ?? [])
    .filter((item) => !query.status || item.status === query.status)
    .filter(
      (item) =>
        !search ||
        item.name.toLowerCase().includes(search) ||
        item.slug.toLowerCase().includes(search),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (query.page === undefined) {
    const pageRows = rows.slice(0, pageSize);
    const items = pageRows.map(mapItem);
    const hasMore = rows.length > pageSize;
    const meta = pageMeta(1, pageSize, rows.length);
    return {
      items,
      nextCursor:
        hasMore && items.length > 0
          ? encodeCursor(
              requiredValue(items[items.length - 1]).name,
              requiredValue(items[items.length - 1]).id,
            )
          : null,
      previousCursor: null,
      totalCount: rows.length,
      ...meta,
    };
  }
  const page = slicePage(rows, requestedPage, pageSize);
  return {
    items: page.items.map(mapItem),
    nextCursor: null,
    previousCursor: null,
    totalCount: page.totalItems,
    page: page.page,
    pageSize: page.pageSize,
    totalItems: page.totalItems,
    totalPages: page.totalPages,
  };
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
