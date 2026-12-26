import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { instantiate, parseJson } from "../helpers/runtime";
import { recordOf } from "../../src/common/value";
import { AppError } from "../../src/common/errors";
import { ScrapingService, type ScrapeScope } from "../../src/scraping/scraping.service";

const ACTOR_ID = "80000000-0000-4000-8000-000000000001";
const JOB_ID = "10000000-0000-4000-8000-000000000001";
const PLATFORM_SPACE_ID = "50000000-0000-4000-8000-000000000001";
const INSTITUTION_SPACE_ID = "50000000-0000-4000-8000-000000000002";
const INSTITUTION_ID = "60000000-0000-4000-8000-000000000001";

const platformScope: ScrapeScope = {
  actorId: ACTOR_ID,
  portal: "platform",
  institutionId: null,
  institutionSlug: null,
};

const workspaceScope: ScrapeScope = {
  actorId: ACTOR_ID,
  portal: "workspace",
  institutionId: INSTITUTION_ID,
  institutionSlug: "acme",
};

function jobRow(spaceId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: JOB_ID,
    operation: "scrape",
    source_url: "https://example.test/faq",
    state: "needs_review",
    counts: {},
    attempt_count: 1,
    last_error_code: null,
    last_error_summary: null,
    options_purged_at: null,
    reviewed_at: null,
    terminal_at: null,
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    knowledge_space_id: spaceId,
    owner_scope: spaceId === PLATFORM_SPACE_ID ? "platform" : "institution",
    institution_id: spaceId === PLATFORM_SPACE_ID ? null : INSTITUTION_ID,
    institution_slug: spaceId === PLATFORM_SPACE_ID ? null : "acme",
    institution_name: spaceId === PLATFORM_SPACE_ID ? null : "Acme",
    institution_status: spaceId === PLATFORM_SPACE_ID ? null : "active",
    ...overrides,
  };
}

function createService(
  resolveJobSpace: () => string | null,
  resolveInstitutionSpace: () => string | null,
  job?: Record<string, unknown> | null,
) {
  const query = vi.fn((sql: string, params?: unknown[]) =>
    Promise.resolve().then(() => {
      if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
        const spaceId = resolveJobSpace();
        return spaceId ? [{ knowledge_space_id: spaceId }] : [];
      }
      if (sql.includes("from public.institutions")) {
        return [{ id: INSTITUTION_ID, slug: "acme" }];
      }
      if (sql.includes("from public.knowledge_spaces")) {
        const spaceId =
          params?.[0] === INSTITUTION_ID ? resolveInstitutionSpace() : PLATFORM_SPACE_ID;
        return spaceId ? [{ id: spaceId }] : [];
      }
      if (sql.includes("from public.web_scrape_jobs j")) {
        return job ? [job] : [];
      }
      if (sql.includes("count(*)")) return [{ count: "0" }];
      if (sql.includes("select public.create_web_scrape_job(")) {
        return [{ create_web_scrape_job: JOB_ID }];
      }
      return [];
    }),
  );
  const service = instantiate(ScrapingService, [{ query }, {}]);
  return { service, query };
}

