import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  invalidateGovAgentRuntimeCache: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: mocks.from,
  }),
}));

vi.mock("@/lib/gov-agent/runtime-cache", () => ({
  invalidateGovAgentRuntimeCache: mocks.invalidateGovAgentRuntimeCache,
}));

import { createProductionInstitutionAdminPort } from "@/lib/institutions/service";

describe("production institution port", () => {
  beforeEach(() => {
    mocks.from.mockReset();
    mocks.invalidateGovAgentRuntimeCache.mockReset();
  });

  it("invalidates the runtime cache atomically with an institution status change", async () => {
    const institutionId = "00000000-0000-4000-8000-000000000031";
    const update = {
      update: vi.fn(() => update),
      eq: vi.fn(() => update),
      select: vi.fn(() => update),
      single: vi.fn().mockResolvedValue({
        data: {
          id: institutionId,
          name: "Kabupaten Contoh",
          slug: "kab-contoh",
          status: "inactive",
          deactivated_at: "2026-08-06T00:00:00.000Z",
          created_by: "00000000-0000-4000-8000-000000000001",
        },
        error: null,
      }),
    };
    mocks.from.mockReturnValue(update);
    const port = createProductionInstitutionAdminPort();

    const institution = await port.updateInstitutionStatus(institutionId, "inactive");

    expect(institution.status).toBe("inactive");
    expect(mocks.invalidateGovAgentRuntimeCache).toHaveBeenCalledTimes(1);
  });

  it("does not invalidate the runtime cache when the status update fails", async () => {
    const update = {
      update: vi.fn(() => update),
      eq: vi.fn(() => update),
      select: vi.fn(() => update),
      single: vi.fn().mockResolvedValue({ data: null, error: { message: "boom" } }),
    };
    mocks.from.mockReturnValue(update);
    const port = createProductionInstitutionAdminPort();

    await expect(
      port.updateInstitutionStatus("00000000-0000-4000-8000-000000000031", "inactive"),
    ).rejects.toThrow("Status instansi tidak dapat diperbarui.");
    expect(mocks.invalidateGovAgentRuntimeCache).not.toHaveBeenCalled();
  });
});
