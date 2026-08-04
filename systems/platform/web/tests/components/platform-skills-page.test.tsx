import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  platformScope: vi.fn(() => ({ kind: "platform" })),
  getSkillCollection: vi.fn(),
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
  requirePlatformAdmin: mocks.requirePlatformAdmin,
}));

vi.mock("@/lib/resources/scope", () => ({
  platformScope: mocks.platformScope,
}));

vi.mock("@/lib/skills/queries", () => ({
  getSkillCollection: mocks.getSkillCollection,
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
  });

  it("passes a named Server Action for duplicate lifecycle operations", async () => {
    render(await PlatformSkillsPage());

    expect(mocks.skillCollectionProps?.onDuplicate).toBe(mocks.duplicateSkillCollectionAction);
  });
});
