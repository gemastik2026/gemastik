import { describe, expect, it } from "vitest";
import { parseAgentCollectionQuery } from "@/lib/agents/queries";

describe("agent collection query", () => {
  it("normalizes URL search/status and fixes the page size at 25", () => {
    expect(parseAgentCollectionQuery({ search: "  layanan  ", status: "published" })).toEqual({
      search: "layanan",
      status: "published",
      cursor: null,
      limit: 25,
    });
  });

  it("normalizes non-allowlisted status and malformed cursors to the first page", () => {
    expect(parseAgentCollectionQuery({ status: "deleted", cursor: "bad" })).toEqual({
      search: undefined,
      status: undefined,
      cursor: null,
      limit: 25,
    });
  });
});
