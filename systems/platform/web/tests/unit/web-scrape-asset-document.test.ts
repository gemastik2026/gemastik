import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AcquiredAsset } from "@/lib/web-scraping/assets";
import { acquireAssetDocument } from "@/lib/web-scraping/asset-document";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const;

function checksum(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function docxAsset(): AcquiredAsset {
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  return {
    kind: "asset",
    sourceUrl: "https://ppid.example/dokumen/sop/download",
    finalUrl: "https://ppid.example/dokumen/sop/download",
    publicationDate: null,
    mediaType: DOCX_MIME,
    bytes,
    rawChecksum: checksum(bytes),
  };
}

describe("PPID asset document parser", () => {
  it("parses a DOCX fallback and returns a Firecrawl-compatible Markdown document", async () => {
    const asset = docxAsset();
    const markdownBytes = new TextEncoder().encode("# Hasil DOCX");
    const parseClient = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "queued",
        replayed: false,
        failure: null,
      }),
      getParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        parserVersion: "mineru-test",
        pipelineVersion: "b".repeat(64),
        inputChecksum: asset.rawChecksum,
        markdownChecksum: checksum(markdownBytes),
        canonicalMediaType: "text/markdown",
        sectionCount: 1,
        statistics: {
          textLength: markdownBytes.byteLength,
          headingCount: 1,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-08T00:00:00+00:00",
      }),
      downloadParseArtifact: vi.fn().mockResolvedValue(markdownBytes),
      deleteParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "deleted",
        replayed: false,
        failure: null,
      }),
    };

    const document = await acquireAssetDocument(
      {
        url: asset.sourceUrl,
        allowedHosts: ["ppid.example"],
        workspaceKey: "c".repeat(64),
        idempotencyScope: "attempt-1",
        signal: new AbortController().signal,
      },
      {
        fetchAsset: vi.fn().mockResolvedValue(asset),
        parseClient,
        wait: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(document.markdown).toBe("# Hasil DOCX");
    expect(document.html).toBeNull();
    expect(document.finalUrl).toBe(asset.finalUrl);
    expect(document.metadata.contentType).toBe(DOCX_MIME);
    const adapterIdempotencyKey = parseClient.createParseJob.mock.calls[0]?.[3];
    expect(adapterIdempotencyKey).toEqual(
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    );
    expect(parseClient.createParseJob).toHaveBeenCalledWith(
      "c".repeat(64),
      expect.objectContaining({
        parseProfile: "knowledge",
        mediaType: DOCX_MIME,
        inputChecksum: asset.rawChecksum,
      }),
      asset.bytes,
      adapterIdempotencyKey,
      expect.any(AbortSignal),
    );
    await acquireAssetDocument(
      {
        url: asset.sourceUrl,
        allowedHosts: ["ppid.example"],
        workspaceKey: "c".repeat(64),
        idempotencyScope: "attempt-2",
        signal: new AbortController().signal,
      },
      {
        fetchAsset: vi.fn().mockResolvedValue(asset),
        parseClient,
        wait: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(parseClient.createParseJob).toHaveBeenCalledTimes(2);
    const retryIdempotencyKey = parseClient.createParseJob.mock.calls[1]?.[3];
    expect(retryIdempotencyKey).toEqual(
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    );
    expect(retryIdempotencyKey).not.toBe(adapterIdempotencyKey);
    expect(parseClient.deleteParseJob).toHaveBeenCalledTimes(2);
    const deleteIdempotencyKey = parseClient.deleteParseJob.mock.calls[0]?.[2];
    expect(deleteIdempotencyKey).toEqual(
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    );
    expect(deleteIdempotencyKey).not.toBe(adapterIdempotencyKey);
  });

  it("keeps HTML text in the existing Firecrawl HTML field", async () => {
    const html = "<html><body><h1>Daftar</h1></body></html>";
    const bytes = new TextEncoder().encode(html);
    const asset: AcquiredAsset = {
      kind: "asset",
      sourceUrl: "https://ppid.example/dokumen/daftar/download",
      finalUrl: "https://ppid.example/dokumen/daftar/download",
      publicationDate: "2026-08-01T00:00:00.000Z",
      mediaType: "text/html",
      bytes,
      rawChecksum: checksum(bytes),
    };
    const document = await acquireAssetDocument(
      {
        url: asset.sourceUrl,
        allowedHosts: ["ppid.example"],
        workspaceKey: "d".repeat(64),
        signal: new AbortController().signal,
      },
      {
        fetchAsset: vi.fn().mockResolvedValue(asset),
        parseClient: {} as never,
      },
    );
    expect(document.html).toBe(html);
    expect(document.markdown).toBe("");
    expect(document.publicationDate).toBe(asset.publicationDate);
  });

  it("rejects a parser manifest whose input checksum differs from the fetched asset", async () => {
    const asset = docxAsset();
    const parseClient = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        parserVersion: "test",
        pipelineVersion: "b".repeat(64),
        inputChecksum: "e".repeat(64),
        markdownChecksum: "f".repeat(64),
        canonicalMediaType: "text/markdown",
        sectionCount: 0,
        statistics: {
          textLength: 0,
          headingCount: 0,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-08T00:00:00+00:00",
      }),
      deleteParseJob: vi.fn().mockResolvedValue({}),
    };
    await expect(
      acquireAssetDocument(
        {
          url: asset.sourceUrl,
          allowedHosts: ["ppid.example"],
          workspaceKey: "e".repeat(64),
          signal: new AbortController().signal,
        },
        {
          fetchAsset: vi.fn().mockResolvedValue(asset),
          parseClient,
        },
      ),
    ).rejects.toMatchObject({ code: "INPUT_CHECKSUM_MISMATCH" });
  });
});
