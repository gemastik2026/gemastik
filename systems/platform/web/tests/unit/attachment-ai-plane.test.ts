import { describe, expect, it, vi } from "vitest";
import { deriveSessionWorkspaceKey, deriveSessionDocumentKey, processAttachment } from "@/lib/gov-agent/attachments/ai-plane";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import type { LightRagClient } from "@/lib/lightrag/client";

function uid(label: string): string {
  const hex = Array.from(label).map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").slice(0, 12).padEnd(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

describe("deriveSessionWorkspaceKey", () => {
  it("domain-separates session keys from official knowledge", () => {
    const sessionKey = deriveSessionWorkspaceKey({ secret, conversationId: uid("a") });
    const officialKey = deriveWorkspaceKey({
      secret, institutionId: uid("b"), agentId: uid("c"),
    });
    expect(sessionKey).not.toBe(officialKey);
    expect(sessionKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it("produces different keys for different conversation IDs", () => {
    const a = deriveSessionWorkspaceKey({ secret, conversationId: uid("d") });
    const b = deriveSessionWorkspaceKey({ secret, conversationId: uid("e") });
    expect(a).not.toBe(b);
  });
});

describe("deriveSessionDocumentKey", () => {
  it("returns a 64-char hex string", () => {
    expect(deriveSessionDocumentKey({
      secret, conversationId: uid("f"), attachmentId: uid("g"),
    })).toMatch(/^[a-f0-9]{64}$/);
  });

  it("domain-separates from official document keys", () => {
    const sessionDocKey = deriveSessionDocumentKey({
      secret, conversationId: uid("h"), attachmentId: uid("i"),
    });
    expect(sessionDocKey).not.toBe(deriveSessionWorkspaceKey({ secret, conversationId: uid("h") }));
  });
});

describe("processAttachment", () => {
  const conversationId = uid("conv");
  const attachmentId = uid("att");

  function mockClient(overrides?: Partial<LightRagClient>): LightRagClient {
    return {
      uploadDocument: vi.fn(),
      getDocument: vi.fn(),
      getReadiness: vi.fn().mockResolvedValue({
        pipelineHash: "b".repeat(64),
      }),
      deleteDocument: vi.fn(),
      downloadDerivative: vi.fn(),
      queryStream: vi.fn(),
      ...overrides,
    } as unknown as LightRagClient;
  }

  it("uploads with detected MIME and polls until processed", async () => {
    const client = mockClient();
    const upload = vi.fn().mockResolvedValue({
      apiVersion: "1",
      documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId }),
      status: "pending",
      replayed: false,
    });
    client.uploadDocument = upload;

    const getDoc = vi.fn()
      .mockResolvedValueOnce({
        apiVersion: "1",
        documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId }),
        status: "processing",
        contentChecksum: "a".repeat(64),
        pipelineHash: "b".repeat(64),
        failure: null,
      })
      .mockResolvedValueOnce({
        apiVersion: "1",
        documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId }),
        status: "processed",
        contentChecksum: "a".repeat(64),
        pipelineHash: "b".repeat(64),
        failure: null,
      });
    client.getDocument = getDoc;

    const result = await processAttachment({
      bytes: new TextEncoder().encode("test content"),
      mime: "text/plain",
      conversationId,
      attachmentId,
      filename: "policy.txt",
      secret,
      client,
    });

    expect(result).toEqual({ status: "ready" });
    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      filename: "policy.txt",
      pipelineHash: "b".repeat(64),
    }));
    expect(getDoc).toHaveBeenCalledTimes(2);
  });

  it("maps processing states correctly", async () => {
    const client = mockClient();
    client.uploadDocument = vi.fn().mockResolvedValue({
      apiVersion: "1",
      documentKey: "d".repeat(64),
      status: "processing",
      replayed: false,
    });
    client.getDocument = vi.fn().mockResolvedValue({
      apiVersion: "1",
      documentKey: "d".repeat(64),
      status: "processed",
      contentChecksum: "a".repeat(64),
      pipelineHash: "b".repeat(64),
      failure: null,
    });

    const result = await processAttachment({
      bytes: new TextEncoder().encode("hello"),
      mime: "text/plain",
      conversationId,
      attachmentId,
      secret,
      client,
    });

    expect(result.status).toBe("ready");
  });

  it("returns failed when adapter reports failure", async () => {
    const client = mockClient();
    client.uploadDocument = vi.fn().mockResolvedValue({
      apiVersion: "1",
      documentKey: "e".repeat(64),
      status: "failed",
      replayed: false,
    });

    const result = await processAttachment({
      bytes: new TextEncoder().encode("fail"),
      mime: "text/plain",
      conversationId,
      attachmentId,
      secret,
      client,
    });

    expect(result).toEqual({ status: "failed" });
  });

  it("returns failed when poll reveals failure", async () => {
    const client = mockClient();
    client.uploadDocument = vi.fn().mockResolvedValue({
      apiVersion: "1",
      documentKey: "f".repeat(64),
      status: "pending",
      replayed: false,
    });
    client.getDocument = vi.fn().mockResolvedValue({
      apiVersion: "1",
      documentKey: "f".repeat(64),
      status: "failed",
      contentChecksum: "a".repeat(64),
      pipelineHash: "b".repeat(64),
      failure: { code: "PROCESSING_FAILED", retryable: false },
    });

    const result = await processAttachment({
      bytes: new TextEncoder().encode("bad"),
      mime: "text/plain",
      conversationId,
      attachmentId,
      secret,
      client,
    });

    expect(result).toEqual({ status: "failed" });
  });
});
