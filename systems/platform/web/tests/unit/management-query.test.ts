import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  cursorPage,
  encodeCursor,
  escapePostgrestLike,
  hrefWithQuery,
  parseCursor,
  quotePostgrestValue,
  readSearchParam,
  validateCursor,
} from "@/lib/management/query";

const rows = [
  { id: "00000000-0000-4000-8000-000000000001", updatedAt: "2026-07-22T03:00:00.000Z" },
  { id: "00000000-0000-4000-8000-000000000002", updatedAt: "2026-07-22T02:00:00.000Z" },
  { id: "00000000-0000-4000-8000-000000000003", updatedAt: "2026-07-22T01:00:00.000Z" },
];

describe("management query contract", () => {
  it("reads one scalar value and ignores duplicate query values", () => {
    expect(readSearchParam(" agent ")).toBe("agent");
    expect(readSearchParam(["draft", "published"])).toBe("draft");
    expect(readSearchParam(undefined)).toBeUndefined();
  });

  it("round-trips an opaque cursor and rejects malformed cursors", () => {
    const encoded = encodeCursor({
      value: requiredValue(rows[1]).updatedAt,
      id: requiredValue(rows[1]).id,
      direction: "next",
    });
    expect(encoded).not.toContain(requiredValue(rows[1]).updatedAt);
    expect(parseCursor(encoded)).toEqual({
      value: requiredValue(rows[1]).updatedAt,
      id: requiredValue(rows[1]).id,
      direction: "next",
    });
    expect(() => parseCursor("not-a-cursor")).toThrow("Cursor tidak valid.");
  });

  it("builds bidirectional page cursors with a stable id tie-breaker", () => {
    const page = cursorPage({
      rows,
      limit: 2,
      incoming: null,
      cursorFor: (row) => ({ value: row.updatedAt, id: row.id }),
    });
    expect(page.items).toEqual(rows.slice(0, 2));
    expect(page.previousCursor).toBeNull();
    expect(parseCursor(requiredValue(page.nextCursor))).toEqual({
      value: requiredValue(rows[1]).updatedAt,
      id: requiredValue(rows[1]).id,
      direction: "next",
    });
  });

  it("preserves filters while resetting or replacing the cursor", () => {
    expect(
      hrefWithQuery(
        "/workspace/instansi/skills",
        {
          search: "layanan",
          status: "draft",
          cursor: "old",
        },
        { status: "published", cursor: null },
      ),
    ).toBe("/workspace/instansi/skills?search=layanan&status=published");
  });

  it("rejects a decoded cursor that does not match an adapter's order types", () => {
    const decoded = parseCursor(
      encodeCursor({ value: "created_at.gt.1900", id: "x,or(id.gt.0)", direction: "next" }),
    );
    expect(
      validateCursor(decoded, { value: z.iso.datetime({ offset: true }), id: z.uuid() }),
    ).toBeNull();
  });

  it("quotes reserved PostgREST filter characters", () => {
    expect(quotePostgrestValue('Dinas, Kota (A) "Utama"')).toBe('"Dinas, Kota (A) \\"Utama\\""');
  });

  it("escapes user wildcard characters for literal contains-search", () => {
    expect(escapePostgrestLike("50%_\\selesai")).toBe("50\\%\\_\\\\selesai");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
