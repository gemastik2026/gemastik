import { describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  resolvePlatformOwnerTarget,
  type PlatformOwnerRequest,
} from "@/lib/resources/owner-target";

const ACTOR_ID = "10000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "10000000-0000-4000-8000-000000000002";

const platformActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "platform@example.go.id",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};

describe("resolvePlatformOwnerTarget", () => {
  it("returns the Platform scope for the Platform owner request", async () => {
    const loadInstitution = vi.fn();

    await expect(
      resolvePlatformOwnerTarget(platformActor, { kind: "platform" }, { loadInstitution }),
    ).resolves.toEqual({ kind: "platform" });
    expect(loadInstitution).not.toHaveBeenCalled();
  });

  it("returns the canonical active institution scope", async () => {
    const request: PlatformOwnerRequest = { kind: "institution", institutionId: INSTITUTION_ID };
    const loadInstitution = vi.fn(() =>
      Promise.resolve({
        id: INSTITUTION_ID,
        slug: "dinkes",
        status: "active" as const,
      }),
    );

    await expect(
      resolvePlatformOwnerTarget(platformActor, request, { loadInstitution }),
    ).resolves.toEqual({
      kind: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: "dinkes",
    });
  });

  it.each([
    ["missing request", null],
    ["unknown kind", { kind: "tenant" }],
    ["malformed institution id", { kind: "institution", institutionId: "not-a-uuid" }],
  ])("rejects %s", async (_label, request) => {
    await expect(resolvePlatformOwnerTarget(platformActor, request)).rejects.toMatchObject({
      code: "PLATFORM_OWNER_INVALID",
    });
  });

  it("rejects a missing institution", async () => {
    const loadInstitution = vi.fn(() => Promise.resolve(null));

    await expect(
      resolvePlatformOwnerTarget(
        platformActor,
        { kind: "institution", institutionId: INSTITUTION_ID },
        { loadInstitution },
      ),
    ).rejects.toMatchObject({ code: "PLATFORM_OWNER_INVALID" });
  });

  it("rejects an inactive institution", async () => {
    const loadInstitution = vi.fn(() =>
      Promise.resolve({
        id: INSTITUTION_ID,
        slug: "dinkes",
        status: "inactive" as const,
      }),
    );

    await expect(
      resolvePlatformOwnerTarget(
        platformActor,
        { kind: "institution", institutionId: INSTITUTION_ID },
        { loadInstitution },
      ),
    ).rejects.toMatchObject({ code: "PLATFORM_OWNER_INACTIVE" });
  });

  it("fails closed for a non-platform actor", async () => {
    await expect(
      resolvePlatformOwnerTarget({ ...platformActor, globalRole: null }, { kind: "platform" }),
    ).rejects.toThrow("platform_admin required");
  });
});
