import { describe, expect, it } from "vitest";
import { extractKnowledge } from "@/lib/knowledge/extract";
describe("extractKnowledge", () => {
  it("requires a usable PDF text layer", async () => {
    const scannedPdf = new TextEncoder().encode(
      "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF",
    );
    await expect(
      extractKnowledge({ kind: "file", mimeType: "application/pdf", bytes: scannedPdf }),
    ).rejects.toMatchObject({ code: "PDF_TEXT_LAYER_REQUIRED", retryable: false });
  });
  it("preserves Markdown headings while removing script and style HTML", async () => {
    const document = await extractKnowledge({
      kind: "file",
      mimeType: "text/markdown",
      title: "SOP",
      bytes: new TextEncoder().encode(
        "# Layanan\n<script>alert(1)</script>Informasi **publik**\n\n## Syarat\n<style>x</style>KTP",
      ),
    });
    expect(document.sections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          heading: "Layanan",
          text: expect.stringContaining("Informasi publik"),
        }),
        expect.objectContaining({ heading: "Syarat", text: "KTP" }),
      ]),
    );
  });
  it("uses main content and headings from remote HTML without navigation", async () => {
    const document = await extractKnowledge({
      kind: "url",
      title: "Portal",
      finalUrl: "https://example.go.id/sop",
      mimeType: "text/html",
      bytes: new TextEncoder().encode(
        "<nav>Jangan ambil</nav><main><h1>SOP</h1><p>Isi layanan</p><footer>Footer</footer></main>",
      ),
    });
    expect(document.sections).toEqual([
      expect.objectContaining({
        heading: "SOP",
        text: "Isi layanan",
        reference: "https://example.go.id/sop",
      }),
    ]);
  });
  it("classifies malformed UTF-8 as non-retryable invalid input", async () => {
    await expect(
      extractKnowledge({
        kind: "file",
        mimeType: "text/plain",
        bytes: new Uint8Array([0xc3, 0x28]),
      }),
    ).rejects.toMatchObject({ code: "INVALID_FILE_CONTENT", retryable: false });
  });
});
