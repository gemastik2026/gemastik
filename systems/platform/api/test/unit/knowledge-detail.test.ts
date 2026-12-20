import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/common/errors";
import { KnowledgeService, type KnowledgeScope } from "../../src/knowledge/knowledge.service";

const SOURCE_ID = "40000000-0000-4000-8000-000000000011";
const SPACE_ID = "50000000-0000-4000-8000-000000000001";
const INSTITUTION_ID = "60000000-0000-4000-8000-000000000001";
const REVISION_ID = "70000000-0000-4000-8000-000000000001";

const platformScope: KnowledgeScope = {
  actorId: "80000000-0000-4000-8000-000000000001",
  portal: "platform",
  institutionId: null,
  institutionSlug: null,
};

const workspaceScope: KnowledgeScope = {
  ...platformScope,
  portal: "workspace",
  institutionId: INSTITUTION_ID,
  institutionSlug: "acme",
};

type Rows = Record<string, unknown[]>;

function sourceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SOURCE_ID,
    title: "Dokumen",
    kind: "file",
    status: "awaiting_review",
    updated_at: "2026-08-02T00:00:00Z",
    mime_type: "application/pdf",
    byte_size: "1024",
    source_url: null,
    is_active: true,
    last_error: null,
    edit_version: 1,
    latest_revision_id: null,
    active_revision_id: null,
    indexed_revision_id: null,
    publication_action: null,
    publication_failure_code: null,
    content_text: null,
    knowledge_space_id: SPACE_ID,
    owner_scope: "platform",
    institution_id: null,
    ...overrides,
  };
}

