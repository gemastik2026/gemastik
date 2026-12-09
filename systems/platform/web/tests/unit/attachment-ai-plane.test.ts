import { describe, expect, it, vi } from "vitest";
import {
  deriveSessionWorkspaceKey,
  deriveSessionDocumentKey,
  parseAttachment,
  processAttachment,
} from "@/lib/gov-agent/attachments/ai-plane";
import { deriveWorkspaceKey } from "@/lib/lightrag/keys";
import type { LightRagClient } from "@/lib/lightrag/client";

function uid(label: string): string {
  const hex = Array.from(label)
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12)
    .padEnd(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

describe("deriveSessionWorkspaceKey", () => {
  it("domain-separates session keys from official knowledge", () => {
    const sessionKey = deriveSessionWorkspaceKey({ secret, conversationId: uid("a") });
    const officialKey = deriveWorkspaceKey({
      secret,
      institutionId: uid("b"),
      agentId: uid("c"),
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
    expect(
      deriveSessionDocumentKey({
        secret,
        conversationId: uid("f"),
        attachmentId: uid("g"),
      }),
    ).toMatch(/^[a-f0-9]{64}$/);
  });

  it("domain-separates from official document keys", () => {
    const sessionDocKey = deriveSessionDocumentKey({
      secret,
      conversationId: uid("h"),
      attachmentId: uid("i"),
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

    const getDoc = vi
      .fn()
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
    expect(upload.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        filename: "policy.txt",
        pipelineHash: "b".repeat(64),
      }),
    );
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

describe("parseAttachment", () => {
  it("returns verified markdown artifact metadata without document ingestion", async () => {
    const conversationId = uid("parse-conv");
    const attachmentId = uid("parse-att");
    const bytes = new TextEncoder().encode("input");
    const markdown = new TextEncoder().encode("# parsed");
    const checksum = async (value: Uint8Array) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", value as BufferSource)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId }),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId }),
        parserVersion: "parser-1",
        pipelineVersion: "b".repeat(64),
        inputChecksum: await checksum(bytes),
        markdownChecksum: await checksum(markdown),
        canonicalMediaType: "text/plain",
        sectionCount: 1,
        statistics: {
          textLength: 8,
          headingCount: 1,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-01T00:00:00+00:00",
      }),
      downloadParseMarkdown: vi.fn().mockResolvedValue(markdown),
    } as unknown as LightRagClient;

    const parsed = await parseAttachment({
      bytes,
      mime: "text/plain",
      filename: "input.txt",
      conversationId,
      attachmentId,
      secret,
      client,
    });

    expect(parsed).toMatchObject({
      parseJobKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId }),
      parserVersion: "parser-1",
      locationSummary:
        "sections=1,textLength=8,headings=1,tables=0,formulas=0,visualDescriptions=0",
    });
    expect(parsed.markdown).toEqual(markdown);
    expect(client.createParseJob).toHaveBeenCalledOnce();
    expect(client.createParseJob).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ parseProfile: "chat-fast" }),
      bytes,
      attachmentId,
      undefined,
    );
    expect((client as unknown as { uploadDocument?: unknown }).uploadDocument).toBeUndefined();
  });

  it("surfaces parser quality-floor failures as safe codes", async () => {
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "e".repeat(64),
        status: "failed",
        replayed: false,
        failure: { code: "QUALITY_FLOOR_NOT_MET", retryable: false },
      }),
    } as unknown as LightRagClient;
    await expect(
      parseAttachment({
        bytes: new Uint8Array([1]),
        mime: "text/plain",
        conversationId: uid("quality-conv"),
        attachmentId: uid("quality-att"),
        secret,
        client,
      }),
    ).rejects.toMatchObject({ code: "QUALITY_FLOOR_NOT_MET" });
  });

  it("maps parser polling exhaustion to PROCESSING_TIMEOUT", async () => {
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "e".repeat(64),
        status: "queued",
        replayed: false,
        failure: null,
      }),
      getParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "e".repeat(64),
        status: "parsing",
        replayed: false,
        failure: null,
      }),
    } as unknown as LightRagClient;
    await expect(
      parseAttachment({
        bytes: new Uint8Array([1]),
        mime: "text/plain",
        conversationId: uid("timeout-conv"),
        attachmentId: uid("timeout-att"),
        secret,
        client,
        pollIntervalMs: 0,
        maxPolls: 1,
      }),
    ).rejects.toMatchObject({ code: "PROCESSING_TIMEOUT" });
  });

  it("rejects an input checksum mismatch before downloading Markdown", async () => {
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "f".repeat(64),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "f".repeat(64),
        parserVersion: "parser-1",
        pipelineVersion: "b".repeat(64),
        inputChecksum: "0".repeat(64),
        markdownChecksum: "1".repeat(64),
        canonicalMediaType: "text/plain",
        sectionCount: 0,
        statistics: {
          textLength: 0,
          headingCount: 0,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-01T00:00:00+00:00",
      }),
      downloadParseMarkdown: vi.fn(),
    } as unknown as LightRagClient;
    await expect(
      parseAttachment({
        bytes: new Uint8Array([1]),
        mime: "text/plain",
        conversationId: uid("input-conv"),
        attachmentId: uid("input-att"),
        secret,
        client,
      }),
    ).rejects.toMatchObject({ code: "INPUT_CHECKSUM_MISMATCH" });
    expect(client.downloadParseMarkdown).not.toHaveBeenCalled();
  });

  it("zeros downloaded Markdown when its checksum does not match", async () => {
    const markdown = new Uint8Array([9, 8, 7]);
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "1".repeat(64),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "1".repeat(64),
        parserVersion: "parser-1",
        pipelineVersion: "b".repeat(64),
        inputChecksum: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        markdownChecksum: "2".repeat(64),
        canonicalMediaType: "text/plain",
        sectionCount: 0,
        statistics: {
          textLength: 0,
          headingCount: 0,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-01T00:00:00+00:00",
      }),
      downloadParseMarkdown: vi.fn().mockResolvedValue(markdown),
    } as unknown as LightRagClient;
    await expect(
      parseAttachment({
        bytes: new Uint8Array(),
        mime: "text/plain",
        conversationId: uid("markdown-conv"),
        attachmentId: uid("markdown-att"),
        secret,
        client,
      }),
    ).rejects.toMatchObject({ code: "MARKDOWN_CHECKSUM_MISMATCH" });
    expect(markdown).toEqual(new Uint8Array([0, 0, 0]));
  });
});
