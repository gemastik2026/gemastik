import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  createPlatformKnowledgeContext: vi.fn(),
  loadKnowledgeSpaceForResource: vi.fn(),
  createFileSource: vi.fn(),
  createTextSource: vi.fn(),
  createFileBatch: vi.fn(),
  resourceRevalidationPaths: vi.fn(() => []),
  revalidatePath: vi.fn(),
  approveKnowledgeDraft: vi.fn(),
  rejectKnowledgeDraft: vi.fn(),
  reparseKnowledgeSource: vi.fn(),
  resetKnowledgeDraft: vi.fn(),
  retryKnowledgeParse: vi.fn(),
  saveKnowledgeDraft: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/access", () => ({ requirePlatformAdmin: mocks.requirePlatformAdmin }));
vi.mock("@/lib/knowledge/context", () => ({
  createPlatformKnowledgeContext: mocks.createPlatformKnowledgeContext,
  loadKnowledgeSpaceForResource: mocks.loadKnowledgeSpaceForResource,
}));
vi.mock("@/lib/knowledge/batches", () => ({ createFileBatch: mocks.createFileBatch }));
vi.mock("@/lib/knowledge/service", () => ({
  createFileSource: mocks.createFileSource,
  createTextSource: mocks.createTextSource,
}));
vi.mock("@/lib/knowledge/review", () => ({
  approveKnowledgeDraft: mocks.approveKnowledgeDraft,
  rejectKnowledgeDraft: mocks.rejectKnowledgeDraft,
  reparseKnowledgeSource: mocks.reparseKnowledgeSource,
  resetKnowledgeDraft: mocks.resetKnowledgeDraft,
  retryKnowledgeParse: mocks.retryKnowledgeParse,
  saveKnowledgeDraft: mocks.saveKnowledgeDraft,
}));
vi.mock("@/lib/resources/cache", () => ({
  resourceRevalidationPaths: mocks.resourceRevalidationPaths,
}));

import { addSourceAction } from "@/app/(management)/platform/knowledge/actions";

const trusted = {
  actorId: "actor-1",
  management: {
    kind: "platform_admin" as const,
    scope: { kind: "platform" as const },
  },
};

describe("knowledge source upload actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePlatformAdmin.mockResolvedValue({ id: trusted.actorId });
    mocks.createPlatformKnowledgeContext.mockReturnValue(trusted);
  });

  it("uses the single-file source operation for one selected file", async () => {
    const file = new File(["x"], "sop.pdf", { type: "application/pdf" });
    mocks.createFileSource.mockResolvedValue({ sourceId: "source-1", jobId: "job-1" });

    await addSourceAction({
      kind: "file",
      title: "SOP Pelayanan",
      files: [file],
    } as never);

    expect(mocks.createFileSource).toHaveBeenCalledWith({
      context: trusted,
      title: "SOP Pelayanan",
      file,
    });
    expect(mocks.createFileBatch).not.toHaveBeenCalled();
  });

  it("uses the batch operation and returns its result for multiple files", async () => {
    const files = [
      new File(["a"], "pertama.pdf", { type: "application/pdf" }),
      new File(["b"], "kedua.txt", { type: "text/plain" }),
    ];
    const batch = {
      batchId: "batch-1",
      files: [{ name: "pertama.pdf", sourceId: "source-1" }],
    };
    mocks.createFileBatch.mockResolvedValue(batch);

    const result = await addSourceAction({
      kind: "file",
      title: "Abaikan untuk beberapa file",
      files,
    } as never);

    expect(mocks.createFileSource).not.toHaveBeenCalled();
    expect(mocks.createFileBatch).toHaveBeenCalledWith({ context: trusted, files });
    expect(result).toEqual(batch);
  });
});
