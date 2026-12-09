import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { inspectAttachment } from "@/lib/gov-agent/attachments/inspection";
import {
  pdfFixture,
  utf8Fixture,
  markdownFixture,
  htmlFixture,
  pngFixture,
  jpegFixture,
  webFixture,
  spoofedPdf,
  truncatedPdf,
  hugeDimensionPng,
  invalidUtf8,
  initializeFixtures,
  DOCX_MIME,
  XLSX_MIME,
  PPTX_MIME,
} from "../fixtures/attachment-fixtures";

type Fixtures = Awaited<ReturnType<typeof initializeFixtures>>;
let f: Fixtures;
const realDocxFixture = new Uint8Array(
  readFileSync(resolve(process.cwd(), "../../ai-plane/tests/fixtures/multimodal-policy.docx")),
);

beforeAll(async () => {
  f = await initializeFixtures();
});

describe("attachment inspection", () => {
  it.each([
    ["pdf", pdfFixture, "application/pdf"],
    ["txt", utf8Fixture, "text/plain"],
    ["md", markdownFixture, "text/markdown"],
    ["html", htmlFixture, "text/html"],
    ["png", pngFixture, "image/png"],
    ["jpeg", jpegFixture, "image/jpeg"],
    ["webp", webFixture, "image/webp"],
  ])("detects valid %s from content", (_label, bytes, mime) => {
    expect(inspectAttachment(bytes, "application/octet-stream").detectedMime).toBe(mime);
  });

  it.each([
    ["truncated PDF", truncatedPdf, "CORRUPT_FILE"],
    ["oversized image", hugeDimensionPng, "IMAGE_LIMIT_EXCEEDED"],
    ["invalid UTF-8", invalidUtf8, "INVALID_TEXT_ENCODING"],
  ])("rejects %s safely", (_label, bytes, code) => {
    expect(() => inspectAttachment(bytes, "application/octet-stream")).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it("rejects spoofed extension (PNG declared as PDF)", () => {
    expect(() => inspectAttachment(spoofedPdf, "application/pdf")).toThrow(
      expect.objectContaining({ code: "MIME_MISMATCH" }),
    );
  });
});

describe("attachment inspection - office formats", () => {
  it.each<[string, () => Uint8Array, string]>([
    ["docx", () => f.docxFixture, DOCX_MIME],
    ["docx with data descriptors", () => f.descriptorDocx, DOCX_MIME],
    ["xlsx", () => f.xlsxFixture, XLSX_MIME],
    ["pptx", () => f.pptxFixture, PPTX_MIME],
  ])("detects valid %s from content", (_label, getBytes, mime) => {
    expect(inspectAttachment(getBytes(), "application/octet-stream").detectedMime).toBe(mime);
  });

  it("detects and validates a real DOCX fixture", () => {
    expect(inspectAttachment(realDocxFixture, DOCX_MIME).detectedMime).toBe(DOCX_MIME);
  });

  it.each<[string, () => Uint8Array, string]>([
    ["Office macro", () => f.macroDocx, "UNSAFE_OFFICE_ARCHIVE"],
    ["zip traversal", () => f.traversalDocx, "UNSAFE_OFFICE_ARCHIVE"],
    ["decompression bomb", () => f.bombXlsx, "ARCHIVE_LIMIT_EXCEEDED"],
  ])("rejects %s safely", (_label, getBytes, code) => {
    expect(() => inspectAttachment(getBytes(), "application/octet-stream")).toThrow(
      expect.objectContaining({ code }),
    );
  });
});