describe("ScrapingService platform cross-owner access", () => {
  it("resolves an institution-owned job from a platform context without an explicit target", async () => {
    const { service, query } = createService(
      () => INSTITUTION_SPACE_ID,
      () => INSTITUTION_SPACE_ID,
      jobRow(INSTITUTION_SPACE_ID),
    );

    const detail = await service.get(platformScope, JOB_ID);

    expect(detail.id).toBe(JOB_ID);
    expect(detail.owner).toMatchObject({
      ownerScope: "institution",
      institutionId: INSTITUTION_ID,
      institutionSlug: "acme",
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("where j.id = $1 and j.knowledge_space_id = $2"),
      [JOB_ID, INSTITUTION_SPACE_ID],
    );
  });

  it("keeps a workspace context unable to read a foreign job", async () => {
    const { service } = createService(
      () => INSTITUTION_SPACE_ID,
      () => INSTITUTION_SPACE_ID,
      null,
    );

    await expect(service.get(workspaceScope, JOB_ID)).rejects.toMatchObject({
      status: 404,
      code: "WEB_SCRAPE_JOB_NOT_FOUND",
    });
  });

  it("returns the created institution job for a platform admin create", async () => {
    const { service } = createService(
      () => INSTITUTION_SPACE_ID,
      () => INSTITUTION_SPACE_ID,
      jobRow(INSTITUTION_SPACE_ID),
    );

    const detail = await service.create(
      platformScope,
      {
        owner: { kind: "institution", institutionId: INSTITUTION_ID },
        operation: "scrape",
        sourceUrl: "https://example.test/faq",
        options: {},
      },
      "90000000-0000-4000-8000-000000000001",
    );

    expect(detail.id).toBe(JOB_ID);
    expect(detail.owner.institutionId).toBe(INSTITUTION_ID);
  });
});

describe("ScrapingService.get error handling", () => {
  it("returns not found when a platform job id does not exist", async () => {
    const { service } = createService(
      () => null,
      () => null,
      null,
    );

    const error = await service.get(platformScope, JOB_ID).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 404, code: "WEB_SCRAPE_JOB_NOT_FOUND" });
  });
});

const RESULT_ID = "20000000-0000-4000-8000-000000000001";
const ORIGINAL_CHECKSUM = "a".repeat(64);

function createDraftService(overrides: { saveError?: Error | undefined } = {}) {
  const query = vi.fn((sql: string, params?: unknown[]) =>
    Promise.resolve().then(() => {
      if (sql.includes("from public.knowledge_spaces")) {
        if (params?.[0] === INSTITUTION_ID) return [{ id: INSTITUTION_SPACE_ID }];
        if (params?.[0] === INSTITUTION_SPACE_ID) {
          return [{ owner_scope: "institution", institution_id: INSTITUTION_ID }];
        }
        return [{ owner_scope: "platform", institution_id: null }];
      }
      if (sql.includes("select public.save_web_scrape_markdown_draft(")) {
        if (overrides.saveError) throw overrides.saveError;
        return [{ checksum: params?.[7] }];
      }
      return [];
    }),
  );
  const storage = {
    buckets: { scrape: "web-scrape-files" },
    putObject: vi.fn().mockResolvedValue(undefined),
    deleteObject: vi.fn().mockResolvedValue(undefined),
  };
  const service = instantiate(ScrapingService, [{ query }, storage]);
  return { service, query, storage };
}

