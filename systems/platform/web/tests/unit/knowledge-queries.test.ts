import { describe, expect, it, vi } from "vitest";
import {
  getKnowledgeItemCounts,
  getKnowledgeItems,
  getKnowledgeItemsQuery,
  parseKnowledgeItemsQuery,
  SAFE_KNOWLEDGE_ITEM_COLUMNS,
} from "@/lib/knowledge/queries";

const { createAdminSupabaseMock } = vi.hoisted(() => ({ createAdminSupabaseMock: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));

type RecordedFilter = { col: string; op: string; value: unknown };
type QueryWithMeta = { __selected: string[]; __filters: RecordedFilter[] };

declare module "vitest" {
  interface Assertion<T> {
    toHaveSelectedColumns(columns: string): void;
    toHaveFilter(col: string, op: string, value: unknown): void;
  }
}

expect.extend({
  toHaveSelectedColumns(received: unknown, columns: string) {
    const query = received as QueryWithMeta;
    const pass = Array.isArray(query?.__selected) && query.__selected.includes(columns);
    return { pass, message: () => `expected query to select columns "${columns}"` };
  },
  toHaveFilter(received: unknown, col: string, op: string, value: unknown) {
    const query = received as QueryWithMeta;
    const pass = Array.isArray(query?.__filters)
      && query.__filters.some((f) => f.col === col && f.op === op && f.value === value);
    return { pass, message: () => `expected query to filter "${col}" ${op}` };
  },
});

type Row = Record<string, unknown>;

function makeChain(rows: Row[] = [], count: number | null = null) {
  const __selected: string[] = [];
  const __filters: RecordedFilter[] = [];
  const chain: Record<string, unknown> = {
    __selected,
    __filters,
    select: (columns: string) => { __selected.push(columns); return chain; },
    eq: (col: string, value: unknown) => { __filters.push({ col, op: "eq", value }); return chain; },
    not: (col: string, op: string, value: unknown) => { __filters.push({ col, op: `not.${op}`, value }); return chain; },
    is: (col: string, value: null) => { __filters.push({ col, op: "is", value }); return chain; },
    order: () => chain,
    limit: () => chain,
    or: (expression: string) => { __filters.push({ col: "or", op: expression, value: undefined }); return chain; },
    then: (onfulfilled: (value: { data: Row[]; count: number | null; error: null }) => unknown) =>
      Promise.resolve({ data: rows, count, error: null }).then(onfulfilled),
  };
  return { chain: chain as never, __selected, __filters };
}

const institutionId = "00000000-0000-4000-8000-000000000001";

describe("parseKnowledgeItemsQuery", () => {
  it("accepts only Published and Unpublished status filters", () => {
    expect(parseKnowledgeItemsQuery({ status: "published", cursor: "abc" })).toEqual({ status: "published", cursor: "abc" });
    expect(parseKnowledgeItemsQuery({ status: "unpublished" })).toEqual({ status: "unpublished", cursor: null });
    expect(parseKnowledgeItemsQuery({ status: "ready" })).toEqual({ status: null, cursor: null });
    expect(parseKnowledgeItemsQuery({ status: ["processing", "failed"] })).toEqual({ status: null, cursor: null });
    expect(parseKnowledgeItemsQuery({ status: "" })).toEqual({ status: null, cursor: null });
  });
});

describe("getKnowledgeItemsQuery", () => {
  it("selects exactly the safe item columns and excludes unindexed rows", () => {
    const { chain, __selected, __filters } = makeChain();
    const query = getKnowledgeItemsQuery({ from: () => chain } as never, {
      institutionId,
      status: null,
      cursor: null,
    });
    (query as unknown as QueryWithMeta).__selected = __selected;
    (query as unknown as QueryWithMeta).__filters = __filters;
    expect(query).toHaveSelectedColumns(SAFE_KNOWLEDGE_ITEM_COLUMNS);
    expect(query).toHaveFilter("indexed_revision_id", "not.is", null);
  });

  it("filters Published by a serving active revision and Unpublished by its absence", () => {
    const published = makeChain();
    const publishedQuery = getKnowledgeItemsQuery({ from: () => published.chain } as never, {
      institutionId,
      status: "published",
      cursor: null,
    });
    (publishedQuery as unknown as QueryWithMeta).__selected = published.__selected;
    (publishedQuery as unknown as QueryWithMeta).__filters = published.__filters;
    expect(publishedQuery).toHaveFilter("active_revision_id", "not.is", null);

    const unpublished = makeChain();
    const unpublishedQuery = getKnowledgeItemsQuery({ from: () => unpublished.chain } as never, {
      institutionId,
      status: "unpublished",
      cursor: null,
    });
    (unpublishedQuery as unknown as QueryWithMeta).__selected = unpublished.__selected;
    (unpublishedQuery as unknown as QueryWithMeta).__filters = unpublished.__filters;
    expect(unpublishedQuery).toHaveFilter("active_revision_id", "is", null);
  });
});

describe("getKnowledgeItems", () => {
  it("maps rows to stable publication state and pending actions", async () => {
    const rows = [
      { id: "s1", title: "A", kind: "web", indexed_revision_id: "r1", active_revision_id: "r1", publication_action: null, publication_failure_code: null, updated_at: "2026-08-02T00:00:00Z" },
      { id: "s2", title: "B", kind: "text", indexed_revision_id: "r2", active_revision_id: null, publication_action: "publish", publication_failure_code: null, updated_at: "2026-08-02T00:01:00Z" },
    ];
    const { chain } = makeChain(rows);
    createAdminSupabaseMock.mockReturnValue({ from: () => chain });

    const page = await getKnowledgeItems({ institutionId, status: null, cursor: null });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({ id: "s1", publicationState: "published", pendingAction: null, indexedRevisionId: "r1", activeRevisionId: "r1" });
    expect(page.items[1]).toMatchObject({ id: "s2", publicationState: "unpublished", pendingAction: "publish", indexedRevisionId: "r2", activeRevisionId: null });
  });

  it("limits a page to 25 and exposes a next cursor when more rows exist", async () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({
      id: `s${i}`,
      title: `T ${i}`,
      kind: "file",
      indexed_revision_id: `r${i}`,
      active_revision_id: null,
      publication_action: null,
      publication_failure_code: null,
      updated_at: `2026-08-02T00:${String(i).padStart(2, "0")}:00Z`,
    }));
    const { chain } = makeChain(rows);
    createAdminSupabaseMock.mockReturnValue({ from: () => chain });

    const page = await getKnowledgeItems({ institutionId, status: null, cursor: null });
    expect(page.items).toHaveLength(25);
    expect(page.nextCursor).not.toBeNull();
    expect(page.previousCursor).toBeNull();
  });
});

describe("getKnowledgeItemCounts", () => {
  it("counts published and unpublished items separately and never counts unindexed rows", async () => {
    const published = makeChain([], 4);
    const unpublished = makeChain([], 2);
    let call = 0;
    createAdminSupabaseMock.mockReturnValue({ from: () => (call++ === 0 ? published.chain : unpublished.chain) });

    const counts = await getKnowledgeItemCounts(institutionId);
    expect(counts).toEqual({ published: 4, unpublished: 2 });
    expect(published.__filters).toContainEqual({ col: "indexed_revision_id", op: "not.is", value: null });
    expect(unpublished.__filters).toContainEqual({ col: "indexed_revision_id", op: "not.is", value: null });
  });
});
