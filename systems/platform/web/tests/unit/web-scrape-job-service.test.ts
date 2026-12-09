import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createScrapeJob,
  createScrapeJobsFromMapSelections,
  mutateScrapeJob,
  reviewScrapeJob,
} from "@/lib/web-scraping/job-service";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { toSafeApiError } from "@/lib/api/idempotency";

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
const jobId = "00000000-0000-4000-8000-000000000011";
const actorId = "00000000-0000-4000-8000-000000000001";
const otherActorId = "00000000-0000-4000-8000-0000000000ff";
const parentJobId = "00000000-0000-4000-8000-000000000030";
const resultIdA = "00000000-0000-4000-8000-000000000012";
const resultIdB = "00000000-0000-4000-8000-000000000013";

const { createAdminSupabaseMock } = vi.hoisted(() => ({ createAdminSupabaseMock: vi.fn() }));
const { dnsLookup } = vi.hoisted(() => ({ dnsLookup: vi.fn() }));
const { validatePublicJobUrlMock } = vi.hoisted(() => ({
  validatePublicJobUrlMock: vi.fn(async (url: string) => new URL(url)),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: createAdminSupabaseMock }));
vi.mock("node:dns/promises", () => ({ default: { lookup: dnsLookup }, lookup: dnsLookup }));
vi.mock("@/lib/web-scraping/job-policy", () => ({
  validatePublicJobUrl: validatePublicJobUrlMock,
}));
vi.mock("@/lib/auth/access", () => ({
  requireInstitutionAdmin: vi.fn(async () => ({
    actor: {
      id: actorId,
      email: "editor@example.go.id",
      displayName: "Editor",
      globalRole: null,
      disabled: false,
      memberships: [
        {
          institutionId,
          institutionSlug: "ppid",
          institutionName: "PPID",
          institutionLogoUrl: "",
          institutionStatus: "active",
          membershipStatus: "active",
          role: "institution_admin",
        },
      ],
    },
    membership: {
      institutionId,
      institutionSlug: "ppid",
      institutionName: "PPID",
      institutionLogoUrl: null,
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  })),
}));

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
  const run = (mode: CallState["mode"]) => {
    state.mode = mode;
    calls.push({ ...state, filters: [...state.filters], order: [...state.order] });
    const handler = handlers[table] ?? (async () => ({ data: [], error: null }));
    return handler(state);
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
      return {
        select: () => ({ single: () => run("insert-single") }),
        then(resolve: (value: unknown) => void, reject: (reason: unknown) => void) {
          return run("insert").then(resolve, reject);
        },
      };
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
  rpc: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: unknown }> = async () => ({ data: null, error: null }),
) {
  return {
    from: (table: string) => buildChain(table, handlers, calls),
    rpc,
    storage: { from: () => ({ download: async () => ({ data: null, error: null }) }) },
  };
}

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
    id: resultIdA,
    canonical_url: "https://ppid.bojonegorokab.go.id/berita/1",
    final_url: null,
    title: null,
    description: null,
    media_type: null,
    byte_size: null,
    normalized_checksum: null,
    available_artifacts: [],
    result_kind: "content",
    result_state: "needs_review",
    knowledge_source_id: null,
    retryable: false,
    failure_code: null,
    failed_phase: null,
    markdown_excerpt: null,
    links: [],
    images: [],
    attributes: [],
    metadata: {},
    created_at: "2026-08-01T00:00:00.000Z",
    updated_at: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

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
        return { data: jobRow(), error: null };
      }
      return { data: [jobRow()], error: null };
    },
    web_scrape_runs: async () => ({ data: [attemptRow()], error: null }),
    web_scrape_item_revisions: async () => ({ data: [resultRow()], error: null }),
    knowledge_sources: async () => ({ data: [], error: null }),
    institutions: async () => ({
      data: [{ id: institutionId, slug: "ppid", name: "PPID", status: "active" }],
      error: null,
    }),
    web_scrape_result_artifacts: async () => ({ data: [], error: null }),
  };
}

function makeRpc(
  impl: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
) {
  return (name: string, args: Record<string, unknown>) => impl(name, args);
}

