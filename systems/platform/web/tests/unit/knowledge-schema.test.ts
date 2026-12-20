import { describe, expect, it } from "vitest";
import {
  validateKnowledgeFile,
  validateKnowledgeBatch,
  normalizeKnowledgeMimeType,
  textSourceSchema,
  urlSourceSchema,
  knowledgeEditSchema,
  knowledgeMarkdownBytes,
  normalizeKnowledgeMarkdown,
  MAX_KNOWLEDGE_FILE_BYTES,
  KNOWLEDGE_UPLOAD_ACCEPT,
} from "@/lib/knowledge/schema";
import {
  captureKnowledgeSave,
  createKnowledgeEditorState,
  isKnowledgeEditorDirty,
  knowledgeEditorReducer,
} from "@/lib/knowledge/editor-state";

describe("canonical knowledge editing", () => {
  it("normalizes every newline form before measuring bytes", () => {
    expect(normalizeKnowledgeMarkdown("A\r\nB\rC")).toBe("A\nB\nC");
    expect(new TextDecoder().decode(knowledgeMarkdownBytes("A\r\nB"))).toBe("A\nB");
  });

  it("rejects blank and over-20-MiB canonical Markdown", () => {
    expect(knowledgeEditSchema.safeParse({ title: "Valid", markdown: " \n " }).success).toBe(false);
    const exactLimit = "a".repeat(20 * 1024 * 1024);
    expect(knowledgeEditSchema.safeParse({ title: "OK", markdown: exactLimit }).success).toBe(true);
    const oversized = "a".repeat(20 * 1024 * 1024 + 1);
    expect(knowledgeEditSchema.safeParse({ title: "Valid", markdown: oversized }).success).toBe(
      false,
    );
  });

  it("trims titles and enforces the 2–200 character boundary", () => {
    expect(knowledgeEditSchema.parse({ title: "  AB  ", markdown: "Isi" }).title).toBe("AB");
    expect(knowledgeEditSchema.safeParse({ title: "A", markdown: "Isi" }).success).toBe(false);
    expect(knowledgeEditSchema.safeParse({ title: "A".repeat(200), markdown: "Isi" }).success).toBe(
      true,
    );
    expect(knowledgeEditSchema.safeParse({ title: "A".repeat(201), markdown: "Isi" }).success).toBe(
      false,
    );
  });
});

describe("knowledge editor state", () => {
  it("keeps typing performed after a save request started", () => {
    let state = createKnowledgeEditorState({
      title: "Judul awal",
      markdown: "Versi awal",
      editVersion: 4,
    });
    state = knowledgeEditorReducer(state, { type: "draftMarkdownChanged", value: "Terkirim" });
    const sent = captureKnowledgeSave(state);
    state = knowledgeEditorReducer(state, { type: "saveStarted" });
    state = knowledgeEditorReducer(state, { type: "draftMarkdownChanged", value: "Ketikan baru" });
    state = knowledgeEditorReducer(state, {
      type: "saveSucceeded",
      sent,
      result: {
        revisionId: crypto.randomUUID(),
        editVersion: 5,
        jobId: crypto.randomUUID(),
        status: "indexing",
      },
    });

    expect(state.serverMarkdown).toBe("Terkirim");
    expect(state.draftMarkdown).toBe("Ketikan baru");
    expect(state.serverEditVersion).toBe(5);
    expect(isKnowledgeEditorDirty(state)).toBe(true);
  });
});

describe("KNOWLEDGE_UPLOAD_ACCEPT", () => {
  it("covers all 11 approved formats", () => {
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".pdf");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".txt");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".md");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".html");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".png");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".jpg");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".jpeg");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".webp");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".docx");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".xlsx");
    expect(KNOWLEDGE_UPLOAD_ACCEPT).toContain(".pptx");
  });
});

describe("validateKnowledgeFile", () => {
  const approved: Array<[string, string]> = [
    ["a.pdf", "application/pdf"],
    ["a.txt", "text/plain"],
    ["a.md", "text/markdown"],
    ["a.html", "text/html"],
    ["a.png", "image/png"],
    ["a.jpg", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.webp", "image/webp"],
    ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["a.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ];

  for (const [name, type] of approved) {
    it(`accepts ${name} (${type})`, () => {
      expect(validateKnowledgeFile(new File(["x"], name, { type })).ok).toBe(true);
    });
  }

  it("rejects .exe files", () => {
    const result = validateKnowledgeFile(
      new File(["x"], "malware.exe", { type: "application/x-msdownload" }),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects oversized files", () => {
    const big = new ArrayBuffer(MAX_KNOWLEDGE_FILE_BYTES + 1);
    const result = validateKnowledgeFile(new File([big], "big.pdf", { type: "application/pdf" }));
    expect(result.ok).toBe(false);
  });

  it("accepts an original PDF up to the 100 MiB upload limit", () => {
    expect(MAX_KNOWLEDGE_FILE_BYTES).toBe(100 * 1024 * 1024);
    const original = new File([new Uint8Array(84 * 1024 * 1024)], "original.pdf", {
      type: "application/pdf",
    });
    expect(validateKnowledgeFile(original).ok).toBe(true);
  });

  it("accepts text that will be sanitized before persistence", () => {
    expect(
      textSourceSchema.safeParse({ title: "SOP", text: "<script>alert(1)</script>Prosedur" })
        .success,
    ).toBe(true);
  });

  it("rejects non-HTTP URLs", () => {
    expect(
      urlSourceSchema.safeParse({ title: "SOP", url: "ftp://example.go.id/sop" }).success,
    ).toBe(false);
  });

  it("normalizes accepted generic MIME values to the validated extension type", () => {
    expect(
      normalizeKnowledgeMimeType(
        new File(["%PDF-1.7"], "sop.pdf", { type: "application/octet-stream" }),
      ),
    ).toBe("application/pdf");
    expect(
      normalizeKnowledgeMimeType(
        new File(["text"], "sop.md", { type: "application/octet-stream" }),
      ),
    ).toBe("text/markdown");
    expect(normalizeKnowledgeMimeType(new File(["text"], "sop.txt", { type: "" }))).toBe(
      "text/plain",
    );
  });
});

describe("validateKnowledgeBatch", () => {
  it("accepts a batch within limits", () => {
    const files = [new File(["x"], "a.pdf", { type: "application/pdf" })];
    expect(validateKnowledgeBatch(files).ok).toBe(true);
  });

  it("rejects more than 20 files", () => {
    const files = Array.from(
      { length: 21 },
      (_, i) => new File(["x"], `${String(i)}.txt`, { type: "text/plain" }),
    );
    const result = validateKnowledgeBatch(files);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("20");
  });

  it("rejects files exceeding batch byte limit", () => {
    const big = new ArrayBuffer(MAX_KNOWLEDGE_FILE_BYTES);
    const files = Array.from(
      { length: 6 },
      () => new File([big], "big.pdf", { type: "application/pdf" }),
    );
    const result = validateKnowledgeBatch(files);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("100 MB");
  });

  it("returns per-file errors without blocking valid siblings", () => {
    const files = [
      new File(["x"], "good.pdf", { type: "application/pdf" }),
      new File(["x"], "bad.exe", { type: "application/x-msdownload" }),
    ];
    const result = validateKnowledgeBatch(files);
    expect(result.ok).toBe(false);
    if (!result.ok && result.errors) {
      expect(result.errors.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("rejects empty file list", () => {
    const result = validateKnowledgeBatch([]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("minimal 1 file");
  });
});
