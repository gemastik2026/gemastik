import { describe, expect, it, vi } from "vitest";
import { expireCandidates } from "@/lib/web-scraping/retention";

const NOW = "2026-07-25T12:00:00.000Z";

type ExpiredItem = {
  id: string;
  institutionId: string;
  itemId: string;
  candidateWorkspaceKey: string;
  candidateDocumentKey: string;
  originalStorageKey: string;
  normalizedStorageKey: string;
  derivativeStorageKey: string | null;
  pipelineHash: string;
  state: string;
  resultState: string;
};

function item(overrides: Partial<ExpiredItem> = {}): ExpiredItem {
  return {
    id: "rev-1",
    institutionId: "inst-1",
    itemId: "item-1",
    candidateWorkspaceKey: "ws-key-1",
    candidateDocumentKey: "doc-key-1",
    originalStorageKey: "orig/key",
    normalizedStorageKey: "norm/key",
    derivativeStorageKey: null,
    pipelineHash: "pipeline-hash",
    state: "ready_for_review",
    resultState: "needs_review",
    ...overrides,
  };
}

function retentionPorts() {
  return {
    claimExpired: vi
      .fn<(now: string, limit: number) => Promise<ExpiredItem[]>>()
      .mockResolvedValue([item()]),
    deleteCandidate: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    deleteStorageObject: vi.fn<(key: string) => Promise<void>>().mockResolvedValue(undefined),
    markExpired: vi
      .fn<(input: { revisionId: string }) => Promise<void>>()
      .mockResolvedValue(undefined),
  };
}

describe("expireCandidates", () => {
  it("expires ready_for_review candidates past their expiry timestamp", async () => {
    const ports = retentionPorts();

    const count = await expireCandidates(NOW, 100, ports);

    expect(count).toBe(1);
    expect(ports.claimExpired).toHaveBeenCalledWith(NOW, 100);
    expect(ports.deleteCandidate).toHaveBeenCalledOnce();
    expect(ports.markExpired).toHaveBeenCalledWith(
      expect.objectContaining({ revisionId: "rev-1" }),
    );
  });

  it("preserves original storage and does not delete serving documents", async () => {
    const ports = retentionPorts();

    await expireCandidates(NOW, 100, ports);

    expect(ports.deleteStorageObject).toHaveBeenCalledWith("norm/key");
    expect(ports.deleteStorageObject).not.toHaveBeenCalledWith("orig/key");
  });

  it("deletes derivative storage when present", async () => {
    const ports = retentionPorts();
    ports.claimExpired = vi
      .fn<(now: string, limit: number) => Promise<ExpiredItem[]>>()
      .mockResolvedValue([
        item({
          id: "rev-2",
          itemId: "item-2",
          candidateWorkspaceKey: "ws-key-2",
          candidateDocumentKey: "doc-key-2",
          originalStorageKey: "orig/key-2",
          normalizedStorageKey: "norm/key-2",
          derivativeStorageKey: "deriv/key-2",
          pipelineHash: "pipeline-hash-2",
        }),
      ]);

    await expireCandidates(NOW, 100, ports);

    expect(ports.deleteStorageObject).toHaveBeenCalledWith("deriv/key-2");
    expect(ports.deleteCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ revisionId: "rev-2" }) }),
    );
  });

  it("never expires an indexed result's normalized artifact or isolated document", async () => {
    const ports = retentionPorts();
    ports.claimExpired = vi
      .fn<(now: string, limit: number) => Promise<ExpiredItem[]>>()
      .mockResolvedValue([
        item({
          id: "rev-indexed",
          state: "kept",
          resultState: "indexed",
          normalizedStorageKey: "norm/indexed.md",
        }),
      ]);

    const count = await expireCandidates(NOW, 100, ports);

    expect(count).toBe(0);
    expect(ports.deleteStorageObject).not.toHaveBeenCalled();
    expect(ports.deleteCandidate).not.toHaveBeenCalled();
    expect(ports.markExpired).not.toHaveBeenCalled();
  });
});
