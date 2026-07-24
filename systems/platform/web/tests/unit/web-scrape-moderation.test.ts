import { describe, expect, it, vi } from "vitest";
import { promoteCandidate } from "@/lib/web-scraping/moderation";

const IDS = {
  institution: "00000000-0000-4000-8000-000000000001",
  source: "00000000-0000-4000-8000-000000000003",
  revision: "00000000-0000-4000-8000-000000000004",
  agent: "00000000-0000-4000-8000-000000000002",
  job: "00000000-0000-4000-8000-000000000010",
  candidateRevision: "00000000-0000-4000-8000-000000000020",
};

const RAW_CHECKSUM = "133091d4a00fb0b1738764b26274c52180f71bd239f561e2e576c66f69f93a0e";

const baseCandidate: import("@/lib/web-scraping/types").CandidateArtifact = {
  originalStorageKey: "orig/key",
  normalizedStorageKey: "norm/key",
  derivativeStorageKey: null,
  mediaType: "text/markdown",
  rawChecksum: RAW_CHECKSUM,
  normalizedChecksum: "d".repeat(64),
  byteSize: 13,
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
    ...overrides,
  };
}

describe("promoteCandidate", () => {
  it("follows prepare → indexRevision → complete-keep on success", async () => {
    const trace: string[] = [];
    const ports = {
      prepare: vi.fn(async () => {
        trace.push("prepare");
        return { sourceId: IDS.source, revisionId: IDS.revision, jobId: IDS.job };
      }),
      getObject: vi.fn(async () => ({
        body: new TextEncoder().encode("# Test content"),
        contentType: "text/markdown",
      })),
      getDerivative: vi.fn(async () => {
        throw new Error("no derivative");
      }),
      indexRevision: vi.fn(async () => {
        trace.push("indexRevision");
        return [{ id: "mapping-1", workspaceKey: "a".repeat(64), documentKey: "b".repeat(64), contentChecksum: "c".repeat(64), pipelineHash: "d".repeat(64) }];
      }),
      completeKeep: vi.fn(async () => { trace.push("completeKeep"); }),
    };

    const result = await promoteCandidate(promotionInput(), ports, new AbortController().signal);

    expect(result).toEqual({ sourceId: IDS.source, revisionId: IDS.revision });
    expect(trace).toEqual(["prepare", "indexRevision", "completeKeep"]);
    expect(ports.prepare).toHaveBeenCalledOnce();
    expect(ports.indexRevision).toHaveBeenCalledOnce();
    expect(ports.completeKeep).toHaveBeenCalledOnce();
  });

  it("does not call completeKeep when indexRevision fails, preserving previous serving revision", async () => {
    const ports = {
      prepare: vi.fn(async () => ({ sourceId: IDS.source, revisionId: IDS.revision, jobId: IDS.job })),
      getObject: vi.fn(async () => ({
        body: new TextEncoder().encode("# Test content"),
        contentType: "text/markdown",
      })),
      getDerivative: vi.fn(async () => { throw new Error("no derivative"); }),
      indexRevision: vi.fn(async () => { throw Object.assign(new Error("PROBE_FAILED"), { code: "PROBE_FAILED" }); }),
      completeKeep: vi.fn(async () => undefined),
    };

    await expect(promoteCandidate(promotionInput(), ports, new AbortController().signal))
      .rejects.toThrow("PROBE_FAILED");

    expect(ports.completeKeep).not.toHaveBeenCalled();
  });
});