describe("createScrapeJob", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    dnsLookup.mockReset();
  });

  it("parses, revalidates the URL, hashes the canonical request, calls the create RPC, and returns a fresh safe view", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const calls: CallState[] = [];
    const rpcCalls: Array<[string, Record<string, unknown>]> = [];
    const db = fakeDb(
      detailHandlers(),
      calls,
      makeRpc(async (name, args) => {
        if (name === "create_web_scrape_job") {
          rpcCalls.push([name, args]);
          return { data: jobId, error: null };
        }
        return { data: null, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);

    const detail = await createScrapeJob({
      slug: "ppid",
      actorId,
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
      body: {
        operation: "scrape",
        sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
        options: {
          additionalFormats: [],
          onlyMainContent: true,
          includeSelectors: [],
          excludeSelectors: [],
          waitMs: 0,
          timeoutMs: 30_000,
          mobile: false,
          blockAds: true,
          parsePdf: true,
          attributes: [],
        },
      },
    });

    expect(rpcCalls).toHaveLength(1);
    const [name, args] = rpcCalls[0];
    expect(name).toBe("create_web_scrape_job");
    expect(args.p_actor_id).toBe(actorId);
    expect(args.p_portal).toBe("workspace");
    expect(args.p_context_institution_id).toBe(institutionId);
    expect(args.p_context_institution_slug).toBe("ppid");
    expect(args.p_payload).toMatchObject({
      operation: "scrape",
      sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
    });
    expect(typeof args.p_checksum).toBe("string");
    expect(args.p_checksum).toHaveLength(64);
    expect(detail).toMatchObject({
      id: jobId,
      operation: "scrape",
      state: "needs_review",
      allowedActions: ["review", "fail"],
    });
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain(".berita > a");
    expect(serialized).not.toContain("requestOptions");
    for (const call of calls) {
      for (const column of forbiddenProjectionColumns) {
        expect(call.columns).not.toContain(column);
      }
    }
  });

  it("rejects a caller-supplied actorId that differs from the session actor and never calls the RPC", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const rpcCalls: string[] = [];
    const db = fakeDb(
      detailHandlers(),
      [],
      makeRpc(async (name) => {
        rpcCalls.push(name);
        return { data: jobId, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      createScrapeJob({
        slug: "ppid",
        actorId: otherActorId,
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
        body: {
          operation: "scrape",
          sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
          options: {
            additionalFormats: [],
            onlyMainContent: true,
            includeSelectors: [],
            excludeSelectors: [],
            waitMs: 0,
            timeoutMs: 30_000,
            mobile: false,
            blockAds: true,
            parsePdf: true,
            attributes: [],
          },
        },
      }),
    ).rejects.toThrow(/institution admin required/);
    expect(rpcCalls).toHaveLength(0);
  });

  it("propagates a duplicate-key replay as the same job id", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const calls: CallState[] = [];
    const db = fakeDb(
      detailHandlers(),
      calls,
      makeRpc(async () => ({ data: jobId, error: null })),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    const input = {
      slug: "ppid",
      actorId,
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
      body: {
        operation: "scrape",
        sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
        options: {
          additionalFormats: [],
          onlyMainContent: true,
          includeSelectors: [],
          excludeSelectors: [],
          waitMs: 0,
          timeoutMs: 30_000,
          mobile: false,
          blockAds: true,
          parsePdf: true,
          attributes: [],
        },
      },
    };
    const first = await createScrapeJob(input);
    const second = await createScrapeJob(input);
    expect(second.id).toBe(first.id);
  });

  it("surfaces a pre-purge request-checksum conflict as a stable error", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const calls: CallState[] = [];
    const db = fakeDb(
      detailHandlers(),
      calls,
      makeRpc(async () => ({
        data: null,
        error: { message: "WEB_SCRAPE_IDEMPOTENCY_CONFLICT", code: "P0001" },
      })),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      createScrapeJob({
        slug: "ppid",
        actorId,
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
        body: {
          operation: "scrape",
          sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
          options: {
            additionalFormats: [],
            onlyMainContent: true,
            includeSelectors: [],
            excludeSelectors: [],
            waitMs: 0,
            timeoutMs: 30_000,
            mobile: false,
            blockAds: true,
            parsePdf: true,
            attributes: [],
          },
        },
      }),
    ).rejects.toThrow(/WEB_SCRAPE_IDEMPOTENCY_CONFLICT/);
  });

  it("returns the post-purge tombstone replay as a completed view without request options", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_jobs = async () => ({
      data: jobRow({
        state: "completed",
        options_purged_at: "2026-08-01T00:00:00.000Z",
        request_options: null,
      }),
      error: null,
    });
    const db = fakeDb(
      handlers,
      calls,
      makeRpc(async () => ({ data: jobId, error: null })),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    const detail = await createScrapeJob({
      slug: "ppid",
      actorId,
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
      body: {
        operation: "scrape",
        sourceUrl: "https://ppid.bojonegorokab.go.id/berita",
        options: {
          additionalFormats: [],
          onlyMainContent: true,
          includeSelectors: [],
          excludeSelectors: [],
          waitMs: 0,
          timeoutMs: 30_000,
          mobile: false,
          blockAds: true,
          parsePdf: true,
          attributes: [],
        },
      },
    });
    expect(detail).toMatchObject({
      state: "completed",
      optionsPurgedAt: "2026-08-01T00:00:00.000Z",
    });
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain("requestOptions");
    expect(serialized).not.toContain("request_options");
  });
});

describe("mutateScrapeJob", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    dnsLookup.mockReset();
  });

  it("deletes only after the RPC confirms the job and returns null for the deleted view", async () => {
    const calls: CallState[] = [];
    const rpcCalls: Array<[string, Record<string, unknown>]> = [];
    const handlers = detailHandlers();
    handlers.web_scrape_jobs = async () => ({ data: null, error: null });
    const db = fakeDb(
      handlers,
      calls,
      makeRpc(async (name, args) => {
        rpcCalls.push([name, args]);
        return { data: jobId, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);

    const result = await mutateScrapeJob({
      slug: "ppid",
      actorId,
      jobId,
      action: "delete",
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
    });
    expect(rpcCalls[0][0]).toBe("delete_web_scrape_job");
    expect(rpcCalls[0][1].p_actor_id).toBe(actorId);
    expect(result).toBeNull();
  });

  it("routes retry/cancel/fail to their RPCs and returns the fresh view", async () => {
    const calls: CallState[] = [];
    const rpcCalls: string[] = [];
    const db = fakeDb(
      detailHandlers(),
      calls,
      makeRpc(async (name) => {
        rpcCalls.push(name);
        return { data: jobId, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);

    for (const action of ["retry", "cancel", "fail"] as const) {
      const detail = await mutateScrapeJob({
        slug: "ppid",
        actorId,
        jobId,
        action,
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
      });
      expect(detail).toMatchObject({ id: jobId });
    }
    expect(rpcCalls).toEqual([
      "request_web_scrape_retry",
      "request_web_scrape_cancel",
      "fail_web_scrape_job",
    ]);
  });

  it("rejects a caller-supplied actorId that differs from the session actor", async () => {
    const rpcCalls: string[] = [];
    const db = fakeDb(
      detailHandlers(),
      [],
      makeRpc(async (name) => {
        rpcCalls.push(name);
        return { data: jobId, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      mutateScrapeJob({
        slug: "ppid",
        actorId: otherActorId,
        jobId,
        action: "retry",
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
      }),
    ).rejects.toThrow(/institution admin required/);
    expect(rpcCalls).toHaveLength(0);
  });

  it("surfaces a known RPC error delivered in hint as its stable code", async () => {
    const db = fakeDb(
      detailHandlers(),
      [],
      makeRpc(async () => ({
        data: null,
        error: { message: "oops", hint: "WEB_SCRAPE_CANCEL_STATE_INVALID", code: "P0001" },
      })),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      mutateScrapeJob({
        slug: "ppid",
        actorId,
        jobId,
        action: "cancel",
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
      }),
    ).rejects.toThrow("WEB_SCRAPE_CANCEL_STATE_INVALID");
  });

  it("surfaces a known RPC error delivered as the code property as its stable code", async () => {
    const db = fakeDb(
      detailHandlers(),
      [],
      makeRpc(async () => ({
        data: null,
        error: { message: "oops", hint: "", code: "WEB_SCRAPE_RETRY_STATE_INVALID" },
      })),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      mutateScrapeJob({
        slug: "ppid",
        actorId,
        jobId,
        action: "retry",
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
      }),
    ).rejects.toThrow("WEB_SCRAPE_RETRY_STATE_INVALID");
  });

  it("maps an unknown RPC failure to a stable generic code without leaking the raw message", async () => {
    const db = fakeDb(
      detailHandlers(),
      [],
      makeRpc(async () => ({
        data: null,
        error: { message: "secret upstream stack: 502 bad gateway", code: "P0001" },
      })),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    let thrown: unknown;
    try {
      await mutateScrapeJob({
        slug: "ppid",
        actorId,
        jobId,
        action: "fail",
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
      });
    } catch (caught) {
      thrown = caught;
    }
    expect(thrown).toBeDefined();
    const mapped = toSafeApiError(thrown);
    expect(mapped.code).toBe("WEB_SCRAPE_RPC_FAILED");
    expect(JSON.stringify(mapped)).not.toContain("secret upstream");
  });
});

describe("reviewScrapeJob", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    dnsLookup.mockReset();
  });

  it("maps approve/reject decisions to review RPC next states and returns a fresh view", async () => {
    const calls: CallState[] = [];
    const rpcCalls: Array<[string, Record<string, unknown>]> = [];
    const db = fakeDb(
      detailHandlers(),
      calls,
      makeRpc(async (name, args) => {
        if (name === "request_web_scrape_review") rpcCalls.push([name, args]);
        return { data: jobId, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);

    const detail = await reviewScrapeJob({
      slug: "ppid",
      actorId,
      jobId,
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
      body: {
        decisions: [
          { resultId: resultIdA, decision: "approve" },
          { resultId: resultIdB, decision: "reject" },
        ],
      },
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0][1].p_decisions).toEqual([
      { result_id: resultIdA, next_state: "indexing" },
      { result_id: resultIdB, next_state: "rejected" },
    ]);
    expect(detail).toMatchObject({ id: jobId });
    expect(JSON.stringify(detail)).not.toContain("requestOptions");
  });

  it("rejects a caller-supplied actorId that differs from the session actor", async () => {
    const rpcCalls: string[] = [];
    const db = fakeDb(
      detailHandlers(),
      [],
      makeRpc(async (name) => {
        rpcCalls.push(name);
        return { data: jobId, error: null };
      }),
    );
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      reviewScrapeJob({
        slug: "ppid",
        actorId: otherActorId,
        jobId,
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
        body: { decisions: [{ resultId: resultIdA, decision: "approve" }] },
      }),
    ).rejects.toThrow(/institution admin required/);
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("createScrapeJobsFromMapSelections", () => {
  afterEach(() => {
    createAdminSupabaseMock.mockReset();
    dnsLookup.mockReset();
  });

  function mapSelectionDb(
    rpcImpl: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<{ data: unknown; error: unknown }>,
  ) {
    const calls: CallState[] = [];
    const handlers = detailHandlers();
    handlers.web_scrape_item_revisions = async () => ({
      data: [
        resultRow({
          id: resultIdA,
          result_kind: "discovery",
          result_state: "discovered",
          canonical_url: "https://ppid.bojonegorokab.go.id/a",
        }),
        resultRow({
          id: resultIdB,
          result_kind: "discovery",
          result_state: "discovered",
          canonical_url: "https://ppid.bojonegorokab.go.id/b",
        }),
        resultRow({
          id: "00000000-0000-4000-8000-000000000014",
          result_kind: "discovery",
          result_state: "discovered",
          canonical_url: "https://ppid.bojonegorokab.go.id/a",
        }),
      ],
      error: null,
    });
    return { db: fakeDb(handlers, calls, makeRpc(rpcImpl)), calls };
  }

  it("creates one job per unique canonical URL via the transactional RPC and returns hrefs", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const rpcCalls: Array<[string, Record<string, unknown>]> = [];
    const { db, calls } = mapSelectionDb(async (name, args) => {
      if (name === "create_web_scrape_jobs_from_map_selections") rpcCalls.push([name, args]);
      return {
        data: [
          {
            job_id: "00000000-0000-4000-8000-000000000101",
            source_url: "https://ppid.bojonegorokab.go.id/a",
          },
          {
            job_id: "00000000-0000-4000-8000-000000000102",
            source_url: "https://ppid.bojonegorokab.go.id/b",
          },
        ],
        error: null,
      };
    });
    createAdminSupabaseMock.mockReturnValue(db);

    const result = await createScrapeJobsFromMapSelections({
      slug: "ppid",
      actorId,
      jobId: parentJobId,
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
      body: { resultIds: [resultIdA, resultIdB, "00000000-0000-4000-8000-000000000014"] },
    });

    expect(rpcCalls).toHaveLength(1);
    const [name, args] = rpcCalls[0];
    expect(name).toBe("create_web_scrape_jobs_from_map_selections");
    expect(args.p_actor_id).toBe(actorId);
    expect(args.p_portal).toBe("workspace");
    expect(args.p_context_institution_id).toBe(institutionId);
    expect(args.p_context_institution_slug).toBe("ppid");
    expect(args.p_parent_job_id).toBe(parentJobId);
    expect(args.p_targets).toEqual([
      "https://ppid.bojonegorokab.go.id/a",
      "https://ppid.bojonegorokab.go.id/b",
    ]);
    expect(typeof args.p_checksum).toBe("string");
    expect(args.p_checksum).toHaveLength(64);
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs.map((job) => job.sourceUrl).sort()).toEqual([
      "https://ppid.bojonegorokab.go.id/a",
      "https://ppid.bojonegorokab.go.id/b",
    ]);
    expect(result.jobs[0].href).toContain("/knowledge/web-scraping/jobs/");
    expect(JSON.stringify(result)).not.toContain("search");

    // Child jobs are audited against the parent job's owner: a workspace admin
    // writes an institution-scoped row with portal workspace and crossOwner false.
    const auditInserts = calls.filter((c) => c.table === "audit_events" && c.mode === "insert");
    expect(auditInserts).toHaveLength(2);
    for (const call of auditInserts) {
      expect(call.inserted).toMatchObject({
        institution_id: institutionId,
        actor_id: actorId,
        action: "web_scrape.job_created",
        object_type: "web_scrape_job",
      });
      const metadata = (call.inserted as { metadata?: Record<string, unknown> }).metadata ?? {};
      expect(metadata).toMatchObject({
        actor_kind: "institution_admin",
        owner_scope: "institution",
        portal: "workspace",
        crossOwner: false,
        target_owner_scope: "institution",
      });
    }
  });

  it("audits child jobs cross-owner when a Platform admin selects from an institution-owned Map", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const platformActor = {
      id: "00000000-0000-4000-8000-0000000000ee",
      email: "platform@example.go.id",
      displayName: "Platform",
      globalRole: "platform_admin" as const,
      disabled: false,
      memberships: [],
    };
    const platformContext = createPlatformKnowledgeContext(platformActor);
    const rpcCalls: string[] = [];
    const { db, calls } = mapSelectionDb(async (name) => {
      rpcCalls.push(name);
      return {
        data: [
          {
            job_id: "00000000-0000-4000-8000-000000000103",
            source_url: "https://ppid.bojonegorokab.go.id/a",
          },
        ],
        error: null,
      };
    });
    createAdminSupabaseMock.mockReturnValue(db);

    const result = await createScrapeJobsFromMapSelections({
      context: platformContext,
      actorId: platformActor.id,
      jobId: parentJobId,
      idempotencyKey: "00000000-0000-4000-8000-000000000051",
      body: { resultIds: [resultIdA] },
    });
    expect(result.jobs).toHaveLength(1);
    expect(rpcCalls).toContain("create_web_scrape_jobs_from_map_selections");

    // The child job lives in the parent's (institution-owned) Space: a Platform
    // actor writes a cross-owner row scoped to the target institution.
    const auditInserts = calls.filter((c) => c.table === "audit_events" && c.mode === "insert");
    expect(auditInserts).toHaveLength(1);
    expect(auditInserts[0].inserted).toMatchObject({
      institution_id: institutionId,
      actor_id: platformActor.id,
      action: "web_scrape.job_created",
      object_type: "web_scrape_job",
    });
    const metadata =
      (auditInserts[0].inserted as { metadata?: Record<string, unknown> }).metadata ?? {};
    expect(metadata).toMatchObject({
      actor_kind: "platform_admin",
      owner_scope: "institution",
      portal: "platform",
      crossOwner: true,
      target_owner_scope: "institution",
    });
  });

  it("replays the same idempotency key and returns the existing job ids", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const { db } = mapSelectionDb(async () => ({
      data: [
        {
          job_id: "00000000-0000-4000-8000-000000000101",
          source_url: "https://ppid.bojonegorokab.go.id/a",
        },
      ],
      error: null,
    }));
    createAdminSupabaseMock.mockReturnValue(db);

    const input = {
      slug: "ppid",
      actorId,
      jobId: parentJobId,
      idempotencyKey: "00000000-0000-4000-8000-000000000050",
      body: { resultIds: [resultIdA] },
    };
    const first = await createScrapeJobsFromMapSelections(input);
    const second = await createScrapeJobsFromMapSelections(input);
    expect(second.jobs).toHaveLength(1);
    expect(second.jobs[0].id).toBe(first.jobs[0].id);
  });

  it("rejects a caller-supplied actorId that differs from the session actor", async () => {
    dnsLookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
    const rpcCalls: string[] = [];
    const { db } = mapSelectionDb(async (name) => {
      rpcCalls.push(name);
      return { data: [], error: null };
    });
    createAdminSupabaseMock.mockReturnValue(db);
    await expect(
      createScrapeJobsFromMapSelections({
        slug: "ppid",
        actorId: otherActorId,
        jobId: parentJobId,
        idempotencyKey: "00000000-0000-4000-8000-000000000050",
        body: { resultIds: [resultIdA] },
      }),
    ).rejects.toThrow(/institution admin required/);
    expect(rpcCalls).toHaveLength(0);
  });
});
