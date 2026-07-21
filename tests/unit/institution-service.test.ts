import { afterEach, describe, expect, it, vi } from "vitest";
import { createInstitutionService, createProductionInstitutionAdminPort, type InstitutionAdminPort } from "@/lib/institutions/service";

const { createAdminSupabaseMock } = vi.hoisted(() => {
  return {
    createAdminSupabaseMock: vi.fn(),
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: createAdminSupabaseMock,
}));

const platformActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.go.id",
};

class InMemoryInstitutionAdminPort implements InstitutionAdminPort {
  institutions = new Map<string, {
    id: string;
    name: string;
    slug: string;
    status: "active" | "inactive";
    deactivatedAt: string | null;
    createdBy: string;
  }>();
  invitations = new Map<string, {
    id: string;
    institutionId: string;
    email: string;
    status: "pending" | "expired" | "revoked";
    deliveryStatus: "sending" | "sent";
    expiresAt: string;
    invitedBy: string;
  }>();
  members = new Map<string, "active" | "inactive">();
  memberUpdates: Array<{ id: string; status: "active" | "inactive"; institutionId: string }> = [];
  audit: Array<Record<string, unknown>> = [];
  deletedInstitutionIds: string[] = [];
  inviteError: Error | null = null;
  revokeError: Error | null = null;
  institutionInsertError: Error | null = null;
  invitationInsertError: Error | null = null;
  auditError: Error | null = null;
  now = () => new Date("2026-07-19T00:00:00.000Z");
  private sequence = 0;

  async insertInstitution(input: {
    name: string;
    slug: string;
    createdBy: string;
  }) {
    if (this.institutionInsertError) throw this.institutionInsertError;
    const id = `institution-${++this.sequence}`;
    const institution = {
      ...input,
      id,
      status: "active" as const,
      deactivatedAt: null,
    };
    this.institutions.set(id, institution);
    return institution;
  }

  async updateInstitutionStatus(id: string, status: "active" | "inactive") {
    const institution = this.institutions.get(id);
    if (!institution) throw new Error("institution not found");
    const updated = {
      ...institution,
      status,
      deactivatedAt: status === "inactive" ? "2026-07-19T00:00:00.000Z" : null,
    };
    this.institutions.set(id, updated);
    return updated;
  }

  async insertInvitation(input: {
    institutionId: string;
    email: string;
    invitedBy: string;
    expiresAt: string;
  }) {
    if (this.invitationInsertError) throw this.invitationInsertError;
    for (const [id, existing] of this.invitations) {
      if (
        existing.institutionId === input.institutionId &&
        existing.email === input.email &&
        existing.status === "pending" &&
        new Date(existing.expiresAt) <= this.now()
      ) {
        this.invitations.set(id, { ...existing, status: "expired" });
      }
    }
    if ([...this.invitations.values()].some((existing) => (
      existing.institutionId === input.institutionId &&
      existing.email === input.email &&
      existing.status === "pending" &&
      existing.deliveryStatus === "sent"
    ))) {
      throw new Error("pending invitation already exists");
    }
    for (const [id, existing] of this.invitations) {
      if (
        existing.institutionId === input.institutionId &&
        existing.email === input.email &&
        existing.status === "pending" &&
        existing.deliveryStatus !== "sent"
      ) {
        this.invitations.set(id, { ...existing, status: "revoked" });
      }
    }
    const invitation = {
      ...input,
      id: `invitation-${++this.sequence}`,
      status: "pending" as const,
      deliveryStatus: "sending" as const,
    };
    this.invitations.set(invitation.id, invitation);
    return invitation;
  }

  async updateInvitationStatus(id: string, status: "revoked") {
    if (this.revokeError) throw this.revokeError;
    const invitation = this.invitations.get(id);
    if (!invitation) throw new Error("invitation not found");
    this.invitations.set(id, { ...invitation, status });
  }

  async sendAuthInvitation() {
    if (this.inviteError) throw this.inviteError;
  }

  async markInvitationEmailSent(id: string) {
    const invitation = this.invitations.get(id);
    if (!invitation) throw new Error("invitation not found");
    this.invitations.set(id, { ...invitation, deliveryStatus: "sent" });
  }

  async updateMemberStatus(
    id: string,
    status: "active" | "inactive",
    institutionId: string,
  ) {
    this.members.set(id, status);
    this.memberUpdates.push({ id, status, institutionId });
  }

  async appendAudit(event: Record<string, unknown>) {
    if (this.auditError) throw this.auditError;
    this.audit.push(event);
  }
}

