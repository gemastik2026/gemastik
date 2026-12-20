import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { KnowledgeWorkerService } from "../../src/workers/knowledge-worker.service";

const SPACE_ID = "10000000-0000-4000-8000-000000000001";
const SOURCE_ID = "40000000-0000-4000-8000-000000000001";
const REVISION_ID = "60000000-0000-4000-8000-000000000001";
const JOB_ID = "70000000-0000-4000-8000-000000000001";
const markdown = Buffer.from("# Judul\n\nFakta unik: ALPHA-2026.\n", "utf8");
const checksum = createHash("sha256").update(markdown).digest("hex");

function service() {
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    try {
      if (sql.includes("claim_knowledge_job")) {
        return Promise.resolve([
          {
            id: JOB_ID,
            knowledge_space_id: SPACE_ID,
            source_id: SOURCE_ID,
            revision_id: REVISION_ID,
            draft_id: null,
            operation: "index_revision",
            mapping_id: null,
          },
        ]);
      }
      if (sql.includes("from public.knowledge_sources")) {
        return Promise.resolve([
          {
            id: SOURCE_ID,
            knowledge_space_id: SPACE_ID,
            kind: "text",
            title: "Dokumen",
            storage_path: null,
            content_text: "lama",
            source_url: null,
            mime_type: "text/markdown",
            is_active: true,
          },
        ]);
      }
      if (sql.includes("from public.knowledge_spaces")) {
        return Promise.resolve([{ owner_scope: "platform", institution_id: null }]);
      }
      if (sql.includes("from public.knowledge_source_revisions")) {
        return Promise.resolve([
          {
            id: REVISION_ID,
            content_storage_bucket: "knowledge-files",
            content_storage_path: `platform/${SOURCE_ID}/${REVISION_ID}.md`,
            content_checksum: checksum,
            title_snapshot: "Dokumen",
          },
        ]);
      }
      if (sql.includes("claim_knowledge_publication_job_v2")) return Promise.resolve([]);
      if (sql.includes("claim_knowledge_generation_cleanup")) return Promise.resolve([]);
      return Promise.resolve([]);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
  });
  const putObject = vi.fn(() => Promise.resolve(undefined));
  const getObjectBytes = vi.fn(() => Promise.resolve(markdown));
  const getReadiness = vi.fn(() =>
    Promise.resolve({
      status: "ready",
      pipelineHash: "a".repeat(64),
    }),
  );
  const worker = new KnowledgeWorkerService(
    { query } as never,
    {
      buckets: { knowledge: "knowledge-files", scrape: "web-scrape-files" },
      putObject,
      getObjectBytes,
    } as never,
    { getReadiness, queryStream: vi.fn() } as never,
    {
      getOrThrow: () => ({
        WORKER_ID: "test-worker",
        WORKER_LEASE_SECONDS: 90,
        LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 1).toString("base64"),
        LIGHTRAG_WORKSPACE_SECRET: undefined,
        KNOWLEDGE_GENERATION_BUILD_TIMEOUT_MS: 60_000,
        KNOWLEDGE_GENERATION_POLL_MS: 1_000,
        KNOWLEDGE_GENERATION_VERIFY_QUERY: "uji",
      }),
    } as never,
  );
  return { worker, query, putObject };
}

describe("KnowledgeWorkerService index", () => {
  it("copies the reviewed revision artifact and records it without local embeddings", async () => {
    const { worker, query, putObject } = service();

    await expect(worker.tick()).resolves.toBe(true);

    expect(putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        bucket: "knowledge-files",
        key: expect.stringContaining(`indexed/platform/${SOURCE_ID}/${REVISION_ID}/`),
        contentType: "text/markdown",
      }),
    );
    const completion = query.mock.calls.find(([sql]) =>
      sql.includes("complete_knowledge_revision_index"),
    );
    expect(completion).toBeDefined();
    expect(completion?.[1]).toEqual(
      expect.arrayContaining([
        JOB_ID,
        "test-worker",
        REVISION_ID,
        expect.any(String),
        expect.any(String),
        checksum,
      ]),
    );
    expect(query.mock.calls.some(([sql]) => sql.includes("/api/embed"))).toBe(false);
  });
});
