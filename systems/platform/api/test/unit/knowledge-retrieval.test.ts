import { describe, expect, it, vi } from "vitest";
import { KnowledgeRetrievalService } from "../../src/knowledge/knowledge-retrieval.service";
import type { AdapterStreamEvent } from "../../src/lightrag/lightrag.contracts";

const SPACE_ID = "10000000-0000-4000-8000-000000000001";
const GENERATION_ID = "20000000-0000-4000-8000-000000000001";
const SOURCE_ID = "40000000-0000-4000-8000-000000000001";
const REVISION_ID = "60000000-0000-4000-8000-000000000001";
const DOCUMENT_KEY = "e".repeat(64);

function configService() {
  return {
    getOrThrow: () => ({
      LIGHTRAG_ADAPTER_URL: "http://lightrag.local",
      LIGHTRAG_SERVICE_TOKEN: "token",
      LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 1).toString("base64"),
      LIGHTRAG_WORKSPACE_SECRET: undefined,
      LIGHTRAG_QUERY_TIMEOUT_MS: 5_000,
      LIGHTRAG_LEASE_TTL_SECONDS: 60,
      LIGHTRAG_READ_LEASE_RENEW_MS: 60_000,
    }),
  };
}

function fakeDataSource() {
  const released: string[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("ensure_knowledge_space_generation")) return [{}];
    if (sql.includes("acquire_knowledge_read_leases")) {
      return [
        {
          lease_id: "30000000-0000-4000-8000-000000000001",
          knowledge_space_id: SPACE_ID,
          generation_id: GENERATION_ID,
          workspace_key: "a".repeat(64),
        },
      ];
    }
    if (sql.includes("from public.knowledge_generation_documents")) {
      return [
        {
          generation_id: GENERATION_ID,
          source_id: SOURCE_ID,
          revision_id: REVISION_ID,
          document_key: DOCUMENT_KEY,
          title: "Dokumen Resmi",
          kind: "text",
          source_url: "https://example.test/dokumen",
        },
      ];
    }
    if (sql.includes("release_knowledge_read_leases")) {
      released.push(...((params?.[0] as string[] | undefined) ?? []));
      return [];
    }
    return [];
  });
  return {
    released,
    dataSource: {
      query,
      transaction: async (work: (manager: { query: typeof query }) => Promise<unknown>) =>
        work({ query }),
    },
  };
}

function fakeClient(events: AdapterStreamEvent[]) {
  return {
    async *queryStream() {
      for (const event of events) yield event;
    },
  };
}

function service(events: AdapterStreamEvent[]) {
  const { dataSource, released } = fakeDataSource();
  const client = fakeClient(events);
  return {
    released,
    service: new KnowledgeRetrievalService(
      dataSource as never,
      client as never,
      configService() as never,
    ),
  };
}

describe("KnowledgeRetrievalService", () => {
  it("streams a cited answer only after validating every document key", async () => {
    const tokens: string[] = [];
    const citations: Array<Record<string, unknown>> = [];
    const { service: retrieval, released } = service([
      {
        version: 1,
        type: "references",
        references: [{ referenceId: "1", documentKey: DOCUMENT_KEY }],
      },
      { version: 1, type: "token", delta: "Jawaban resmi." },
      { version: 1, type: "done", finishReason: "stop" },
    ]);

    const result = await retrieval.answer({
      knowledgeSpaceIds: [SPACE_ID],
      query: "Apa itu layanan?",
      correlationId: "70000000-0000-4000-8000-000000000001",
      signal: new AbortController().signal,
      onToken: (delta) => tokens.push(delta),
      onCitation: (citation) => citations.push(citation),
    });

    expect(result.text).toBe("Jawaban resmi.");
    expect(tokens).toEqual(["Jawaban resmi."]);
    expect(citations).toEqual([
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
    expect(released).toEqual(["30000000-0000-4000-8000-000000000001"]);
  });

  it("rejects a reference outside the leased generation manifest", async () => {
    const { service: retrieval } = service([
      {
        version: 1,
        type: "references",
        references: [{ referenceId: "1", documentKey: "f".repeat(64) }],
      },
      { version: 1, type: "token", delta: "Bocor." },
      { version: 1, type: "done", finishReason: "stop" },
    ]);

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [SPACE_ID],
        query: "Apa itu layanan?",
        correlationId: "70000000-0000-4000-8000-000000000002",
        signal: new AbortController().signal,
        onToken: () => undefined,
        onCitation: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "SCOPE_VIOLATION" });
  });

  it("reports no evidence when LightRAG finishes without references", async () => {
    const { service: retrieval } = service([
      { version: 1, type: "references", references: [] },
      { version: 1, type: "done", finishReason: "no_evidence" },
    ]);

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [SPACE_ID],
        query: "Tidak ada",
        correlationId: "70000000-0000-4000-8000-000000000003",
        signal: new AbortController().signal,
        onToken: () => undefined,
        onCitation: () => undefined,
      }),
    ).rejects.toMatchObject({ code: "RETRIEVAL_EMPTY" });
  });
});
