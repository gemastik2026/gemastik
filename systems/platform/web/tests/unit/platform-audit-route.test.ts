import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  listPlatformAuditEvents: vi.fn(),
  auditWorkspaceProps: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/auth/access", () => ({
  requirePlatformAdmin: mocks.requirePlatformAdmin,
}));

vi.mock("@/lib/audit/service", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    listPlatformAuditEvents: mocks.listPlatformAuditEvents,
  };
});

vi.mock("@/components/audit/audit-workspace", () => ({
  AuditWorkspace: (props: Record<string, unknown>) => {
    mocks.auditWorkspaceProps = props;
    return null;
  },
}));

import PlatformAuditPage from "@/app/(management)/platform/audit/page";

const actor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.test",
  displayName: "Platform Admin",
  globalRole: "platform_admin",
  disabled: false,
  memberships: [],
};

const institutionId = "00000000-0000-4000-8000-000000000010";

const event = {
  id: 42,
  actorId: actor.id,
  actorName: "Platform Admin",
  actorEmail: actor.email,
  action: "agent.updated",
  objectType: "agent",
  objectId: "agent-1",
  result: "success",
  createdAt: "2026-12-26T00:00:00.000Z",
  metadata: {},
  ownerLabel: "Platform",
};

const ownerOptions = [{ value: institutionId, label: "PPID" }];

const pageInfo = {
  page: 1,
  pageSize: 10,
  totalItems: 1,
  totalPages: 1,
};

describe("Platform audit route contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auditWorkspaceProps = null;
    mocks.requirePlatformAdmin.mockResolvedValue(actor);
    mocks.listPlatformAuditEvents.mockResolvedValue({
      ownerFilter: { kind: "platform" },
      ownerOptions,
      page: {
        items: [event],
        previousCursor: "cursor-sebelumnya",
        nextCursor: null,
        ...pageInfo,
      },
    });
  });

  it("authorizes the Platform actor and renders the shared explorer with platform scope", async () => {
    const raw = { action: "agent.updated", owner: "platform" };

    render(await PlatformAuditPage({ searchParams: Promise.resolve(raw) }));

    expect(mocks.requirePlatformAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.listPlatformAuditEvents).toHaveBeenCalledWith(actor, raw);
    expect(screen.getByRole("heading", { name: "Audit aktivitas" })).toBeInTheDocument();
    expect(mocks.auditWorkspaceProps).toMatchObject({
      scope: "platform",
      pathname: "/platform/audit",
      filters: { action: "agent.updated", owner: "platform" },
      ownerOptions,
      events: [event],
      previousCursor: "cursor-sebelumnya",
      nextCursor: null,
      current: { action: "agent.updated", owner: "platform" },
      pageInfo,
    });
  });

  it("stops before loading audit events when Platform authorization fails", async () => {
    mocks.requirePlatformAdmin.mockRejectedValue(new Error("platform_admin required"));

    await expect(PlatformAuditPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "platform_admin required",
    );

    expect(mocks.listPlatformAuditEvents).not.toHaveBeenCalled();
    expect(mocks.auditWorkspaceProps).toBeNull();
  });
});
