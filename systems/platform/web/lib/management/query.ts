import { z } from "zod";

export type SearchParamValue = string | string[] | undefined;
export type CursorDirection = "next" | "previous";
export type StableCursor = { value: string; id: string; direction: CursorDirection };
export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
  previousCursor: string | null;
};

const cursorSchema = z.object({
  value: z.string().min(1).max(300),
  id: z.string().min(1).max(100),
  direction: z.enum(["next", "previous"]),
});

export function readSearchParam(value: SearchParamValue) {
  const scalar = Array.isArray(value) ? value[0] : value;
  const normalized = scalar?.trim();
  return normalized ? normalized : undefined;
}

export function encodeCursor(cursor: StableCursor) {
  const parsed = cursorSchema.parse(cursor);
  const bytes = new TextEncoder().encode(JSON.stringify(parsed));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function parseCursor(value: string | undefined): StableCursor | null {
  if (!value) return null;
  try {
    const padded = value
      .replaceAll("-", "+")
      .replaceAll("_", "/")
      .padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const decoded: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return cursorSchema.parse(decoded);
  } catch {
    throw new Error("Cursor tidak valid.");
  }
}

export function validateCursor(
  cursor: StableCursor | null,
  schemas: { value: z.ZodType<string>; id: z.ZodType<string> },
): StableCursor | null {
  if (!cursor) return null;
  return schemas.value.safeParse(cursor.value).success && schemas.id.safeParse(cursor.id).success
    ? cursor
    : null;
}

export function quotePostgrestValue(value: string) {
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${escaped}"`;
}

export function escapePostgrestLike(value: string) {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export function cursorPage<T>({
  rows,
  limit,
  incoming,
  cursorFor,
}: {
  rows: T[];
  limit: number;
  incoming: StableCursor | null;
  cursorFor: (row: T) => { value: string; id: string };
}): CursorPage<T> {
  const hasMoreInQueryDirection = rows.length > limit;
  const sliced = rows.slice(0, limit);
  const items = incoming?.direction === "previous" ? [...sliced].reverse() : sliced;
  const first = items[0];
  const last = items.at(-1);
  const hasPrevious = incoming
    ? incoming.direction === "previous"
      ? hasMoreInQueryDirection
      : true
    : false;
  const hasNext = incoming
    ? incoming.direction === "next"
      ? hasMoreInQueryDirection
      : true
    : hasMoreInQueryDirection;
  return {
    items,
    previousCursor:
      hasPrevious && first ? encodeCursor({ ...cursorFor(first), direction: "previous" }) : null,
    nextCursor: hasNext && last ? encodeCursor({ ...cursorFor(last), direction: "next" }) : null,
  };
}

export function hrefWithQuery(
  pathname: string,
  current: Record<string, string | undefined>,
  patch: Record<string, string | null | undefined>,
) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...current, ...patch }).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (value) query.set(key, value);
  }
  const serialized = query.toString();
  return serialized ? `${pathname}?${serialized}` : pathname;
}
