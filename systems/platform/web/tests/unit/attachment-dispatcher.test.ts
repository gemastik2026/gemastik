import { describe, expect, it, vi } from "vitest";
import { DispatcherImpl, type Dispatcher } from "@/lib/gov-agent/attachments/dispatcher";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { AttachmentRecord } from "@/lib/gov-agent/attachments/repository";

function mockRepo(): AttachmentRepository {
  return {
    createAttachment: vi.fn(),
    loadOwnedAttachment: vi.fn(),
    updateAttachmentState: vi.fn(),
    updateAttachment: vi.fn(),
    deleteAttachment: vi.fn(),
    touchSession: vi.fn(),
    enqueueJob: vi.fn(),
    saveReviewLinks: vi.fn(),
    lockReview: vi.fn(),
    loadAttachmentLinks: vi.fn(),
    getCurrentReviewVersion: vi.fn(),
    loadDelivery: vi.fn(),
    saveDelivery: vi.fn(),
  };
}

function readyAttachment(overrides?: Partial<AttachmentRecord>): AttachmentRecord {
  return {
    conversationId: "conv-1",
    state: "attached_to_form",
    objectRef: "encrypted/conv-1/att-1",
    declaredMime: "image/jpeg",
    byteSize: 500_000,
    checksum: "a".repeat(64),
    displayName: "ktp.jpg",
    safeFailureCode: null,
    ...overrides,
  };
}

describe("Dispatcher", () => {
  it("rejects dispatch when attachment is not owned", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(null);

    const dispatcher: Dispatcher = new DispatcherImpl(repo, {} as any, vi.fn());

    const result = await dispatcher.dispatch({
      conversationId: "conv-1",
      bindingHash: "hash-1",
      attachmentId: "att-1",
      fieldKey: "ktp_scan",
      operation: "register:complaint",
      reviewVersion: 1,
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      toolName: "submit_document",
      toolConnection: {} as any,
      transferMode: "direct",
    });

    if (result.status !== "failed") throw new Error("unexpected");
    expect(result.code).toBe("NOT_OWNED");
  });

  it("rejects dispatch when attachment is not consented (wrong state)", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(
      readyAttachment({ state: "ready" })
    );

    const dispatcher: Dispatcher = new DispatcherImpl(repo, {} as any, vi.fn());

    const result = await dispatcher.dispatch({
      conversationId: "conv-1",
      bindingHash: "hash-1",
      attachmentId: "att-1",
      fieldKey: "ktp_scan",
      operation: "register:complaint",
      reviewVersion: 1,
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      toolName: "submit_document",
      toolConnection: {} as any,
      transferMode: "direct",
    });

    if (result.status !== "failed") throw new Error("unexpected");
    expect(result.code).toBe("NOT_CONSENTED");
  });

  it("rejects dispatch when review version does not match", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(
      readyAttachment({ state: "attached_to_form" })
    );
    vi.mocked(repo.loadAttachmentLinks).mockResolvedValue([
      {
        id: "link-1",
        attachmentId: "att-1",
        fieldKey: "ktp_scan",
        operation: "register:complaint",
        reviewVersion: 5,
      },
    ]);

    const dispatcher: Dispatcher = new DispatcherImpl(repo, {} as any, vi.fn());

    const result = await dispatcher.dispatch({
      conversationId: "conv-1",
      bindingHash: "hash-1",
      attachmentId: "att-1",
      fieldKey: "ktp_scan",
      operation: "register:complaint",
      reviewVersion: 3,
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      toolName: "submit_document",
      toolConnection: {} as any,
      transferMode: "direct",
    });

    if (result.status !== "failed") throw new Error("unexpected");
    expect(result.code).toBe("REVIEW_VERSION_MISMATCH");
  });

  it("dispatches in direct mode and returns success", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadOwnedAttachment).mockResolvedValue(
      readyAttachment({ state: "attached_to_form" })
    );
    vi.mocked(repo.loadAttachmentLinks).mockResolvedValue([
      {
        id: "link-1",
        attachmentId: "att-1",
        fieldKey: "ktp_scan",
        operation: "register:complaint",
        reviewVersion: 1,
      },
    ]);
    vi.mocked(repo.saveDelivery).mockResolvedValue("del-1");

    const decryptAttachment = vi.fn().mockReturnValue(new Uint8Array([0x48, 0x65]));
    const callTool = vi.fn().mockResolvedValue({ status: "success", result: {}, retryable: false });

    const dispatcher: Dispatcher = new DispatcherImpl(
      repo,
      { decryptAttachment } as any,
      callTool,
    );

    const result = await dispatcher.dispatch({
      conversationId: "conv-1",
      bindingHash: "hash-1",
      attachmentId: "att-1",
      fieldKey: "ktp_scan",
      operation: "register:complaint",
      reviewVersion: 1,
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      toolName: "submit_document",
      toolConnection: {} as any,
      transferMode: "direct",
    });

    if (result.status !== "success") throw new Error("unexpected");
    expect(result.mode).toBe("direct");
    expect(callTool).toHaveBeenCalledOnce();
    expect(repo.saveDelivery).toHaveBeenCalledOnce();
  });

  it("returns idempotent replay for same key and same snapshot", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadDelivery).mockResolvedValue({
      id: "del-1",
      attachmentId: "att-1",
      operation: "register:complaint",
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      mode: "direct",
      outcome: "success",
      createdAt: new Date().toISOString(),
    });

    const dispatcher: Dispatcher = new DispatcherImpl(repo, {} as any, vi.fn());

    const result = await dispatcher.dispatch({
      conversationId: "conv-1",
      bindingHash: "hash-1",
      attachmentId: "att-1",
      fieldKey: "ktp_scan",
      operation: "register:complaint",
      reviewVersion: 1,
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      toolName: "submit_document",
      toolConnection: {} as any,
      transferMode: "direct",
    });

    expect(result.status).toBe("success");
    expect(repo.loadOwnedAttachment).not.toHaveBeenCalled();
  });

  it("fails when same idempotency key but different snapshot", async () => {
    const repo = mockRepo();
    vi.mocked(repo.loadDelivery).mockResolvedValue({
      id: "del-1",
      attachmentId: "att-1",
      operation: "register:complaint",
      publishedVersionId: "ver-1",
      idempotencyKey: "idem-1",
      mode: "direct",
      outcome: "success",
      createdAt: new Date().toISOString(),
    });

    const dispatcher: Dispatcher = new DispatcherImpl(repo, {} as any, vi.fn());

    const result = await dispatcher.dispatch({
      conversationId: "conv-1",
      bindingHash: "hash-1",
      attachmentId: "att-1",
      fieldKey: "ktp_scan",
      operation: "other:operation",
      reviewVersion: 1,
      publishedVersionId: "ver-2",
      idempotencyKey: "idem-1",
      toolName: "submit_document",
      toolConnection: {} as any,
      transferMode: "direct",
    });

    if (result.status !== "failed") throw new Error("unexpected");
    expect(result.code).toBe("IDEMPOTENCY_SNAPSHOT_CHANGED");
  });
});
