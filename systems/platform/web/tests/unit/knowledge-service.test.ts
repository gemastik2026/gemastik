import { describe, expect, it, vi } from "vitest";
import { cleanupSourceStorageObjects, sanitizeKnowledgeHtml } from "@/lib/knowledge/service";

describe("cleanupSourceStorageObjects", () => {
  describe("sanitizeKnowledgeHtml", () => {
    it("strips script, iframe, and img tags", () => {
      const html = '<script>alert(1)</script><iframe src="x"></iframe><img src="x"><h1>Safe</h1>';
      expect(sanitizeKnowledgeHtml(html)).toBe("<h1>Safe</h1>");
    });

    it("preserves allowed structural tags with no attributes", () => {
      const html = '<article><section><h1>Title</h1><p>Content</p><table><tr><td>Cell</td></tr></table></section></article>';
      const result = sanitizeKnowledgeHtml(html);
      expect(result).toContain("<h1>");
      expect(result).toContain("<p>");
      expect(result).toContain("<table>");
      expect(result).not.toContain("class=");
    });

    it("discards unknown tags entirely", () => {
      expect(sanitizeKnowledgeHtml("<custom>text</custom><p>ok</p>")).toBe("text<p>ok</p>");
    });
  });

  it("exhaustively removes every object under a source prefix except its current path", async () => {
    const list = vi.fn(async (prefix: string, options: { offset: number }) => {
      if (prefix === "institution/source" && options.offset === 0) {
        return { data: [{ name: "current.pdf", id: "current" }, { name: "old.pdf", id: "old" }, { name: "nested", id: null }], error: null };
      }
      if (prefix === "institution/source" && options.offset === 3) return { data: [], error: null };
      if (prefix === "institution/source/nested" && options.offset === 0) return { data: [{ name: "older.txt", id: "older" }], error: null };
      if (prefix === "institution/source/nested" && options.offset === 1) return { data: [], error: null };
      throw new Error(`unexpected list ${prefix}/${options.offset}`);
    });
    const remove = vi.fn().mockResolvedValue({ error: null });

    await cleanupSourceStorageObjects({
      prefix: "institution/source",
      currentStoragePath: "institution/source/current.pdf",
      storage: { list, remove },
    });

    expect(remove).toHaveBeenCalledWith(["institution/source/old.pdf", "institution/source/nested/older.txt"]);
    expect(list).toHaveBeenCalledWith("institution/source", { limit: 1000, offset: 3 });
  });
});
