import { describe, expect, it, vi } from "vitest";
import { ingestCandidate } from "@/lib/web-scraping/candidate";

const ids = {
  institutionId: "00000000-0000-4000-8000-000000000001",
  runId: "00000000-0000-4000-8000-000000000002",
  revisionId: "00000000-0000-4000-8000-000000000003",
};

describe("candidate ingestion", () => {
  it("waits for processing in a run workspace without serving activation", async () => {
    const states = ["pending", "processing", "processed"];
    const client = {
      getReadiness: vi.fn(async () => ({ pipelineHash: "d".repeat(64) })),
      uploadDocument: vi.fn(async () => ({ status: "pending" })),
      getDocument: vi.fn(async () => ({
        status: states.shift() ?? "processed",
        failure: null,
      })),
    };
    const result = await ingestCandidate({
      ...ids,
      workspaceSecret: Buffer.alloc(32, 7).toString("base64"),
      bytes: new TextEncoder().encode("# FAQ"),
      mediaType: "text/markdown",
      client: client as never,
      signal: AbortSignal.timeout(5_000),
      pollMilliseconds: 0,
    });
    expect(result).toMatchObject({
      pipelineHash: "d".repeat(64),
      state: "processed",
    });
    expect(client.uploadDocument).toHaveBeenCalledOnce();
  });
});