describe("institution service", () => {
  it("normalizes a unique slug and records creation metadata", async () => {
    const port = new InMemoryInstitutionAdminPort();
    const service = createInstitutionService(port);

    const result = await service.create({ name: "Dinas Kominfo", slug: "DINAS-KOMINFO" }, platformActor);

    expect(result).toMatchObject({ name: "Dinas Kominfo", slug: "dinas-kominfo", status: "active" });
    expect(port.audit.at(-1)).toMatchObject({ action: "institution.created", result: "success" });
  });

  it("records a platform-scoped failure audit when institution creation fails", async () => {
    const port = new InMemoryInstitutionAdminPort();
    port.institutionInsertError = new Error("slug is already in use");
    const service = createInstitutionService(port);

    await expect(service.create({ name: "Dinas Kominfo", slug: "dinas-kominfo" }, platformActor))
      .rejects.toThrow("slug is already in use");

    expect(port.audit.at(-1)).toMatchObject({
      institutionId: null,
      action: "institution.created",
      objectType: "institution",
      objectId: "dinas-kominfo",
      result: "failure",
    });
  });

  it("deactivation blocks without deleting tenant data", async () => {
    const port = new InMemoryInstitutionAdminPort();
    const service = createInstitutionService(port);
    const institution = await service.create({ name: "PPID", slug: "ppid" }, platformActor);

    await service.setStatus(institution.id, "inactive", platformActor);

    expect(port.institutions.get(institution.id)?.status).toBe("inactive");
    expect(port.deletedInstitutionIds).toEqual([]);
  });

  it("stores an invitation before sending it and revokes it on mail failure", async () => {
    const port = new InMemoryInstitutionAdminPort();
    const service = createInstitutionService(port, { appUrl: "https://app.example.go.id" });
    const institutionId = "00000000-0000-4000-8000-000000000010";
    port.inviteError = new Error("mail unavailable");

    await expect(service.invite(institutionId, "admin@ppid.go.id", platformActor))
      .rejects.toThrow("mail unavailable");

    expect([...port.invitations.values()][0]).toMatchObject({ status: "revoked" });
    expect(port.audit.at(-1)).toMatchObject({ action: "institution_admin.invited", result: "failure" });
  });

  it("surfaces a failed cancellation and leaves the undelivered invitation reissuable", async () => {
    const port = new InMemoryInstitutionAdminPort();
    port.inviteError = new Error("mail unavailable");
    port.revokeError = new Error("database unavailable");
    const service = createInstitutionService(port, { appUrl: "https://app.example.go.id" });
    const institutionId = "00000000-0000-4000-8000-000000000010";

    await expect(service.invite(institutionId, "admin@ppid.go.id", platformActor))
      .rejects.toThrow("Automatic cancellation failed");

    port.inviteError = null;
    port.revokeError = null;
    const replacement = await service.invite(institutionId, "admin@ppid.go.id", platformActor);

    expect(replacement.status).toBe("pending");
    expect([...port.invitations.values()]).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "revoked", deliveryStatus: "sending" }),
      expect.objectContaining({ id: replacement.id, deliveryStatus: "sent" }),
    ]));
  });

  it("audits an invitation failure before an invitation row is inserted", async () => {
    const port = new InMemoryInstitutionAdminPort();
    port.invitationInsertError = new Error("pending invitation already exists");
    const service = createInstitutionService(port, { appUrl: "https://app.example.go.id" });
    const institutionId = "00000000-0000-4000-8000-000000000010";

    await expect(service.invite(institutionId, "admin@ppid.go.id", platformActor))
      .rejects.toThrow("pending invitation already exists");

    expect(port.audit.at(-1)).toMatchObject({
      institutionId,
      action: "institution_admin.invited",
      objectType: "invitation",
      objectId: "admin@ppid.go.id",
      result: "failure",
    });
  });

  it("reissues an invitation after transactionally expiring an unclaimed pending row", async () => {
    const port = new InMemoryInstitutionAdminPort();
    const service = createInstitutionService(port, {
      appUrl: "https://app.example.go.id",
      now: port.now,
    });
    const institutionId = "00000000-0000-4000-8000-000000000010";
    await port.insertInvitation({
      institutionId,
      email: "admin@ppid.go.id",
      invitedBy: platformActor.id,
      expiresAt: "2026-07-18T23:59:59.000Z",
    });

    const replacement = await service.invite(institutionId, "ADMIN@PPID.GO.ID", platformActor);

    expect(replacement.status).toBe("pending");
    expect([...port.invitations.values()]).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: "admin@ppid.go.id", status: "expired" }),
      expect.objectContaining({ id: replacement.id, status: "pending" }),
    ]));
  });

  it("keeps an invitation pending when mail delivery succeeds but the success audit fails", async () => {
    const port = new InMemoryInstitutionAdminPort();
    port.auditError = new Error("audit storage unavailable");
    const reportAuditFailure = vi.fn();
    const service = createInstitutionService(port, {
      appUrl: "https://app.example.go.id",
      reportAuditFailure,
    });

    const invitation = await service.invite(
      "00000000-0000-4000-8000-000000000010",
      "admin@ppid.go.id",
      platformActor,
    );

    expect(port.invitations.get(invitation.id)).toMatchObject({ status: "pending" });
    expect(reportAuditFailure).toHaveBeenCalledWith(expect.objectContaining({
      action: "institution_admin.invited",
      objectId: invitation.id,
      result: "success",
    }));
  });

  it("normalizes invitation emails and never records an invitation link", async () => {
    const port = new InMemoryInstitutionAdminPort();
    const service = createInstitutionService(port, { appUrl: "https://app.example.go.id" });

    await service.invite("00000000-0000-4000-8000-000000000010", "ADMIN@PPID.GO.ID", platformActor);

    expect([...port.invitations.values()][0]).toMatchObject({ email: "admin@ppid.go.id", status: "pending" });
    expect(JSON.stringify(port.audit)).not.toMatch(/token|invitation link/i);
  });

  it("scopes member changes to the institution recorded in the audit event", async () => {
    const port = new InMemoryInstitutionAdminPort();
    const service = createInstitutionService(port);
    const institutionId = "00000000-0000-4000-8000-000000000010";

    await service.setMemberStatus(institutionId, "member-1", "inactive", platformActor);

    expect(port.memberUpdates).toEqual([{ id: "member-1", status: "inactive", institutionId }]);
    expect(port.audit.at(-1)).toMatchObject({ institutionId, result: "success" });
  });
});

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_RUN_PLATFORM_E2E = process.env.RUN_PLATFORM_E2E;
const ORIGINAL_SUPABASE_TEST_TARGET_CONFIRMED = process.env.SUPABASE_TEST_TARGET_CONFIRMED;
const ORIGINAL_SUPABASE_AUTH_TEST_NO_EMAIL = process.env.SUPABASE_AUTH_TEST_NO_EMAIL;

