import { describe, expect, it, vi } from "vitest";
import {
  cleanupSourceStorageObjects,
  cleanupSupersededSourceFiles,
  sanitizeKnowledgeHtml,
  getKnowledgeSources,
  getKnowledgeItemDetail,
  getKnowledgeIntakeQueue,
} from "@/lib/knowledge/service";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";

const { createAdminSupabaseMock, apiServerRequestMock } = vi.hoisted(() => ({
  createAdminSupabaseMock: vi.fn(),
  apiServerRequestMock: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest: apiServerRequestMock }));

type Row = Record<string, unknown>;
type Recorded = { table: string; col: string; op: string; value: unknown };

function mockSupabase(
  tables: Record<string, Row | Row[] | null>,
  storageDownload: (
    path: string,
  ) => Promise<{ data: Blob | null; error: Error | null }> = async () => ({
    data: null,
    error: null,
  }),
) {
  const filters: Recorded[] = [];
  const limits: Array<{ table: string; limit: number }> = [];
  const download = vi.fn(storageDownload);
  createAdminSupabaseMock.mockReturnValue({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: (col: string, value: unknown) => {
          filters.push({ table, col, op: "eq", value });
          return chain;
        },
        not: (col: string, op: string, value: unknown) => {
          filters.push({ table, col, op: `not.${op}`, value });
          return chain;
        },
        is: (col: string, value: null) => {
          filters.push({ table, col, op: "is", value });
          return chain;
        },
        in: (col: string, value: unknown) => {
          filters.push({ table, col, op: "in", value });
          return chain;
        },
        order: () => chain,
        limit: (n: number) => {
          limits.push({ table, limit: n });
          return chain;
        },
        maybeSingle: () =>
          Promise.resolve({ data: (tables[table] ?? null) as Row | null, error: null }),
        then: (onfulfilled: (value: { data: Row[] | null; error: null }) => unknown) =>
          Promise.resolve({ data: (tables[table] ?? []) as Row[] | null, error: null }).then(
            onfulfilled,
          ),
      };
      return chain;
    },
    storage: {
      from: () => ({ download }),
    },
  });
  return { filters, limits, download };
}

const institutionId = "00000000-0000-4000-8000-000000000010";
const spaceId = "20000000-0000-4000-8000-000000000010";
const sourceId = "00000000-0000-4000-8000-000000000011";
const revisionId = "00000000-0000-4000-8000-000000000014";

const spaceRow = {
  id: spaceId,
  owner_scope: "institution",
  institution_id: institutionId,
};
const institutionRow = {
  id: institutionId,
  slug: "acme",
  name: "Acme",
  status: "active",
};

function baseSourceRow(overrides: Row = {}): Row {
  return {
    id: sourceId,
    title: "Dokumen",
    kind: "text",
    status: "ready",
    updated_at: "2026-08-02T00:00:00Z",
    knowledge_space_id: spaceId,
    is_active: true,
    edit_version: 1,
    ...overrides,
  };
}

describe("cleanupSourceStorageObjects", () => {
  describe("sanitizeKnowledgeHtml", () => {
    it("strips script, iframe, and img tags", () => {
      const html = '<script>alert(1)</script><iframe src="x"></iframe><img src="x"><h1>Safe</h1>';
      expect(sanitizeKnowledgeHtml(html)).toBe("<h1>Safe</h1>");
    });

    it("preserves allowed structural tags with no attributes", () => {
      const html =
        "<article><section><h1>Title</h1><p>Content</p><table><tr><td>Cell</td></tr></table></section></article>";
      const result = sanitizeKnowledgeHtml(html);
      expect(result).toContain("<h1>");
      expect(result).toContain("<p>");
      expect(result).toContain("<table>");
      expect(result).not.toContain("class=");
    });

    it("discards unknown tags entirely", () => {
      expect(sanitizeKnowledgeHtml("<custom>text</custom><p>ok</p>")).toBe("text<p>ok</p>");
    });
  });

  it("exhaustively removes every object under a source prefix except its current path", async () => {
    const list = vi.fn(async (prefix: string, options: { offset: number }) => {
      if (prefix === "institution/source" && options.offset === 0) {
        return {
          data: [
            { name: "current.pdf", id: "current" },
            { name: "old.pdf", id: "old" },
            { name: "nested", id: null },
          ],
          error: null,
        };
      }
      if (prefix === "institution/source" && options.offset === 3) return { data: [], error: null };
      if (prefix === "institution/source/nested" && options.offset === 0)
        return { data: [{ name: "older.txt", id: "older" }], error: null };
      if (prefix === "institution/source/nested" && options.offset === 1)
        return { data: [], error: null };
      throw new Error(`unexpected list ${prefix}/${options.offset}`);
    });
    const remove = vi.fn().mockResolvedValue({ error: null });

    await cleanupSourceStorageObjects({
      prefix: "institution/source",
      currentStoragePath: "institution/source/current.pdf",
      storage: { list, remove },
    });

    expect(remove).toHaveBeenCalledWith([
      "institution/source/old.pdf",
      "institution/source/nested/older.txt",
    ]);
    expect(list).toHaveBeenCalledWith("institution/source", { limit: 1000, offset: 3 });
  });
});

