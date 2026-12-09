import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getScrapeJobCollection,
  getScrapeJobDetail,
  loadResultArtifact,
} from "@/lib/web-scraping/queries";
import { createSystemKnowledgeContext } from "@/lib/knowledge/context";

const forbiddenProjectionColumns = [
  "request_options",
  "config_snapshot",
  "firecrawl_job_id",
  "storage_key",
  "original_storage_key",
  "normalized_storage_key",
  "candidate_workspace_key",
  "candidate_document_key",
] as const;

const institutionId = "00000000-0000-4000-8000-000000000010";
const spaceId = "00000000-0000-4000-8000-0000000000aa";
const knowledgeContext = createSystemKnowledgeContext({
  actorId: institutionId,
  institutionId,
  institutionSlug: "ppid",
});
const jobId = "00000000-0000-4000-8000-000000000011";
const resultId = "00000000-0000-4000-8000-000000000012";
const otherJobId = "00000000-0000-4000-8000-000000000099";

type Row = Record<string, unknown>;

type CallState = {
  table: string;
  columns: string;
  filters: Array<{ col: string; op: string; value: unknown }>;
  order: Array<{ col: string; ascending: boolean }>;
  limit: number | null;
  inserted: Row | null;
  mode: "maybeSingle" | "single" | "list" | "insert-single" | "insert";
};

function projectRow(row: Record<string, unknown>, columns: string): Record<string, unknown> {
  const allowed = new Set(
    columns
      .split(",")
      .map((column) => column.trim())
      .filter(Boolean),
  );
  const projected: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    if (allowed.has(key)) projected[key] = row[key];
  }
  return projected;
}

function projectData(data: unknown, columns: string): unknown {
  if (data === null || data === undefined) return data;
  if (Array.isArray(data))
    return data.map((row) => projectRow(row as Record<string, unknown>, columns));
  if (typeof data === "object") return projectRow(data as Record<string, unknown>, columns);
  return data;
}

function buildChain(
  table: string,
  handlers: Record<string, (state: CallState) => Promise<{ data: unknown; error: unknown }>>,
  calls: CallState[],
) {
  const state: CallState = {
    table,
    columns: "",
    filters: [],
    order: [],
    limit: null,
    inserted: null,
    mode: "list",
  };
  const run = async (mode: CallState["mode"]) => {
    state.mode = mode;
    calls.push({ ...state, filters: [...state.filters], order: [...state.order] });
    const handler = handlers[table] ?? (async () => ({ data: [], error: null }));
    const result = await handler(state);
    if (state.columns)
      return { data: projectData(result.data, state.columns), error: result.error };
    return result;
  };
  const chain: Record<string, unknown> = {
    select(columns: string) {
      state.columns = columns;
      return chain;
    },
    eq(col: string, value: unknown) {
      state.filters.push({ col, op: "eq", value });
      return chain;
    },
    is(col: string, value: unknown) {
      state.filters.push({ col, op: "is", value });
      return chain;
    },
    in(col: string, value: unknown) {
      state.filters.push({ col, op: "in", value });
      return chain;
    },
    not(col: string, op: string, value: unknown) {
      state.filters.push({ col, op: `not.${op}`, value });
      return chain;
    },
    ilike(col: string, value: unknown) {
      state.filters.push({ col, op: "ilike", value });
      return chain;
    },
    or(value: unknown) {
      state.filters.push({ col: "or", op: "or", value });
      return chain;
    },
    order(col: string, options: { ascending: boolean }) {
      state.order.push({ col, ascending: options.ascending });
      return chain;
    },
    limit(value: number) {
      state.limit = value;
      return chain;
    },
    maybeSingle() {
      return run("maybeSingle");
    },
    single() {
      return run("single");
    },
    insert(row: Row) {
      state.inserted = row;
      const insertChain: Record<string, unknown> = {
        select(columns: string) {
          state.columns = columns;
          return { single: () => run("insert-single") };
        },
        then(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
          return run("insert").then(resolve, reject);
        },
      };
      return insertChain;
    },
    then(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
      return run("list").then(resolve, reject);
    },
  };
  return chain;
}

