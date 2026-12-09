import { describe, expect, it } from "vitest";
import {
  knowledgeEditSchema,
  knowledgeMarkdownBytes,
  normalizeKnowledgeMarkdown,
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