describe("cleanupSupersededSourceFiles", () => {
  const sourceId = "00000000-0000-4000-8000-0000000000aa";
  const spaceId = "20000000-0000-4000-8000-0000000000aa";
  const institutionId = "00000000-0000-4000-8000-000000000010";
  const activatedRevisionId = "00000000-0000-4000-8000-0000000000bb";

  it("cleans obsolete objects under the Space owner prefix and preserves current and indexed paths", async () => {
    const list = vi.fn(async (prefix: string, options: { offset: number }) => {
      if (prefix === `${institutionId}/${sourceId}` && options.offset === 0) {
        return {
          data: [
            { name: "old.pdf", id: "old" },
            { name: "original", id: null },
            { name: "indexed", id: null },
            { name: "revisions", id: null },
          ],
          error: null,
        };
      }
      if (prefix === `${institutionId}/${sourceId}` && options.offset === 4)
        return { data: [], error: null };
      if (prefix === `${institutionId}/${sourceId}/original` && options.offset === 0)
        return { data: [{ name: "current.pdf", id: "current" }], error: null };
      if (prefix === `${institutionId}/${sourceId}/original` && options.offset === 1)
        return { data: [], error: null };
      if (prefix === `${institutionId}/${sourceId}/indexed` && options.offset === 0)
        return { data: [{ name: "artifact.md", id: "artifact" }], error: null };
      if (prefix === `${institutionId}/${sourceId}/indexed` && options.offset === 1)
        return { data: [], error: null };
      if (prefix === `${institutionId}/${sourceId}/revisions` && options.offset === 0)
        return { data: [{ name: "revision.md", id: "revision" }], error: null };
      if (prefix === `${institutionId}/${sourceId}/revisions` && options.offset === 1)
        return { data: [], error: null };
      throw new Error(`unexpected list ${prefix}/${options.offset}`);
    });
    const remove = vi.fn().mockResolvedValue({ error: null });

    createAdminSupabaseMock.mockReturnValue({
      from: (table: string) => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          not: () => chain,
          maybeSingle: async () => {
            if (table === "knowledge_sources") {
              return {
                data: {
                  storage_path: `${institutionId}/${sourceId}/original/current.pdf`,
                  kind: "file",
                  knowledge_space_id: spaceId,
                },
                error: null,
              };
            }
            if (table === "knowledge_spaces") {
              return {
                data: { id: spaceId, owner_scope: "institution", institution_id: institutionId },
                error: null,
              };
            }
            if (table === "institutions") {
              return {
                data: { id: institutionId, slug: "acme", name: "Acme", status: "active" },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (
            resolve: (value: { data: Array<Record<string, unknown>>; error: null }) => unknown,
          ) =>
            Promise.resolve({
              data:
                table === "knowledge_indexed_documents"
                  ? [{ artifact_storage_key: `${institutionId}/${sourceId}/indexed/artifact.md` }]
                  : [
                      {
                        content_storage_path: `${institutionId}/${sourceId}/revisions/revision.md`,
                      },
                    ],
              error: null,
            }).then(resolve),
        };
        return chain;
      },
      storage: {
        from: () => ({ list, remove }),
      },
    });

    await cleanupSupersededSourceFiles({ sourceId, activatedRevisionId });

    expect(list).toHaveBeenCalledWith(`${institutionId}/${sourceId}`, { limit: 1000, offset: 0 });
    expect(list).toHaveBeenCalledWith(`${institutionId}/${sourceId}/indexed`, {
      limit: 1000,
      offset: 0,
    });
    expect(remove).toHaveBeenCalledWith([`${institutionId}/${sourceId}/old.pdf`]);
  });
});

describe("getKnowledgeSources collection boundary", () => {
  it("filters the Space collection to items that have completed isolated indexing", async () => {
    const filters: Array<{ col: string; op: string; value: unknown }> = [];
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (col: string, value: unknown) => {
        filters.push({ col, op: "eq", value });
        return chain;
      },
      not: (col: string, op: string, value: unknown) => {
        filters.push({ col, op: `not.${op}`, value });
        return chain;
      },
      order: () => chain,
      then: (resolve: (value: { data: Array<Record<string, string>>; error: null }) => unknown) =>
        Promise.resolve({
          data: [
            {
              id: "1",
              title: "x",
              kind: "text",
              status: "ready",
              updated_at: "2026-08-02T00:00:00Z",
              knowledge_space_id: "browser-supplied",
            },
          ],
          error: null,
        }).then(resolve),
    };
    createAdminSupabaseMock.mockReturnValue({ from: () => chain });

    const items = await getKnowledgeSources(spaceId);
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty("institutionId");
    expect(filters).toContainEqual({ col: "knowledge_space_id", op: "eq", value: spaceId });
    expect(filters).toContainEqual({ col: "indexed_revision_id", op: "not.is", value: null });
  });
});