describe("invitation bridge", () => {
  afterEach(() => {
    (process.env as Record<string, string>).NODE_ENV = ORIGINAL_NODE_ENV;
    process.env.RUN_PLATFORM_E2E = ORIGINAL_RUN_PLATFORM_E2E;
    process.env.SUPABASE_TEST_TARGET_CONFIRMED = ORIGINAL_SUPABASE_TEST_TARGET_CONFIRMED;
    process.env.SUPABASE_AUTH_TEST_NO_EMAIL = ORIGINAL_SUPABASE_AUTH_TEST_NO_EMAIL;
  });

  it("uses generateLink when all four bridge flags are set", async () => {
    const env = process.env as Record<string, string>;
    env.NODE_ENV = "development";
    env.RUN_PLATFORM_E2E = "true";
    env.SUPABASE_TEST_TARGET_CONFIRMED = "true";
    env.SUPABASE_AUTH_TEST_NO_EMAIL = "true";

    const generateLink = vi.fn().mockResolvedValue({ error: null });
    const inviteUserByEmail = vi.fn();
    createAdminSupabaseMock.mockReturnValue({
      auth: { admin: { generateLink, inviteUserByEmail } },
    } as never);

    const port = createProductionInstitutionAdminPort();
    await port.sendAuthInvitation({ email: "test@example.go.id", redirectTo: "https://app.example.go.id" });

    expect(generateLink).toHaveBeenCalledWith({
      type: "invite",
      email: "test@example.go.id",
      options: { redirectTo: "https://app.example.go.id" },
    });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });

  it("falls back to inviteUserByEmail in production even with test flags set", async () => {
    const env = process.env as Record<string, string>;
    env.NODE_ENV = "production";
    env.RUN_PLATFORM_E2E = "true";
    env.SUPABASE_TEST_TARGET_CONFIRMED = "true";
    env.SUPABASE_AUTH_TEST_NO_EMAIL = "true";

    const generateLink = vi.fn().mockResolvedValue({ error: null });
    const inviteUserByEmail = vi.fn().mockResolvedValue({ error: null });
    createAdminSupabaseMock.mockReturnValue({
      auth: { admin: { generateLink, inviteUserByEmail } },
    } as never);

    const port = createProductionInstitutionAdminPort();
    await port.sendAuthInvitation({ email: "test@example.go.id", redirectTo: "https://app.example.go.id" });

    expect(inviteUserByEmail).toHaveBeenCalledWith("test@example.go.id", {
      redirectTo: "https://app.example.go.id",
    });
    expect(generateLink).not.toHaveBeenCalled();
  });
});
