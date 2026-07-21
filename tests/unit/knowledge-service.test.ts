import { describe, expect, it, vi } from "vitest";
import { cleanupSourceStorageObjects } from "@/lib/knowledge/service";

describe("cleanupSourceStorageObjects", () => {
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
