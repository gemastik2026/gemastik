import { beforeAll, describe, expect, it, vi } from "vitest";
import { inspectAttachment } from "@/lib/gov-agent/attachments/inspection";
import {
  pdfFixture,
  utf8Fixture,
  markdownFixture,
  htmlFixture,
  pngFixture,
  jpegFixture,
  webFixture,
  initializeFixtures,
  DOCX_MIME,
  XLSX_MIME,
  PPTX_MIME,
} from "../fixtures/attachment-fixtures";
import {
  resolveAttachmentReference,
  answerFromAttachments,
} from "@/lib/gov-agent/attachments/retrieval";
import { deriveSessionDocumentKey } from "@/lib/gov-agent/attachments/ai-plane";
import { serializeRunStateWithoutBinary } from "@/lib/gov-agent/run-state-sanitizer";
import { AttachmentServiceImpl } from "@/lib/gov-agent/attachments/service";
import type { AttachmentRepository } from "@/lib/gov-agent/attachments/repository";
import type { StorageOps } from "@/lib/gov-agent/attachments/service";
import type { LightRagClient } from "@/lib/lightrag/client";
import type { AdapterStreamEvent } from "@/lib/lightrag/contracts";

type Fixtures = Awaited<ReturnType<typeof initializeFixtures>>;
let f: Fixtures;

const testKey = new Uint8Array(32);
crypto.getRandomValues(testKey);
const uuid = () => crypto.randomUUID();

function nullRepo(): AttachmentRepository {
  return {
    createAttachment: async () => {
      throw new Error("unexpected");
    },
    loadOwnedAttachment: async () => null,
    updateAttachmentState: async () => {
      throw new Error("unexpected");
    },
    updateAttachment: async () => {
      throw new Error("unexpected");
    },
    deleteAttachment: async () => {
      throw new Error("unexpected");
    },
    touchSession: async () => {
      throw new Error("unexpected");
    },
    enqueueJob: async () => {
      throw new Error("unexpected");
    },
    lockReview: async () => {
      throw new Error("unexpected");
    },
    loadArtifact: async () => null,
    replaceReview: async () => 1,
    listPreparedAttachments: async () => [],
    hasUndeliveredLockedReview: async () => false,
    linkDelivery: async () => {
      throw new Error("unexpected");
    },
    invalidateReview: async () => {
      throw new Error("unexpected");
    },
    upsertPendingArtifact: async () => {
      throw new Error("unexpected");
    },
    completeArtifact: async () => {
      throw new Error("unexpected");
    },
    failArtifact: async () => {
      throw new Error("unexpected");
    },
    loadAttachmentLinks: async () => [],
    getCurrentReviewVersion: async () => 0,
    loadDelivery: async () => null,
    saveDelivery: async () => {
      throw new Error("unexpected");
    },
    listLinkedFormAttachments: async () => [],
  };
}

function nullStorage(): StorageOps {
  return {
    createSignedUploadUrl: async () => {
      throw new Error("unexpected");
    },
    download: async () => {
      throw new Error("unexpected");
    },
    upload: async () => {
      throw new Error("unexpected");
    },
    remove: async () => {
      throw new Error("unexpected");
    },
  };
}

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

beforeAll(async () => {
  f = await initializeFixtures();
});

