import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupSourceStorageObjects,
  cleanupSupersededSourceFiles,
  sanitizeKnowledgeHtml,
  getKnowledgeSources,
  getKnowledgeItemDetail,
  getKnowledgeIntakeQueue,
  KnowledgeSourceNotFoundError,
} from "@/lib/knowledge/service";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";

const { createAdminSupabaseMock, apiServerRequestMock } = vi.hoisted(() => ({
  createAdminSupabaseMock: vi.fn(),
  apiServerRequestMock: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest: apiServerRequestMock }));

beforeEach(() => {
  apiServerRequestMock.mockReset();
  createAdminSupabaseMock.mockReset();
});

const institutionId = "00000000-0000-4000-8000-000000000010";
const spaceId = "20000000-0000-4000-8000-000000000010";
const sourceId = "00000000-0000-4000-8000-000000000011";
const revisionId = "00000000-0000-4000-8000-000000000014";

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
  it("maps the API detail including provenance, index metadata, preview, and publication state", async () => {
    apiServerRequestMock.mockResolvedValue({
      status: 200,
      ok: true,
      error: null,
      data: {
        id: sourceId,
        title: "Dokumen",
        kind: "web",
        status: "ready",
        updatedAt: "2026-08-02T00:00:00Z",
        mimeType: "text/markdown",
        byteSize: 2048,
        sourceUrl: "https://example.go.id/laporan",
        isActive: true,
        errorCode: null,
        errorMessage: null,
        editVersion: 3,
        latestRevisionId: revisionId,
        indexedRevisionId: revisionId,
        activeRevisionId: revisionId,
        publicationState: "published",
        pendingAction: null,
        indexedAt: "2026-08-01T00:00:00Z",
        checksum: "cafe1234",
        indexedDocumentAvailable: true,
        sourceJobId: "00000000-0000-4000-8000-000000000012",
        sourceResultId: "00000000-0000-4000-8000-000000000013",
        canonicalUrl: "https://example.go.id/laporan",
        finalUrl: "https://example.go.id/laporan#final",
        preview: { mediaType: "text/markdown", text: "# Ringkasan\nKonten." },
        availableAction: "unpublish",
        publicationFailure: null,
        reviewAvailable: true,
        reviewStatus: "approved",
        reviewError: null,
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

    expect(apiServerRequestMock).toHaveBeenCalledWith(
      `/api/workspaces/acme/knowledge/${sourceId}`,
    );
    expect(view).toMatchObject({
      id: sourceId,
      title: "Dokumen",
      kind: "web",
      status: "ready",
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
      reviewAvailable: true,
    });
    expect(view.preview).toEqual({ mediaType: "text/markdown", text: "# Ringkasan\nKonten." });
  });

  it("keeps an unindexed source readable and does not offer publication", async () => {
    apiServerRequestMock.mockResolvedValue({
      status: 200,
      ok: true,
      error: null,
      data: {
        id: sourceId,
        title: "Dokumen",
        kind: "file",
        status: "awaiting_review",
        updatedAt: "2026-08-02T00:00:00Z",
        mimeType: "application/pdf",
        byteSize: 1024,
        sourceUrl: null,
        isActive: true,
        errorCode: null,
        errorMessage: null,
        editVersion: 1,
        latestRevisionId: null,
        indexedRevisionId: null,
        activeRevisionId: null,
        publicationState: "unpublished",
        pendingAction: null,
        indexedAt: null,
        checksum: null,
        indexedDocumentAvailable: false,
        sourceJobId: null,
        sourceResultId: null,
        canonicalUrl: null,
        finalUrl: null,
        preview: { mediaType: "text/plain", text: "" },
        availableAction: null,
        publicationFailure: null,
        reviewAvailable: true,
        reviewStatus: "awaiting_review",
        reviewError: null,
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
      status: "awaiting_review",
      indexedRevisionId: null,
      activeRevisionId: null,
      availableAction: null,
      preview: { mediaType: "text/plain", text: "" },
      reviewAvailable: true,
    });
  });

  it("turns an invalid id into the shared not-found error", async () => {
    await expect(
      getKnowledgeItemDetail(
        createSystemKnowledgeContext({
          actorId: institutionId,
          institutionId,
          institutionSlug: "acme",
        }),
        "not-a-uuid",
      ),
    ).rejects.toBeInstanceOf(KnowledgeSourceNotFoundError);
    expect(apiServerRequestMock).not.toHaveBeenCalled();
  });

  it("turns a missing or out-of-scope source into the shared not-found error", async () => {
    apiServerRequestMock.mockResolvedValue({
      status: 404,
      ok: false,
      error: "KNOWLEDGE_SOURCE_NOT_FOUND",
      data: null,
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
    ).rejects.toBeInstanceOf(KnowledgeSourceNotFoundError);
  });

  it("surfaces an API outage instead of presenting it as not found", async () => {
    apiServerRequestMock.mockResolvedValue({
      status: 503,
      ok: false,
      error: "API_UNAVAILABLE",
      data: null,
    });

    const error = await getKnowledgeItemDetail(
      createSystemKnowledgeContext({
        actorId: institutionId,
        institutionId,
        institutionSlug: "acme",
      }),
      sourceId,
    ).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(KnowledgeSourceNotFoundError);
    expect((error as Error).message).toBe("Detail sumber pengetahuan tidak dapat dimuat.");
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
        detailHref: "/workspace/acme/knowledge/i1",
        reviewHref: "/workspace/acme/knowledge/i1/review",
        updatedAt: "2026-08-02T00:00:00Z",
      },
      {
        id: "i2",
        title: "Draft B",
        kind: "text",
        processingState: "Mengindeks",
        detailHref: "/workspace/acme/knowledge/i2",
        reviewHref: null,
        updatedAt: "2026-08-02T00:01:00Z",
      },
    ]);
    expect(apiServerRequestMock).toHaveBeenCalledWith("/api/workspaces/acme/knowledge/intake?");
  });
});
