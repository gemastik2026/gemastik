export type NumberedPageQuery = {
  mode?: string | undefined;
  page?: string | undefined;
  pageSize?: string | undefined;
};

export type NumberedPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
};

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

export function isNumberedPageQuery(query: NumberedPageQuery | undefined): boolean {
  return Boolean(
    query &&
    (query.mode === "numbered" || query.page !== undefined || query.pageSize !== undefined),
  );
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

export function parsePageParam(value: string | undefined): number {
  return positiveInteger(value, 1);
}

export function parsePageWindow(
  query: NumberedPageQuery | undefined,
  defaults: { pageSize?: number | undefined; maxPageSize?: number | undefined } = {},
): { page: number; pageSize: number } {
  const pageSize = Math.min(
    positiveInteger(query?.pageSize, defaults.pageSize ?? DEFAULT_PAGE_SIZE),
    defaults.maxPageSize ?? MAX_PAGE_SIZE,
  );
  return {
    page: positiveInteger(query?.page, 1),
    pageSize,
  };
}

export function pageCount(totalItems: number, pageSize: number): number {
  return totalItems <= 0 ? 0 : Math.ceil(totalItems / pageSize);
}

export function effectivePage(page: number, totalItems: number, pageSize: number): number {
  const totalPages = pageCount(totalItems, pageSize);
  if (totalPages === 0) return 1;
  return Math.min(Math.max(page, 1), totalPages);
}

export function numberedPage<T>(input: {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
}): NumberedPage<T> {
  const totalPages = pageCount(input.totalItems, input.pageSize);
  const page = totalPages === 0 ? 1 : Math.min(Math.max(input.page, 1), totalPages);
  return {
    items: input.items,
    page,
    pageSize: input.pageSize,
    totalItems: input.totalItems,
    totalPages,
  };
}

export function numberedPageOffset(page: number, pageSize: number): number {
  return (Math.max(page, 1) - 1) * pageSize;
}
