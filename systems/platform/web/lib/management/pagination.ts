import { hrefWithQuery, readSearchParam, type SearchParamValue } from "./query";

export const DEFAULT_PAGE_SIZE = 25;
export const PLATFORM_PAGE_SIZE = 10;
export const ACTIVITY_PAGE_SIZE = 8;
export const AUDIT_PAGE_SIZE = 10;

export type PageMeta = {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
};

export type NumberedPage<T> = PageMeta & {
  items: T[];
};

export function parsePageParam(value: SearchParamValue | number | undefined): number {
  const normalized = typeof value === "number" ? String(value) : readSearchParam(value);
  const parsed = Number.parseInt(normalized ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

export function pageCount(totalItems: number, pageSize: number): number {
  return totalItems <= 0 ? 0 : Math.ceil(totalItems / pageSize);
}

export function effectivePage(page: number, totalItems: number, pageSize: number): number {
  const totalPages = pageCount(totalItems, pageSize);
  if (totalPages === 0) return 1;
  return Math.min(Math.max(page, 1), totalPages);
}

export function pageMeta(page: number, pageSize: number, totalItems: number): PageMeta {
  return {
    page: effectivePage(page, totalItems, pageSize),
    pageSize,
    totalItems: Math.max(totalItems, 0),
    totalPages: pageCount(totalItems, pageSize),
  };
}

export function slicePage<T>(items: T[], page: number, pageSize: number): NumberedPage<T> {
  const meta = pageMeta(page, pageSize, items.length);
  const offset = (meta.page - 1) * pageSize;
  return {
    ...meta,
    items: items.slice(offset, offset + pageSize),
  };
}

export function pageNumbers(page: number, totalPages: number): Array<number | "ellipsis"> {
  if (totalPages <= 0) return [];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const current = Math.min(Math.max(page, 1), totalPages);
  const visible = new Set<number>([1, totalPages, current]);
  if (current > 1) visible.add(current - 1);
  if (current < totalPages) visible.add(current + 1);

  const sorted = [...visible].sort((left, right) => left - right);
  const result: Array<number | "ellipsis"> = [];
  for (const value of sorted) {
    const previous = result.at(-1);
    if (typeof previous === "number" && value - previous > 1) result.push("ellipsis");
    result.push(value);
  }
  return result;
}

/** Builds a page link while preserving every other query parameter. Cursor
 * parameters from the legacy UI are discarded so old bookmarks open the first
 * numbered page with the same filters. */
export function paginationHref(
  pathname: string,
  current: Record<string, string | undefined>,
  parameter: string,
  page: number,
): string {
  return hrefWithQuery(pathname, current, {
    [parameter]: page <= 1 ? null : String(page),
    cursor: null,
  });
}

export function totalPagesOf(totalItems: number, pageSize: number): number {
  return pageCount(totalItems, pageSize);
}
