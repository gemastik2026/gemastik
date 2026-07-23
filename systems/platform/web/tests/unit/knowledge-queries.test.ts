import { describe, expect, it } from "vitest";
import { parseKnowledgeCollectionQuery, queryKnowledgeCollection } from "@/lib/knowledge/queries";

describe("knowledge collection query", () => {
  it("normalizes URL filters and fixes the page size at 25", () => {
    expect(parseKnowledgeCollectionQuery({ search: "  SOP ", type: "file", status: "ready", limit: "99" })).toEqual({
      search: "SOP",
      type: "file",
      status: "ready",
      cursor: null,
      limit: 25,
    });
    expect(parseKnowledgeCollectionQuery({ type: "other", status: "other", cursor: "broken" })).toMatchObject({
      type: undefined,
      status: undefined,
      cursor: null,
    });
  });

  it("passes tenant scope, stable order, and filters to the port", async () => {
    const calls: unknown[] = [];
    await queryKnowledgeCollection({
      institutionId: "00000000-0000-4000-8000-000000000001",
      query: { search: "anggaran", type: "url", status: "processing", cursor: null, limit: 25 },
      port: { list: async (input) => { calls.push(input); return []; } },
    });
    expect(calls).toEqual([expect.objectContaining({
      institutionId: "00000000-0000-4000-8000-000000000001",
      order: [{ column: "updated_at", ascending: false }, { column: "id", ascending: false }],
      limit: 26,
    })]);
  });
});
