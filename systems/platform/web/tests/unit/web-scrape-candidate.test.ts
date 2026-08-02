import { describe, expect, it, vi } from "vitest";
import { ingestCandidate } from "@/lib/web-scraping/candidate";
import {
  deriveScrapeIndexDocumentKey,
  deriveScrapeIndexWorkspaceKey,
  deriveWorkspaceKey,
} from "@/lib/lightrag/keys";

const ids = {
  institutionId: "00000000-0000-4000-8000-000000000001",
  jobId: "00000000-0000-4000-8000-000000000002",
  resultId: "00000000-0000-4000-8000-000000000003",
  agentId: "00000000-0000-4000-8000-000000000004",
};

const SECRET = Buffer.alloc(32, 7).toString("base64");

describe("candidate ingestion", () => {
  it("waits for processing in an isolated scrape-index workspace without serving activation", async () => {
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
      workspaceSecret: SECRET,
      institutionId: ids.institutionId,
      jobId: ids.jobId,
      resultId: ids.resultId,
      bytes: new TextEncoder().encode("# FAQ"),
      mediaType: "text/markdown",
      client: client as never,
      signal: AbortSignal.timeout(5_000),
      pollMilliseconds: 0,
    });
    const expectedWorkspace = deriveScrapeIndexWorkspaceKey({
      secret: SECRET,
      institutionId: ids.institutionId,
      jobId: ids.jobId,
    });
    const expectedDocument = deriveScrapeIndexDocumentKey({
      secret: SECRET,
      institutionId: ids.institutionId,
      jobId: ids.jobId,
      resultId: ids.resultId,
    });
    expect(result).toMatchObject({
      pipelineHash: "d".repeat(64),
      state: "processed",
      workspaceKey: expectedWorkspace,
      documentKey: expectedDocument,
    });
    expect(client.uploadDocument).toHaveBeenCalledWith(
      expectedWorkspace,
      expect.objectContaining({ documentKey: expectedDocument }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(client.uploadDocument).toHaveBeenCalledOnce();
  });

  it("derives isolated index keys that never equal serving workspace keys", () => {
    const isolated = deriveScrapeIndexWorkspaceKey({
      secret: SECRET,
      institutionId: ids.institutionId,
      jobId: ids.jobId,
    });
    const serving = deriveWorkspaceKey({
      secret: SECRET,
      institutionId: ids.institutionId,
      agentId: ids.agentId,
    });
    expect(isolated).not.toBe(serving);
    expect(isolated).toMatch(/^[a-f0-9]{64}$/);
    const documentKey = deriveScrapeIndexDocumentKey({
      secret: SECRET,
      institutionId: ids.institutionId,
      jobId: ids.jobId,
      resultId: ids.resultId,
    });
    expect(documentKey).toMatch(/^[a-f0-9]{64}$/);
    expect(documentKey).not.toBe(isolated);
  });
});