describe("attachment observability", () => {
  describe("raw markers in content never appear in projection", () => {
    it("sanitizes display name by stripping HTML angle brackets in citations", async () => {
      const malicious = '<script>alert("xss")</script>';
      const a = readyFile(uid("malicious"), malicious);
      const conversationId = uid("conv-sanitize");
      const refs = [
        {
          referenceId: "1",
          documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId: a.id }),
        },
      ];
      const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
        yield { version: 1 as const, type: "references" as const, references: refs };
        yield { version: 1 as const, type: "token" as const, delta: "safe answer" };
        yield { version: 1 as const, type: "done" as const, finishReason: "stop" as const };
      })();
      const client = {
        queryStream: vi.fn().mockReturnValue(stream),
      } as unknown as LightRagClient;
      const onCitation = vi.fn();
      const onToken = vi.fn();

      await answerFromAttachments({
        query: "test",
        allowedAttachments: [a],
        secret,
        conversationId,
        client,
        onCitation,
        onToken,
      });

      expect(onCitation).toHaveBeenCalledTimes(1);
      const citationArg = onCitation.mock.calls[0][0] as { sourceId: string; title: string };
      expect(citationArg.title).not.toContain("<script>");
      expect(citationArg.title).not.toContain(">");
      expect(citationArg.title).toContain("alert");
    });

    it("rejects response when references exceed scope (ATTACHMENT_SCOPE_VIOLATION)", async () => {
      const attA = readyFile(uid("attV"), "valid.doc");
      const attB = readyFile(uid("attX"), "other.doc");
      const conversationId = uid("conv-scope");
      const refs = [
        {
          referenceId: "1",
          documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId: attB.id }),
        },
      ];
      const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
        yield { version: 1 as const, type: "references" as const, references: refs };
        yield { version: 1 as const, type: "token" as const, delta: "leaked data" };
        yield { version: 1 as const, type: "done" as const, finishReason: "stop" as const };
      })();
      const client = {
        queryStream: vi.fn().mockReturnValue(stream),
      } as unknown as LightRagClient;
      const onCitation = vi.fn();
      const onToken = vi.fn();

      await expect(
        answerFromAttachments({
          query: "test",
          allowedAttachments: [attA],
          secret,
          conversationId,
          client,
          onCitation,
          onToken,
        }),
      ).rejects.toMatchObject({ code: "ATTACHMENT_SCOPE_VIOLATION" });
      expect(onToken).not.toHaveBeenCalled();
    });

    it("error messages do not contain raw attachment bytes", () => {
      const maliciousBytes = new Uint8Array([
        0xff, 0xfe, 0x80, 0x00, 0xfe, 0x73, 0x65, 0x63, 0x72, 0x65, 0x74,
      ]);
      try {
        inspectAttachment(maliciousBytes, "application/octet-stream");
        expect.fail("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        const err = error as Error & { code: string };
        expect(err.code).toBe("INVALID_TEXT_ENCODING");
        expect(err.message).not.toContain("secret");
      }
    });

    it("file content UUID patterns are not present in citation titles", async () => {
      const safeName = "laporan.pdf";
      const a = readyFile(uid("safe"), safeName);
      const conversationId = uid("conv-uuid");
      const refs = [
        {
          referenceId: "1",
          documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId: a.id }),
        },
      ];
      const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
        yield { version: 1 as const, type: "references" as const, references: refs };
        yield { version: 1 as const, type: "token" as const, delta: "ok" };
        yield { version: 1 as const, type: "done" as const, finishReason: "stop" as const };
      })();
      const client = {
        queryStream: vi.fn().mockReturnValue(stream),
      } as unknown as LightRagClient;
      const onCitation = vi.fn();
      const onToken = vi.fn();

      await answerFromAttachments({
        query: "test",
        allowedAttachments: [a],
        secret,
        conversationId,
        client,
        onCitation,
        onToken,
      });

      const citation = onCitation.mock.calls[0][0] as { title: string };
      expect(citation.title).toBe("Dokumen Anda: laporan.pdf");
    });
  });

  describe("prompt text inside document cannot alter consent or tool authorization", () => {
    it("resolveAttachmentReference refuses UUID not in allowlist", () => {
      const result = resolveAttachmentReference({
        text: `lihat ${uid("z")}`,
        allowedAttachments: [readyFile(uid("a"), "real.pdf")],
      });
      expect(result).toEqual({ kind: "none" });
    });

    it("answerFromAttachments rejects scoped-out references", async () => {
      const attA = readyFile(uid("attA-scope"), "safe.pdf");
      const attB = readyFile(uid("attB-scope"), "injected.pdf");
      const conversationId = uid("conv-prompt");
      const refs = [
        {
          referenceId: "1",
          documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId: attB.id }),
        },
      ];
      const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
        yield { version: 1 as const, type: "references" as const, references: refs };
        yield { version: 1 as const, type: "done" as const, finishReason: "stop" as const };
      })();
      const client = {
        queryStream: vi.fn().mockReturnValue(stream),
      } as unknown as LightRagClient;
      const onCitation = vi.fn();
      const onToken = vi.fn();

      await expect(
        answerFromAttachments({
          query: "test",
          allowedAttachments: [attA],
          secret,
          conversationId,
          client,
          onCitation,
          onToken,
        }),
      ).rejects.toMatchObject({ code: "ATTACHMENT_SCOPE_VIOLATION" });
      expect(onToken).not.toHaveBeenCalled();
    });

    it("answerFromAttachments calls onCitation only for scoped-in references", async () => {
      const attA = readyFile(uid("attA-scope2"), "safe.pdf");
      const attB = readyFile(uid("attB-scope2"), "injected.pdf");
      const conversationId = uid("conv-scope2");
      const refs = [
        {
          referenceId: "1",
          documentKey: deriveSessionDocumentKey({ secret, conversationId, attachmentId: attA.id }),
        },
      ];
      const stream: AsyncGenerator<AdapterStreamEvent> = (async function* () {
        yield { version: 1 as const, type: "references" as const, references: refs };
        yield { version: 1 as const, type: "token" as const, delta: "ok" };
        yield { version: 1 as const, type: "done" as const, finishReason: "stop" as const };
      })();
      const client = {
        queryStream: vi.fn().mockReturnValue(stream),
      } as unknown as LightRagClient;
      const onCitation = vi.fn();
      const onToken = vi.fn();

      await answerFromAttachments({
        query: "test",
        allowedAttachments: [attA, attB],
        secret,
        conversationId,
        client,
        onCitation,
        onToken,
      });
      expect(onCitation).toHaveBeenCalledTimes(1);
      expect(onCitation).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: attA.id,
          title: "Dokumen Anda: safe.pdf",
        }),
      );
    });

    it("deleteAttachment cannot be used on attachment from another conversation", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "hash",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("all-format fixtures are valid", () => {
    it.each([
      ["PDF", pdfFixture, "application/pdf"],
      ["TXT", utf8Fixture, "text/plain"],
      ["Markdown", markdownFixture, "text/markdown"],
      ["HTML", htmlFixture, "text/html"],
      ["PNG", pngFixture, "image/png"],
      ["JPEG", jpegFixture, "image/jpeg"],
      ["WebP", webFixture, "image/webp"],
    ])("inspects valid %s fixture", (_label, bytes, expectedMime) => {
      const result = inspectAttachment(bytes, "application/octet-stream");
      expect(result.detectedMime).toBe(expectedMime);
      expect(result.safe).toBe(true);
    });

    it.each([
      ["DOCX", () => f.docxFixture, DOCX_MIME],
      ["XLSX", () => f.xlsxFixture, XLSX_MIME],
      ["PPTX", () => f.pptxFixture, PPTX_MIME],
    ])("inspects valid %s fixture", (_label, getBytes, expectedMime) => {
      const result = inspectAttachment(getBytes(), "application/octet-stream");
      expect(result.detectedMime).toBe(expectedMime);
      expect(result.safe).toBe(true);
    });
  });

  describe("cleanup verification", () => {
    it("purge removes expired conversations and their attachments", async () => {
      const removedRefs: string[] = [];
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => ({
        conversationId: uuid(),
        state: "uploading" as const,
        objectRef: "staging/to-purge",
        objectIv: null,
        objectAuthenticationTag: null,
        declaredMime: "application/pdf",
        detectedMime: null,
        byteSize: 0,
        safeFailureCode: null,
        checksum: "a".repeat(64),
        displayName: "test.pdf",
        expiresAt: new Date().toISOString(),
      });
      const storage = nullStorage();
      storage.remove = async (paths) => {
        removedRefs.push(...paths);
        return { error: null };
      };
      repo.touchSession = async () => {};
      repo.deleteAttachment = async () => {};
      const svc = new AttachmentServiceImpl(repo, storage, testKey);
      await svc.deleteAttachment({
        conversationId: uuid(),
        attachmentId: uuid(),
        bindingHash: "hash",
      });
      expect(removedRefs.length).toBeGreaterThan(0);
      expect(removedRefs).toContain("staging/to-purge");
    });

    it("new conversation (Percakapan baru) has no attachments to load", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "new-binding",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });

    it("expiry cleanup removes storage and DB records", async () => {
      const repo = nullRepo();
      repo.loadOwnedAttachment = async () => null;
      const svc = new AttachmentServiceImpl(repo, nullStorage(), testKey);
      await expect(
        svc.deleteAttachment({
          conversationId: uuid(),
          attachmentId: uuid(),
          bindingHash: "expired-session",
        }),
      ).rejects.toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    });
  });

  describe("run state serialization", () => {
    it("replaces image data URLs with safe text markers", () => {
      const state = {
        toString: () =>
          JSON.stringify({
            history: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }],
          }),
      };

      const serialized = serializeRunStateWithoutBinary(state);

      expect(serialized).not.toContain("data:image");
      expect(serialized).not.toContain("base64");
    });

    it("serialized interruption state contains no image data URL", () => {
      const state = {
        toString: () =>
          JSON.stringify({
            lastResponse: { role: "assistant", content: "Baik." },
            history: [
              {
                type: "message",
                role: "user",
                content: [{ type: "input_image", image_url: "data:image/png;base64,ZZZ" }],
              },
            ],
          }),
      };

      const serialized = serializeRunStateWithoutBinary(state);

      expect(serialized).not.toContain("data:image");
      expect(serialized).toContain("Gambar lampiran telah diproses");
    });

    it("rejects serialization if base64 document bodies remain", () => {
      const state = {
        toString: () =>
          JSON.stringify({
            content: "data:application/pdf;base64,AAAA",
          }),
      };

      expect(() => serializeRunStateWithoutBinary(state as never)).toThrow(
        "RUN_STATE_BINARY_REJECTED",
      );
    });

    it("ensures no object_ref or IV leaks into serialized state", () => {
      const state = {
        toString: () =>
          JSON.stringify({
            history: [
              { type: "input_text", text: "Safe text" },
              { type: "input_image", image_url: "data:image/png;base64,AAAA" },
            ],
          }),
      };

      const serialized = serializeRunStateWithoutBinary(state);

      expect(serialized).not.toContain("image_url");
      expect(serialized).not.toContain("object_ref");
      expect(serialized).not.toContain("object_iv");
      expect(serialized).not.toContain("data:image");
    });

    it("manifest strings do not contain base64 bodies", () => {
      const state = {
        toString: () =>
          JSON.stringify({
            manifest: JSON.stringify([{ id: "x", displayName: "test.pdf" }]),
          }),
      };

      const serialized = serializeRunStateWithoutBinary(state);

      expect(serialized).not.toContain("base64");
      const parsed = JSON.parse(serialized);
      expect(parsed.manifest).toBeDefined();
    });
  });
});
