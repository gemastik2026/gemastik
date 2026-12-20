import { describe, expect, it, vi } from "vitest";
import { assertNoSensitiveValue, sanitizeAuditMetadata } from "@/lib/audit/sanitize";
import { createTenantAuditReader, parseAuditFilters, toAuditListItem } from "@/lib/audit/service";

const tenantActor = {
  id: "00000000-0000-4000-8000-000000000010",
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: "guard-institution",
      institutionSlug: "ppid",
      institutionName: "PPID",
      institutionLogoUrl: "",
      institutionStatus: "active" as const,
      membershipStatus: "active" as const,
      role: "institution_admin",
    },
  ],
};

describe("tenant audit reader", () => {
  it("removes forbidden metadata recursively", () => {
    expect(
      sanitizeAuditMetadata({
        safe: { token: "secret", state: "draft" },
        list: [{ content: "private", count: 1 }],
      }),
    ).toEqual({ safe: { state: "draft" }, list: [{ count: 1 }] });
  });
  it("always derives institution scope from the authorized membership", async () => {
    const query = vi.fn().mockResolvedValue({ items: [], nextCursor: null, previousCursor: null });
    const reader = createTenantAuditReader({ query });

    await reader(tenantActor, "ppid", { action: "agent.updated" });

    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ institutionId: "guard-institution", action: "agent.updated" }),
    );
  });

  it("rejects a platform admin even when they hold an active tenant membership", async () => {
    const query = vi.fn().mockResolvedValue({ items: [], nextCursor: null, previousCursor: null });
    const reader = createTenantAuditReader({ query });

    await expect(
      reader({ ...tenantActor, globalRole: "platform_admin" }, "ppid", {}),
    ).rejects.toThrow("institution_admin required");
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects a membership without the institution-admin capability", async () => {
    const query = vi.fn().mockResolvedValue({ items: [], nextCursor: null, previousCursor: null });
    const reader = createTenantAuditReader({ query });

    await expect(
      reader(
        {
          ...tenantActor,
          memberships: [{ ...requiredValue(tenantActor.memberships[0]), role: "viewer" }],
        },
        "ppid",
        {},
      ),
    ).rejects.toThrow("institution_admin required");
    expect(query).not.toHaveBeenCalled();
  });

  it("parses all supported filters and caps limit at 100", () => {
    const result = parseAuditFilters({
      actor: "00000000-0000-4000-8000-000000000010",
      action: "agent.updated",
      object: "agent",
      result: "success",
      start: "2026-07-18T00:00:00.000Z",
      end: "2026-07-19T00:00:00.000Z",
      limit: "500",
    });
    expect(result).toMatchObject({
      action: "agent.updated",
      object: "agent",
      result: "success",
      limit: 100,
      cursor: null,
    });
  });

  it("treats malformed cursors as null", () => {
    expect(parseAuditFilters({ cursor: "not-a-valid-cursor" }).cursor).toBeNull();
    expect(parseAuditFilters({ cursor: "" }).cursor).toBeNull();
  });

  const markers: Record<string, string> = {
    nik: "3173010101010001",
    bearer: "Bearer contract-secret-value",
    jwt: "eyJabcdefgh.ijklmnop.qrstuvwx",
    document: "%PDF-1.4 PRIVATE-MARKER",
    prompt: "SYSTEM-PROMPT-PRIVATE-MARKER",
    transcript: "TRANSCRIPT-PRIVATE-MARKER",
  };

  it.each(Object.entries(markers))("redacts %s value at any depth", (_name, marker) => {
    expect(JSON.stringify(sanitizeAuditMetadata({ metadata: { value: marker } }))).not.toContain(
      marker,
    );
  });

  it("assertNoSensitiveValue throws for sensitive values", () => {
    expect(() => {
      assertNoSensitiveValue({ safe: { nested: ["3173010101010001"] } });
    }).toThrow("SENSITIVE_VALUE");
  });

  it("assertNoSensitiveValue allows clean values", () => {
    expect(() => {
      assertNoSensitiveValue({ safe: { nested: ["clean data"] } });
    }).not.toThrow();
  });

  it.each(Object.entries(markers))(
    "assertNoSensitiveValue rejects %s at any depth",
    (_name, marker) => {
      expect(() => {
        assertNoSensitiveValue({ metadata: { value: marker } });
      }).toThrow("SENSITIVE_VALUE");
    },
  );

  it("retains events without an actor profile and falls back to actor ID", () => {
    const event = toAuditListItem({
      id: 1,
      actor_id: tenantActor.id,
      action: "agent.updated",
      object_type: "agent",
      object_id: "agent-1",
      result: "success",
      created_at: "2026-07-19T00:00:00.000Z",
      metadata: {},
      profiles: null,
    });
    expect(event).toMatchObject({ actorName: tenantActor.id, actorEmail: tenantActor.id });
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
