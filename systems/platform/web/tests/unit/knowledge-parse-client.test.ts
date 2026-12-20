import { describe, expect, it, vi } from "vitest";
import { LightRagParseClient } from "@/lib/knowledge/parse-client";

describe("LightRagParseClient", () => {
  const config = {
    baseUrl: "http://test",
    token: "test-token",
    signingSecret: Buffer.alloc(32, 9).toString("base64"),
    timeoutMs: 5000,
  };

  it("creates parse job with multipart form", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () =>
        Promise.resolve(
          new TextEncoder().encode(
            JSON.stringify({
              apiVersion: "1",
              parseJobKey: "c".repeat(64),
              status: "queued",
              replayed: false,
              failure: null,
            }),
          ).buffer,
        ),
    });
    const client = new LightRagParseClient(config, fetcher);
    const result = await client.createParseJob(
      "w".repeat(64),
      {
        parseJobKey: "c".repeat(64),
        filename: "test.pdf",
        mediaType: "application/pdf",
        inputChecksum: "a".repeat(64),
      },
      new Uint8Array([1, 2, 3]),
      "idem-1",
    );
    expect(result.status).toBe("queued");
    expect(fetcher).toHaveBeenCalledOnce();
    const call = fetcher.mock.calls[0];
    if (!call) throw new Error("Missing call");
    expect(call[1].method).toBe("POST");
    expect(call[1].body).toBeInstanceOf(Uint8Array);
  });

  it("gets parse job status", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () =>
        Promise.resolve(
          new TextEncoder().encode(
            JSON.stringify({
              apiVersion: "1",
              parseJobKey: "c".repeat(64),
              status: "completed",
              replayed: false,
              failure: null,
            }),
          ).buffer,
        ),
    });
    const client = new LightRagParseClient(config, fetcher);
    const result = await client.getParseJob("w".repeat(64), "c".repeat(64));
    expect(result.status).toBe("completed");
  });

  it("downloads markdown artifact", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode("# Markdown").buffer),
    });
    const client = new LightRagParseClient(config, fetcher);
    const result = await client.downloadParseArtifact("w".repeat(64), "c".repeat(64), "markdown");
    expect(new TextDecoder().decode(result)).toBe("# Markdown");
  });

  it("rejects non-ok response with ADAPTER_ERROR", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: () => Promise.resolve("bad request"),
    });
    const client = new LightRagParseClient(config, fetcher);
    await expect(client.getParseJob("w".repeat(64), "c".repeat(64))).rejects.toMatchObject({
      code: "ADAPTER_ERROR",
      status: 400,
    });
  });

  it("includes idempotency key on create", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () =>
        Promise.resolve(
          new TextEncoder().encode(
            JSON.stringify({
              apiVersion: "1",
              parseJobKey: "c".repeat(64),
              status: "queued",
              replayed: false,
              failure: null,
            }),
          ).buffer,
        ),
    });
    const client = new LightRagParseClient(config, fetcher);
    await client.createParseJob(
      "w".repeat(64),
      {
        parseJobKey: "c".repeat(64),
        filename: "test.pdf",
        mediaType: "application/pdf",
        inputChecksum: "a".repeat(64),
      },
      new Uint8Array([1, 2, 3]),
      "my-idem-key",
    );
    const headers = requiredValue(fetcher.mock.calls[0])[1].headers;
    expect(headers["Idempotency-Key"]).toBe("my-idem-key");
  });

  it("keeps the create request body stable for an idempotent retry", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () =>
        Promise.resolve(
          new TextEncoder().encode(
            JSON.stringify({
              apiVersion: "1",
              parseJobKey: "c".repeat(64),
              status: "queued",
              replayed: false,
              failure: null,
            }),
          ).buffer,
        ),
    });
    const client = new LightRagParseClient(config, fetcher);
    const metadata = {
      parseJobKey: "c".repeat(64),
      filename: "test.pdf",
      mediaType: "application/pdf" as const,
      inputChecksum: "a".repeat(64),
    };
    const bytes = new Uint8Array([1, 2, 3]);

    await client.createParseJob("w".repeat(64), metadata, bytes, "idem-1");
    await client.createParseJob("w".repeat(64), metadata, bytes, "idem-1");

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(Array.from(requiredValue(fetcher.mock.calls[0])[1].body as Uint8Array)).toEqual(
      Array.from(requiredValue(fetcher.mock.calls[1])[1].body as Uint8Array),
    );
    expect(requiredValue(fetcher.mock.calls[0])[1].headers["content-type"]).toBe(
      requiredValue(fetcher.mock.calls[1])[1].headers["content-type"],
    );
  });

  it("fetches manifest", async () => {
    const manifest = {
      apiVersion: "1",
      parseJobKey: "c".repeat(64),
      parserVersion: "1.0.0",
      pipelineVersion: "d".repeat(64),
      inputChecksum: "e".repeat(64),
      markdownChecksum: "f".repeat(64),
      canonicalMediaType: "application/pdf",
      sectionCount: 5,
      statistics: {
        textLength: 1000,
        headingCount: 3,
        tableCount: 0,
        formulaCount: 0,
        visualDescriptionCount: 0,
      },
      artifacts: { markdown: "markdown", derivative: null },
      warnings: [],
      expiresAt: "2026-01-01T00:00:00Z",
    };
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode(JSON.stringify(manifest)).buffer),
    });
    const client = new LightRagParseClient(config, fetcher);
    const result = await client.getParseManifest("w".repeat(64), "c".repeat(64));
    expect(result.parserVersion).toBe("1.0.0");
    expect(result.artifacts.markdown).toBe("markdown");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
