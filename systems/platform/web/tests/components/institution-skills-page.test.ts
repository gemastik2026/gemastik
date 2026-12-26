import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_PAGE_SIZE } from "@/lib/management/pagination";

const mocks = vi.hoisted(() => ({
  requireInstitutionManagementContext: vi.fn(),
  getMcpCatalogPage: vi.fn(),
  notFound: vi.fn(),
  skillCatalogProps: null as Record<string, unknown> | null,
}));

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
}));

vi.mock("@/lib/auth/access", () => ({
  requireInstitutionManagementContext: mocks.requireInstitutionManagementContext,
}));

vi.mock("@/lib/mcp/catalog", () => ({
  getMcpCatalogPage: mocks.getMcpCatalogPage,
}));

vi.mock("@/components/mcp/mcp-tabs", () => ({
  McpTabs: () => null,
}));

vi.mock("@/components/mcp/skill-catalog", () => ({
  SkillCatalog: (props: Record<string, unknown>) => {
    mocks.skillCatalogProps = props;
    return null;
  },
}));

vi.mock("@/components/admin/page-state", () => ({
  PageState: () => null,
}));

import WorkspaceSkillsPage from "@/app/(management)/workspace/[institutionSlug]/skills/page";

const actorId = "00000000-0000-4000-8000-000000000401";
const institutionId = "00000000-0000-4000-8000-000000000402";

const management = {
  kind: "institution_admin" as const,
  actorId,
  scope: {
    kind: "institution" as const,
    institutionId,
    institutionSlug: "ppid",
  },
};

const catalog = {
  items: [
    {
      id: "00000000-0000-4000-8000-000000000410",
      connectionId: "00000000-0000-4000-8000-000000000420",
      connectionName: "MCP PPID",
      uri: "skill://ppid/permohonan-informasi/SKILL.md",
      name: "permohonan-informasi-ppid",
      description: "Panduan PPID",
      digest: "digest",
      revision: 3,
      isActive: true,
      resourceCount: 1,
      updatedAt: "2026-12-26T00:00:00.000Z",
      connection: {
        id: "00000000-0000-4000-8000-000000000420",
        name: "MCP PPID",
        status: "healthy",
        discoveryRevision: 3,
      },
      owner: {
        ownerScope: "institution",
        institutionId,
        institutionSlug: "ppid",
        institutionName: "PPID",
        institutionStatus: "active",
      },
    },
  ],
  page: 2,
  pageSize: PLATFORM_PAGE_SIZE,
  totalItems: 11,
  totalPages: 2,
  filtered: true,
};

describe("institution Skills page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.skillCatalogProps = null;
    mocks.requireInstitutionManagementContext.mockResolvedValue(management);
    mocks.getMcpCatalogPage.mockResolvedValue(catalog);
    mocks.notFound.mockImplementation(() => {
      throw new Error("NEXT_NOT_FOUND");
    });
  });

  it("renders the institution-scoped MCP Skill catalogue", async () => {
    const search = "a".repeat(200);

    render(
      await WorkspaceSkillsPage({
        params: Promise.resolve({ institutionSlug: "ppid" }),
        searchParams: Promise.resolve({ search, status: "all", page: "2" }),
      }),
    );

    expect(mocks.requireInstitutionManagementContext).toHaveBeenCalledWith("ppid");
    expect(mocks.getMcpCatalogPage).toHaveBeenCalledWith({
      management,
      ownerFilter: { kind: "institution", institutionId },
      search: "a".repeat(120),
      status: "all",
      page: 2,
      pageSize: PLATFORM_PAGE_SIZE,
    });
    expect(screen.getByRole("heading", { name: "Katalog Skill MCP" })).toBeInTheDocument();
    expect(mocks.skillCatalogProps).toEqual({
      items: catalog.items,
      catalogBasePath: "/workspace/ppid/skills",
      connectionsBasePath: "/workspace/ppid/mcp",
      pathname: "/workspace/ppid/skills",
      searchValue: "a".repeat(120),
      statusValue: "all",
      pagination: catalog,
    });
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it("renders not found when the institution catalogue cannot be loaded", async () => {
    mocks.getMcpCatalogPage.mockRejectedValue(new Error("Katalog Skill MCP tidak dapat dimuat."));

    await expect(
      WorkspaceSkillsPage({
        params: Promise.resolve({ institutionSlug: "ppid" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    expect(mocks.notFound).toHaveBeenCalledTimes(1);
    expect(mocks.skillCatalogProps).toBeNull();
  });
});
