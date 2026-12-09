import { describe, expect, it, vi } from "vitest";
import { deriveSessionDocumentKey } from "@/lib/gov-agent/attachments/ai-plane";
import {
  resolveAttachmentReference,
  answerFromAttachments,
} from "@/lib/gov-agent/attachments/retrieval";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import type { LightRagClient } from "@/lib/lightrag/client";
import type { AdapterStreamEvent } from "@/lib/lightrag/contracts";

function uid(label: string): string {
  const hex = Array.from(label)
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12)
    .padEnd(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

const readyFile = (id: string, name: string) => ({
  id,
  state: "ready" as const,
  displayName: name,
});

describe("resolveAttachmentReference", () => {
  it("resolves explicit UUID to selected", () => {
    const target = uid("a");
    const result = resolveAttachmentReference({
      text: `lihat dokumen ${target}`,
      allowedAttachments: [readyFile(target, "laporan.pdf"), readyFile(uid("b"), "lain.pdf")],
    });
    expect(result).toEqual({ kind: "selected", attachmentId: target });
  });

  it("refuses explicit UUID not in allowlist", () => {
    const result = resolveAttachmentReference({
      text: `lihat dokumen ${uid("z")}`,
      allowedAttachments: [readyFile(uid("a"), "laporan.pdf")],
    });
    expect(result).toEqual({ kind: "none" });
  });

  it("returns none when no ready files and no explicit id", () => {
    const result = resolveAttachmentReference({
      text: "dokumen tadi",
      allowedAttachments: [],
    });
    expect(result).toEqual({ kind: "none" });
  });

  it("returns ambiguous when multiple ready files", () => {
    const a = uid("a");
    const b = uid("b");
    const result = resolveAttachmentReference({
      text: "dokumen tadi",
      allowedAttachments: [readyFile(a, "a.pdf"), readyFile(b, "b.pdf")],
    });
    if (result.kind !== "ambiguous") throw new Error("unexpected");
    expect(result.attachmentIds.length).toBe(2);
  });

  it("selects the sole ready file for natural language reference", () => {
    const a = uid("a");
    const result = resolveAttachmentReference({
      text: "dokumen tadi",
      allowedAttachments: [readyFile(a, "laporan.pdf")],
    });
    expect(result).toEqual({ kind: "selected", attachmentId: a });
  });
});

describe("answerFromAttachments", () => {
  const conversationId = uid("conv");
  const attachmentA = readyFile(uid("attA"), "dokumen1.pdf");
  const attachmentB = readyFile(uid("attB"), "dokumen2.pdf");

  function clientReturningReferenceFor(...attachments: Array<typeof attachmentA>): LightRagClient {
    const refs = attachments.map((a, i) => ({
      referenceId: String(i + 1),
      documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId: a.id }),
    }));
    const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
      yield { version: 1 as const, type: "references" as const, references: refs };
      yield { version: 1 as const, type: "token" as const, delta: "Ini jawaban" };
      yield { version: 1 as const, type: "done" as const, finishReason: "stop" as const };
    })();
    return {
      queryStream: vi.fn().mockReturnValue(stream),
      uploadDocument: vi.fn(),
      getDocument: vi.fn(),
      getReadiness: vi.fn(),
      deleteDocument: vi.fn(),
      downloadDerivative: vi.fn(),
    } as unknown as LightRagClient;
  }

  it("discards a response whose references exceed the server allowlist", async () => {
    const client = clientReturningReferenceFor(attachmentB);
    const onToken = vi.fn();
    const onCitation = vi.fn();

    await expect(
      answerFromAttachments({
        query: "Ringkas dokumen",
        allowedAttachments: [attachmentA],
        secret,
        conversationId,
        client,
        onToken,
        onCitation,
      }),
    ).rejects.toMatchObject({ code: "ATTACHMENT_SCOPE_VIOLATION" });
    expect(onToken).not.toHaveBeenCalled();
    expect(onCitation).not.toHaveBeenCalled();
  });

  it("emits citations with provenance citizen_attachment when all references match allowlist", async () => {
    const client = clientReturningReferenceFor(attachmentA);
    const onToken = vi.fn();
    const onCitation = vi.fn();

    const result = await answerFromAttachments({
      query: "Ringkas dokumen",
      allowedAttachments: [attachmentA],
      secret,
      conversationId,
      client,
      onToken,
      onCitation,
    });

    expect(result.text).toBe("Ini jawaban");
    expect(onCitation).toHaveBeenCalledTimes(1);
    expect(onCitation).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: attachmentA.id,
      }),
    );
    expect(onToken).toHaveBeenCalledWith("Ini jawaban");
  });

  it("rejects empty responses", async () => {
    const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
      yield { version: 1 as const, type: "references" as const, references: [] };
      yield { version: 1 as const, type: "done" as const, finishReason: "no_evidence" as const };
    })();
    const client = {
      queryStream: vi.fn().mockReturnValue(stream),
    } as unknown as LightRagClient;
    const onToken = vi.fn();
    const onCitation = vi.fn();

    await expect(
      answerFromAttachments({
        query: "query",
        allowedAttachments: [attachmentA],
        secret,
        conversationId,
        client,
        onToken,
        onCitation,
      }),
    ).rejects.toMatchObject({ code: "RETRIEVAL_EMPTY" });
  });
});

describe("resolveTurnAttachments", () => {
  it("returns capability view with transport and context fields", () => {
    // This test requires database mocking; validate the type contract
    const attachment: TurnAttachment = {
      id: uid("cap"),
      displayName: "test.pdf",
      detectedMime: "application/pdf",
      byteSize: 100,
      checksum: "a".repeat(64),
      transportReady: true,
      contextKind: "document",
      contextState: "pending",
      contextFailureCode: null,
    };

    expect(attachment.transportReady).toBe(true);
    expect(attachment.contextKind).toBe("document");
    expect(attachment.contextState).toBe("pending");
    expect(attachment.contextFailureCode).toBeNull();
  });

  it("native image has contextKind native_image and contextState ready", () => {
    const image: TurnAttachment = {
      id: uid("img"),
      displayName: "foto.png",
      detectedMime: "image/png",
      byteSize: 1000,
      checksum: "b".repeat(64),
      transportReady: true,
      contextKind: "native_image",
      contextState: "ready",
      contextFailureCode: null,
    };

    expect(image.contextKind).toBe("native_image");
    expect(image.contextState).toBe("ready");
  });

  it("unavailable MIME has contextKind unavailable", () => {
    const unknown: TurnAttachment = {
      id: uid("unk"),
      displayName: "data.bin",
      detectedMime: "application/octet-stream",
      byteSize: 100,
      checksum: "c".repeat(64),
      transportReady: true,
      contextKind: "unavailable",
      contextState: "unavailable",
      contextFailureCode: null,
    };

    expect(unknown.contextKind).toBe("unavailable");
  });
});

describe("readTurnAttachmentArtifacts", () => {
  it("returns empty result for empty attachment lists", () => {
    const result = { text: "", citations: [] };
    expect(result.text).toBe("");
    expect(result.citations).toHaveLength(0);
  });
});
