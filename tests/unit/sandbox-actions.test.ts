import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireInstitutionAdmin: vi.fn(),
  runSandbox: vi.fn(),
  confirmSandboxMutation: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/access", () => ({ requireInstitutionAdmin: mocks.requireInstitutionAdmin }));
vi.mock("@/lib/sandbox/orchestrator", () => ({
  runSandbox: mocks.runSandbox,
  confirmSandboxMutation: mocks.confirmSandboxMutation,
}));

import { confirmSandboxMutationAction, runSandboxAction } from "@/app/(management)/workspace/[institutionSlug]/sandbox/actions";

const actorId = "00000000-0000-4000-8000-000000000501";
const institutionId = "00000000-0000-4000-8000-000000000502";

describe("sandbox server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireInstitutionAdmin.mockResolvedValue({ actor: { id: actorId }, membership: { institutionId } });
    mocks.runSandbox.mockResolvedValue({ status: "completed" });
    mocks.confirmSandboxMutation.mockResolvedValue({ status: "completed" });
  });

  it("authenticates internally and overwrites actor and institution run scope", async () => {
    await runSandboxAction("tenant-a", {
      actorId: "00000000-0000-4000-8000-000000000599",
      institutionId: "00000000-0000-4000-8000-000000000598",
      agentId: "00000000-0000-4000-8000-000000000503",
      target: "draft",
      input: "Tes",
    } as never);

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("tenant-a");
    expect(mocks.runSandbox).toHaveBeenCalledWith(expect.objectContaining({ actorId, institutionId }));
  });

  it("authenticates internally and overwrites confirmation scope", async () => {
    await confirmSandboxMutationAction("tenant-a", {
      actorId: "00000000-0000-4000-8000-000000000599",
      institutionId: "00000000-0000-4000-8000-000000000598",
      runId: "00000000-0000-4000-8000-000000000504",
      idempotencyKey: "00000000-0000-4000-8000-000000000505",
    } as never);

    expect(mocks.requireInstitutionAdmin).toHaveBeenCalledWith("tenant-a");
    expect(mocks.confirmSandboxMutation).toHaveBeenCalledWith(expect.objectContaining({ actorId, institutionId }));
  });
});
