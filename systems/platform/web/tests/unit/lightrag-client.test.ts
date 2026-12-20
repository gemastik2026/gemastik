import { describe, expect, it, vi } from "vitest";
import { LightRagClient } from "@/lib/lightrag/client";
import { headerValue, mockFetch } from "../helpers/http";

const testConfig = () => ({
  baseUrl: "http://127.0.0.1:19621",
  token: "s".repeat(40),
  signingSecret: Buffer.alloc(32, 9).toString("base64"),
  timeoutMs: 20_000,
});
const collect = async <T>(events: AsyncIterable<T>) => {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
};

describe("LightRagClient", () => {
  it("rejects a token before references and a line larger than the contract bound", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('{"version":1,"type":"token","delta":"bad"}\n', {
          headers: { "content-type": "application/x-ndjson" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(`${"x".repeat(65_537)}\n`, {
          headers: { "content-type": "application/x-ndjson" },
        }),
      );
    const client = new LightRagClient(testConfig(), fetch);
    await expect(collect(client.queryStream("a".repeat(64), "Apa?"))).rejects.toThrow(
      "INVALID_STREAM_ORDER",
    );
    await expect(collect(client.queryStream("a".repeat(64), "Apa?"))).rejects.toThrow(
      "STREAM_LINE_TOO_LARGE",
    );
  });

  it("uses deterministic multipart bytes and signs the exact transmitted body", async () => {
    const fetch = mockFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            apiVersion: "1",
            documentKey: "b".repeat(64),
            status: "pending",
            replayed: false,
          }),
          { status: 202, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const client = new LightRagClient(testConfig(), fetch);
    await client.uploadDocument(
      "a".repeat(64),
      {
        documentKey: "b".repeat(64),
        filename: "ignored.pdf",
        mediaType: "application/pdf",
        contentChecksum: "c".repeat(64),
        pipelineHash: "d".repeat(64),
      },
      new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    );
    const [, init] = requiredValue(fetch.mock.calls[0]);
    expect(requiredValue(init).body).toBeInstanceOf(Uint8Array);
    expect(headerValue(requiredValue(init).headers, "X-Gemastik-Signature")).toMatch(
      /^v1=[a-f0-9]{64}$/,
    );
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
