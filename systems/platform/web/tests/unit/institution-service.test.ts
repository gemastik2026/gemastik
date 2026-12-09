import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInstitutionService,
  createProductionInstitutionAdminPort,
  type InstitutionAdminPort,
} from "@/lib/institutions/service";

const { createAdminSupabaseMock } = vi.hoisted(() => {
  return {
    createAdminSupabaseMock: vi.fn(),
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: createAdminSupabaseMock,
}));

vi.mock("@/lib/gov-agent/runtime-cache", () => ({
  invalidateGovAgentRuntimeCache: vi.fn(),
}));

const platformActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "platform@example.go.id",
};

class InMemoryInstitutionAdminPort implements InstitutionAdminPort {
  institutions = new Map<
    string,
    {
      id: string;
      name: string;
      slug: string;
      status: "active" | "inactive";
      deactivatedAt: string | null;
      createdBy: string;
    }
  >();
  members = new Map<string, "active" | "inactive">();
  memberUpdates: Array<{ id: string; status: "active" | "inactive"; institutionId: string }> = [];
  audit: Array<Record<string, unknown>> = [];
  deletedInstitutionIds: string[] = [];
  institutionInsertError: Error | null = null;
  auditError: Error | null = null;
  private sequence = 0;

  async insertInstitution(input: { name: string; slug: string; createdBy: string }) {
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

  async updateMemberStatus(id: string, status: "active" | "inactive", institutionId: string) {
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

    const result = await service.create(
      { name: "Dinas Kominfo", slug: "DINAS-KOMINFO" },
      platformActor,
    );

    expect(result).toMatchObject({
      name: "Dinas Kominfo",
      slug: "dinas-kominfo",
      status: "active",
    });
    expect(port.audit.at(-1)).toMatchObject({ action: "institution.created", result: "success" });
  });

  it("records a platform-scoped failure audit when institution creation fails", async () => {
    const port = new InMemoryInstitutionAdminPort();
    port.institutionInsertError = new Error("slug is already in use");
    const service = createInstitutionService(port);

    await expect(
      service.create({ name: "Dinas Kominfo", slug: "dinas-kominfo" }, platformActor),
    ).rejects.toThrow("slug is already in use");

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

  it("keeps an operation successful when the success audit fails", async () => {
    const port = new InMemoryInstitutionAdminPort();
    port.auditError = new Error("audit storage unavailable");
    const reportAuditFailure = vi.fn();
    const service = createInstitutionService(port, { reportAuditFailure });

    const institution = await service.create({ name: "PPID", slug: "ppid" }, platformActor);

    expect(port.institutions.get(institution.id)).toBeDefined();
    expect(reportAuditFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "institution.created",
        objectId: institution.id,
        result: "success",
      }),
    );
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

describe("production institution port", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
  });

  it("updates member status within the institution boundary", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { id: "member-1" }, error: null });
    const eq = vi.fn();
    const update = vi.fn(() => ({ eq, select: () => ({ maybeSingle }) }));
    eq.mockReturnValue({ eq, select: () => ({ maybeSingle }) });
    createAdminSupabaseMock.mockReturnValue({
      from: () => ({ update }),
    });

    const port = createProductionInstitutionAdminPort();
    await port.updateMemberStatus("member-1", "inactive", "institution-1");

    expect(update).toHaveBeenCalledWith({ status: "inactive" });
    expect(eq).toHaveBeenCalledWith("id", "member-1");
    expect(eq).toHaveBeenCalledWith("institution_id", "institution-1");
  });
});
