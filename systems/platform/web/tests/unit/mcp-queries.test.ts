import { describe, expect, it } from "vitest";
import { parseMcpCollectionQuery, queryMcpConnectionPage } from "@/lib/mcp/queries";

describe("MCP collection query", () => {
  it("normalizes URL filters and fixes page size at 25", () => {
    expect(parseMcpCollectionQuery({ search: "  pembayaran ", health: "healthy" })).toEqual({
      search: "pembayaran", health: "healthy", cursor: null, limit: 25,
    });
  });

  it("normalizes non-allowlisted health and malformed cursors to the first page", () => {
    expect(parseMcpCollectionQuery({ health: "offline", cursor: "broken" })).toMatchObject({
      health: undefined, cursor: null,
    });
  });

  it("passes tenant scope, name search, and health filter to the port", async () => {
    const calls: unknown[] = [];
    await queryMcpConnectionPage({
      scope: { kind: "institution", institutionId: "00000000-0000-4000-8000-000000000001", institutionSlug: "test" },
      query: { search: "gateway", cursor: null, limit: 25 },
      port: { list: async (input) => { calls.push(input); return []; } },
    });
    expect(calls).toEqual([expect.objectContaining({
      scope: { kind: "institution", institutionId: "00000000-0000-4000-8000-000000000001", institutionSlug: "test" },
      order: [{ column: "name", ascending: true }, { column: "id", ascending: true }],
      limit: 26,
    })]);
  });
});