describe("ScrapingService Markdown drafts", () => {
  it("stores Markdown as a draft artifact using the opened version checksum", async () => {
    const { service, query, storage } = createDraftService();
    const markdown = "# Draf editorial\n\nIsi yang akan diindeks.";
    const checksum = createHash("sha256").update(markdown).digest("hex");

    const result = await service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
      markdown,
      expectedChecksum: ORIGINAL_CHECKSUM,
    });

    expect(result).toEqual({ checksum, markdown });
    expect(storage.putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `${INSTITUTION_ID}/${JOB_ID}/${RESULT_ID}/draft-${checksum}.md`,
        contentType: "text/markdown",
      }),
    );
    expect(query).toHaveBeenCalledWith(expect.stringContaining("save_web_scrape_markdown_draft"), [
      ACTOR_ID,
      "workspace",
      INSTITUTION_ID,
      "acme",
      JOB_ID,
      RESULT_ID,
      `${INSTITUTION_ID}/${JOB_ID}/${RESULT_ID}/draft-${checksum}.md`,
      checksum,
      Buffer.byteLength(markdown),
      ORIGINAL_CHECKSUM,
    ]);
  });

  it("rejects empty Markdown without writing a draft artifact", async () => {
    const { service, storage } = createDraftService();

    await expect(
      service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
        markdown: "   \n",
        expectedChecksum: ORIGINAL_CHECKSUM,
      }),
    ).rejects.toMatchObject({ status: 400, code: "WEB_SCRAPE_MARKDOWN_DRAFT_INVALID" });
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it("returns 409 when another reviewer already saved a newer version", async () => {
    const { service } = createDraftService({
      saveError: new Error("WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT"),
    });

    await expect(
      service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
        markdown: "# Draf",
        expectedChecksum: ORIGINAL_CHECKSUM,
      }),
    ).rejects.toMatchObject({ status: 409, code: "WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT" });
  });

  it("does not reveal a foreign Workspace job when saving a draft", async () => {
    const { service, storage } = createDraftService({
      saveError: new Error("RESOURCE_SCOPE_FORBIDDEN"),
    });

    await expect(
      service.saveMarkdownDraft(workspaceScope, JOB_ID, RESULT_ID, {
        markdown: "# Draf",
        expectedChecksum: ORIGINAL_CHECKSUM,
      }),
    ).rejects.toMatchObject({ status: 404, code: "WEB_SCRAPE_JOB_NOT_FOUND" });
    expect(storage.deleteObject).toHaveBeenCalled();
  });

  it("requires an approve decision to carry the selected version checksum", async () => {
    const { service } = createDraftService();

    await expect(
      service.review(
        workspaceScope,
        JOB_ID,
        { decisions: [{ resultId: RESULT_ID, decision: "approve" }] },
        "90000000-0000-4000-8000-000000000001",
      ),
    ).rejects.toMatchObject({ status: 400, code: "WEB_SCRAPE_REVIEW_VERSION_REQUIRED" });
  });

  it("passes the selected version checksum to the review RPC", async () => {
    const { service, query } = createDraftService();

    await service.review(
      workspaceScope,
      JOB_ID,
      {
        decisions: [
          { resultId: RESULT_ID, decision: "approve", checksum: ORIGINAL_CHECKSUM },
          { resultId: "20000000-0000-4000-8000-000000000002", decision: "reject" },
        ],
      },
      "90000000-0000-4000-8000-000000000001",
    );

    const reviewCall = query.mock.calls.find(([sql]) => sql.includes("request_web_scrape_review"));
    expect(reviewCall).toBeTruthy();
    const decisions = parseJson(String(reviewCall?.[1]?.[5]));
    expect(decisions).toEqual([
      {
        result_id: RESULT_ID,
        next_state: "indexing",
        expected_checksum: ORIGINAL_CHECKSUM,
      },
      {
        result_id: "20000000-0000-4000-8000-000000000002",
        next_state: "rejected",
        expected_checksum: null,
      },
    ]);
  });
});

const SECOND_JOB_ID = "10000000-0000-4000-8000-000000000002";
const ATTEMPT_ID = "30000000-0000-4000-8000-000000000001";
const CONTENT_RESULT_ID = "20000000-0000-4000-8000-000000000011";
const DISCOVERY_RESULT_ID = "20000000-0000-4000-8000-000000000012";
const KNOWLEDGE_SOURCE_ID = "40000000-0000-4000-8000-000000000001";
const TIMESTAMP = new Date("2026-12-10T00:00:00.000Z");

function resultRow(
  id: string,
  kind: "content" | "discovery",
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    canonical_url: "https://example.test/hasil",
    final_url: null,
    media_type: "text/html",
    byte_size: "128",
    title: "Hasil",
    description: null,
    state: "indexed",
    result_kind: kind,
    failure_code: null,
    failed_phase: null,
    retryable: false,
    available_artifacts: [],
    knowledge_source_id: null,
    normalized_checksum: null,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    ...overrides,
  };
}

function attemptRow() {
  return {
    id: ATTEMPT_ID,
    attempt: 1,
    state: "completed",
    counts: {},
    failure_code: null,
    failure_summary: null,
    started_at: TIMESTAMP,
    completed_at: TIMESTAMP,
  };
}

