import { describe, expect, it, vi } from "vitest";
import { KnowledgeRetrievalService } from "../../src/knowledge/knowledge-retrieval.service";
import type { KnowledgeSpaceDescriptor } from "../../src/knowledge/knowledge-access.service";

const SPACE_ID = "10000000-0000-4000-8000-000000000001";
const GENERATION_ID = "20000000-0000-4000-8000-000000000001";
const SOURCE_ID = "40000000-0000-4000-8000-000000000001";
const REVISION_ID = "60000000-0000-4000-8000-000000000001";
const DOCUMENT_KEY = "e".repeat(64);
const CORRELATION = "70000000-0000-4000-8000-000000000001";

const descriptor: KnowledgeSpaceDescriptor = {
  id: SPACE_ID,
  alias: "layanan",
  ownerScope: "institution",
  institutionId: "30000000-0000-4000-8000-000000000001",
  name: "Layanan",
  institution: "Layanan",
  topic: "Layanan resmi",
};

function configService(overrides: Record<string, unknown> = {}) {
  return {
    getOrThrow: () => ({
      LIGHTRAG_ADAPTER_URL: "http://lightrag.local",
      LIGHTRAG_SERVICE_TOKEN: "token",
      LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 1).toString("base64"),
      LIGHTRAG_WORKSPACE_SECRET: undefined,
      LIGHTRAG_RESPONSE_INSTRUCTIONS: "Jawab.",
      LIGHTRAG_LEASE_TTL_SECONDS: 60,
      LIGHTRAG_READ_LEASE_RENEW_MS: 600_000,
      KNOWLEDGE_MAX_ROUNDS: 3,
      KNOWLEDGE_MAX_SPACES: 5,
      KNOWLEDGE_MAX_CALLS: 12,
      KNOWLEDGE_RETRIEVAL_CONCURRENCY: 2,
      KNOWLEDGE_AI_PLANE_CONCURRENCY: 2,
      KNOWLEDGE_RETRIEVE_TOP_K: 6,
      KNOWLEDGE_RERANK_TOP_K: 4,
      KNOWLEDGE_CONTEXT_CHUNKS: 12,
      KNOWLEDGE_CONTEXT_CHAR_BUDGET: 12_000,
      KNOWLEDGE_DEADLINE_MS: 20_000,
      KNOWLEDGE_SYNTHESIS_RESERVE_MS: 2_000,
      ...overrides,
    }),
  };
}

function fakeDataSource() {
  const released: string[] = [];
  const query = vi.fn((sql: string, params?: unknown[]) => {
    try {
      if (sql.includes("ensure_knowledge_space_generation")) return Promise.resolve([{}]);
      if (sql.includes("acquire_knowledge_read_leases")) {
        return Promise.resolve([
          {
            lease_id: "30000000-0000-4000-8000-000000000001",
            knowledge_space_id: SPACE_ID,
            generation_id: GENERATION_ID,
            workspace_key: "a".repeat(64),
          },
        ]);
      }
      if (sql.includes("from public.knowledge_generation_documents")) {
        return Promise.resolve([
          {
            generation_id: GENERATION_ID,
            source_id: SOURCE_ID,
            revision_id: REVISION_ID,
            document_key: DOCUMENT_KEY,
            title: "Dokumen Resmi",
            kind: "text",
            source_url: "https://example.test/dokumen",
          },
        ]);
      }
      if (sql.includes("release_knowledge_read_leases")) {
        released.push(...((params?.[0] as string[] | undefined) ?? []));
        return Promise.resolve([]);
      }
      return Promise.resolve([]);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
  });
  return {
    released,
    dataSource: {
      query,
      transaction: (work: (manager: { query: typeof query }) => Promise<unknown>) =>
        Promise.resolve(work({ query })),
    },
  };
}

function service(client: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  const { dataSource, released } = fakeDataSource();
  return {
    released,
    retrieval: new KnowledgeRetrievalService(
      dataSource as never,
      client as never,
      {
        authorizedSpaces: vi.fn(() => Promise.resolve([descriptor])),
        authorize: vi.fn((ids: string[]) => Promise.resolve(new Set(ids))),
      } as never,
      configService(overrides) as never,
    ),
  };
}

function claimingClient(documentKey = DOCUMENT_KEY, text = "Jawaban resmi.") {
  return {
    retrieve: vi.fn(() =>
      Promise.resolve({
        apiVersion: "1" as const,
        chunks: [{ chunkId: "chunk-1", documentKey, text, rank: 0 }],
        dropped: 0,
      }),
    ),
    rerank: vi.fn(),
    plan: vi.fn(),
    synthesize: vi.fn(() =>
      Promise.resolve({
        apiVersion: "1" as const,
        sections: [
          {
            heading: "Jawaban",
            claims: [{ text: "Jawaban berdasarkan bukti.", evidenceIds: ["e1"] }],
          },
        ],
        limitations: [],
      }),
    ),
  };
}

describe("KnowledgeRetrievalService adaptive path", () => {
  it("returns structured claims and citations without streaming the final text", async () => {
    const { retrieval, released } = service(claimingClient());

    const result = await retrieval.answer({
      knowledgeSpaceIds: [SPACE_ID],
      query: "Apa itu layanan resmi?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
    });

    expect(result.status).toBe("answered");
    expect(result.sections[0]?.claims[0]?.text).toBe("Jawaban berdasarkan bukti.");
    expect(result.citations).toEqual([
      expect.objectContaining({
        sourceId: SOURCE_ID,
        referenceId: "1",
        title: "Dokumen Resmi",
        location: expect.objectContaining({
          revisionId: REVISION_ID,
          documentKey: DOCUMENT_KEY,
          type: "url",
        }),
      }),
    ]);
    expect(result.diagnostics.mode).toBe("federated_multihop");
    expect(result.diagnostics.extractiveFallback).toBe(false);
    expect(released).toEqual(["30000000-0000-4000-8000-000000000001"]);
  });

  it("rejects a foreign document key before emitting any token", async () => {
    const tokens: string[] = [];
    const { retrieval, released } = service(claimingClient("f".repeat(64)));

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [SPACE_ID],
        query: "Apa itu layanan resmi?",
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        onToken: (delta) => tokens.push(delta),
        onCitation: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "SCOPE_VIOLATION" });
    expect(tokens).toEqual([]);
    expect(released).toEqual(["30000000-0000-4000-8000-000000000001"]);
  });

  it("reports no evidence when retrieval returns no chunks", async () => {
    const client = {
      ...claimingClient(),
      retrieve: vi.fn(() =>
        Promise.resolve({
          apiVersion: "1" as const,
          chunks: [],
          dropped: 0,
        }),
      ),
    };
    const { retrieval, released } = service(client, { KNOWLEDGE_MAX_ROUNDS: 1 });

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [SPACE_ID],
        query: "Apa itu layanan resmi?",
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        onToken: () => undefined,
        onCitation: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "RETRIEVAL_EMPTY" });
    expect(released).toEqual(["30000000-0000-4000-8000-000000000001"]);
  });
});
