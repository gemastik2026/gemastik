import { describe, expect, it } from "vitest";
import {
  normalizeKnowledgeMimeType,
  textSourceSchema,
  urlSourceSchema,
  validateKnowledgeFile,
} from "@/lib/knowledge/schema";

describe("knowledge source validation", () => {
  it("accepts PDF, Markdown, and TXT files within the size limit", () => {
    expect(validateKnowledgeFile(new File(["%PDF-1.7"], "sop.pdf", { type: "application/pdf" })).ok).toBe(true);
    expect(validateKnowledgeFile(new File(["text"], "sop.md", { type: "text/markdown" })).ok).toBe(true);
    expect(validateKnowledgeFile(new File(["text"], "sop.txt", { type: "text/plain" })).ok).toBe(true);
  });

  it("rejects unsupported file formats", () => {
    expect(validateKnowledgeFile(new File(["text"], "sop.exe", { type: "application/octet-stream" })))
      .toEqual({ ok: false, error: "Format file harus PDF, Markdown, atau TXT." });
  });

  it("rejects files larger than 20 MB", () => {
    expect(validateKnowledgeFile(new File([new Uint8Array(20 * 1024 * 1024 + 1)], "besar.pdf", { type: "application/pdf" })))
      .toEqual({ ok: false, error: "Ukuran file maksimal 20 MB." });
  });

  it("accepts text that will be sanitized before persistence", () => {
    expect(textSourceSchema.safeParse({ title: "SOP", text: "<script>alert(1)</script>Prosedur" }).success)
      .toBe(true);
  });

  it("rejects non-HTTP URLs", () => {
    expect(urlSourceSchema.safeParse({ title: "SOP", url: "ftp://example.go.id/sop" }).success)
      .toBe(false);
  });

  it("normalizes accepted generic MIME values to the validated extension type", () => {
    expect(normalizeKnowledgeMimeType(new File(["%PDF-1.7"], "sop.pdf", { type: "application/octet-stream" })))
      .toBe("application/pdf");
    expect(normalizeKnowledgeMimeType(new File(["text"], "sop.md", { type: "application/octet-stream" })))
      .toBe("text/markdown");
    expect(normalizeKnowledgeMimeType(new File(["text"], "sop.txt", { type: "" })))
      .toBe("text/plain");
  });
});
