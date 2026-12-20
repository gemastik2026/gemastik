import { describe, expect, it } from "vitest";
import { LightRagClient } from "@/lib/lightrag/client";
import { mockFetch, requireUint8Array, requiredValue } from "../helpers/http";

const key = "a".repeat(64);

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("LightRAG parse-job sequence", () => {
  it("creates, polls, reads the manifest, and downloads bounded markdown", async () => {
    const markdown = new TextEncoder().encode("# Parsed");
    const fetcher = mockFetch(() => Promise.reject(new Error("Respons tidak diharapkan")))
      .mockResolvedValueOnce(
        json({
          apiVersion: "1",
          parseJobKey: key,
          status: "queued",
          replayed: false,
          failure: null,
        }),
      )
      .mockResolvedValueOnce(
        json({
          apiVersion: "1",
          parseJobKey: key,
          status: "parsing",
          replayed: false,
          failure: null,
        }),
      )
      .mockResolvedValueOnce(
        json({
          apiVersion: "1",
          parseJobKey: key,
          status: "completed",
          replayed: false,
          failure: null,
        }),
      )
      .mockResolvedValueOnce(
        json({
          apiVersion: "1",
          parseJobKey: key,
          parserVersion: "parser-1",
          pipelineVersion: "b".repeat(64),
          inputChecksum: "c".repeat(64),
          markdownChecksum: "d".repeat(64),
          canonicalMediaType: "text/plain",
          sectionCount: 1,
          statistics: {
            textLength: 8,
            headingCount: 1,
            tableCount: 0,
            formulaCount: 0,
            visualDescriptionCount: 0,
          },
          artifacts: { markdown: "markdown", derivative: null },
          warnings: [],
          expiresAt: "2026-08-01T00:00:00+00:00",
        }),
      )
      .mockResolvedValueOnce(
        new Response(markdown, {
          status: 200,
          headers: { "content-type": "text/markdown" },
        }),
      );
    const client = new LightRagClient(
      {
        baseUrl: "http://adapter",
        token: "token",
        signingSecret: Buffer.alloc(32, 7).toString("base64"),
        timeoutMs: 10_000,
      },
      fetcher,
    );

    const body = new TextEncoder().encode("input");
    const metadata = {
      parseJobKey: key,
      filename: "input.txt",
      mediaType: "text/plain" as const,
      inputChecksum: "c".repeat(64),
    };
    expect((await client.createParseJob("w".repeat(64), metadata, body, "idem")).status).toBe(
      "queued",
    );
    expect((await client.getParseJob("w".repeat(64), key)).status).toBe("parsing");
    expect((await client.getParseJob("w".repeat(64), key)).status).toBe("completed");
    expect((await client.getParseManifest("w".repeat(64), key)).parserVersion).toBe("parser-1");
    const downloadedMarkdown = await client.downloadParseMarkdown("w".repeat(64), key);
    expect(Array.from(downloadedMarkdown)).toEqual(Array.from(markdown));
    expect(fetcher).toHaveBeenCalledTimes(5);
    const [, init] = requiredValue(fetcher.mock.calls[0]);
    expect(new TextDecoder().decode(requireUint8Array(requiredValue(init).body))).toContain(
      "input.txt",
    );
  });
});
