import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePlatformManagementContext: vi.fn(),
  getSkillCollection: vi.fn(),
  getSkillOwnerFilterOptions: vi.fn(),
  skillCollectionProps: null as Record<string, unknown> | null,
  loadSkillCollectionAction: vi.fn(),
  publishSkillAction: vi.fn(),
  unpublishSkillAction: vi.fn(),
  archiveSkillAction: vi.fn(),
  restoreSkillAction: vi.fn(),
  hardDeleteSkillAction: vi.fn(),
  duplicateSkillAction: vi.fn(),
  duplicateSkillCollectionAction: vi.fn(),
}));

vi.mock("@/lib/auth/access", () => ({
  requirePlatformManagementContext: mocks.requirePlatformManagementContext,
}));

vi.mock("@/lib/skills/queries", () => ({
  getSkillCollection: mocks.getSkillCollection,
  getSkillOwnerFilterOptions: mocks.getSkillOwnerFilterOptions,
}));

vi.mock("@/components/admin/page-header", () => ({
  PageHeader: () => null,
}));

vi.mock("@/components/agents/skill-collection", () => ({
  SkillCollection: (props: Record<string, unknown>) => {
    mocks.skillCollectionProps = props;
    return null;
  },
}));

vi.mock("@/app/(management)/platform/skills/actions", () => ({
  loadSkillCollectionAction: mocks.loadSkillCollectionAction,
  publishSkillAction: mocks.publishSkillAction,
  unpublishSkillAction: mocks.unpublishSkillAction,
  archiveSkillAction: mocks.archiveSkillAction,
  restoreSkillAction: mocks.restoreSkillAction,
  hardDeleteSkillAction: mocks.hardDeleteSkillAction,
  duplicateSkillAction: mocks.duplicateSkillAction,
  duplicateSkillCollectionAction: mocks.duplicateSkillCollectionAction,
}));

import PlatformSkillsPage from "@/app/(management)/platform/skills/page";

describe("platform Skills page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.skillCollectionProps = null;
    mocks.getSkillCollection.mockResolvedValue({ skills: [] });
    mocks.requirePlatformManagementContext.mockResolvedValue({
      kind: "platform_admin",
      actorId: "00000000-0000-4000-8000-000000000001",
      createScope: { kind: "platform" },
    });
  });

  it("passes a named Server Action for duplicate lifecycle operations", async () => {
    mocks.getSkillOwnerFilterOptions.mockResolvedValue([]);
    render(await PlatformSkillsPage({ searchParams: Promise.resolve({}) }));

    expect(mocks.getSkillCollection).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerFilter: { kind: "all" },
        cursor: null,
      }),
    );
    expect(mocks.skillCollectionProps?.onDuplicate).toBe(mocks.duplicateSkillCollectionAction);
    expect(mocks.skillCollectionProps?.ownerOptions).toEqual([]);
  });
});
