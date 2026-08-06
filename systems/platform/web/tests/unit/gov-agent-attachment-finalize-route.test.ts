import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  class MockAttachmentInspectionError extends Error {
    code: string;

    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }

  return {
    getBindingCookie: vi.fn(),
    refreshBindingCookie: vi.fn(),
    checkOrigin: vi.fn(),
    parseRequestBody: vi.fn(),
    finalizeUpload: vi.fn(),
    MockAttachmentInspectionError,
  };
});

vi.mock("server-only", () => ({}));

vi.mock("@/lib/gov-agent/http", () => ({
  getBindingCookie: mocks.getBindingCookie,
  refreshBindingCookie: mocks.refreshBindingCookie,
  checkOrigin: mocks.checkOrigin,
  parseRequestBody: mocks.parseRequestBody,
}));

vi.mock("@/lib/gov-agent/attachments/repository", () => ({
  AttachmentRepositoryImpl: class {},
}));

vi.mock("@/lib/gov-agent/attachments/inspection", () => ({
  AttachmentInspectionError: mocks.MockAttachmentInspectionError,
}));

vi.mock("@/lib/gov-agent/attachments/service", () => ({
  AttachmentServiceImpl: class {
    finalizeUpload = mocks.finalizeUpload;
  },
}));

describe("POST /api/gov-agent/conversations/:id/attachments/:attachmentId/finalize", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getBindingCookie.mockReturnValue("hash-xyz");
    mocks.checkOrigin.mockImplementation(() => {});
    mocks.parseRequestBody.mockResolvedValue({ idempotencyKey: "finalize-key" });
  });

  it("returns a structured validation error when finalization rejects the file", async () => {
    mocks.finalizeUpload.mockRejectedValue(
      new mocks.MockAttachmentInspectionError(
        "MIME_MISMATCH",
        "Declared DOCX does not match detected ZIP",
      ),
    );

    const { POST } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/attachments/[attachmentId]/finalize/route"
    );
    const response = await POST(
      new NextRequest("http://localhost", { method: "POST" }),
      {
        params: Promise.resolve({
          conversationId: "conv-1",
          attachmentId: "att-1",
        }),
      },
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "MIME_MISMATCH" });
  });
});