describe("getKnowledgeItemDetail", () => {
  it("exposes a scraped item with job/result provenance, URLs, checksum, timestamps, and the complete Markdown preview", async () => {
    const longExcerpt = "x".repeat(2_000);
    mockSupabase({
      knowledge_sources: baseSourceRow({
        kind: "web",
        indexed_revision_id: revisionId,
        active_revision_id: revisionId,
        publication_action: null,
        publication_failure_code: null,
      }),
      knowledge_spaces: spaceRow,
      institutions: institutionRow,
      knowledge_source_revisions: {
        content_checksum: "cafe1234",
        created_at: "2026-08-01T00:00:00Z",
      },
      knowledge_indexed_documents: {
        artifact_media_type: "text/markdown",
        artifact_checksum: "cafe1234",
      },
      web_scrape_item_revisions: {
        id: "00000000-0000-4000-8000-000000000013",
        job_id: "00000000-0000-4000-8000-000000000012",
        canonical_url: "https://example.go.id/laporan",
        final_url: "https://example.go.id/laporan#final",
        markdown_excerpt: longExcerpt,
        media_type: "text/markdown",
      },
      knowledge_publication_jobs: null,
    });

    const view = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    );
    expect(view).toMatchObject({
      id: sourceId,
      title: "Dokumen",
      kind: "web",
      publicationState: "published",
      availableAction: "unpublish",
      pendingAction: null,
      indexedRevisionId: revisionId,
      activeRevisionId: revisionId,
      checksum: "cafe1234",
      indexedAt: "2026-08-01T00:00:00Z",
      updatedAt: "2026-08-02T00:00:00Z",
      sourceJob: {
        id: "00000000-0000-4000-8000-000000000012",
        href: "/workspace/acme/knowledge/web-scraping/jobs/00000000-0000-4000-8000-000000000012",
      },
      sourceResultId: "00000000-0000-4000-8000-000000000013",
      canonicalUrl: "https://example.go.id/laporan",
      finalUrl: "https://example.go.id/laporan#final",
      publicationFailure: null,
    });
    expect(view.preview.text).toHaveLength(longExcerpt.length);
    expect(view.preview.text).toBe(longExcerpt);
    expect(view.preview.mediaType).toBe("text/markdown");
  });

  it("reports a stable failed publication with its stored summary", async () => {
    mockSupabase({
      knowledge_sources: baseSourceRow({
        kind: "text",
        active_revision_id: null,
        publication_action: null,
        publication_failure_code: "PUBLISH_FAILED",
        content_text: "Isi dokumen.",
      }),
      knowledge_spaces: spaceRow,
      institutions: institutionRow,
      knowledge_source_revisions: {
        content_checksum: "cafe1234",
        created_at: "2026-08-01T00:00:00Z",
      },
      knowledge_indexed_documents: {
        artifact_media_type: "text/plain",
        artifact_checksum: "cafe1234",
      },
      web_scrape_item_revisions: null,
      knowledge_publication_jobs: {
        failure_code: "PUBLISH_FAILED",
        failure_summary: "Publikasi dibatalkan.",
      },
    });

    const view = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    );
    expect(view.publicationState).toBe("unpublished");
    expect(view.availableAction).toBe("publish");
    expect(view.publicationFailure).toEqual({
      code: "PUBLISH_FAILED",
      summary: "Publikasi dibatalkan.",
    });
    expect(view.sourceJob).toBeNull();
    expect(view.canonicalUrl).toBeNull();
    expect(view.finalUrl).toBeNull();
    expect(view.preview).toEqual({ mediaType: "text/plain", text: "Isi dokumen." });
  });

  it("makes a terminal Unpublish failure retryable instead of leaving the action stuck", async () => {
    mockSupabase({
      knowledge_sources: baseSourceRow({
        active_revision_id: revisionId,
        publication_action: "unpublish",
        publication_failure_code: null,
      }),
      knowledge_spaces: spaceRow,
      institutions: institutionRow,
      knowledge_source_revisions: {
        content_checksum: "cafe1234",
        created_at: "2026-08-01T00:00:00Z",
      },
      knowledge_indexed_documents: {
        artifact_media_type: "text/plain",
        artifact_checksum: "cafe1234",
      },
      web_scrape_item_revisions: null,
      knowledge_publication_jobs: {
        status: "failed",
        failure_code: "DEPENDENCY_UNAVAILABLE",
        failure_summary: "LightRAG tidak tersedia.",
      },
    });

    const view = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    );

    expect(view).toMatchObject({
      publicationState: "published",
      availableAction: "unpublish",
      pendingAction: null,
      publicationFailure: { code: "DEPENDENCY_UNAVAILABLE", summary: "LightRAG tidak tersedia." },
    });
  });

  it("loads enriched Markdown from the indexed artifact for a file item", async () => {
    const enriched = "# Hasil visual\n\n> Visual: diagram alur PPID dari kiri ke kanan.";
    const { download } = mockSupabase(
      {
        knowledge_sources: baseSourceRow({
          kind: "file",
          content_text: null,
          indexed_revision_id: revisionId,
          active_revision_id: revisionId,
          publication_action: null,
          publication_failure_code: null,
        }),
        knowledge_spaces: spaceRow,
        institutions: institutionRow,
        knowledge_source_revisions: {
          content_checksum: "cafe1234",
          created_at: "2026-08-01T00:00:00Z",
        },
        knowledge_indexed_documents: {
          artifact_bucket: "knowledge-files",
          artifact_storage_key: "institution/source/indexed/revision/enriched.md",
          artifact_media_type: "text/markdown",
          artifact_checksum: "cafe1234",
        },
        web_scrape_item_revisions: null,
        knowledge_publication_jobs: null,
      },
      async (path) => {
        expect(path).toBe("institution/source/indexed/revision/enriched.md");
        return { data: new Blob([enriched], { type: "text/markdown" }), error: null };
      },
    );

    const view = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    );

    expect(view.preview).toEqual({ mediaType: "text/markdown", text: enriched });
    expect(download).toHaveBeenCalledOnce();
  });

  it("keeps the complete visual description in an enriched Markdown preview", async () => {
    const enriched = `${"Teks hasil OCR ".repeat(100)}\n\n## Deskripsi visual\n\nAnalisis visual lengkap yang harus tetap terlihat sampai akhir.`;
    mockSupabase(
      {
        knowledge_sources: baseSourceRow({
          kind: "file",
          content_text: null,
          indexed_revision_id: revisionId,
          active_revision_id: revisionId,
          publication_action: null,
          publication_failure_code: null,
        }),
        knowledge_spaces: spaceRow,
        institutions: institutionRow,
        knowledge_source_revisions: {
          content_checksum: "cafe1234",
          created_at: "2026-08-01T00:00:00Z",
        },
        knowledge_indexed_documents: {
          artifact_bucket: "knowledge-files",
          artifact_storage_key: "institution/source/indexed/revision/enriched.md",
          artifact_media_type: "text/markdown",
          artifact_checksum: "cafe1234",
        },
        web_scrape_item_revisions: null,
        knowledge_publication_jobs: null,
      },
      async () => ({ data: new Blob([enriched], { type: "text/markdown" }), error: null }),
    );

    const view = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    );

    expect(view.preview.text).toBe(enriched);
    expect(view.preview.text).toContain(
      "Analisis visual lengkap yang harus tetap terlihat sampai akhir.",
    );
  });

  it("does not decode a binary indexed artifact as a text preview", async () => {
    mockSupabase(
      {
        knowledge_sources: baseSourceRow({
          kind: "file",
          content_text: null,
          indexed_revision_id: revisionId,
          active_revision_id: revisionId,
          publication_action: null,
          publication_failure_code: null,
        }),
        knowledge_spaces: spaceRow,
        institutions: institutionRow,
        knowledge_source_revisions: {
          content_checksum: "cafe1234",
          created_at: "2026-08-01T00:00:00Z",
        },
        knowledge_indexed_documents: {
          artifact_bucket: "knowledge-files",
          artifact_storage_key: "institution/source/indexed/revision/original.png",
          artifact_media_type: "image/png",
          artifact_checksum: "cafe1234",
        },
        web_scrape_item_revisions: null,
        knowledge_publication_jobs: null,
      },
      async () => ({
        data: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
        error: null,
      }),
    );

    const view = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    );

    expect(view.preview.text).toBe("");
  });

  it("rejects detail for sources that are not part of the item collection", async () => {
    mockSupabase({
      knowledge_sources: null,
      knowledge_spaces: null,
      institutions: null,
      knowledge_source_revisions: null,
      knowledge_indexed_documents: null,
      web_scrape_item_revisions: null,
      knowledge_publication_jobs: null,
    });
    await expect(
      getKnowledgeItemDetail(
        createSystemKnowledgeContext({
          actorId: institutionId,
          institutionId,
          institutionSlug: "acme",
        }),
        sourceId,
      ),
    ).rejects.toThrow("Sumber tidak ditemukan.");
  });

  it("rejects detail for a source in a foreign Space", async () => {
    mockSupabase({
      knowledge_sources: baseSourceRow({
        knowledge_space_id: "20000000-0000-4000-8000-0000000000ff",
      }),
      knowledge_spaces: {
        id: "20000000-0000-4000-8000-0000000000ff",
        owner_scope: "platform",
        institution_id: null,
      },
      institutions: null,
      knowledge_source_revisions: null,
      knowledge_indexed_documents: null,
      web_scrape_item_revisions: null,
      knowledge_publication_jobs: null,
    });
    await expect(
      getKnowledgeItemDetail(
        createSystemKnowledgeContext({
          actorId: institutionId,
          institutionId,
          institutionSlug: "acme",
        }),
        sourceId,
      ),
    ).rejects.toThrow("Sumber tidak ditemukan.");
  });
});

