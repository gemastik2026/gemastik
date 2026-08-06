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
    createUploadIntent: vi.fn(),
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
    createUploadIntent = mocks.createUploadIntent;
  },
}));

describe("POST /api/gov-agent/conversations/:id/attachments", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getBindingCookie.mockReturnValue("hash-xyz");
    mocks.checkOrigin.mockImplementation(() => {});
    mocks.parseRequestBody.mockResolvedValue({
      displayName: "large.pdf",
      declaredMime: "application/pdf",
      declaredBytes: 50 * 1024 * 1024 + 1,
      idempotencyKey: "upload-key",
    });
  });

  it("returns a structured 413 error for an oversized upload intent", async () => {
    mocks.createUploadIntent.mockRejectedValue(
      new mocks.MockAttachmentInspectionError(
        "FILE_TOO_LARGE",
        "File exceeds maximum size",
      ),
    );

    const { POST } = await import(
      "@/app/api/gov-agent/conversations/[conversationId]/attachments/route"
    );
    const response = await POST(
      new NextRequest("http://localhost", { method: "POST" }),
      { params: Promise.resolve({ conversationId: "conv-1" }) },
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "FILE_TOO_LARGE" });
  });
});
