import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_MODEL: "qwen3:14b",
    OLLAMA_EMBEDDING_MODEL: "nomic-embed-text",
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    SUPABASE_SECRET_KEY: "a".repeat(40),
    APP_URL: "http://localhost:3000",
    GOV_AGENT_INSTITUTION_SLUG: "test",
    GOV_AGENT_AGENT_NAME: "test",
    GOV_AGENT_VAULT_KEY: Buffer.from("a".repeat(32)).toString("base64"),
    GOV_AGENT_COOKIE_HASH_KEY: Buffer.from("a".repeat(32)).toString("base64"),
  }),
}));

vi.mock("server-only", () => ({}));

vi.mock("@llamaindex/ollama", () => {
  class MockOllama {
    complete = vi.fn();
    constructor() {}
  }
  class MockEmbed {
    getTextEmbedding = vi.fn().mockResolvedValue(Array.from({ length: 768 }, (_, i) => (i + 1) / 768));
    constructor() {}
  }
  return { Ollama: MockOllama, OllamaEmbedding: MockEmbed };
});

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({ rpc }),
}));

import type { RetrievalInput } from "@/lib/llamaindex/retrieval";

function makeInput(overrides?: Partial<RetrievalInput>): RetrievalInput {
  return {
    query: "Apa SOP PPID?",
    institutionId: "inst-1",
    agentId: "agent-1",
    agentVersionId: "ver-1",
    skillId: "skill-1",
    sourceIds: ["src-1", "src-2"],
    revisionIds: ["rev-1", "rev-2"],
    ingestionBatchIds: ["batch-1"],
    ...overrides,
  };
}

function makeRow(overrides?: Record<string, unknown>) {
  return {
    id: "node-1",
    content: "Evidence content",
    metadata: {
      institution_id: "inst-1",
      agent_version_id: "ver-1",
      source_id: "src-1",
      revision_id: "rev-1",
      source_title: "SOP PPID",
      document_location: { section: "Permohonan" },
      publication_status: "published",
      ingestion_batch_id: "batch-1",
      ...overrides,
    },
    similarity: 0.92,
  };
}

describe("retrievePublishedKnowledge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpc.mockReset();
  });

  it("returns empty result when no ingestion batch IDs are provided", async () => {
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");
    const result = await retrievePublishedKnowledge(makeInput({ ingestionBatchIds: [] }));
    expect(result).toEqual({ nodes: [], citations: [] });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("builds filters containing every required scope dimension", async () => {
    rpc.mockResolvedValueOnce({ data: [makeRow()], error: null });
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");
    await retrievePublishedKnowledge(makeInput());

    expect(rpc).toHaveBeenCalledTimes(1);
    const callArgs = rpc.mock.calls[0];
    expect(callArgs[0]).toBe("match_documents");
    const filter = callArgs[1].filter;
    expect(filter).toMatchObject({
      institution_id: "inst-1",
      agent_version_id: "ver-1",
      ingestion_batch_id: "batch-1",
      publication_status: "published",
    });
  });

  it("rejects a forged node whose scope does not match input", async () => {
    rpc.mockResolvedValueOnce({
      data: [makeRow({ institution_id: "different-inst" })],
      error: null,
    });
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");
    await expect(
      retrievePublishedKnowledge(makeInput()),
    ).rejects.toMatchObject({ code: "SCOPE_VIOLATION" });
  });

  it("rejects a node with inactive source", async () => {
    rpc.mockResolvedValueOnce({
      data: [makeRow({ source_id: "src-not-allowed" })],
      error: null,
    });
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");
    await expect(
      retrievePublishedKnowledge(makeInput()),
    ).rejects.toMatchObject({ code: "SCOPE_VIOLATION" });
  });

  it("builds citations with only sourceId, title, and location", async () => {
    rpc.mockResolvedValueOnce({ data: [makeRow()], error: null });
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");
    const result = await retrievePublishedKnowledge(makeInput());

    expect(result.citations).toHaveLength(1);
    const citation = result.citations[0];
    expect(Object.keys(citation).sort()).toEqual(["location", "sourceId", "title"]);
    expect(citation.sourceId).toBe("src-1");
    expect(citation.title).toBe("SOP PPID");
    expect(citation.location).toEqual({ section: "Permohonan" });
  });

  it("aborts on signal abort and returns timeout error", async () => {
    rpc.mockImplementationOnce(
      () =>
        new Promise(() => {
          /* never resolves */
        }),
    );
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");

    const controller = new AbortController();
    const promise = retrievePublishedKnowledge(makeInput({ signal: controller.signal }));
    controller.abort(new Error("RETRIEVAL_TIMEOUT"));

    await expect(promise).rejects.toMatchObject({ code: "RETRIEVAL_TIMEOUT" });
  });

  it("deduplicates and keeps top six nodes by score", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: `node-${i}`,
      content: `Content ${i}`,
      metadata: {
        institution_id: "inst-1",
        agent_version_id: "ver-1",
        source_id: "src-1",
        revision_id: "rev-1",
        source_title: "SOP PPID",
        document_location: {},
        publication_status: "published",
        ingestion_batch_id: "batch-1",
      },
      similarity: 1.0 - i * 0.05,
    }));
    rpc.mockImplementation(() => Promise.resolve({ data: rows, error: null }));
    const { retrievePublishedKnowledge } = await import("@/lib/llamaindex/retrieval");
    const result = await retrievePublishedKnowledge(makeInput());

    expect(result.nodes).toHaveLength(6);
    expect(result.nodes[0].score).toBeGreaterThanOrEqual(result.nodes[5].score);
  });
});
