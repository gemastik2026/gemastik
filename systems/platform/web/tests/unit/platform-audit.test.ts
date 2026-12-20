import { afterEach, describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import type { PlatformAuditReaderDependencies } from "@/lib/audit/service";
const { apiServerRequest } = vi.hoisted(() => ({ apiServerRequest: vi.fn() }));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest }));
import {
  createPlatformAuditReader,
  createTenantAuditReader,
  loadPlatformAuditOwnerOptions,
  normalizePlatformAuditOwnerFilter,
  parseAuditFilters,
  queryPlatformAudit,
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
  memberships: [
    {
      institutionId: "guard-institution",
      institutionSlug: "ppid",
      institutionName: "PPID",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  ],
};

const emptyPage = {
  items: [],
  previousCursor: null,
  nextCursor: null,
  page: 1,
  pageSize: 50,
  totalItems: 0,
  totalPages: 0,
};

afterEach(() => apiServerRequest.mockReset());

describe("platform audit reader", () => {
  it("authorizes Platform before loading owners or querying events", async () => {
    const authorize = vi.fn(() => {
      throw new Error("forbidden");
    });
    const loadOwnerOptions = vi.fn(() => Promise.resolve([]));
    const query = vi.fn((_filters: Parameters<PlatformAuditReaderDependencies["query"]>[0]) =>
      Promise.resolve(emptyPage),
    );
    const reader = createPlatformAuditReader({ authorize, loadOwnerOptions, query });

    await expect(reader(platformActor, {})).rejects.toThrow("forbidden");
    expect(loadOwnerOptions).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects a non-Platform actor through the real authorization boundary", async () => {
    const loadOwnerOptions = vi.fn(() => Promise.resolve([]));
    const query = vi.fn((_filters: Parameters<PlatformAuditReaderDependencies["query"]>[0]) =>
      Promise.resolve(emptyPage),
    );
    const reader = createPlatformAuditReader({
      authorize: (actor) => {
        if (actor.globalRole !== "platform_admin" || actor.disabled)
          throw new Error("platform_admin required");
      },
      loadOwnerOptions,
      query,
    });

    await expect(reader(tenantActor, {})).rejects.toThrow("platform_admin required");
    expect(loadOwnerOptions).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it("passes all, Platform, and known institution owners to the query", async () => {
    const query = vi.fn((_filters: Parameters<PlatformAuditReaderDependencies["query"]>[0]) =>
      Promise.resolve(emptyPage),
    );
    const reader = createPlatformAuditReader({
      authorize: vi.fn(),
      loadOwnerOptions: () => Promise.resolve([{ value: institutionId, label: "PPID A" }]),
      query,
    });

    await reader(platformActor, {});
    await reader(platformActor, { owner: "platform" });
    await reader(platformActor, { owner: institutionId });

    expect(query.mock.calls.map(([filters]) => requiredValue(filters).ownerFilter)).toEqual([
      { kind: "all" },
      { kind: "platform" },
      { kind: "institution", institutionId },
    ]);
  });

  it("normalizes malformed and unknown owner values to all owners", async () => {
    const query = vi.fn((_filters: Parameters<PlatformAuditReaderDependencies["query"]>[0]) =>
      Promise.resolve(emptyPage),
    );
    const reader = createPlatformAuditReader({
      authorize: vi.fn(),
      loadOwnerOptions: () => Promise.resolve([{ value: institutionId, label: "PPID A" }]),
      query,
    });

    await reader(platformActor, { owner: "not-an-owner" });
    await reader(platformActor, { owner: "00000000-0000-4000-8000-000000000099" });

    expect(
      query.mock.calls.every(([filters]) => requiredValue(filters).ownerFilter.kind === "all"),
    ).toBe(true);
  });

  it("normalizes an institution filter not present in owner options", () => {
    expect(
      normalizePlatformAuditOwnerFilter(
        { kind: "institution", institutionId: "00000000-0000-4000-8000-000000000099" },
        [{ value: institutionId, label: "PPID A" }],
      ),
    ).toEqual({ kind: "all" });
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

    expect(toAuditListItem({ ...base, institution_id: null }, "Platform")).toMatchObject({
      ownerLabel: "Platform",
    });
    expect(toAuditListItem({ ...base, institution_id: institutionId }, "PPID A")).toMatchObject({
      ownerLabel: "PPID A",
    });
    const unresolved = toAuditListItem(
      { ...base, institution_id: institutionId },
      "Instansi tidak tersedia",
    );
    expect(unresolved.ownerLabel).toBe("Instansi tidak tersedia");
    expect(JSON.stringify(unresolved)).not.toContain(institutionId);
    expect(JSON.stringify(unresolved)).not.toContain("secret");
  });

  it("drops owner input before the workspace query contract", async () => {
    const query = vi.fn(
      (_filters: Parameters<Parameters<typeof createTenantAuditReader>[0]["query"]>[0]) =>
        Promise.resolve(emptyPage),
    );
    await createTenantAuditReader({ query })(tenantActor, "ppid", { owner: "platform" });

    const [filters] = requiredValue(query.mock.calls[0]);
    expect(filters).not.toHaveProperty("owner");
    expect(filters).not.toHaveProperty("ownerFilter");
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ institutionId: "guard-institution" }),
    );
  });

  it("loads sorted institution owner options from the API", async () => {
    apiServerRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      data: {
        institutions: [
          { id: "00000000-0000-4000-8000-000000000020", name: "Zeta" },
          { id: institutionId, name: "Alpha" },
        ],
      },
    });

    await expect(loadPlatformAuditOwnerOptions()).resolves.toEqual([
      { value: institutionId, label: "Alpha" },
      { value: "00000000-0000-4000-8000-000000000020", label: "Zeta" },
    ]);
    expect(apiServerRequest).toHaveBeenCalledWith("/api/platform/institutions");
  });

  it("requests ten numbered events per platform audit page", async () => {
    apiServerRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      data: { events: [], page: 1, pageSize: 10, totalItems: 0, totalPages: 0 },
    });

    await queryPlatformAudit({
      ...parseAuditFilters({}),
      numbered: true,
      ownerFilter: { kind: "all" },
    });

    expect(apiServerRequest).toHaveBeenCalledWith(expect.stringContaining("mode=numbered"));
    expect(apiServerRequest).toHaveBeenCalledWith(expect.stringContaining("pageSize=10"));
  });

  it("applies owner predicates and resolves canonical/unavailable labels in the default query", async () => {
    const knownId = institutionId;
    const missingId = "00000000-0000-4000-8000-000000000099";
    apiServerRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      data: {
        events: [
          {
            id: 3,
            institution_id: null,
            actor_id: platformActor.id,
            actor_name: "Platform Admin",
            actor_email: platformActor.email,
            action: "platform.updated",
            object_type: "platform",
            object_id: "platform-1",
            result: "success",
            created_at: "2026-07-19T03:00:00.000Z",
            metadata: {},
          },
          {
            id: 2,
            institution_id: knownId,
            institution_name: "PPID A",
            actor_id: platformActor.id,
            actor_name: "Platform Admin",
            actor_email: platformActor.email,
            action: "knowledge.published",
            object_type: "knowledge_source",
            object_id: "knowledge-1",
            result: "success",
            created_at: "2026-07-19T02:00:00.000Z",
            metadata: {},
          },
          {
            id: 1,
            institution_id: missingId,
            institution_name: null,
            actor_id: platformActor.id,
            actor_name: null,
            actor_email: null,
            action: "knowledge.deleted",
            object_type: "knowledge_source",
            object_id: "knowledge-2",
            result: "failure",
            created_at: "2026-07-19T01:00:00.000Z",
            metadata: {},
          },
        ],
      },
    });

    const page = await queryPlatformAudit({
      ...parseAuditFilters({}),
      ownerFilter: { kind: "platform" },
    });
    expect(page.items.map((item) => item.ownerLabel)).toEqual(["Platform"]);
    expect(apiServerRequest).toHaveBeenCalledWith("/api/platform/audit?limit=200");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
