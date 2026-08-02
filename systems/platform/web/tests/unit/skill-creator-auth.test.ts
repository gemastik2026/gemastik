import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { VerifiedActor } from "@/lib/auth/types";

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

const mockGetVerifiedActor = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/access", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth/access")>();
  return { ...original, getVerifiedActor: mockGetVerifiedActor };
});

import { CreatorAuthError, resolveCreatorActor } from "@/lib/skill-creator/auth";

const ACTOR_ID = "00000000-0000-4000-8000-0000000000a1";
const INSTITUTION_ID = "00000000-0000-4000-8000-0000000000a2";
const SLUG = "kab-bojonegoro";

const workspaceActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: INSTITUTION_ID,
    institutionSlug: SLUG,
    institutionName: "Kab Bojonegoro",
    institutionLogoUrl: "",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

const platformActor: VerifiedActor = {
  ...workspaceActor,
  globalRole: "platform_admin" as const,
  memberships: [],
};

describe("resolveCreatorActor", () => {
  beforeEach(() => {
    mockGetVerifiedActor.mockReset();
    mockGetVerifiedActor.mockResolvedValue(workspaceActor);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated requests with CREATOR_AUTH_REQUIRED", async () => {
    mockGetVerifiedActor.mockResolvedValue(null);
    await expect(resolveCreatorActor({ kind: "platform" }))
      .rejects.toBeInstanceOf(CreatorAuthError);
    await expect(resolveCreatorActor({ kind: "platform" }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_REQUIRED" });
    await expect(resolveCreatorActor({ kind: "workspace", institutionSlug: SLUG }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_REQUIRED" });
  });

  it("denies disabled profiles in workspace and platform scopes", async () => {
    mockGetVerifiedActor.mockResolvedValue({ ...workspaceActor, disabled: true });
    await expect(resolveCreatorActor({ kind: "workspace", institutionSlug: SLUG }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_PROFILE_DISABLED" });
    await expect(resolveCreatorActor({ kind: "platform" }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_PROFILE_DISABLED" });
  });

  it("requires platform_admin for the platform scope", async () => {
    await expect(resolveCreatorActor({ kind: "platform" }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_PLATFORM_REQUIRED" });
  });

  it("resolves the workspace institution UUID from the verified active membership, never from the body", async () => {
    const context = await resolveCreatorActor({ kind: "workspace", institutionSlug: SLUG });
    expect(context).toEqual({
      actorId: ACTOR_ID,
      scope: { kind: "institution", institutionId: INSTITUTION_ID, institutionSlug: SLUG },
      agentId: GLOBAL_AGENT_ID,
    });
  });

  it("rejects a workspace actor claiming platform scope or another slug", async () => {
    await expect(resolveCreatorActor({ kind: "platform" }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_PLATFORM_REQUIRED" });
    await expect(resolveCreatorActor({ kind: "workspace", institutionSlug: "another-institution" }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_WORKSPACE_REQUIRED" });
  });

  it("rejects inactive institutions and memberships", async () => {
    mockGetVerifiedActor.mockResolvedValue({
      ...workspaceActor,
      memberships: [{ ...workspaceActor.memberships[0], institutionStatus: "inactive" }],
    });
    await expect(resolveCreatorActor({ kind: "workspace", institutionSlug: SLUG }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_WORKSPACE_INACTIVE" });
    mockGetVerifiedActor.mockResolvedValue({
      ...workspaceActor,
      memberships: [{ ...workspaceActor.memberships[0], membershipStatus: "inactive" }],
    });
    await expect(resolveCreatorActor({ kind: "workspace", institutionSlug: SLUG }))
      .rejects.toMatchObject({ code: "CREATOR_AUTH_WORKSPACE_INACTIVE" });
  });

  it("always resolves the GLOBAL_AGENT_ID for both scopes", async () => {
    const workspace = await resolveCreatorActor({ kind: "workspace", institutionSlug: SLUG });
    expect(workspace.agentId).toBe(GLOBAL_AGENT_ID);
    expect(workspace.scope.kind).toBe("institution");

    mockGetVerifiedActor.mockResolvedValue(platformActor);
    const platform = await resolveCreatorActor({ kind: "platform" });
    expect(platform.agentId).toBe(GLOBAL_AGENT_ID);
    expect(platform.scope.kind).toBe("platform");
    expect(platform.actorId).toBe(ACTOR_ID);
  });
});
