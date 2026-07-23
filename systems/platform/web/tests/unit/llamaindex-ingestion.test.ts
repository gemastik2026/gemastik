import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const mockInsert = vi.fn(() => ({ error: null }));
  const mockUpdateEq = vi.fn(() => Promise.resolve({ error: null }));
  const mockUpdate = vi.fn(() => ({ eq: mockUpdateEq }));
  const mockSelectChain = { eq: vi.fn(() => ({ maybeSingle: vi.fn() })) };
  const mockSelect = vi.fn(() => mockSelectChain);
  const mockFrom = vi.fn(() => ({ insert: mockInsert, update: mockUpdate, select: mockSelect }));

  const run = vi.fn(() => Promise.resolve([
    { id_: "node-1", getEmbedding: () => Array.from({ length: 768 }, () => 0.5), text: "chunk one" },
    { id_: "node-2", getEmbedding: () => Array.from({ length: 768 }, () => 0.6), text: "chunk two" },
  ]));

  class SentenceSplitterMock {
    constructor(_opts: unknown) { void _opts; }
    transform = (nodes: unknown[]) => nodes;
  }
  class PipelineMock {
    constructor(_opts: { transformations: unknown[] }) { void _opts; }
    run = run;
  }
  class DocumentMock {
    id_: string; text: string; metadata: Record<string, unknown>;
    constructor(opts: { id_: string; text: string; metadata: Record<string, unknown> }) { this.id_ = opts.id_; this.text = opts.text; this.metadata = opts.metadata; }
  }

  return { mockFrom, mockInsert, mockUpdate, mockUpdateEq, run, PipelineMock, DocumentMock, SentenceSplitterMock };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ from: mocks.mockFrom }),
}));

vi.mock("@/lib/llamaindex/model", () => ({
  createLlamaIndexModels: () => ({ embedModel: { getTextEmbedding: vi.fn() } }),
}));

vi.mock("@/lib/llamaindex/vector-store", () => ({
  createVectorStore: () => ({ add: vi.fn() }),
}));

vi.mock("llamaindex", () => ({
  Document: mocks.DocumentMock,
  IngestionPipeline: mocks.PipelineMock,
  SentenceSplitter: mocks.SentenceSplitterMock,
}));

import { computePipelineHash, ingestKnowledgeRevision } from "@/lib/llamaindex/ingestion";

describe("computePipelineHash", () => {
  it("returns a deterministic 64-character hex string", () => {
    const hash = computePipelineHash();
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(computePipelineHash()).toBe(hash);
  });
});

describe("ingestKnowledgeRevision", () => {
  it("inserts batch, runs pipeline, updates batch, and returns result", async () => {
    const result = await ingestKnowledgeRevision({
      revisionId: "rev-1",
      institutionId: "inst-1",
      agentId: "agent-1",
      agentVersionId: "av-1",
      skillId: null,
      sourceId: "src-1",
      sourceTitle: "Test Source",
      extracted: { text: "Some content to ingest.", location: { title: "Test Source" } },
    });

    expect(result.batchId).toBeDefined();
    expect(result.nodeCount).toBe(2);
    expect(result.pipelineHash).toBe(computePipelineHash());
    expect(mocks.mockInsert).toHaveBeenCalled();
    expect(mocks.mockUpdate).toHaveBeenCalledWith({ node_count: 2, status: "validated" });
    expect(mocks.mockUpdateEq).toHaveBeenCalledWith("id", expect.any(String));
  });

  it("throws on empty ingestion result", async () => {
    mocks.run.mockResolvedValueOnce([]);

    await expect(ingestKnowledgeRevision({
      revisionId: "rev-2",
      institutionId: "inst-1",
      agentId: "agent-1",
      agentVersionId: "av-1",
      skillId: null,
      sourceId: "src-1",
      sourceTitle: "Test Source",
      extracted: { text: "empty", location: {} },
    })).rejects.toThrow("EMPTY_INGESTION");
  });

  it("throws on embedding dimension mismatch", async () => {
    mocks.run.mockResolvedValueOnce([
      { id_: "bad-node", getEmbedding: () => Array.from({ length: 512 }, () => 0.5), text: "bad" },
    ]);

    await expect(ingestKnowledgeRevision({
      revisionId: "rev-3",
      institutionId: "inst-1",
      agentId: "agent-1",
      agentVersionId: "av-1",
      skillId: null,
      sourceId: "src-1",
      sourceTitle: "Test Source",
      extracted: { text: "bad embedding", location: {} },
    })).rejects.toThrow("EMBEDDING_DIMENSION");
  });

  it("throws on batch insert error", async () => {
    mocks.mockInsert.mockReturnValueOnce({ error: new Error("DB error") } as unknown as { error: null });

    await expect(ingestKnowledgeRevision({
      revisionId: "rev-4",
      institutionId: "inst-1",
      agentId: "agent-1",
      agentVersionId: "av-1",
      skillId: null,
      sourceId: "src-1",
      sourceTitle: "Test Source",
      extracted: { text: "error", location: {} },
    })).rejects.toThrow("DB error");
  });
});
