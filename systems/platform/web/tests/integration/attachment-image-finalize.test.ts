import { describe, expect, it, vi } from "vitest";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import { decryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";
import { AttachmentServiceImpl, type StorageOps } from "@/lib/gov-agent/attachments/service";

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);

type StoredAttachment = {
  conversationId: string;
  state: "uploading" | "ready";
  objectRef: string;
  declaredMime: string;
  detectedMime: string | null;
  objectIv: string | null;
  objectAuthenticationTag: string | null;
  checksum: string;
  byteSize: number;
  safeFailureCode: string | null;
  expiresAt: string;
};

function lifecycleHarness(input: { bytes: Uint8Array; mime: string }) {
  const attachmentId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const attachment: StoredAttachment = {
    conversationId,
    state: "uploading",
    objectRef: `staging/${conversationId}/${attachmentId}`,
    declaredMime: input.mime,
    detectedMime: null,
    objectIv: null,
    objectAuthenticationTag: null,
    checksum: "0".repeat(64),
    byteSize: input.bytes.byteLength,
    safeFailureCode: null,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  let encryptedBytes: Uint8Array | null = null;
  let artifact: { processingState: "pending" | "processing" | "ready" | "failed" } | null = null;
  const jobKeys = new Set<string>();

  const repo = {
    loadOwnedAttachment: vi.fn().mockImplementation(async () => attachment),
    updateAttachment: vi.fn().mockImplementation(async (update) => {
      Object.assign(attachment, update);
    }),
    loadArtifact: vi.fn().mockImplementation(async () => artifact),
    upsertPendingArtifact: vi.fn().mockImplementation(async () => {
      artifact = { processingState: "pending" };
    }),
    enqueueJob: vi.fn().mockImplementation(async ({ idempotencyKey }) => {
      if (jobKeys.has(idempotencyKey)) {
        throw Object.assign(new Error("duplicate job key"), { code: "23505" });
      }
      jobKeys.add(idempotencyKey);
    }),
    failArtifact: vi.fn(),
    touchSession: vi.fn(),
  } as unknown as AttachmentRepository;
  const storage: StorageOps = {
    createSignedUploadUrl: vi.fn(),
    download: vi.fn().mockResolvedValue({ data: new Blob([input.bytes]), error: null }),
    upload: vi.fn().mockImplementation(async (_path, data) => {
      encryptedBytes = new Uint8Array(await new Blob([data]).arrayBuffer());
      return { error: null };
    }),
    remove: vi.fn().mockResolvedValue({ error: null }),
  };

  return {
    attachment,
    attachmentId,
    conversationId,
    encryptedBytes: () => encryptedBytes,
    repo,
    service: new AttachmentServiceImpl(repo, storage, testKey),
    storage,
  };
}

function zipEntry(name: string, content: string): Buffer {
  const nameBytes = Buffer.from(name, "utf8");
  const contentBytes = Buffer.from(content, "utf8");
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt32LE(contentBytes.byteLength, 18);
  header.writeUInt32LE(contentBytes.byteLength, 22);
  header.writeUInt16LE(nameBytes.byteLength, 26);
  return Buffer.concat([header, nameBytes, contentBytes]);
}

describe("attachment finalization lifecycle", () => {
  it.each([
    ["image/png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
    ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
    ["image/webp", new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80])],
  ])("encrypts and makes %s transport-ready without a parse job", async (mime, bytes) => {
    const harness = lifecycleHarness({ bytes, mime });

    await harness.service.finalizeUpload({
      conversationId: harness.conversationId,
      attachmentId: harness.attachmentId,
      bindingHash: "binding",
      idempotencyKey: crypto.randomUUID(),
    });

    expect(harness.attachment).toMatchObject({
      state: "ready",
      detectedMime: mime,
      objectRef: `encrypted/${harness.conversationId}/${harness.attachmentId}`,
    });
    expect(harness.repo.enqueueJob).not.toHaveBeenCalled();
    expect(harness.storage.remove).toHaveBeenCalledWith([
      `staging/${harness.conversationId}/${harness.attachmentId}`,
    ]);
    expect(harness.encryptedBytes()).not.toEqual(bytes);
    expect(
      decryptAttachmentObject(
        {
          ciphertext: harness.encryptedBytes()!,
          iv: Buffer.from(harness.attachment.objectIv!, "hex"),
          authenticationTag: Buffer.from(harness.attachment.objectAuthenticationTag!, "hex"),
        },
        testKey,
        {
          conversationId: harness.conversationId,
          attachmentId: harness.attachmentId,
          purpose: "original",
        },
      ),
    ).toEqual(bytes);
  });

  it("keeps repeated finalization idempotent after the original is ready", async () => {
    const harness = lifecycleHarness({
      bytes: new TextEncoder().encode("hello"),
      mime: "text/plain",
    });
    const input = {
      conversationId: harness.conversationId,
      attachmentId: harness.attachmentId,
      bindingHash: "binding",
      idempotencyKey: crypto.randomUUID(),
    };

    await harness.service.finalizeUpload(input);
    await harness.service.finalizeUpload(input);

    expect(harness.storage.download).toHaveBeenCalledOnce();
    expect(harness.storage.upload).toHaveBeenCalledOnce();
    expect(harness.repo.upsertPendingArtifact).toHaveBeenCalledOnce();
    expect(harness.repo.enqueueJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobKind: "parse_document" }),
    );
  });

  it.each([
    ["application/pdf", new TextEncoder().encode("%PDF-1.4\n%%EOF"), "application/pdf"],
    ["text/plain", new TextEncoder().encode("hello"), "text/plain"],
    [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      new Uint8Array(
        Buffer.concat([
          zipEntry("[Content_Types].xml", "<Types />"),
          zipEntry("word/document.xml", "<w:document />"),
        ]),
      ),
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  ])("marks %s transport-ready and queues document parsing", async (mime, bytes, detectedMime) => {
    const harness = lifecycleHarness({ bytes, mime });

    await harness.service.finalizeUpload({
      conversationId: harness.conversationId,
      attachmentId: harness.attachmentId,
      bindingHash: "binding",
      idempotencyKey: crypto.randomUUID(),
    });

    expect(harness.attachment).toMatchObject({ state: "ready", detectedMime });
    expect(harness.repo.upsertPendingArtifact).toHaveBeenCalledOnce();
    expect(harness.repo.enqueueJob).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentId: harness.attachmentId,
        jobKind: "parse_document",
      }),
    );
  });

  it("keeps the encrypted original ready when staging cleanup returns an error", async () => {
    const harness = lifecycleHarness({
      bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      mime: "image/png",
    });
    harness.storage.remove = vi
      .fn()
      .mockResolvedValue({ error: new Error("temporary storage error") });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      harness.service.finalizeUpload({
        conversationId: harness.conversationId,
        attachmentId: harness.attachmentId,
        bindingHash: "binding",
        idempotencyKey: crypto.randomUUID(),
      }),
    ).resolves.toBeUndefined();

    expect(harness.attachment.state).toBe("ready");
    expect(warn).toHaveBeenCalledWith(
      "attachment staging cleanup failed",
      expect.objectContaining({
        code: "STAGING_CLEANUP_FAILED",
      }),
    );
    warn.mockRestore();
  });
});
