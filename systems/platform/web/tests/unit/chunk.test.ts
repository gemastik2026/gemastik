import { describe, expect, it } from "vitest";
import { chunkDocument } from "@/lib/knowledge/chunk";
describe("chunkDocument", () => { it("creates deterministic bounded chunks with overlap, location, and unique checksums", () => { const longSections = [{ heading: "Ketentuan", page: 2, reference: "https://example.go.id/sop", text: Array.from({ length: 220 }, (_, index) => `Kalimat layanan publik nomor ${index}.`).join(" ") }]; const chunks = chunkDocument({ title: "SOP PPID", sections: longSections }); expect(chunks.length).toBeGreaterThan(1); expect(chunks.every((chunk) => chunk.estimatedTokens <= 800)).toBe(true); expect(chunks[1].content).toContain(chunks[0].overlapTail); expect(new Set(chunks.map((chunk) => chunk.checksum)).size).toBe(chunks.length); expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual(chunks.map((_, index) => index)); expect(chunks[0].location).toMatchObject({ title: "SOP PPID", heading: "Ketentuan", page: 2 }); }); });

describe("multi-section chunking", () => {
  it("does not carry one section's overlap into a differently located section", () => {
    const sections = ["Satu", "Dua", "Tiga"].map((heading, index) => ({
      heading, page: index + 1, text: String.fromCharCode(97 + index).repeat(2_800),
    }));
    const chunks = chunkDocument({ title: "Dokumen", sections });
    expect(chunks).toHaveLength(3);
    expect(chunks.every((chunk) => chunk.estimatedTokens <= 800)).toBe(true);
    expect(chunks.map((chunk) => chunk.location.heading)).toEqual(["Satu", "Dua", "Tiga"]);
    expect(chunks[1].content).not.toContain(chunks[0].overlapTail);
  });
});
