import { describe, expect, it } from "vitest";
import { authorizePlatform, authorizeWorkspace } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";

const actor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: "00000000-0000-4000-8000-000000000010",
    institutionSlug: "ppid-bojonegoro",
    institutionName: "PPID Bojonegoro",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

describe("authorization", () => {
  it("keeps the two roles mutually exclusive", () => {
    expect(() => authorizePlatform(actor)).toThrow("platform_admin required");
    expect(authorizeWorkspace(actor, "ppid-bojonegoro").institutionId)
      .toBe("00000000-0000-4000-8000-000000000010");
  });

  it("blocks disabled institutions and memberships", () => {
    expect(() => authorizeWorkspace({
      ...actor,
      memberships: [{ ...actor.memberships[0], institutionStatus: "inactive" }],
    }, "ppid-bojonegoro")).toThrow("institution inactive");
    expect(() => authorizeWorkspace({
      ...actor,
      memberships: [{ ...actor.memberships[0], membershipStatus: "inactive" }],
    }, "ppid-bojonegoro")).toThrow("membership inactive");
  });

  it("does not treat platform role as tenant membership", () => {
    const platform = { ...actor, globalRole: "platform_admin" as const, memberships: [] };
    expect(authorizePlatform(platform).id).toBe(platform.id);
    expect(() => authorizeWorkspace(platform, "ppid-bojonegoro"))
      .toThrow("institution membership required");
  });
});