function parseCursorMicros(value: string): bigint {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{6})Z$/.exec(value);
  if (!match?.[1] || !match[2]) throw new Error(`Unexpected cursor timestamp: ${value}`);
  return BigInt(Date.parse(`${match[1]}Z`)) * 1_000n + BigInt(match[2]);
}

function detailServiceWithByteSize(byteSize: unknown) {
  const query = vi.fn((sql: string, params?: unknown[]) => {
    if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
      return Promise.resolve([{ knowledge_space_id: PLATFORM_SPACE_ID }]);
    }
    if (sql.includes("from public.web_scrape_jobs j")) {
      return Promise.resolve([jobRow(PLATFORM_SPACE_ID)]);
    }
    if (sql.includes("from public.web_scrape_item_revisions") && sql.includes("count(*)")) {
      return Promise.resolve([{ count: params?.[2] === "content" ? "1" : "0" }]);
    }
    if (sql.includes("from public.web_scrape_item_revisions")) {
      return Promise.resolve(
        params?.[2] === "content"
          ? [resultRow(CONTENT_RESULT_ID, "content", { byte_size: byteSize })]
          : [],
      );
    }
    return Promise.resolve([]);
  });
  return instantiate(ScrapingService, [{ query }, {}]);
}

describe("ScrapingService cursor page contract", () => {
  it("serializes nextCursor null on every detail page", async () => {
    const query = vi.fn((sql: string, params?: unknown[]) => {
      if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
        return Promise.resolve([{ knowledge_space_id: PLATFORM_SPACE_ID }]);
      }
      if (sql.includes("from public.web_scrape_jobs j")) {
        return Promise.resolve([jobRow(PLATFORM_SPACE_ID)]);
      }
      if (sql.includes("from public.web_scrape_item_revisions") && sql.includes("count(*)")) {
        return Promise.resolve([{ count: params?.[2] === "content" ? "2" : "1" }]);
      }
      if (sql.includes("from public.web_scrape_item_revisions")) {
        const kind = params?.[2] === "discovery" ? "discovery" : "content";
        return Promise.resolve([
          resultRow(kind === "content" ? CONTENT_RESULT_ID : DISCOVERY_RESULT_ID, kind),
        ]);
      }
      if (sql.includes("from public.web_scrape_runs") && sql.includes("count(*)")) {
        return Promise.resolve([{ count: "2" }]);
      }
      if (sql.includes("from public.web_scrape_runs")) {
        return Promise.resolve([attemptRow()]);
      }
      return Promise.resolve([]);
    });
    const service = instantiate(ScrapingService, [{ query }, {}]);

    const detail = await service.get(platformScope, JOB_ID, {
      resultsPage: 1,
      discoveriesPage: 1,
      attemptsPage: 1,
      pageSize: 1,
    });
    const body = recordOf(parseJson(JSON.stringify(detail)));

    expect(detail.results.totalPages).toBe(2);
    expect(detail.results.items[0]?.byteSize).toBe(128);
    expect(detail.attemptsPage.totalPages).toBe(2);
    for (const key of [
      "results",
      "resultsPage",
      "discoveries",
      "discoveriesPage",
      "attemptsPage",
    ]) {
      const page = recordOf(body[key]);
      expect(Object.hasOwn(page, "nextCursor")).toBe(true);
      expect(page["nextCursor"]).toBeNull();
    }
  });

  it("keeps microseconds in cursor so rows in the same millisecond are not skipped", async () => {
    const first = {
      ...jobRow(PLATFORM_SPACE_ID, {
        id: JOB_ID,
        created_at: new Date("2026-12-10T01:00:00.123Z"),
      }),
      cursor_created_at: "2026-12-10T01:00:00.123900Z",
    };
    const second = {
      ...jobRow(PLATFORM_SPACE_ID, {
        id: SECOND_JOB_ID,
        created_at: new Date("2026-12-10T01:00:00.123Z"),
      }),
      cursor_created_at: "2026-12-10T01:00:00.123400Z",
    };
    const dataset = [first, second].sort((left, right) => {
      const leftMicros = parseCursorMicros(left.cursor_created_at);
      const rightMicros = parseCursorMicros(right.cursor_created_at);
      if (leftMicros !== rightMicros) return leftMicros > rightMicros ? -1 : 1;
      return left.id.localeCompare(right.id) * -1;
    });
    const query = vi.fn((sql: string, params?: unknown[]) => {
      if (!sql.includes("cursor_created_at") || !sql.includes("to_char(")) {
        throw new Error("cursor query must select full precision cursor timestamp");
      }
      const limitMatch = /limit \$(\d+)/.exec(sql);
      if (!limitMatch?.[1]) throw new Error("cursor query limit parameter missing");
      const limit = Number(params?.[Number(limitMatch[1]) - 1]);
      let rows = dataset;
      const cursorMatch = /\(j\.created_at, j\.id\) < \(\$(\d+)::timestamptz, \$(\d+)::uuid\)/.exec(
        sql,
      );
      if (cursorMatch?.[1] && cursorMatch[2]) {
        const cursorCreatedAt = String(params?.[Number(cursorMatch[1]) - 1]);
        const cursorId = String(params?.[Number(cursorMatch[2]) - 1]);
        const cursorMicros = parseCursorMicros(cursorCreatedAt);
        rows = rows.filter((row) => {
          const rowMicros = parseCursorMicros(row.cursor_created_at);
          if (rowMicros !== cursorMicros) return rowMicros < cursorMicros;
          return row.id < cursorId;
        });
      }
      return Promise.resolve(rows.slice(0, limit));
    });
    const service = instantiate(ScrapingService, [{ query }, {}]);

    const firstPage = await service.collection(platformScope, { limit: "1" });
    expect(firstPage.items.map((item) => item.id)).toEqual([JOB_ID]);
    expect(firstPage.nextCursor).toBe(
      Buffer.from(`2026-12-10T01:00:00.123900Z\x00${JOB_ID}`).toString("base64url"),
    );
    expect(query.mock.calls[0]?.[1]?.at(-1)).toBe(2);

    const secondPage = await service.collection(platformScope, {
      limit: "1",
      cursor: String(firstPage.nextCursor),
    });
    expect(secondPage.items.map((item) => item.id)).toEqual([SECOND_JOB_ID]);
    expect(secondPage.nextCursor).toBeNull();
    expect(query.mock.calls[1]?.[1]).toEqual(["2026-12-10T01:00:00.123900Z", JOB_ID, 2]);
    expect(query.mock.calls[1]?.[0]).toContain(
      "(j.created_at, j.id) < ($1::timestamptz, $2::uuid)",
    );
  });

  it("includes nextCursor null on numbered collection pages", async () => {
    const row = jobRow(PLATFORM_SPACE_ID, { id: JOB_ID });
    const query = vi.fn((sql: string, params?: unknown[]) => {
      if (sql.includes("count(*)")) return Promise.resolve([{ count: "2" }]);
      expect(params).toEqual([1, 0]);
      return Promise.resolve([row]);
    });
    const service = instantiate(ScrapingService, [{ query }, {}]);

    const numbered = await service.collection(platformScope, {
      mode: "numbered",
      page: "1",
      pageSize: "1",
    });
    expect(Object.hasOwn(numbered, "nextCursor")).toBe(true);
    expect(numbered.nextCursor).toBeNull();
    expect("totalPages" in numbered ? numbered.totalPages : undefined).toBe(2);
  });

  it("serializes JSON artifact fields with the result summary contract", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
        return Promise.resolve([{ knowledge_space_id: PLATFORM_SPACE_ID }]);
      }
      if (sql.includes("from public.web_scrape_item_revisions")) {
        return Promise.resolve([
          {
            ...resultRow(CONTENT_RESULT_ID, "content"),
            links: [],
            images: [],
            attributes: [],
            metadata: {},
            markdown_excerpt: null,
          },
        ]);
      }
      return Promise.resolve([]);
    });
    const service = instantiate(ScrapingService, [{ query }, {}]);

    const artifact = await service.artifact({
      scope: platformScope,
      jobId: JOB_ID,
      resultId: CONTENT_RESULT_ID,
      artifact: "json",
    });
    expect(artifact.contentType).toBe("application/json");
    const body = recordOf(parseJson(String(artifact.body)));
    expect(body["byteSize"]).toBe(128);
    expect(body["availableArtifacts"]).toEqual(["preview", "json"]);
    expect(Object.hasOwn(body, "knowledgeItem")).toBe(true);
    expect(body["knowledgeItem"]).toBeNull();
  });

  it("aligns artifact knowledgeItem and availableArtifacts for a linked source", async () => {
    const query = vi.fn((sql: string, _params?: unknown[]) => {
      if (sql.includes("select knowledge_space_id from public.web_scrape_jobs")) {
        return Promise.resolve([{ knowledge_space_id: PLATFORM_SPACE_ID }]);
      }
      if (sql.includes("from public.web_scrape_item_revisions")) {
        return Promise.resolve([
          {
            ...resultRow(CONTENT_RESULT_ID, "content", {
              knowledge_source_id: KNOWLEDGE_SOURCE_ID,
              available_artifacts: ["markdown", "screenshot"],
            }),
            links: [],
            images: [],
            attributes: [],
            metadata: {},
            markdown_excerpt: null,
          },
        ]);
      }
      if (sql.includes("from public.knowledge_sources")) {
        return Promise.resolve([
          {
            id: KNOWLEDGE_SOURCE_ID,
            title: "Panduan Layanan",
            serving_state: "serving",
            active_revision_id: "50000000-0000-4000-8000-000000000001",
          },
        ]);
      }
      return Promise.resolve([]);
    });
    const service = instantiate(ScrapingService, [{ query }, {}]);

    const artifact = await service.artifact({
      scope: platformScope,
      jobId: JOB_ID,
      resultId: CONTENT_RESULT_ID,
      artifact: "json",
    });
    const body = recordOf(parseJson(String(artifact.body)));
    expect(body["availableArtifacts"]).toEqual(["preview", "markdown", "screenshot", "json"]);
    expect(body["knowledgeItem"]).toEqual({
      sourceId: KNOWLEDGE_SOURCE_ID,
      title: "Panduan Layanan",
      href: `/platform/knowledge/${KNOWLEDGE_SOURCE_ID}`,
      publicationState: "published",
    });
    const knowledgeCall = query.mock.calls.find(([sql]) =>
      sql.includes("from public.knowledge_sources"),
    );
    expect(knowledgeCall?.[1]).toEqual([PLATFORM_SPACE_ID, KNOWLEDGE_SOURCE_ID]);
  });

  it.each([
    ["zero number", 0, 0],
    ["zero string", "0", 0],
    ["max safe number", Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ["max safe string", String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
    ["max safe bigint", BigInt(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
    ["over max number", Number.MAX_SAFE_INTEGER + 1, null],
    ["over max string", "9007199254740992", null],
    ["over max bigint", BigInt(Number.MAX_SAFE_INTEGER) + 1n, null],
    ["huge string", "99999999999999999999999999", null],
    ["empty string", "", null],
    ["whitespace string", " 128 ", null],
    ["decimal string", "12.5", null],
    ["decimal number", 12.5, null],
    ["negative string", "-1", null],
    ["negative number", -1, null],
    ["NaN", Number.NaN, null],
    ["Infinity", Number.POSITIVE_INFINITY, null],
    ["negative Infinity", Number.NEGATIVE_INFINITY, null],
    ["null", null, null],
    ["undefined", undefined, null],
  ])("normalizes byte_size %s", async (_label, input, expected) => {
    const service = detailServiceWithByteSize(input);
    const detail = await service.get(platformScope, JOB_ID);
    expect(detail.results.items[0]?.byteSize).toBe(expected);
  });
});
