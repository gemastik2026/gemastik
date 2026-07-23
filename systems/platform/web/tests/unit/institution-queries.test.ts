import { describe, expect, it, vi } from "vitest";
import { queryInstitutions } from "@/lib/institutions/queries";

const { createAdminSupabaseMock } = vi.hoisted(() => {
  return { createAdminSupabaseMock: vi.fn() };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: createAdminSupabaseMock,
}));

interface MockQuery {
  or: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  limit: ReturnType<typeof vi.fn>;
}

function makeChainedResponse(data: Array<Record<string, unknown>>, count: number | null = null, error: unknown = null) {
  return { data, count, error };
}

let estimatedCount = 0;

function mockFrom(_table: string, countOverride?: number): MockQuery {
  estimatedCount = countOverride ?? 0;
  const chain: MockQuery = {
    or: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    select: vi.fn(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn(),
  };

  chain.select.mockImplementation((_columns: string, opts?: { count?: string; head?: boolean }) => {
    if (opts?.head) {
      return Promise.resolve({ data: null, count: estimatedCount, error: null });
    }
    return chain;
  });

  chain.limit.mockResolvedValue(makeChainedResponse([], 0));

  return chain;
}

const sampleInstitutions = [
  { id: "id-1", name: "Dinas A", slug: "dinas-a", status: "active", deactivated_at: null, created_by: "admin-1" },
  { id: "id-2", name: "Dinas B", slug: "dinas-b", status: "active", deactivated_at: null, created_by: "admin-1" },
  { id: "id-3", name: "Dinas C", slug: "dinas-c", status: "inactive", deactivated_at: "2026-07-20T00:00:00.000Z", created_by: "admin-1" },
];

describe("institution queries", () => {
  it("returns all institutions when no filters are applied", async () => {
    const chain = makeChainedResponse(sampleInstitutions);
    const query = mockFrom("institutions");
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({});

    expect(result.items).toHaveLength(3);
    expect(result.items[0]).toMatchObject({ name: "Dinas A", slug: "dinas-a", status: "active" });
    expect(result.nextCursor).toBeNull();
    expect(result.previousCursor).toBeNull();
  });

  it("filters by search across name and slug", async () => {
    const chain = makeChainedResponse([sampleInstitutions[1]]);
    const query = mockFrom("institutions");
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({ search: "Dinas B" });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].name).toBe("Dinas B");
    expect(query.or).toHaveBeenCalled();
  });

  it("filters by status", async () => {
    const chain = makeChainedResponse([sampleInstitutions[2]]);
    const query = mockFrom("institutions");
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({ status: "inactive" });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].status).toBe("inactive");
    expect(query.eq).toHaveBeenCalledWith("status", "inactive");
  });

  it("returns nextCursor when there are more items than limit", async () => {
    const manyItems = Array.from({ length: 26 }, (_, i) => ({
      id: `id-${i + 1}`,
      name: `Dinas ${String.fromCharCode(65 + i)}`,
      slug: `dinas-${String.fromCharCode(65 + i)}`,
      status: "active" as const,
      deactivated_at: null,
      created_by: "admin-1",
    }));
    const chain = makeChainedResponse(manyItems);
    const query = mockFrom("institutions");
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({ limit: 25 });

    expect(result.items).toHaveLength(25);
    expect(result.nextCursor).toBeTruthy();
  });

  it("returns no nextCursor when results fit within limit", async () => {
    const chain = makeChainedResponse(sampleInstitutions);
    const query = mockFrom("institutions");
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({ limit: 25 });

    expect(result.items).toHaveLength(3);
    expect(result.nextCursor).toBeNull();
  });

  it("paginates forward using cursor", async () => {
    const page1Data = [...sampleInstitutions, { id: "id-4", name: "Dinas D", slug: "dinas-d", status: "active", deactivated_at: null, created_by: "admin-1" }];
    const query = mockFrom("institutions");
    query.limit
      .mockResolvedValueOnce(makeChainedResponse(page1Data))
      .mockResolvedValueOnce(makeChainedResponse([sampleInstitutions[2]]));
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const firstPage = await queryInstitutions({ limit: 3 });

    expect(firstPage.items).toHaveLength(3);
    expect(firstPage.nextCursor).toBeTruthy();
    expect(firstPage.previousCursor).toBeNull();

    const secondPage = await queryInstitutions({ limit: 3, cursor: firstPage.nextCursor! });

    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0].name).toBe("Dinas C");
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.previousCursor).toBe(firstPage.nextCursor);
  });

  it("returns totalCount from estimated count", async () => {
    const chain = makeChainedResponse(sampleInstitutions);
    const query = mockFrom("institutions", 42);
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({});

    expect(result.totalCount).toBe(42);
  });

  it("returns empty items and null cursors when no data", async () => {
    const chain = makeChainedResponse([], 0);
    const query = mockFrom("institutions", 0);
    query.limit.mockResolvedValue(chain);
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    const result = await queryInstitutions({});

    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
    expect(result.previousCursor).toBeNull();
    expect(result.totalCount).toBe(0);
  });

  it("propagates database error", async () => {
    const query = mockFrom("institutions");
    query.limit.mockResolvedValue({ data: null, error: new Error("connection refused"), count: null });
    createAdminSupabaseMock.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    await expect(queryInstitutions({})).rejects.toThrow("Daftar instansi tidak dapat dimuat.");
  });
});
