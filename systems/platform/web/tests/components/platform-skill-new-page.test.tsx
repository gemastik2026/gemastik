import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePlatformManagementContext: vi.fn(),
  createInitialSkillStudioState: vi.fn(),
  getSkillOwnerFilterOptions: vi.fn(),
  queryMcpReference: vi.fn(),
  skillStudioProps: null as Record<string, unknown> | null,
  saveSkillStudioAction: vi.fn(),
  loadNewSkillStudioAction: vi.fn(),
  inspectSkillUploadStudioAction: vi.fn(),
  validateSkillStudioAction: vi.fn(),
  loadMcpReferenceAction: vi.fn(),
}));

vi.mock("@/lib/auth/access", () => ({
  requirePlatformManagementContext: mocks.requirePlatformManagementContext,
}));

vi.mock("@/lib/skills/editor-state.server", () => ({
  createInitialSkillStudioState: mocks.createInitialSkillStudioState,
}));

vi.mock("@/lib/skills/mcp-reference", () => ({
  queryMcpReference: mocks.queryMcpReference,
}));

vi.mock("@/lib/skills/queries", () => ({
  getSkillOwnerFilterOptions: mocks.getSkillOwnerFilterOptions,
}));

vi.mock("@/components/skill-studio/skill-studio", () => ({
  SkillStudio: (props: Record<string, unknown>) => {
    mocks.skillStudioProps = props;
    return null;
  },
}));

vi.mock("@/app/(management)/platform/skills/actions", () => ({
  saveSkillStudioAction: mocks.saveSkillStudioAction,
  loadNewSkillStudioAction: mocks.loadNewSkillStudioAction,
  inspectSkillUploadStudioAction: mocks.inspectSkillUploadStudioAction,
  validateSkillStudioAction: mocks.validateSkillStudioAction,
  loadMcpReferenceAction: mocks.loadMcpReferenceAction,
}));

import NewPlatformSkillPage from "@/app/(management)/platform/skills/new/page";

describe("platform new Skill page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.skillStudioProps = null;
    mocks.requirePlatformManagementContext.mockResolvedValue({
      kind: "platform_admin",
      actorId: "00000000-0000-4000-8000-000000000001",
      createScope: { kind: "platform" },
    });
    mocks.createInitialSkillStudioState.mockReturnValue({});
    mocks.getSkillOwnerFilterOptions.mockResolvedValue([]);
    mocks.queryMcpReference.mockResolvedValue([]);
  });

  it("passes the MCP reference Server Action directly to the client component", async () => {
    render(await NewPlatformSkillPage());

    expect(mocks.skillStudioProps?.onRefreshMcpReference).toBe(mocks.loadMcpReferenceAction);
  });
});
