import { describe, expect, it } from "vitest";
import {
  parseJobMetadataSchema,
  parseJobResponseSchema,
  parseManifestSchema,
} from "@/lib/knowledge/parse-contracts";
import { adapterMediaTypeSchema } from "@/lib/lightrag/contracts";

describe("parse job metadata schema", () => {
  it("accepts valid metadata", () => {
    const data = {
      parseJobKey: "c".repeat(64),
      filename: "laporan.pdf",
      mediaType: "application/pdf",
      inputChecksum: "a".repeat(64),
    };
    expect(parseJobMetadataSchema.parse(data)).toEqual(data);
  });

  it("rejects additional properties", () => {
    expect(() =>
      parseJobMetadataSchema.parse({
        parseJobKey: "c".repeat(64),
        filename: "laporan.pdf",
        mediaType: "application/pdf",
        inputChecksum: "a".repeat(64),
        extra: true,
      }),
    ).toThrow();
  });
});

describe("parse job response schema", () => {
  it("accepts queued response", () => {
    const data = {
      apiVersion: "1",
      parseJobKey: "c".repeat(64),
      status: "queued",
      replayed: false,
      failure: null,
    };
    expect(parseJobResponseSchema.parse(data)).toEqual(data);
  });

  it("accepts failed response with error code", () => {
    const data = {
      apiVersion: "1",
      parseJobKey: "c".repeat(64),
      status: "failed",
      replayed: false,
      failure: { code: "UNSUPPORTED_MEDIA_TYPE", retryable: false },
    };
    expect(parseJobResponseSchema.parse(data)).toEqual(data);
  });

  it("rejects unknown failure codes", () => {
    expect(() =>
      parseJobResponseSchema.parse({
        apiVersion: "1",
        parseJobKey: "c".repeat(64),
        status: "failed",
        replayed: false,
        failure: { code: "UNKNOWN_CODE", retryable: false },
      }),
    ).toThrow();
  });
});

describe("parse manifest schema", () => {
  it("accepts a valid manifest", () => {
    const data = {
      apiVersion: "1",
      parseJobKey: "c".repeat(64),
      parserVersion: "mineru-local",
      pipelineVersion: "d".repeat(64),
      inputChecksum: "a".repeat(64),
      markdownChecksum: "b".repeat(64),
      canonicalMediaType: "application/pdf",
      sectionCount: 2,
      statistics: {
        textLength: 120,
        headingCount: 2,
        tableCount: 1,
        formulaCount: 0,
        visualDescriptionCount: 1,
      },
      artifacts: { markdown: "markdown", derivative: null },
      warnings: [],
      expiresAt: "2026-07-28T00:00:00+00:00",
    };
    expect(parseManifestSchema.parse(data)).toEqual(data);
  });

  it("rejects extra properties", () => {
    expect(() =>
      parseManifestSchema.parse({
        apiVersion: "1",
        parseJobKey: "c".repeat(64),
        parserVersion: "mineru-local",
        pipelineVersion: "d".repeat(64),
        inputChecksum: "a".repeat(64),
        markdownChecksum: "b".repeat(64),
        canonicalMediaType: "application/pdf",
        sectionCount: 2,
        statistics: {
          textLength: 120,
          headingCount: 2,
          tableCount: 1,
          formulaCount: 0,
          visualDescriptionCount: 1,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-07-28T00:00:00+00:00",
        extra: "field",
      }),
    ).toThrow();
  });

  it("rejects OOXML canonical media types", () => {
    for (const type of adapterMediaTypeSchema.options) {
      if (
        [
          "application/pdf",
          "text/plain",
          "text/markdown",
          "text/x-markdown",
          "text/html",
          "image/png",
          "image/jpeg",
          "image/webp",
        ].includes(type)
      )
        continue;
      expect(() =>
        parseManifestSchema.parse({
          apiVersion: "1",
          parseJobKey: "c".repeat(64),
          parserVersion: "mineru-local",
          pipelineVersion: "d".repeat(64),
          inputChecksum: "a".repeat(64),
          markdownChecksum: "b".repeat(64),
          canonicalMediaType: type,
          sectionCount: 2,
          statistics: {
            textLength: 120,
            headingCount: 2,
            tableCount: 1,
            formulaCount: 0,
            visualDescriptionCount: 1,
          },
          artifacts: { markdown: "markdown", derivative: null },
          warnings: [],
          expiresAt: "2026-07-28T00:00:00+00:00",
        }),
      ).toThrow();
    }
  });
});
