import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  createPlatformKnowledgeContext: vi.fn(),
  loadKnowledgeSpaceForResource: vi.fn(),
  uploadKnowledgeSource: vi.fn(),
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
vi.mock("@/lib/knowledge/upload-client", () => ({
  uploadKnowledgeSource: mocks.uploadKnowledgeSource,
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
  portal: "platform" as const,
  management: {
    kind: "platform_admin" as const,
    scope: { kind: "platform" as const },
  },
  contextInstitutionId: null,
  contextInstitutionSlug: null,
};

describe("knowledge source upload actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePlatformAdmin.mockResolvedValue({ id: trusted.actorId });
    mocks.createPlatformKnowledgeContext.mockReturnValue(trusted);
  });

  it("forwards a single selected file to the Platform upload API", async () => {
    const file = new File(["x"], "sop.pdf", { type: "application/pdf" });
    const uploaded = { batchId: "", files: [{ name: "sop.pdf", sourceId: "source-1" }] };
    mocks.uploadKnowledgeSource.mockResolvedValue(uploaded);

    const result = await addSourceAction({
      kind: "file",
      title: "SOP Pelayanan",
      files: [file],
    } as never);

    expect(mocks.uploadKnowledgeSource).toHaveBeenCalledWith({
      context: trusted,
      title: "SOP Pelayanan",
      files: [file],
    });
    expect(result).toEqual(uploaded);
  });

  it("forwards a multi-file batch to the Platform upload API and returns its result", async () => {
    const files = [
      new File(["a"], "pertama.pdf", { type: "application/pdf" }),
      new File(["b"], "kedua.txt", { type: "text/plain" }),
    ];
    const batch = {
      batchId: "batch-1",
      files: [{ name: "pertama.pdf", sourceId: "source-1" }],
    };
    mocks.uploadKnowledgeSource.mockResolvedValue(batch);

    const result = await addSourceAction({
      kind: "file",
      title: "Abaikan untuk beberapa file",
      files,
    } as never);

    expect(mocks.uploadKnowledgeSource).toHaveBeenCalledWith({
      context: trusted,
      title: "Abaikan untuk beberapa file",
      files,
    });
    expect(result).toEqual(batch);
  });

  it("forwards pasted text without touching the file path", async () => {
    const uploaded = {
      sourceId: "source-2",
      revisionId: "revision-1",
      jobId: "job-1",
      kind: "text",
    };
    mocks.uploadKnowledgeSource.mockResolvedValue(uploaded);

    const result = await addSourceAction({
      kind: "text",
      title: "Pengumuman",
      text: "Isi pengumuman",
    } as never);

    expect(mocks.uploadKnowledgeSource).toHaveBeenCalledWith({
      context: trusted,
      title: "Pengumuman",
      text: "Isi pengumuman",
    });
    expect(result).toEqual(uploaded);
  });
});
