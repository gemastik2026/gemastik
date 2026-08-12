import { describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createPlatformAuditReader,
  createTenantAuditReader,
  normalizePlatformAuditOwnerFilter,
  toAuditListItem,
} from "@/lib/audit/service";

const institutionId = "00000000-0000-4000-8000-000000000010";
const platformActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};
const tenantActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000002",
  email: "tenant@example.test",
  displayName: "Tenant Admin",
  globalRole: null,
  disabled: false,
  memberships: [{
    institutionId: "guard-institution",
    institutionSlug: "ppid",
    institutionName: "PPID",
    institutionStatus: "active",
    membershipStatus: "active",
    role: "institution_admin",
  }],
};

const emptyPage = { items: [], previousCursor: null, nextCursor: null };

describe("platform audit reader", () => {
  it("authorizes Platform before loading owners or querying events", async () => {
    const authorize = vi.fn(() => { throw new Error("forbidden"); });
    const loadOwnerOptions = vi.fn(async () => []);
    const query = vi.fn(async () => emptyPage);
    const reader = createPlatformAuditReader({ authorize, loadOwnerOptions, query });

    await expect(reader(platformActor, {})).rejects.toThrow("forbidden");
    expect(loadOwnerOptions).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects a non-Platform actor through the real authorization boundary", async () => {
    const loadOwnerOptions = vi.fn(async () => []);
    const query = vi.fn(async () => emptyPage);
    const reader = createPlatformAuditReader({
      authorize: (actor) => {
        if (actor.globalRole !== "platform_admin" || actor.disabled) throw new Error("platform_admin required");
      },
      loadOwnerOptions,
      query,
    });

    await expect(reader(tenantActor, {})).rejects.toThrow("platform_admin required");
    expect(loadOwnerOptions).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("passes all, Platform, and known institution owners to the query", async () => {
    const query = vi.fn(async () => emptyPage);
    const reader = createPlatformAuditReader({
      authorize: vi.fn(),
      loadOwnerOptions: async () => [{ value: institutionId, label: "PPID A" }],
      query,
    });

    await reader(platformActor, {});
    await reader(platformActor, { owner: "platform" });
    await reader(platformActor, { owner: institutionId });

    expect(query.mock.calls.map(([filters]) => filters.ownerFilter)).toEqual([
      { kind: "all" },
      { kind: "platform" },
      { kind: "institution", institutionId },
    ]);
  });

  it("normalizes malformed and unknown owner values to all owners", async () => {
    const query = vi.fn(async () => emptyPage);
    const reader = createPlatformAuditReader({
      authorize: vi.fn(),
      loadOwnerOptions: async () => [{ value: institutionId, label: "PPID A" }],
      query,
    });

    await reader(platformActor, { owner: "not-an-owner" });
    await reader(platformActor, { owner: "00000000-0000-4000-8000-000000000099" });

    expect(query.mock.calls.every(([filters]) => filters.ownerFilter.kind === "all")).toBe(true);
  });

  it("normalizes an institution filter not present in owner options", () => {
    expect(normalizePlatformAuditOwnerFilter(
      { kind: "institution", institutionId: "00000000-0000-4000-8000-000000000099" },
      [{ value: institutionId, label: "PPID A" }],
    )).toEqual({ kind: "all" });
  });

  it("adds safe owner labels without exposing an unresolved institution ID", () => {
    const base = {
      id: 1,
      actor_id: platformActor.id,
      action: "agent.updated",
      object_type: "agent",
      object_id: "agent-1",
      result: "success",
      created_at: "2026-07-19T00:00:00.000Z",
      metadata: { state: "draft", token: "secret" },
      profiles: { display_name: "Platform Admin", email: platformActor.email },
    };

    expect(toAuditListItem({ ...base, institution_id: null }, "Platform")).toMatchObject({ ownerLabel: "Platform" });
    expect(toAuditListItem({ ...base, institution_id: institutionId }, "PPID A")).toMatchObject({ ownerLabel: "PPID A" });
    const unresolved = toAuditListItem({ ...base, institution_id: institutionId }, "Instansi tidak tersedia");
    expect(unresolved.ownerLabel).toBe("Instansi tidak tersedia");
    expect(JSON.stringify(unresolved)).not.toContain(institutionId);
    expect(JSON.stringify(unresolved)).not.toContain("secret");
  });

  it("drops owner input before the workspace query contract", async () => {
    const query = vi.fn(async () => emptyPage);
    await createTenantAuditReader({ query })(tenantActor, "ppid", { owner: "platform" });

    expect(query).toHaveBeenCalledWith(expect.not.objectContaining({ owner: expect.anything(), ownerFilter: expect.anything() }));
    expect(query).toHaveBeenCalledWith(expect.objectContaining({ institutionId: "guard-institution" }));
  });
});
