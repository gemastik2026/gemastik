import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiServerRequest } = vi.hoisted(() => ({ apiServerRequest: vi.fn() }));

vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));

import { queryInstitutions } from "@/lib/institutions/queries";

const sampleInstitutions = [
  {
    id: "id-1",
    name: "Dinas A",
    slug: "dinas-a",
    status: "active",
    deactivated_at: null,
    created_by: "admin-1",
    logo_path: null,
  },
  {
    id: "id-2",
    name: "Dinas B",
    slug: "dinas-b",
    status: "active",
    deactivated_at: null,
    created_by: "admin-1",
    logo_path: null,
  },
  {
    id: "id-3",
    name: "Dinas C",
    slug: "dinas-c",
    status: "inactive",
    deactivated_at: "2026-07-20T00:00:00.000Z",
    created_by: "admin-1",
    logo_path: null,
  },
];

function mockInstitutions(rows = sampleInstitutions) {
  apiServerRequest.mockResolvedValue({
    ok: true,
    status: 200,
    error: null,
    data: { institutions: rows },
  });
}

describe("institution queries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInstitutions();
  });

  it("returns all institutions when no filters are applied", async () => {
    const result = await queryInstitutions({});

    expect(result.items).toHaveLength(3);
    expect(result.items[0]).toMatchObject({ name: "Dinas A", slug: "dinas-a", status: "active" });
    expect(result.nextCursor).toBeNull();
    expect(result.previousCursor).toBeNull();
  });

  it("filters by search across name and slug", async () => {
    const result = await queryInstitutions({ search: "Dinas B" });

    expect(result.items).toHaveLength(1);
    expect(requiredValue(result.items[0]).name).toBe("Dinas B");
  });

  it("filters by status", async () => {
    const result = await queryInstitutions({ status: "inactive" });

    expect(result.items).toHaveLength(1);
    expect(requiredValue(result.items[0]).status).toBe("inactive");
  });

  it("returns nextCursor when there are more items than limit", async () => {
    mockInstitutions(
      Array.from({ length: 26 }, (_, i) => ({
        id: `id-${String(i + 1)}`,
        name: `Dinas ${String.fromCharCode(65 + i)}`,
        slug: `dinas-${String.fromCharCode(65 + i)}`,
        status: "active" as const,
        deactivated_at: null,
        created_by: "admin-1",
        logo_path: null,
      })),
    );

    const result = await queryInstitutions({ limit: 25 });

    expect(result.items).toHaveLength(25);
    expect(result.nextCursor).toBeTruthy();
  });

  it("returns no nextCursor when results fit within limit", async () => {
    const result = await queryInstitutions({ limit: 25 });

    expect(result.items).toHaveLength(3);
    expect(result.nextCursor).toBeNull();
  });

  it("paginates forward using cursor", async () => {
    mockInstitutions([
      ...sampleInstitutions,
      {
        id: "id-4",
        name: "Dinas D",
        slug: "dinas-d",
        status: "active",
        deactivated_at: null,
        created_by: "admin-1",
        logo_path: null,
      },
    ]);

    const firstPage = await queryInstitutions({ limit: 3 });

    expect(firstPage.items).toHaveLength(3);
    expect(firstPage.nextCursor).toBeTruthy();
    expect(firstPage.previousCursor).toBeNull();

    const secondPage = await queryInstitutions({
      limit: 3,
      cursor: requiredValue(firstPage.nextCursor),
    });

    expect(secondPage.items).toHaveLength(1);
    expect(requiredValue(secondPage.items[0]).name).toBe("Dinas D");
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.previousCursor).toBe(firstPage.nextCursor);
  });

  it("returns totalCount from the full collection", async () => {
    const result = await queryInstitutions({});
    expect(result.totalCount).toBe(3);
  });

  it("returns empty items and null cursors when no data", async () => {
    mockInstitutions([]);
    const result = await queryInstitutions({});

    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
    expect(result.previousCursor).toBeNull();
    expect(result.totalCount).toBe(0);
  });

  it("propagates API failure", async () => {
    apiServerRequest.mockResolvedValue({
      ok: false,
      status: 503,
      error: "API_UNAVAILABLE",
      data: null,
    });
    await expect(queryInstitutions({})).rejects.toThrow("Daftar instansi tidak dapat dimuat.");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