function fakeDb(
  handlers: Record<string, (state: CallState) => Promise<{ data: unknown; error: unknown }>>,
  calls: CallState[],
  download: (key: string) => Promise<{ data: Blob | null; error: unknown }> = async () => ({
    data: null,
    error: null,
  }),
) {
  return {
    from: (table: string) => buildChain(table, handlers, calls),
    storage: {
      from: (_bucket: string) => ({ download }),
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));
vi.mock("node:dns/promises", () => ({ default: { lookup: dnsLookup }, lookup: dnsLookup }));

const { createAdminSupabaseMock, apiServerRequestMock } = vi.hoisted(() => ({
  createAdminSupabaseMock: vi.fn(),
  apiServerRequestMock: vi.fn(),
}));
const { dnsLookup } = vi.hoisted(() => ({ dnsLookup: vi.fn() }));
vi.mock("@/lib/api/server-request", () => ({ apiServerRequest: apiServerRequestMock }));

function countsJson(overrides: Record<string, number> = {}) {
  return {
    discovered: 0,
    acquired: 1,
    failed: 0,
    needsReview: 0,
    indexing: 0,
    indexed: 0,
    rejected: 0,
    ...overrides,
  };
}

function jobRow(overrides: Row = {}): Row {
  return {
    id: jobId,
    knowledge_space_id: spaceId,
    institution_id: institutionId,
    operation: "scrape",
    source_url: "https://ppid.bojonegorokab.go.id/berita",
    state: "needs_review",
    attempt_count: 1,
    counts: countsJson({ needsReview: 1 }),
    last_error_code: null,
    last_error_summary: null,
    options_purged_at: null,
    reviewed_at: null,
    terminal_at: null,
    created_at: "2026-08-01T00:00:00.000Z",
    updated_at: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function attemptRow(overrides: Row = {}): Row {
  return {
    id: "00000000-0000-4000-8000-000000000021",
    attempt: 1,
    state: "completed",
    counts: countsJson(),
    failure_code: null,
    failure_summary: null,
    started_at: "2026-08-01T00:00:00.000Z",
    completed_at: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function resultRow(overrides: Row = {}): Row {
  return {
    id: resultId,
    job_id: jobId,
    knowledge_space_id: spaceId,
    canonical_url: "https://ppid.bojonegorokab.go.id/berita/1",
    final_url: "https://ppid.bojonegorokab.go.id/berita/1",
    title: "Berita",
    description: "Deskripsi",
    media_type: "text/markdown",
    byte_size: 1024,
    normalized_checksum: "a".repeat(64),
    available_artifacts: ["markdown", "html", "raw_html"],
    result_kind: "content",
    result_state: "needs_review",
    knowledge_source_id: null,
    retryable: false,
    failure_code: null,
    failed_phase: null,
    markdown_excerpt: "Konten",
    links: [],
    images: [],
    attributes: [],
    metadata: {},
    created_at: "2026-08-01T00:00:00.000Z",
    updated_at: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

const artifactManifest = (overrides: Row = {}) => ({
  format: "html",
  storage_key: `${institutionId}/${jobId}/${resultId}/html-${"b".repeat(64)}`,
  media_type: "text/html",
  checksum: "c".repeat(64),
  byte_size: 0,
  ...overrides,
});

function detailHandlers(): Record<
  string,
  (state: CallState) => Promise<{ data: unknown; error: unknown }>
> {
  return {
    knowledge_spaces: async (state) => {
      if (state.mode === "maybeSingle") {
        return {
          data: { id: spaceId, owner_scope: "institution", institution_id: institutionId },
          error: null,
        };
      }
      return {
        data: [{ id: spaceId, owner_scope: "institution", institution_id: institutionId }],
        error: null,
      };
    },
    web_scrape_jobs: async (state) => {
      if (state.mode === "maybeSingle") {
        const job = state.filters.some((f) => f.col === "id" && f.value === otherJobId)
          ? null
          : jobRow();
        return { data: job, error: null };
      }
      return {
        data: [
          jobRow(),
          jobRow({
            id: otherJobId,
            state: "completed",
            options_purged_at: "2026-08-01T00:00:00.000Z",
          }),
        ],
        error: null,
      };
    },
    web_scrape_runs: async () => ({
      data: [
        attemptRow(),
        attemptRow({
          id: "00000000-0000-4000-8000-000000000022",
          attempt: 2,
          state: "failed",
          failure_code: "HTTP_500",
          failure_summary: "Upstream",
        }),
      ],
      error: null,
    }),
    web_scrape_item_revisions: async (state) => {
      if (state.mode === "maybeSingle") {
        return { data: resultRow(), error: null };
      }
      return {
        data: [
          resultRow(),
          resultRow({
            id: "00000000-0000-4000-8000-000000000013",
            result_state: "indexed",
            knowledge_source_id: "00000000-0000-4000-8000-000000000041",
            title: "Terkait",
          }),
        ],
        error: null,
      };
    },
    knowledge_sources: async () => ({
      data: [
        {
          id: "00000000-0000-4000-8000-000000000041",
          title: "Terkait",
          serving_state: "not_serving",
        },
      ],
      error: null,
    }),
    institutions: async () => ({
      data: [{ id: institutionId, slug: "ppid", name: "PPID", status: "active" }],
      error: null,
    }),
    web_scrape_result_artifacts: async (state) => ({
      data: state.mode === "maybeSingle" ? artifactManifest() : [artifactManifest()],
      error: null,
    }),
  };
}

function apiJobRow(overrides: Row = {}): Row {
  return {
    ...jobRow(overrides),
    owner_scope: "institution",
    institution_id: institutionId,
    institution_slug: "ppid",
    institution_name: "PPID",
    institution_status: "active",
  };
}

function apiCollection(rows: Row[]) {
  return { status: 200, ok: true, error: null, data: { items: rows } };
}

describe("getScrapeJobCollection", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    apiServerRequestMock.mockReset();
    dnsLookup.mockReset();
  });

  it("loads the workspace collection from the API and maps owner/actions", async () => {
    apiServerRequestMock.mockResolvedValue(
      apiCollection([
        apiJobRow(),
        apiJobRow({
          id: otherJobId,
          state: "completed",
          options_purged_at: "2026-08-01T00:00:00.000Z",
        }),
      ]),
    );
    const page = await getScrapeJobCollection({
      context: knowledgeContext,
      query: { operation: null, state: null, search: null, cursor: null, limit: 25 },
    });
    expect(page.items.length).toBe(2);
    const first = page.items.find((item) => item.id === jobId);
    expect(first).toMatchObject({
      operation: "scrape",
      state: "needs_review",
      attemptCount: 1,
      owner: {
        ownerScope: "institution",
        institutionId,
        institutionSlug: "ppid",
        institutionName: "PPID",
        institutionStatus: "active",
      },
    });
    expect(apiServerRequestMock).toHaveBeenCalledOnce();
    const path = apiServerRequestMock.mock.calls[0][0] as string;
    expect(path).toBe("/api/workspaces/ppid/scrape-jobs/collection?limit=26");
    for (const column of forbiddenProjectionColumns) {
      expect(path).not.toContain(column);
    }
  });

  it("forwards operation, state, and search filters", async () => {
    apiServerRequestMock.mockResolvedValue(apiCollection([apiJobRow()]));
    await getScrapeJobCollection({
      context: knowledgeContext,
      query: { operation: "crawl", state: "failed", search: "berita", cursor: null, limit: 10 },
    });
    expect(apiServerRequestMock).toHaveBeenCalledWith(
      "/api/workspaces/ppid/scrape-jobs/collection?operation=crawl&state=failed&search=berita&limit=11",
    );
  });

  it("derives allowed actions and optionsPurgedAt, and encodes a next cursor", async () => {
    apiServerRequestMock.mockResolvedValue(
      apiCollection([
        apiJobRow(),
        apiJobRow({
          id: otherJobId,
          state: "completed",
          options_purged_at: "2026-08-01T00:00:00.000Z",
        }),
      ]),
    );
    const page = await getScrapeJobCollection({
      context: knowledgeContext,
      query: { operation: null, state: null, search: null, cursor: null, limit: 1 },
    });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
    expect(page.items[0].allowedActions).toEqual(["review", "fail"]);

    apiServerRequestMock.mockResolvedValue(
      apiCollection([
        apiJobRow({
          id: otherJobId,
          state: "completed",
          options_purged_at: "2026-08-01T00:00:00.000Z",
        }),
      ]),
    );
    const completedPage = await getScrapeJobCollection({
      context: knowledgeContext,
      query: { operation: null, state: null, search: null, cursor: null, limit: 25 },
    });
    expect(completedPage.items[0].optionsPurgedAt).toBe("2026-08-01T00:00:00.000Z");
    expect(completedPage.items[0].allowedActions).toEqual(["open_knowledge_items"]);
  });
});

describe("getScrapeJobDetail", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    dnsLookup.mockReset();
  });

  it("returns null when the job is not found (stable not-found)", async () => {
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_jobs = async () => ({ data: null, error: null });
    createAdminSupabaseMock.mockReturnValue(fakeDb(handlers, calls));
    await expect(
      getScrapeJobDetail({
        context: knowledgeContext,
        jobId: otherJobId,
        query: { cursor: null, resultId: null, artifact: null, download: false },
      }),
    ).resolves.toBeNull();
  });

  it("runs independent job/attempt/result/knowledge queries in parallel and never selects forbidden columns", async () => {
    const calls: CallState[] = [];
    createAdminSupabaseMock.mockReturnValue(fakeDb(detailHandlers(), calls));
    const detail = await getScrapeJobDetail({
      context: knowledgeContext,
      jobId,
      query: { cursor: null, resultId: null, artifact: null, download: false },
    });
    expect(detail).not.toBeNull();
    expect(detail?.allowedActions).toEqual(["review", "fail"]);
    expect(detail?.attempts).toHaveLength(2);
    expect(detail?.attempts[1].failure).toEqual({ code: "HTTP_500", summary: "Upstream" });
    expect(detail?.results.items).toHaveLength(2);
    expect(detail?.knowledgeLinks).toHaveLength(1);
    expect(detail?.knowledgeLinks[0]).toMatchObject({
      sourceId: "00000000-0000-4000-8000-000000000041",
      title: "Terkait",
      href: "/workspace/ppid/knowledge/00000000-0000-4000-8000-000000000041",
      publicationState: "unpublished",
    });
    expect(detail?.results.items[0].availableArtifacts).toContain("json");
    const tables = new Set(calls.map((c) => c.table));
    expect(tables).toEqual(
      new Set([
        "knowledge_spaces",
        "web_scrape_jobs",
        "web_scrape_runs",
        "web_scrape_item_revisions",
        "knowledge_sources",
        "institutions",
      ]),
    );
    for (const call of calls) {
      for (const column of forbiddenProjectionColumns) {
        expect(call.columns).not.toContain(column);
      }
    }
  });

  it("JSON detail contains neither a submitted selector nor requestOptions", async () => {
    const calls: CallState[] = [];
    createAdminSupabaseMock.mockReturnValue(fakeDb(detailHandlers(), calls));
    const detail = await getScrapeJobDetail({
      context: knowledgeContext,
      jobId,
      query: { cursor: null, resultId: null, artifact: null, download: false },
    });
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain(".berita > a");
    expect(serialized).not.toContain("requestOptions");
    expect(serialized).not.toContain("request_options");
  });
});

describe("loadResultArtifact", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    dnsLookup.mockReset();
  });

  function downloadBytes(bytes: Uint8Array) {
    return async () => ({ data: new Blob([bytes.buffer as ArrayBuffer]), error: null });
  }

  it("sanitizes HTML for inline preview with the exact CSP header", async () => {
    const calls: CallState[] = [];
    const html = "<script>alert(1)</script><p onclick=x>Halo</p>";
    const bytes = new TextEncoder().encode(html);
    const handlers = detailHandlers();
    handlers.web_scrape_result_artifacts = async () => ({
      data: artifactManifest({
        checksum: createHash("sha256").update(bytes).digest("hex"),
        byte_size: bytes.byteLength,
        media_type: "text/html",
      }),
      error: null,
    });
    createAdminSupabaseMock.mockReturnValue(fakeDb(handlers, calls, downloadBytes(bytes)));
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "html",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Security-Policy")).toBe(
      "sandbox; default-src 'none'; img-src 'self' data:",
    );
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const body = await response.text();
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("onclick");
    for (const call of calls) {
      if (call.table === "web_scrape_result_artifacts") continue;
      for (const column of forbiddenProjectionColumns) {
        expect(call.columns).not.toContain(column);
      }
    }
  });

  it("serves raw_html as an attachment with nosniff", async () => {
    const calls: CallState[] = [];
    const bytes = new TextEncoder().encode("<script>alert(1)</script>");
    const handlers = detailHandlers();
    handlers.web_scrape_result_artifacts = async () => ({
      data: artifactManifest({
        format: "raw_html",
        checksum: createHash("sha256").update(bytes).digest("hex"),
        byte_size: bytes.byteLength,
        media_type: "text/html",
      }),
      error: null,
    });
    createAdminSupabaseMock.mockReturnValue(fakeDb(handlers, calls, downloadBytes(bytes)));
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "raw_html",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("attachment");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect((await response.arrayBuffer()).byteLength).toBe(bytes.byteLength);
  });

  it("returns 404 when the result does not belong to the job", async () => {
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_item_revisions = async () => ({
      data: resultRow({ job_id: otherJobId }),
      error: null,
    });
    createAdminSupabaseMock.mockReturnValue(
      fakeDb(handlers, calls, downloadBytes(new Uint8Array(0))),
    );
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "json",
    });
    expect(response.status).toBe(404);
  });

  it("returns 404 for a result that lives in a foreign Space", async () => {
    const calls: CallState[] = [];
    const foreignSpace = "00000000-0000-4000-8000-0000000000ff";
    const handlers = detailHandlers();
    handlers.web_scrape_item_revisions = async (state) => {
      if (state.mode !== "maybeSingle") return { data: [], error: null };
      const spaceFilter = state.filters.find((f) => f.col === "knowledge_space_id");
      const allowed = Array.isArray(spaceFilter?.value) ? (spaceFilter.value as string[]) : [];
      if (!allowed.includes(foreignSpace)) return { data: null, error: null };
      return { data: resultRow({ knowledge_space_id: foreignSpace }), error: null };
    };
    createAdminSupabaseMock.mockReturnValue(
      fakeDb(handlers, calls, downloadBytes(new Uint8Array(0))),
    );
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "json",
    });
    expect(response.status).toBe(404);
  });

  it("rejects an artifact storage key that escapes the owner prefix", async () => {
    const calls: CallState[] = [];
    const download = vi
      .fn()
      .mockResolvedValue({ data: new Blob([new Uint8Array(0)]), error: null });
    const handlers = detailHandlers();
    handlers.web_scrape_result_artifacts = async () => ({
      data: artifactManifest({ storage_key: "../traversal/result.md" }),
      error: null,
    });
    createAdminSupabaseMock.mockReturnValue(fakeDb(handlers, calls, download));
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "html",
    });
    expect(response.status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it("rejects a checksum mismatch after download", async () => {
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_result_artifacts = async () => ({
      data: artifactManifest({
        checksum: createHash("sha256").update(new TextEncoder().encode("expected")).digest("hex"),
        byte_size: 8,
        media_type: "text/html",
      }),
      error: null,
    });
    createAdminSupabaseMock.mockReturnValue(
      fakeDb(handlers, calls, downloadBytes(new TextEncoder().encode("different-content"))),
    );
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "html",
    });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("WEB_SCRAPE_ARTIFACT_CHECKSUM_MISMATCH");
  });

  it("generates JSON only from the safe ScrapeResultDetail", async () => {
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_item_revisions = async () => ({ data: resultRow(), error: null });
    handlers.web_scrape_result_artifacts = async () => ({ data: null, error: null });
    createAdminSupabaseMock.mockReturnValue(
      fakeDb(handlers, calls, downloadBytes(new Uint8Array(0))),
    );
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "json",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    const detail = JSON.parse(await response.text());
    expect(detail).toMatchObject({
      id: resultId,
      canonicalUrl: "https://ppid.bojonegorokab.go.id/berita/1",
    });
    expect(JSON.stringify(detail)).not.toContain("requestOptions");
  });

  it("loads an owned result through a projection-faithful fake (ownership check needs job_id selected)", async () => {
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_item_revisions = async () => ({ data: resultRow(), error: null });
    handlers.web_scrape_result_artifacts = async () => ({ data: null, error: null });
    createAdminSupabaseMock.mockReturnValue(
      fakeDb(handlers, calls, downloadBytes(new Uint8Array(0))),
    );
    const response = await loadResultArtifact({
      context: knowledgeContext,
      jobId,
      resultId,
      artifact: "json",
    });
    expect(response.status).toBe(200);
    const resultCall = calls.find((c) => c.table === "web_scrape_item_revisions");
    expect(resultCall?.columns.split(",")).toContain("job_id");
  });
});
