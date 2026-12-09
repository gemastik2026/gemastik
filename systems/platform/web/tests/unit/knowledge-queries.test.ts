import { describe, expect, it, vi } from "vitest";
import type {
  ManagementActorContext,
  ResourceOwnerFilter,
} from "@/lib/resources/management-context";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
} from "@/lib/resources/management-context";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  getKnowledgeItemCounts,
  getKnowledgeItems,
  getKnowledgeItemsQuery,
  parseKnowledgeCollectionQuery,
  parseKnowledgeOwnerFilter,
  parseKnowledgeItemsQuery,
  queryKnowledgeCollection,
  SAFE_KNOWLEDGE_ITEM_COLUMNS,
  type KnowledgeCollectionItem,
  type KnowledgeCollectionPort,
} from "@/lib/knowledge/queries";

const { createAdminSupabaseMock } = vi.hoisted(() => ({ createAdminSupabaseMock: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));

type RecordedFilter = { col: string; op: string; value: unknown };
type QueryWithMeta = { __selected: string[]; __filters: RecordedFilter[] };

declare module "vitest" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- mirrors Vitest's generic Assertion<T> declaration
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
    const pass =
      Array.isArray(query?.__filters) &&
      query.__filters.some((f) => f.col === col && f.op === op && f.value === value);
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
    select: (columns: string) => {
      __selected.push(columns);
      return chain;
    },
    eq: (col: string, value: unknown) => {
      __filters.push({ col, op: "eq", value });
      return chain;
    },
    not: (col: string, op: string, value: unknown) => {
      __filters.push({ col, op: `not.${op}`, value });
      return chain;
    },
    is: (col: string, value: null) => {
      __filters.push({ col, op: "is", value });
      return chain;
    },
    in: (col: string, value: unknown) => {
      __filters.push({ col, op: "in", value });
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    or: (expression: string) => {
      __filters.push({ col: "or", op: expression, value: undefined });
      return chain;
    },
    then: (onfulfilled: (value: { data: Row[]; count: number | null; error: null }) => unknown) =>
      Promise.resolve({ data: rows, count, error: null }).then(onfulfilled),
  };
  return { chain: chain as never, __selected, __filters };
}

const platformSpaceId = "00000000-0000-4000-8000-000000000001";
const institutionId = "00000000-0000-4000-8000-000000000010";

const platformActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-0000000000aa",
  email: "platform@example.go.id",
  displayName: "Platform",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};