function createService(rows: Rows, readText = () => Promise.resolve(null as string | null)) {
  const query = vi.fn((sql: string, _params?: unknown[]) => {
    try {
      if (sql.includes("from public.knowledge_spaces")) return Promise.resolve([{ id: SPACE_ID }]);
      for (const [table, values] of Object.entries(rows)) {
        if (sql.includes(`from public.${table}`)) return Promise.resolve(values);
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
  const getObjectBytes = vi.fn(async (_bucket: string, key: string) => {
    const text = await readText();
    return Buffer.from(text ?? `content:${key}`, "utf8");
  });
  const service = new KnowledgeService(
    { query } as never,
    {
      buckets: { knowledge: "knowledge-files" },
      getObjectBytes,
    } as never,
  );
  return { service, query, getObjectBytes };
}

describe("KnowledgeService.detail", () => {
  it("returns an unindexed source with a parser preview instead of not found", async () => {
    const { service } = createService(
      {
        "knowledge_sources s": [sourceRow()],
        knowledge_parse_drafts: [
          {
            id: "90000000-0000-4000-8000-000000000001",
            review_status: "awaiting_review",
            version: 1,
            parser_markdown_path: `platform/${SOURCE_ID}/parser.md`,
            edited_markdown_path: null,
            final_markdown_path: null,
            final_markdown_checksum: null,
            error_code: null,
            error_message: null,
          },
        ],
        web_scrape_item_revisions: [],
        knowledge_publication_jobs: [],
      },
      () => Promise.resolve("# Hasil parser\n\nIsi dokumen."),
    );

    const detail = await service.detail(platformScope, SOURCE_ID);

    expect(detail).toMatchObject({
      id: SOURCE_ID,
      status: "awaiting_review",
      indexedRevisionId: null,
      activeRevisionId: null,
      availableAction: null,
      reviewAvailable: true,
      preview: { mediaType: "text/markdown", text: "# Hasil parser\n\nIsi dokumen." },
    });
  });

  it("uses the indexed artifact and exposes Publish when the artifact exists", async () => {
    const { service, getObjectBytes } = createService({
      "knowledge_sources s": [
        sourceRow({
          kind: "text",
          status: "ready",
          indexed_revision_id: REVISION_ID,
          latest_revision_id: REVISION_ID,
        }),
      ],
      knowledge_source_revisions: [
        { content_checksum: "cafe1234", created_at: "2026-08-01T00:00:00Z" },
      ],
      knowledge_indexed_documents: [
        {
          artifact_bucket: "knowledge-files",
          artifact_storage_key: `platform/${SOURCE_ID}/indexed.md`,
          artifact_media_type: "text/markdown",
          artifact_checksum: "cafe1234",
          created_at: "2026-08-01T00:00:00Z",
        },
      ],
      knowledge_parse_drafts: [],
      web_scrape_item_revisions: [],
      knowledge_publication_jobs: [],
    });

    const detail = await service.detail(platformScope, SOURCE_ID);

    expect(getObjectBytes).toHaveBeenCalledWith(
      "knowledge-files",
      `platform/${SOURCE_ID}/indexed.md`,
    );
    expect(detail).toMatchObject({
      publicationState: "unpublished",
      indexedRevisionId: REVISION_ID,
      availableAction: "publish",
      checksum: "cafe1234",
      indexedAt: "2026-08-01T00:00:00Z",
    });
    expect(detail.preview.text).toContain(`content:platform/${SOURCE_ID}/indexed.md`);
  });

  it("scopes workspace detail to the institution Space", async () => {
    const { service, query } = createService({
      "knowledge_sources s": [
        sourceRow({ owner_scope: "institution", institution_id: INSTITUTION_ID }),
      ],
      knowledge_parse_drafts: [],
      web_scrape_item_revisions: [],
      knowledge_publication_jobs: [],
    });

    await service.detail(workspaceScope, SOURCE_ID);

    const sourceQuery = query.mock.calls.find(([sql]) =>
      sql.includes("from public.knowledge_sources s"),
    );
    expect(sourceQuery?.[1]).toEqual([SOURCE_ID, SPACE_ID]);
  });

  it("scopes workspace original downloads to the institution Space", async () => {
    const query = vi.fn((sql: string, _params?: unknown[]) => {
      try {
        if (sql.includes("from public.knowledge_sources")) {
          return Promise.resolve([
            {
              id: SOURCE_ID,
              title: "Dokumen",
              mime_type: "application/pdf",
              storage_path: `${INSTITUTION_ID}/${SOURCE_ID}/original/dokumen.pdf`,
            },
          ]);
        }
        if (sql.includes("from public.knowledge_spaces"))
          return Promise.resolve([{ id: SPACE_ID }]);
        return Promise.resolve([]);
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    });
    const service = new KnowledgeService(
      { query } as never,
      {
        buckets: { knowledge: "knowledge-files" },
        getObjectBytes: vi.fn(() => Promise.resolve(Buffer.from("content", "utf8"))),
      } as never,
    );

    const original = await service.original(workspaceScope, SOURCE_ID);

    expect(original.bytes.toString("utf8")).toBe("content");
    const sourceQuery = query.mock.calls.find(([sql]) =>
      sql.includes("from public.knowledge_sources"),
    );
    expect(sourceQuery?.[0]).toContain("owner_scope = 'institution'");
    expect(sourceQuery?.[0]).toContain("institution_id = $2");
    expect(sourceQuery?.[1]).toEqual([SOURCE_ID, INSTITUTION_ID]);
  });

  it("scopes workspace batches to the institution Space", async () => {
    const { service, query } = createService({
      knowledge_upload_batches: [],
    });

    await expect(service.batchDetail(workspaceScope, REVISION_ID)).rejects.toMatchObject({
      status: 404,
      code: "KNOWLEDGE_BATCH_NOT_FOUND",
    });
    const batchQuery = query.mock.calls.find(([sql]) =>
      sql.includes("from public.knowledge_upload_batches"),
    );
    expect(batchQuery?.[0]).toContain("b.knowledge_space_id = $2");
    expect(batchQuery?.[1]).toEqual([REVISION_ID, SPACE_ID]);
  });

  it("lets Platform download an original owned by an institution", async () => {
    const { service, query } = createService({
      knowledge_sources: [
        {
          id: SOURCE_ID,
          title: "Dokumen",
          mime_type: "application/pdf",
          storage_path: `${INSTITUTION_ID}/${SOURCE_ID}/original/dokumen.pdf`,
        },
      ],
    });

    const original = await service.original(platformScope, SOURCE_ID);

    expect(original.mimeType).toBe("application/pdf");
    expect(original.bytes.toString("utf8")).toContain("original/dokumen.pdf");
    const sourceQuery = query.mock.calls.find(([sql]) =>
      sql.includes("from public.knowledge_sources"),
    );
    expect(sourceQuery?.[1]).toEqual([SOURCE_ID]);
  });

  it("uses the detail scope for Platform publication actions on institution sources", async () => {
    const query = vi.fn((sql: string, _params?: unknown[]) => {
      try {
        if (sql.includes("select id from public.knowledge_sources"))
          return Promise.resolve([{ id: SOURCE_ID }]);
        if (sql.includes("select edit_version")) return Promise.resolve([{ edit_version: 2 }]);
        if (sql.includes("request_knowledge_publication"))
          return Promise.resolve([{ result: { ok: true } }]);
        return Promise.resolve([]);
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    });
    const service = new KnowledgeService({ query } as never, {} as never);

    await service.publish({
      scope: platformScope,
      sourceId: SOURCE_ID,
      idempotencyKey: "90000000-0000-4000-8000-000000000001",
    });

    const sourceLookup = query.mock.calls.find(([sql]) =>
      sql.includes("select id from public.knowledge_sources"),
    );
    expect(sourceLookup?.[0]).not.toContain("institution_id = $2");
    expect(sourceLookup?.[1]).toEqual([SOURCE_ID]);
  });

  it("keeps workspace publication actions inside the institution scope", async () => {
    const query = vi.fn((sql: string, _params?: unknown[]) => {
      try {
        if (sql.includes("select id from public.knowledge_sources"))
          return Promise.resolve([{ id: SOURCE_ID }]);
        if (sql.includes("select edit_version")) return Promise.resolve([{ edit_version: 2 }]);
        if (sql.includes("request_knowledge_publication"))
          return Promise.resolve([{ result: { ok: true } }]);
        return Promise.resolve([]);
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    });
    const service = new KnowledgeService({ query } as never, {} as never);

    await service.publish({
      scope: workspaceScope,
      sourceId: SOURCE_ID,
      idempotencyKey: "90000000-0000-4000-8000-000000000002",
    });

    const sourceLookup = query.mock.calls.find(([sql]) =>
      sql.includes("select id from public.knowledge_sources"),
    );
    expect(sourceLookup?.[1]).toEqual([SOURCE_ID, INSTITUTION_ID]);
  });

  it("returns 404 for invalid ids without querying the database", async () => {
    const { service, query } = createService({});

    const error = await service.detail(platformScope, "not-a-uuid").then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it("returns 404 when the source is missing or outside the workspace scope", async () => {
    const { service } = createService({ "knowledge_sources s": [] });

    await expect(service.detail(workspaceScope, SOURCE_ID)).rejects.toMatchObject({
      status: 404,
      code: "KNOWLEDGE_SOURCE_NOT_FOUND",
    });
  });
});
