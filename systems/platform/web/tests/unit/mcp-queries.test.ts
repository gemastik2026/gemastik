import { describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type ResourceOwnerSummary,
} from "@/lib/resources/management-context";
import {
  parseMcpCollectionQuery,
  parseMcpOwnerFilter,
  queryMcpConnectionPage,
  type McpConnectionQueryPort,
} from "@/lib/mcp/queries";
import type { McpConnectionListItem } from "@/lib/mcp/types";

const actorId = "00000000-0000-4000-8000-000000000101";
const alphaId = "00000000-0000-4000-8000-000000000102";
const betaId = "00000000-0000-4000-8000-000000000103";

const platformOwner: ResourceOwnerSummary = {
  ownerScope: "platform",
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};
const alphaOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: alphaId,
  institutionSlug: "alpha",
  institutionName: "Dinas Alpha",
  institutionStatus: "active",
};
const betaOwner: ResourceOwnerSummary = {
  ownerScope: "institution",
  institutionId: betaId,
  institutionSlug: "beta",
  institutionName: "Dinas Beta",
  institutionStatus: "inactive",
};

const platformManagement = createPlatformManagementContext({
  id: actorId,
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
});

const alphaMembership = {
  institutionId: alphaId,
  institutionSlug: "alpha",
  institutionName: "Dinas Alpha",
  institutionLogoUrl: "",
  institutionStatus: "active" as const,
  membershipStatus: "active" as const,
  role: "institution_admin" as const,
};
const alphaActor: VerifiedActor = {
  id: actorId,
  email: "alpha@example.test",
  displayName: "Alpha Admin",
  globalRole: null,
  disabled: false,
  memberships: [alphaMembership],
};
const alphaManagement = createInstitutionManagementContext(
  {
    actor: alphaActor,
    membership: alphaMembership,
  },
  "alpha",
);

function item(id: string, name: string, owner: ResourceOwnerSummary): McpConnectionListItem {
  return {
    id,
    name,
    endpoint: `https://${name.toLowerCase().replaceAll(" ", "-")}.example.test/mcp`,
    authType: "none",
    status: "healthy",
    discoveryRevision: 1,
    lastCheckedAt: "2026-08-05T00:00:00.000Z",
    owner,
  };
}

function port(rows: McpConnectionListItem[]): McpConnectionQueryPort {
  return {
    list: vi.fn(({ ownerFilter }) => {
      try {
        const items = rows.filter(
          (row) =>
            ownerFilter.kind === "all" ||
            (ownerFilter.kind === "platform" && row.owner.ownerScope === "platform") ||
            (ownerFilter.kind === "institution" &&
              row.owner.institutionId === ownerFilter.institutionId),
        );
        return Promise.resolve({ items, totalCount: items.length });
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    }),
  };
}

const query = { search: undefined, health: undefined, cursor: null, limit: 25 } as const;

describe("MCP collection query", () => {
  it("normalizes URL filters and fixes page size at 25", () => {
    expect(parseMcpCollectionQuery({ search: "  pembayaran ", health: "healthy" })).toEqual({
      search: "pembayaran",
      health: "healthy",
      cursor: null,
      limit: 25,
    });
  });

  it("normalizes non-allowlisted health and malformed cursors to the first page", () => {
    expect(parseMcpCollectionQuery({ health: "offline", cursor: "broken" })).toMatchObject({
      health: undefined,
      cursor: null,
    });
  });

  it("parses owner filter values, defaulting invalid ones to all", () => {
    expect(parseMcpOwnerFilter(undefined)).toEqual({ kind: "all" });
    expect(parseMcpOwnerFilter("all")).toEqual({ kind: "all" });
    expect(parseMcpOwnerFilter("platform")).toEqual({ kind: "platform" });
    expect(parseMcpOwnerFilter(alphaId)).toEqual({ kind: "institution", institutionId: alphaId });
    expect(parseMcpOwnerFilter("not-a-uuid")).toEqual({ kind: "all" });
  });

  it("returns Platform aggregate rows with active and inactive owner summaries", async () => {
    const queryPort = port([
      item("00000000-0000-4000-8000-000000000201", "Platform", platformOwner),
      item("00000000-0000-4000-8000-000000000202", "Alpha", alphaOwner),
      item("00000000-0000-4000-8000-000000000203", "Beta", betaOwner),
    ]);

    const page = await queryMcpConnectionPage({
      management: platformManagement,
      ownerFilter: { kind: "all" },
      query,
      port: queryPort,
    });

    expect(page.items.map((row) => row.owner)).toEqual([platformOwner, alphaOwner, betaOwner]);
    expect(page.totalCount).toBe(3);
    expect(page.filtered).toBe(false);
    expect(JSON.stringify(page.items)).not.toContain("credential");
  });

  it("applies a Platform institution filter, including inactive institutions", async () => {
    const queryPort = port([
      item("00000000-0000-4000-8000-000000000201", "Platform", platformOwner),
      item("00000000-0000-4000-8000-000000000203", "Beta", betaOwner),
    ]);

    const page = await queryMcpConnectionPage({
      management: platformManagement,
      ownerFilter: { kind: "institution", institutionId: betaId },
      query,
      port: queryPort,
    });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.owner).toEqual(betaOwner);
    expect(queryPort.list).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerFilter: { kind: "institution", institutionId: betaId },
      }),
    );
    expect(page.filtered).toBe(true);
  });

  it("forces a workspace collection to its verified owner and drops defensive foreign rows", async () => {
    const queryPort: McpConnectionQueryPort = {
      list: vi.fn().mockResolvedValue({
        items: [
          item("00000000-0000-4000-8000-000000000202", "Alpha", alphaOwner),
          item("00000000-0000-4000-8000-000000000203", "Beta", betaOwner),
        ],
        totalCount: 2,
      }),
    };

    const page = await queryMcpConnectionPage({
      management: alphaManagement,
      ownerFilter: { kind: "all" },
      query,
      port: queryPort,
    });

    expect(queryPort.list).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerFilter: { kind: "institution", institutionId: alphaId },
      }),
    );
    expect(page.items.map((row) => row.owner.institutionId)).toEqual([alphaId]);
    expect(page.totalCount).toBe(1);
  });

  it("rejects a forged management context", async () => {
    await expect(
      queryMcpConnectionPage({
        management: { ...platformManagement },
        ownerFilter: { kind: "all" },
        query,
        port: port([]),
      }),
    ).rejects.toThrow("MANAGEMENT_CONTEXT_INVALID");
  });
});