describe("getKnowledgeIntakeQueue", () => {
  it("loads the bounded pre-index queue from the workspace API and adds review links", async () => {
    apiServerRequestMock.mockResolvedValue({
      status: 200,
      ok: true,
      error: null,
      data: {
        items: [
          {
            id: "i1",
            title: "Draft A",
            kind: "file",
            status: "awaiting_review",
            updated_at: "2026-08-02T00:00:00Z",
          },
          {
            id: "i2",
            title: "Draft B",
            kind: "text",
            status: "indexing",
            updated_at: "2026-08-02T00:01:00Z",
          },
        ],
      },
    });

    const queue = await getKnowledgeIntakeQueue(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
    );
    expect(queue).toEqual([
      {
        id: "i1",
        title: "Draft A",
        kind: "file",
        processingState: "Menunggu review",
        reviewHref: "/workspace/acme/knowledge/i1/review",
        updatedAt: "2026-08-02T00:00:00Z",
      },
      {
        id: "i2",
        title: "Draft B",
        kind: "text",
        processingState: "Mengindeks",
        reviewHref: null,
        updatedAt: "2026-08-02T00:01:00Z",
      },
    ]);
    expect(apiServerRequestMock).toHaveBeenCalledWith("/api/workspaces/acme/knowledge/intake?");
  });
});