const platformManagement = createPlatformManagementContext(platformActor);
const institutionManagement = createInstitutionManagementContext(
  {
    actor: {
      ...platformActor,
      globalRole: null,
      memberships: [
        {
          institutionId,
          institutionSlug: "dinas-alpha",
          institutionName: "Dinas Alpha",
          institutionLogoUrl: "",
          institutionStatus: "active",
          membershipStatus: "active",
          role: "institution_admin",
        },
      ],
    },
    membership: {
      institutionId,
      institutionSlug: "dinas-alpha",
      institutionName: "Dinas Alpha",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  },
  "dinas-alpha",
);

function collectionItem(overrides: Partial<KnowledgeCollectionItem> = {}): KnowledgeCollectionItem {
  return {
    id: "src-1",
    title: "Dokumen",
    kind: "text",
    status: "ready",
    updatedAt: "2026-08-02T00:00:00Z",
    owner: {
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    },
    ...overrides,
  };
}

function zeroStatusCounts(ready = 0): Record<string, number> {
  return {
    uploaded: 0,
    parsing: 0,
    awaiting_review: 0,
    rejected: 0,
    approved: 0,
    indexing: 0,
    ready,
    parse_failed: 0,
    index_failed: 0,
    pending: 0,
    processing: 0,
    failed: 0,
    superseded: 0,
  };
}

function fakePort(
  items: KnowledgeCollectionItem[] = [],
  statusCounts: Record<string, number> = {},
): KnowledgeCollectionPort {
  return {
    list: async () => ({ items, totalCount: items.length }),
    statusCounts: async () => statusCounts,
  };
}

describe("parseKnowledgeItemsQuery", () => {
  it("accepts only Published and Unpublished status filters", () => {
    expect(parseKnowledgeItemsQuery({ status: "published", cursor: "abc" })).toEqual({
      status: "published",
      cursor: "abc",
    });
    expect(parseKnowledgeItemsQuery({ status: "unpublished" })).toEqual({
      status: "unpublished",
      cursor: null,
    });
    expect(parseKnowledgeItemsQuery({ status: "ready" })).toEqual({ status: null, cursor: null });
    expect(parseKnowledgeItemsQuery({ status: ["processing", "failed"] })).toEqual({
      status: null,
      cursor: null,
    });
    expect(parseKnowledgeItemsQuery({ status: "" })).toEqual({ status: null, cursor: null });
  });
});

describe("getKnowledgeItemsQuery", () => {
  it("selects exactly the safe item columns for the given Space and excludes unindexed rows", () => {
    const { chain, __selected, __filters } = makeChain();
    const query = getKnowledgeItemsQuery(
      { from: () => chain },
      {
        spaceId: platformSpaceId,
        status: null,
        cursor: null,
      },
    );
    (query as unknown as QueryWithMeta).__selected = __selected;
    (query as unknown as QueryWithMeta).__filters = __filters;
    expect(query).toHaveSelectedColumns(SAFE_KNOWLEDGE_ITEM_COLUMNS);
    expect(query).toHaveFilter("knowledge_space_id", "eq", platformSpaceId);
    expect(query).toHaveFilter("indexed_revision_id", "not.is", null);
  });

  it("filters Published by a serving active revision and Unpublished by its absence", () => {
    const published = makeChain();
    const publishedQuery = getKnowledgeItemsQuery(
      { from: () => published.chain },
      {
        spaceId: platformSpaceId,
        status: "published",
        cursor: null,
      },
    );
    (publishedQuery as unknown as QueryWithMeta).__selected = published.__selected;
    (publishedQuery as unknown as QueryWithMeta).__filters = published.__filters;
    expect(publishedQuery).toHaveFilter("active_revision_id", "not.is", null);

    const unpublished = makeChain();
    const unpublishedQuery = getKnowledgeItemsQuery(
      { from: () => unpublished.chain },
      {
        spaceId: platformSpaceId,
        status: "unpublished",
        cursor: null,
      },
    );
    (unpublishedQuery as unknown as QueryWithMeta).__selected = unpublished.__selected;
    (unpublishedQuery as unknown as QueryWithMeta).__filters = unpublished.__filters;
    expect(unpublishedQuery).toHaveFilter("active_revision_id", "is", null);
  });
});

describe("getKnowledgeItems", () => {
  it("maps rows to stable publication state and pending actions", async () => {
    const rows = [
      {
        id: "s1",
        title: "A",
        kind: "web",
        indexed_revision_id: "r1",
        active_revision_id: "r1",
        publication_action: null,
        publication_failure_code: null,
        updated_at: "2026-08-02T00:00:00Z",
      },
      {
        id: "s2",
        title: "B",
        kind: "text",
        indexed_revision_id: "r2",
        active_revision_id: null,
        publication_action: "publish",
        publication_failure_code: null,
        updated_at: "2026-08-02T00:01:00Z",
      },
    ];
    const { chain } = makeChain(rows);
    createAdminSupabaseMock.mockReturnValue({ from: () => chain });

    const page = await getKnowledgeItems({ spaceId: platformSpaceId, status: null, cursor: null });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      id: "s1",
      publicationState: "published",
      pendingAction: null,
      indexedRevisionId: "r1",
      activeRevisionId: "r1",
    });
    expect(page.items[1]).toMatchObject({
      id: "s2",
      publicationState: "unpublished",
      pendingAction: "publish",
      indexedRevisionId: "r2",
      activeRevisionId: null,
    });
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

    const page = await getKnowledgeItems({ spaceId: platformSpaceId, status: null, cursor: null });
    expect(page.items).toHaveLength(25);
    expect(page.nextCursor).not.toBeNull();
    expect(page.previousCursor).toBeNull();
  });
});

describe("getKnowledgeItemCounts", () => {
  it("counts published and unpublished items separately in the given Space and never counts unindexed rows", async () => {
    const published = makeChain([], 4);
    const unpublished = makeChain([], 2);
    let call = 0;
    createAdminSupabaseMock.mockReturnValue({
      from: () => (call++ === 0 ? published.chain : unpublished.chain),
    });

    const counts = await getKnowledgeItemCounts(platformSpaceId);
    expect(counts).toEqual({ published: 4, unpublished: 2 });
    expect(published.__filters).toContainEqual({
      col: "knowledge_space_id",
      op: "eq",
      value: platformSpaceId,
    });
    expect(published.__filters).toContainEqual({
      col: "indexed_revision_id",
      op: "not.is",
      value: null,
    });
    expect(unpublished.__filters).toContainEqual({
      col: "indexed_revision_id",
      op: "not.is",
      value: null,
    });
  });
});

describe("parseKnowledgeCollectionQuery", () => {
  it("parses search, type, status, and a validated cursor", () => {
    const parsed = parseKnowledgeCollectionQuery({
      search: "berita",
      type: "url",
      status: "ready",
    });
    expect(parsed).toMatchObject({ search: "berita", type: "url", status: "ready", limit: 25 });
    expect(parsed.cursor).toBeNull();
  });

  it("discards invalid type and status values", () => {
    const parsed = parseKnowledgeCollectionQuery({
      search: "",
      type: "hack",
      status: "bogus",
      cursor: "oops",
    });
    expect(parsed.type).toBeUndefined();
    expect(parsed.status).toBeUndefined();
    expect(parsed.cursor).toBeNull();
  });
});

