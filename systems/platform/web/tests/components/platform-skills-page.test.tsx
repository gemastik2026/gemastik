import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state: { skillCatalogProps: Record<string, unknown> | null } = {
    skillCatalogProps: null,
  };
  return {
    requirePlatformManagementContext: vi.fn(),
    getMcpCatalogPage: vi.fn(),
    getMcpOwnerFilterOptions: vi.fn(),
    get skillCatalogProps(): Record<string, unknown> | null {
      return state.skillCatalogProps;
    },
    set skillCatalogProps(value: Record<string, unknown> | null) {
      state.skillCatalogProps = value;
    },
  };
});

vi.mock("@/lib/auth/access", () => ({
  requirePlatformManagementContext: mocks.requirePlatformManagementContext,
}));

vi.mock("@/lib/mcp/catalog", () => ({
  getMcpCatalogPage: mocks.getMcpCatalogPage,
}));

vi.mock("@/lib/mcp/queries", () => ({
  getMcpOwnerFilterOptions: mocks.getMcpOwnerFilterOptions,
}));

vi.mock("@/components/admin/page-header", () => ({
  PageHeader: () => null,
}));

vi.mock("@/components/admin/page-state", () => ({
  PageState: () => null,
}));

vi.mock("@/components/mcp/skill-catalog", () => ({
  SkillCatalog: (props: Record<string, unknown>) => {
    mocks.skillCatalogProps = props;
    return null;
  },
}));

import PlatformSkillsPage from "@/app/(management)/platform/skills/page";

describe("platform Skill MCP catalogue page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.skillCatalogProps = null;
    mocks.requirePlatformManagementContext.mockResolvedValue({
      kind: "platform_admin",
      actorId: "00000000-0000-4000-8000-000000000001",
      createScope: { kind: "platform" },
    });
    mocks.getMcpOwnerFilterOptions.mockResolvedValue([]);
    mocks.getMcpCatalogPage.mockResolvedValue({
      items: [
        {
          id: "00000000-0000-4000-8000-000000000010",
          connectionId: "00000000-0000-4000-8000-000000000020",
          connectionName: "MCP PPID",
          uri: "skill://ppid/permohonan-informasi/SKILL.md",
          name: "permohonan-informasi-ppid",
          description: "Panduan PPID",
          digest: "digest",
          revision: 3,
          isActive: true,
          resourceCount: 1,
          updatedAt: "2026-12-11T00:00:00.000Z",
          connection: {
            id: "00000000-0000-4000-8000-000000000020",
            name: "MCP PPID",
            status: "healthy",
            discoveryRevision: 3,
          },
          owner: {
            ownerScope: "institution",
            institutionId: "00000000-0000-4000-8000-000000000030",
            institutionSlug: "ppid",
            institutionName: "PPID",
            institutionStatus: "active",
          },
        },
      ],
      page: 1,
      pageSize: 10,
      totalItems: 1,
      totalPages: 1,
      filtered: false,
    });
  });

  it("renders the stored MCP catalogue with the default active filter", async () => {
    render(await PlatformSkillsPage({ searchParams: Promise.resolve({}) }));

    expect(mocks.getMcpCatalogPage).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerFilter: { kind: "all" },
        status: "active",
        page: 1,
      }),
    );
    expect(mocks.skillCatalogProps?.["catalogBasePath"]).toBe("/platform/skills");
    expect(mocks.skillCatalogProps?.["connectionsBasePath"]).toBe("/platform/mcp");
    expect(mocks.skillCatalogProps?.["statusValue"]).toBe("active");
  });
});
