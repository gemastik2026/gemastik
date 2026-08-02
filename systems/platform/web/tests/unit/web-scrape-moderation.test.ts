import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { promoteCandidate, type ModerationPorts } from "@/lib/web-scraping/moderation";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  agent: "00000000-0000-4000-8000-000000000002",
  job: "00000000-0000-4000-8000-000000000010",
  candidateRevision: "00000000-0000-4000-8000-000000000020",
};

const CONTENT = "# Test content";
const CONTENT_BYTES = new TextEncoder().encode(CONTENT);
const CONTENT_CHECKSUM = createHash("sha256").update(CONTENT_BYTES).digest("hex");

const baseCandidate: import("@/lib/web-scraping/types").CandidateArtifact = {
  originalStorageKey: "orig/key",
  normalizedStorageKey: "norm/key",
  derivativeStorageKey: null,
  mediaType: "text/markdown",
  rawChecksum: "0".repeat(64),
  normalizedChecksum: CONTENT_CHECKSUM,
  byteSize: CONTENT_BYTES.byteLength,
};

function promotionInput(overrides: Partial<Parameters<typeof promoteCandidate>[0]> = {}) {
  return {
    actorId: "00000000-0000-4000-8000-000000000001",
    institutionId: IDS.institution,
    candidateRevisionId: IDS.candidateRevision,
    workerId: "worker-1",
    configTargetAgentId: IDS.agent,
    workspaceSecret: Buffer.alloc(32, 7).toString("base64"),
    artifact: baseCandidate,
    bytes: new TextEncoder().encode("# Test content"),
    mediaType: "text/markdown",
    agentIds: [IDS.agent],
    title: "https://example.go.id/berita",
    ...overrides,
  };
}

function ports(overrides: Partial<ModerationPorts> = {}): ModerationPorts {
  return {
    resolveSource: async () => ({ sourceId: IDS.source }),
    getObject: async () => ({ body: CONTENT_BYTES, contentType: "text/markdown" }),
    putSnapshot: async () => undefined,
    removeSnapshot: async () => undefined,
    prepare: async () => ({ sourceId: IDS.source, revisionId: IDS.revision, jobId: IDS.job }),
    indexRevision: async () => ({
      activated: true,
      mappings: [{
        id: "mapping-1",
        workspaceKey: "a".repeat(64),
        documentKey: "b".repeat(64),
        contentChecksum: CONTENT_CHECKSUM,
        pipelineHash: "d".repeat(64),
      }],
    }),
    completeKeep: async () => undefined,
    ...overrides,
  };
}

describe("promoteCandidate", () => {
  it("follows resolve → snapshot → prepare → indexRevision → complete-keep on success", async () => {
    const trace: string[] = [];
    const result = await promoteCandidate(promotionInput(), ports({
      resolveSource: async () => { trace.push("resolveSource"); return { sourceId: IDS.source }; },
      getObject: async () => { trace.push("getObject"); return { body: CONTENT_BYTES, contentType: "text/markdown" }; },
      putSnapshot: async () => { trace.push("putSnapshot"); },
      prepare: async () => { trace.push("prepare"); return { sourceId: IDS.source, revisionId: IDS.revision, jobId: IDS.job }; },
      indexRevision: async () => { trace.push("indexRevision"); return { activated: true, mappings: [] }; },
      completeKeep: async () => { trace.push("completeKeep"); },
    }), new AbortController().signal);

    expect(result).toEqual({ sourceId: IDS.source, revisionId: IDS.revision });
    expect(trace).toEqual(["getObject", "resolveSource", "putSnapshot", "prepare", "indexRevision", "completeKeep"]);
  });

  it("does not call completeKeep when indexRevision fails, preserving previous serving revision", async () => {
    const completeKeep = vi.fn();
    const indexRevision = vi.fn(async () => {
      throw Object.assign(new Error("PROBE_FAILED"), { code: "PROBE_FAILED" });
    });

    await expect(promoteCandidate(promotionInput(), ports({ indexRevision, completeKeep }), new AbortController().signal))
      .rejects.toThrow("PROBE_FAILED");

    expect(completeKeep).not.toHaveBeenCalled();
  });

  it("does not call completeKeep when activation is not achieved", async () => {
    const completeKeep = vi.fn();
    const result = await promoteCandidate(promotionInput(), ports({
      indexRevision: async () => ({ activated: false, mappings: [] }),
      completeKeep,
    }), new AbortController().signal);

    expect(result).toEqual({ sourceId: IDS.source, revisionId: IDS.revision });
    expect(completeKeep).not.toHaveBeenCalled();
  });
});