describe("parseKnowledgeOwnerFilter", () => {
  it("parses all, platform, and institution filters from a query value", () => {
    expect(parseKnowledgeOwnerFilter("all")).toEqual({ kind: "all" });
    expect(parseKnowledgeOwnerFilter("platform")).toEqual({ kind: "platform" });
    expect(parseKnowledgeOwnerFilter(institutionId)).toEqual({
      kind: "institution",
      institutionId,
    });
    expect(parseKnowledgeOwnerFilter("not-a-uuid")).toEqual({ kind: "all" });
    expect(parseKnowledgeOwnerFilter(undefined)).toEqual({ kind: "all" });
  });
});

describe("queryKnowledgeCollection", () => {
  it("passes the requested owner filter for Platform and returns owner labels", async () => {
    let receivedFilter: ResourceOwnerFilter | undefined;
    const port = fakePort([
      collectionItem({
        id: "src-1",
        owner: {
          ownerScope: "institution",
          institutionId,
          institutionSlug: "dinas-alpha",
          institutionName: "Dinas Alpha",
          institutionStatus: "active",
        },
      }),
      collectionItem({
        id: "src-2",
        owner: {
          ownerScope: "institution",
          institutionId,
          institutionSlug: "dinas-alpha",
          institutionName: "Dinas Alpha",
          institutionStatus: "active",
        },
      }),
    ]);
    const patched: KnowledgeCollectionPort = {
      list: async (input) => {
        receivedFilter = input.ownerFilter;
        return port.list(input);
      },
      statusCounts: async () => zeroStatusCounts(2),
    };
    const page = await queryKnowledgeCollection({
      management: platformManagement,
      ownerFilter: { kind: "institution", institutionId },
      query: { search: undefined, type: undefined, status: undefined, cursor: null, limit: 25 },
      port: patched,
    });

    expect(receivedFilter).toEqual({ kind: "institution", institutionId });
    expect(page.items).toHaveLength(2);
    expect(page.items[1].owner.institutionId).toBe(institutionId);
    expect(page.statusCounts.ready).toBe(2);
    expect(page.filtered).toBe(true);
  });

  it("forces a workspace collection to its exact institution Space", async () => {
    let receivedFilter: ResourceOwnerFilter | undefined;
    const patched: KnowledgeCollectionPort = {
      list: async (input) => {
        receivedFilter = input.ownerFilter;
        return { items: [], totalCount: 0 };
      },
      statusCounts: async () => zeroStatusCounts(),
    };
    await queryKnowledgeCollection({
      management: institutionManagement,
      ownerFilter: { kind: "all" },
      query: { search: undefined, type: undefined, status: undefined, cursor: null, limit: 25 },
      port: patched,
    });
    expect(receivedFilter).toEqual({ kind: "institution", institutionId });
  });

  it("post-filters items that escape the SQL owner filter and adjusts the count", async () => {
    const port = fakePort([
      collectionItem({
        id: "own",
        owner: {
          ownerScope: "institution",
          institutionId,
          institutionSlug: "dinas-alpha",
          institutionName: "Dinas Alpha",
          institutionStatus: "active",
        },
      }),
      collectionItem({
        id: "foreign",
        owner: {
          ownerScope: "institution",
          institutionId: "99999999-9999-4000-8000-000000000001",
          institutionSlug: "other",
          institutionName: "Other",
          institutionStatus: "active",
        },
      }),
    ]);
    const page = await queryKnowledgeCollection({
      management: institutionManagement,
      ownerFilter: { kind: "all" },
      query: { search: undefined, type: undefined, status: undefined, cursor: null, limit: 25 },
      port,
    });
    expect(page.items.map((item) => item.id)).toEqual(["own"]);
    expect(page.totalCount).toBe(1);
  });

  it("paginates to the limit and exposes a next cursor when more rows exist", async () => {
    const items = Array.from({ length: 26 }, (_, i) =>
      collectionItem({ id: `s${i}`, updatedAt: `2026-08-02T00:${String(i).padStart(2, "0")}:00Z` }),
    );
    const port = fakePort(items, { ready: 26 });
    const page = await queryKnowledgeCollection({
      management: platformManagement,
      ownerFilter: { kind: "all" },
      query: { search: undefined, type: undefined, status: undefined, cursor: null, limit: 25 },
      port,
    });
    expect(page.items).toHaveLength(25);
    expect(page.nextCursor).not.toBeNull();
    expect(page.hasActiveJobs).toBe(false);
  });

  it("rejects a forged management context", async () => {
    await expect(
      queryKnowledgeCollection({
        management: { kind: "platform_admin", actorId: "x" } as unknown as ManagementActorContext,
        ownerFilter: { kind: "all" },
        query: { search: undefined, type: undefined, status: undefined, cursor: null, limit: 25 },
        port: fakePort(),
      }),
    ).rejects.toThrow("MANAGEMENT_CONTEXT_INVALID");
  });
});
